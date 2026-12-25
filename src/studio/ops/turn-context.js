'use strict';
// Per-turn context store ("버전별 컨텍스트").
// Every turn of the chat window becomes one version with its whole context kept verbatim (no masking: the user's decision,
// since the CLIs keep the same text in their own session files): the request, the prompt actually sent, what the model said
// on the way, every tool call as its own numbered entry (input and output in full), the answer, usage and the context size.
// Large texts go to the content-addressed object store (deduplicated; over 256 KB compressed in parts), so a file read many
// times is stored once. On top of that:
//   - tables of contents: conversation → versions → entries, one short line each, built by rules (no model call)
//   - a code map: file and function → the entries that read, searched or changed them, marked when the file changed later
//   - search over requests, answers and tool outputs, and opening one entry or only part of it (lines, grep, head, tail)
//   - a compact pack for continuing a long conversation in a fresh session
// Version references: v<8 hex>  (one turn)   v<8 hex>#<n>  (one entry of it).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FTS_CAP = 32 * 1024;            // characters of each text that go into the search index (the whole text stays retrievable)
const INLINE = 4 * 1024;              // texts up to this size stay in the row; larger ones go to the object store
const HEAD = 240;
const ftsText = t => { const s = String(t == null ? '' : t); return s.length <= FTS_CAP ? s : s.slice(0, FTS_CAP / 2) + '\n…\n' + s.slice(-FTS_CAP / 2); };
const tokensOf = s => Math.ceil(Buffer.byteLength(String(s == null ? '' : s), 'utf8') / 3.5);
const tokensOfBytes = n => Math.ceil((Number(n) || 0) / 3.5);
const oneLine = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const newId = () => crypto.randomBytes(16).toString('hex');
const normFile = f => String(f || '').replace(/^\/(?=[A-Za-z]:)/, '').replace(/\\/g, '/').replace(/\/+$/, '');
const fileKey = f => normFile(f).toLowerCase();
const KIND_NAME = { read: '파일 읽기', edit: '파일 수정', search: '검색', exec: '명령 실행', web: '웹', mcp: 'MCP 도구', agent: '하위 에이전트', other: '도구', say: '중간 발언', think: '생각' };
const AGENT_NAME = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

// One kind for the different tool names of Claude Code, Codex and Antigravity.
function toolKind(tool, label) {
  const t = String(tool || '').toLowerCase(), l = String(label || '').toLowerCase();
  if (/^(todowrite|todoread|exitplanmode|skill|toolsearch)$/.test(t)) return 'other';
  if (/^(agent|task)$/.test(t) || /subagent/.test(t)) return 'agent';
  if (/web|fetch|browser|url/.test(t)) return 'web';
  if (/^mcp[:_]|__/.test(t)) return 'mcp';
  if (/^(read|notebookread|view_file|read_file|view_image|view_code_item)$/.test(t) || t === 'read') return 'read';
  if (/edit|write|file_change|filechange|replace_file|apply_patch|delete|move/.test(t)) return 'edit';
  if (/grep|glob|search|find|list_dir|^ls$|codebase/.test(t)) return 'search';
  if (/bash|powershell|shell|command|exec|run_command|terminal/.test(t)) return 'exec';
  if (/파일 읽기|read/.test(l)) return 'read';
  return 'other';
}

