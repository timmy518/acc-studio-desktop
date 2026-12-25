'use strict';
/* The side pane's browser: what a 「브라우저」 tab of web/side-browser.js shows and drives.

   Most sites refuse to be put in an iframe, so the server runs this PC's Chrome without a window,
   sends its picture to the tab and hands the tab's clicks and keys back to it. The browser is driven over the DevTools protocol
   through a pipe (--remote-debugging-pipe): no debugging port is opened, so no other program on this PC can take it over, and
   when this server ends in any way the pipe closes and the browser ends with it. It has a profile of its own under the state
   folder (<state>/browser-profile-chrome for Chrome), so sign-ins stay; the state folder is never opened by the side pane's file reader, kept out of
   the work record (AUTO_EXCLUDES) and out of the backups (they take named files and folders of it only).

   Routes (live-view.js hands them here after the sign-in check):
     GET  /api/browser/tabs                    { available, name, control, remote, max, tabs: [state] }   (?stats=1 adds bytes and frames)
     GET  /api/browser/stream?tab=<id>         the tab's picture: multipart/x-mixed-replace JPEG frames for an <img>. While nobody
                                               watches a tab its screencast is stopped; a slow reader gets the newest frame only.
     GET  /api/browser/frame?tab=<id>          the last frame as one JPEG
     POST /api/browser/open      { url, tab?, req?, conv? }   a new tab (or the given tab goes there); req: the window's own key for it;
                                 conv: the conversation it belongs to (the side pane shows it with that conversation)
     POST /api/browser/nav       { tab, op: back | forward | reload | stop }
     POST /api/browser/input     { tab, events: [...] } mouse (t:'m', e: move|down|up, x, y as 0..1 of the picture, b, bs, n, m),
                                               wheel (t:'w', x, y, dx, dy), key (t:'k', e: down|up, key, code, kc, text, m, loc),
                                               text (t:'x', text: pasted or a finished Korean syllable, Input.insertText)
     POST /api/browser/resize    { tab, w, h, dpr }   the page's size follows the tab
     POST /api/browser/close     { tab }
     POST /api/browser/dialog    { tab, accept, text }   answers the page's alert / confirm / prompt
     POST /api/browser/continue  { tab }          the user finished what the model's wait_user asked
     POST /api/browser/copy      { tab }          { text }: the page's selected text, for this window's clipboard
   Every POST needs the X-Agent-Chat header and a window opened on this PC (request-trust.js), or ⚙ 「다른 기기에서 브라우저 조작
   허용」 (settings sidePane.remoteBrowser). Another site's request (Sec-Fetch-Site) is refused, GET included.
   Events (SSE, through o.broadcast): browser.tabs { tabs }, browser.state (one tab's state), browser.attention { id, kind: open | wait, message }.

   Addresses: only http and https open. file:, chrome:, edge:, devtools:, javascript:, data: and the rest are refused (they would
   step around the file reader's limits). This server's own address (its ports on any loopback name) is refused too: the
   browser runs on this PC, so the server would let it in without a password. Every document request of a tab, its frames and its
   popups, redirects included, goes through Fetch interception and is checked the same way; requests of any kind to this server's
   own ports are failed. A main frame that still lands on another scheme is sent back to about:blank.
   Downloads are refused (Browser.setDownloadBehavior); file choosers are not opened; sound is muted.

   Life: tabs live in this server (every window shows the same tabs). With no tab for IDLE_MS the browser is closed; with tabs but
   nobody watching or using them for SLEEP_MS it is closed too and the tabs sleep (address and title kept) until someone looks.
   At most MAX_TABS tabs. Nothing here counts as work under way for 「서버 다시 시작」. */
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const dns = require('node:dns');
const { isIP } = require('node:net');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { T } = require('./i18n');

const MARK = '#acc-tab-';
const SHOT_DIR = path.join(os.tmpdir(), 'acc-studio-browser');
const SHOT_KEEP_MS = 60 * 60 * 1000;
const READ_MAX = 20000;
const BOUNDARY = 'acc-studio-frame-5b1e9c';
const PART = `\r\n--${BOUNDARY}\r\nContent-Type: image/jpeg\r\n\r\n`;
const SLOW_BYTES = 512 * 1024; // a viewer with this much still unsent gets the newest frame later instead of every frame
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- which browser ----
function findBrowser(env = process.env) {
  if (/^(0|off|false|no)$/i.test(String(env.AGENTCHAT_BROWSER || ''))) return null;
  const named = bin => ({ bin, name: /chrome/i.test(path.basename(bin)) ? 'Chrome' : /edge/i.test(bin) ? 'Edge' : 'Chromium' });
  if (env.AGENTCHAT_BROWSER_BIN) return fs.existsSync(env.AGENTCHAT_BROWSER_BIN) ? named(env.AGENTCHAT_BROWSER_BIN) : null;
  const list = [];
  if (process.platform === 'win32') {
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', pf = env.ProgramFiles || 'C:\\Program Files', la = env.LOCALAPPDATA || '';
    for (const base of [pf, pf86, la].filter(Boolean)) list.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium');
  }
  const hit = list.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  return hit ? named(hit) : null;
}

