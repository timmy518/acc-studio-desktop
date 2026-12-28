'use strict';
// Pure module regressions: existing price fixtures, no server, model calls, files or network.
const assert = require('node:assert/strict');
const test = require('node:test');
const { createUsage, num, kstDay, addCodexCall } = require('../src/server/usage');

const NOW = Date.parse('2026-01-15T15:30:00.000Z'); // January 16 in Seoul
const TODAY = '2026-01-15T15:00:00.000Z';
const PREVIOUS = '2026-01-15T14:59:59.999Z';
const OLD = '2026-01-01T00:00:00.000Z';
const rec = extra => ({ ts: TODAY, agent: 'claude', model: 'claude-opus-5-5', input: 0, cached: 0, cache_write: 0, output: 0, cost: 0, ms: 10, ...extra });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
function atFixedTime(fn) {
  const before = Date.now;
  try { Date.now = () => NOW; return fn(); } finally { Date.now = before; }
}
function fixture() {
  const state = {
    log: [], ids: { haiku: 'claude-haiku-5-5' }, limits: { claude: null, codex: null, antigravity: null },
    limitCalls: 0, modelCalls: [], models: { session: 'gpt-6.2-sol' }, subCalls: [], sub: null,
    lineages: new Map(), childTotals: new Map(), totalCalls: []
  };
  const codexChildren = { children: new Map(), lineage: id => state.lineages.get(id) };
  const names = {
    'claude-opus-5-6': 'Opus 5.6', 'claude-sonnet-5-6': 'Sonnet 5.6',
    'claude-opus-5-5': 'Opus 5.5', 'claude-haiku-5-5': 'Haiku 5.5', 'claude-haiku-4-5': 'Haiku 4.5',
    haiku: 'Haiku', 'unknown': 'Unknown'
  };
  const api = createUsage({
    getUsageLog: () => state.log,
    getClaudeIds: () => state.ids,
    claudeModelName: model => names[model] || '',
    asAgent: agent => ['claude', 'codex', 'antigravity'].includes(agent) ? agent : 'claude',
    codexChildren,
    codexChildTotals: child => { state.totalCalls.push(child.id); return state.childTotals.get(child.id) || null; },
    claudeSubs: { outsideMain: (job, model) => { state.subCalls.push({ job, model }); return state.sub; } },
    codexModelOf: id => { state.modelCalls.push(id); return state.models[id] || ''; },
    getLimitsReport: () => { state.limitCalls++; return state.limits; }
  });
  return { api, state, codexChildren };
}

test('numeric and Seoul calendar helpers retain finite coercion and midnight boundaries', () => {
  assert.equal(num('12'), 12);
  for (const input of [undefined, null, '', NaN, Infinity, -Infinity, 'invalid']) assert.equal(num(input), 0);
  assert.equal(num(-2), -2);
  assert.equal(kstDay(PREVIOUS), '2026-01-15');
  assert.equal(kstDay(TODAY), '2026-01-16');
  assert.equal(kstDay('2025-12-31T15:00:00Z'), '2026-01-01');
  assert.equal(kstDay('not a date'), 'Invalid Date');
});

test('Claude single-result normalization preserves model precedence and optional 5-minute cache data', () => {
  const { api, state } = fixture();
  const result = {
    usage: { input_tokens: '12', cache_read_input_tokens: '30', cache_creation_input_tokens: 20, output_tokens: 4, cache_creation: { ephemeral_5m_input_tokens: '5' } },
    total_cost_usd: '0.2', duration_api_ms: '30', num_turns: 2, modelUsage: { 'claude-opus-5-5': {} }
  };
  assert.deepEqual(api.claudeUsage({ model: 'haiku' }, result), {
    input: 12, cached: 30, cache_write: 20, output: 4, cost: 0.2, api_ms: 30, turns: 2, model: 'claude-opus-5-5', cw5m: 5
  });
  assert.equal(api.claudeUsage({ modelSeen: 'observed', model: 'selected' }, result).model, 'observed');
  const empty = api.claudeUsage({ model: 'selected' }, {});
  assert.equal(empty.model, 'selected');
  assert.equal(empty.turns, 1);
  assert.equal(empty.cost, 0);
  assert.equal(Object.hasOwn(empty, 'cw5m'), false);
  assert.equal(state.subCalls.length, 0);
});

