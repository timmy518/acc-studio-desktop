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
  // Chrome's native site-permission prompt isn't available headlessly.
  // Pregrant only our loopback and simulated laptop origins in the test copy.
  const fs = require('node:fs');
  const ext = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'acc-ext-'));
  fs.cpSync(path.resolve(__dirname, '../../chrome-extension'), ext, { recursive: true });
  const manifest = require(path.join(ext, 'manifest.json'));
  manifest.host_permissions = ['http://127.0.0.1/*', 'https://acc.example.com/*'];
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));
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
  const login = { key: {}, valid: () => true };
  const remoteUrl = 'https://acc.example.com';
  let authorized = false, securePosts = 0;
  const remoteLogin = { key: {}, valid: () => authorized };
  const pane = createBrowserPane({
    stateDir: process.cwd(), bin: { name: 'Chrome' }, conversation: root => root === 'second' ? 'Second conversation' : root === 'demo' && 'Demo conversation',
    chromeLogin: req => req.headers.origin === remoteUrl ? remoteLogin : login, allowRemote: () => remote, isLocal: req => !req.headers['x-fake-remote']
  });
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><html data-acc-chrome="v1" data-acc-conversation="demo" data-acc-title="Demo"><body>ACC</body></html>');
    }
    pane.handle(req, res, new URL(req.url, 'http://localhost'));
  });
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
    const accUrl = 'http://127.0.0.1:' + server.address().port;
    await context.route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith(remoteUrl + '/')) {
        const request = route.request();
        const headers = await request.allHeaders();
        if (new URL(url).pathname === '/') return route.fulfill({ contentType: 'text/html',
          body: '<!doctype html><html data-acc-chrome="v1" data-acc-conversation="demo" data-acc-title="Laptop"><body>Remote ACC</body></html>' });
        if (!url.startsWith(remoteUrl + '/api/browser/') || !authorized || headers.cookie !== 'agentchat=fixture') {
          return route.fulfill({ status: 401, json: { error: 'Sign in' } });
        }
        if (request.method() === 'POST') {
          assert.equal(headers.origin, remoteUrl);
          assert.equal(headers['x-agent-chat'], '1');
          securePosts++;
        }
        // Proxy only the test ACC hostname to our disposable server.
        const r = await fetch(accUrl + new URL(url).pathname, {
          method: request.method(), body: request.postData() || undefined,
          headers: { 'X-Fake-Remote': '1', 'X-Agent-Chat': headers['x-agent-chat'] || '',
            Origin: headers.origin || '', 'Sec-Fetch-Site': 'same-origin' }
        });
        return route.fulfill({ status: r.status, json: await r.json() });
      }
      if (url === sample || url === 'https://other.example.com/mock') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.startsWith('chrome-extension://') || url.startsWith(accUrl + '/')) return route.continue();
      return route.abort();
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const {toolbar,until}=require('./toolbar');
    const target=context.pages()[0];
    await target.goto(sample);
    const icon=(page=target)=>toolbar(context,worker,page);
    const badge=()=>worker.evaluate(()=>chrome.action.getBadgeText({}));
    async function openPanel() {
      const p = await icon();
      await p.locator('#lang').selectOption('en');
      await p.locator('#code').waitFor();
      return p;
    }
    async function pair(p, invitation) {
      await p.locator('#code').fill(invitation.code);
      await p.locator('#connect').click();
      await p.waitTitle('Connected');
      assert.equal(await p.locator('#code').inputValue(), '');
    }
    async function disconnected() {
      const until = Date.now() + 5000;
      while ((await call('status')).state !== 'idle') {
        assert(Date.now() < until, 'Chrome connection was not revoked');
        await delay(25);
      }
    }
    let panel = await openPanel();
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
    // Upgrade from a panel version that used extension-page localStorage.
    const oldSite = "acc.tab.allow.https://example.com";
    await panel.evaluate(k=>localStorage.setItem(k, "1"),oldSite);
    await panel.close();
    assert.equal(await badge(),'ON');
    panel=await icon();
    await panel.locator('#lang').selectOption('en');
    await panel.waitTitle('Connected');
    await panel.locator('#forgetSite').waitFor();
    assert.equal(await panel.evaluate(k=>localStorage.getItem(k),oldSite),null);
    assert.equal(await panel.evaluate(async k=>(await chrome.storage.local.get(k))[k],oldSite),'1');
    await panel.click('#forgetSite');
    await until(()=>panel.evaluate(async k=>!(await chrome.storage.local.get(k))[k],oldSite),'revoke migrated site permission');
    assert(await panel.locator('#code').isHidden());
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
    await panel.waitTitle('연결 종료');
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
    await p.waitTitle('Disconnected');
    await p.close();
    // Two simultaneous links share one badge. Opening ON in a different
    // tab only displays status. Attaching that tab needs an explicit choice.
    await target.goto(sample);
    p=await openPanel();
    await pair(p,await call('pair'));
    await p.close();
    const sibling=await context.newPage();
    await sibling.goto(other);
    const otherPanel=await icon(sibling);
    assert.equal(await otherPanel.innerText('#site'),'https://example.com');
    assert.equal((await call('status',{conv:'second'})).state,'idle');
    await otherPanel.locator('#sessions').selectOption('current');
    await otherPanel.locator('#lang').selectOption('en');
    await otherPanel.waitForSelector('#code');
    await pair(otherPanel,await call('pair',{conv:'second'}));
    await otherPanel.close();
    await delay(32500);
    assert.equal((await call('status')).state,'connected');
    assert.equal((await call('status',{conv:'second'})).state,'connected');
    const firstRead=tool('chrome_read'),secondRead=tool('chrome_read',{},{root:'second'});
    await until(async()=>await badge()==='2','both pending reviews');
    const approvals=await icon(sibling);
    await approvals.waitForSelector('#review');
    assert.equal(await approvals.innerText('#site'),'https://example.com');
    const stale=await approvals.evaluate(()=>({id:model.id,reviewId:model.data.reviewId}));
    await approvals.click('#reject');
    assert((await firstRead).error);
    await until(async()=>await badge()==='1','one pending review left');
    const remaining=await approvals.evaluate(()=>model.list.find(x=>x.review && x.id!==model.id)?.id);
    assert(remaining);
    await approvals.locator('#sessions').selectOption(remaining);
    await approvals.waitForSelector('#review');
    assert.equal(await approvals.innerText('#site'),'https://other.example.com');
    await approvals.evaluate(old=>port.postMessage({type:'allow',...old}),stale);
    await delay(150);
    assert.equal(await badge(),'1');
    await approvals.click('#allow');
    assert.equal((await secondRead).origin,'https://other.example.com');
    await approvals.click('#stop');
    await approvals.close();
    await sibling.close();
    const cleanup=await icon();
    await cleanup.click('#stop');
    await cleanup.close();
    await disconnected();
    console.log('PASS quiet background links, explicit tab selection, concurrent reviews, badge count and stale decision');
    // The only persistent host permission is picked from the current ACC
    // page. Test in an empty profile, without a password or a real account.
    const acc = await context.newPage();
    await acc.goto(accUrl + '/');
    const settings = await icon(acc);
    await settings.locator('#lang').selectOption('en');
    // Simulate a site grant left behind after the host was revoked in Chrome.
    await settings.evaluate(s => chrome.storage.local.set({['acc.tab.allow.'+s+'/*']:'1'}),accUrl);
    await settings.locator('#enable').click();
    await settings.waitTitle('Auto-connect is on');
    assert.equal(await settings.evaluate(() => localStorage.length), 0);
    await acc.locator('html[data-acc-ready="v1"]').waitFor({ state: 'attached' });
    await settings.close();
    await target.goto(sample);
    async function autoPanel() {
      const page = await icon();
      await page.locator('#lang').selectOption('en');
      await page.waitTitle('Connected');
      assert(await page.locator('#code').isHidden());
      assert.equal((await call('status')).account, true);
      return page;
    }
    p = await autoPanel();
    assert.deepEqual(await p.evaluate(async () => Object.values(await chrome.storage.local.get(null))), [accUrl]);
    const accountRead = await tool('chrome_read', {}, { mode: 'auto' });
    assert.equal(accountRead.origin, 'https://example.com');
    assert.match(accountRead.text, /Mock order/);
    const ask = tool('chrome_click', { ref: accountRead.controls[1].ref });
    await p.locator('#review').waitFor();
    await acc.evaluate(() => { document.documentElement.dataset.accConversation = 'elsewhere'; });
    await disconnected();
    assert((await ask).error);
    assert.equal(await target.locator('#go').innerText(), 'Apply');
    await p.close();
    await acc.reload();
    await acc.locator('html[data-acc-ready="v1"]').waitFor({ state: 'attached' });
    const another = await context.newPage();
    await another.goto(accUrl + '/#second');
    await another.evaluate(() => { document.documentElement.dataset.accConversation = 'second'; });
    p = await icon();
    await p.locator('#choices button').waitFor();
    assert.equal(await p.locator('#choices button').count(), 2);
    assert.equal((await call('status')).state, 'idle');
    await p.evaluate(()=>[...document.querySelectorAll('#choices button')].find(b=>/demo$/.test(b.textContent)).click());
    await p.locator('#lang').selectOption('en');
    await p.waitTitle('Connected');
    assert((await decide(p, '#allowSite')).ok);
    await another.close();
    await acc.close();
    await disconnected();
    await p.close();
    p = await icon();
    await p.locator('#retry').waitFor();
    await p.close();
    assert.equal((await call('status')).state, 'idle');
    const again = await context.newPage();
    await again.goto(accUrl + '/');
    p=await icon();
    await p.locator('#lang').selectOption('en');
    await p.waitTitle('Connected');
    assert((await tool('chrome_read', {}, { mode: 'safe' })).ok);
    await p.close();
    const reset = await icon(again);
    await reset.locator('#forget').click();
    await disconnected();
    await until(()=>reset.evaluate(async()=>Object.keys(await chrome.storage.local.get(null)).length===0),'revoke grants');
    assert.equal(await reset.evaluate(() => localStorage.length), 0);
    assert.deepEqual(await reset.evaluate(() => chrome.storage.local.get(null)), {});
    await again.locator('html[data-acc-ready]').waitFor({ state: 'detached' });
    await reset.close();
    await again.close();
    console.log('PASS signed-in ACC pairing, choice, no code, scoped permissions, conversation change, missing tab and forget');
    // A laptop visits a simulated HTTPS ACC origin with an HttpOnly
    // session. Both the remote opt-in and the current sign-in are required.
    const laptop = await context.newPage();
    await laptop.goto(remoteUrl + '/');
    async function settingsForLaptop() {
      const card = await icon(laptop);
      await card.locator('#lang').selectOption('en');
      return card;
    }
    const denied = await settingsForLaptop();
    await denied.waitTitle('Check your ACC login');
    assert(await denied.locator('#enable').isHidden());
    await denied.close();
    await context.addCookies([{ url: remoteUrl + '/', name: 'agentchat', value: 'fixture', httpOnly: true, secure: true }]);
    authorized = true;
    const viewOnly = await settingsForLaptop();
    await viewOnly.waitTitle('Check your ACC login');
    await viewOnly.close();
    remote = true;
    const enable = await settingsForLaptop();
    await enable.locator('#enable').click();
    await enable.waitTitle('Auto-connect is on');
    await enable.close();
    p = await autoPanel();
    assert.deepEqual(await p.evaluate(async () => Object.values(await chrome.storage.local.get(null))), [remoteUrl]);
    assert.equal(await p.locator('#accountSource').textContent(), 'ACC · ' + remoteUrl);
    assert.equal(await laptop.evaluate(() => document.cookie), '');
    assert((await tool('chrome_read', {}, { mode: 'readonly' })).ok);
    const pendingRead = tool('chrome_read', {}, { mode: 'safe' });
    await p.locator('#review').waitFor();
    authorized = false;
    await p.locator('#allow').click();
    await p.waitTitle('Disconnected');
    assert((await pendingRead).error);
    await disconnected();
    assert(securePosts >= 4);
    await p.close();
    await laptop.close();
    const forget = await icon();
    await forget.locator('#retry').waitFor();
    await forget.locator('#forget').click();
    await until(()=>forget.evaluate(async()=>!(await chrome.storage.local.get('acc.profile.origin.v1'))['acc.profile.origin.v1']),'forget remote address');
    await forget.close();
    console.log('PASS migration from older extension storage, revocation and forget with no open ACC tab');
    remote = false;
    console.log('PASS HTTPS device: login, opt-in, HttpOnly session, approval, rejection after session revocation');
    // Pending clicks survive a hidden view, never a disconnected link or a new document.
    for (const end of ['reload', 'close panel', 'disconnect', 'close tab']) {
      console.log('Checking pending request on '+end);
      await target.goto(sample);
      const p = await openPanel();
      await pair(p, await call('pair'));
      const reading = tool('chrome_read');
      await p.locator('#allow').click();
      const click = tool('chrome_click', { ref: (await reading).controls.find(c => c.action === 'click').ref });
      await p.locator('#review').waitFor();
      if (end === 'reload') await target.reload();
      if (end === 'close panel') {
        await p.close();
        assert.equal(await badge(),'1');
        const unrelated=await context.newPage();
        await unrelated.goto('https://other.example.com/mock');
        const reopened=await icon(unrelated);
        await reopened.waitForSelector('#review');
        assert.equal(await reopened.innerText('#site'),'https://example.com');
        assert.equal(await target.innerText('#go'),'Apply');
        await reopened.click('#reject');
        await until(async()=>await badge()==='ON','review badge cleared');
        assert.equal((await call('status')).state,'connected');
        await reopened.click('#stop');
        await reopened.close();
        await unrelated.close();
      }
      if (end === 'disconnect') await p.locator('#stop').click();
      if (end === 'close tab') await target.close();
      await disconnected();
      assert((await click).error);
      if (!target.isClosed()) assert.equal(await target.locator('#go').innerText(), 'Apply');
      if (end==='reload') {
        await p.close();
      } else if (!p.isClosed() && end!=='close tab') {
        await p.waitTitle('Disconnected');
        assert(await p.locator('#allow').isHidden());
        await p.close();
      }
    }
    await until(async()=>await badge()==='','clear disconnected badge');
    assert.deepEqual(errors, []);
    console.log('PASS Chrome MV3, remote pairing, turn/site/global grants, revocation, auto/bypass, read-only, read, fill, click, denial, stale control, cancellation, navigation, reload and close');
  } finally {
    pane.close();
    server.close();
    await context.close();
    fs.rmSync(ext, { recursive: true, force: true });
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
