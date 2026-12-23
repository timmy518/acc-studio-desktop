'use strict';
// Optional end-to-end check in a disposable Chrome for Testing. Every HTTPS
// request is intercepted. The only server is a loopback ACC Studio browser pane.
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { createBrowserPane } = require('../../src/server/browser-pane');

async function run() {
  const ext = path.resolve(__dirname, '../../chrome-extension');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, chromiumSandbox: true,
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--enable-unsafe-extension-debugging']
  });
  context.setDefaultTimeout(8000);
  const errors = [];
  context.on('weberror', e => errors.push(e.error().message));
  const sample = 'https://example.com/mock?private=ignored';
  const html = '<meta charset="utf-8"><p>Mock order</p><input id="search" placeholder="Search">' +
    '<button id="go" onclick="this.textContent = \'Done\'">Apply</button><textarea>private draft</textarea>' +
    '<input type="password" value="secret"><div contenteditable="true">draft</div><div hidden>invisible</div>' +
    '<form><input placeholder="Login"><input type="password"></form><input autocomplete="one-time-code" placeholder="OTP">' +
    '<button disabled>Inactive</button><input type="file"><a href="http://example.com/">HTTP</a>';
  let remote = false;
  const pane = createBrowserPane({
    stateDir: process.cwd(), bin: { name: 'Chrome' }, conversation: root => root === 'demo' && 'Demo conversation',
    allowRemote: () => remote, isLocal: req => !req.headers['x-fake-remote']
  });
  const server = http.createServer((req, res) => pane.handle(req, res, new URL(req.url, 'http://localhost')));
  const agent = { agent: 'codex' };
  let running = true;
  const tool = (op, args = {}, opts = {}, who = agent) => pane.tool(who, { op, ...args },
    { root: 'demo', running: () => running, ...opts });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const call = async (op, patch = {}, headers = {}) => {
      const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/browser/chrome-' + op, {
        method: 'POST', headers: { 'X-Agent-Chat': '1', ...headers }, body: JSON.stringify({ conv: 'demo', ...patch })
      });
      return r.json();
    };
    assert.equal((await call('pair', {}, { 'x-fake-remote': '1' })).ok, false);
    assert.equal((await call('pair', {}, { 'Sec-Fetch-Site': 'cross-site' })).ok, false);
    assert.equal((await call('pair', { conv: '*' })).ok, false);
    assert.equal((await call('pair', { conv: 'unknown' })).ok, false);
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url === sample || url === 'https://other.example.com/mock') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.startsWith('chrome-extension://')) return route.continue();
      return route.abort();
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    const target = context.pages()[0];
    await target.goto(sample);
    async function icon() {
      await target.bringToFront();
      const session = await context.browser().newBrowserCDPSession();
      const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      const { targetId } = targetInfos.find(t => t.url === target.url());
      const [panel] = await Promise.all([context.waitForEvent('page'), session.send('Extensions.triggerAction', { id, targetId })]);
      await session.detach();
      await panel.waitForLoadState();
      return panel;
    }
    async function openPanel() {
      const p = await icon();
      await p.locator('#lang').selectOption('en');
      await p.locator('#code').waitFor();
      return p;
    }
    async function pair(p, invitation) {
      await p.locator('#code').fill(invitation.code);
      await p.locator('#connect').click();
      await p.getByText('Connected', { exact: true }).waitFor();
      assert.equal(await p.locator('#code').inputValue(), '');
    }
    async function disconnected() {
      const until = Date.now() + 5000;
      while ((await call('status')).state !== 'idle') {
        assert(Date.now() < until, 'Chrome connection was not revoked');
        await delay(25);
      }
    }
    const panel = await openPanel();
    assert.doesNotMatch(await panel.locator('body').innerText(), /[\uac00-\ud7af]/);
    assert(!panel.url().includes('private'));
    remote = true;
    const invite = await call('pair', {}, { 'x-fake-remote': '1' });
    assert.match(invite.code, /^ACC1:\d+:[\w-]{43}$/);
    assert.equal((await call('status')).code, undefined);
    for (const code of [invite.code.replace('ACC1:', 'AC1:').replace(/:(\d+):/, ':$1:duet:'),
      invite.code.replace(/:\d+:/, ':65536:'), invite.code.slice(0, -1)]) {
      await panel.locator('#code').fill(code);
      assert(await panel.locator('#connect').isDisabled());
    }
    await pair(panel, invite);
    const duplicate = await icon();
    await duplicate.locator('#lang').selectOption('en');
    await duplicate.getByText('This tab already has a window').waitFor();
    assert(await duplicate.locator('#code').isHidden());
    await duplicate.close();
    assert.equal((await call('status')).origin, 'https://example.com');
    assert.equal((await call('close', { id: 'stale' })).state, 'connected');
    assert((await tool('chrome_read', {}, { root: 'elsewhere' })).error);
    async function approve(op, args, before, button = '#allow') {
      const answer = tool(op, args);
      await panel.locator('#review').waitFor();
      if (before) await before();
      await panel.locator(button).click();
      return answer;
    }
    const read = () => approve('chrome_read');
    assert((await call('status')).managed);
    for (const mode of ['auto', 'bypass', 'readonly', 'plan']) {
      const direct = await tool('chrome_read', {}, { mode });
      assert(direct.ok && await panel.locator('#review').isHidden(), mode);
      if (mode === 'readonly' || mode === 'plan')
        assert((await tool('chrome_click', { ref: direct.controls[1].ref }, { mode })).error);
    }
    const result = await read();
    assert.equal(result.origin, 'https://example.com');
    assert.match(result.text, /Mock order/);
    assert.doesNotMatch(JSON.stringify(result), /draft|secret|invisible|private/);
    assert.deepEqual(result.controls.map(x => x.action), ['fill', 'click']);
    const fill = { ref: result.controls[0].ref, text: 'Demo query' };
    assert((await tool('chrome_fill', fill, { readOnly: true })).error);
    assert((await tool('chrome_fill', fill, {}, { agent: 'claude' })).error);
    assert((await approve('chrome_fill', fill, async () => {
      assert.equal(await target.locator('#search').inputValue(), '');
      assert.equal(await panel.locator('#text').textContent(), fill.text);
    })).ok);
    assert.equal(await target.locator('#search').inputValue(), fill.text);
    assert((await tool('chrome_fill', fill)).error);
    const ref = async () => ({ ref: (await read()).controls.find(c => c.action === 'click').ref });
    assert((await approve('chrome_click', await ref(), null, '#reject')).error);
    assert.equal(await target.locator('#go').innerText(), 'Apply');
    assert((await approve('chrome_click', await ref(), () =>
      target.locator('#go').evaluate(b => { b.innerText = 'Changed'; }))).error);
    await panel.locator('#lang').selectOption('ko');
    assert((await approve('chrome_click', await ref())).ok);
    assert.equal(await target.locator('#go').innerText(), 'Done');
    const request = tool('chrome_read');
    await panel.locator('#review').waitFor();
    running = false;
    assert((await request).error);
    await panel.locator('#review').waitFor({ state: 'hidden' });
    running = true;
    await target.evaluate(() => history.pushState({}, '', '/other'));
    await panel.getByText('연결 종료', { exact: true }).waitFor();
    await disconnected();
    await panel.close();

    // Remember only the requested scope, including across disconnects. A
    // different host is not covered by an exact-site grant.
    const connect = async (url, fromRemote = false) => {
      await target.goto(url);
      const p = await openPanel();
      await pair(p, await call('pair', {}, fromRemote ? { 'x-fake-remote': '1' } : {}));
      return p;
    };
    const decide = async (p, button, who = agent) => {
      const reply = tool('chrome_read', {}, { mode: 'safe' }, who);
      await p.locator(button).click();
      return reply;
    };
    const close = async p => { await p.locator('#stop').click(); await disconnected(); await p.close(); };
    let p = await connect(sample);
    assert((await decide(p, '#turn')).ok);
    assert((await tool('chrome_read', {}, { mode: 'safe' })).ok);
    assert((await decide(p, '#reject', { agent: agent.agent })).error);
    await close(p);
    p = await connect(sample);
    assert((await decide(p, '#allowSite')).ok);
    await close(p);
    p = await connect(sample);
    const stored = await tool('chrome_read', {}, { mode: 'safe' });
    assert(stored.ok && await p.locator('#forgetSite').isVisible());
    assert((await tool('chrome_click', { ref: stored.controls[1].ref }, { mode: 'plan' })).error);
    await close(p);
    const other = 'https://other.example.com/mock';
    p = await connect(other);
    assert((await decide(p, '#reject')).error);
    await close(p);
    p = await connect(sample);
    await p.locator('#forgetSite').click();
    assert((await decide(p, '#always')).ok);
    await close(p);
    p = await connect(other, true);
    const anytime = await tool('chrome_read', {}, { mode: 'safe' });
    assert(anytime.ok);
    assert((await tool('chrome_fill', { ref: anytime.controls[0].ref, text: 'Hello' }, { mode: 'auto' })).ok);
    assert.equal(await target.locator('#search').inputValue(), 'Hello');
    await p.locator('#forgetAll').click();
    assert((await decide(p, '#reject')).error);
    const direct = await tool('chrome_read', {}, { mode: 'auto' });
    assert((await tool('chrome_click', { ref: direct.controls.find(c => c.action === 'click').ref }, { mode: 'bypass' })).ok);
    assert.equal(await target.locator('#go').innerText(), 'Done');
    const revoke = tool('chrome_read', {}, { mode: 'safe' });
    await p.locator('#review').waitFor();
    remote = false;
    pane.settingChanged();
    await disconnected();
    assert((await revoke).error);
    await p.getByText('Disconnected', { exact: true }).waitFor();
    await p.close();
    // In central mode the extension still speaks only to this PC's loopback
    // port. The full authenticated HTTP relay is covered in central-nas-test.
    const pc = { workerId: 'worker', hostname: 'Worker', protocol: 1 };
    const nas = createBrowserPane({
      stateDir: process.cwd(), bin: null, conversation: root => root === 'demo' && 'Demo conversation',
      cluster: { central: { standby: false }, token: 'demo', onlineWorkers: () => [pc] },
      isLocal: () => false, allowRemote: () => remote
    });
    const bridge = await require('../../src/cluster/worker-chrome').startChromeBridge({
      workerId: pc.workerId, api: async (route, body) => {
        assert.equal(route, '/api/cluster/chrome');
        return nas.chromeWorker(body);
      }
    });
    const listener = http.createServer((req, res) => nas.handle(req, res, new URL(req.url, 'http://localhost')));
    try {
      remote = true;
      nas.registerChrome(pc, bridge.registration);
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      const url = 'http://127.0.0.1:' + listener.address().port + '/api/browser/chrome-pair';
      const code = await (await fetch(url, { method: 'POST', headers: { 'X-Agent-Chat': '1' },
        body: JSON.stringify({ conv: 'demo', worker: pc.workerId }) })).json();
      await target.goto(sample);
      const win = await openPanel();
      await pair(win, code);
      const callWorker = (op, mode, args) => nas.tool(agent, { op, ...args }, { root: 'demo', running: () => true, mode });
      const data = await callWorker('chrome_read', 'plan');
      assert(data.ok);
      const ref = data.controls.find(c => c.action === 'click').ref;
      assert((await callWorker('chrome_click', 'readonly', { ref })).error);
      assert((await callWorker('chrome_click', 'auto', { ref })).ok);
      assert.equal(await target.locator('#go').innerText(), 'Done');
      const answer = callWorker('chrome_read', 'safe');
      await win.locator('#review').waitFor();
      remote = false;
      nas.settingChanged();
      assert((await answer).error);
      await win.getByText('Disconnected', { exact: true }).waitFor();
      await win.close();
    } finally {
      nas.close();
      bridge.close();
      listener.close();
    }
    // Pending clicks must never outlive the document or its review window.
    for (const end of ['reload', 'close panel', 'disconnect', 'close tab']) {
      await target.goto(sample);
      const p = await openPanel();
      await pair(p, await call('pair'));
      const reading = tool('chrome_read');
      await p.locator('#allow').click();
      const click = tool('chrome_click', { ref: (await reading).controls.find(c => c.action === 'click').ref });
      await p.locator('#review').waitFor();
      if (end === 'reload') await target.reload();
      if (end === 'close panel') await p.close();
      if (end === 'disconnect') await p.locator('#stop').click();
      if (end === 'close tab') await target.close();
      await disconnected();
      assert((await click).error);
      if (!target.isClosed()) assert.equal(await target.locator('#go').innerText(), 'Apply');
      if (!p.isClosed()) {
        await p.getByText('Disconnected', { exact: true }).waitFor();
        assert(await p.locator('#allow').isHidden());
        await p.close();
      }
    }
    assert.deepEqual(errors, []);
    console.log('PASS Chrome MV3, NAS worker, remote pairing, turn/site/global grants, revocation, auto/bypass, read-only, read, fill, click, denial, stale control, cancellation, navigation, reload and close');
  } finally {
    pane.close();
    server.close();
    await context.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