test('Claude accumulated results use the main loop totals and query outside-main usage once', () => {
  const { api, state } = fixture();
  state.sub = { n: 2, input: 30, models: { 'claude-haiku-5-5': { input: 30 } } };
  const job = { modelSeen: 'claude-opus-5-5', resAcc: { n: 2, main: { input: 11, cached: 22, cache_write: 33, output: 44, cw5m: 3 }, cost: 0.4, api_ms: 50, turns: 0, cw5mSeen: true } };
  const result = api.claudeUsage(job, { usage: { input_tokens: 999 } });
  assert.deepEqual(result, { input: 11, cached: 22, cache_write: 33, output: 44, cw5m: 3, cost: 0.4, api_ms: 50, turns: 1, model: 'claude-opus-5-5', sub: state.sub });
  assert.equal(state.subCalls.length, 1);
  assert.equal(state.subCalls[0].job, job);
  assert.equal(state.subCalls[0].model, 'claude-opus-5-5');
  job.resAcc.cw5mSeen = false;
  state.sub = null;
  const without = api.claudeUsage(job, {});
  assert.equal(Object.hasOwn(without, 'cw5m'), false);
  assert.equal(Object.hasOwn(without, 'sub'), false);
});

test('Codex subtracts cached input once; Antigravity retains separately reported input', () => {
  const { api, state } = fixture();
  assert.equal(api.codexUsage({}, null), null);
  assert.equal(api.agyUsage({}, undefined), null);
  assert.deepEqual(api.codexUsage({ sessionId: 'session' }, { input_tokens: '100', cached_input_tokens: 80, cache_write_input_tokens: 4, output_tokens: 7 }), {
    input: 20, cached: 80, cache_write: 4, output: 7, cost: 0, api_ms: 0, turns: 1, model: 'gpt-6.2-sol'
  });
  assert.deepEqual(state.modelCalls, ['session']);
  const selected = api.codexUsage({ model: 'gpt-6.2-astra', sessionId: 'session' }, { input_tokens: 10, cached_input_tokens: 20 });
  assert.equal(selected.input, 0);
  assert.equal(selected.model, 'gpt-6.2-astra');
  assert.equal(state.modelCalls.length, 1);
  const agy = api.agyUsage({ modelSeen: 'seen', model: 'selected' }, { input_tokens: 100, cache_read_tokens: 300, output_tokens: 7 });
  assert.equal(agy.input, 100);
  assert.equal(agy.cached, 300);
  assert.equal(agy.model, 'seen');
});

test('Claude pricing reads current aliases and distinguishes one-hour and five-minute cache writes', () => {
  const { api, state } = fixture();
  near(api.claudeTokenCost(rec({ input: 1000000, cached: 1000000, cache_write: 1000000, output: 1000000, cw5m: 400000 })), 31);
  near(api.claudeTokenCost(rec({ cache_write: 1000000, cw5m: 2000000 })), 5);
  near(api.claudeTokenCost(rec({ model: 'haiku', input: 1000000 })), 0.1);
  state.ids = { haiku: 'claude-haiku-4-5' };
  near(api.claudeTokenCost(rec({ model: 'haiku', input: 1000000 })), 1);
  state.ids = {};
  assert.equal(api.claudeTokenCost(rec({ model: 'haiku', input: 1000000 })), null);
  assert.equal(api.claudeTokenCost(rec({ model: 'unknown', input: 1000000 })), null);
  assert.equal(api.claudeTokenCost(rec()), null);
});

test('API estimates preserve known model rates and reject unknown, empty or invalid cache counts', () => {
  const { api } = fixture();
  const codex = rec({ agent: 'codex', model: 'gpt-6.2-sol', input: 1000000, cached: 1000000, output: 1000000, cache_write: 200000 });
  near(api.apiEquivalent(codex), 12.2);
  const agy = rec({ agent: 'antigravity', model: 'gemini-4-neon-xhigh', input: 1000000, cached: 1000000, output: 1000000 });
  near(api.apiEquivalent(agy), 18.15);
  near(api.apiEquivalent({ ...agy, model: 'claude-opus-5-5-high' }), 24.2);
  for (const extra of [{ model: 'unknown' }, { input: '1000000' }, { output: -1 }, { cached: NaN }, { output: 1.5 }, { cached: Number.MAX_SAFE_INTEGER + 1 }, { cache_write: 1000001 }]) {
    assert.equal(api.apiEquivalent({ ...codex, ...extra }), null, JSON.stringify(extra));
  }
  assert.equal(api.apiEquivalent(rec({ agent: 'codex', model: 'gpt-6.2-sol' })), null);
  assert.equal(api.apiEquivalent({ ...agy, cache_write: 1 }), null);
  assert.equal(api.apiEquivalent({ ...agy, agent: 'codex' }), null);
});

