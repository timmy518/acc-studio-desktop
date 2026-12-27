'use strict';
// Token-free test of work_branch (branches for several models, driven only by the models) in a running window: live-view.js as a
// second instance on port 47859 with the fake CLIs of tests/shared-conversation. A fake Claude turn in a tracked project folder
// gets a key; the test calls /api/work-branch with that key the way the turn's MCP tool does: fork a copy for Codex, run a
// Codex branch turn in it (the fake writes files there), merge it back while the folder changed too (safe: the approval card is
// answered here), a conflict settled with choices, a readonly turn refused, an auto turn merging without a card, and the studio
// page closed; after an instance restart the branch sessions are still marked (sessions.branchSessions is stored and read back).
// No model is called; production is not touched.
// Usage: node tests/work-branch/work-branch-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const PORT = 47859;
const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-wb-'));
const PROJ = path.join(ST, 'proj');
fs.mkdirSync(PROJ, { recursive: true }); fs.mkdirSync(path.join(ST, 'work'), { recursive: true });
fs.writeFileSync(path.join(PROJ, 'work-context.json'), JSON.stringify({ project_id: 'wb-test' }));
fs.writeFileSync(path.join(PROJ, 'a.js'), 'module.exports = { a: 1 };\n');
fs.writeFileSync(path.join(PROJ, 'notes.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\n');
const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(cfg));
const read = f => { try { return fs.readFileSync(path.join(PROJ, f), 'utf8'); } catch (e) { return null; } };

