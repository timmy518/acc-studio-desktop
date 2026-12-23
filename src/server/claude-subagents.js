'use strict';
// Claude subagents (calls of the Agent tool, named Task in older versions): what one window turn's stream says about them, what the
// turn used outside its main loop, and the records Claude Code keeps on disk for the 「보조 세션」 panel.
//
// Checked against Claude Code 2.1.341 on 2026-12-11 with small Haiku runs (one subagent in the foreground, one in the background):
// - system events: task_started {task_id, tool_use_id, description, subagent_type, is_backgrounded}, task_progress {task_id,
//   tool_use_id, description (what it is doing now), usage {total_tokens, tool_uses, duration_ms}}, task_updated {task_id,
//   patch {status}}, task_notification {task_id, tool_use_id, status, summary, usage}. task_id is the agent's id (agent-<id>.jsonl).
// - The subagent's own messages carry parent_tool_use_id (the Agent call's id) and agent_id. A foreground agent's last message is not
//   printed (it becomes the tool result); a background agent's is.
// - The main loop's tool_result for the Agent call carries tool_use_result {status, agentId, agentType, resolvedModel,
//   totalDurationMs, totalTokens, totalToolUseCount, usage (its last call only)}, or {isAsync, status: 'async_launched'} for a
//   background agent, whose notice ends it later.
// - result.usage is the main loop's own usage; result.modelUsage the session's running total per model (main loop, subagents and any
//   other call the CLI made); result.model_usage_since_last_result the same since the previous result of this process.
// - With a background agent the first result waits until the agent is done and the main loop has answered its notice; a second
//   result (origin task-notification) follows at once.
// An agent's "tokens" here are Claude Code's own figure for it (its last call: the context plus that call's output), the number its
// own screen shows beside the tool uses and the time. What the agents used in all is counted from their records on disk (below).
const fs = require('node:fs');
const path = require('node:path');
const { rolloutLines } = require('./codex-child-sessions');
const { redactSecrets } = require('../studio/ops/studio-context-index');

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const isAgentTool = name => name === 'Agent' || name === 'Task';
const END = { completed: 'done', success: 'done', failed: 'fail', error: 'fail', killed: 'stop', stopped: 'stop', cancelled: 'stop', canceled: 'stop', interrupted: 'stop', aborted: 'stop' };

