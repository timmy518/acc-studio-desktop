'use strict';
// Token-free test of the server listeners and restart guard:
//   1. one server per port on this PC (a second one leaves with exit code 3, whichever of 127.0.0.1 / 0.0.0.0 came first)
//   2. POST /api/restart refuses when the saved file does not parse or when no autostart loop is alive
// It copies live-view.js and its helper files into a temporary folder and runs the copies on port 47841 with their own
// state, so the production server (47831) and its state files are never touched and no model is called.
// Usage: node guard-test.js        Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CHECKED_MODULES } = require('../../src/server/restart-guard');
const SRC = path.join(__dirname, '..', '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-guard-'));
for (const name of ['hooks', 'src', 'web']) {
  fs.cpSync(path.join(SRC, name), path.join(DIR, name), { recursive: true });
}
const PORT = 47841;
let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function start(args, env) {
  // This suite can outlast the background CLI maintenance timer. A real
  // updater must neither run here nor hold the restart lock under test.
  const childEnv = { ...process.env, ...require('../shared-conversation/instance').fakeBins(DIR),
    AGENT_CHAT_CLI_RUNNER: process.execPath, CLAUDE_AUTO_UPDATE: '0', CLAUDE_PROBE_START_MS: '3600000',
    AGENTCHAT_RELEASE_CHECK: '0', AGENTS_HANDOFF_DIR: DIR, AGENTS_STATE_DIR: path.join(DIR, 'state'),
    AGENTS_HANDOFF_LOG: path.join(DIR, 'handoff.jsonl'), LIVE_VIEW_TOKEN_DIR: path.join(DIR, 'token'),
    SHARED_TEST_DIR: DIR, HOME: DIR, USERPROFILE: DIR,
    NODE_PATH: path.join(SRC, 'node_modules'), AGENT_CHAT_LOOP_PID: '', AGENTS_DEFAULT_CWD: DIR, ...(env || {}) };
  for (const k of ['WORK_VERSION_STATE_DIR', 'WORK_VERSION_AREA', 'WORK_VERSION_LIBRARY', 'NAS_CATALOG_DIR']) delete childEnv[k];
  const child = spawn(process.execPath, [path.join(DIR, 'src', 'server', 'live-view.js'), String(PORT), ...args], { cwd: os.homedir(), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const p = { child, out: '', err: '', code: undefined };
  child.stdout.on('data', d => { p.out += d; }); child.stderr.on('data', d => { p.err += d; });
  p.exited = new Promise(r => child.on('close', c => { p.code = c; r(c); }));
  p.ready = (async () => { for (let i = 0; i < 100; i++) { if (p.code !== undefined) return false; if (/http:\/\/(localhost|127\.0\.0\.1):47841/.test(p.out)) return true; await sleep(100); } return false; })();
  return p;
}
const stop = async p => { if (p.code === undefined) { try { p.child.kill(); } catch (e) { /* gone */ } await p.exited; } };
const call = (method, pth, body) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  // A restart checks every module in order with separate Node processes.
  // Allow for a full scan on Windows, including the Chrome channel and ZIP.
  const timeout = pth === '/api/restart' ? 30000 : 8000;
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const exitOf = p => Promise.race([p.exited, sleep(6000).then(() => 'still running')]);

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }

  // ---- one server per port ----
  let a = start([]); check('server starts on a free port', await a.ready, a.err.slice(0, 300));
  let b = start(['--lan']); let code = await exitOf(b);
  check('a second server (0.0.0.0) leaves with code 3 while a 127.0.0.1 server is up', code === 3 && /이미 47841 포트로 서버가 돌고 있어/.test(b.err), `exit=${code} err=${b.err.slice(0, 200)}`);
  await stop(b);
  check('the first server is still answering', (await call('GET', '/api/meta')).status === 200, 'meta failed');

  // ---- /api/restart without an autostart loop ----
  let r = await call('POST', '/api/restart', {});
  check('restart is refused when no autostart loop is alive', r.status === 409 && /자동 실행 루프가 돌고 있지 않아/.test((r.json || {}).error || ''), JSON.stringify(r));
  check('…and the server stays up', (await call('GET', '/api/meta')).status === 200, 'meta failed');
  r = await call('POST', '/api/restart', { force: true }); code = await exitOf(a);
  check('{"force":true} overrides the missing loop: the server exits with code 0', r.status === 200 && code === 0, JSON.stringify([r, code]));

  a = start(['--lan']); await a.ready;
  b = start([]); code = await exitOf(b);
  check('a second server (127.0.0.1) leaves with code 3 while a 0.0.0.0 server is up', code === 3, `exit=${code} err=${b.err.slice(0, 200)}`);
  await stop(b); await stop(a);

  // ---- /api/restart with a loop process id ----
  a = start([], { AGENT_CHAT_LOOP_PID: '999999' }); await a.ready;
  r = await call('POST', '/api/restart', {});
  check('a loop process id that is not running counts as no loop', r.status === 409, JSON.stringify(r));
  await stop(a);

  a = start([], { AGENT_CHAT_LOOP_PID: String(process.pid) }); await a.ready;
  const file = path.join(DIR, 'src', 'server', 'live-view.js'); const good = fs.readFileSync(file);
  fs.appendFileSync(file, '\nthis is not javascript (\n');
  r = await call('POST', '/api/restart', {});
  check('restart is refused while the saved file does not parse', r.status === 409 && /문법 오류/.test((r.json || {}).error || ''), JSON.stringify(r));
  r = await call('POST', '/api/restart', { force: true });
  check('…and force does not override that', r.status === 409 && /문법 오류/.test((r.json || {}).error || ''), JSON.stringify(r));
  check('…and the server stays up', (await call('GET', '/api/meta')).status === 200, 'meta failed');
  fs.writeFileSync(file, good);
  // Extracted modules are checked before stopping the running server too.
  for (const moduleName of CHECKED_MODULES) {
    const promptFile = path.join(DIR, 'src', 'server', moduleName);
    const goodPrompt = fs.readFileSync(promptFile);
    fs.appendFileSync(promptFile, '\nthis is not javascript (\n');
    for (const force of [false, true]) {
      r = await call('POST', '/api/restart', { force });
      check(`a broken ${moduleName} blocks restart (force=${force})`, r.status === 409 && ((r.json || {}).error || '').includes(moduleName) && /문법 오류/.test((r.json || {}).error || ''), JSON.stringify(r));
    }
    check(`the server still answers with a broken ${moduleName} on disk`, (await call('GET', '/api/meta')).status === 200, 'meta failed');
    fs.writeFileSync(promptFile, goodPrompt);
  }
  r = await call('POST', '/api/restart', {}); code = await exitOf(a);
  check('with a live loop and a good file the restart goes through: exit code 0', r.status === 200 && code === 0, JSON.stringify([r, code]));
  await stop(a);

  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* leave it to the temp folder */ }
  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} FAILED of ${out.length}` : `\nall ${out.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('harness error', e); process.exit(2); });