let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (method, pth, body, headers = {}, timeout = 20000) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...headers, ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j, text: s }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 30000)) { const hit = await pred(); if (hit) return hit; await sleep(100); } return null; };
const keyOf = jobId => {
  let lines = []; try { lines = fs.readFileSync(path.join(ST, 'fake-args.jsonl'), 'utf8').split('\n').filter(Boolean); } catch (e) { return null; }
  for (const l of lines) { const x = JSON.parse(l); if (x.job !== jobId) continue; for (const a of x.args) { const m = String(a).match(/"WORK_BRANCH_KEY":"([0-9a-f]{48})"/); if (m) return m[1]; } }
  return null;
};
async function turn(mode, text) { // a fake Claude turn in the project folder that stays running long enough to be driven
  const r = await call('POST', '/api/send', { agent: 'claude', cwd: PROJ, mode, text, resume: false });
  const id = r.json && r.json.jobId;
  const key = await until(() => keyOf(id), 15000);
  return { id, key, wb: (body, timeout) => call('POST', '/api/work-branch', { jobId: id, ...body }, { 'X-Work-Key': key || '' }, timeout || 30000) };
}
const cardFor = jobId => call('GET', '/api/approval/list').then(r => ((r.json && r.json.pending) || []).find(a => a.jobId === jobId && a.tool === '분기 합치기'));
async function mergeWithCard(t, body, allow = true) {
  const pending = t.wb({ op: 'merge', ...body }, 60000);
  const card = await until(() => cardFor(t.id), 20000);
  if (card) await call('POST', '/api/approval/decide', { id: card.id, allow });
  return { card, r: (await pending).json || {} };
}

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  fake({ args: true, delay: { claude: 60000 }, cwdWrites: [{ who: 'codex', file: 'b.js', text: 'module.exports = 2;\n' }, { who: 'codex', file: 'notes.txt', text: 'one\nTWO\nthree\nfour\nfive\nsix\n' }] });
  let server = null, log = '';
  const startServer = () => {
    log = ''; server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
    return until(() => new RegExp(':' + PORT).test(log), 20000);
  };
  const up = await startServer();
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-800)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  try {
    // ---- the studio page is closed to people ----
    check('the studio page is gone', (await call('GET', '/versions/studio')).status === 404, '');
    check('the studio page script is gone', (await call('GET', '/versions/studio.js')).status === 404, '');
    check('the studio page API is gone', (await call('POST', '/api/work-versions/00000000-0000-0000-0000-000000000000/studio', { op: 'status' })).status === 404, '');
    check('studio.css stays for the cluster and backup pages', (await call('GET', '/versions/studio.css')).status === 200, '');
    const bp = await call('GET', '/backup');
    check('the backup settings page is served (this PC first, an added location optional)', bp.status === 200 && /자동 백업/.test(bp.text) && /이 PC/.test(bp.text) && /추가 위치/.test(bp.text), String(bp.status));

    // ---- a safe turn: fork, deny a model launch, merge ----
    const t = await turn('safe', '분기 시험');
    check('a turn in a tracked project folder gets a branch key', !!t.key, 'no WORK_BRANCH_KEY in the MCP config');
    check('a call without the key is refused', (await call('POST', '/api/work-branch', { jobId: t.id, op: 'status' })).status === 403, '');
    check('a call with a wrong key is refused', (await call('POST', '/api/work-branch', { jobId: t.id, op: 'status' }, { 'X-Work-Key': '0'.repeat(48) })).status === 403, '');
    const st0 = (await t.wb({ op: 'status' })).json || {};
    check('status answers for the project', st0.project === 'wb-test' && Array.isArray(st0.branches), JSON.stringify(st0));
    const f1 = (await t.wb({ op: 'fork', agent: 'codex', title: 'b.js 추가' })).json || {};
    check('fork makes a copy of the folder for Codex', f1.branch && f1.owner === 'codex' && f1.folder && fs.existsSync(path.join(f1.folder, 'a.js')), JSON.stringify(f1));
    fs.writeFileSync(path.join(PROJ, 'notes.txt'), 'one\ntwo\nthree\nfour\nfive\nSIX\n'); // meanwhile the folder changes elsewhere in the same file
    const r1 = (await t.wb({ op: 'run', branch: f1.branch, instruction: 'b.js를 만들고 notes.txt 둘째 줄을 대문자로', timeout_sec: 60 }, 90000)).json || {};
    check('branch run cannot start a worker', !!r1.error && !r1.childJobId && !fs.existsSync(path.join(f1.folder,'b.js')), JSON.stringify(r1));
    // Apply fixture edits directly so the diff, merge and conflict coverage stays intact.
    fs.writeFileSync(path.join(f1.folder,'b.js'), 'module.exports = 2;\n');
    fs.writeFileSync(path.join(f1.folder,'notes.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\n');
    check('the branch turn did not touch the project folder', read('b.js') === null, read('b.js'));
    const m1 = await mergeWithCard(t, { branch: f1.branch });
    check('under safe permission a merge asks the user first', !!m1.card, 'no approval card');
    check('the merge writes the branch into the folder', m1.r.ok && read('b.js') === 'module.exports = 2;\n', JSON.stringify(m1.r));
    check('changes on both sides of one file are combined', read('notes.txt') === 'one\nTWO\nthree\nfour\nfive\nSIX\n', JSON.stringify(read('notes.txt')));
    check('the merged copy is removed', m1.r.removedCopy === true && !fs.existsSync(f1.folder), JSON.stringify(m1.r));
    // Check the saved diff after checkpoint at merge, including after cleanup of the copy.
    const d1 = (await t.wb({ op: 'diff', branch: f1.branch.slice(0, 8) })).json || {};
    check('diff by id prefix lists the branch changes', d1.files && d1.files.some(x => x.path === 'b.js' && x.change === '추가'), JSON.stringify(d1));
    const st1 = (await t.wb({ op: 'status' })).json || {};
    check('status shows the branch merged', (st1.branches || []).some(b => b.branch === f1.branch && b.state === 'merged'), JSON.stringify(st1));
    check('a merged branch cannot be merged again', /열린 분기만/.test(((await t.wb({ op: 'merge', branch: f1.branch })).json || {}).error || ''), '');

    // ---- a conflict, then settled with choices; a refusal leaves the folder alone ----
    fake({ args: true, delay: { claude: 60000 }, cwdWrites: [{ who: 'codex', file: 'a.js', text: 'module.exports = { a: 2 };\n' }] });
    const f2 = (await t.wb({ op: 'fork', agent: 'codex', title: 'a 바꾸기' })).json || {};
    fs.writeFileSync(path.join(PROJ, 'a.js'), 'module.exports = { a: 3 };\n');
    const r2 = (await t.wb({ op: 'run', branch: f2.branch, instruction: 'a를 2로', timeout_sec: 60 }, 90000)).json || {};
    check('second branch run is also denied', !!r2.error && !r2.childJobId, JSON.stringify(r2));
    fs.writeFileSync(path.join(f2.folder,'a.js'), 'module.exports = { a: 2 };\n');
    const c2 = (await t.wb({ op: 'merge', branch: f2.branch })).json || {};
    check('a conflict comes back without asking and without writing', c2.ok === false && (c2.conflicts || []).some(c => c.path === 'a.js') && read('a.js') === 'module.exports = { a: 3 };\n', JSON.stringify(c2));
    const no = await mergeWithCard(t, { branch: f2.branch, choices: [{ path: 'a.js', use: 'branch' }] }, false);
    check('a declined card leaves the folder as it was', no.card && no.r.ok === false && read('a.js') === 'module.exports = { a: 3 };\n', JSON.stringify(no.r));
    const m2 = await mergeWithCard(t, { branch: f2.branch, choices: [{ path: 'a.js', use: 'branch' }] });
    check('choices settle the conflict and the merge goes through', m2.r.ok && read('a.js') === 'module.exports = { a: 2 };\n', JSON.stringify(m2.r));

    // ---- a readonly turn only looks ----
    const ro = await turn('readonly', '읽기 전용 시험');
    check('a readonly turn may read the branch list', ((await ro.wb({ op: 'status' })).json || {}).project === 'wb-test', '');
    check('a readonly turn may not fork', /읽기 전용/.test(((await ro.wb({ op: 'fork', agent: 'codex' })).json || {}).error || ''), '');

    // ---- an auto turn merges without a card once the checks pass; a syntax error stops a merge ----
    fake({ args: true, delay: { claude: 60000 }, cwdWrites: [{ who: 'codex', file: 'c.js', text: 'module.exports = 3;\n' }] });
    const au = await turn('auto', '자동 시험');
    const f3 = (await au.wb({ op: 'fork', agent: 'codex', title: 'c.js' })).json || {};
    const r3 = (await au.wb({ op: 'run', branch: f3.branch, instruction: 'c.js', timeout_sec: 60 }, 90000)).json || {};
    check('auto mode also denies branch launch', !!r3.error && !r3.childJobId);
    fs.writeFileSync(path.join(f3.folder,'c.js'), 'module.exports = 3;\n');
    const m3 = (await au.wb({ op: 'merge', branch: f3.branch }, 60000)).json || {};
    check('under auto a merge needs no card', m3.ok && m3.approvedBy === 'auto' && read('c.js') === 'module.exports = 3;\n' && !(await cardFor(au.id)), JSON.stringify(m3));
    fake({ args: true, delay: { claude: 60000 }, cwdWrites: [{ who: 'codex', file: 'd.js', text: 'module.exports = (;\n' }] });
    const f4 = (await au.wb({ op: 'fork', agent: 'codex', title: 'broken' })).json || {};
    fs.writeFileSync(path.join(f4.folder,'d.js'), 'module.exports = (;\n');
    const m4 = (await au.wb({ op: 'merge', branch: f4.branch }, 60000)).json || {};
    check('a syntax error in the branch stops the merge', m4.ok === false && /검사/.test(m4.error || '') && read('d.js') === null, JSON.stringify(m4));
    const cl = (await au.wb({ op: 'close', branch: f4.branch })).json || {};
    check('close discards the branch and its copy', cl.state === 'archived' && cl.removedCopy === true && !fs.existsSync(f4.folder), JSON.stringify(cl));

    // ---- the branch sessions stay marked after a restart (left out of a conversation's lanes and latest) ----
    const marks = () => { try { return JSON.parse(fs.readFileSync(path.join(ST, 'state', 'webchat-sessions.json'), 'utf8')).branchSessions || {}; } catch (e) { return {}; } };
    check('refused launches leave no branch sessions', !Object.keys(marks()).length, JSON.stringify(marks()));
    const closed = new Promise(r => server.on('close', r));
    try { server.kill(); } catch (e) { /* gone */ }
    await Promise.race([closed, sleep(5000)]); await sleep(300);
    // Previous versions could run work in a branch. Keep their historical session markers.
    const dbFile = path.join(ST, 'state', 'webchat-sessions.json');
    const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    db.branchSessions = { 'legacy-branch-session': true };
    fs.writeFileSync(dbFile, JSON.stringify(db));
    const before = Object.keys(marks());
    check('the instance starts again on the same state', !!(await startServer()), log.slice(-400));
    await call('POST', '/api/setting', { autoName: false }); // anything that saves the sessions state
    const after = marks();
    const convs = ((await call('GET', '/api/sessions')).json || {}).sessions || [];
    check('after a restart and a save the marks are still there, and no branch session is a conversation\'s latest', before.length >= 1 && before.every(id => after[id]) && !convs.some(c => Object.values(c.latest || {}).some(id => before.includes(id))), JSON.stringify({ before, after: Object.keys(after) }));
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
  }
  await sleep(300);
  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* a file may still be open */ }
  process.exit(failed ? 1 : 0);
})();
