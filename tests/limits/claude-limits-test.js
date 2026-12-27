'use strict';
const AK = require('../shared-conversation/agent-key'); // the turn keys the fake CLI records, for the model tool routes
// Token-free test of how the window keeps Claude's subscription limits current and shows them honestly (claude-limits.js and subscription-limits.js:
// claudeLimitsRefresh, noteLimits, limitView). The badge used to show a 14-day-old weekly figure whose window had long reset,
// because Claude limits were only stored when a Claude turn ran through the window.
// It starts live-view.js as a test instance on port 47853 with the fake CLIs of tests/shared-conversation (instance.js), each run
// with its own temp folder for log, state and CLAUDE_CONFIG_DIR (the fake `claude -p /usage` writes .claude.json there, never in the
// real home folder). No model is called and the production server is not touched. Three short runs:
//   A  a stale stored figure: marked stale, exactly one /usage check, the new figures stored and served, then no more checks while
//      they are fresh; a later turn's rate_limit_event that carries one window keeps the others; an event's
//      seven_day_overage_included lands on the "Fable · 주간" window /usage reported (one window, the newer figure), a type the code
//      does not know is left out
//   B  a restart accepted: nothing is started in the half second before the exit
//   C  a failing check: it backs off (next try 30 minutes later) and is not retried meanwhile
// Usage: node tests/limits/claude-limits-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const PORT = 47853;
const H = 3600000, DAY = 24 * H;
const iso = ms => new Date(ms).toISOString();

let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 10000)) { const hit = await pred(); if (hit) return hit; await sleep(100); } return null; };
const call = (method, pth, body, timeout) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...AK.agentHeadersSync(pth, body), ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout: timeout || 8000 }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const lim = async () => (((await call('GET', '/api/usage?days=1')).json || {}).limits || {});

const USAGE = { five_hour: null, seven_day: { utilization: 78, resets_at: iso(Date.now() + 5 * DAY) },
  limits: [{ kind: 'weekly_all', group: 'weekly', percent: 78, resets_at: iso(Date.now() + 5 * DAY) },
    { kind: 'weekly_scoped', group: 'weekly', percent: 20, resets_at: iso(Date.now() + 5 * DAY), scope: { model: { id: null, display_name: 'Fable' } } }] };
