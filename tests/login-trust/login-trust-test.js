'use strict';
// Sign-in on a running server, token-free: a live-view.js on port 47885 with the fake CLIs of tests/shared-conversation, the proxy
// mode, the tunnel port 47886 (AGENTCHAT_TUNNEL_PORT), a fixed password (LIVE_VIEW_TOKEN) and a small limit over all addresses
// (AGENTCHAT_LOGIN_GLOBAL_LIMIT=12). It checks what a tunnel on this PC sees:
//   - requests from this PC count as this PC only with a loopback Host name and no forwarding header; the tunnel port never does;
//   - a visitor is asked for the password and gets no password from /api/meta;
//   - a cookie holding the password itself is not a login (it used to be, with no limit on guesses);
//   - the lock is keyed by the address the proxy appended, so a made-up X-Forwarded-For value does not dodge it;
//   - the limit over all addresses refuses even the right password once reached.
// No model is called and the production server is not touched.
// Usage: node tests/login-trust/login-trust-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.resolve(process.argv[2] || path.join(ROOT, 'src', 'server', 'live-view.js'));
const WRAP = path.join(ROOT, 'tests', 'shared-conversation', 'instance.js');
const PORT = 47885, TUNNEL = 47886, PASS = 'test-pass-4821';
let failed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (method, pth, { body, headers = {}, port = PORT } = {}) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...headers, ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout: 8000 }, x => {
    let s = ''; x.setEncoding('utf8'); x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, text: s, json: j, headers: x.headers }); });
  });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const login = (token, headers = {}, port = PORT) => call('POST', '/api/login', { body: { token }, headers, port });

