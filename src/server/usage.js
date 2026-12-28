'use strict';
// Token normalization and usage accounting. The server owns the ledger, model
// discovery and subscription polling; getters keep those inputs current.
const { T } = require('./i18n');
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
const kstCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });
function kstDay(ts) {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? date.toString() : kstCalendar.format(date);
}
const astra63 = 'gpt-6.3-astra';
const astraThreshold = 272000;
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

// Arithmetic on calendar labels, independent of the browser and host time zones.
const DAY = 86400000;
// Ledger rows usually cluster on the same Seoul day. Reuse just the last
// label within a report. Keep historical offsets and DST on the Intl path.
function reportCalendar() {
  const modern = Date.UTC(1990, 0, 1);
  let lastDay, label;
  return ts => {
    const ms = typeof ts === 'string' ? Date.parse(ts) : new Date(ts).getTime();
    if (!(ms >= modern)) return kstDay(ms);
    const day = Math.floor((ms + 9 * 3600000) / DAY);
    if (day !== lastDay) {
      label = kstCalendar.format(ms);
      lastDay = day;
    }
    return label;
  };
}
function shiftDay(day, delta) {
  return new Date(Date.parse(day) + delta * DAY).toISOString().slice(0, 10);
}
function usageRange(query, today) {
  if (typeof query !== 'object' || !query) {
    const days = Math.min(Math.max(Math.trunc(Number(query) || 7), 1), 90);
    return { from: shiftDay(today, 1 - days), to: today };
  }
  const { period, from, to } = query;
  if (period != null && from == null && to == null) {
    const month = today.slice(0, 8) + '01';
    if (period === 'month') return { from: month, to: today };
    if (period === 'previous') {
      const last = shiftDay(month, -1);
      return { from: last.slice(0, 8) + '01', to: last };
    }
    if (period === 'yesterday') return { from: shiftDay(today, -1), to: shiftDay(today, -1) };
    if (period === 'all') return { from: null, to: today };
  }
  const valid = d => typeof d === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d)) && shiftDay(d, 0) === d;
  if (period != null || !valid(from) || !valid(to) || from > to || to > today)
    throw Object.assign(new RangeError('Invalid usage period'), { code: 'invalid_usage_range' });
  return { from, to };
}

