'use strict';
const AK = require('../shared-conversation/agent-key'); // the turn keys the fake CLI records, for the model tool routes
// The side pane's browser on a running server with this PC's real Chrome, token-free (src/server/browser-pane.js,
// /api/browser/*, the models' `browser` tool through /api/agent/browser): a live-view.js on port 47931 with the fake CLIs of
// tests/shared-conversation and a fixed password, its own state folder (so its own browser profile), and a small test site on
// another port. It checks:
//   - a tab opens a page; the picture comes as JPEG frames (measured: frames and bytes per second, static and moving, at two
//     sizes); the page follows the tab's size; a click changes the page; typed keys and Korean text (Input.insertText) arrive;
//     back and forward; a popup becomes a tab of its own; a confirm() is answered from the tab;
//   - refused addresses: file:, javascript:, data:, chrome:, this server's own address (typed, and reached by a redirect, a frame,
//     a script's fetch, a script's jump to file:);
//   - another device sees the tabs and the picture but may not drive them, unless ⚙ sidePane.remoteBrowser is on (which another
//     device may not switch on itself); no sign-in, no answer; another site's request and a POST without the header are refused;
//   - the models' tool: offered only with AGENT_CHAT_BROWSER (to turns the user sent); open asks once per site in a safe turn,
//     not in an auto turn, and not at all in a read-only turn (read and screenshot only); read, screenshot (a PNG file),
//     wait_user (comes back on 「계속」, or "still waiting" in time for a host that cuts tool calls short);
//   - with no tab left the browser is closed after the idle time.
// No model is called and the production server is not touched. Skips (exit 0) when this PC has no Chrome or Chromium.
// Usage: node tests/browser-pane/browser-pane-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.resolve(process.argv[2] || path.join(ROOT, 'src', 'server', 'live-view.js'));
const WRAP = path.join(ROOT, 'tests', 'shared-conversation', 'instance.js');
const MCP = path.join(ROOT, 'hooks', 'agentchat-mcp.js');
const { findBrowser } = require(path.join(ROOT, 'src', 'server', 'browser-pane.js'));
const PORT = 47931, PASS = 'test-pass-7741';
let failed = 0, passed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + String(detail).slice(0, 400)}`); if (ok) passed++; else failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (pred, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const hit = await pred(); if (hit) return hit; await sleep(100); } return null; };
const call = (method, pth, { body, headers = {}, timeout = 20000 } = {}) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...AK.agentHeadersSync(pth, body), ...headers, ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout }, x => {
    const chunks = []; x.on('data', c => chunks.push(c)); x.on('end', () => { const s = Buffer.concat(chunks).toString('utf8'); let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, text: s, json: j, headers: x.headers }); });
  });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const tabs = (h, stats) => call('GET', '/api/browser/tabs' + (stats ? '?stats=1' : ''), { headers: h || {} }).then(r => r.json || {});
const tabOf = async id => ((await tabs(null, true)).tabs || []).find(t => t.id === id) || null;
const titleIs = (id, want, ms) => until(async () => { const t = await tabOf(id); return t && (typeof want === 'string' ? t.title === want : want.test(t.title || '')) ? t : null; }, ms);
const post = (op, body, headers) => call('POST', '/api/browser/' + op, { body, headers });
// a reader of the picture stream that counts frames and bytes
function watch(id, headers = {}) {
  const w = { frames: 0, bytes: 0, status: 0, type: '', req: null, last: null };
  w.req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/browser/stream?tab=' + id, headers }, res => {
    w.status = res.statusCode; w.type = res.headers['content-type'] || '';
    // parts are separated by the boundary and the next part's header (no Content-Length): a picture is complete when the next part begins
    const b = (/boundary=([^;\s]+)/.exec(w.type) || [])[1] || 'none';
    const PART = Buffer.from(`\r\n--${b}\r\nContent-Type: image/jpeg\r\n\r\n`), FIRST = PART.subarray(2);
    let buf = Buffer.alloc(0), started = false;
    res.on('data', c => {
      buf = Buffer.concat([buf, c]);
      if (!started) { if (buf.length < FIRST.length) return; if (!buf.subarray(0, FIRST.length).equals(FIRST)) { w.bad = true; return; } buf = buf.subarray(FIRST.length); started = true; }
      for (let i; (i = buf.indexOf(PART)) >= 0;) { w.last = buf.subarray(0, i); w.frames++; w.bytes += i; buf = buf.subarray(i + PART.length); }
    });
  });
  w.req.on('error', () => {});
  w.close = () => { try { w.req.destroy(); } catch (e) { /* gone */ } };
  return w;
}
async function rate(id, ms) { const w = watch(id); await sleep(ms); w.close(); return w; }

// the test site
const SITE = {
  '/': `<!doctype html><title>Fixture</title><style>body{margin:0;font:16px sans-serif}#b{position:absolute;left:20px;top:20px;width:200px;height:60px}#i{position:absolute;left:20px;top:120px;width:300px;height:30px}#p{position:absolute;left:20px;top:200px}</style>