test('GPT-6.3 Astra prices historical usage and subthreads at the standard reference rates', () => atFixedTime(() => {
  const { api, state, codexChildren } = fixture();
  const row = rec({ agent: 'codex', model: 'gpt-6.3-astra', session_id: 'chat',
    input: 1000000, cached: 1000000, cache_write: 200000, output: 1000000 });
  // Ledger totals for several calls cannot indicate the length of any one call.
  near(api.apiEquivalent(row), 48.8);
  near(api.apiEquivalent({ ...row, model: 'GPT-6.3-ASTRA' }), 48.8);
  assert.equal(api.apiEquivalent({ ...row, model: 'gpt-6.3-astra-unknown' }), null);
  assert.equal(api.apiEquivalent({ ...row, agent: 'antigravity' }), null);
  state.log = [row];
  codexChildren.children.set('thread', { id: 'thread', last_ts: TODAY });
  state.lineages.set('thread', { ancestor: 'chat' });
  state.childTotals.set('thread', { model: row.model, input: 10000, cached: 20000, cache_write: 2000, output: 500 });
  const report = api.usageReport(7);
  for (const bucket of [report.days.at(-1), report.totals.today, report.totals.week, report.totals.all]) {
    near(bucket.codex.cost, 48.8);
    near(bucket.codex_sub.cost, 0.112);
    assert.equal(bucket.codex.priced, 1);
    assert.equal(bucket.codex_sub.priced, 1);
  }
  near(report.models.find(m => m.model === row.model && !m.sub).cost, 48.8);
  near(report.models.find(m => m.model === row.model && m.sub).cost, 0.112);
  assert.equal(row.cost, 0);
}));

test('Astra applies the long price only to individual calls above 272000 input tokens including reads', () => {
  const { api } = fixture();
  const row = rec({ agent: 'codex', model: 'gpt-6.3-astra' });
  const call = inputTokens => addCodexCall(row, row.model, {
    inputTokens, cachedInputTokens: 200000, cacheWriteInputTokens: 20000, outputTokens: 5000
  });
  call(272000);
  call(272000);
  assert.equal(row.long_context, undefined);
  near(api.apiEquivalent(row), 2 * 0.896);
  call(272001);
  call(272001);
  assert.deepEqual(row.long_context, { input: 144002, cached: 400000, cache_write: 40000, output: 10000 });
  near(api.apiEquivalent(row), 2 * (0.896 + 1.692016));
  for (const patch of [{ input: 1 }, { cached: -1 }, { cache_write: 300000 }, { output: 30000 }, { input: 280000, cache_write: 0 }])
    assert.equal(api.apiEquivalent({ ...row, long_context: { ...row.long_context, ...patch } }), null);
  const sol = rec({ agent: 'codex', model: 'gpt-6.2-sol' });
  addCodexCall(sol, sol.model, { inputTokens: 300000, outputTokens: 1000 });
  assert.equal(sol.long_context, undefined);
  near(api.apiEquivalent(sol), 0.61);
});

test('Opus 5.6 prices cache writes by duration and avoids charging the opening balance of a resumed session', () => atFixedTime(() => {
  const { api, state } = fixture();
  const model = 'claude-opus-5-6';
  const million = { input: 1e6, cached: 1e6, cache_write: 1e6, output: 1e6 };
  near(api.claudeTokenCost(rec({ ...million, model })), 32.2);
  near(api.claudeTokenCost(rec({ ...million, model, cw5m: 1e6 })), 29.2);
  near(api.claudeTokenCost(rec({ ...million, model: 'claude-sonnet-5-6', cw5m: 1e6 })), 14.6);
  near(api.apiEquivalent(rec({ ...million, agent: 'antigravity', model: model + '-high' })), 32.2);
  const session = { model, session_id: 'fork', account: 'primary' };
  const first = rec({ ...session, ts: PREVIOUS, cost: 350, input: 5000, cached: 3e6, cache_write: 500000, output: 3000 });
  const next = rec({ ...session, cost: 350.35, cached: 1500000 });
  state.log = [first, next];
  const prices = api.claudeTurnCosts();
  near(prices.get(first), 4.68);
  near(prices.get(next), 0.35);
  const report = api.usageReport(1);
  near(report.totals.selected.claude.cost, 0.35);
  near(report.totals.all.claude.cost, 5.03);
  near(api.accountUsage()['claude:primary'].cost, 5.03);
  assert.equal(first.cost, 350);
}));