// ---------- one turn, live ----------
function subOf(job, id) {
  if (!id) return null;
  const subs = job.subs || (job.subs = new Map());
  let s = subs.get(id);
  if (!s) { s = { id, agent: '', type: '', bg: false, st: 'run', ms: 0, tools: 0, seen: 0, tok: 0, model: '', now: '' }; subs.set(id, s); }
  return s;
}
// The main loop calls the Agent tool: what its input already says (kind, background, a model asked for).
function subStart(job, c) {
  const s = subOf(job, String((c && c.id) || '')); if (!s) return null;
  const i = (c && c.input) || {};
  if (i.subagent_type && !s.type) s.type = String(i.subagent_type);
  if (i.run_in_background) s.bg = true;
  if (i.model && !s.model) s.model = String(i.model);
  return s;
}
// A system task_* event: returns the id of the Agent call it is about, or '' when it is not one of a subagent.
function subEvent(job, o) {
  const tasks = job.subTasks || (job.subTasks = new Map());
  const id = String(o.tool_use_id || tasks.get(o.task_id) || '');
  // an Agent call the main loop made (subOf at its tool_use), or a task that says it is an agent: a background shell command has
  // task events of its own and is not a subagent
  if (!id || !((job.subs && job.subs.has(id)) || (o.subtype === 'task_started' && /agent/i.test(String(o.task_type || ''))))) return '';
  if (o.task_id) tasks.set(o.task_id, id);
  const s = subOf(job, id);
  if (o.task_id && !s.agent) s.agent = String(o.task_id);
  if (o.subtype === 'task_started') { if (o.subagent_type) s.type = String(o.subagent_type); if (o.is_backgrounded) s.bg = true; }
  const u = o.usage && typeof o.usage === 'object' ? o.usage : {};
  if (u.tool_uses != null) s.tools = Math.max(s.tools, num(u.tool_uses));
  if (u.total_tokens != null) s.tok = num(u.total_tokens);
  if (u.duration_ms != null) s.ms = num(u.duration_ms);
  if (o.subtype === 'task_progress' && o.description) s.now = String(o.description).replace(/\s+/g, ' ').slice(0, 120);
  const st = o.subtype === 'task_notification' ? o.status : o.subtype === 'task_updated' ? o.patch && o.patch.status : null;
  if (st && END[st]) { s.st = END[st]; s.now = ''; }
  return id;
}
// The main loop's tool_result for an Agent call.
function subResult(job, id, r, isError) {
  const s = subOf(job, id); if (!s) return;
  const t = r && typeof r === 'object' ? r : {};
  if (t.agentId && !s.agent) s.agent = String(t.agentId);
  if (t.agentType && !s.type) s.type = String(t.agentType);
  if (t.resolvedModel) s.model = String(t.resolvedModel);
  if (!isError && (t.isAsync || t.status === 'async_launched')) { s.bg = true; return; } // a background agent goes on; its notice ends it
  if (t.totalToolUseCount != null) s.tools = num(t.totalToolUseCount);
  if (t.totalTokens != null) s.tok = num(t.totalTokens);
  if (t.totalDurationMs != null) s.ms = num(t.totalDurationMs);
  s.st = isError ? 'fail' : (END[t.status] || 'done');
  s.now = '';
}
// One of the subagent's own messages (it carries parent_tool_use_id).
function subMessage(job, id, o) {
  const s = subOf(job, id); if (!s) return;
  const m = o.message || {};
  if (m.model && !s.model) s.model = String(m.model);
  if (o.agent_id && !s.agent) s.agent = String(o.agent_id);
  if (o.subagent_type && !s.type) s.type = String(o.subagent_type);
  if (o.type === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c && c.type === 'tool_use') s.seen++;
}
// What the step of the Agent call carries for the page: st run|done|fail|stop, bg, type, model (a display name), tools, tok, ms, now.
function subView(s, modelName) {
  if (!s) return null;
  const v = { st: s.st };
  if (s.bg) v.bg = true;
  if (s.type) v.type = s.type;
  if (s.model) v.model = (modelName && modelName(s.model)) || s.model;
  const tools = Math.max(s.tools, s.seen); if (tools) v.tools = tools;
  if (s.tok) v.tok = s.tok;
  if (s.ms) v.ms = s.ms;
  if (s.st === 'run' && s.now) v.now = s.now;
  if (s.agent) v.agent = s.agent;
  return v;
}
// Whether the turn ran a background agent: then its first result waits for the ones after it (see above).
function subBackground(job, o) {
  if (job.subs) for (const s of job.subs.values()) if (s.bg) return true;
  const st = o && o.subagent_stats;
  return !!(st && (num(st.started_in_background) || num(st.requested && st.requested.background)));
}
// A turn that ends: agents still marked running end with it.
function subsEnd(job, ok) { if (job.subs) for (const s of job.subs.values()) if (s.st === 'run') { s.st = ok ? 'done' : 'stop'; s.now = ''; } }