// ---- which addresses ----
const hostName = h => String(h || '').toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
function serverHosts() {
  const hosts = new Set([hostName(os.hostname())]);
  try {
    for (const nic of Object.values(os.networkInterfaces())) {
      for (const { address } of nic || []) hosts.add(hostName(address.split('%')[0]));
    }
  } catch { /* interfaces may be unavailable offline */ }
  return hosts;
}
function ownHost(h, hosts) {
  const s = hostName(h);
  if (loopHost(s) || s === hostName(os.hostname())) return true;
  // URL serializes mapped IPv4 addresses in hexadecimal.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
  const v4 = mapped && mapped.slice(1).flatMap(x => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255]).join('.');
  for (const local of hosts || serverHosts()) {
    if (hostName(local) === s || (v4 && hostName(local) === v4)) return true;
  }
  return false;
}
function loopHost(h) {
  const s = hostName(h);
  return s === 'localhost' || s.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(s) || s === '::1' || s === '0.0.0.0' || s === '::' || /^::ffff:(127\.|7f[0-9a-f]{2}:)/.test(s)
    || /^::ffff:(?:0:0|0\.0\.0\.0)$/.test(s) || /^(?:0:){5}ffff:/.test(s) || /^(?:0:){5,6}0:[01]$/.test(s);
}
// this computer and the home network: private and link-local addresses, the shared range Tailscale uses, and names that only a local
// resolver knows (no dot, .local, .lan, .home.arpa, .internal)
function privateHost(h) {
  const s = hostName(h);
  if (loopHost(s)) return true;
  const v4 = s.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) { const [a, b] = [Number(v4[1]), Number(v4[2])]; return a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127); }
  if (s.includes(':')) return /^(?:fc|fd|fe[89ab]|fec[0-9a-f]:|64:ff9b:)/.test(s) || /^::ffff:/.test(s);
  return !s.includes('.') || /\.(?:local|lan|home\.arpa|internal|intranet|corp|home|ts\.net|localdomain)$/.test(s)
    || /\.(?:nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|vcap\.me)$/i.test(s);
}
const portOf = u => Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
// Check every answer. An offline or timed-out lookup cannot establish that
// an origin is public, so it needs approval too.
async function resolvesPrivateOrSelf(hostname, ownPorts, port, ownHosts) {
  const host = hostName(hostname);
  let answers, timer;
  try {
    answers = isIP(host) || loopHost(host) ? [{ address: host }] : await Promise.race([
      dns.promises.lookup(hostname, { all: true }),
      new Promise(resolve => { timer = setTimeout(() => resolve([]), 1200); }),
    ]);
  } catch { answers = []; }
  finally { clearTimeout(timer); }
  return {
    self: ownPorts.includes(port) && (!answers.length || answers.some(a => ownHost(a.address, ownHosts))),
    private: !answers.length || privateHost(host) || answers.some(a => privateHost(a.address) || ownHost(a.address, ownHosts)),
  };
}
function checkUrl(raw, ownPorts, ownHosts) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return { ok: false, code: 'bad', error: T('주소가 올바르지 않습니다.') }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, code: 'scheme', error: T('http와 https 주소만 열 수 있습니다 ({0}은 열지 않습니다).', u.protocol) };
  if ((ownPorts || []).includes(portOf(u)) && ownHost(u.hostname, ownHosts)) return { ok: false, code: 'self', error: T('이 서버 자신의 주소는 옆 패널 브라우저에서 열 수 없습니다.') };
  return { ok: true, url: u.href };
}
// what a person types into the address bar -> an address (or null when it is not one; there is no search)
function normalizeInput(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  if (/^(about|data|javascript|vbscript|file|chrome|edge|devtools|view-source|blob|mailto|filesystem|intent):/i.test(s)) return s;
  if (/\s/.test(s)) return null;
  if (/^(localhost|\[[0-9a-f:.]+\]|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#]|$)/i.test(s)) return 'http://' + s;
  if (/^[^/?#:]+\.[^/?#:]+(:\d+)?([/?#]|$)/.test(s) || /^[\w-]+:\d+([/?#]|$)/.test(s)) return 'https://' + s;
  return null;
}
const shownUrl = u => (/^about:blank/.test(String(u || '')) ? '' : String(u || ''));
const blankMark = u => /^about:blank/.test(String(u || ''));
const MAIN_OK = /^(https?:|about:blank|about:srcdoc|chrome-error:|blob:https?:)/i;

function createBrowserPane(o) {
  const env = o.env || process.env;
  const found = o.bin !== undefined ? o.bin : findBrowser(env);
  const available = !!found;
  const MAX_TABS = Math.max(1, Number(env.AGENTCHAT_BROWSER_MAX_TABS) || 6);
  const IDLE_MS = Number(env.AGENTCHAT_BROWSER_IDLE_MS) || 3 * 60000;
  const SLEEP_MS = Number(env.AGENTCHAT_BROWSER_SLEEP_MS) || 30 * 60000;
  const QUALITY = Math.min(95, Math.max(20, Number(env.AGENTCHAT_BROWSER_QUALITY) || 60));
  const FRAME_MS = Math.round(1000 / Math.min(60, Math.max(2, Number(env.AGENTCHAT_BROWSER_FPS) || 25))); // at most 25 frames a second
  const profile = path.join(o.stateDir, found?.name === 'Chrome' ? 'browser-profile-chrome' : 'browser-profile');
  const pidFile = profile + '.pid';
  const chrome = require('./chrome-tab').createChromeTabs({ conversation: o.conversation, max: MAX_TABS });
  const ownHosts = serverHosts();
  const ownPorts = () => [o.port, o.tunnelPort].map(Number).filter(Boolean);
  const log = o.log || (() => {});
  const broadcast = (ev, data) => { try { o.broadcast(ev, data); } catch { /* no window */ } };
  const canControl = req => !!(o.isLocal(req) || o.allowRemote());

  let proc = null, out = null, seq = 0, starting = null, version = null, stderrTail = '';
  const waiting = new Map();
  const tabs = new Map();
  const bySession = new Map(); // CDP session -> { tab, kind }
  let emptySince = Date.now(), lastUse = Date.now(), timer = null;

  // ---- the protocol over the pipe ----
  function send(method, params, sessionId, ms) {
    return new Promise(resolve => {
      if (!out) return resolve({ error: { message: 'the browser is not running' } });
      const id = ++seq;
      const t = setTimeout(() => { if (waiting.delete(id)) resolve({ error: { message: `${method}: no answer` } }); }, ms || 30000);
      waiting.set(id, m => { clearTimeout(t); resolve(m); });
      try { out.write(JSON.stringify({ id, method, params: params || {}, ...(sessionId ? { sessionId } : {}) }) + '\0'); } catch (e) { waiting.delete(id); clearTimeout(t); resolve({ error: { message: e.message } }); }
    });
  }
  async function cmd(method, params, sessionId, ms) {
    const r = await send(method, params, sessionId, ms);
    if (r.error) throw Error(r.error.message || String(r.error));
    return r.result || {};
  }

  // ---- starting and stopping the browser ----
  function killStale() {
    let pid = 0;
    try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || 0; } catch { return; }
    if (!pid || pid === process.pid) return;
    try {
      if (process.platform === 'win32') {
        const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
        if (r.stdout && r.stdout.toLowerCase().includes(path.basename(found.bin).toLowerCase())) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else process.kill(pid, 0) && process.kill(pid, 'SIGKILL');
    } catch { /* gone */ }
    try { fs.unlinkSync(pidFile); } catch { /* gone */ }
  }
  function ensure() {
    if (!available) return Promise.reject(Error(T('이 PC에 Chrome 또는 Chromium이 없어 브라우저 탭을 쓸 수 없습니다.')));
    if (proc) return Promise.resolve();
    if (!starting) starting = launch().finally(() => { starting = null; });
    return starting;
  }
  async function launch() {
    for (let attempt = 0; attempt < 2; attempt++) {
      killStale();
      fs.mkdirSync(profile, { recursive: true });
      const lang = (o.lang && o.lang()) === 'en' ? 'en-US' : 'ko-KR';
      const args = ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--mute-audio',
        '--disable-features=Translate,MediaRouter,OptimizationHints', '--autoplay-policy=user-gesture-required', '--window-size=1280,800', `--lang=${lang}`, `--accept-lang=${lang},${lang.slice(0, 2)}`, 'about:blank'];
      const p = spawn(found.bin, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
      proc = p; out = p.stdio[3];
      stderrTail = '';
      p.stderr.on('data', d => { stderrTail = (stderrTail + d).slice(-2000); });
      const dec = new StringDecoder('utf8');
      let buf = '';
      p.stdio[4].on('data', d => {
        buf += dec.write(d);
        let i;
        while ((i = buf.indexOf('\0')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch { continue; }
          try { onMessage(m); } catch (e) { log('브라우저 메시지 처리 오류: ' + e.message); }
        }
      });
      p.stdio[3].on('error', () => {}); p.stdio[4].on('error', () => {});
      p.on('error', e => { log('브라우저를 띄우지 못했습니다: ' + e.message); });
      p.on('exit', (code, sig) => { if (proc === p) { log(`옆 패널 브라우저가 끝났습니다 (${code ?? sig})` + (stderrTail ? ': ' + stderrTail.trim().split('\n').slice(-2).join(' | ') : '')); gone(); } });
      try { fs.writeFileSync(pidFile, String(p.pid)); } catch { /* no state folder */ }
      const v = await send('Browser.getVersion', {}, null, 20000);
      if (v.result && proc === p) {
        version = v.result;
        await send('Target.setDiscoverTargets', { discover: true });
        await send('Browser.setDownloadBehavior', { behavior: 'deny' });
        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
        log(`옆 패널 브라우저를 띄웠습니다 (${found.name} ${String(version.product || '').split('/')[1] || ''})`);
        tick();
        return;
      }
      try { p.kill(); } catch { /* gone */ }
      if (proc === p) gone();
      await sleep(1500); // the profile may still be held by a browser that is ending
    }
    throw Error(T('브라우저를 띄우지 못했습니다.') + (stderrTail ? ' ' + stderrTail.split('\n').filter(Boolean).slice(-1)[0] : ''));
  }
  // the browser ended (closed by us, crashed, killed): the tabs sleep and wake when someone looks again
  function gone() {
    proc = null; out = null;
    for (const [, w] of waiting) w({ error: { message: 'the browser ended' } });
    waiting.clear(); bySession.clear();
    for (const t of tabs.values()) { t.session = null; t.targetId = null; t.casting = false; t.loading = false; clearInterval(t.titleTimer); if (t.onReady) { t.onReady(); t.onReady = null; } }
    try { fs.unlinkSync(pidFile); } catch { /* gone */ }
    if (tabs.size) emitTabs();
    for (const t of tabs.values()) if (t.viewers.size) { setTimeout(() => { if (t.viewers.size && tabs.has(t.id)) wake(t).catch(() => {}); }, 1000); break; }
  }
  async function shutdown() {
    const p = proc;
    if (!p) return;
    for (const t of tabs.values()) t.casting = false;
    await send('Browser.close', {}, null, 3000);
    await sleep(300);
    if (proc === p) { killTree(p); gone(); }
  }
  function killTree(p) {
    try { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else p.kill('SIGKILL'); } catch { /* gone */ }
  }
  // the browser is closed when it has had no tab for a while, or nobody looked at or used its tabs for longer
  function tick() {
    if (timer) return;
    timer = setInterval(() => {
      if (!proc) { clearInterval(timer); timer = null; return; }
      const now = Date.now(), watched = [...tabs.values()].some(t => t.viewers.size);
      if (!tabs.size && now - emptySince > IDLE_MS) shutdown().catch(() => {});
      else if (tabs.size && !watched && !waitingUser() && now - lastUse > SLEEP_MS) shutdown().catch(() => {});
    }, Math.min(30000, Math.max(200, Math.round(Math.min(IDLE_MS, SLEEP_MS) / 3))));
    timer.unref();
  }
  const waitingUser = () => [...tabs.values()].some(t => t.wait);
  const touch = () => { lastUse = Date.now(); };

  // ---- targets: our tabs, their popups, frames and workers ----
  function pagePatterns() { return [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }, ...selfPatterns()]; }
  function selfPatterns() {
    const out = [];
    const ports = ownPorts();
    const hosts = new Set(['localhost', 'localhost.*', '*.localhost', '127.*', '[::1]', '[::ffff:*]', '0.0.0.0', '[::]']);
    for (const host of ownHosts) hosts.add(host.includes(':') ? '[' + host + ']' : host);
    for (const h of hosts) {
      for (const p of ports) out.push({ urlPattern: `*://${h}:${p}/*`, requestStage: 'Request' });
      if (ports.includes(80) || ports.includes(443)) out.push({ urlPattern: `*://${h}/*`, requestStage: 'Request' });
    }
    return out;
  }
  function isSelf(url) { try { const u = new URL(url); return ownPorts().includes(portOf(u)) && ownHost(u.hostname, ownHosts); } catch { return false; } }
  function onMessage(m) {
    if (m.id) { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } return; }
    const p = m.params || {};
    switch (m.method) {
      case 'Target.attachedToTarget': return onAttached(p, m.sessionId);
      case 'Target.detachedFromTarget': { const s = bySession.get(p.sessionId); bySession.delete(p.sessionId); if (s && s.tab && s.tab.session === p.sessionId) { s.tab.session = null; s.tab.casting = false; } return; }
      // its title comes late and as the address in a browser without a window: the title is read from the page (title())
      case 'Target.targetInfoChanged': { const t = byTarget(p.targetInfo.targetId); if (t && p.targetInfo.url && p.targetInfo.url !== t.url) { t.url = p.targetInfo.url; emitState(t); } return; }
      case 'Target.targetDestroyed': { const t = byTarget(p.targetId); if (t) drop(t); return; }
      case 'Target.targetCrashed': { const t = byTarget(p.targetId); if (t) { t.crashed = true; t.loading = false; emitState(t); } return; }
    }
    if (m.method === 'Fetch.requestPaused') return onPaused(m);
    const s = m.sessionId && bySession.get(m.sessionId);
    if (s && s.tab && s.kind === 'page') onPageEvent(s.tab, m);
  }
  const byTarget = id => [...tabs.values()].find(t => t.targetId === id) || null;
  function onAttached(p, parent) {
    const { sessionId, targetInfo: ti } = p;
    const run = () => send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    if (ti.type === 'page' && !parent) {
      const mk = new RegExp(MARK.replace('#', '#?') + '([\\w-]+)$').exec(ti.url || '');
      let tab = mk ? tabs.get(mk[1]) || null : null;
      if (!tab && ti.openerId) {
        const opener = byTarget(ti.openerId);
        if (opener && tabs.size < MAX_TABS) { tab = makeTab({ by: 'popup', conv: opener.conv, opener: opener.id }); tab.navPolicy = opener.navPolicy; tab.vw = opener.vw; tab.vh = opener.vh; tab.dpr = opener.dpr; }
        else { if (opener) notice(opener, T('탭이 {0}개라 새 창을 열지 않았습니다.', MAX_TABS)); run(); send('Target.closeTarget', { targetId: ti.targetId }); return; }
        emitTabs();
      }
      if (!tab) { run(); send('Target.detachFromTarget', { sessionId }); return; } // the window the browser starts with, or a stranger
      tab.targetId = ti.targetId; tab.session = sessionId; tab.crashed = false;
      bySession.set(sessionId, { tab, kind: 'page' });
      setupPage(tab, sessionId);
      return;
    }
    if (/^(iframe|worker|shared_worker|service_worker)$/.test(ti.type) && !/^chrome-extension:/i.test(ti.url || '')) {
      const tab = parent ? (bySession.get(parent) || {}).tab || null : null;
      bySession.set(sessionId, { tab, kind: ti.type });
      send('Fetch.enable', { patterns: ti.type === 'iframe' ? pagePatterns() : selfPatterns() }, sessionId);
      if (ti.type === 'iframe') send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
      run();
      return;
    }
    run(); send('Target.detachFromTarget', { sessionId });
  }
  // a tab's page right after it was made: everything is queued before it runs, so its first request is already checked
  function setupPage(tab, s) {
    send('Page.enable', {}, s);
    send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, s);
    send('Fetch.enable', { patterns: pagePatterns() }, s);
    send('Page.setInterceptFileChooserDialog', { enabled: true }, s);
    send('Emulation.setFocusEmulationEnabled', { enabled: true }, s);
    send('Emulation.setDeviceMetricsOverride', metrics(tab), s);
    const ua = String((version && version.userAgent) || '');
    if (/Headless/i.test(ua)) send('Emulation.setUserAgentOverride', { userAgent: ua.replace(/HeadlessChrome/g, 'Chrome'), acceptLanguage: (o.lang && o.lang()) === 'en' ? 'en-US,en' : 'ko-KR,ko,en-US,en' }, s);
    send('Runtime.runIfWaitingForDebugger', {}, s).then(() => {
      if (tab.onReady) { tab.onReady(); tab.onReady = null; }
      if (tab.viewers.size) startCast(tab);
    });
  }
  const metrics = t => ({ width: t.vw, height: t.vh, deviceScaleFactor: t.dpr, mobile: false });
  async function onPaused(m) {
    const { requestId, request, resourceType, frameId } = m.params;
    const url = request.url;
    const s = bySession.get(m.sessionId), tab = s?.tab;
    let bad = null;
    if (resourceType === 'Document') {
      const c = checkUrl(url, ownPorts(), ownHosts);
      const policy = tab?.navPolicy;
      if (!c.ok) bad = c;
      else if (policy && s.kind === 'page' && (!frameId || frameId === tab.targetId)) {
        // Fetch pauses each redirect separately. Recheck DNS even if the
        // origin did not change since the model requested the page.
        const u = new URL(c.url);
        const result = await resolvesPrivateOrSelf(u.hostname, ownPorts(), portOf(u), ownHosts);
        if (result.self) bad = { error: T('이 서버 자신의 주소는 옆 패널 브라우저에서 열 수 없습니다.') };
        else if (policy.mode !== 'bypass' && (
          (result.private && u.origin !== policy.privateOrigin) ||
          (policy.mode === 'safe' && !policy.allowAll && !policy.approvedOrigins.has(u.origin))
        )) bad = { error: T('접근 권한이 없습니다') };
      }
    }
    else if (isSelf(url)) bad = { code: 'self', error: T('이 서버 자신의 주소는 옆 패널 브라우저에서 열 수 없습니다.') };
    if (!bad) return send('Fetch.continueRequest', { requestId }, m.sessionId);
    send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, m.sessionId);
    if (s && s.tab) { s.tab.blocked = (s.tab.blocked || 0) + 1; notice(s.tab, T('막은 주소: {0} · {1}', String(url).slice(0, 200), bad.error)); }
  }
  function onPageEvent(tab, m) {
    const p = m.params || {};
    switch (m.method) {
      case 'Page.frameNavigated':
        if (p.frame.parentId) return;
        tab.url = p.frame.url;
        for (const w of tab.loadWaiters) w.nav = true;
        if (!MAIN_OK.test(tab.url) || (/^https?:/i.test(tab.url) && !checkUrl(tab.url, ownPorts(), ownHosts).ok)) { // a scheme no request went out for
          log('옆 패널 브라우저: 다른 주소로 간 탭을 되돌립니다: ' + tab.url.slice(0, 120));
          notice(tab, T('막은 주소: {0} · {1}', tab.url.slice(0, 200), T('http와 https 주소만 열 수 있습니다.')));
          send('Page.navigate', { url: 'about:blank' }, tab.session);
        }
        history(tab); emitState(tab); return;
      case 'Page.navigatedWithinDocument': if (p.frameId === tab.targetId) { tab.url = p.url; history(tab); emitState(tab); } return;
      case 'Page.frameStartedLoading': if (p.frameId === tab.targetId) { tab.loading = true; emitState(tab); } return;
      case 'Page.frameStoppedLoading': if (p.frameId === tab.targetId) { tab.loading = false; emitState(tab); loaded(tab); history(tab); } return;
      case 'Page.domContentEventFired': title(tab); history(tab); return;
      case 'Page.loadEventFired': if (tab.loading) { tab.loading = false; emitState(tab); } loaded(tab); history(tab); for (const ms of [1000, 3000]) setTimeout(() => title(tab), ms); return;
      case 'Page.screencastFrame': return onFrame(tab, p, m.sessionId);
      case 'Page.javascriptDialogOpening':
        tab.dialog = { type: p.type, message: String(p.message || '').slice(0, 1000), prompt: p.defaultPrompt || '' };
        clearTimeout(tab.dialogTimer);
        tab.dialogTimer = setTimeout(() => { if (tab.dialog && tab.session) send('Page.handleJavaScriptDialog', { accept: p.type === 'alert' || p.type === 'beforeunload' }, tab.session); }, 120000);
        emitState(tab); return;
      case 'Page.javascriptDialogClosed': clearTimeout(tab.dialogTimer); tab.dialog = null; emitState(tab); return;
      case 'Page.fileChooserOpened': notice(tab, T('파일 올리기는 옆 패널 브라우저에서 아직 할 수 없습니다.')); return;
    }
  }
  // the page's title: read after it loads, a moment later, and every second while someone watches (a page may change it)
  async function title(tab) {
    if (!tab.session || !tabs.has(tab.id)) return;
    const r = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, tab.session, 5000);
    const v = r.result && r.result.result && typeof r.result.result.value === 'string' ? r.result.result.value.slice(0, 300) : null;
    if (v !== null && v !== tab.title) { tab.title = v; emitState(tab); }
  }
  async function history(tab) {
    if (!tab.session) return;
    const r = await send('Page.getNavigationHistory', {}, tab.session);
    if (!r.result) return;
    const { currentIndex: i, entries } = r.result;
    const back = i > 0 && !blankMark(entries[i - 1].url), fwd = i < entries.length - 1;
    if (back !== tab.canBack || fwd !== tab.canForward) { tab.canBack = back; tab.canForward = fwd; emitState(tab); }
  }

  // ---- tabs ----
  function makeTab(x) {
    let id; do id = 'b' + crypto.randomBytes(3).toString('hex'); while (tabs.has(id));
    const t = { id, url: '', title: '', loading: false, canBack: false, canForward: false, vw: 1024, vh: 768, dpr: 1, viewers: new Set(), frame: null, frames: 0, bytes: 0,
      session: null, targetId: null, casting: false, notice: null, dialog: null, wait: null, crashed: false, by: x.by || 'user', conv: x.conv || '', opener: x.opener || '', req: x.req || '',
      loadWaiters: [], usedAt: Date.now(), modelAt: x.by === 'model' ? Date.now() : 0, onReady: null, waking: null, blocked: 0 };
    tabs.set(id, t);
    touch();
    return t;
  }
  function wake(tab) {
    if (tab.session) return Promise.resolve();
    if (!tab.waking) tab.waking = (async () => {
      const back = tab.url; // where a sleeping tab was (the new page's own blank address replaces tab.url before it is used)
      await ensure();
      if (tab.session || !tabs.has(tab.id)) return;
      const ready = new Promise(r => { tab.onReady = r; });
      const r = await send('Target.createTarget', { url: 'about:blank' + MARK + tab.id });
      if (r.error) throw Error(T('브라우저 탭을 만들지 못했습니다.'));
      tab.targetId = r.result.targetId;
      await Promise.race([ready, sleep(15000)]);
      if (!tab.session) throw Error(T('브라우저 탭을 만들지 못했습니다.'));
      if (back && !blankMark(back) && /^https?:/i.test(back)) await navigate(tab, back); // a sleeping tab goes back where it was
      emitState(tab);
    })().finally(() => { tab.waking = null; });
    return tab.waking;
  }
  async function navigate(tab, url) {
    const c = checkUrl(url, ownPorts(), ownHosts);
    if (!c.ok) return c;
    await wake(tab);
    tab.notice = null; tab.url = c.url;
    const r = await send('Page.navigate', { url: c.url }, tab.session);
    touch();
    if (r.error) return { ok: false, error: r.error.message };
    const err = r.result && r.result.errorText;
    return { ok: true, url: c.url, error: err && err !== 'net::ERR_ABORTED' ? err : undefined };
  }
  // waits for the next page of this tab to load (a navigation must come first: a load still under way from before does not count)
  const waitLoad = (tab, ms) => new Promise(r => { const w = { nav: false, done: () => { clearTimeout(t); r(); } }, t = setTimeout(r, ms); tab.loadWaiters.push(w); });
  function loaded(tab) { title(tab).then(() => { tab.loadWaiters = tab.loadWaiters.filter(w => { if (w.nav) w.done(); return !w.nav; }); }); }
  function drop(tab) {
    if (!tabs.has(tab.id)) return;
    tabs.delete(tab.id);
    clearInterval(tab.titleTimer);
    for (const v of tab.viewers) { try { v.close(); v.res.end(); } catch { /* gone */ } }
    tab.viewers.clear();
    if (tab.waitDone) tab.waitDone('closed');
    if (tab.session) bySession.delete(tab.session);
    if (tab.targetId && proc) send('Target.closeTarget', { targetId: tab.targetId });
    if (!tabs.size) emptySince = Date.now();
    emitTabs();
  }
  function notice(tab, text) { tab.notice = { text: String(text), at: new Date().toISOString() }; emitState(tab); }
  function view(t, stats) {
    return { id: t.id, url: shownUrl(t.url), title: t.title || '', loading: !!t.loading, canBack: !!t.canBack, canForward: !!t.canForward, w: t.vw, h: t.vh,
      notice: t.notice, dialog: t.dialog, wait: t.wait ? { message: t.wait.message } : null, crashed: !!t.crashed, sleeping: !t.session, by: t.by, conv: t.conv, opener: t.opener || '', req: t.req || '',
      ...(stats ? { frames: t.frames, bytes: t.bytes, casting: t.casting, viewers: t.viewers.size, blocked: t.blocked } : {}) };
  }
  const emitTabs = () => broadcast('browser.tabs', { tabs: [...tabs.values()].map(t => view(t)) });
  function emitState(t) {
    if (!tabs.has(t.id)) return;
    clearTimeout(t.emitTimer);
    t.emitTimer = setTimeout(() => broadcast('browser.state', view(t)), 30); // a burst of navigation events goes out as one
  }

  // ---- the picture ----
  function startCast(tab) {
    if (tab.casting || !tab.session) return;
    tab.casting = true;
    clearInterval(tab.titleTimer);
    tab.titleTimer = setInterval(() => { if (tab.casting) title(tab); else clearInterval(tab.titleTimer); }, 1000);
    send('Page.startScreencast', { format: 'jpeg', quality: QUALITY, maxWidth: Math.round(tab.vw * tab.dpr), maxHeight: Math.round(tab.vh * tab.dpr), everyNthFrame: 1 }, tab.session);
    kick(tab, 400);
  }
  // A page that does not change sends no frame after a (re)start. When no frame of the page's present size has gone out by then,
  // one is taken as a screenshot, so a tab is never left without a picture or with one of another size.
  function kick(tab, ms) {
    const seen = tab.frames;
    clearTimeout(tab.kickTimer);
    tab.kickTimer = setTimeout(async () => {
      const done = () => tab.frames > seen && tab.frame && fits(tab.frame, tab);
      if (!tab.session || !tab.viewers.size || done()) return;
      const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: QUALITY }, tab.session, 10000);
      if (r.result && r.result.data && tab.viewers.size && !done() && !tab.next) { tab.next = Buffer.from(r.result.data, 'base64'); emitFrame(tab); }
    }, ms);
  }
  function stopCast(tab) {
    if (!tab.casting) return;
    tab.casting = false;
    clearInterval(tab.titleTimer);
    if (tab.session) send('Page.stopScreencast', {}, tab.session);
  }
  // A moving page gives a frame per screen refresh. At most one frame per FRAME_MS goes out, always the newest: one that comes
  // sooner waits, and is replaced by any newer one, so the last picture of an animation is never lost.
  function onFrame(tab, p, s) {
    send('Page.screencastFrameAck', { sessionId: p.sessionId }, s);
    tab.next = Buffer.from(p.data, 'base64');
    const wait = (tab.sentAt || 0) + FRAME_MS - Date.now();
    if (wait <= 0) emitFrame(tab);
    else if (!tab.frameTimer) tab.frameTimer = setTimeout(() => { tab.frameTimer = null; emitFrame(tab); }, wait);
  }
  function emitFrame(tab) {
    const buf = tab.next;
    if (!buf) return;
    tab.next = null; tab.sentAt = Date.now();
    tab.frame = buf; tab.frames++; tab.bytes += buf.length;
    for (const v of tab.viewers) push(v, buf);
  }
  function push(v, buf) {
    if (!v.authorized()) return;
    if (v.res.writableLength > SLOW_BYTES) { v.pending = buf; v.skipped++; return; }
    // A browser draws a part of the stream only once the next part has begun, so the boundary and the next part's header follow
    // each picture at once (there is no Content-Length: the next part's size is not known yet).
    v.res.write(buf);
    v.res.write(PART);
    v.sent++;
  }
  function stream(req, res, tab) {
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=' + BOUNDARY, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    res.write(PART.slice(2));
    const v = { res, pending: null, skipped: 0, sent: 0, close: bye, authorized };
    function authorized() {
      if (res.writableEnded || res.destroyed || !tab.viewers.has(v)) { bye(); return false; }
      try { if (!o.authed || o.authed(req)) return true; } catch { /* revoked */ }
      bye();
      res.end();
      return false;
    }
    function bye() {
      clearInterval(v.ping);
      v.pending = null;
      if (!tab.viewers.delete(v)) return;
      touch();
      if (!tab.viewers.size) setTimeout(() => { if (!tab.viewers.size) stopCast(tab); }, 1500);
    }
    tab.viewers.add(v);
    touch();
    res.on('drain', () => { if (v.pending) { const b = v.pending; v.pending = null; push(v, b); } });
    req.on('close', bye); res.on('close', bye);
    if (!authorized()) return;
    // A still page may go indefinitely without another frame.
    if (o.authed) v.ping = setInterval(authorized, 15000).unref();
    const fit = tab.frame && fits(tab.frame, tab);
    if (fit) push(v, tab.frame); // a picture of another size would fix the <img> at that size
    if (tab.session) { if (tab.casting && !fit) kick(tab, 60); startCast(tab); } else wake(tab).then(() => { if (tab.viewers.size) startCast(tab); }).catch(e => { notice(tab, e.message); });
  }

  // A browser keeps the size of an <img> stream's first picture for the whole stream, so a window opens the stream again when the
  // page's size changes (web/side-browser.js), and a new stream starts only with a picture of the page's present size.
  function jpegSize(b) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xc3) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  function fits(buf, tab) { const s = jpegSize(buf); return !!s && Math.abs(s.w - Math.round(tab.vw * tab.dpr)) <= 2 && Math.abs(s.h - Math.round(tab.vh * tab.dpr)) <= 2; }

  // ---- input ----
  const clamp = (n, a, b) => Math.min(b, Math.max(a, Number(n) || 0));
  async function input(tab, events) {
    await wake(tab);
    tab.usedAt = Date.now(); touch();
    for (const e of (Array.isArray(events) ? events : []).slice(0, 300)) {
      if (!e || typeof e !== 'object') continue;
      if (e.t === 'm' || e.t === 'w') {
        const x = clamp(e.x, 0, 1) * tab.vw, y = clamp(e.y, 0, 1) * tab.vh, modifiers = e.m | 0;
        if (e.t === 'w') await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: clamp(e.dx, -10000, 10000), deltaY: clamp(e.dy, -10000, 10000), modifiers }, tab.session);
        else {
          const type = e.e === 'down' ? 'mousePressed' : e.e === 'up' ? 'mouseReleased' : 'mouseMoved';
          const button = ['left', 'right', 'middle', 'back', 'forward'].includes(e.b) ? e.b : 'none';
          await send('Input.dispatchMouseEvent', { type, x, y, button, buttons: e.bs | 0, clickCount: type === 'mouseMoved' ? 0 : Math.max(1, e.n | 0), modifiers }, tab.session);
        }
      } else if (e.t === 'k') {
        const text = typeof e.text === 'string' ? e.text.slice(0, 8) : '';
        const type = e.e === 'up' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown';
        const kc = e.kc | 0;
        await send('Input.dispatchKeyEvent', { type, key: String(e.key || '').slice(0, 40), code: String(e.code || '').slice(0, 40), windowsVirtualKeyCode: kc, nativeVirtualKeyCode: kc, modifiers: e.m | 0, location: e.loc | 0, autoRepeat: !!e.rep, ...(type === 'keyDown' ? { text, unmodifiedText: text } : {}) }, tab.session);
      } else if (e.t === 'x' && typeof e.text === 'string' && e.text) {
        await send('Input.insertText', { text: e.text.slice(0, 20000) }, tab.session);
      }
    }
    soon(tab);
  }
  // after input or a dialog's answer the page may have changed its title; nobody may be watching to read it every second
  function soon(tab) { for (const ms of [300, 1200]) setTimeout(() => title(tab), ms); }

  // ---- the routes ----
  function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(obj)); }
  function readJson(req) {
    return new Promise(resolve => {
      let size = 0; const parts = [];
      req.on('data', c => { size += c.length; if (size > 256 * 1024) { req.destroy(); resolve(null); } else parts.push(c); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { resolve(null); } });
      req.on('error', () => resolve(null));
    });
  }
  function list(req, stats) {
    return { chrome: available && canControl(req), available, name: found ? found.name : '', control: available && canControl(req), remote: !!o.allowRemote(), max: MAX_TABS, tabs: [...tabs.values()].map(t => view(t, stats)) };
  }
  async function handle(req, res, url) {
    if (url.pathname !== '/api/browser' && !url.pathname.startsWith('/api/browser/')) return false;
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site === 'cross-site' || site === 'same-site') { json(res, 403, { ok: false, code: 'cross-site', error: T('다른 사이트에서 온 요청은 받지 않습니다.') }); return true; }
    const op = url.pathname.slice('/api/browser/'.length);
    if (req.method === 'GET') {
      if (op === 'chrome-extension.zip') {
        if (!available || !canControl(req)) { json(res, 403, { ok: false, code: 'view-only' }); return true; }
        try {
          const archive = await require('./chrome-extension-zip').extensionZip();
          res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': archive.length,
            'Content-Disposition': 'attachment; filename="ACC-Studio-for-Chrome.zip"',
            'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
          res.end(archive);
        } catch { json(res, 404, { ok: false, code: 'missing' }); }
        return true;
      }
      if (op === 'tabs') { json(res, 200, list(req, url.searchParams.get('stats') === '1')); return true; }
      const tab = tabs.get(String(url.searchParams.get('tab') || ''));
      if (op === 'stream' || op === 'frame') {
        if (!tab) { json(res, 404, { ok: false, code: 'missing', error: T('그 브라우저 탭이 없습니다.') }); return true; }
        if (op === 'stream') { stream(req, res, tab); return true; }
        if (!tab.frame) { json(res, 404, { ok: false, code: 'missing', error: T('아직 화면이 없습니다.') }); return true; }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': tab.frame.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(tab.frame); return true;
      }
      json(res, 404, { ok: false, error: 'not found' }); return true;
    }
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: T('지원하지 않는 요청') }); return true; }
    if (req.headers['x-agent-chat'] !== '1') { json(res, 403, { ok: false, error: T('요청 헤더가 필요합니다') }); return true; }
    if (!available) { json(res, 404, { ok: false, code: 'none', error: T('이 PC에 Chrome 또는 Chromium이 없어 브라우저 탭을 쓸 수 없습니다.') }); return true; }
    if (!canControl(req)) { json(res, 403, { ok: false, code: 'view-only', error: T('다른 기기에서는 브라우저를 볼 수만 있습니다. 이 PC의 ⚙ 설정 → 옆 패널에서 조작을 허용할 수 있습니다.') }); return true; }
    const b = await readJson(req);
    if (!b) { json(res, 400, { ok: false, error: 'bad json' }); return true; }
    try {
      const extension = op.startsWith('chrome-');
      // The local owner can revoke access while a request body is arriving.
      if (!canControl(req)) { json(res, 403, { ok: false, code: 'view-only', error: T('이 PC의 창에서만 할 수 있습니다') }); return true; }
      const remote = !o.isLocal(req);
      const login = extension && o.chromeLogin ? o.chromeLogin(req) : null;
      if ((extension && o.chromeLogin && !login) ||
          (op === 'chrome-account' && (!login || (remote && !req.headers.origin?.startsWith('https://'))))) {
        json(res, 403, { ok: false, closed: true }); return true;
      }
      const r = extension ? await chrome.route(op, b, remote, login) : await route(op, b);
      json(res, r.status || (r.ok === false ? 400 : 200), r);
    } catch (e) { json(res, 500, { ok: false, error: e.message }); }
    return true;
  }
  async function route(op, b) {
    if (op === 'open') {
      const target = normalizeInput(b.url);
      if (!target) return { ok: false, code: 'bad', error: T('주소가 아닙니다. https://로 시작하는 주소나 example.com 같은 이름을 넣어 주세요.') };
      const c = checkUrl(target, ownPorts(), ownHosts);
      if (!c.ok) return c;
      let tab = b.tab ? tabs.get(String(b.tab)) : null;
      if (b.tab && !tab) return { ok: false, status: 404, error: T('그 브라우저 탭이 없습니다.') };
      if (!tab) {
        if (tabs.size >= MAX_TABS) return { ok: false, status: 409, code: 'full', error: T('브라우저 탭은 {0}개까지 열 수 있습니다. 쓰지 않는 탭을 닫아 주세요.', MAX_TABS) };
        tab = makeTab({ by: 'user', conv: String(b.conv || '').slice(0, 200), req: String(b.req || '').slice(0, 60) });
        emitTabs();
      }
      tab.usedAt = Date.now();
      tab.navPolicy = null;
      const r = await navigate(tab, c.url);
      emitState(tab);
      return { ...r, tab: view(tab) };
    }
    const tab = tabs.get(String(b.tab || ''));
    if (!tab) return { ok: false, status: 404, error: T('그 브라우저 탭이 없습니다.') };
    tab.usedAt = Date.now(); touch();
    if (op === 'close') { drop(tab); return { ok: true }; }
    if (op === 'continue') { // nobody waiting (the model's call came back to be made again): the next wait_user returns at once
      if (tab.waitDone) tab.waitDone('continue'); else if (tab.wait) tab.continued = Date.now();
      tab.wait = null; emitState(tab); return { ok: true };
    }
    if (op === 'resize') {
      const w = Math.round(clamp(b.w, 200, 3840)), h = Math.round(clamp(b.h, 150, 3840)), dpr = Math.round(clamp(b.dpr || 1, 1, 2) * 100) / 100;
      if (w !== tab.vw || h !== tab.vh || dpr !== tab.dpr) {
        tab.vw = w; tab.vh = h; tab.dpr = dpr;
        if (tab.session) {
          const casting = tab.casting;
          if (casting) stopCast(tab);
          await send('Emulation.setDeviceMetricsOverride', metrics(tab), tab.session);
          if (casting && tab.viewers.size) startCast(tab);
        }
        emitState(tab);
      }
      return { ok: true, w, h, dpr };
    }
    if (op === 'nav') tab.navPolicy = null;
    if (op === 'input') {
      // A click or keystroke hands navigation back to the user. Merely
      // hovering over a loading model tab must not remove its restrictions.
      if (Array.isArray(b.events) && b.events.some(e => e?.t === 'k' || (e?.t === 'm' && e.e === 'down'))) tab.navPolicy = null;
      await input(tab, b.events); return { ok: true };
    }
    await wake(tab);
    if (op === 'nav') {
      tab.notice = null;
      if (b.op === 'reload') { tab.crashed = false; await send('Page.reload', {}, tab.session); }
      else if (b.op === 'stop') await send('Page.stopLoading', {}, tab.session);
      else if (b.op === 'back' || b.op === 'forward') {
        const h = await cmd('Page.getNavigationHistory', {}, tab.session);
        const e = h.entries[h.currentIndex + (b.op === 'back' ? -1 : 1)];
        if (e && !blankMark(e.url) && checkUrl(e.url, ownPorts(), ownHosts).ok) await send('Page.navigateToHistoryEntry', { entryId: e.id }, tab.session);
      } else return { ok: false, error: 'op' };
      return { ok: true };
    }
    if (op === 'dialog') {
      if (!tab.dialog) return { ok: true };
      await send('Page.handleJavaScriptDialog', { accept: !!b.accept, ...(typeof b.text === 'string' ? { promptText: b.text.slice(0, 2000) } : {}) }, tab.session);
      soon(tab);
      return { ok: true };
    }
    if (op === 'copy') {
      const r = await send('Runtime.evaluate', { returnByValue: true, expression: '(()=>{const a=document.activeElement;if(a&&(a.tagName==="INPUT"||a.tagName==="TEXTAREA")&&typeof a.selectionStart==="number")return a.value.slice(a.selectionStart,a.selectionEnd);return String(getSelection())})()' }, tab.session);
      return { ok: true, text: String((r.result && r.result.result && r.result.result.value) || '').slice(0, 200000) };
    }
    return { ok: false, status: 404, error: 'not found' };
  }

  // ---- the models' tool (hooks/agentchat-mcp.js `browser`, POST /api/agent/browser) ----
  // ctx: { root, mode, readOnly, allowed (the turn always allows 브라우저 열기), ask(card) -> { behavior }, running() -> bool, maxWait (s) }
  // The answers keep the Korean, as the other tools do; the approval card and the notices people read go through T.
  // A model sees only its own conversation's tabs (and the shared set opened with no conversation picked): another conversation's page
  // may hold that conversation's sign-ins and work.
  const ownTabs = root => [...tabs.values()].filter(t => !t.conv || t.conv === '*' || (root && t.conv === root));
  function pickTab(ref, root) {
    const all = ownTabs(root);
    if (ref) return all.find(t => t.id === String(ref)) || all.find(t => t.id.startsWith(String(ref))) || null;
    const mine = all.filter(t => t.conv && t.conv === root && t.modelAt).sort((a, b) => b.modelAt - a.modelAt)[0];
    return mine || all.filter(t => root && t.conv === root).sort((a, b) => b.usedAt - a.usedAt)[0] || all.sort((a, b) => b.usedAt - a.usedAt)[0] || null;
  }
  const brief = root => ownTabs(root).map(t => ({ tab: t.id, title: t.title, url: shownUrl(t.url) }));
  async function tool(me, b, ctx) {
    if (!available) return { error: '이 PC에 Chrome 또는 Chromium이 없어 browser 도구를 쓸 수 없다.' };
    const op = String(b.op || '');
    if (op.startsWith('chrome_')) return chrome.tool(me, b, ctx);
    if (!['open', 'read', 'screenshot', 'wait_user'].includes(op)) return { error: 'op는 open·read·screenshot·wait_user·chrome_read·chrome_click·chrome_fill 중 하나다.' };
    if ((op === 'open' || op === 'wait_user') && ctx.readOnly) return { error: '이 턴은 읽기 전용(읽기만/계획만) 권한이라 read·screenshot만 된다. 페이지를 열거나 사용자에게 맡기려면 사용자에게 안전·자동 권한으로 다시 요청해 달라고 말하라.' };
    touch();
    if (op === 'open') {
      const target = normalizeInput(b.url);
      if (!target) return { error: 'url이 주소가 아니다(https://… 형식).' };
      const c = checkUrl(target, ownPorts(), ownHosts);
      if (!c.ok) return { error: c.code === 'self' ? '이 대화창 서버 자신의 주소는 열 수 없다.' : c.code === 'scheme' ? 'http와 https 주소만 열 수 있다.' : '주소가 올바르지 않다.' };
      const u = new URL(c.url), origin = u.origin;
      const result = await resolvesPrivateOrSelf(u.hostname, ownPorts(), portOf(u), ownHosts);
      if (result.self) return { error: '이 대화창 서버 자신의 주소는 열 수 없다.' };
      if (ctx.running && !ctx.running()) return { ok: false, error: '턴이 끝나 열지 않았다.' };
      const seen = me.browserOrigins || (me.browserOrigins = new Set());
      // 안전 asks once per site. 자동 asks only for this computer and the home network (the other ports of this PC, private addresses),
      // which a page or a prompt could use to reach local services. 권한 무시 asks nothing.
      const askIt = ctx.mode === 'bypass' ? false : ctx.mode === 'auto' ? result.private : true;
      if (askIt && !ctx.allowed && !seen.has(origin)) {
        const wait = ctx.maxWait > 0 ? Math.max(20, ctx.maxWait - 10) * 1000 : undefined;
        const ans = await ctx.ask({ tool: '브라우저 열기', summary: T('사이트: {0}\n주소: {1}', origin, c.url), input: { url: c.url }, timeoutMs: wait });
        if (!ans || ans.behavior !== 'allow') return { ok: false, error: '사용자가 이 사이트를 여는 것을 허용하지 않았다' + (ans && ans.message ? ` (${ans.message})` : '') + '. 열지 않았다고 그대로 보고하라.' };
        if (!ctx.running()) return { ok: false, error: '턴이 끝나 열지 않았다.' };
      }
      if (askIt) seen.add(origin);
      let tab = b.tab ? pickTab(b.tab, ctx.root) : null;
      if (b.tab && !tab) return { error: `없는 탭: ${b.tab}`, tabs: brief(ctx.root) };
      if (!tab) {
        if (tabs.size >= MAX_TABS) return { error: `브라우저 탭이 ${MAX_TABS}개로 꽉 찼다. tab에 이 대화의 기존 탭을 정해 그 탭에서 열어라.`, tabs: brief(ctx.root) };
        tab = makeTab({ by: 'model', conv: ctx.root });
        emitTabs();
      }
      tab.modelAt = Date.now(); tab.conv = tab.conv || ctx.root;
      // Approval for a public site must not carry over if it rebinds to a
      // private address. Allow the directly authorized private origin only.
      tab.navPolicy = {
        mode: ctx.mode, approvedOrigins: seen, allowAll: !!ctx.allowed,
        privateOrigin: result.private ? origin : null,
      };
      const landing = waitLoad(tab, 15000);
      let r;
      try { r = await navigate(tab, c.url); } catch (e) { return { error: e.message }; }
      broadcast('browser.attention', { id: tab.id, kind: 'open', message: T('모델이 옆 패널에 페이지를 열었습니다: {0}', new URL(c.url).host) });
      if (!r.error) await landing;
      return { ok: true, tab: tab.id, url: shownUrl(tab.url), title: tab.title, ...(r.error ? { load_error: r.error } : {}), note: '사용자 옆 패널에 열었다. 글은 read, 그림은 screenshot. 로그인처럼 사용자가 할 일은 wait_user.' };
    }
    const tab = pickTab(b.tab, ctx.root);
    if (!tab) return { error: b.tab ? `없는 탭: ${b.tab}` : '열린 브라우저 탭이 없다. open으로 먼저 열어라.', tabs: brief(ctx.root) };
    try { await wake(tab); } catch (e) { return { error: e.message }; }
    if (op === 'read') {
      const r = await send('Runtime.evaluate', { returnByValue: true, expression: '({url:location.href,title:document.title,text:document.body?document.body.innerText:""})' }, tab.session, 15000);
      const v = (r.result && r.result.result && r.result.result.value) || {};
      const text = String(v.text || '');
      const others = brief(ctx.root);
      return { ok: true, tab: tab.id, url: shownUrl(v.url || tab.url), title: v.title || tab.title, text: text.slice(0, READ_MAX), truncated: text.length > READ_MAX, chars: text.length, tabs: others.length > 1 ? others : undefined };
    }
    if (op === 'screenshot') {
      const r = await send('Page.captureScreenshot', { format: 'png' }, tab.session, 20000);
      if (!r.result || !r.result.data) return { error: '화면을 찍지 못했다.' };
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      try { for (const f of fs.readdirSync(SHOT_DIR)) { const p = path.join(SHOT_DIR, f); if (Date.now() - fs.statSync(p).mtimeMs > SHOT_KEEP_MS) fs.unlinkSync(p); } } catch { /* in use */ }
      const file = path.join(SHOT_DIR, `${tab.id}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
      fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
      return { ok: true, tab: tab.id, url: shownUrl(tab.url), title: tab.title, file, width: tab.vw, height: tab.vh, note: '이 PNG 파일을 읽어서 보라. 1시간 뒤 지워진다.' };
    }
    // wait_user: the tab shows the message and 「계속」; the call comes back when it is pressed, or in time to be called again
    const message = String(b.message || '').trim().slice(0, 300) || T('이 탭에서 할 일을 마치면 「계속」을 눌러 주세요.');
    if (tab.waitDone) tab.waitDone('replaced');
    if (tab.continued && Date.now() - tab.continued < 30 * 60000) { tab.continued = 0; return { ok: true, continued: true, tab: tab.id, url: shownUrl(tab.url), title: tab.title }; }
    tab.continued = 0;
    tab.wait = { message, conv: ctx.root };
    const limit = Math.min(600, ctx.maxWait > 0 ? Math.max(20, ctx.maxWait - 10) : 600) * 1000;
    emitState(tab);
    broadcast('browser.attention', { id: tab.id, kind: 'wait', message: T('모델이 기다립니다: {0}', message) });
    const how = await new Promise(resolve => {
      const t0 = Date.now();
      const iv = setInterval(() => { if (!ctx.running()) finish('ended'); else if (Date.now() - t0 > limit) finish('timeout'); }, 500);
      function finish(why) { clearInterval(iv); if (tab.waitDone === finish) tab.waitDone = null; resolve(why); }
      tab.waitDone = finish;
    });
    if (how === 'timeout') return { ok: false, waiting: true, tab: tab.id, note: `${Math.round(limit / 1000)}초 동안 사용자가 「계속」을 누르지 않았다. 안내는 탭에 남아 있다. 더 기다리려면 wait_user를 다시 불러라.` };
    if (how !== 'replaced') { tab.wait = null; emitState(tab); }
    if (how === 'ended') return { ok: false, error: '턴이 끝났다.' };
    if (how === 'closed') return { ok: false, error: '사용자가 탭을 닫았다.' };
    if (how === 'replaced') return { ok: false, error: '같은 탭에 새 wait_user가 들어와 이 기다림은 끝났다.' };
    return { ok: true, continued: true, tab: tab.id, url: shownUrl(tab.url), title: tab.title };
  }

  return {
    available,
    name: found ? found.name : '',
    profile,
    handle,
    tool,
    meta: req => ({ available, name: found ? found.name : '', control: available && canControl(req), remote: !!o.allowRemote() }),
    settingChanged() {
      if (!o.allowRemote()) chrome.closeRemote();
      broadcast('browser.tabs', { tabs: [...tabs.values()].map(t => view(t)) });
    },
    running: () => !!proc,
    close() { // the server is ending: the pipe would end the browser anyway; this makes it at once
      chrome.close();
      const p = proc;
      if (!p) return;
      try { out.write(JSON.stringify({ id: ++seq, method: 'Browser.close', params: {} }) + '\0'); } catch { /* gone */ }
      killTree(p);
      proc = null; out = null;
      try { fs.unlinkSync(pidFile); } catch { /* gone */ }
    }
  };
}

module.exports = { createBrowserPane, findBrowser, checkUrl, normalizeInput, loopHost, privateHost };