test('Opus 5.6 main and side calls share a single turn cost in every breakdown', () => atFixedTime(() => {
  const { api, state } = fixture();
  const model = 'claude-opus-5-6', t = { input: 100000, cached: 1e6, cache_write: 50000, cw5m: 20000, output: 1000 };
  const sub = { n: 2, ...t, models: { [model]: { n: 2, ...t } } };
  const common = { account: 'local', session_id: 'resumed', model, input: 100000, sub };
  // $0.96 outside the main loop + $0.40 of main input. The first result includes $120 from before this window.
  state.log = [rec({ ...common, cost: 121.36 }), rec({ ...common, cost: 122.72 })];
  near(api.subTokenCost(state.log[0]), 0.96);
  const u = api.usageReport(1);
  for (const row of [u.days[0], u.totals.selected, u.totals.today, u.totals.week, u.totals.all]) {
    near(row.claude.cost, 0.8);
    near(row.claude_sub.cost, 1.92);
    assert.equal(row.claude_sub.agents, 4);
    assert.equal(row.claude_sub.priced, 2);
  }
  near(u.models.find(m => m.model === model && !m.sub).cost, 0.8);
  near(u.models.find(m => m.model === model && m.sub).cost, 1.92);
  near(api.accountUsage()['claude:local'].cost, 2.72);
  // A compaction can have tokens without starting an agent.
  state.log = [rec({ ...common, sub: { ...t, n: 0, models: { [model]: t } } })];
  const side = api.usageReport(1).totals.selected.claude_sub;
  assert.equal(side.agents, 0);
  near(side.cost, 0.96);
}));

test('Gemini Orchestrator uses each planner rate once on the combined token counts', () => atFixedTime(() => {
  const { api, state } = fixture();
  const row = model => rec({ agent: 'antigravity', model, input: 1e6, cached: 1e6, output: 1e6, account: 'cloud' });
  const id = 'gemini-pro-orchestrator';
  const models = [[id, 24.2], [id + '-neon', 18.15], [id + '-argon', 24.2]];
  for (const [model, expected] of models) {
    near(api.apiEquivalent(row(model)), expected);
    near(api.apiEquivalent(row(model + '-high')), expected);
  }
  assert.equal(api.apiEquivalent(row(id + '-unknown')), null);
  assert.equal(api.apiEquivalent({ ...row(id), agent: 'codex' }), null);
  assert.equal(api.apiEquivalent({ ...row(id), input: 0, cached: 0, output: 0 }), null);
  assert.equal(api.apiEquivalent({ ...row(id), cache_write: 500 }), null);
  state.log = models.map(([name]) => row(name));
  const u = api.usageReport(1);
  for (const [model, expected] of models) near(u.models.find(m => m.model === model).cost, expected);
  for (const group of [u.days[0], u.totals.today, u.totals.week, u.totals.all, u.totals.selected]) {
    near(group.antigravity.cost, 66.55);
    assert.equal(group.antigravity.priced, 3);
  }
  near(api.accountUsage()['antigravity:cloud'].cost, 66.55);
}));