// ---------- one turn, its usage ----------
const ZERO = () => ({ input: 0, cached: 0, cache_write: 0, output: 0, cw5m: 0 });
const MODEL_FIELDS = [['input', 'inputTokens'], ['cached', 'cacheReadInputTokens'], ['cache_write', 'cacheCreationInputTokens'], ['output', 'outputTokens'], ['cw5m', 'cacheCreationEphemeral5mInputTokens']];
// Adds one result line to the turn's sums (a turn with a background agent has more than one).
function noteResult(job, o) {
  const a = job.resAcc || (job.resAcc = { n: 0, main: ZERO(), cw5mSeen: false, since: null, texts: [], api_ms: 0, turns: 0, cost: 0, error: false });
  a.n++;
  const u = o.usage || {};
  a.main.input += num(u.input_tokens); a.main.cached += num(u.cache_read_input_tokens); a.main.cache_write += num(u.cache_creation_input_tokens); a.main.output += num(u.output_tokens);
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
  if (cc && cc.ephemeral_5m_input_tokens != null) { a.main.cw5m += num(cc.ephemeral_5m_input_tokens); a.cw5mSeen = true; }
  a.api_ms += num(o.duration_api_ms); a.turns += num(o.num_turns) || (a.n === 1 ? 1 : 0);
  if (Number(o.total_cost_usd) > a.cost) a.cost = Number(o.total_cost_usd);
  a.last = o;
  if (o.is_error) { a.error = true; a.lastError = o; }
  const since = o.model_usage_since_last_result;
  if (since && typeof since === 'object') {
    a.since = a.since || {};
    for (const [m, x] of Object.entries(since)) { const t = a.since[m] || (a.since[m] = ZERO()); for (const [k, f] of MODEL_FIELDS) t[k] += num(x && x[f]); }
  }
  if (typeof o.result === 'string' && o.result.trim()) a.texts.push(o.result.trim());
  return a;
}
// The model key of the main loop among Claude Code's per-model figures.
function mainKey(keys, model, models, main) {
  const bare = s => String(s || '').toLowerCase().replace(/\[[^\]]*\]$/, '');
  const m = bare(model);
  let k = m && keys.find(x => bare(x) === m);
  if (!k && m) k = keys.find(x => bare(x).startsWith(m) || m.startsWith(bare(x)));
  if (!k && keys.length === 1) k = keys[0];
  if (!k) { // the one that can hold the main loop's figures and is closest to them
    const fits = keys.filter(x => ['input', 'cached', 'cache_write', 'output'].every(f => models[x][f] >= main[f]));
    fits.sort((x, y) => (models[x].cached + models[x].input) - (models[y].cached + models[y].input));
    k = fits[0];
  }
  return k || '';
}
// What the turn used outside its main loop: Claude Code's per-model usage since the last result, summed over the turn's results, less
// the main loop's own usage. That is the subagents, plus any other call the CLI made (an auto-mode check, a compaction). null when the
// CLI did not report it (versions before model_usage_since_last_result) and the turn started no subagent.
function outsideMain(job, mainModel) {
  const a = job.resAcc, n = job.subs ? job.subs.size : 0;
  if (!a || !a.since) return n ? { n, unknown: true } : null;
  const models = {};
  for (const [m, t] of Object.entries(a.since)) models[m] = { ...t };
  const key = mainKey(Object.keys(models), mainModel, models, a.main);
  if (key) for (const f of ['input', 'cached', 'cache_write', 'output', 'cw5m']) models[key][f] = Math.max(0, models[key][f] - a.main[f]);
  const out = { n, ...ZERO(), models: {} };
  for (const [m, t] of Object.entries(models)) {
    if (!(t.input || t.cached || t.cache_write || t.output)) continue;
    const agents = job.subs ? [...job.subs.values()].filter(s => s.model === m).length : 0;
    out.models[m] = { ...(agents ? { n: agents } : {}), input: t.input, cached: t.cached, cache_write: t.cache_write, output: t.output, ...(t.cw5m ? { cw5m: Math.min(t.cw5m, t.cache_write) } : {}) };
    for (const f of ['input', 'cached', 'cache_write', 'output']) out[f] += t[f];
    out.cw5m += Math.min(t.cw5m, t.cache_write);
  }
  if (!out.cw5m) delete out.cw5m;
  if (!n && !Object.keys(out.models).length) return null;
  return out;
}

// ---------- on disk: the 「보조 세션」 panel ----------
// Claude Code keeps a subagent's whole conversation in <projects>/<folder>/<session>/subagents/agent-<id>.jsonl and a few facts in
// agent-<id>.meta.json (agentType, description, toolUseId, spawnDepth, requestShape, model, finished). Neither is a documented format:
// whatever is missing or unreadable is left out.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGENT_ID = /^a[0-9a-f]{6,40}$/i;
const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + ' …' : s; };
const safe = (s, n) => clip(redactSecrets(String(s == null ? '' : s)).text, n);
const firstLine = s => String(s || '').split('\n').map(x => x.trim()).find(Boolean) || '';

