'use strict';
// Token normalization and usage accounting. The server owns the ledger, model
// discovery and subscription polling; getters keep those inputs current.
const { T } = require('./i18n');
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const kstCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });
function kstDay(ts) {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? date.toString() : kstCalendar.format(date);
}
// Standard USD per million text tokens. GPT-6.3 Astra checked 2026-12-15:
// https://developers.openai.com/api/docs/models/gpt-6.3-astra
// Other models use the 2026-12-06 short-context prices.
// https://developers.openai.com/api/docs/pricing and https://ai.google.dev/gemini-api/docs/pricing
// Rates are ordinary input, cached input, output. Historical usage uses the same reference rates.
const astra63 = 'gpt-6.3-astra';
const longAstraRates = [16, 0.8, 60];
const astraThreshold = 272000;
const apiRates = new Map(Object.entries({
  [astra63]: [8, 0.4, 40],
  'gpt-6.2-astra': [8, 0.4, 40], 'gpt-6.2-sol': [2, 0.1, 10],
  'gpt-6-astra': [10, 1, 50], 'gpt-6.1-sol': [2, 0.1, 10],
  'gpt-6.1-terra': [1, 0.05, 5], 'gpt-6-luna': [0.1, 0.01, 0.5],
  'gpt-6-sol': [2, 0.2, 10], 'gpt-5.6-sol': [5, 0.5, 30],
  'gpt-5.6-terra': [2, 0.2, 12], 'gpt-5.6-luna': [0.2, 0.02, 0.5],
  'gemini-4-carbon': [4, 0.2, 20], 'gemini-4-neon': [3, 0.15, 15],
  'gemini-4-argon': [4, 0.2, 20], 'gemini-4-hydrogen': [1.5, 0.075, 7.5],
  'gemini-3.8-flash': [0.75, 0.075, 3.75]
}));
// The app server reports one request at a time. Keep just the long-request
// subtotal, so prices can be recomputed without storing a list of prompts.
// Counts here exclude cache reads. Cache writes remain a subset of input.
function addCodexCall(totals, model, call) {
  const input = num(call.inputTokens), cached = num(call.cachedInputTokens);
  const write = num(call.cacheWriteInputTokens), output = num(call.outputTokens);
  function add(bucket) {
    bucket.input += Math.max(0, input - cached);
    bucket.cached += cached;
    bucket.cache_write += write;
    bucket.output += output;
  }
  add(totals);
  if (String(model).toLowerCase() === astra63 && input > astraThreshold)
    add(totals.long_context ||= { input: 0, cached: 0, cache_write: 0, output: 0 });
}

// Claude list prices, USD per million tokens, 2026-12-08 (https://platform.claude.com/docs/en/about-claude/pricing): base input,
// 1-hour cache write, cache read, output. Claude Code writes its cache for one hour (2x input): the session totals it reported grew by
// exactly that for consecutive Opus 5.5 turns, and the helper's Haiku runs match it to the last digit. A 5-minute write is 1.25x input
// (used only when the CLI said how many tokens were written that way, `cw5m`). Haiku 5.5 costs more for prompts over 100,000 tokens;
// a turn's sum cannot tell its calls apart, so the lower rate is used.
const claudeRates = {
  'Fable 5.2': [8, 16, 0.2, 40], 'Fable 5.1': [10, 20, 0.25, 50], 'Fable 5': [10, 20, 1, 50],
  'Opus 5.5': [4, 8, 0.2, 20], 'Opus 5': [5, 10, 0.5, 25], 'Opus 4.8': [5, 10, 0.5, 25], 'Opus 4.7': [5, 10, 0.5, 25], 'Opus 4.6': [5, 10, 0.5, 25], 'Opus 4.5': [5, 10, 0.5, 25], 'Opus 4.1': [15, 30, 1.5, 75], 'Opus 4': [15, 30, 1.5, 75],
  'Sonnet 5.5': [2, 4, 0.1, 10], 'Sonnet 5': [2, 4, 0.2, 10], 'Sonnet 4.6': [3, 6, 0.3, 15], 'Sonnet 4.5': [3, 6, 0.3, 15], 'Sonnet 4': [3, 6, 0.3, 15],
  'Haiku 5.5': [0.1, 0.2, 0.01, 0.5], 'Haiku 4.5': [1, 2, 0.1, 5],
};