test('a Claude result with zero API time and zero tokens only sets the session balance', () => atFixedTime(() => {
  const { api, state } = fixture();
  const turn = (cost, extra) => rec({ session_id: 'resumed', account: 'test', api_ms: 0, cost, ...extra });
  const work = { api_ms: 10, input: 100000 };
  const side = { input: 100000, n: 1 };
  const sub = { ...side, models: { 'claude-opus-5-6': side } };
  state.log = [
    turn(80), turn(80.4, work), turn(81.4), turn(81.8, work),
    turn(2), turn(0), turn(2.4, work), turn(2.8, { sub }),
    turn(3.2, { input: 100000 }),
  ];
  const before = JSON.stringify(state.log);
  const prices = api.claudeTurnCosts();
  const expected = [null, 0.4, null, 0.4, null, null, 0.4, 0.4, 0.4];
  state.log.forEach((r, i) => expected[i] === null ? assert.equal(prices.get(r), null) : near(prices.get(r), expected[i]));
  const totals = api.usageReport(1).totals.selected;
  near(totals.claude.cost, 1.6);
  near(totals.claude_sub.cost, 0.4);
  near(api.accountUsage()['claude:test'].cost, 2);
  assert.equal(JSON.stringify(state.log), before);
  // A historical record with missing timing or token fields is not an explicit zero.
  for (const extra of [{ api_ms: undefined }, { api_ms: 10 }, { input: undefined }]) {
    const legacy = turn(0.25, extra);
    near(api.claudeTurnCosts([legacy]).get(legacy), 0.25);
  }
}));

test('Claude cumulative ledger handles imported totals, errors, resets and repeated totals', () => {
  const { api, state } = fixture();
  const turn = extra => rec({ session_id: 'session', input: 100000, ...extra }); // $0.40 of Opus input
  state.log = [turn({ cost: 100 }), turn({ cost: 100.25 }), turn({ cost: 0, input: 0 }), turn({ cost: 100.5 }), turn({ cost: 0.2 }), turn({ cost: 0.2 }), turn({ session_id: 'other', cost: 0.3 })];
  const costs = api.claudeTurnCosts();
  const expected = [0.4, 0.25, null, 0.25, 0.2, 0, 0.3];
  state.log.forEach((r, i) => expected[i] === null ? assert.equal(costs.get(r), null) : near(costs.get(r), expected[i]));
  const previous = state.log[0];
  state.log = [turn({ session_id: '', cost: 100 }), turn({ session_id: '', cost: 100.25 })];
  const replaced = api.claudeTurnCosts();
  assert.equal(replaced.has(previous), false);
  state.log.forEach(r => near(replaced.get(r), 0.4));
});

test('Claude subagent estimates include known models and distinguish missing usage from zero', () => {
  const { api } = fixture();
  const sub = { models: { 'claude-haiku-5-5': { input: 2000000 }, unknown: { input: 1000000 } } };
  near(api.subTokenCost({ sub }), 0.2);
  near(api.claudeEstimate(rec({ input: 100000, sub })), 0.6);
  near(api.claudeEstimate(rec({ model: 'unknown', sub })), 0.2);
  assert.equal(api.subTokenCost(null), null);
  assert.equal(api.subTokenCost({ sub: { models: {} } }), null);
  assert.equal(api.claudeEstimate(rec()), null);
});

test('report reads replacement ledger and latest limits, invoking the limits callback once per report', () => atFixedTime(() => {
  const { api, state } = fixture();
  const first = api.usageReport(2);
  assert.equal(first.records, 0);
  assert.equal(first.days.length, 2);
  assert.equal(state.limitCalls, 1);
  assert.equal(first.limits, state.limits);
  state.log = [rec({ input: 100000 })];
  state.limits = { claude: { windows: { five_hour: { pct: 12 } } } };
  const second = api.usageReport(2);
  assert.equal(second.records, 1);
  assert.equal(second.totals.today.claude.turns, 1);
  near(second.totals.today.claude.cost, 0.4);
  assert.equal(second.limits, state.limits);
  assert.equal(state.limitCalls, 2);
  assert.equal(second.recent[0], state.log[0]);
  assert.equal(first.records, 0);
}));

test('daily and model buckets use Seoul dates, selected days and merged Antigravity effort levels', () => atFixedTime(() => {
  const { api, state } = fixture();
  state.log = [
    rec({ agent: 'antigravity', model: 'gemini-4-neon-xhigh', input: 1000, ts: TODAY }),
    rec({ agent: 'antigravity', model: 'gemini-4-neon-medium', input: 1000, ts: PREVIOUS }),
    rec({ agent: 'antigravity', model: 'gemini-3.8-flash-low', input: 1000, ts: OLD })
  ];
  const report = api.usageReport(2);
  assert.deepEqual(report.days.map(d => d.day), ['2026-01-15', '2026-01-16']);
  assert.deepEqual(report.days.map(d => d.antigravity.turns), [1, 1]);
  assert.equal(report.totals.all.antigravity.turns, 3);
  assert.equal(report.totals.week.antigravity.turns, 2);
  assert.equal(report.totals.today.antigravity.turns, 1);
  assert.equal(report.models.length, 1);
  assert.equal(report.models[0].model, 'gemini-4-neon');
  assert.deepEqual(report.models[0].levels, { xhigh: 1, medium: 1 });
  near(report.models[0].cost, 0.006);
  assert.equal(api.usageReport(0).days.length, 7);
  assert.equal(api.usageReport(-1).days.length, 1);
  assert.equal(api.usageReport(91).days.length, 90);
}));

