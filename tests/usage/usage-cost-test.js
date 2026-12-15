'use strict';
// Token-free test of the usage panel's figures (live-view.js: claudeTurnCosts, claudeTokenCost, agyUsage, usageReport).
// Until 2026-12-08: Claude turns were charged the running total of their session that the CLI reports (a week showed $9,088 for about
// $85 of tokens), Antigravity's input lost the cache reads twice (input 0 for 238 of 282 turns), the per-model table split one
// Antigravity model by level and always covered all time while the chart covered the chosen days.
// It starts live-view.js as a test instance on port 47863 with the fake CLIs of tests/shared-conversation and a ledger written for the
// test. No model is called and the production server is not touched.
// Usage: node tests/usage/usage-cost-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const PORT = 47863;
let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 10000)) { const hit = await pred(); if (hit) return hit; await sleep(100); } return null; };
const call = (method, pth, body) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout: 8000 }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const near = (a, b, tol) => Math.abs(a - b) <= (tol || 0.005);
const H = 3600000, ago = h => new Date(Date.now() - h * H).toISOString();
const rec = o => ({ agent: 'claude', model: 'claude-opus-5-5', effort: '', kind: 'chat', ok: true, ms: 1000, api_ms: 0, turns: 1, input: 0, cached: 0, cache_write: 0, output: 0, cost: 0, ...o });
// Opus 5.5: input 4, 1-hour cache write 8, cache read 0.2, output 20 USD per million tokens
const opusEst = (i, cr, cw, o) => (i * 4 + cw * 8 + cr * 0.2 + o * 20) / 1e6;
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001', S2 = 'bbbbbbbb-0000-4000-8000-000000000002', S3 = 'cccccccc-0000-4000-8000-000000000003';
const parent = 'dddddddd-0000-4000-8000-000000000004';
const LEDGER = [
  // a session handed over from the app: its first turn in the ledger carries $360.99 of earlier turns
  rec({ ts: ago(5), session_id: S1, input: 4, cached: 547053, cache_write: 462608, output: 13119, cost: 360.9947 }),
  rec({ ts: ago(4), session_id: S1, input: 10, cached: 600000, cache_write: 20000, output: 3000, cost: 361.2140 }),
  rec({ ts: ago(3), session_id: S1, input: 10, cached: 620000, cache_write: 15000, output: 5000, cost: 361.5000 }),
  // a turn that failed before any call (no total): it must not reset the session's running total
  rec({ ts: ago(2.5), session_id: S1, ok: false, cost: 0 }),
  rec({ ts: ago(2), session_id: S1, input: 10, cached: 640000, cache_write: 10000, output: 1000, cost: 361.7000 }),
  // a fresh session: its first total is its own cost
  rec({ ts: ago(2), session_id: S2, input: 100, cached: 20000, cache_write: 50000, output: 2000, cost: 0.4444 }),
  // the helper's Haiku run (fresh session each time)
  rec({ ts: ago(1), session_id: S3, model: 'claude-haiku-5-5', kind: 'helper', input: 2, cached: 9427, cache_write: 10467, output: 175, cost: 0.00227537 }),
  // An aggregate-only Astra row and one with an observed long request.
  rec({ ts: ago(3), agent: 'codex', session_id: parent, model: 'gpt-6.3-astra', input: 10000, cached: 20000, cache_write: 2000, output: 500 }),
  rec({ ts: ago(2), agent: 'codex', model: 'gpt-6.3-astra', input: 72001, cached: 200000, cache_write: 20000, output: 5000,
    long_context: { input: 72001, cached: 200000, cache_write: 20000, output: 5000 } }),
  // Antigravity: one model at three levels, and a record from 40 days ago that the 14-day table must leave out
  { ts: ago(3), agent: 'antigravity', model: 'gemini-4-neon-xhigh', effort: '', kind: 'chat', ok: true, ms: 1, api_ms: 0, turns: 1, input: 1000, cached: 0, cache_write: 0, output: 100, cost: 0 },
  { ts: ago(2), agent: 'antigravity', model: 'gemini-4-neon-xhigh', effort: '', kind: 'chat', ok: true, ms: 1, api_ms: 0, turns: 1, input: 1000, cached: 0, cache_write: 0, output: 100, cost: 0 },
  { ts: ago(1), agent: 'antigravity', model: 'gemini-4-neon-medium', effort: '', kind: 'chat', ok: true, ms: 1, api_ms: 0, turns: 1, input: 1000, cached: 0, cache_write: 0, output: 100, cost: 0 },
  { ts: ago(40 * 24), agent: 'antigravity', model: 'gemini-3.8-flash-low', effort: '', kind: 'chat', ok: true, ms: 1, api_ms: 0, turns: 1, input: 1000, cached: 0, cache_write: 0, output: 100, cost: 0 },
];

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-usage-'));
  for (const d of ['state', 'work', 'cfg']) fs.mkdirSync(path.join(ST, d), { recursive: true });
  fs.writeFileSync(path.join(ST, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec' } }));
  fs.writeFileSync(path.join(ST, 'state', 'usage.jsonl'), LEDGER.map(r => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ delay: { antigravity: 150 }, agyUsage: { input_tokens: 206819, cache_read_tokens: 1205594, output_tokens: 13564 } }));
  // Only the fake account has this child. The same parent session_id is not the child id.
  const home = path.join(ST, 'home'), child = 'eeeeeeee-0000-4000-8000-000000000005';
  const rollout = path.join(home, '.codex', 'sessions', 'rollout-' + child + '.jsonl');
  const saved = path.join(ST, 'state', 'usage-codex-children.jsonl');
  fs.mkdirSync(path.dirname(rollout), { recursive: true });
  fs.writeFileSync(rollout, [
    { type: 'session_meta', payload: { id: child, session_id: parent, source: { subagent: { thread_spawn: { parent_thread_id: parent } } } } },
    { type: 'turn_context', payload: { model: 'gpt-6.2-sol' } },
    { type: 'event_msg', timestamp: ago(20 * 24), payload: { type: 'token_count', info: {
      total_token_usage: { input_tokens: 150, cached_input_tokens: 25, output_tokens: 12 },
    } } },
  ].map(r => JSON.stringify(r) + '\n').join(''));
  const env = { ...process.env }; for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC)/i.test(k)) delete env[k];
  Object.assign(env, { HOME: home, USERPROFILE: home, WORK_ISOLATE_IMPORTS: '0', SHARED_TEST_DIR: ST, CLAUDE_CONFIG_DIR: path.join(ST, 'cfg'), CLAUDE_AUTO_UPDATE: '0', CLAUDE_PROBE_START_MS: '600000' });
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  if (!await until(() => new RegExp(':' + PORT).test(log), 15000)) { console.error('the test instance did not start:\n' + log.slice(-600)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  try {
    check('startup saves child totals before any panel is opened', await until(() => fs.existsSync(saved), 8000), 'no archive');
    fs.unlinkSync(rollout);
    await call('GET', '/api/sessions');
    const children = (await call('GET', '/api/usage?period=all')).json?.totals?.all?.codex_sub;
    check('model totals survive CLI cleanup with no repeated input or cache reads',
      children?.agents === 1 && children.input === 125 && children.cached === 25 && children.output === 12, 'missing or duplicate');
    const u = (await call('GET', '/api/usage?days=14')).json || {};
    const oldDay = new Date(Date.parse(LEDGER.at(-1).ts) + 9 * H).toISOString().slice(0, 10);
    const old = await call('GET', '/api/usage?from=' + oldDay + '&to=' + oldDay);
    check('one past day selects its daily, model, recent and total rows only', old.status === 200 &&
      old.json.range.span === 1 && old.json.days[0].day === oldDay && old.json.models.length === 1 &&
      old.json.models[0].model === 'gemini-3.8-flash' && old.json.recent.length === 1 &&
      old.json.totals.selected.antigravity.input === 1000 && old.json.totals.selected.codex.turns === 0);
    check('all time includes the older turn', (await call('GET','/api/usage?period=all')).json.range.from === oldDay);
    for (const query of ['from=2026-02-30&to=2026-03-01','to=2024-01-01','from=x&to=y','period=month&days=7','period=month&period=all']) {
      const bad = await call('GET', '/api/usage?' + query);
      check('invalid range rejected: ' + query, bad.status === 400 && bad.json.error === 'invalid_usage_range');
    }
    const wk = (u.totals || {}).week || {};
    const astra = u.models.find(m => m.agent === 'codex' && m.model === 'gpt-6.3-astra');
    check('Astra historical and long-context requests contribute to weekly and per-model USD amounts',
      astra?.priced === 2 && wk.codex.priced === 2 && near(astra.cost, 1.804016, 1e-9) && near(wk.codex.cost, astra.cost, 1e-9),
      JSON.stringify([astra, wk.codex]));
    const firstEst = opusEst(4, 547053, 462608, 13119);
    const want = firstEst + (361.2140 - 360.9947) + (361.5 - 361.214) + (361.7 - 361.5) + 0.4444;
    check('Claude: each turn is charged what its session total grew by; a first turn carrying earlier turns is charged its tokens', near(wk.claude.cost, want, 0.002), `week ${wk.claude && wk.claude.cost} want ${want.toFixed(4)} (first turn at list price ${firstEst.toFixed(4)})`);
    check('Claude: the week is no longer the sum of the totals (about $1,446 before)', wk.claude.cost < 10, String(wk.claude.cost));
    check('Claude: a failed turn without a total does not restart the running total (the next turn is charged $0.20, not $361.70)', wk.claude.cost < want + 0.01, String(wk.claude.cost));
    check('Claude: a fresh session\'s first total is its own cost', near(opusEst(100, 20000, 50000, 2000), 0.4444, 0.0001), 'the test\'s own numbers');
    check('Claude helper (Haiku): its own total, which the list price with 1-hour cache writes reproduces', near(wk.helper.cost, 0.00227537, 0.000001) && near((2 * 0.1 + 9427 * 0.01 + 10467 * 0.2 + 175 * 0.5) / 1e6, 0.00227537, 0.000001), String(wk.helper && wk.helper.cost));
    const ms = u.models || [];
    const neon = ms.filter(m => m.agent === 'antigravity' && /gemini-4-neon/.test(m.model));
    check('Antigravity: one row per model, whatever the level', neon.length === 1 && neon[0].model === 'gemini-4-neon' && neon[0].turns === 3, JSON.stringify(neon));
    check('Antigravity: the turns per level are counted in that row', neon[0] && neon[0].levels && neon[0].levels.xhigh === 2 && neon[0].levels.medium === 1, JSON.stringify(neon[0] && neon[0].levels));
    check('Antigravity: the levels share one price (3 turns of 1,000 in / 100 out at Neon rates)', neon[0] && near(neon[0].cost, 3 * (1000 * 3 + 100 * 15) / 1e6, 1e-9), String(neon[0] && neon[0].cost));
    check('the per-model table covers the chosen days like the chart (a 40-day-old model is left out)', !ms.some(m => /gemini-3\.8-flash/.test(m.model)), JSON.stringify(ms.map(m => m.model)));
    check('the totals still count all time', ((u.totals || {}).all || {}).antigravity.turns === 4, JSON.stringify(((u.totals || {}).all || {}).antigravity));
    // a real Antigravity turn through the fake CLI: its input is kept as reported
    const sent = (await call('POST', '/api/send', { agent: 'antigravity', text: '토큰 시험', cwd: path.join(ST, 'work'), mode: 'safe', resume: false })).json || {};
    const got = await until(() => { try { return fs.readFileSync(path.join(ST, 'state', 'usage.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).find(r => r.jobId === sent.jobId); } catch (e) { return null; } }, 15000);
    check('Antigravity: a turn keeps the input it reported apart from the cache reads (206,819, not 0)', got && got.input === 206819 && got.cached === 1205594 && got.output === 13564, JSON.stringify(got));
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
    await sleep(500); try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* left in the temp folder */ }
  }
  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} check(s) failed` : `\nall ${out.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(2); });