function createUsage({ getUsageLog, getClaudeIds, claudeModelName, asAgent, codexChildren, codexChildTotals,
  getChildUsage = () => require('./usage-log').liveChildUsage({ getUsageLog, codexChildren, codexChildTotals }),
  claudeSubs, codexModelOf, getLimitsReport, rates = require('./usage-rates').createRates() }) {
  const { apiRates, longAstraRates, claudeRates } = rates;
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
    return { input: Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)), cached: num(u.cached_input_tokens), cache_write: num(u.cache_write_input_tokens), output: num(u.output_tokens), cost: 0, api_ms: 0, turns: 1, model: job.model || codexModelOf(job.sessionId, job.accountEnv?.CODEX_HOME) || '' };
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
  function claudeTurnCosts(rows = getUsageLog()) {
    const last = new Map(), costs = new Map();
    for (const r of rows) {
      if (r.agent !== 'claude') continue;
      const total = Number(r.cost), k = r.session_id || '', prev = k ? last.get(k) : undefined;
      let c;
      if (!(total > 0)) c = claudeEstimate(r); // no total (an error before any call): the tokens, if any
      else if (prev !== undefined && total >= prev) { c = total - prev; last.set(k, total); }
      else {
        const est = claudeEstimate(r);
        c = est !== null && total > est * 1.5 + 0.05 ? est : total;
        if (k) last.set(k, total);
      }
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
  // Use the same historical pricing and Claude session deltas as the usage
  // panel. Older records have no owner and stay in the original totals only.
  function accountUsage() {
    const out = Object.create(null), rows = getUsageLog(), costs = claudeTurnCosts(rows);
    function add(agent, id, r, cost) {
      if (!id) return;
      const a = out[agent + ':' + id] ||= { tokens: 0, cost: 0, priced: 0, rows: 0 };
      a.tokens += num(r.input) + num(r.output) + num(r.cached) + (agent === 'codex' ? 0 : num(r.cache_write));
      a.rows++;
      if (cost != null) { a.cost += cost; a.priced++; }
    }
    for (const r of rows) {
      if (!r.account) continue;
      add(r.agent, r.account, r, r.agent === 'claude' ? costs.get(r) : apiEquivalent(r));
      if (r.agent === 'claude' && r.sub) {
        const a = out['claude:' + r.account];
        a.tokens += num(r.sub.input) + num(r.sub.output) + num(r.sub.cached) + num(r.sub.cache_write);
      }
    }
    for (const r of getChildUsage()) if (r.account) add('codex', r.account, r, apiEquivalent({ ...r, agent: 'codex' }));
    return out;
  }
  function usageReport(query, root) {
    const now = Date.now(), today = kstDay(now), weekStart = shiftDay(today, -6);
    const { from, to } = usageRange(query, today);
    const blank = () => ({ turns: 0, input: 0, cached: 0, cache_write: 0, output: 0, ms: 0, cost: 0, priced: 0 });
    // claude_sub: what Claude turns used outside their main loop (subagents and any other call the CLI made; agents = subagents started);
    // codex_sub: the threads Codex started by itself in this window's turns (agents = threads). Both are left out of their turns' own figures.
    const trio = () => ({ claude: blank(), codex: blank(), antigravity: blank(), helper: blank(), claude_sub: { ...blank(), agents: 0 }, codex_sub: { ...blank(), agents: 0 } });
    const add = (acc, r, cost) => { acc.turns++; acc.input += num(r.input); acc.cached += num(r.cached); acc.cache_write += num(r.cache_write); acc.output += num(r.output); acc.ms += num(r.ms); if (cost !== null) { acc.cost += cost; acc.priced++; } };
    const addSub = (acc, agents, t, cost) => { acc.turns++; acc.agents = (acc.agents || 0) + agents; acc.input += num(t.input); acc.cached += num(t.cached); acc.cache_write += num(t.cache_write); acc.output += num(t.output); if (cost !== null) { acc.cost += cost; acc.priced++; } };
    const totals = { today: trio(), week: trio(), all: trio(), selected: trio() };
    // Price the full ledger before filtering. A resumed Claude session's first
    // turn in the range may include a balance from before the chosen start.
    const rows = getUsageLog(), dayOf = reportCalendar();
    const byDay = new Map(), models = new Map(), claudeCosts = claudeTurnCosts(rows), recent = [];
    let nextRecent = 0;
    let earliest = today;
    const inRange = d => (!from || d >= from) && d <= to;
    function bucket(d, key, fn) {
      fn(totals.all[key]);
      if (d >= weekStart && d <= today) fn(totals.week[key]);
      if (d === today) fn(totals.today[key]);
      if (!inRange(d)) return;
      if (d < earliest) earliest = d;
      fn(totals.selected[key]);
      let row = byDay.get(d);
      if (!row) { row = { day: d, ...trio() }; byDay.set(d, row); }
      fn(row[key]);
    }
    const modelRow = (mk, agent, model, sub) => { let m = models.get(mk); if (!m) { m = { agent, model, ...(sub ? { sub: true, agents: 0 } : {}), ...blank(), levels: {} }; models.set(mk, m); } return m; };
    for (const r of rows) {
      const d = dayOf(r.ts); const key = r.kind === 'helper' ? 'helper' : asAgent(r.agent);
      let cost = r.agent === 'claude' ? (claudeCosts.get(r) ?? null) : apiEquivalent(r);
      const sub = r.agent === 'claude' && r.kind !== 'helper' && r.sub ? r.sub : null, subCost = sub ? subTokenCost(r) : null;
      if (subCost !== null && cost !== null) cost = Math.max(0, cost - subCost); // the CLI's cost of a turn covers its subagents, which have rows of their own
      bucket(d, key, acc => add(acc, r, cost));
      if (sub) bucket(d, 'claude_sub', acc => addSub(acc, num(sub.n), sub, subCost));
      if (!inRange(d)) continue;
      recent[nextRecent] = r;
      nextRecent = (nextRecent + 1) % 15;
      // per model over the same days as the chart; an Antigravity model is one row whatever its level, with the levels counted inside
      const raw = r.model || T('(기본)'), lv = r.agent === 'antigravity' ? (raw.match(/-(minimal|low|medium|high|xhigh)$/) || [])[1] : '';
      const name = lv ? raw.slice(0, -lv.length - 1) : raw;
      const m = modelRow(`${r.agent}|${name}`, r.agent, name); add(m, r, cost);
      if (lv) m.levels[lv] = (m.levels[lv] || 0) + 1;
      if (sub && sub.models) for (const [mm, t] of Object.entries(sub.models)) addSub(modelRow(`claude|${mm}|sub`, 'claude', mm, true), num(t.n), t, claudeTokenCost({ model: mm, ...t }));
    }
    // The same thread may have usage on several dates or models. Count it
    // once in each selected group while adding every distinct token increase.
    const counted = new WeakMap();
    const threadPart = (acc, t, rec, price) => {
      let ids = counted.get(acc);
      if (!ids) { ids = new Set(); counted.set(acc, ids); }
      addSub(acc, ids.has(t.thread) ? 0 : 1, rec, price);
      ids.add(t.thread);
    };
    for (const t of getChildUsage()) {
      const d = dayOf(t.ts), rec = { agent: 'codex', model: t.model || '', input: t.input, cached: t.cached, cache_write: t.cache_write, output: t.output };
      const price = apiEquivalent(rec);
      bucket(d, 'codex_sub', acc => threadPart(acc, t, rec, price));
      if (inRange(d)) threadPart(modelRow('codex|' + (rec.model || T('(기본)')) + '|sub', 'codex', rec.model || T('(기본)'), true), t, rec, price);
    }
    const start = from || earliest;
    const span = (Date.parse(to) - Date.parse(start)) / DAY + 1;
    // Very long or empty selections must not allocate years of zero-filled rows.
    const dayList = span > 366 ? [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
      : Array.from({ length: span }, (_, i) => {
        const day = shiftDay(start, i);
        return byDay.get(day) || { day, ...trio() };
      });
    return { now: new Date(now).toISOString(), range: { from: start, to, today, span }, days: dayList, totals,
      models: [...models.values()].sort((a, b) => (Number(!!a.sub) - Number(!!b.sub)) || (b.turns - a.turns)),
      limits: getLimitsReport(root), recent: recent.slice(nextRecent).concat(recent.slice(0, nextRecent)).reverse(), records: rows.length };
  }

  return { claudeUsage, codexUsage, agyUsage, claudeTokenCost, subTokenCost, claudeEstimate, claudeTurnCosts, apiEquivalent, accountUsage, usageReport };
}

module.exports = { num, kstDay, addCodexCall, createUsage };