function createUsage({ getUsageLog, getClaudeIds, claudeModelName, asAgent, codexChildren, codexChildTotals, claudeSubs, codexModelOf, getLimitsReport }) {
  // cost: total_cost_usd as the CLI reports it, which is the running total of the whole session (a resumed session carries its earlier
  // turns), not this turn's own cost; usageReport charges each turn what that total grew by (claudeTurnCosts).
  // A window turn sums every result line it printed (job.resAcc, claude-subagents.js noteResult) and carries `sub`: what it used outside its
  // main loop, per model (its subagents and any other call the CLI made), which result.usage leaves out. Helper runs pass a result alone.
  function claudeUsage(job, o) {
    const a = job.resAcc;
    if (a && a.n) {
      const m = a.main, sub = claudeSubs.outsideMain(job, job.modelSeen || job.model || '');
      return { input: m.input, cached: m.cached, cache_write: m.cache_write, output: m.output, cost: a.cost, api_ms: a.api_ms, turns: a.turns || 1, model: job.modelSeen || Object.keys((o && o.modelUsage) || {})[0] || job.model || '', ...(a.cw5mSeen ? { cw5m: m.cw5m } : {}), ...(sub ? { sub } : {}) };
    }
    const u = o.usage || {}, cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
    return { input: num(u.input_tokens), cached: num(u.cache_read_input_tokens), cache_write: num(u.cache_creation_input_tokens), output: num(u.output_tokens), cost: Number(o.total_cost_usd) || 0, api_ms: num(o.duration_api_ms), turns: num(o.num_turns) || 1, model: job.modelSeen || Object.keys(o.modelUsage || {})[0] || job.model || '',
      ...(cc && cc.ephemeral_5m_input_tokens != null ? { cw5m: num(cc.ephemeral_5m_input_tokens) } : {}) };
  }
  function codexUsage(job, u) {
    if (!u) return null;
    // Codex counts cached tokens inside input_tokens; the records keep input without its cached part, like the other models'
    return { input: Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)), cached: num(u.cached_input_tokens), cache_write: num(u.cache_write_input_tokens), output: num(u.output_tokens), cost: 0, api_ms: 0, turns: 1, model: job.model || codexModelOf(job.sessionId) || '' };
  }
  // Antigravity reports ordinary input and cache reads apart already (its own records split every step exactly; e.g. one Argon turn:
  // input 206,819, cache reads 1,205,594). Taking the cache off the input again left the input at 0 for 238 of 282 turns until 2026-12-08.
  function agyUsage(job, u) {
    if (!u) return null;
    return { input: num(u.input_tokens), cached: num(u.cache_read_tokens), cache_write: 0, output: num(u.output_tokens), cost: 0, api_ms: 0, turns: 1, model: job.modelSeen || job.model || '' };
  }
  function claudeTokenCost(r) {
    let name = claudeModelName(r.model);
    if (name && !/\d/.test(name)) name = claudeModelName(getClaudeIds()[String(r.model || '').toLowerCase()]) || name; // an alias such as "haiku": what it runs now
    const p = claudeRates[name]; if (!p) return null;
    const input = num(r.input), cached = num(r.cached), write = num(r.cache_write), output = num(r.output);
    if (!input && !cached && !write && !output) return null;
    const w5 = Math.min(num(r.cw5m), write);
    return (input * p[0] + w5 * p[0] * 1.25 + (write - w5) * p[1] + cached * p[2] + output * p[3]) / 1e6;
  }
  // What each Claude turn cost. The CLI reports the running total of its session, so a turn is charged what that total grew by since the
  // session's previous turn in this ledger (exact: it is the CLI's own figure). The first turn of a session in the ledger may carry turns
  // run elsewhere (a session handed over from the app, a fork): it is charged its tokens at list price when its total is clearly more.
  // Until 2026-12-08 the totals themselves were added up, which showed $9,088 for a week that cost about $85.
  // The list price of what a Claude turn used outside its main loop (subagents and the like), from its per-model figures (`sub`).
  function subTokenCost(r) {
    const s = r && r.sub; if (!s || !s.models) return null;
    let c = 0, any = false;
    for (const [m, t] of Object.entries(s.models)) { const x = claudeTokenCost({ model: m, ...t }); if (x !== null) { c += x; any = true; } }
    return any ? c : null;
  }
  // a whole Claude turn at list price: its main loop and what it used outside it (the CLI's own total covers both)
  function claudeEstimate(r) { const a = claudeTokenCost(r), b = subTokenCost(r); return a === null && b === null ? null : (a || 0) + (b || 0); }
  function claudeTurnCosts() {
    const last = new Map(), costs = new Map();
    for (const r of getUsageLog()) {
      if (r.agent !== 'claude') continue;
      const total = Number(r.cost), k = r.session_id || '', prev = k ? last.get(k) : undefined, est = claudeEstimate(r);
      let c;
      if (!(total > 0)) c = est; // no total (an error before any call): the tokens, if any
      else if (prev !== undefined && total >= prev) { c = total - prev; last.set(k, total); }
      else { c = est !== null && total > est * 1.5 + 0.05 ? est : total; if (k) last.set(k, total); }
      costs.set(r, c == null ? null : c);
    }
    return costs;
  }
  function apiEquivalent(r) {
    if (r.agent === 'claude') return claudeTokenCost(r); // usageReport uses claudeTurnCosts; this is the fallback for a single record
    let model = String(r.model || '').toLowerCase();
    if (r.agent === 'antigravity' && model.startsWith('claude-')) return claudeTokenCost({ ...r, model: model.replace(/-(minimal|low|medium|high|xhigh)$/, '') }); // Claude through Antigravity: Claude's list price
    if (r.agent === 'antigravity' && model.startsWith('gemini-')) {
      model = model.replace(/-(minimal|low|medium|high|xhigh)$/, '');
    } else if (r.agent !== 'codex' || !model.startsWith('gpt-')) return null;
    const rates = apiRates.get(model);
    if (!rates) return null;
    const { input, cached, output, cache_write = 0 } = r;
    if (![input, cached, output, cache_write].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
    if (!input && !cached && !output) return null;
    // A turn may contain many short calls. Without a per-request split (old
    // records, exec, helper totals), keep the existing short-context estimate.
    // Cache writes default to 30 minutes at 1.25x ordinary input.
    if (cache_write > input || (cache_write && r.agent !== 'codex')) return null;
    function price(i, c, w, o, [ordinary, read, out]) {
      return ((i - w) * ordinary + w * ordinary * 1.25 + c * read + o * out) / 1e6;
    }
    if (model !== astra63 || r.long_context == null)
      return price(input, cached, cache_write, output, rates);
    const long = r.long_context;
    if (!['input', 'cached', 'cache_write', 'output'].every(k =>
      Number.isSafeInteger(long[k]) && long[k] >= 0 && long[k] <= (r[k] ?? 0)) ||
        long.input + long.cached <= astraThreshold || long.cache_write > long.input ||
        cache_write - long.cache_write > input - long.input) return null;
    return price(input - long.input, cached - long.cached, cache_write - long.cache_write, output - long.output, rates)
      + price(long.input, long.cached, long.cache_write, long.output, longAstraRates);
  }
  function usageReport(days) {
    const n = Math.min(Math.max(Number(days) || 7, 1), 90);
    const dayAgo = k => kstDay(new Date(Date.now() - k * 86400000));
    const today = dayAgo(0), weekStart = dayAgo(6), firstDay = dayAgo(n - 1);
    const blank = () => ({ turns: 0, input: 0, cached: 0, cache_write: 0, output: 0, ms: 0, cost: 0, priced: 0 });
    // claude_sub: what Claude turns used outside their main loop (subagents and any other call the CLI made; agents = subagents started);
    // codex_sub: the threads Codex started by itself in this window's turns (agents = threads). Both are left out of their turns' own figures.
    const trio = () => ({ claude: blank(), codex: blank(), antigravity: blank(), helper: blank(), claude_sub: { ...blank(), agents: 0 }, codex_sub: { ...blank(), agents: 0 } });
    const add = (acc, r, cost) => { acc.turns++; acc.input += num(r.input); acc.cached += num(r.cached); acc.cache_write += num(r.cache_write); acc.output += num(r.output); acc.ms += num(r.ms); if (cost !== null) { acc.cost += cost; acc.priced++; } };
    const addSub = (acc, agents, t, cost) => { acc.turns++; acc.agents = (acc.agents || 0) + agents; acc.input += num(t.input); acc.cached += num(t.cached); acc.cache_write += num(t.cache_write); acc.output += num(t.output); if (cost !== null) { acc.cost += cost; acc.priced++; } };
    const totals = { today: trio(), week: trio(), all: trio() };
    const byDay = new Map(); const models = new Map(); const claudeCosts = claudeTurnCosts();
    const bucket = (d, key, fn) => { fn(totals.all[key]); if (d >= weekStart) fn(totals.week[key]); if (d === today) fn(totals.today[key]); if (d < firstDay) return; let row = byDay.get(d); if (!row) { row = { day: d, ...trio() }; byDay.set(d, row); } fn(row[key]); };
    const modelRow = (mk, agent, model, sub) => { let m = models.get(mk); if (!m) { m = { agent, model, ...(sub ? { sub: true, agents: 0 } : {}), ...blank(), levels: {} }; models.set(mk, m); } return m; };
    for (const r of getUsageLog()) {
      const d = kstDay(r.ts); const key = r.kind === 'helper' ? 'helper' : asAgent(r.agent);
      let cost = r.agent === 'claude' ? (claudeCosts.has(r) ? claudeCosts.get(r) : null) : apiEquivalent(r);
      const sub = r.agent === 'claude' && r.kind !== 'helper' && r.sub ? r.sub : null, subCost = sub ? subTokenCost(r) : null;
      if (subCost !== null && cost !== null) cost = Math.max(0, cost - subCost); // the CLI's cost of a turn covers its subagents, which have rows of their own
      bucket(d, key, acc => add(acc, r, cost));
      if (sub) bucket(d, 'claude_sub', acc => addSub(acc, num(sub.n), sub, subCost));
      if (d < firstDay) continue;
      // per model over the same days as the chart; an Antigravity model is one row whatever its level, with the levels counted inside
      const raw = r.model || T('(기본)'), lv = r.agent === 'antigravity' ? (raw.match(/-(minimal|low|medium|high|xhigh)$/) || [])[1] : '';
      const name = lv ? raw.slice(0, -lv.length - 1) : raw;
      const m = modelRow(`${r.agent}|${name}`, r.agent, name); add(m, r, cost);
      if (lv) m.levels[lv] = (m.levels[lv] || 0) + 1;
      if (sub && sub.models) for (const [mm, t] of Object.entries(sub.models)) addSub(modelRow(`claude|${mm}|sub`, 'claude', mm, true), num(t.n), t, claudeTokenCost({ model: mm, ...t }));
    }
    // The threads Codex started by itself in this window's turns: each one's running total from its rollout, on the day it was last written.
    const ownCodex = new Set(); for (const r of getUsageLog()) if (r.agent === 'codex' && r.session_id) ownCodex.add(r.session_id);
    for (const child of codexChildren.children.values()) {
      const line = codexChildren.lineage(child.id); if (!line || !ownCodex.has(line.ancestor)) continue;
      const t = codexChildTotals(child); if (!t) continue;
      const d = kstDay(t.at || child.last_ts), rec = { agent: 'codex', model: t.model || '', input: t.input, cached: t.cached, cache_write: t.cache_write, output: t.output }, c = apiEquivalent(rec);
      bucket(d, 'codex_sub', acc => addSub(acc, 1, rec, c));
      if (d >= firstDay) addSub(modelRow(`codex|${rec.model || T('(기본)')}|sub`, 'codex', rec.model || T('(기본)'), true), 1, rec, c);
    }
    const dayList = []; for (let i = n - 1; i >= 0; i--) { const d = dayAgo(i); dayList.push(byDay.get(d) || { day: d, ...trio() }); }
    return { now: new Date().toISOString(), days: dayList, totals, models: [...models.values()].sort((a, b) => (Number(!!a.sub) - Number(!!b.sub)) || (b.turns - a.turns)), limits: getLimitsReport(), recent: getUsageLog().slice(-15).reverse(), records: getUsageLog().length };
  }

  return { claudeUsage, codexUsage, agyUsage, claudeTokenCost, subTokenCost, claudeEstimate, claudeTurnCosts, apiEquivalent, usageReport };
}

module.exports = { num, kstDay, addCodexCall, createUsage };