<button id="b" onclick="document.title='clicked';document.getElementById('out').textContent='button pressed'">Press</button><input id="i" oninput="document.title='v:'+this.value"><a id="p" href="/two" target="_blank">popup</a><p id="out" style="position:absolute;top:260px;left:20px">Fixture body text 본문</p>`,
  '/two': '<!doctype html><title>Two</title><p>second page</p>',
  '/anim': '<!doctype html><title>Anim</title><style>body{margin:0}#x{width:100%;height:100vh}</style><div id="x"></div><script>let n=0;(function f(){n++;document.getElementById("x").style.background="hsl("+(n*7%360)+",60%,40%)";document.getElementById("x").textContent=n;requestAnimationFrame(f)})()</script>',
  '/redir-self': null, // 302 to the server's own address
  '/go-file': '<!doctype html><title>GoFile</title><script>setTimeout(()=>{location.href="file:///C:/Windows/win.ini"},50)</script>',
  '/xhr-self': '', // filled in below (needs the port)
  '/frame-self': '',
  '/dialog': '<!doctype html><title>Dialog</title><button style="position:absolute;left:0;top:0;width:300px;height:100px" onclick="document.title=\'confirmed:\'+confirm(\'Sure?\')">ask</button>'
};
SITE['/xhr-self'] = `<!doctype html><title>xhr:wait</title><script>fetch("http://127.0.0.1:${PORT}/api/meta").then(r=>r.text()).then(()=>{document.title="xhr:reached"}).catch(()=>{document.title="xhr:blocked"})</script>`;
SITE['/frame-self'] = `<!doctype html><title>Frame</title><iframe src="http://localhost:${PORT}/api/meta"></iframe>`;

(async () => {
  const found = findBrowser();
  if (!found) { console.log('SKIP: no Chrome or Chromium is installed on this PC'); process.exit(0); }
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  const site = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/redir-self') { res.writeHead(302, { Location: `http://127.0.0.1:${PORT}/api/meta` }); return res.end(); }
    if (SITE[u] == null) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(SITE[u]);
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const BASE = 'http://127.0.0.1:' + site.address().port;
  const ST = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-browser-')));
  const WORK = path.join(ST, 'work');
  fs.mkdirSync(WORK, { recursive: true }); fs.mkdirSync(path.join(ST, 'token'), { recursive: true });
  fs.writeFileSync(path.join(ST, 'token', 'password.txt'), PASS + '\n');
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ args: true, delay: { claude: 300 } }));
  const env = { ...process.env, SHARED_TEST_DIR: ST, AGENTCHAT_LANG: 'ko', LIVE_VIEW_TOKEN: PASS, AGENTCHAT_BROWSER_IDLE_MS: '3000', AGENTCHAT_BROWSER_BIN: found.bin };
  for (const k of ['AGENTCHAT_TRUSTED_PROXIES', 'AGENTCHAT_CLIENT_IP_HEADER', 'LIVE_VIEW_AUTH_MODE', 'LIVE_VIEW_PROXY', 'AGENTCHAT_TUNNEL_PORT', 'AGENTCHAT_BROWSER']) delete env[k];
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', c => { log += c; }); server.stderr.on('data', c => { log += c; });
  let up = false; for (let i = 0; i < 80 && !up; i++) { await sleep(250); up = (await call('GET', '/api/meta')).status === 200; }
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-800)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  const measures = [];
  try {
    // ---- the MCP side ----
    const mcpTools = extra => new Promise(resolve => {
      const c = spawn(process.execPath, [MCP], { env: { ...process.env, AGENT_CHAT_TURN_CONTEXT: '', WORK_BRANCH_KEY: '', WORK_CAP: '', WORK_CONTEXT_INDEX: '', AGENT_CHAT_SETTINGS: '', AGENT_CHAT_BROWSER: '', ...extra }, windowsHide: true });
      let buf = ''; c.stdout.on('data', dd => { buf += dd; for (const l of buf.split('\n')) { try { const o = JSON.parse(l); if (o.id === 2) { c.kill(); resolve(o.result.tools); } } catch (e) { /* partial */ } } });
      c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
      setTimeout(() => { try { c.kill(); } catch (e) { /* gone */ } resolve([]); }, 8000);
    });
    const base = await mcpTools({}), withB = await mcpTools({ AGENT_CHAT_SETTINGS: '1', AGENT_CHAT_BROWSER: '1' });
    check('without AGENT_CHAT_BROWSER the browser tool is not offered', base.length === 9 && !base.some(t => t.name === 'browser'), base.map(t => t.name).join(','));
    const bt = withB.find(t => t.name === 'browser');
    check('with it the browser tool is offered, small, op required', !!bt && JSON.stringify(bt).length < 700 && JSON.stringify(bt.inputSchema.required) === '["op"]' && JSON.stringify(bt.inputSchema.properties.op.enum) === '["open","read","screenshot","wait_user","chrome_read","chrome_click","chrome_fill"]', bt ? JSON.stringify(bt).length : 'none');

    // ---- meta and the empty list ----
    const meta = (await call('GET', '/api/meta')).json || {};
    check('/api/meta says the browser is there and this window may drive it', meta.browser && meta.browser.available === true && meta.browser.control === true && meta.browser.remote === false, JSON.stringify(meta.browser));
    let L = await tabs();
    check('no tab at first', L.available === true && Array.isArray(L.tabs) && L.tabs.length === 0 && L.control === true, JSON.stringify(L).slice(0, 200));

    // ---- a tab ----
    let r = await post('open', { url: BASE + '/', req: 'new-test' });
    const id = r.json && r.json.tab && r.json.tab.id;
    check('open makes a tab and loads the page', r.status === 200 && r.json.ok && !!id && r.json.tab.req === 'new-test', r.text);
    check('the page title becomes the tab\'s title', !!(await titleIs(id, 'Fixture')), JSON.stringify(await tabOf(id)));
    r = await post('resize', { tab: id, w: 800, h: 600, dpr: 1 });
    check('the page takes the tab\'s size', r.json && r.json.ok && (await tabOf(id)).w === 800 && (await tabOf(id)).h === 600, r.text);
    const w1 = watch(id);
    await until(() => w1.frames > 0, 8000);
    check('the picture comes as JPEG frames in a multipart stream', w1.status === 200 && /multipart\/x-mixed-replace/.test(w1.type) && w1.frames > 0 && w1.last && w1.last[0] === 0xff && w1.last[1] === 0xd8, `${w1.status} ${w1.type} ${w1.frames}`);
    check('while someone watches, the screencast runs', (await tabOf(id)).casting === true && (await tabOf(id)).viewers === 1, JSON.stringify(await tabOf(id)));
    // a click
    r = await post('input', { tab: id, events: [{ t: 'm', e: 'move', x: 120 / 800, y: 50 / 600 }, { t: 'm', e: 'down', x: 120 / 800, y: 50 / 600, b: 'left', bs: 1, n: 1 }, { t: 'm', e: 'up', x: 120 / 800, y: 50 / 600, b: 'left', bs: 0, n: 1 }] });
    check('a click on the picture presses the page\'s button', r.json && r.json.ok && !!(await titleIs(id, 'clicked')), JSON.stringify(await tabOf(id)));
    // typing: a key with text, Korean as finished text, Backspace
    await post('input', { tab: id, events: [{ t: 'm', e: 'down', x: 100 / 800, y: 135 / 600, b: 'left', bs: 1, n: 1 }, { t: 'm', e: 'up', x: 100 / 800, y: 135 / 600, b: 'left', bs: 0, n: 1 }] });
    await post('input', { tab: id, events: [{ t: 'k', e: 'down', key: 'a', code: 'KeyA', kc: 65, text: 'a' }, { t: 'k', e: 'up', key: 'a', code: 'KeyA', kc: 65 }, { t: 'x', text: '한글' }, { t: 'k', e: 'down', key: 'x', code: 'KeyX', kc: 88, text: 'x' }, { t: 'k', e: 'up', key: 'x', code: 'KeyX', kc: 88 },
      { t: 'k', e: 'down', key: 'Backspace', code: 'Backspace', kc: 8 }, { t: 'k', e: 'up', key: 'Backspace', code: 'Backspace', kc: 8 }] });
    check('keys and Korean text arrive in the field (a, 한글, x, Backspace)', !!(await titleIs(id, 'v:a한글')), JSON.stringify(await tabOf(id)));
    r = await post('copy', { tab: id });
    check('nothing selected: copy gives empty text', r.json && r.json.ok && r.json.text === '', r.text);
    await post('input', { tab: id, events: [{ t: 'k', e: 'down', key: 'a', code: 'KeyA', kc: 65, m: 2 }, { t: 'k', e: 'up', key: 'a', code: 'KeyA', kc: 65, m: 2 }] });
    r = await post('copy', { tab: id });
    check('Ctrl+A selects the field and copy gives its text for this window\'s clipboard', r.json && r.json.text === 'a한글', r.text);
    w1.close();
    await sleep(2200);
    check('with nobody watching, the screencast stops', (await tabOf(id)).casting === false && (await tabOf(id)).viewers === 0, JSON.stringify(await tabOf(id)));
    // measured: frames and bytes
    for (const [w, h] of [[560, 760], [1366, 768]]) {
      await post('resize', { tab: id, w, h, dpr: 1 });
      await post('open', { tab: id, url: BASE + '/' }); await titleIs(id, 'Fixture');
      const s = await rate(id, 3000);
      await post('open', { tab: id, url: BASE + '/anim' }); await titleIs(id, 'Anim');
      const a = await rate(id, 3000);
      measures.push(`${w}x${h}: still page ${s.frames} frames ${Math.round(s.bytes / 1024)} KB in 3 s (first frame ${s.frames ? Math.round(s.bytes / s.frames / 1024) : 0} KB); moving page ${(a.frames / 3).toFixed(1)} frames/s, ${Math.round(a.bytes / 3 / 1024)} KB/s (${a.frames ? Math.round(a.bytes / a.frames / 1024) : 0} KB per frame)`);
      check(`${w}x${h}: a still page sends a frame or two, a moving page keeps sending, at most 25 frames a second`, s.frames >= 1 && s.frames <= 6 && a.frames >= 15 && a.frames / 3 <= 27, measures[measures.length - 1]);
    }
    await post('resize', { tab: id, w: 800, h: 600, dpr: 1 });
    // back and forward
    await post('open', { tab: id, url: BASE + '/' }); await titleIs(id, 'Fixture');
    await post('open', { tab: id, url: BASE + '/two' }); await titleIs(id, 'Two');
    const canBack = await until(async () => (await tabOf(id)).canBack, 5000);
    await post('nav', { tab: id, op: 'back' });
    check('back goes to the page before', !!canBack && !!(await titleIs(id, 'Fixture')), JSON.stringify(await tabOf(id)));
    await until(async () => (await tabOf(id)).canForward, 5000);
    await post('nav', { tab: id, op: 'forward' });
    check('forward goes to the page after', !!(await titleIs(id, 'Two')), JSON.stringify(await tabOf(id)));
    // ---- refused addresses ----
    for (const [u, code] of [['file:///C:/Windows/win.ini', 'scheme'], ['javascript:alert(1)', 'scheme'], ['data:text/html,<b>x</b>', 'scheme'], ['chrome://settings', 'scheme'], ['edge://settings', 'scheme'],
      [`http://localhost:${PORT}/`, 'self'], [`http://127.0.0.1:${PORT}/api/meta`, 'self'], [`http://localhost.:${PORT}/`, 'self'], [`http://[::1]:${PORT}/`, 'self'], [`localhost:${PORT}`, 'self']]) {
      r = await post('open', { tab: id, url: u });
      check(`refused: ${u}`, r.status === 400 && r.json && r.json.code === code && r.json.ok === false, `${r.status} ${r.text.slice(0, 160)}`);
    }
    check('the tab stayed where it was', (await tabOf(id)).url === BASE + '/two', (await tabOf(id)).url);
    let before = (await tabOf(id)).blocked;
    await post('open', { tab: id, url: BASE + '/redir-self' });
    const red = await until(async () => { const t = await tabOf(id); return t.blocked > before && t.notice ? t : null; }, 8000);
    check('a redirect to this server\'s own address is stopped, and the tab says so', !!red && !/api\/meta/.test(red.url) && /막은 주소/.test(red.notice.text), JSON.stringify(red || await tabOf(id)));
    await post('open', { tab: id, url: BASE + '/xhr-self' });
    check('a page\'s fetch to this server is failed', !!(await titleIs(id, /^xhr:(blocked|reached)$/)) && (await tabOf(id)).title === 'xhr:blocked', (await tabOf(id)).title);
    before = (await tabOf(id)).blocked;
    await post('open', { tab: id, url: BASE + '/frame-self' });
    check('a frame of this server\'s address is stopped', !!(await until(async () => (await tabOf(id)).blocked > before, 8000)), JSON.stringify(await tabOf(id)));
    await post('open', { tab: id, url: BASE + '/go-file' }); await titleIs(id, 'GoFile'); await sleep(800);
    check('a page jumping to file: does not get there', !/^file:/i.test((await tabOf(id)).url), (await tabOf(id)).url);
    // ---- a popup becomes a tab ----
    await post('open', { tab: id, url: BASE + '/' }); await titleIs(id, 'Fixture');
    await post('input', { tab: id, events: [{ t: 'm', e: 'down', x: 30 / 800, y: 208 / 600, b: 'left', bs: 1, n: 1 }, { t: 'm', e: 'up', x: 30 / 800, y: 208 / 600, b: 'left', bs: 0, n: 1 }] });
    const pop = await until(async () => ((await tabs()).tabs || []).find(t => t.opener === id && t.title === 'Two'), 8000);
    check('a link that opens a new window becomes a new tab with its page', !!pop, JSON.stringify((await tabs()).tabs));
    if (pop) { r = await post('close', { tab: pop.id }); check('closing that tab removes it', r.json && r.json.ok && !((await tabs()).tabs || []).some(t => t.id === pop.id), r.text); }
    // ---- a dialog ----
    await post('open', { tab: id, url: BASE + '/dialog' }); await titleIs(id, 'Dialog');
    await post('input', { tab: id, events: [{ t: 'm', e: 'down', x: 0.1, y: 0.05, b: 'left', bs: 1, n: 1 }, { t: 'm', e: 'up', x: 0.1, y: 0.05, b: 'left', bs: 0, n: 1 }] });
    const dlg = await until(async () => { const t = await tabOf(id); return t.dialog ? t : null; }, 5000);
    check('the page\'s confirm() is shown to the tab', !!dlg && dlg.dialog.type === 'confirm' && dlg.dialog.message === 'Sure?', JSON.stringify(dlg));
    await post('dialog', { tab: id, accept: true });
    check('and answered from it', !!(await titleIs(id, 'confirmed:true')), (await tabOf(id)).title);

    // ---- other devices ----
    const ip = { 'X-Forwarded-For': '198.51.100.30' };
    r = await call('GET', '/api/browser/tabs', { headers: ip });
    check('another device without signing in gets nothing', r.status === 401, r.status);
    r = await call('POST', '/api/login', { body: { token: PASS }, headers: ip });
    const cookie = String((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
    const remote = { ...ip, Cookie: cookie };
    L = await tabs(remote);
    check('another device sees the tabs, marked as not driving them', L.available && L.control === false && (L.tabs || []).some(t => t.id === id), JSON.stringify(L).slice(0, 200));
    check('view-only devices cannot manage a paired Chrome tab', !L.chrome &&
      (await post('chrome-pair', { conv: 'demo' }, remote)).status === 403 &&
      (await post('chrome-status', { conv: 'demo' }, remote)).status === 403 &&
      (await post('chrome-close', { conv: 'demo' }, remote)).status === 403);
    const wr = watch(id, remote); await until(() => wr.frames > 0, 6000); wr.close();
    check('and sees the picture', wr.status === 200 && wr.frames > 0, `${wr.status} ${wr.frames}`);
    for (const [op, body] of [['open', { url: BASE + '/two' }], ['open', { tab: id, url: BASE + '/two' }], ['input', { tab: id, events: [{ t: 'x', text: 'x' }] }], ['nav', { tab: id, op: 'back' }], ['resize', { tab: id, w: 400, h: 400 }], ['close', { tab: id }], ['continue', { tab: id }], ['copy', { tab: id }]]) {
      r = await post(op, body, remote);
      check(`another device may not ${op}`, r.status === 403 && r.json && r.json.code === 'view-only', `${r.status} ${r.text.slice(0, 120)}`);
    }
    r = await call('POST', '/api/setting', { body: { sidePane: { remoteBrowser: true } }, headers: remote });
    check('another device may not switch on driving from other devices', r.status === 403 && !(((await call('GET', '/api/meta')).json || {}).settings || {}).sidePane, `${r.status} ${r.text.slice(0, 120)}`);
    r = await call('POST', '/api/setting', { body: { sidePane: { remoteBrowser: true } } });
    check('this PC switches it on', r.status === 200 && r.json.settings.sidePane && r.json.settings.sidePane.remoteBrowser === true, r.text.slice(0, 200));
    L = await tabs(remote);
    r = await post('resize', { tab: id, w: 800, h: 600 }, remote);
    check('signed-in devices see Chrome pairing only while remote control is enabled', L.chrome === true && (await post('chrome-status', { conv: 'demo' }, remote)).json?.ok);
    check('then another device may drive the tabs', L.control === true && L.remote === true && r.status === 200 && r.json.ok, `${JSON.stringify(L).slice(0, 120)} ${r.status}`);
    await call('POST', '/api/setting', { body: { sidePane: { remoteBrowser: false } } });
    r = await post('resize', { tab: id, w: 800, h: 600 }, remote);
    check('and not again once it is off', r.status === 403 && !(((await call('GET', '/api/meta')).json || {}).settings || {}).sidePane, r.status);
    r = await call('GET', '/api/browser/tabs', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    const r2 = await call('GET', '/api/browser/stream?tab=' + id, { headers: { 'Sec-Fetch-Site': 'cross-site' }, timeout: 3000 });
    check('another site\'s request is refused (list and picture)', r.status === 403 && r2.status === 403, `${r.status} ${r2.status}`);
    r = await new Promise(resolve => { const q = http.request({ host: '127.0.0.1', port: PORT, path: '/api/browser/open', method: 'POST', headers: { 'Content-Type': 'application/json' } }, x => { x.resume(); x.on('end', () => resolve({ status: x.statusCode })); }); q.end(JSON.stringify({ url: BASE + '/' })); });
    check('a POST without the X-Agent-Chat header is refused', r.status === 403, r.status);

    // ---- the models' tool ----
    const argsOf = jobId => { let lines = []; try { lines = fs.readFileSync(path.join(ST, 'fake-args.jsonl'), 'utf8').split('\n').filter(Boolean); } catch (e) { return null; } const x = lines.map(l => JSON.parse(l)).find(y => y.job === jobId); return x ? x.args.join(' ') : null; };
    const tool = (jobId, body, timeout) => call('POST', '/api/agent/browser', { body: { jobId, ...body }, timeout: timeout || 60000 }).then(x => x.json || {});
    fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ args: true, delay: { claude: 120000 } }));
    async function turn(mode) {
      const t = await call('POST', '/api/send', { body: { agent: 'claude', cwd: WORK, mode, text: '브라우저 시험 ' + mode, resume: false } });
      const j = t.json && t.json.jobId;
      await until(() => argsOf(j), 15000);
      return j;
    }
    const cardFor = jobId => call('GET', '/api/approval/list').then(x => ((x.json && x.json.pending) || []).find(a => a.jobId === jobId && a.tool === '브라우저 열기'));
    const s = await turn('safe');
    // Use a fake extension with a real, authenticated model turn on the test server.
    const conv = await until(async () => (await call('POST', '/api/agent/conversations', { body: { jobId: s } })).json?.me?.id, 5000);
    await call('POST', '/api/setting', { body: { sidePane: { remoteBrowser: true } } });
    const secure = { ...remote, Origin: 'https://127.0.0.1:' + PORT };
    const account = (action, patch = {}, headers = secure) => post('chrome-account', { conv, action, ...patch }, headers);
    const begin = { origin: 'https://example.com' };
    const extensionPath = '/api/browser/chrome-extension.zip';
    const download = await call('GET', extensionPath, { headers: remote });
    check('the signed-in window can download a ZIP containing the extension', download.status === 200 &&
      download.headers['content-type'] === 'application/zip' && download.text.startsWith('PK') && download.text.includes('profile.js'));
    check('a remote account channel requires HTTPS, same origin and a signed-in session',
      (await account('open', begin, remote)).status === 403 &&
      (await account('open', begin, { ...remote, Origin: 'https://other.example.com' })).status === 403 &&
      (await account('open', begin, { ...ip, Origin: secure.Origin })).status === 401);
    const login2 = await call('POST', '/api/login', { body: { token: PASS }, headers: ip });
    const second = { ...secure, Cookie: String(login2.headers['set-cookie'][0]).split(';')[0] };
    const opened = (await account('open', begin, second)).json;
    const handle = { connection: opened?.connection };
    check('an authenticated Chrome tab can connect over the ACC login', opened?.message?.type === 'paired' &&
      opened.message.permissions === 'acc-v1' && (await post('chrome-status', { conv }, remote)).json.account);
    check('another login cannot poll the connection even with its key', (await account('poll', handle)).status === 403);
    const reads = tool(s, { op: 'chrome_read' });
    const question = (await account('poll', handle, second)).json.message;
    check('the account channel uses turn permissions', question?.access === 'ask' && question.type === 'chrome_read');
    await account('reply', { ...handle, message: { type: 'result', id: question.id, text: 'Account fixture', controls: [] } }, second);
    check('the selected tab replies to the active turn', (await reads).text === 'Account fixture');
    const parked = account('poll', handle, second);
    await sleep(100);
    await call('POST', '/api/logout', { headers: second, body: {} });
    check('logout ends a waiting poll and rejects the old login', (await parked).json?.closed &&
      (await account('poll', handle, second)).status === 401 && (await post('chrome-status', { conv })).json.state === 'idle');
    await account('open', begin);
    await call('POST', '/api/setting', { body: { sidePane: { remoteBrowser: false } } });
    check('remote opt-out revokes account channels and the extension download', (await post('chrome-status', { conv })).json.state === 'idle' &&
      (await account('open', begin)).status === 403 && (await call('GET', extensionPath, { headers: remote })).status === 403);
    await call('POST', '/api/setting', { body: { sidePane: { remoteBrowser: true } } });
    const invite = (await post('chrome-pair', { conv }, remote)).json;
    check('a signed-in remote window pairs a Chrome tab on the server PC', !!conv && invite?.ok && !!invite.code, invite?.error);
    if (invite?.code) {
      const [, port, token] = invite.code.split(':');
      const client = new (require('ws').WebSocket)('ws://127.0.0.1:' + port + '/tab', { origin: 'chrome-extension://' + 'c'.repeat(32) });
      const next = async () => JSON.parse((await require('node:events').once(client, 'message', { signal: AbortSignal.timeout(5000) }))[0]);
      await require('node:events').once(client, 'open');
      client.send(JSON.stringify({ type: 'hello', token, origin: 'https://example.com', permissions: 'acc-v1' }));
      check('the Chrome tab receives the pairing acknowledgement', (await next()).type === 'paired');
      const askChrome = tool(s, { op: 'chrome_read', access: 'control', mode: 'bypass' });
      const req = await next();
      check('only the running turn determines Chrome permissions', req.access === 'ask' && !!req.turn);
      client.send(JSON.stringify({ type: 'result', id: req.id, text: 'Chrome fixture', controls: [] }));
      check('approved Chrome text reaches the active turn', (await askChrome).text === 'Chrome fixture');
      await call('POST', '/api/setting', { body: { sidePane: { remoteBrowser: false } } });
      check('revoking remote control closes its Chrome connection', (await post('chrome-status', { conv })).json.state === 'idle');
      check('no model access after disconnect', !!(await tool(s, { op: 'chrome_read' })).error);
    }
    check('a turn the user sent gets the browser tool', /"AGENT_CHAT_BROWSER":"1"/.test(argsOf(s) || ''), (argsOf(s) || '').slice(0, 300));
    // Claude's CLI first asks about the tool call itself (approval-mcp.js → /api/approval/ask); the tool asks for itself, so that goes through
    const cardsOf = async jobId => ((await call('GET', '/api/approval/list')).json?.pending || []).filter(c => c.jobId === jobId);
    const cliAsk = async (jobId, input) => {
      const p = call('POST', '/api/approval/ask', { body: { jobId, tool_name: 'mcp__agentchat__browser', input }, timeout: 60000 });
      const quick = await Promise.race([p, sleep(3000).then(() => null)]);
      if (quick) return { card: false, behavior: quick.json && quick.json.behavior };
      const c = (await cardsOf(jobId)).find(x => x.tool === 'mcp__agentchat__browser');
      if (c) await call('POST', '/api/approval/decide', { body: { id: c.id, allow: true } });
      return { card: !!c, behavior: ((await p).json || {}).behavior };
    };
    let cli = await cliAsk(s, { op: 'open', url: BASE + '/two' });
    check('in a safe turn the CLI\'s own question about the browser tool call shows no card', !cli.card && cli.behavior === 'allow', JSON.stringify(cli));
    let pending = tool(s, { op: 'open', url: BASE + '/two' });
    const card = await until(() => cardFor(s), 10000);
    check('in a safe turn, open asks first with the site on the card', !!card && card.summary.includes(BASE) && card.summary.includes(BASE + '/two'), JSON.stringify(card));
    const shown = (cli.card ? 1 : 0) + (await cardsOf(s)).length;
    check('one new site, one card in all (the tool\'s own)', shown === 1, shown + ' cards');
    if (card) await call('POST', '/api/approval/decide', { body: { id: card.id, allow: true } });
    let tr = await pending;
    const mt = tr.tab;
    check('allowed, the page opens in a new tab and the answer names it', tr.ok === true && !!mt && tr.title === 'Two' && ((await tabs()).tabs || []).some(t => t.id === mt && t.by === 'model'), JSON.stringify(tr));
    tr = await tool(s, { op: 'open', url: BASE + '/', tab: mt });
    check('the same site again asks nothing', tr.ok === true && !(await cardFor(s)) && tr.title === 'Fixture', JSON.stringify(tr));
    pending = tool(s, { op: 'open', url: 'http://localhost:' + site.address().port + '/two' });
    const card2 = await until(() => cardFor(s), 10000);
    if (card2) await call('POST', '/api/approval/decide', { body: { id: card2.id, allow: false } });
    tr = await pending;
    check('another site asks again; refused, nothing opens', !!card2 && tr.ok === false && /허용하지 않았다/.test(tr.error || ''), JSON.stringify(tr));
    tr = await tool(s, { op: 'open', url: `http://127.0.0.1:${PORT}/` });
    check('the model may not open this server\'s address either', /자신의 주소/.test(tr.error || '') && !(await cardFor(s)), JSON.stringify(tr));
    cli = await cliAsk(s, { op: 'read' });
    tr = await tool(s, { op: 'read' });
    check('a read in a safe turn shows no card at all', !cli.card && cli.behavior === 'allow' && (await cardsOf(s)).length === 0, JSON.stringify(cli));
    check('read gives the address, title and text of the tab this conversation opened', tr.ok && tr.tab === mt && tr.title === 'Fixture' && /Fixture body text 본문/.test(tr.text) && tr.url === BASE + '/', JSON.stringify(tr).slice(0, 300));
    tr = await tool(s, { op: 'screenshot' });
    const png = tr.file && fs.existsSync(tr.file) ? fs.readFileSync(tr.file) : null;
    check('screenshot saves a PNG file and gives its path', tr.ok && png && png[0] === 0x89 && png[1] === 0x50 && path.dirname(tr.file) === path.join(os.tmpdir(), 'acc-studio-browser'), JSON.stringify(tr));
    pending = tool(s, { op: 'wait_user', message: '로그인해 주세요' }, 120000);
    const waiting = await until(async () => { const t = await tabOf(mt); return t && t.wait ? t : null; }, 5000);
    check('wait_user puts its message on the tab', !!waiting && waiting.wait.message === '로그인해 주세요', JSON.stringify(waiting));
    await post('continue', { tab: mt });
    tr = await pending;
    check('「계속」 brings the model\'s call back', tr.ok === true && tr.continued === true && !(await tabOf(mt)).wait, JSON.stringify(tr));
    const t0 = Date.now();
    tr = await tool(s, { op: 'wait_user', message: '아직', max_wait: 25 }, 60000);
    check('a host that cuts tool calls short gets "still waiting" in time, the note stays on the tab', tr.ok === false && tr.waiting === true && Date.now() - t0 < 24000 && !!(await tabOf(mt)).wait, `${Date.now() - t0} ms ${JSON.stringify(tr)}`);
    await post('continue', { tab: mt });
    tr = await tool(s, { op: 'wait_user', message: '아직' }, 10000);
    check('pressed while nobody waited, the next wait_user comes back at once', tr.ok === true && tr.continued === true, JSON.stringify(tr));
    const ro = await turn('readonly');
    cli = await cliAsk(ro, { op: 'open', url: BASE + '/' });
    check('in a read-only turn the CLI lets the tool call through without a card (the tool refuses for itself)', !cli.card && cli.behavior === 'allow', JSON.stringify(cli));
    tr = await tool(ro, { op: 'open', url: BASE + '/' });
    const tr2 = await tool(ro, { op: 'read', tab: mt });
    const tr3 = await tool(ro, { op: 'wait_user', message: 'x' });
    check('a read-only turn may not open or wait', /읽기 전용/.test(tr.error || '') && /읽기 전용/.test(tr3.error || ''), JSON.stringify([tr, tr3]).slice(0, 300));
    check('a turn of another conversation cannot read this conversation\'s tab, and its error lists none of them', !tr2.ok && /없는 탭/.test(tr2.error || '') && !(tr2.tabs || []).some(t => t.tab === mt), JSON.stringify(tr2).slice(0, 300));
    // 자동 asks only for this computer and the home network (here a localhost page), 권한 무시 never
    const au = await turn('auto');
    let pa = tool(au, { op: 'open', url: 'http://localhost:' + site.address().port + '/two' });
    const cAuto = await until(() => cardFor(au), 15000);
    check('an auto turn asks before it opens a page on this computer', !!cAuto, JSON.stringify(cAuto));
    if (cAuto) await call('POST', '/api/approval/decide', { body: { id: cAuto.id, allow: true } });
    tr = await pa;
    check('…and opens it once allowed', tr.ok === true && tr.title === 'Two', JSON.stringify(tr));
    for (const j of [ro, au]) await call('POST', '/api/stop', { body: { jobId: j } }); // three Claude turns at most run at once
    const bp = await turn('bypass');
    tr = await tool(bp, { op: 'open', url: 'http://localhost:' + site.address().port + '/two' });
    check('a 권한 무시 turn opens at once', tr.ok === true && !(await cardFor(bp)) && tr.title === 'Two', JSON.stringify(tr));

    // ---- closing everything: the browser goes away after the idle time ----
    for (const t of (await tabs()).tabs || []) await post('close', { tab: t.id });
    check('closing every tab leaves none', ((await tabs()).tabs || []).length === 0, JSON.stringify((await tabs()).tabs));
    const pidFile = path.join(ST, 'state', (found.name === 'Chrome' ? 'browser-profile-chrome' : 'browser-profile') + '.pid');
    check('the browser runs with its own profile in the state folder', fs.existsSync(path.join(ST, 'state', found.name === 'Chrome' ? 'browser-profile-chrome' : 'browser-profile')) && fs.existsSync(pidFile), fs.readdirSync(path.join(ST, 'state')).join(','));
    const gone = await until(() => !fs.existsSync(pidFile), 15000);
    check('with no tab for the idle time the browser is closed', !!gone, 'still running');
    r = await post('open', { url: BASE + '/two' });
    check('a new tab starts it again', r.json && r.json.ok && !!(await titleIs(r.json.tab.id, 'Two', 20000)), r.text);
  } catch (e) {
    check('test exception', false, e && e.stack || e);
  } finally {
    for (const m of measures) console.log('  measured ' + m);
    try { server.kill(); } catch (e) { /* gone */ }
    await sleep(1500);
    site.close();
    try { fs.rmSync(ST, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { /* the browser may still hold its profile for a moment */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