test('Claude main and subagent rows split the CLI total without double counting, while helpers stay separate', () => atFixedTime(() => {
  const { api, state } = fixture();
  const sub = { n: 2, input: 2000000, cached: 0, cache_write: 0, output: 0, models: { 'claude-haiku-5-5': { n: 2, input: 2000000, cached: 0, cache_write: 0, output: 0 } } };
  state.log = [
    rec({ session_id: 'session', input: 100000, cost: 0.6, sub }),
    rec({ session_id: 'session', input: 50000, cost: 1, sub }),
    rec({ session_id: 'helper', model: 'claude-haiku-5-5', kind: 'helper', input: 1000000, cost: 0.1 })
  ];
  const report = api.usageReport(2), all = report.totals.all;
  near(all.claude.cost, 0.6);
  near(all.claude_sub.cost, 0.4);
  near(all.claude.cost + all.claude_sub.cost, 1);
  near(all.helper.cost, 0.1);
  assert.equal(all.claude.input, 150000);
  assert.equal(all.claude_sub.input, 4000000);
  assert.equal(all.claude_sub.agents, 4);
  assert.equal(all.helper.turns, 1);
  const subModel = report.models.find(m => m.sub);
  assert.equal(subModel.model, 'claude-haiku-5-5');
  assert.equal(subModel.agents, 4);
  near(subModel.cost, 0.4);
}));

test('Codex subagents count only descendants of sessions in the current ledger, once per child', () => atFixedTime(() => {
  const { api, state, codexChildren } = fixture();
  state.log = [rec({ agent: 'codex', model: 'gpt-6.2-sol', session_id: 'parent', input: 100 })];
  for (const id of ['child', 'grandchild', 'foreign', 'orphan', 'no-tokens']) codexChildren.children.set(id, { id, last_ts: TODAY });
  for (const id of ['child', 'grandchild', 'no-tokens']) state.lineages.set(id, { ancestor: 'parent' });
  state.lineages.set('foreign', { ancestor: 'external' });
  state.childTotals.set('child', { model: 'gpt-6.2-sol', input: 1000000, cached: 0, cache_write: 0, output: 0, at: PREVIOUS });
  state.childTotals.set('grandchild', { model: 'gpt-6.2-sol', input: 2000000, cached: 0, cache_write: 0, output: 0 });
  state.childTotals.set('foreign', { model: 'gpt-6.2-sol', input: 99999999, cached: 0, cache_write: 0, output: 0 });
  const report = api.usageReport(2);
  assert.deepEqual(state.totalCalls, ['child', 'grandchild', 'no-tokens']);
  assert.equal(report.totals.all.codex_sub.agents, 2);
  assert.equal(report.totals.today.codex_sub.agents, 1);
  assert.equal(report.totals.all.codex_sub.input, 3000000);
  near(report.totals.all.codex_sub.cost, 6);
  assert.deepEqual(report.days.map(d => d.codex_sub.agents), [1, 1]);
  state.log = [];
  state.totalCalls = [];
  const empty = api.usageReport(2);
  assert.equal(empty.totals.all.codex_sub.agents, 0);
  assert.deepEqual(state.totalCalls, []);
}));

test('unknown prices stay unpriced and recent records are returned newest first without mutating the ledger', () => atFixedTime(() => {
  const { api, state } = fixture();
  state.log = Array.from({ length: 20 }, (_, i) => rec({ agent: 'codex', model: 'unknown', input: i + 1, id: i }));
  const report = api.usageReport(1);
  assert.equal(report.totals.all.codex.turns, 20);
  assert.equal(report.totals.all.codex.priced, 0);
  assert.equal(report.totals.all.codex.cost, 0);
  assert.deepEqual(report.recent.map(r => r.id), Array.from({ length: 15 }, (_, i) => 19 - i));
  assert.equal(state.log[0].id, 0);
  assert.equal(state.log[19].id, 19);
}));