function textOf(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(p => {
      if (typeof p === 'string') return p;
      if (!p || typeof p !== 'object') return '';
      if (p.type === 'text') return p.text || '';
      if (p.content && p.content.type === 'text') return p.content.text || '';
      if (p.type === 'image' || (p.content && p.content.type === 'image')) return '[이미지]';
      if (p.type === 'diff') return (p.path ? '[변경 ' + p.path + ']\n' : '') + (p.newText != null ? String(p.newText) : '');
      return '';
    }).filter(Boolean).join('\n');
  }
  if (typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    if (typeof content.output === 'string') return content.output;
    try { return JSON.stringify(content); } catch (e) { return String(content); }
  }
  return String(content);
}
// A value cut for the page: a long string keeps its head and its tail (an error at the end of an output still shows), a very
// deep or wide object is trimmed. flag.cut tells the page that there is more to open.
const STEP_WHOLE = 2000000; // one call opened whole is still bounded, so a runaway output cannot freeze the page
function clipValue(v, cap, flag, depth = 0) {
  if (typeof v === 'string') {
    if (v.length <= cap) return v;
    flag.cut = true; const h = Math.round(cap * 0.7);
    return v.slice(0, h) + '\n…\n' + v.slice(v.length - (cap - h));
  }
  if (!v || typeof v !== 'object') return v;
  if (depth > 6) { flag.cut = true; return '…'; }
  if (Array.isArray(v)) { if (v.length > 60) flag.cut = true; return v.slice(0, 60).map(x => clipValue(x, cap, flag, depth + 1)); }
  const keys = Object.keys(v), o = {}; if (keys.length > 80) flag.cut = true;
  for (const k of keys.slice(0, 80)) o[k] = clipValue(v[k], cap, flag, depth + 1);
  return o;
}
const statusOf = s => { const t = String(s || '').toLowerCase(); return /fail|error|declin|denied|stop|cancel/.test(t) ? 'fail' : /^(run|in_progress|pending|started)$/.test(t) ? 'run' : 'done'; };
const lastLine = t => { const ls = String(t || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean); return ls.length ? ls[ls.length - 1] : ''; };
const errLine = t => { for (const raw of String(t || '').split(/\r?\n/)) { const x = raw.trim(); if (x && /error|오류|실패|failed|exception|not found|denied|cannot|traceback/i.test(x)) return x; } return ''; };
function hunkRange(diff) {
  let lo = null, hi = null;
  for (const m of String(diff || '').matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const a = Number(m[1]), b = a + Math.max(1, Number(m[2] == null ? 1 : m[2])) - 1;
    lo = lo == null ? a : Math.min(lo, a); hi = hi == null ? b : Math.max(hi, b);
  }
  return [lo, hi];
}
function locate(text, needle) {
  if (!needle || text == null) return [null, null];
  const i = text.indexOf(needle); if (i < 0) return [null, null];
  const a = text.slice(0, i).split('\n').length; return [a, a + String(needle).split('\n').length - 1];
}
// Functions and classes of a source file with their line ranges: acorn for JavaScript, line patterns otherwise.
const symbolCache = new Map();
function symbolsOf(file) {
  let st; try { st = fs.statSync(file); } catch (e) { return []; }
  const hit = symbolCache.get(file); if (hit && hit.mtime === st.mtimeMs) return hit.list;
  let src = ''; try { src = fs.readFileSync(file, 'utf8'); } catch (e) { return []; }
  let list = null;
  if (/\.(c?js|mjs)$/i.test(file)) { try { list = jsSymbols(src); } catch (e) { list = null; } }
  if (!list) list = patternSymbols(src);
  symbolCache.set(file, { mtime: st.mtimeMs, list });
  if (symbolCache.size > 50) symbolCache.delete(symbolCache.keys().next().value);
  return list;
}
function jsSymbols(src) {
  const acorn = require('acorn');
  let ast;
  for (const sourceType of ['script', 'module']) {
    try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, locations: true }); break; } catch (e) { ast = null; }
  }
  if (!ast) return null;
  const out = [];
  const visit = (node, owner) => {
    if (!node || typeof node.type !== 'string') return;
    let name = null;
    if ((node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && node.id) name = node.id.name;
    else if ((node.type === 'MethodDefinition' || (node.type === 'Property' && node.value && /Function/.test(node.value.type))) && node.key) name = (owner ? owner + '.' : '') + (node.key.name || node.key.value);
    else if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier' && node.init && /Function|Class/.test(node.init.type)) name = node.id.name;
    if (name) out.push({ name: String(name), start: node.loc.start.line, end: node.loc.end.line });
    const nextOwner = (node.type === 'ClassDeclaration' && node.id) ? node.id.name : (node.type === 'VariableDeclarator' && node.id && node.id.name && node.init && node.init.type === 'ClassExpression') ? node.id.name : owner;
    for (const k in node) {
      if (k === 'loc' || k === 'start' || k === 'end') continue;
      const v = node[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') visit(c, nextOwner); }
      else if (v && typeof v.type === 'string') visit(v, nextOwner);
    }
  };
  visit(ast, '');
  return out;
}
function patternSymbols(src) {
  const lines = src.split('\n'), out = [];
  const pats = [/^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/, /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, /^\s*(?:pub\s+)?fn\s+([A-Za-z_]\w*)/];
  for (let i = 0; i < lines.length; i++) for (const re of pats) { const m = re.exec(lines[i]); if (m) { out.push({ name: m[1], start: i + 1, end: null }); break; } }
  for (let i = 0; i < out.length; i++) out[i].end = i + 1 < out.length ? out[i + 1].start - 1 : lines.length;
  return out;
}

// Apply visibility in SQL before sorting, counting, resolving aliases or reading any object.
function visibility(hiddenConvs, alias = 't') {
  if (!hiddenConvs?.size && !hiddenConvs?.length) return { sql: '', args: [] };
  const ids = JSON.stringify([...hiddenConvs].filter(Boolean).map(String));
  return {
    sql: ` AND COALESCE(${alias}.conv_root, '') NOT IN (SELECT value FROM json_each(?))
           AND COALESCE(${alias}.session_id, '') NOT IN (SELECT value FROM json_each(?))
           AND COALESCE(${alias}.resume_id, '') NOT IN (SELECT value FROM json_each(?))`,
    args: [ids, ids, ids],
  };
}

class TurnContext {
  constructor({ db, objects }) {
    this.db = db; this.objects = objects;
    this.setResolver(null);
    this.init();
  }
  init() {
    require('../../versions/version-corrections').initVersionCorrections(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS objects(hash TEXT PRIMARY KEY, body BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS tc_turns(
        id TEXT PRIMARY KEY, vcs_id TEXT, job_id TEXT, conv_root TEXT, session_id TEXT, resume_id TEXT, fresh_from TEXT,
        agent TEXT, model TEXT, effort TEXT, mode TEXT, kind TEXT, cwd TEXT, started_at TEXT, finished_at TEXT, ok INTEGER, error TEXT,
        request TEXT, prompt_ref TEXT, prompt_bytes INTEGER, answer_ref TEXT, answer_bytes INTEGER, answer_head TEXT,
        usage_json TEXT, ctx_tokens INTEGER, labels_json TEXT, files_json TEXT, entry_count INTEGER, bytes INTEGER);
      CREATE INDEX IF NOT EXISTS tc_turns_conv ON tc_turns(conv_root, started_at);
      CREATE INDEX IF NOT EXISTS tc_turns_sess ON tc_turns(agent, session_id, finished_at);
      CREATE INDEX IF NOT EXISTS tc_turns_resume ON tc_turns(agent, resume_id, finished_at);
      CREATE INDEX IF NOT EXISTS tc_turns_vcs ON tc_turns(vcs_id);
      CREATE TABLE IF NOT EXISTS tc_entries(
        turn_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, tool TEXT, tool_kind TEXT, tool_id TEXT, label TEXT,
        input_ref TEXT, input_bytes INTEGER, input_head TEXT, output_ref TEXT, output_bytes INTEGER, output_lines INTEGER,
        status TEXT, exit_code INTEGER, at_ms INTEGER, ms INTEGER, files_json TEXT, summary TEXT, PRIMARY KEY(turn_id, seq));
      CREATE TABLE IF NOT EXISTS tc_file_refs(turn_id TEXT NOT NULL, seq INTEGER NOT NULL, file TEXT NOT NULL, file_key TEXT NOT NULL,
        action TEXT NOT NULL, line_start INTEGER, line_end INTEGER, at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS tc_refs_file ON tc_file_refs(file_key, at);
      CREATE INDEX IF NOT EXISTS tc_refs_turn ON tc_file_refs(turn_id, seq);
      CREATE VIRTUAL TABLE IF NOT EXISTS tc_fts USING fts5(turn_id UNINDEXED, seq UNINDEXED, conv_root UNINDEXED, text, tokenize='trigram');
      CREATE TABLE IF NOT EXISTS tc_links(from_turn TEXT NOT NULL, from_seq INTEGER NOT NULL, to_turn TEXT NOT NULL, file_key TEXT NOT NULL, file TEXT,
        line_start INTEGER, line_end INTEGER, kind TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(from_turn, from_seq, to_turn, file_key));
      CREATE INDEX IF NOT EXISTS tc_links_to ON tc_links(to_turn);
    `);
    // the project (group) of the conversation the turn ran in: added to older stores in place
    if (!this.db.prepare('PRAGMA table_info(tc_turns)').all().some(c => c.name === 'project')) this.db.exec('ALTER TABLE tc_turns ADD COLUMN project TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS tc_turns_project ON tc_turns(project, started_at)');
    this.db.exec('CREATE INDEX IF NOT EXISTS tc_turns_job ON tc_turns(job_id)'); // the page's step list finds a turn by its job
    try { this.objects.initObjects(this.db); } catch (e) { /* the object store creates its own tables when it can */ }
  }
  // Names of conversations and project families come from the chat server (live-view.js); the defaults know only the ids.
  setResolver(r) {
    const o = r || {};
    this.resolver = {
      convName: typeof o.convName === 'function' ? o.convName : () => null,
      familyOf: typeof o.familyOf === 'function' ? o.familyOf : p => (p ? [p] : []),
    };
  }
  convLabel(root) {
    if (!root) return '';
    let n = null; try { n = this.resolver && this.resolver.convName(root); } catch (e) { n = null; }
    return String(n || '').trim() || String(root).slice(0, 8);
  }
  family(project) {
    if (!project) return [];
    let f = null; try { f = this.resolver ? this.resolver.familyOf(project) : null; } catch (e) { f = null; }
    const list = (Array.isArray(f) ? f : f instanceof Set ? [...f] : []).map(String).filter(Boolean);
    return [...new Set([project, ...list].map(String))];
  }
  // The caller's project: given by the server, or else the one its conversation's latest turn ran with.
  projectOf(conv, project) {
    if (project !== undefined) return project || null;
    if (!conv) return null;
    const r = this.db.prepare('SELECT project FROM tc_turns WHERE conv_root=? AND project IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1').get(conv);
    return r ? r.project : null;
  }
  // " [대화 이름]" for a line of another conversation; nothing when the caller's conversation is unknown or the same.
  otherTag(root, conv) { return conv && root && root !== conv ? ' [' + this.convLabel(root) + ']' : ''; }

  // ---- links between conversations: a file reference to what another conversation's turn last changed ----
  linkable(key) {
    const k = String(key || '');
    if (!k) return false;
    const base = k.slice(k.lastIndexOf('/') + 1);
    if (/^readme/.test(base) || ['claude.md', 'agents.md', 'memory.md', '.agentchat-project.json'].includes(base) || base.endsWith('.jsonl')) return false;
    const p = '/' + k.replace(/^\/+/, '');
    return !['/.claude/projects/', '/memory/', '/handoff/', '/uploads/'].some(s => p.includes(s));
  }
  // The rule: the latest change of the file before this reference (refRowid = the reference's own tc_file_refs row), made by
  // any conversation, links only when it belongs to another conversation. After my conversation changed it, nothing links.
  linkRef(fromTurn, fromConv, seq, file, key, action, a, b, at, refRowid) {
    if (!fromConv || (action !== 'read' && action !== 'edit') || !this.linkable(key)) return 0;
    // r.at<=? is the index range bound (tc_refs_file(file_key, at)); the OR alone would make SQLite walk every newer reference.
    const to = this.db.prepare(`SELECT r.turn_id, t.conv_root FROM tc_file_refs r JOIN tc_turns t ON t.id=r.turn_id
      WHERE r.file_key=? AND r.at<=? AND r.action='edit' AND (r.at<? OR (r.at=? AND r.rowid<?)) ORDER BY r.at DESC, r.rowid DESC LIMIT 1`).get(key, at, at, at, Number(refRowid) || 0);
    if (!to || !to.conv_root || to.conv_root === fromConv) return 0;
    return Number(this.db.prepare('INSERT OR IGNORE INTO tc_links(from_turn,from_seq,to_turn,file_key,file,line_start,line_end,kind,at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(fromTurn, seq, to.turn_id, key, file, a == null ? null : a, b == null ? null : b, action === 'edit' ? 'edit-ref' : 'read-ref', at).changes) || 0;
  }
  // ---- storing ----
  putText(s) {
    const t = String(s == null ? '' : s);
    if (Buffer.byteLength(t, 'utf8') <= INLINE) return 'i:' + t;
    return 'o:' + this.objects.put(this.db, Buffer.from(t, 'utf8'));
  }
  getText(ref) {
    if (!ref) return '';
    if (ref.startsWith('i:')) return ref.slice(2);
    if (ref.startsWith('o:')) return this.objects.read(this.db, ref.slice(2)).toString('utf8');
    return '';
  }
  tx(fn) { this.db.exec('SAVEPOINT tc'); try { const r = fn(); this.db.exec('RELEASE tc'); return r; } catch (e) { try { this.db.exec('ROLLBACK TO tc; RELEASE tc'); } catch (x) { /* nothing to undo */ } throw e; } }

  // ---- capture, called by the chat server while a turn runs ----
  begin(job, { prompt, convRoot }) {
    const id = newId(), now = new Date().toISOString();
    const pref = this.putText(prompt);
    this.db.prepare(`INSERT INTO tc_turns(id,job_id,conv_root,session_id,resume_id,fresh_from,agent,model,effort,mode,kind,cwd,started_at,request,prompt_ref,prompt_bytes,entry_count,bytes,project)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,?)`).run(id, job.id || null, convRoot || null, job.resumeId || null, job.resumeId || null, job.freshFrom || null,
      job.agent || '', job.model || '', job.effort || '', job.mode || '', job.kind || (job.debateId ? 'debate' : 'chat'), job.cwd || '', job.startedAt || now,
      String(job.text || ''), pref, Buffer.byteLength(String(prompt || ''), 'utf8'), job.project ? String(job.project) : null);
    job.tc = { id, seq: 0, byTool: new Map(), t0: Date.now(), conv: convRoot || null, cwd: job.cwd || '', lastTool: null };
    return id;
  }
  // Only an open turn whose resume failed before dispatch may change its input.
  recoverCodexPrompt(job, prompt) {
    this.db.prepare(`UPDATE tc_turns SET fresh_from=resume_id, resume_id=NULL, session_id=NULL,
      conv_root=?, prompt_ref=?, prompt_bytes=? WHERE id=? AND agent='codex' AND job_id=?
      AND resume_id=? AND finished_at IS NULL AND entry_count=0`)
      .run(job.root, this.putText(prompt), Buffer.byteLength(prompt, 'utf8'), job.tc.id, job.id, job.freshFrom);
  }
  step(job, s) {
    const tc = job.tc; if (!tc || !s) return;
    try {
      if (s.kind === 'tool') {
        if (s.id && tc.byTool.has(s.id)) { // the result came first (Antigravity print mode), or the same call is reported twice
          const e = tc.byTool.get(s.id);
          if (!e.label) this.db.prepare('UPDATE tc_entries SET tool=?, tool_kind=?, label=? WHERE turn_id=? AND seq=?').run(s.tool || e.tool || '', toolKind(s.tool, s.label), oneLine(s.label, 300), tc.id, e.seq);
          if (s.state && s.state !== 'run' && !e.done) this.db.prepare('UPDATE tc_entries SET status=? WHERE turn_id=? AND seq=?').run(statusOf(s.state), tc.id, e.seq);
          return;
        }
        if (!s.id && tc.lastTool && tc.lastTool.orphan && !tc.lastTool.label) { // a result without a step: give it this step's name
          const e = tc.lastTool; e.label = s.label; e.orphan = false;
          this.db.prepare('UPDATE tc_entries SET tool=?, tool_kind=?, label=? WHERE turn_id=? AND seq=?').run(s.tool || '', toolKind(s.tool, s.label), oneLine(s.label, 300), tc.id, e.seq);
          return;
        }
        const seq = ++tc.seq;
        const inputText = s.input != null ? (typeof s.input === 'string' ? s.input : JSON.stringify(s.input)) : String(s.detail || '');
        const e = { seq, tool: s.tool || '', kind: toolKind(s.tool, s.label), input: s.input && typeof s.input === 'object' ? s.input : null, detail: String(s.detail || ''), label: s.label || '', at: Date.now() - tc.t0, done: false };
        this.db.prepare(`INSERT INTO tc_entries(turn_id,seq,kind,tool,tool_kind,tool_id,label,input_ref,input_bytes,input_head,status,at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(tc.id, seq, 'tool', e.tool, e.kind, s.id || null, oneLine(s.label, 300), this.putText(inputText), Buffer.byteLength(inputText, 'utf8'), oneLine(s.detail || inputText, HEAD), s.state && s.state !== 'run' ? statusOf(s.state) : 'run', e.at);
        if (s.id) tc.byTool.set(s.id, e);
        tc.lastTool = e;
        // reads and searches are known from the input alone; edits get their lines once the result says the change landed
        if (e.kind === 'read' || e.kind === 'search') this.addRefs(job, e, null);
      } else if (s.kind === 'say' || s.kind === 'think') {
        const text = String(s.detail || s.label || ''); if (!text.trim()) return;
        const seq = ++tc.seq;
        this.db.prepare(`INSERT INTO tc_entries(turn_id,seq,kind,label,output_ref,output_bytes,output_lines,status,at_ms,summary) VALUES(?,?,?,?,?,?,?,?,?,?)`)
          .run(tc.id, seq, s.kind, oneLine(text.split('\n')[0], 300), this.putText(text), Buffer.byteLength(text, 'utf8'), text.split('\n').length, 'done', Date.now() - tc.t0, oneLine(text, 160));
        this.db.prepare('INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES(?,?,?,?)').run(tc.id, seq, tc.conv, ftsText(text));
      }
    } catch (e) { /* the record is a convenience: a turn never fails over it */ }
  }
  toolState(job, id, state) {
    const tc = job.tc; if (!tc || !id) return;
    const e = tc.byTool.get(id); if (!e || e.done) return;
    try { this.db.prepare('UPDATE tc_entries SET status=? WHERE turn_id=? AND seq=?').run(statusOf(state), tc.id, e.seq); } catch (x) { /* ignore */ }
  }
  toolResult(job, id, state, content, exitCode) {
    const tc = job.tc; if (!tc) return;
    try {
      let e = id ? tc.byTool.get(id) : null;
      if (!e) { // a result whose call was not reported as a step (yet)
        const seq = ++tc.seq;
        e = { seq, tool: '', kind: 'other', input: null, detail: '', label: '', at: Date.now() - tc.t0, done: false, orphan: true };
        this.db.prepare('INSERT INTO tc_entries(turn_id,seq,kind,tool_id,status,at_ms) VALUES(?,?,?,?,?,?)').run(tc.id, seq, 'tool', id || null, 'run', e.at);
        if (id) tc.byTool.set(id, e);
        tc.lastTool = e;
      }
      const text = textOf(content);
      const lines = text ? text.split('\n').length : 0;
      const st = statusOf(state), code = exitCode == null || exitCode === '' ? null : Number(exitCode);
      e.done = true; e.out = { tail: lastLine(text), err: errLine(text), lines };
      if (e.kind === 'edit') this.addRefs(job, e, text);
      const summary = this.summaryOf(job, e, st, code);
      this.db.prepare('UPDATE tc_entries SET output_ref=?, output_bytes=?, output_lines=?, status=?, exit_code=?, ms=?, summary=? WHERE turn_id=? AND seq=?')
        .run(this.putText(text), Buffer.byteLength(text, 'utf8'), lines, st === 'run' ? 'done' : st, Number.isFinite(code) ? code : null, Math.max(0, Date.now() - tc.t0 - e.at), summary, tc.id, e.seq);
      this.db.prepare('INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES(?,?,?,?)').run(tc.id, e.seq, tc.conv, oneLine(e.label, 300) + '\n' + summary + '\n' + (e.detail || '').slice(0, 2000) + '\n' + ftsText(text));
    } catch (x) { /* ignore */ }
  }
  addRefs(job, e, resultText) {
    const tc = job.tc, i = e.input || {}, cwd = tc.cwd, now = new Date().toISOString();
    const out = [];
    const abs = f => { let x = normFile(f); if (!x) return ''; if (!/^[A-Za-z]:\//.test(x) && !x.startsWith('/') && cwd) x = normFile(path.join(cwd, x)); return x; };
    const add = (f, action, a, b) => { const x = abs(f); if (x) out.push({ file: x, action, a: a || null, b: b || null }); };
    if (e.kind === 'read') {
      const f = i.file_path || i.path || i.Path || i.AbsolutePath || i.TargetFile || i.notebook_path || (!e.input && e.detail);
      const off = Number(i.offset) || Number(i.StartLine) || 0, lim = Number(i.limit) || 0, endL = Number(i.EndLine) || 0;
      add(f, 'read', off || (lim ? 1 : null), endL || (lim ? (off || 1) + lim - 1 : null));
    } else if (e.kind === 'search') {
      add(i.path || i.Path || i.SearchDirectory || i.SearchPath || i.directory, 'search');
    } else if (e.kind === 'edit') {
      if (Array.isArray(i.changes)) for (const c of i.changes) { const [a, b] = hunkRange(c.diff || c.unified_diff || ''); add(c.path, 'edit', a, b); }
      else {
        const f = i.file_path || i.notebook_path || i.path || i.Path || i.TargetFile || i.AbsolutePath || (!e.input && e.detail);
        const x = abs(f); let text = null;
        if (x) { try { text = fs.readFileSync(x, 'utf8'); } catch (err) { text = null; } }
        const news = Array.isArray(i.edits) ? i.edits.map(d => d && d.new_string).filter(Boolean) : i.new_string ? [i.new_string] : i.ReplacementContent ? [i.ReplacementContent] : [];
        if (news.length) for (const n of news) { const [a, b] = locate(text, n); add(f, 'edit', a, b); }
        else add(f, 'edit');
      }
    }
    if (!out.length) return;
    const ins = this.db.prepare('INSERT INTO tc_file_refs(turn_id,seq,file,file_key,action,line_start,line_end,at) VALUES(?,?,?,?,?,?,?,?)');
    const rowids = out.map(r => Number(ins.run(tc.id, e.seq, r.file, fileKey(r.file), r.action, r.a, r.b, now).lastInsertRowid));
    out.forEach((r, k) => { try { this.linkRef(tc.id, tc.conv, e.seq, r.file, fileKey(r.file), r.action, r.a, r.b, now, rowids[k]); } catch (x) { /* a link is a convenience */ } });
    e.refs = out;
    this.db.prepare('UPDATE tc_entries SET files_json=? WHERE turn_id=? AND seq=?').run(JSON.stringify(out.map(r => ({ file: r.file, action: r.action, lines: r.a ? [r.a, r.b] : null }))), tc.id, e.seq);
  }
  summaryOf(job, e, st, code) {
    const i = e.input || {}, rel = f => this.rel(f, job.tc.cwd), range = r => (r && r.a ? ' ' + r.a + (r.b && r.b !== r.a ? '~' + r.b : '') + '줄' : '');
    const out = e.out || {}, tail = oneLine(out.err || out.tail, 90), fail = st === 'fail' ? ' · 실패' : '';
    switch (e.kind) {
      case 'exec': return oneLine(i.command || i.CommandLine || i.cmd || e.detail || e.label, 120) + (Number.isFinite(code) ? ' · 종료 ' + code : '') + fail + (tail ? ' · ' + tail : '');
      case 'read': return (e.refs && e.refs[0] ? rel(e.refs[0].file) + range(e.refs[0]) : oneLine(e.detail || e.label, 120)) + fail + (out.lines ? ' · ' + out.lines + '줄' : '');
      case 'edit': return (e.refs && e.refs.length ? e.refs.map(r => rel(r.file) + range(r)).slice(0, 3).join(', ') : oneLine(e.detail || e.label, 120)) + fail;
      case 'search': return oneLine(i.pattern || i.query || i.Query || i.SearchPattern || e.detail || e.label, 100) + fail + (out.lines ? ' · 결과 ' + out.lines + '줄' : '');
      case 'web': return oneLine(i.url || i.query || i.Url || i.Query || e.detail || e.label, 120) + fail;
      default: return oneLine(e.label || e.tool, 80) + (e.detail && e.detail !== e.label ? ' · ' + oneLine(e.detail, 80) : '') + fail + (tail ? ' · ' + tail : '');
    }
  }
  finish(job, { ok, error, finalText, usage, ctxTokens, vcsId, files, labels, convRoot }) {
    const tc = job.tc; if (!tc) return null;
    try {
      const answer = String(finalText || '');
      const u = usage || {};
      if (!labels) { try { labels = Object.fromEntries(require('./studio-context-index').extractAutoLabels({ requestText: String(job.text || ''), answerText: answer, ok: ok !== false })); } catch (e) { labels = {}; } }
      const ctx = Number(ctxTokens) || Number(u.ctx) || (u.turns ? Math.round(((Number(u.input) || 0) + (Number(u.cached) || 0) + (Number(u.cache_write) || 0)) / Math.max(1, Number(u.turns) || 1)) : 0);
      const refFiles = this.db.prepare('SELECT DISTINCT file FROM tc_file_refs WHERE turn_id=?').all(tc.id).map(r => r.file);
      const allFiles = [...new Set([...refFiles, ...(files || []).map(normFile)])].slice(0, 200);
      const bytes = this.db.prepare('SELECT COALESCE(SUM(COALESCE(input_bytes,0)+COALESCE(output_bytes,0)),0) n, COUNT(*) c FROM tc_entries WHERE turn_id=?').get(tc.id);
      this.tx(() => {
        this.db.prepare(`UPDATE tc_turns SET vcs_id=?, session_id=COALESCE(?, session_id), conv_root=COALESCE(conv_root, ?), finished_at=?, ok=?, error=?, answer_ref=?, answer_bytes=?, answer_head=?, usage_json=?, ctx_tokens=?,
          labels_json=?, files_json=?, entry_count=?, bytes=?, model=COALESCE(NULLIF(?,''), model) WHERE id=?`)
          .run(vcsId || null, job.sessionId || null, convRoot || null, job.finishedAt || new Date().toISOString(), ok ? 1 : 0, error || null, this.putText(answer), Buffer.byteLength(answer, 'utf8'), oneLine(answer, HEAD),
            usage ? JSON.stringify(usage) : null, ctx || null, JSON.stringify(labels || {}), JSON.stringify(allFiles), bytes.c, bytes.n, job.modelSeen || (usage && usage.model) || '', tc.id);
        this.db.prepare("UPDATE tc_entries SET status=? WHERE turn_id=? AND status='run'").run(ok ? 'done' : 'stop', tc.id);
        this.db.prepare('INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES(?,?,?,?)').run(tc.id, 0, convRoot || tc.conv, ftsText(String(job.text || '') + '\n' + answer));
      });
      job.tcId = tc.id;
      return tc.id;
    } catch (e) { return null; } finally { job.tc = null; }
  }

  // ---- reading ----
  rel(file, cwd) {
    const f = normFile(file), c = normFile(cwd || '');
    if (c && f.toLowerCase().startsWith(c.toLowerCase() + '/')) return f.slice(c.length + 1);
    return f;
  }
  shortId(t) { return String(t.vcs_id || t.id).slice(0, 8); }
  resolveTurn(ref, { hiddenConvs } = {}) {
    const m = /^v?([0-9a-f]{4,32})/i.exec(String(ref || '').trim()); if (!m) throw Error('버전 참조 형식은 v<8자리> 또는 v<8자리>#<번호>입니다');
    const p = m[1].toLowerCase() + '%';
    const visible = visibility(hiddenConvs);
    const rows = this.db.prepare(`SELECT t.* FROM tc_turns t WHERE (t.vcs_id LIKE ? OR t.id LIKE ?)${visible.sql} ORDER BY t.started_at DESC, t.rowid DESC LIMIT 1`).all(p, p, ...visible.args);
    if (!rows.length) {
      const alias = this.db.prepare(`SELECT t.* FROM detached_versions d JOIN tc_turns t ON t.id=d.turn_id WHERE d.version LIKE ?${visible.sql} ORDER BY t.started_at DESC LIMIT 1`).get(p, ...visible.args);
      if (alias) return alias;
      throw Error('버전을 찾을 수 없습니다: ' + ref);
    }
    return rows[0];
  }
  parseRef(ref, ctx) { const m = /#(-?\d+)\s*$/.exec(String(ref || '')); return { turn: this.resolveTurn(ref, ctx), seq: m ? Number(m[1]) : null }; }
  // project: the family of the caller's project (its own conversation included, also turns recorded before projects existed);
  // without a project it is the same as conversation.
  scopeWhere(scope, conv, cwd, project, hiddenConvs) {
    const visible = visibility(hiddenConvs);
    const where = (sql, args = []) => ({ sql: sql + visible.sql, args: [...args, ...visible.args] });
    if (scope === 'all') return where('1=1');
    if (scope === 'folder') return where('lower(t.cwd)=lower(?)', [cwd || '']);
    if (scope === 'project') {
      const fam = this.family(this.projectOf(conv, project));
      if (fam.length) return where(`(t.project IN (${fam.map(() => '?').join(',')}) OR t.conv_root=?)`, [...fam, conv || '']);
    }
    return where('t.conv_root=?', [conv || '']);
  }
  turnLine(t) {
    const when = String(t.started_at || '').replace('T', ' ').slice(5, 16);
    let labels = []; try { labels = Object.keys(JSON.parse(t.labels_json || '{}')); } catch (e) { /* none */ }
    let files = 0; try { files = JSON.parse(t.files_json || '[]').length; } catch (e) { /* none */ }
    const state = t.finished_at ? (t.ok ? '' : ' · 실패') : ' · 진행 중';
    return `v${this.shortId(t)}  ${when}  ${AGENT_NAME[t.agent] || t.agent}${t.model ? '(' + t.model + ')' : ''}  "${oneLine(t.request, 70)}"${labels.length ? '  [' + labels.slice(0, 4).join('·') + ']' : ''}  파일 ${files} · 항목 ${t.entry_count || 0} · 약 ${tokensOfBytes(t.bytes)}토큰${t.fresh_from ? ' · 새 세션' : ''}${state}`;
  }
  entryLine(t, e, cwd) {
    let stale = '';
    if (e.files_json && (e.tool_kind === 'read' || e.tool_kind === 'search')) {
      try { for (const r of JSON.parse(e.files_json)) { if (this.changedSince(r.file, t.finished_at || t.started_at)) { stale = ' · 이후 바뀜'; break; } } } catch (x) { /* ignore */ }
    }
    const size = (Number(e.input_bytes) || 0) + (Number(e.output_bytes) || 0);
    const what = e.kind === 'tool' ? (KIND_NAME[e.tool_kind] || '도구') + (e.tool && !/^(Read|Edit|Write|Bash|PowerShell|Grep|Glob)$/.test(e.tool) ? '(' + oneLine(e.tool, 30) + ')' : '') : KIND_NAME[e.kind] || e.kind;
    const st = e.status === 'fail' ? ' · 실패' : e.status === 'stop' ? ' · 중단' : e.status === 'run' ? ' · 진행 중' : '';
    return `v${this.shortId(t)}#${e.seq}  ${what}  ${oneLine(e.summary || e.label || e.input_head, 140)}${st} · 약 ${tokensOfBytes(size)}토큰${stale}`;
  }
  changedSince(file, iso) {
    try { const st = fs.statSync(file); return st.mtimeMs > Date.parse(iso) + 1000; } catch (e) { return false; }
  }
  toc({ conv, cwd, project, hiddenConvs, scope = 'conversation', limit = 20, before = null } = {}) {
    const w = this.scopeWhere(scope, conv, cwd, project, hiddenConvs);
    const rows = this.db.prepare(`SELECT * FROM tc_turns t WHERE ${w.sql}${before ? ' AND t.started_at < ?' : ''} ORDER BY t.started_at DESC, t.rowid DESC LIMIT ?`).all(...w.args, ...(before ? [before] : []), Math.min(Number(limit) || 20, 200) + 1);
    const more = rows.length > (Number(limit) || 20); if (more) rows.pop();
    const tag = scope === 'conversation' ? () => '' : t => this.otherTag(t.conv_root, conv);
    return { scope, lines: rows.reverse().map(t => this.turnLine(t) + tag(t)), more, next_before: more && rows.length ? rows[0].started_at : null };
  }
  version(ref, ctx) {
    const t = this.resolveTurn(ref, ctx);
    const es = this.db.prepare('SELECT * FROM tc_entries WHERE turn_id=? ORDER BY seq').all(t.id);
    const lines = [`v${this.shortId(t)}#0  요청  "${oneLine(t.request, 160)}" · 약 ${tokensOf(t.request)}토큰 (보낸 프롬프트 전문은 part=prompt, 약 ${tokensOfBytes(t.prompt_bytes)}토큰)`];
    for (const e of es) lines.push(this.entryLine(t, e, t.cwd));
    if (t.finished_at) lines.push(`v${this.shortId(t)}#답  답  "${oneLine(t.answer_head, 140)}" · 약 ${tokensOfBytes(t.answer_bytes)}토큰 (part=answer)`);
    let usage = null; try { usage = JSON.parse(t.usage_json || 'null'); } catch (e) { /* none */ }
    return { version: 'v' + this.shortId(t), turn: this.turnLine(t), context_tokens: t.ctx_tokens || null, usage, lines };
  }
  file({ file, symbol = '', conv, cwd, project, hiddenConvs, scope = 'all', limit = 40 } = {}) {
    const q = fileKey(file); if (!q) throw Error('file이 필요합니다');
    const w = this.scopeWhere(scope, conv, cwd, project, hiddenConvs);
    const like = '%/' + q.replace(/^\/+/, '').replace(/[\\%_]/g, '\\$&');
    const rows = this.db.prepare(`SELECT r.*, t.started_at ts, t.finished_at tf, t.request req, t.id tid, t.vcs_id vid, t.cwd tcwd, t.conv_root tconv FROM tc_file_refs r JOIN tc_turns t ON t.id=r.turn_id
      WHERE (r.file_key=? OR r.file_key LIKE ? ESCAPE '\\') AND ${w.sql} ORDER BY r.at DESC, r.rowid DESC LIMIT 500`).all(q, like, ...w.args);
    if (!rows.length) return { file, lines: [], note: '이 파일을 다룬 기록이 없습니다' };
    const actual = rows[0].file;
    let range = null, symbols = null;
    if (symbol) {
      const syms = symbolsOf(actual);
      const want = String(symbol).toLowerCase();
      const hit = syms.find(s => s.name.toLowerCase() === want) || syms.find(s => s.name.toLowerCase().endsWith('.' + want)) || syms.find(s => s.name.toLowerCase().includes(want));
      if (!hit) return { file: actual, lines: [], note: '함수를 찾지 못했습니다', symbols: syms.slice(0, 60).map(s => `${s.name} ${s.start}~${s.end}줄`) };
      range = hit; symbols = [`${hit.name} ${hit.start}~${hit.end}줄 (지금 파일 기준)`];
    }
    const sel = rows.filter(r => !range || r.line_start == null || (r.line_start <= range.end && (r.line_end || r.line_start) >= range.start));
    const act = { read: '읽음', edit: '고침', search: '검색' };
    const lines = sel.slice(0, Math.min(Number(limit) || 40, 200)).map(r => {
      const stale = (r.action !== 'edit' && this.changedSince(r.file, r.tf || r.ts)) ? ' · 이후 바뀜' : '';
      const where = r.line_start ? ` ${r.line_start}${r.line_end && r.line_end !== r.line_start ? '~' + r.line_end : ''}줄` : ' (파일 전체)';
      return `v${String(r.vid || r.tid).slice(0, 8)}#${r.seq}  ${act[r.action] || r.action}${where}  ${String(r.ts || '').replace('T', ' ').slice(5, 16)}  "${oneLine(r.req, 60)}"${stale}${this.otherTag(r.tconv, conv)}`;
    });
    const editedIn = [...new Set(sel.filter(r => r.action === 'edit').map(r => 'v' + String(r.vid || r.tid).slice(0, 8)))].slice(0, 12);
    return { file: actual, symbol: symbols, edited_in: editedIn, lines, more: sel.length > lines.length };
  }
  search({ query, conv, cwd, project, hiddenConvs, scope = 'conversation', kind = '', limit = 15 } = {}) {
    const q = String(query || '').trim(); if (!q) throw Error('query가 필요합니다');
    const w = this.scopeWhere(scope, conv, cwd, project, hiddenConvs);
    const lim = Math.min(Number(limit) || 15, 100);
    let rows;
    if (q.length >= 3) {
      const phrase = '"' + q.replace(/"/g, '""') + '"';
      rows = this.db.prepare(`SELECT f.turn_id, f.seq, snippet(tc_fts, 3, '[', ']', '…', 14) snip FROM tc_fts f JOIN tc_turns t ON t.id=f.turn_id WHERE tc_fts MATCH ? AND ${w.sql} ORDER BY t.started_at DESC LIMIT ?`).all(phrase, ...w.args, lim * 3);
    } else {
      rows = this.db.prepare(`SELECT f.turn_id, f.seq, substr(f.text, max(1, instr(f.text, ?) - 40), 120) snip FROM tc_fts f JOIN tc_turns t ON t.id=f.turn_id WHERE instr(f.text, ?) > 0 AND ${w.sql} ORDER BY t.started_at DESC LIMIT ?`).all(q, q, ...w.args, lim * 3);
    }
    const out = [];
    for (const r of rows) {
      const t = this.db.prepare('SELECT * FROM tc_turns WHERE id=?').get(r.turn_id); if (!t) continue;
      const e = r.seq ? this.db.prepare('SELECT * FROM tc_entries WHERE turn_id=? AND seq=?').get(r.turn_id, r.seq) : null;
      if (kind && (!e || (e.tool_kind !== kind && e.kind !== kind))) continue;
      out.push(`v${this.shortId(t)}#${r.seq || 0}  ${e ? (KIND_NAME[e.tool_kind] || KIND_NAME[e.kind] || e.kind) : '요청·답'}  ${oneLine(r.snip, 200)}${this.otherTag(t.conv_root, conv)}`);
      if (out.length >= lim) break;
    }
    return { query: q, scope, lines: out };
  }
  open({ ref, hiddenConvs, part = '', lines = '', grep = '', context = 2, head = 0, tail = 0, max_tokens = 4000 } = {}) {
    const { turn: t, seq } = this.parseRef(ref, { hiddenConvs });
    let text = '', label = '';
    const p = String(part || '').toLowerCase();
    if (seq == null || seq === 0 || ['request', 'prompt', 'answer'].includes(p)) {
      if (p === 'prompt') { text = this.getText(t.prompt_ref); label = '보낸 프롬프트'; }
      else if (p === 'answer' || (seq == null && !p)) { text = this.getText(t.answer_ref); label = '답'; }
      else { text = String(t.request || ''); label = '요청'; }
    } else {
      const e = this.db.prepare('SELECT * FROM tc_entries WHERE turn_id=? AND seq=?').get(t.id, seq);
      if (!e) throw Error('항목을 찾을 수 없습니다: ' + ref);
      if (p === 'input') { text = this.getText(e.input_ref); label = '입력'; }
      else { text = this.getText(e.output_ref) || this.getText(e.input_ref); label = e.kind === 'tool' ? '결과' : KIND_NAME[e.kind] || e.kind; }
    }
    const all = text.split('\n'); const total = all.length;
    let picked = all.map((l, i) => ({ n: i + 1, l })), how = '전체';
    const m = /^(\d+)\s*[-~:]\s*(\d+)?$/.exec(String(lines || '').trim());
    if (m) { const a = Math.max(1, Number(m[1])), b = Math.min(total, Number(m[2] || total)); picked = picked.slice(a - 1, b); how = `${a}~${b}줄`; }
    if (grep) {
      let re; try { const g = /^\/(.*)\/([a-z]*)$/i.exec(String(grep)); re = g ? new RegExp(g[1], g[2].replace('g', '')) : new RegExp(String(grep).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); } catch (e) { throw Error('grep 형식이 잘못되었습니다'); }
      const keep = new Set(); const c = Math.min(Math.max(Number(context) || 0, 0), 20);
      picked.forEach((x, i) => { if (re.test(x.l)) for (let k = Math.max(0, i - c); k <= Math.min(picked.length - 1, i + c); k++) keep.add(k); });
      picked = picked.filter((x, i) => keep.has(i)); how += ` · "${grep}" 일치 부분`;
    }
    if (Number(head) > 0) { picked = picked.slice(0, Number(head)); how += ` · 앞 ${head}줄`; }
    else if (Number(tail) > 0) { picked = picked.slice(-Number(tail)); how += ` · 끝 ${tail}줄`; }
    const cap = Math.min(Math.max(Number(max_tokens) || 4000, 200), 60000) * 3.5;
    let out = '', bytes = 0, cut = false, prev = 0;
    for (const x of picked) {
      const line = (grep && prev && x.n !== prev + 1 ? '…\n' : '') + x.n + ': ' + x.l + '\n';
      bytes += Buffer.byteLength(line, 'utf8'); if (bytes > cap) { cut = true; break; }
      out += line; prev = x.n;
    }
    return { ref: `v${this.shortId(t)}${seq != null ? '#' + seq : ''}`, part: label, total_lines: total, total_tokens: tokensOf(text), shown: how + (cut ? ' (최대 토큰에서 잘림: lines·grep·head·tail로 좁혀 다시 여세요)' : ''), text: out };
  }
  // What this version took from other conversations (files they last changed) and what other conversations took from it.
  refs({ ref, hiddenConvs, limit = 40 } = {}) {
    const visible = visibility(hiddenConvs, 'o');
    const t = this.resolveTurn(ref, { hiddenConvs }), me = 'v' + this.shortId(t), lim = Math.min(Number(limit) || 40, 200);
    const where = l => (l.line_start ? ` ${l.line_start}${l.line_end && l.line_end !== l.line_start ? '~' + l.line_end : ''}줄` : ' (파일 전체)');
    const how = l => (l.kind === 'edit-ref' ? '고침' : '읽음');
    const pick = 'l.*, o.id oid, o.vcs_id ovid, o.conv_root oconv, o.cwd ocwd';
    const outRows = this.db.prepare(`SELECT ${pick} FROM tc_links l JOIN tc_turns o ON o.id=l.to_turn WHERE l.from_turn=?${visible.sql} ORDER BY l.from_seq, l.rowid LIMIT ?`).all(t.id, ...visible.args, lim + 1);
    const inRows = this.db.prepare(`SELECT ${pick} FROM tc_links l JOIN tc_turns o ON o.id=l.from_turn WHERE l.to_turn=?${visible.sql} ORDER BY l.at, l.rowid LIMIT ?`).all(t.id, ...visible.args, lim + 1);
    const lines = [];
    for (const l of outRows.slice(0, lim)) lines.push(`${me}#${l.from_seq}  참조: 대화 ${this.convLabel(l.oconv)}의 v${String(l.ovid || l.oid).slice(0, 8)} · ${this.rel(l.file, t.cwd)}${where(l)} (${how(l)})`);
    for (const l of inRows.slice(0, lim)) lines.push(`${me}  참조됨: 대화 ${this.convLabel(l.oconv)}의 v${String(l.ovid || l.oid).slice(0, 8)}#${l.from_seq} · ${this.rel(l.file, l.ocwd)}${where(l)} (${how(l)})`);
    return { version: me, lines, outgoing: Math.min(outRows.length, lim), incoming: Math.min(inRows.length, lim), more: outRows.length > lim || inRows.length > lim, ...(lines.length ? {} : { note: '다른 대화와 주고받은 파일 참조가 없습니다' }) };
  }
  // A job id is a short process-local identifier. Never use it alone to
  // splice context entries into a saved turn, even in a merged backup.
  displayTail(record) {
    const { jobId, agent, session_id, started, ts, steps } = record;
    if (!jobId || !agent || !session_id || !started || !ts || !steps?.length) return [];
    const turns = this.db.prepare(`SELECT id FROM tc_turns WHERE job_id=? AND agent=? AND COALESCE(session_id,conv_root)=?
      AND started_at=? AND finished_at=? AND entry_count>? LIMIT 2`).all(jobId, agent, session_id, started, ts, steps.length);
    if (turns.length !== 1) return [];
    const entries = this.db.prepare(`SELECT seq,kind,tool,tool_id,label,status,at_ms,ms,summary,
      CASE WHEN kind IN ('say','think') THEN output_ref END AS text_ref
      FROM tc_entries WHERE turn_id=? ORDER BY seq`).all(turns[0].id);
    // Some providers report a result without a start, omit summaries or
    // combine duplicate calls. A shifted prefix cannot be joined safely.
    if (entries.length <= steps.length || entries.some((e, i) => e.seq !== i + 1)) return [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i], e = entries[i];
      if (!s || s.kind !== e.kind || s.n !== i) return [];
      if (s.kind === 'tool') {
        if (String(s.id || '') !== (e.tool_id || '') || (s.tool || '') !== (e.tool || '')) return [];
        if (!s.id && oneLine(s.label, 300) !== e.label) return [];
      } else if (oneLine(String(s.detail || s.label || '').split('\n')[0], 300) !== e.label) return [];
    }
    // The chat list has never included raw tool inputs or outputs. The
    // version viewer requests those separately, for the visible rows only.
    return entries.slice(steps.length).map(e => {
      let detail = '';
      if (e.kind === 'say' || e.kind === 'think') {
        try { detail = this.getText(e.text_ref) || e.summary || ''; } catch { detail = e.summary || ''; }
        if (detail.length > 6000) detail = detail.slice(0, 6000) + ' …';
      }
      return { n: e.seq - 1, at: Math.max(0, e.at_ms || 0), kind: e.kind, tool: e.tool || '',
        label: e.label || e.tool || '', detail, id: e.tool_id || '', state: e.status || 'done',
        ...(e.ms == null ? {} : { ms: e.ms }) };
    });
  }

  // Match the whole prefix to keep repeated labels and id-less tools in
  // order, but only open object bodies for calls on the requested page.
  pageTools(turn, { record, offset, limit }) {
    const ids = new Map(), loose = new Map();
    const key = s => oneLine(s, 300).replace(/ …$/, '').slice(0, 120);
    for (const e of this.db.prepare("SELECT seq,tool_id,label FROM tc_entries WHERE turn_id=? AND kind='tool' ORDER BY seq").iterate(turn)) {
      if (e.tool_id && !ids.has(e.tool_id)) ids.set(e.tool_id, e.seq);
      else {
        const k = key(e.label);
        if (!loose.has(k)) loose.set(k, { list: [], next: 0 });
        loose.get(k).list.push(e.seq);
      }
    }
    const rows = [], read = this.db.prepare('SELECT * FROM tc_entries WHERE turn_id=? AND seq=?');
    for (let i = 0; i < Math.min(record.steps.length, offset + limit); i++) {
      const step = record.steps[i];
      if (step?.kind !== 'tool') continue;
      const id = String(step.id || '');
      let seq = ids.get(id);
      if (seq) ids.delete(id);
      else {
        const bucket = loose.get(key(step.label));
        if (bucket) seq = bucket.list[bucket.next++];
      }
      if (seq && i >= offset) rows.push({ ...read.get(turn, seq), position: i });
    }
    return rows;
  }
  // The tool calls of one turn for the step list of the page's 작업 기록 (대화별 통합 기록): what each call was given and what
  // came back, matched to the list's rows by tool call id. job = the chat server's job id (tc_turns.job_id). Outputs are cut to
  // `clip` characters and each input string to 2000 (head and tail kept); seq opens one call whole.
  jobSteps({ job, seq = null, clip = 3000, page = null } = {}) {
    const id = String(job || '').trim(); if (!id) throw Error('job이 필요합니다');
    let t;
    if (page) {
      const r = page.record;
      // The live session may not have an id yet. Only the server's own job
      // can supply its context id. A finished turn has both timestamps.
      if (r.contextId) {
        t = this.db.prepare('SELECT id,vcs_id FROM tc_turns WHERE id=? AND job_id=? AND agent=? AND started_at=?')
          .get(r.contextId, id, r.agent, r.started);
      } else if (r.agent && r.started && r.ts && r.session_id) {
        const matches = this.db.prepare(`SELECT id,vcs_id FROM tc_turns WHERE job_id=? AND agent=? AND started_at=?
          AND finished_at=? AND COALESCE(session_id,conv_root)=? LIMIT 2`).all(id, r.agent, r.started, r.ts, r.session_id);
        if (matches.length === 1) t = matches[0];
      }
    } else {
      t = this.db.prepare('SELECT id, vcs_id FROM tc_turns WHERE job_id=? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(id);
    }
    if (!t) return { job: id, version: null, entries: [] };
    const one = page ? page.whole && page.limit === 1 : seq != null && String(seq) !== '';
    const rows = page ? this.pageTools(t.id, page) : one ? this.db.prepare("SELECT * FROM tc_entries WHERE turn_id=? AND seq=? AND kind='tool'").all(t.id, Number(seq))
      : this.db.prepare("SELECT * FROM tc_entries WHERE turn_id=? AND kind='tool' ORDER BY seq").all(t.id);
    const outCap = one ? STEP_WHOLE : Math.min(Math.max(Number(clip) || 3000, 400), 20000), inCap = one ? STEP_WHOLE : 2000;
    const entries = rows.map(e => {
      const inFlag = { cut: false }, outFlag = { cut: false };
      const raw = this.getText(e.input_ref);
      let input; try { input = JSON.parse(raw); } catch (x) { input = raw; }
      if (input && typeof input === 'object' && !Array.isArray(input)) { delete input.aggregatedOutput; delete input.aggregated_output; } // Codex items carry their output too
      input = clipValue(input, inCap, inFlag);
      const output = clipValue(this.getText(e.output_ref), outCap, outFlag);
      return { ...(page ? { position: e.position } : {}), seq: e.seq, toolId: e.tool_id || '', tool: e.tool || '', kind: e.tool_kind || 'other', label: e.label || '', status: e.status || '',
        exitCode: e.exit_code == null ? null : e.exit_code, ms: e.ms == null ? null : e.ms, input, inputCut: inFlag.cut, output, outputCut: outFlag.cut,
        outputLines: e.output_lines || 0, outputBytes: e.output_bytes || 0, done: e.output_ref != null };
    });
    return { job: id, version: 'v' + this.shortId(t), entries };
  }
  // ---- deleting a conversation (live-view.js POST /api/delete) ----
  // list = [{ id, until }]: the turns of session id (or of the conversation whose root it is, or that resumed it without getting a
  // session of their own) that started at or before until, with their entries, file references, search rows and links in both
  // directions. Safe to run again. The stored objects their o: references point to stay: the object table is shared with the work
  // versions and deduplicated, and nothing collects unreferenced objects, so deleting one here could break a version or another turn.
  deleteTurns(list) {
    const q = this.db.prepare("SELECT id FROM tc_turns WHERE (session_id=? OR conv_root=? OR (session_id IS NULL AND resume_id=?)) AND COALESCE(started_at,'')<=?");
    const turns = new Set();
    for (const x of list || []) { if (!x || !x.id) continue; const id = String(x.id); for (const r of q.all(id, id, id, String(x.until || ''))) turns.add(r.id); }
    if (!turns.size) return 0;
    this.tx(() => {
      for (const t of turns) {
        this.db.prepare('DELETE FROM tc_entries WHERE turn_id=?').run(t);
        this.db.prepare('DELETE FROM tc_file_refs WHERE turn_id=?').run(t);
        this.db.prepare('DELETE FROM tc_fts WHERE turn_id=?').run(t);
        this.db.prepare('DELETE FROM tc_links WHERE from_turn=? OR to_turn=?').run(t, t);
        this.db.prepare('DELETE FROM tc_turns WHERE id=?').run(t);
      }
    });
    return turns.size;
  }
  // ---- filling older records (the records migration calls these; both are safe to run again) ----
  // Fill-only by default (the migration); overwrite: true moves every turn of the conversation (a user reassignment).
  setProjectForConversation(convRoot, project, { overwrite = false } = {}) {
    if (!convRoot || !project) return 0;
    const sql = overwrite ? 'UPDATE tc_turns SET project=? WHERE conv_root=? AND (project IS NULL OR project<>?)'
      : 'UPDATE tc_turns SET project=? WHERE conv_root=? AND project IS NULL';
    const args = overwrite ? [String(project), String(convRoot), String(project)] : [String(project), String(convRoot)];
    return Number(this.db.prepare(sql).run(...args).changes) || 0;
  }
  // Links for file references recorded before links existed. after = the last rowid of tc_file_refs seen, to go on in chunks.
  backfillLinks({ limit = 0, after = 0 } = {}) {
    const lim = Number(limit) > 0 ? Number(limit) : -1;
    const rows = this.db.prepare(`SELECT r.rowid rid, r.turn_id, r.seq, r.file, r.file_key, r.action, r.line_start, r.line_end, r.at, t.conv_root FROM tc_file_refs r JOIN tc_turns t ON t.id=r.turn_id
      WHERE r.rowid>? AND r.action IN ('read','edit') AND t.conv_root IS NOT NULL ORDER BY r.rowid LIMIT ?`).all(Number(after) || 0, lim);
    let created = 0;
    this.tx(() => { for (const r of rows) created += this.linkRef(r.turn_id, r.conv_root, r.seq, r.file, r.file_key, r.action, r.line_start, r.line_end, r.at, r.rid); });
    return { scanned: rows.length, created, last: rows.length ? rows[rows.length - 1].rid : (Number(after) || 0), done: lim < 0 || rows.length < lim };
  }
  // the context the latest finished turn of a session carried: what maybeStartFresh compares with the threshold, and what the
  // window shows as the session's context usage (lastCtxInfo adds when and with which model)
  lastCtxTokens(agent, sessionId) {
    const r = this.lastCtxInfo(agent, sessionId);
    return r ? r.tokens : 0;
  }
  lastCtxInfo(agent, sessionId) {
    if (!sessionId) return null;
    const r = this.db.prepare('SELECT ctx_tokens, finished_at, model FROM tc_turns WHERE agent=? AND (session_id=? OR resume_id=?) AND finished_at IS NOT NULL ORDER BY finished_at DESC, rowid DESC LIMIT 1').get(agent, sessionId, sessionId);
    return r && r.ctx_tokens ? { tokens: Number(r.ctx_tokens), at: r.finished_at || null, model: r.model || '' } : null;
  }
  // A compact hand-over for continuing a long conversation in a fresh session: recent turns, the table of contents, notes on the
  // files the request names or recent turns changed, and the decisions and constraints said so far. Everything else stays one
  // tool call away (turn_context).
  // intro: false and withRecent: false leave out the opening paragraph and the recent turns (a model joining a long conversation
  // gets the recent turns as a transcript and its own opening; see prepareCross in live-view.js).
  pack({ conv, cwd, project, hiddenConvs, request = '', budget = 6000, mentions = [], intro = true, withRecent = true } = {}) {
    const parts = [];
    if (intro) parts.push('이 대화는 컨텍스트가 길어져 새 세션으로 이어간다. 아래는 지난 기록의 요약 묶음이다. 순번은 v<버전>#<번호> 형식이며, 자세한 내용은 turn_context 도구로 필요한 것만 연다: op=toc(버전 목차) · version(한 버전의 항목 목차) · file(파일·함수를 다룬 항목, symbol로 함수 지정) · search(내용 검색) · open(원문을 lines·grep·head·tail로 일부만). 파일을 통째로 다시 읽기 전에 목차에서 필요한 항목을 먼저 확인하라.');
    const visible = visibility(hiddenConvs);
    const recent = withRecent ? this.db.prepare(`SELECT * FROM tc_turns t WHERE conv_root=? AND finished_at IS NOT NULL${visible.sql} ORDER BY started_at DESC, t.rowid DESC LIMIT 3`).all(conv || '', ...visible.args).reverse() : [];
    if (recent.length) {
      parts.push('[최근 턴]\n' + recent.map(t => `v${this.shortId(t)} ${AGENT_NAME[t.agent] || t.agent} · 요청: ${oneLine(t.request, 500)}\n  답: ${oneLine(this.getText(t.answer_ref), 1200)}`).join('\n'));
    }
    const toc = this.toc({ conv, cwd, hiddenConvs, scope: 'conversation', limit: 25 });
    if (toc.lines.length) parts.push('[버전 목차 · 최근 ' + toc.lines.length + '개' + (toc.more ? ', 더 있음' : '') + ']\n' + toc.lines.join('\n'));
    const recentFiles = [];
    for (const t of this.db.prepare(`SELECT files_json FROM tc_turns t WHERE conv_root=?${visible.sql} ORDER BY started_at DESC, t.rowid DESC LIMIT 6`).all(conv || '', ...visible.args)) { try { for (const f of JSON.parse(t.files_json || '[]')) if (!recentFiles.includes(f)) recentFiles.push(f); } catch (e) { /* none */ } }
    const named = (mentions || []).map(String);
    const files = [...new Set([...named, ...recentFiles])].slice(0, 6);
    const notes = [], seen = new Set();
    for (const f of files) { try { const r = this.file({ file: f, conv, cwd, hiddenConvs, scope: 'conversation', limit: 4 }); if (r.lines && r.lines.length && !seen.has(fileKey(r.file))) seen.add(fileKey(r.file)) && notes.push(`- ${this.rel(r.file, cwd)}${r.edited_in && r.edited_in.length ? ' (고친 버전: ' + r.edited_in.slice(0, 5).join(', ') + ')' : ''}\n  ` + r.lines.join('\n  ')); } catch (e) { /* skip */ } }
    if (notes.length) parts.push('[관련 파일]\n' + notes.join('\n'));
    const decisions = [];
    for (const t of this.db.prepare(`SELECT id, vcs_id, labels_json FROM tc_turns t WHERE conv_root=?${visible.sql} ORDER BY started_at DESC, t.rowid DESC LIMIT 200`).all(conv || '', ...visible.args)) {
      let l = {}; try { l = JSON.parse(t.labels_json || '{}'); } catch (e) { l = {}; }
      for (const k of ['constraint', 'decision']) if (l[k]) decisions.push(`- v${String(t.vcs_id || t.id).slice(0, 8)} ${k === 'constraint' ? '제약' : '결정'}: ${oneLine(l[k], 200)}`);
      if (decisions.length >= 12) break;
    }
    if (decisions.length) parts.push('[지금까지의 결정·제약 (최근 순)]\n' + decisions.join('\n'));
    // last, so the budget drops it first: recent turns of the other conversations of the same project family
    const fam = this.family(this.projectOf(conv, project));
    if (fam.length) {
      const others = this.db.prepare(`SELECT * FROM tc_turns t WHERE project IN (${fam.map(() => '?').join(',')}) AND conv_root IS NOT NULL AND conv_root<>? AND finished_at IS NOT NULL${visible.sql} ORDER BY started_at DESC, t.rowid DESC LIMIT 6`).all(...fam, conv || '', ...visible.args);
      if (others.length) parts.push('[같은 프로젝트의 다른 대화]\n' + others.reverse().map(t => this.turnLine(t) + this.otherTag(t.conv_root, conv || '\0')).join('\n'));
    }
    // fit the budget: drop the lowest-priority parts from the end, then shorten what is left
    let text = parts.join('\n\n');
    const keep = intro ? 2 : 1;
    while (tokensOf(text) > budget && parts.length > keep) { parts.splice(parts.length - 1, 1); text = parts.join('\n\n'); }
    if (tokensOf(text) > budget) text = text.slice(0, Math.floor(budget * 3.2)) + '\n…(묶음 한도에서 잘림)';
    return { text, tokens: tokensOf(text) };
  }
  stats() {
    const t = this.db.prepare('SELECT COUNT(*) n, COALESCE(SUM(bytes),0) b FROM tc_turns').get();
    const e = this.db.prepare('SELECT COUNT(*) n FROM tc_entries').get();
    return { turns: t.n, entries: e.n, bytes: t.b };
  }
}

module.exports = { TurnContext, toolKind, textOf, symbolsOf, hunkRange };
