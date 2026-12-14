'use strict';
// A headless Chrome driven over the DevTools protocol (CDP), with Node 24's built-in WebSocket. One tab, a throwaway profile.
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const CHROME = process.env.CHROME_BIN || require('../../src/server/browser-pane').findBrowser()?.bin;
if (!CHROME) throw Error('Set CHROME_BIN to a Chrome executable.');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launch(lang = 'ko') {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-shots-chrome-'));
  // The window is sized larger than any shot; the page size itself is set with Emulation.setDeviceMetricsOverride (a headless
  // window narrower than ~500 px is laid out at 500 px and then cut).
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1600,1200', `--lang=${lang === 'en' ? 'en-US' : 'ko-KR'}`, 'about:blank'], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try {
      const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0].trim();
      const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
      if (page) wsUrl = page.webSocketDebuggerUrl;
    } catch (e) { /* not up yet */ }
    if (!wsUrl) await sleep(200);
  }
  if (!wsUrl) { try { chrome.kill(); } catch (e) { /* gone */ } throw Error('Chrome did not start'); }
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const waiting = new Map(); const listeners = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
    else if (d.method) for (const l of listeners) l(d);
  };
  // every call answers within 30 s (a hung call would otherwise stop the whole run)
  const send = (method, params = {}) => new Promise(res => {
    const id = ++seq;
    const t = setTimeout(() => { if (waiting.delete(id)) res({ error: { message: `${method}: no answer in 30 s` } }); }, 30000);
    waiting.set(id, d => { clearTimeout(t); res(d); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression: expr });
    if (r.error) throw Error(r.error.message);
    if (r.result && r.result.exceptionDetails) throw Error('page script: ' + (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Inspector.enable');
  // native confirm()/alert() would block the page: answer them at once (the shots never need one open)
  listeners.push(d => { if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: false }); });
  listeners.push(d => { if (d.method === 'Inspector.targetCrashed') console.log('  ! the page crashed in Chrome'); });
  return {
    send, evaluate, sleep,
    listen(fn) { listeners.push(fn); },
    // the page size; the window has one theme (no system theme to pick), and moving things are asked to keep still
    async view(width, height) {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
    },
    async headers(h) { await send('Network.enable'); await send('Network.setExtraHTTPHeaders', { headers: h || {} }); },
    async go(url) {
      // a new document every time: going from /#c=a to /#c=b would only change the hash and fire no load event
      await send('Page.navigate', { url: 'about:blank' }); await sleep(150);
      const loaded = new Promise(res => { const l = d => { if (d.method === 'Page.loadEventFired') { listeners.splice(listeners.indexOf(l), 1); res(); } }; listeners.push(l); });
      await send('Page.navigate', { url });
      await Promise.race([loaded, sleep(15000)]);
    },
    async shot(file, clip) {
      const params = { format: 'png', captureBeyondViewport: false };
      if (clip) params.clip = { x: Math.max(0, Math.floor(clip.x)), y: Math.max(0, Math.floor(clip.y)), width: Math.ceil(clip.width), height: Math.ceil(clip.height), scale: 1 };
      const r = await send('Page.captureScreenshot', params);
      if (!r.result || !r.result.data) throw Error('screenshot failed: ' + JSON.stringify(r.error || r).slice(0, 200));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
      return fs.statSync(file).size;
    },
    async close() {
      await Promise.race([send('Browser.close'), sleep(2000)]);
      try { ws.close(); } catch (e) { /* closed */ }
      try { require('node:child_process').spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) { /* gone */ }
      await sleep(800);
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { /* still locked: left in the temp folder */ }
    },
    pid: chrome.pid
  };
}
module.exports = { launch };