test('an inclusive Seoul range filters all report views and keeps the previous Claude balance', () => atFixedTime(() => {
  const { api, state, codexChildren } = fixture();
  const from = '2026-01-15', to = from;
  state.log = [
    rec({ ts: '2026-01-14T14:59:59.999Z', session_id: 's', cost: 3, input: 750000 }),
    rec({ ts: '2026-01-14T15:00:00.000Z', session_id: 's', cost: 3.2, input: 25000,
      sub: { n: 1, input: 1000000, models: { 'claude-haiku-5-5': { n: 1, input: 1000000 } } } }),
    rec({ ts: PREVIOUS, kind: 'helper', model: 'claude-haiku-5-5', input: 1000 }),
    rec({ ts: TODAY, agent: 'codex', session_id: 'parent', input: 9000, model: 'gpt-6.3-astra' }),
    rec({ ts: OLD, agent: 'codex', model: 'unknown', input: 17 })
  ];
  for (const [id, at] of [['in', PREVIOUS], ['before', OLD], ['after', TODAY]]) {
    codexChildren.children.set(id, { id, last_ts: at });
    state.lineages.set(id, { ancestor: 'parent' });
    state.childTotals.set(id, { model: 'gpt-6.3-astra', input: 1000, cached: 0, cache_write: 0, output: 10 });
  }
  const u = api.usageReport({ from, to }), s = u.totals.selected;
  assert.deepEqual(u.range, { from, to, today: '2026-01-16', span: 1 });
  assert.deepEqual(u.days.map(d => d.day), [from]);
  assert.deepEqual(u.recent.map(r => r.ts), [PREVIOUS, '2026-01-14T15:00:00.000Z']);
  near(s.claude.cost, 0.1);
  near(s.claude_sub.cost, 0.1);
  assert.equal(s.claude_sub.agents, 1);
  assert.equal(s.helper.turns, 1);
  assert.equal(s.codex.turns, 0);
  assert.equal(s.codex_sub.agents, 1);
  assert.equal(s.codex_sub.input, 1000);
  assert.equal(u.models.filter(m => m.agent === 'codex').length, 1);
  assert.equal(u.models.find(m => m.agent === 'codex').sub, true);
  assert.equal(u.totals.today.codex.input, 9000);
  assert.equal(u.totals.all.codex_sub.agents, 3);
  assert.deepEqual(api.usageReport({ period: 'yesterday' }).totals.selected, s);
  assert.deepEqual(api.usageReport(7).totals.selected, u.totals.week);
  assert.deepEqual(api.usageReport({ period: 'all' }).totals.selected, u.totals.all);
}));

test('calendar presets cross years, allow leap days and leave long empty ranges sparse', () => atFixedTime(() => {
  const { api, state } = fixture();
  state.log = [rec({ ts: '2024-02-29T12:00:00Z', input: 5000 }), rec({ ts: TODAY })];
  assert.deepEqual(api.usageReport({ period: 'previous' }).range,
    { from: '2025-12-01', to: '2025-12-31', span: 31, today: '2026-01-16' });
  assert.equal(api.usageReport({ period: 'month' }).range.span, 16);
  const leap = api.usageReport({ from: '2024-02-28', to: '2024-03-01' });
  assert.deepEqual(leap.days.map(d => d.claude.turns), [0, 1, 0]);
  assert.equal(api.usageReport({ period: 'all' }).range.from, '2024-02-29');
  const none = api.usageReport({ from: '1000-01-01', to: '2023-12-31' });
  for (const k of ['days', 'models', 'recent']) assert.deepEqual(none[k], []);
  assert.equal(none.totals.selected.claude.input, 0);
  for (const q of [{}, { period: 'no' }, { from: '2024-02-29' }, { from: '2024-01-02', to: '2024-01-01' },
    { from: '2024-01-01', to: '2026-01-17' }, { from: '2025-02-29', to: '2025-03-01' },
    { from: '2024-02-29', to: '2024-03-01', period: 'all' }])
    assert.throws(() => api.usageReport(q), RangeError);
}));