(async () => {
  for (const p of [PORT, TUNNEL]) if ((await call('GET', '/api/meta', { port: p })).status !== 0) { console.error(`port ${p} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-login-'));
  const env = { ...process.env, SHARED_TEST_DIR: ST, AGENTCHAT_LANG: 'ko', LIVE_VIEW_PROXY: '1', LIVE_VIEW_TOKEN: PASS, AGENTCHAT_TUNNEL_PORT: String(TUNNEL), AGENTCHAT_LOGIN_GLOBAL_LIMIT: '12' };
  for (const k of ['AGENTCHAT_TRUSTED_PROXIES', 'AGENTCHAT_CLIENT_IP_HEADER', 'LIVE_VIEW_AUTH_MODE']) delete env[k];
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = '';
  for (const stream of [server.stdout, server.stderr])
    stream.setEncoding('utf8').on('data', chunk => { log += chunk; });
  // HTTP replies and the child process's two pipes arrive independently on Windows.
  async function logged(pattern) {
    for (let i = 0; i < 100 && !pattern.test(log); ++i) await sleep(20);
    return pattern.test(log);
  }
  let up = false; for (let i = 0; i < 60 && !up; i++) { await sleep(250); up = (await call('GET', '/api/meta')).status === 200 && (await call('GET', '/api/meta', { port: TUNNEL })).status !== 0; }
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-800)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  try {
    // who counts as this PC
    let r = await call('GET', '/api/meta');
    check('this PC (127.0.0.1, Host 127.0.0.1) needs no password and sees the password', r.status === 200 && r.json.local === true && r.json.token === PASS && r.json.tunnel === TUNNEL, JSON.stringify({ s: r.status, local: r.json?.local, tunnel: r.json?.tunnel }));
    r = await call('GET', '/api/meta', { headers: { Host: 'localhost:' + PORT } });
    check('Host localhost is this PC too', r.status === 200 && r.json.local === true, r.status);
    r = await call('GET', '/api/meta', { headers: { Host: ['pc', 'example', 'ts', 'net'].join('.') } });
    check('a public Host name from 127.0.0.1 (an HTTP tunnel on this PC) is asked to sign in', r.status === 401, r.status);
    r = await call('GET', '/api/meta', { headers: { 'X-Forwarded-For': '203.0.113.5' } });
    check('a forwarded request from 127.0.0.1 is asked to sign in', r.status === 401, r.status);
    r = await call('GET', '/api/meta', { headers: { 'Tailscale-Funnel-Request': '?1' } });
    check('a request marked by Tailscale Funnel is asked to sign in', r.status === 401, r.status);
    r = await call('GET', '/api/meta', { port: TUNNEL });
    check('the tunnel port asks even a request that looks exactly like this PC', r.status === 401, r.status);
    r = await call('GET', '/', { port: TUNNEL });
    check('the tunnel port sends the page to the sign-in screen', r.status === 302 && r.headers.location === '/login', `${r.status} ${r.headers.location}`);
    r = await call('POST', '/api/token/rotate', { body: {}, port: TUNNEL });
    check('a PC-only change through the tunnel port is refused', r.status === 401, r.status);

    // the old cookie that held the password itself
    r = await call('GET', '/api/meta', { port: TUNNEL, headers: { Cookie: 'agentchat=' + PASS } });
    check('a cookie holding the password itself is not a login', r.status === 401, r.status);

    // signing in through the tunnel port
    r = await login(PASS, { 'X-Forwarded-For': '198.51.100.20', 'X-Forwarded-Proto': 'https' }, TUNNEL);
    const cookie = String((r.headers['set-cookie'] || [])[0] || '');
    check('the right password through the tunnel signs in with a Secure session cookie', r.status === 200 && /^agentchat=[0-9a-f]{48};/.test(cookie) && /; Secure/.test(cookie), `${r.status} ${cookie.slice(0, 60)}`);
    const sid = cookie.split(';')[0];
    r = await call('GET', '/login', { port: TUNNEL, headers: { Cookie: sid } });
    check('a late sign-in page returns to the same server without changing the session',
      r.status === 302 && r.headers.location === '/' && r.headers['cache-control'] === 'no-store' && !r.headers['set-cookie'], r.status);
    r = await call('GET', '/login', { port: TUNNEL });
    check('a visitor without a session still sees the sign-in form', r.status === 200 && r.text.includes('/api/login'), r.status);
    r = await call('GET', '/api/meta', { port: TUNNEL, headers: { Cookie: sid } });
    check('a signed-in visitor is not this PC and gets no password', r.status === 200 && r.json.local === false && r.json.token === undefined, JSON.stringify({ s: r.status, local: r.json?.local, token: r.json?.token ? 'sent' : undefined }));
    r = await call('POST', '/api/token/rotate', { body: {}, port: TUNNEL, headers: { Cookie: sid } });
    check('a signed-in visitor still cannot use a PC-only action', r.status === 403, `${r.status} ${r.text.slice(0, 80)}`);

    // the per-address lock is keyed by the address the proxy appended
    for (let i = 0; i < 10; i++) await login('wrong-' + i, { 'X-Forwarded-For': `${i + 1}.1.1.9, 198.51.100.30` });
    r = await login(PASS, { 'X-Forwarded-For': '192.0.2.77, 198.51.100.30' });
    check('10 wrong passwords lock that address even when the visitor changes the first X-Forwarded-For value', r.status === 429 && r.json?.scope === 'address', `${r.status} ${r.text}`);
    r = await login(PASS, { 'X-Forwarded-For': '198.51.100.31' });
    check('another address can still sign in', r.status === 200, r.status);
    check('the server log names the locked address', await logged(/로그인 실패 10회: 198\.51\.100\.30 → 15분 잠금/), log.split('\n').filter(l => /로그인 실패/.test(l)).slice(-1)[0]);

    // the limit over all addresses (12 here): 10 failures above, 2 more from fresh addresses reach it
    await login('wrong-a', { 'X-Forwarded-For': '198.51.100.40' });
    r = await login('wrong-b', { 'X-Forwarded-For': '198.51.100.41' });
    check('the 12th failure over all addresses is still answered as a wrong password', r.status === 401, r.status);
    r = await login(PASS, { 'X-Forwarded-For': '198.51.100.42' });
    check('then even the right password from a new address is refused for now', r.status === 429 && r.json?.scope === 'all', `${r.status} ${r.text}`);
    check('the server log says every sign-in is held', await logged(/모든 주소를 합쳐 15분 안에 12회 틀려/), log.slice(-300));
    r = await call('GET', '/api/meta', { port: TUNNEL, headers: { Cookie: sid } });
    check('a device already signed in keeps working', r.status === 200, r.status);
    r = await call('GET', '/api/meta');
    check('this PC keeps working', r.status === 200 && r.json.local === true, r.status);
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
    await sleep(300);
    try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* in use */ }
  }
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})();