class ClaudeSubagentFiles {
  constructor(projectsDir, opts = {}) {
    this.extra = opts.extra || (() => []); this.dir = projectsDir; this.indexMs = opts.indexMs || 60000; this.listMs = opts.listMs || 15000;
    this.index = new Map(); this.indexAt = 0; this.lists = new Map(); this.byId = new Map(); this.metas = new Map(); this.counts = new Map();
  }
  // the session folders that hold a subagents folder, looked up again at most once a minute (or after forget())
  reindex() {
    const index = new Map();
    const projects = [];
    for (const dir of [this.dir, ...this.extra()]) {
      try { for (const p of fs.readdirSync(dir, { withFileTypes: true })) if (p.isDirectory()) projects.push(path.join(dir, p.name)); }
      catch { /* no projects folder */ }
    }
    for (const pd of projects) {
      let ents = []; try { ents = fs.readdirSync(pd, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) if (e.isDirectory() && UUID.test(e.name)) { const sd = path.join(pd, e.name, 'subagents'); if (fs.existsSync(sd)) index.set(e.name, sd); }
    }
    this.index = index; this.indexAt = Date.now();
  }
  forget(sessionId) { this.indexAt = 0; if (sessionId) this.lists.delete(sessionId); }
  meta(file) {
    let st; try { st = fs.statSync(file); } catch { return {}; }
    const c = this.metas.get(file); if (c && c.mtime === st.mtimeMs) return c.meta;
    let meta = {}; try { meta = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* half written */ }
    this.metas.set(file, { mtime: st.mtimeMs, meta });
    return meta;
  }
  // the subagents of one Claude session, newest first: { id, session, name, type, model, bg, depth, finished, last_ts }
  children(sessionId) {
    if (!UUID.test(String(sessionId || ''))) return [];
    if (Date.now() - this.indexAt > this.indexMs) this.reindex();
    const dir = this.index.get(sessionId); if (!dir) return [];
    const now = Date.now(), c = this.lists.get(sessionId);
    if (c && now - c.at < this.listMs) return c.list;
    let names = []; try { names = fs.readdirSync(dir); } catch { /* gone */ }
    const list = [];
    for (const n of names) {
      const m = /^agent-(a[0-9a-f]{6,40})\.jsonl$/i.exec(n); if (!m) continue;
      const file = path.join(dir, n); let st; try { st = fs.statSync(file); } catch { continue; }
      const meta = this.meta(path.join(dir, 'agent-' + m[1] + '.meta.json'));
      const child = { id: m[1], session: sessionId, file, mtime: st.mtimeMs, last_ts: new Date(st.mtimeMs).toISOString(), type: String(meta.agentType || ''), name: safe(firstLine(meta.description) || meta.agentType || m[1], 120), model: String(meta.model || ''), bg: meta.requestShape === 'background', depth: Math.max(1, num(meta.spawnDepth) || 1), finished: meta.finished === true };
      list.push(child); this.byId.set(child.id, child);
    }
    list.sort((a, b) => b.mtime - a.mtime);
    this.lists.set(sessionId, { at: now, list });
    return list;
  }
  child(id) { return AGENT_ID.test(String(id || '')) ? this.byId.get(String(id)) || null : null; }
  // what the agent used in all, counted over its whole record and carried on from where the last count stopped: one model call per
  // message id (a message written in parts repeats its usage; the largest figures are kept)
  async count(child, fh, size) {
    let c = this.counts.get(child.file);
    if (!c || size < c.offset) c = { offset: 0, msgs: new Map(), tools: 0, first: null, last: null };
    if (c.offset < size) for await (const line of rolloutLines(fh, c.offset, size)) {
      c.offset = line.next;
      const r = line.row; if (!r || typeof r !== 'object') continue;
      if (r.timestamp) { if (!c.first) c.first = r.timestamp; c.last = r.timestamp; }
      const m = r.message || {};
      if (r.type !== 'assistant') continue;
      if (Array.isArray(m.content)) for (const x of m.content) if (x && x.type === 'tool_use') c.tools++;
      if (!m.usage) continue;
      const id = m.id || r.uuid || String(c.offset), u = m.usage, p = c.msgs.get(id) || { model: '', input: 0, cached: 0, cache_write: 0, output: 0 };
      c.msgs.set(id, { model: m.model || p.model, input: Math.max(p.input, num(u.input_tokens)), cached: Math.max(p.cached, num(u.cache_read_input_tokens)), cache_write: Math.max(p.cache_write, num(u.cache_creation_input_tokens)), output: Math.max(p.output, num(u.output_tokens)) });
    }
    this.counts.delete(child.file); this.counts.set(child.file, c);
    while (this.counts.size > 300) this.counts.delete(this.counts.keys().next().value);
    const total = { calls: c.msgs.size, input: 0, cached: 0, cache_write: 0, output: 0, models: {} };
    for (const x of c.msgs.values()) {
      for (const f of ['input', 'cached', 'cache_write', 'output']) total[f] += x[f];
      if (x.model) { const t = total.models[x.model] || (total.models[x.model] = { calls: 0, input: 0, cached: 0, cache_write: 0, output: 0 }); t.calls++; for (const f of ['input', 'cached', 'cache_write', 'output']) t[f] += x[f]; }
    }
    return { usage: total, tools: c.tools, ms: c.first && c.last ? Math.max(0, Date.parse(c.last) - Date.parse(c.first)) : 0 };
  }
  // One page of the agent's work as step rows: the task it was given, what it said and each tool call (with failures), never its
  // thinking or the tools' output. info: who it is, how it ended and what it used in all.
  async page(child, cursor, { stepOf, T, modelName }) {
    const t = T || (s => s);
    const fh = await fs.promises.open(child.file, 'r');
    try {
      const { size, mtimeMs } = await fh.stat();
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > size) throw new RangeError('invalid cursor');
      if (cursor > 0) { const b = Buffer.alloc(1); await fh.read(b, 0, 1, cursor - 1); if (b[0] !== 10) throw new RangeError('invalid cursor'); }
      const sum = await this.count(child, fh, size);
      const meta = this.meta(child.file.replace(/\.jsonl$/i, '.meta.json'));
      const finished = meta.finished === true;
      const info = { agent: 'claude', type: String(meta.agentType || child.type || ''), model: (modelName && modelName(meta.model || child.model)) || String(meta.model || child.model || ''), bg: meta.requestShape === 'background', st: finished ? 'done' : (Date.now() - mtimeMs < 120000 ? 'run' : 'idle'), ms: sum.ms, tools: sum.tools, usage: sum.usage };
      const events = [], tools = new Map(); let next = cursor, told = cursor > 0;
      const put = (time, step) => { events.push({ time: time || null, step }); return step; };
      for await (const line of rolloutLines(fh, cursor, size)) {
        next = line.next;
        if (line.oversized) put(null, { kind: 'sum', label: t('대용량 기록 · 미리보기 생략') });
        const r = line.row, m = (r && r.message) || {}, time = r && r.timestamp;
        if (r && r.type === 'user') {
          const ct = m.content, parts = Array.isArray(ct) ? ct : [];
          const text = typeof ct === 'string' ? ct : parts.filter(x => x && x.type === 'text').map(x => x.text).join('\n');
          if (!told && text.trim() && !parts.some(x => x && x.type === 'tool_result')) { told = true; put(time, { kind: 'say', label: t('위임받은 작업 · {0}', safe(firstLine(text), 200)), detail: safe(text, 6000) }); }
          for (const x of parts) if (x && x.type === 'tool_result' && x.is_error) { const s = tools.get(x.tool_use_id); if (s) s.state = 'fail'; }
        } else if (r && r.type === 'assistant' && Array.isArray(m.content)) {
          for (const x of m.content) {
            if (!x) continue;
            if (x.type === 'text' && String(x.text || '').trim()) put(time, { kind: 'say', label: safe(firstLine(x.text), 200), detail: safe(x.text, 6000) });
            else if (x.type === 'tool_use') { const s = stepOf ? stepOf(x) : { label: x.name, detail: '' }; tools.set(x.id, put(time, { kind: 'tool', tool: String(x.name || ''), label: safe(s.label, 300), detail: safe(s.detail, 800), state: 'done' })); }
          }
        }
        if (events.length >= 80 || next - cursor >= 4 * 1024 * 1024) return { events, cursor: next, more: next < size, info };
      }
      return { events, cursor: next, more: false, info };
    } finally { await fh.close(); }
  }
}

module.exports = { isAgentTool, subOf, subStart, subEvent, subResult, subMessage, subView, subBackground, subsEnd, noteResult, outsideMain, mainKey, ClaudeSubagentFiles, AGENT_ID };
