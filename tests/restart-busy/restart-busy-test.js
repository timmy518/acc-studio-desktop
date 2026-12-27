'use strict';
// Token-free test of what POST /api/restart refuses to cut off (busyReason in live-view.js). A restart used to look only at turns
// that are running, so it went through between two speeches of a debate, between two steps of a team pipeline, in the seconds
// before an automatic review starts, in the middle of a restore and while a digest or summary was being written.
// It starts a live-view.js as a second instance on port 47851 with fake CLIs (the wrapper and the fake CLI of
// tests/shared-conversation), with its own log, state and working folder in a temp folder. No model is called and the production
// server is not touched. A test instance has no autostart loop, so a restart that gets past the busy check is refused by the next
// guard ("자동 실행 루프가 돌고 있지 않아") and the instance stays up: that answer is how the test sees "not busy". Only the
// last step sends {"force":true} to an idle instance, which makes it exit.
// Usage: node tests/restart-busy/restart-busy-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn, spawnSync } = require('child_process');
const http = require('http'), net = require('net'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const PORT = 47851;
// On hosted Windows TEMP can use an 8.3 alias. Use Git's full path for both snapshot queries.
const ST = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-restart-')));
const WORK = path.join(ST, 'work').replace(/\\/g, '/');
const FILES = 40; // enough files that writing them back takes a while (one git call each)
fs.mkdirSync(WORK, { recursive: true }); fs.mkdirSync(path.join(ST, 'state'), { recursive: true });
for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(WORK, `f${i}.txt`), 'one\n');
spawnSync('git', ['init', '-q'], { cwd: WORK, windowsHide: true });
fs.writeFileSync(path.join(ST, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec' } }));
const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(cfg));
fake({ delay: { claude: 400, codex: 400 } });

let failed = 0; const out = [], notes = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A POST whose headers have reached the server while its body has not: finish() sends the body and gives back the raw answer
// ('' when the connection was closed without one).
function halfSent(pth, body) {
  const d = JSON.stringify(body);
  const sock = net.connect(PORT, '127.0.0.1'); sock.setEncoding('utf8');
  let resp = ''; sock.on('data', c => { resp += c; }); sock.on('error', () => {});
  const over = new Promise(r => sock.on('close', r));
  sock.write(`POST ${pth} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Type: application/json\r\nX-Agent-Chat: 1\r\nContent-Length: ${Buffer.byteLength(d)}\r\nConnection: close\r\n\r\n`);
  return { finish: async () => { try { sock.write(d); } catch (e) { /* already closed */ } await Promise.race([over, sleep(5000)]); try { sock.destroy(); } catch (e) { /* gone */ } return resp; } };
}
const call = (method, pth, body, timeout) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout: timeout || 8000 }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const events = [];
function listen() {
  http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, res => {
    let buf = '';
    res.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (chunk.match(/^event: (.*)$/m) || [])[1]; const data = (chunk.match(/^data: (.*)$/m) || [])[1]; if (!ev) continue; try { events.push({ ev, d: JSON.parse(data), at: Date.now() }); } catch (e) { /* skip */ } } });
    res.on('error', () => {});
  }).on('error', () => {});
}
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 30000)) { const hit = pred(); if (hit) return hit; await sleep(50); } return null; };
const LOOP = /자동 실행 루프가 돌고 있지 않아/; // the answer of the guard after the busy check: the server was not busy
const errOf = r => (r && r.json && r.json.error) || '';
const meta = async () => (await call('GET', '/api/meta')).json || {};
let exited = null;
// Nothing under way on the instance (an older live-view.js has no "busy": then nothing running or queued).
async function idle(ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 60000) && exited === null) {
    const m = (await call('GET', '/api/meta')).json;
    if (m && (typeof m.busy === 'string' ? m.busy === '' : Object.values(m.running || {}).every(a => !a.length) && Object.values(m.queued || {}).every(n => !n))) return true;
    await sleep(200);
  }
  return false;
}
// Asks for a restart again and again until done() says so. Each entry: when the answer came, what it said, and what /api/meta
// called "busy" at about the same moment.
async function hammer(done, ms) {
  const got = [], t0 = Date.now();
  while (!done() && exited === null && Date.now() - t0 < (ms || 120000)) {
    const [r, m] = await Promise.all([call('POST', '/api/restart', {}), call('GET', '/api/meta')]);
    got.push({ at: Date.now(), status: r.status, error: errOf(r), busy: m.json ? m.json.busy : undefined });
    await sleep(40);
  }
  return got;
}
const brief = list => JSON.stringify(list.slice(0, 60).map(x => `${x.status}:${LOOP.test(x.error) ? 'NOT-BUSY' : x.error.slice(0, 14)}${x.busy === undefined ? '' : x.busy ? '' : '/meta-free'}`));

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  const closed = new Promise(r => server.on('close', c => { exited = c; r(c); }));
  const up = await until(() => /:47851/.test(log), 15000);
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-600)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  listen(); await sleep(300);
  const finish = async () => {
    if (exited === null) { try { server.kill(); } catch (e) { /* gone */ } await Promise.race([closed, sleep(3000)]); }
    await sleep(300);
    try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* leave it to the temp folder */ }
    console.log(out.join('\n'));
    if (notes.length) console.log(notes.join('\n'));
    console.log(failed ? `\n${failed} FAILED of ${out.length}` : `\nall ${out.length} checks passed`);
    process.exit(failed ? 1 : 0);
  };
  const stillUp = async where => { if (exited === null) return true; check(`the instance stayed up (${where})`, false, `it exited with code ${exited}: a restart went through while work was under way; the remaining checks were skipped`); await finish(); return false; };

  // ---- idle ----
  let m = await meta();
  check('idle: /api/meta says "busy" is empty', m.busy === '', JSON.stringify(m.busy));
  // An idle request runs node --check on every server module before it
  // checks the supervisor. Busy requests must still refuse promptly.
  const fullScanTimeout = 60000;
  let r = await call('POST', '/api/restart', {}, fullScanTimeout);
  check('idle: the busy check lets a restart through to the next guard', r.status === 409 && LOOP.test(errOf(r)), JSON.stringify(r));

  // ---- a running turn (as before), and two conversations for the later steps ----
  fake({ delay: { claude: 1500, codex: 400 } });
  let from = events.length;
  const s1 = await call('POST', '/api/send', { agent: 'claude', text: 'first conversation', cwd: WORK, mode: 'readonly', resume: false });
  await until(() => events.slice(from).find(e => e.ev === 'job.start' && e.d.jobId === (s1.json || {}).jobId), 15000);
  r = await call('POST', '/api/restart', { force: true });
  check('a running turn: refused, and force does not override it', r.status === 409 && /진행 중인 작업이 끝난 뒤/.test(errOf(r)), JSON.stringify(r));
  if (!await stillUp('a running turn')) return;
  const d1 = await until(() => events.slice(from).find(e => e.ev === 'job.done' && e.d.jobId === (s1.json || {}).jobId), 30000);
  const root1 = d1 && d1.d.sessionId;
  fake({ delay: { claude: 400, codex: 400 } });
  from = events.length;
  const s2 = await call('POST', '/api/send', { agent: 'codex', text: 'second conversation', cwd: WORK, mode: 'readonly', resume: false });
  const d2 = await until(() => events.slice(from).find(e => e.ev === 'job.done' && e.d.jobId === (s2.json || {}).jobId), 30000);
  const root2 = d2 && d2.d.sessionId;
  check('two conversations exist for the steps below', !!root1 && !!root2 && root1 !== root2, JSON.stringify([root1, root2]));
  await sleep(600); await idle();

  // ---- a debate: between its speeches no turn is running ----
  from = events.length;
  const dbt = await call('POST', '/api/debate', { cwd: WORK, rounds: 1, first: 'claude', second: 'codex', topic: 'T-restart', tools: 'none' }, 30000);
  let doneAt = 0;
  const debateDone = () => { const e = events.slice(from).find(x => x.ev === 'debate.done' && x.d.id === (dbt.json || {}).id); if (e && !doneAt) doneAt = e.at; return !!e; };
  const hp = hammer(debateDone);
  await until(() => events.slice(from).find(e => e.ev === 'job.done'), 60000); // the first speech is over: the gap before the second
  const forced = await call('POST', '/api/restart', { force: true });
  const got = await hp;
  if (!await stillUp('a debate between two speeches')) return;
  let early = got.filter(x => x.at < doneAt - 300);
  check('debate: every restart asked for while it went on was refused as busy', early.length > 5 && early.every(x => x.status === 409 && !LOOP.test(x.error)), brief(early));
  check('debate: between two speeches the answer names the debate', got.some(x => /토론이 진행 중/.test(x.error)), brief(got));
  check('debate: force does not override it between two speeches', forced.status === 409 && /토론이 진행 중/.test(errOf(forced)), JSON.stringify(forced));
  check('debate: /api/meta said "busy" all the while', early.length > 5 && early.every(x => typeof x.busy === 'string' && x.busy), brief(early));
  await idle();
  r = await call('POST', '/api/restart', {}, fullScanTimeout);
  check('debate over: the server is free again', (await meta()).busy === '' && r.status === 409 && LOOP.test(errOf(r)), JSON.stringify(r));

  // ---- stopping a debate between two speeches frees the server at once ----
  from = events.length;
  const db2 = await call('POST', '/api/debate', { cwd: WORK, rounds: 2, first: 'claude', second: 'codex', topic: 'T-stop', tools: 'none' }, 30000);
  await until(() => events.slice(from).find(e => e.ev === 'job.done'), 60000);
  const mid = await meta();
  await call('POST', '/api/debate/stop', { id: (db2.json || {}).id });
  m = await meta();
  check('a debate stopped between two speeches frees the server at once', /토론이 진행 중/.test(mid.busy || '') && m.busy === '', JSON.stringify([mid.busy, m.busy]));
  await sleep(1800); await idle();

  // ---- a team pipeline: between its steps no turn is running ----
  const team = await call('POST', '/api/team', { op: 'save', team: { name: 'T', flow: 'pipeline', merge: false, members: [{ root: root1 }, { root: root2 }] } });
  from = events.length;
  await call('POST', '/api/team/run', { teamId: ((team.json || {}).team || {}).id, task: 'pipeline task', mode: 'readonly' });
  let teamAt = 0;
  const tg = await hammer(() => { const e = events.slice(from).find(x => x.ev === 'team.done'); if (e && !teamAt) teamAt = e.at; return !!e; });
  if (!await stillUp('a team pipeline between two steps')) return;
  early = tg.filter(x => x.at < teamAt - 300);
  check('team pipeline: every restart asked for while it went on was refused as busy', early.length > 5 && early.every(x => x.status === 409 && !LOOP.test(x.error)), brief(early));
  check('team pipeline: between two steps the answer names the team run', tg.some(x => /팀 작업이 진행 중/.test(x.error)), brief(tg));
  check('team pipeline: both steps ran', events.slice(from).filter(e => e.ev === 'job.start').length === 2, JSON.stringify(events.slice(from).filter(e => e.ev === 'job.start').map(e => e.d.agent)));
  await idle();

  // ---- an automatic review: it starts five seconds after the answer it reviews ----
  await call('POST', '/api/review', { root: root1, mode: 'codex', perm: 'readonly' });
  from = events.length;
  const s3 = await call('POST', '/api/send', { agent: 'claude', text: 'please review this', cwd: WORK, mode: 'readonly', sessionId: root1 });
  await until(() => events.slice(from).find(e => e.ev === 'job.done' && e.d.jobId === (s3.json || {}).jobId), 30000);
  let reviewAt = 0;
  const rg = await hammer(() => { const e = events.slice(from).find(x => x.ev === 'job.start' && x.d.review === true); if (e && !reviewAt) reviewAt = e.at; return !!e; }, 20000);
  if (!await stillUp('the seconds before an automatic review')) return;
  early = rg.filter(x => x.at < reviewAt - 300); // as above: an answer that came around the start of the review turn proves nothing either way
  check('automatic review: in the seconds before it starts a restart is refused', early.length > 5 && early.every(x => x.status === 409 && !LOOP.test(x.error)) && rg.some(x => /자동 검토가 곧 시작/.test(x.error)), brief(rg));
  check('automatic review: it then runs', events.slice(from).some(e => e.ev === 'job.start' && e.d.review === true), 'no review turn started');
  await call('POST', '/api/review', { root: root1, mode: 'off' });
  await idle();

  // ---- a summary and a digest: written by a helper call, not by a turn ----
  fake({ delay: { claude: 2500, codex: 400 } });
  const sp = call('POST', '/api/summarize', { root: root1 }, 60000);
  await sleep(600);
  r = await call('POST', '/api/restart', {}); m = await meta();
  check('summary: while it is being written a restart is refused', r.status === 409 && /대화 요약을 만드는 중/.test(errOf(r)) && m.busy === errOf(r), JSON.stringify([r, m.busy]));
  const sres = await sp;
  check('summary: it is then delivered and the server is free again', !!(sres.json && sres.json.ok) && (await meta()).busy === '', JSON.stringify(sres).slice(0, 300));
  if (!await stillUp('a summary being written')) return;
  const dp = call('POST', '/api/digest/run', {}, 60000);
  await sleep(600);
  r = await call('POST', '/api/restart', {});
  check('digest: while it is being written a restart is refused', r.status === 409 && /다이제스트/.test(errOf(r)), JSON.stringify(r));
  const dres = await dp;
  check('digest: it is then written and the server is free again', !!(dres.json && dres.json.ok) && (await meta()).busy === '', JSON.stringify(dres).slice(0, 300));
  if (!await stillUp('a digest being written')) return;
  fake({ delay: { claude: 400, codex: 400 } });

  // ---- a restore: stopping in the middle would leave the folder half restored ----
  const snap = await call('POST', '/api/snapshot', { cwd: WORK, label: 'before' }, 120000);
  const listedBefore = await call('GET', '/api/snapshots?cwd=' + encodeURIComponent(WORK));
  check('snapshot list reads the newly created module record', listedBefore.status === 200 && (listedBefore.json.snapshots || []).some(s => s.id === (snap.json || {}).id), JSON.stringify(listedBefore).slice(0, 300));
  for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(WORK, `f${i}.txt`), 'two\n');
  let restoreOver = false;
  const rp = call('POST', '/api/restore', { id: (snap.json || {}).id }, 180000).then(x => { restoreOver = true; return x; });
  await sleep(30);
  const seen = [];
  while (!restoreOver && exited === null) { seen.push(errOf(await call('POST', '/api/restart', {}))); await sleep(20); }
  const rres = await rp;
  if (!await stillUp('a restore writing files back')) return;
  check('restore: while files are being written back a restart is refused', seen.length >= 3 && seen.slice(0, -1).every(e => /파일을 되돌리는 중/.test(e)), JSON.stringify(seen.slice(0, 12).map(e => (LOOP.test(e) ? 'NOT-BUSY' : e.slice(0, 12)))));
  const back = Array.from({ length: FILES }, (_, i) => fs.readFileSync(path.join(WORK, `f${i}.txt`), 'utf8')).every(t => t === 'one\n');
  check('restore: it completes', !!(rres.json && rres.json.ok) && rres.json.restored === FILES && back, JSON.stringify(rres).slice(0, 300));
  await idle();
  check('restore over: the server is free again', (await meta()).busy === '', JSON.stringify((await meta()).busy));
  const listedAfter = await call('GET', '/api/snapshots?cwd=' + encodeURIComponent(WORK));
  const records = (listedAfter.json || {}).snapshots || [];
  check('snapshot list sees the restore timestamp and undo record', records.some(s => s.id === (snap.json || {}).id && s.restoredAt) && records.some(s => s.id === (rres.json || {}).undo && s.kind === 'before-restore'), JSON.stringify(records).slice(0, 300));

  // ---- an accepted restart: nothing new starts in the half second before the exit ----
  // Three requests meet the accepted restart: one whose headers were in before it and whose body ends after it, one that arrives
  // after it, and one that only writes a setting. The server exits half a second after accepting; if this PC stalls for longer
  // than that at this very moment, a late request meets a closed port instead (status 0), which also starts nothing: that is
  // let through with a note, so the check fails only when the server is wrong.
  from = events.length;
  const half = halfSent('/api/send', { agent: 'claude', text: 'body on its way', cwd: WORK, mode: 'readonly', resume: false });
  await sleep(250); // its headers are in and its route waits for the body
  r = await call('POST', '/api/restart', { force: true }, fullScanTimeout); // a test instance has no autostart loop
  const NAME_LATE = 'named in the last half second';
  const [lateBody, late, kept] = await Promise.all([
    half.finish(),
    call('POST', '/api/send', { agent: 'claude', text: 'too late', cwd: WORK, mode: 'readonly', resume: false }),
    call('POST', '/api/name', { root: root1, name: NAME_LATE }),
  ]);
  const code = await Promise.race([closed, sleep(6000).then(() => 'still running')]);
  const started = events.slice(from).some(e => e.ev === 'job.start');
  const st = Number((lateBody.match(/^HTTP\/1\.1 (\d+)/) || [])[1] || 0);
  const REFUSED = /다시 시작하는 중/;
  let saved = {}; try { saved = JSON.parse(fs.readFileSync(path.join(ST, 'state', 'webchat-sessions.json'), 'utf8')).names || {}; } catch (e) { /* unreadable: the check below says so */ }
  check('an accepted restart: the server says so and exits with code 0', r.status === 200 && code === 0, JSON.stringify([r, code]));
  check('…a request that arrives before the exit is refused and starts nothing', !started && (late.status === 0 || (late.status === 503 && REFUSED.test(errOf(late)))), JSON.stringify(late));
  check('…a request whose body was still on its way when the restart was accepted is refused and starts nothing', !started && (st === 0 || (st === 503 && REFUSED.test(lateBody))), JSON.stringify(lateBody.slice(0, 300)));
  check('…a request that only writes a setting still goes through', kept.status === 0 || (kept.status === 200 && Object.values(saved).includes(NAME_LATE)), JSON.stringify([kept, Object.values(saved).slice(-3)]));
  if (late.status === 0 || st === 0 || kept.status === 0) notes.push('note: this PC was slow just then: the instance had exited before a late request reached it, so that request met a closed port and the refusal itself was not exercised in this run');
  await finish();
})().catch(e => { console.error('harness error', e); process.exit(2); });