// A temp folder whose stored Claude figure is 14 days old and belongs to a weekly window that reset 9 days ago, and whose
// .claude.json holds an even older /usage result (so reading it brings nothing newer).
function folder(fake) {
  const ST = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-limits-')));
  fs.mkdirSync(path.join(ST, 'state'), { recursive: true }); fs.mkdirSync(path.join(ST, 'cfg'), { recursive: true }); fs.mkdirSync(path.join(ST, 'work'), { recursive: true });
  fs.writeFileSync(path.join(ST, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec' } }));
  fs.writeFileSync(path.join(ST, 'state', 'usage-limits.json'), JSON.stringify({
    claude: { at: iso(Date.now() - 14 * DAY), windows: { seven_day: { pct: 40, resetsAt: iso(Date.now() - 9 * DAY), status: 'allowed' } }, status: 'allowed', overage: false, source: '이 창의 Claude 턴' },
    codex: null,
    antigravity: { at: iso(Date.now() - 30 * H), windows: { five_hour: { pct: 10, resetsAt: iso(Date.now() - 20 * H) }, seven_day: { pct: 20, resetsAt: iso(Date.now() + 3 * DAY) } }, source: 'agy /usage' } }));
  fs.writeFileSync(path.join(ST, 'cfg', '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: Date.now() - 15 * DAY, accountUuid: 'test', utilization: { seven_day: { utilization: 35, resets_at: iso(Date.now() - 10 * DAY) } } } }));
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(fake));
  return ST;
}
const usageCalls = ST => { try { return fs.readFileSync(path.join(ST, 'fake-usage.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
async function start(ST) {
  const env = { ...process.env }; for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC)/i.test(k)) delete env[k];
  Object.assign(env, { SHARED_TEST_DIR: ST, CLAUDE_CONFIG_DIR: path.join(ST, 'cfg') });
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const run = { server, log: '', exited: null };
  server.stdout.on('data', d => { run.log += d; }); server.stderr.on('data', d => { run.log += d; });
  run.closed = new Promise(r => server.on('close', c => { run.exited = c; r(c); }));
  if (!await until(() => new RegExp(':' + PORT).test(run.log), 15000)) { console.error('the test instance did not start:\n' + run.log.slice(-600)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  return run;
}
async function stop(run, ST) {
  if (run.exited === null) { try { run.server.kill(); } catch (e) { /* gone */ } await Promise.race([run.closed, sleep(3000)]); }
  await sleep(300); try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* leave it to the temp folder */ }
}

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }

  // ---- A: stale figure -> one free /usage check -> fresh figures; merge on a later event ----
  let ST = folder({ usage: USAGE, delay: { claude: 200, usage: 300 } });
  let run = await start(ST);
  let L = await lim();
  const c0 = L.claude || {}, w0 = (c0.windows || {}).seven_day || {};
  check('A: a weekly figure whose reset time has passed is served with stale: true', w0.stale === true && w0.pct === 40, JSON.stringify(c0).slice(0, 300));
  check('A: each window carries the time it was recorded', typeof w0.at === 'string' && Date.now() - Date.parse(w0.at) > 13 * DAY, JSON.stringify(w0));
  const ag = (L.antigravity || {}).windows || {};
  check('A: the same marking for the other tools (Antigravity: a past reset is stale, a future one is not, both carry their time)', (ag.five_hour || {}).stale === true && (ag.seven_day || {}).stale === false && !!(ag.seven_day || {}).at, JSON.stringify(ag));
  const got = await until(async () => { const c = (await lim()).claude; return c && c.refresh && c.refresh.ok === true ? c : null; }, 10000);
  check('A: the stale figure starts exactly one claude /usage check', usageCalls(ST).length === 1, JSON.stringify(usageCalls(ST)));
  const a = (usageCalls(ST)[0] || {}).args || [];
  check('A: the check is `claude -p /usage` with the Haiku guard and no saved session', ['-p', '/usage', '--model', 'haiku', '--max-turns', '--no-session-persistence', 'stream-json'].every(x => a.includes(x)), JSON.stringify(a));
  const cw = (got && got.windows) || {};
  check('A: the new figures are stored and served (weekly 78%, fresh, not stale)', !!got && (cw.seven_day || {}).pct === 78 && (cw.seven_day || {}).stale === false && Date.now() - Date.parse((cw.seven_day || {}).at) < 60000, JSON.stringify(got).slice(0, 400));
  check('A: a window the plan does not have is absent (five_hour), a per-model weekly window is kept', !cw.five_hour && (cw['Fable · 주간'] || {}).pct === 20, JSON.stringify(Object.keys(cw)));
  check('A: after a good check the next one may come 10 minutes later', !!got && Math.abs(Date.parse(got.refresh.nextAt) - Date.now() - 10 * 60000) < 30000, JSON.stringify(got && got.refresh));
  let stored = {}; try { stored = JSON.parse(fs.readFileSync(path.join(ST, 'state', 'usage-limits.json'), 'utf8')).claude || {}; } catch (e) { /* the check says so */ }
  check('A: the stored entry holds the new figures', ((stored.windows || {}).seven_day || {}).pct === 78, JSON.stringify(stored).slice(0, 300));
  for (let i = 0; i < 3; i++) await lim();
  await sleep(1200);
  check('A: while the figure is fresh, asking again starts no further check', usageCalls(ST).length === 1, String(usageCalls(ST).length));
  const recent = (((await call('GET', '/api/usage?days=1')).json || {}).recent || []);
  check('A: a check that used no tokens records no usage', !recent.some(r => r.kind === 'limits'), JSON.stringify(recent.map(r => r.kind)));
  // a Claude turn whose rate_limit_event carries only the weekly window
  const reset = Math.round((Date.now() + 5 * DAY) / 1000);
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ usage: USAGE, delay: { claude: 200 }, rateLimit: { status: 'allowed_warning', resetsAt: reset, rateLimitType: 'seven_day', utilization: 0.8, isUsingOverage: false, unifiedWindows: { seven_day: { utilization: 0.8, resetsAt: reset, status: 'allowed_warning' } } } }));
  const fableAt = (cw['Fable · 주간'] || {}).at;
  const sent = await call('POST', '/api/send', { agent: 'claude', text: 'hello', cwd: path.join(ST, 'work').replace(/\\/g, '/'), mode: 'readonly', resume: false });
  const merged = await until(async () => { const c = (await lim()).claude; return c && ((c.windows || {}).seven_day || {}).pct === 80 ? c : null; }, 15000);
  const mw = (merged && merged.windows) || {};
  check('A: a turn\'s rate_limit_event updates the window it carries', !!merged, JSON.stringify([sent.status, (await lim()).claude]).slice(0, 400));
  check('A: …and keeps the windows it does not carry, each with its own record time', (mw['Fable · 주간'] || {}).pct === 20 && (mw['Fable · 주간'] || {}).at === fableAt && Date.parse((mw.seven_day || {}).at) > Date.parse(fableAt || 0), JSON.stringify(mw).slice(0, 400));
  check('A: a turn through the window refreshes the figure, so no extra check is made', usageCalls(ST).length === 1, String(usageCalls(ST).length));
  // a turn whose event names the Fable week by its internal type, plus a type this code does not know
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ usage: USAGE, delay: { claude: 200 }, rateLimit: { status: 'allowed', resetsAt: reset, rateLimitType: 'seven_day', utilization: 0.82, isUsingOverage: false,
    unifiedWindows: { seven_day: { utilization: 0.82, resetsAt: reset, status: 'allowed' }, seven_day_overage_included: { utilization: 0.25, resetsAt: reset, status: 'allowed' }, seven_day_cowork: { utilization: 0.3, resetsAt: reset, status: 'allowed' } } } }));
  await call('POST', '/api/send', { agent: 'claude', text: 'hello again', cwd: path.join(ST, 'work').replace(/\\/g, '/'), mode: 'readonly', resume: false });
  const inc = await until(async () => { const c = (await lim()).claude; return c && ((c.windows || {}).seven_day || {}).pct === 82 ? c : null; }, 15000);
  const iw = (inc && inc.windows) || {};
  check('A: an event\'s seven_day_overage_included updates the "Fable · 주간" window /usage reported: one window, the newer figure', (iw['Fable · 주간'] || {}).pct === 25 && (iw['Fable · 주간'] || {}).status === 'allowed' && Date.parse((iw['Fable · 주간'] || {}).at) > Date.parse(fableAt || 0), JSON.stringify(iw).slice(0, 500));
  check('A: …no window is served under an internal name, and a type the code does not know is left out', JSON.stringify(Object.keys(iw).sort()) === JSON.stringify(['Fable · 주간', 'seven_day']), JSON.stringify(Object.keys(iw)));
  await stop(run, ST);

  // ---- B: an accepted restart starts nothing ----
  ST = folder({ usage: USAGE, delay: { usage: 300 } });
  run = await start(ST);
  // Allow the idle server to syntax-check every module before it replies.
  // The checks on the half-second exit window below stay unchanged.
  const r = await call('POST', '/api/restart', { force: true }, 60000);
  const lateAsk = await call('GET', '/api/usage?days=1');
  const code = await Promise.race([run.closed, sleep(6000).then(() => 'still running')]);
  await sleep(1500);
  check('B: the restart was accepted and the instance exited', r.status === 200 && code === 0, JSON.stringify([r.status, code]));
  check('B: asking for the limits during the restart starts no check', usageCalls(ST).length === 0, JSON.stringify([lateAsk.status, usageCalls(ST).length]));
  if (lateAsk.status !== 200) out.push('note: this PC was slow just then: the instance had exited before the late request reached it, so the restart guard itself was not exercised in this run');
  await stop(run, ST);

  // ---- C: a failing check backs off ----
  ST = folder({ usageFail: true, delay: { usage: 200 } });
  run = await start(ST);
  await lim();
  const bad = await until(async () => { const c = (await lim()).claude; return c && c.refresh && c.refresh.ok === false ? c : null; }, 10000);
  check('C: a failed check is reported with a reason', !!bad && !!bad.refresh.error, JSON.stringify(bad && bad.refresh));
  check('C: after a failure the next try waits 30 minutes', !!bad && Date.parse(bad.refresh.nextAt) - Date.now() > 29 * 60000, JSON.stringify(bad && bad.refresh));
  check('C: the old figure stays and still reads as stale', !!bad && ((bad.windows || {}).seven_day || {}).stale === true && ((bad.windows || {}).seven_day || {}).pct === 40, JSON.stringify(bad && bad.windows));
  for (let i = 0; i < 3; i++) await lim();
  await sleep(1000);
  check('C: it is not retried meanwhile (one call in all)', usageCalls(ST).length === 1, String(usageCalls(ST).length));
  await stop(run, ST);

  // ---- D: a CLI that sends "/usage" to the model trips the breaker: once a day from then on ----
  const rs = Math.round((Date.now() + 5 * DAY) / 1000);
  ST = folder({ usageTokens: true, delay: { usage: 200 }, rateLimit: { status: 'allowed_warning', resetsAt: rs, rateLimitType: 'seven_day', utilization: 0.81, isUsingOverage: false, unifiedWindows: { seven_day: { utilization: 0.81, resetsAt: rs, status: 'allowed_warning' } } } });
  run = await start(ST);
  await lim();
  const paid = await until(async () => { const c = (await lim()).claude; return c && c.refresh && c.refresh.ok !== null && !c.refresh.busy ? c : null; }, 10000);
  const rec = (((await call('GET', '/api/usage?days=1')).json || {}).recent || []).filter(x => x.kind === 'limits');
  check('D: a /usage run that used tokens is recorded under kind "limits"', rec.length === 1 && rec[0].output === 13, JSON.stringify(rec));
  check('D: …it counts as ok because its rate_limit_event updated the entry, though no cache was written', !!paid && paid.refresh.ok === true && ((paid.windows || {}).seven_day || {}).pct === 81, JSON.stringify(paid && { r: paid.refresh, w: paid.windows }).slice(0, 300));
  check('D: …and the next run may come only 24 hours later', !!paid && paid.refresh.paid === true && Date.parse(paid.refresh.nextAt) - Date.now() > 23 * H, JSON.stringify(paid && paid.refresh));
  for (let i = 0; i < 3; i++) await lim();
  await sleep(1000);
  check('D: a second request soon after starts no second run', usageCalls(ST).length === 1, String(usageCalls(ST).length));
  await stop(run, ST);

  // ---- E: figures stored before the mapping (the Fable week twice, once under its internal name) are cleaned on load ----
  ST = folder({ usage: USAGE, delay: { claude: 200, usage: 300 } });
  const resetE = iso(Date.now() + 5 * DAY), newer = iso(Date.now() - 60000), older = iso(Date.now() - 41 * 60000);
  fs.writeFileSync(path.join(ST, 'state', 'usage-limits.json'), JSON.stringify({ claude: { at: newer, status: 'allowed', overage: false, source: '이 창의 Claude 턴', windows: {
    seven_day: { pct: 61, resetsAt: resetE, status: 'allowed', at: newer }, 'Fable · 주간': { pct: 9, resetsAt: resetE, at: older },
    seven_day_overage_included: { pct: 11, resetsAt: resetE, status: 'allowed', at: newer }, seven_day_cowork: { pct: 5, resetsAt: resetE, at: newer } } }, codex: null, antigravity: null }));
  fs.writeFileSync(path.join(ST, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec', defaults: { claude: { model: 'fable' } } } }));
  run = await start(ST);
  const ew = ((await lim()).claude || {}).windows || {};
  check('E: one Fable week after the load, holding the newer of the two figures', (ew['Fable · 주간'] || {}).pct === 11 && (ew['Fable · 주간'] || {}).at === newer, JSON.stringify(ew).slice(0, 400));
  check('E: …and nothing under an internal name or an unknown type', JSON.stringify(Object.keys(ew).sort()) === JSON.stringify(['Fable · 주간', 'seven_day']), JSON.stringify(Object.keys(ew)));
  let storedE = {}; try { storedE = JSON.parse(fs.readFileSync(path.join(ST, 'state', 'usage-limits.json'), 'utf8')).claude || {}; } catch (e) { /* the check says so */ }
  check('E: the stored file is cleaned as well', JSON.stringify(Object.keys(storedE.windows || {}).sort()) === JSON.stringify(['Fable · 주간', 'seven_day']), JSON.stringify(storedE.windows).slice(0, 300));

  // an event that names only a type this code does not know changes nothing
  const rsE = Math.round((Date.now() + 5 * DAY) / 1000);
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ usage: USAGE, delay: { claude: 200 }, rateLimit: { status: 'allowed', resetsAt: rsE, rateLimitType: 'seven_day_cowork', utilization: 0.5, isUsingOverage: false } }));
  const sentE = await call('POST', '/api/send', { agent: 'claude', text: 'hello', cwd: path.join(ST, 'work').replace(/\\/g, '/'), mode: 'readonly', resume: false });
  const jobE = sentE.json && sentE.json.jobId;
  await until(async () => ((await call('GET', '/api/job?id=' + encodeURIComponent(jobE))).json || {}).status === 'done', 15000);
  await sleep(300);
  // Check the summary after the unknown-type event, from a turn whose key is still live.
  const expired = await call('POST', '/api/agent/conversations', { jobId: jobE });
  check('E: the completed turn cannot query limits', expired.status === 403, String(expired.status));
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ usage: USAGE, delay: { claude: 1500 } }));
  const reader = await call('POST', '/api/send', { agent: 'claude', text: 'limits', cwd: path.join(ST, 'work'), mode: 'readonly', resume: false });
  const jobId = reader.json?.jobId;
  if (!jobId || !await AK.agentKeyWait(ST, jobId)) throw Error('missing live helper key');
  const mc = (((await call('POST', '/api/agent/conversations', { jobId })).json || {}).models || []).find(x => x.agent === 'claude') || {};
  check('E: list_conversations shows the Fable week once, by its name, for a Fable default', JSON.stringify(mc.left) === JSON.stringify({ seven_day: '39%', 'Fable · 주간': '89%' }), JSON.stringify(mc));
  const uw = ((await lim()).claude || {}).windows || {};
  check('E: an event with only an unknown type adds no window and leaves the figures as they were', JSON.stringify(Object.keys(uw).sort()) === JSON.stringify(['Fable · 주간', 'seven_day']) && (uw.seven_day || {}).at === newer, JSON.stringify([sentE.status, uw]).slice(0, 400));
  await until(async () => ((await call('GET', '/api/job?id=' + encodeURIComponent(jobId))).json || {}).status === 'done', 15000);
  await stop(run, ST);

  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} FAILED of ${out.length}` : `\nall ${out.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('harness error', e); process.exit(2); });
