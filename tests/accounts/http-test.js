'use strict';
// A temporary PC running the real server and three fake CLI executables.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { startTestServer } = require('../shared-conversation/instance');
const root = path.resolve(__dirname, '../..');
const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'acc-ai-'));
const st = temp.path, cwd = path.join(st, 'work');
const port = 47927, base = 'http://127.0.0.1:' + port;
const overrides = ['CLAUDE_CODE_OAUTH_TOKEN', 'CODEX_ACCESS_TOKEN'];
const env = { ...Object.fromEntries(overrides.map(k => [k, 'inherited-test-value'])), SHARED_TEST_DIR: st, WORK_VERSIONS_DISABLE: '1', AGENTCHAT_LANG: 'ko',
  USERPROFILE: st, HOME: st, LOCALAPPDATA: st, CLAUDE_PROBE_START_MS: '600000', CLAUDE_UPDATE_START_MS: '600000' };
for (const k of ['PATH', 'PATHEXT', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k];
const config = { accounts: true, env: ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', ...overrides], prompts: true,
  delay: { claude: 380, codex: 270, antigravity: 150 }, ctxTokens: { claude: 70, codex: 110 },
  rateLimit: { rateLimitType: 'five_hour', utilization: 0.18 } };
const configure = () => fs.writeFileSync(path.join(st, 'fake.json'), JSON.stringify(config));
const read = name => fs.readFileSync(path.join(st, name), 'utf8');
const rows = name => read(name).trim().split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s));
let server, log = '';
async function until(fn, msg) {
  const start = Date.now();
  while (Date.now() - start < 18000) {
    const r = await fn();
    if (r) return r;
    if (server.exitCode != null) throw Error('Server stopped\n' + log);
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  throw Error('Timeout ' + msg + '\n' + log);
}
async function call(url, body, expected = 200, headers = {}) {
  const res = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: {
    'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...headers }, body: body && JSON.stringify(body) });
  const data = await res.text();
  assert.equal(res.status, expected, url + ' ' + data.slice(0, 280));
  assert.ok(!data.includes('NEVER-EMIT'));
  return JSON.parse(data);
}
const manage = (op, input = {}, code) => call('/api/ai-accounts', { op, ...input }, code);
const account = (data, agent, id = 'auto') => data.accounts.find(r => r.agent === agent && r.id === id);
async function begin() {
  server = startTestServer(path.join(root, 'src/server/live-view.js'), port, { cwd: root, env });
  server.stdout.on('data', d => { log += d; });
  server.stderr.on('data', d => { log += d; });
  await until(() => fetch(base + '/api/meta').then(r => r.ok, () => false), 'server start');
}
async function stop() {
  if (server && server.exitCode == null && !server.signalCode) {
    const closed = once(server, 'close');
    server.kill();
    await closed;
  }
}
async function auth(op, agent, id, signedIn) {
  await manage(op, { agent, id, confirm: true });
  return until(async () => {
    const r = account(await manage('list'), agent, id);
    return !r.pending && !r.checking && !r.error && r.signedIn === signedIn && r;
  }, op + ' ' + agent);
}
const select = (agent, id, root = '') => manage('select', { agent, id, root, confirm: true });
const send = (agent, text, sessionId) => call('/api/send', { agent, text, cwd, mode: 'readonly', resume: false, sessionId });
async function done(j) {
  return until(async () => {
    const r = await call('/api/job?id=' + j.jobId);
    if (r.status !== 'done') return;
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  }, 'completion');
}
const home = j => rows('fake-env.jsonl').find(r => r.job === j.jobId).env;

async function browserTest() {
  const { chromium } = require('playwright-core');
  const executablePath = process.env.CHROME_BIN || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'));
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const first = await send('codex', 'conversation for account choices');
    const conv = (await done(first)).root;
    const page = await browser.newPage({ viewport: { width: 1250, height: 850 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    let allow = true, confirms = 0;
    page.on('dialog', async dialog => {
      assert.equal(dialog.type(), 'confirm');
      confirms++;
      if (allow) await dialog.accept();
      else await dialog.dismiss();
    });
    page.setDefaultTimeout(15000);
    await page.goto(base + '/#c=' + encodeURIComponent(conv));
    const group = page.locator('.acct-group[data-agent=codex]');
    const defaults = group.locator('select[data-scope=default]');
    const override = group.locator('select[data-scope=conversation]');
    const alias = 'QA <b>1</b>';
    const row = group.locator('.acct-row').filter({ hasText: alias });
    const click = (where, name) => where.getByRole('button', { name, exact: true }).click();
    await page.locator('#toolsBtn').click();
    await page.locator('#accountsMenuBtn').click();
    await page.locator('#accountList:not([inert]) .acct-group[data-agent=antigravity] .acct-row').first().waitFor();
    assert.equal(confirms, 0);
    await page.keyboard.press('Escape');
    await page.locator('#accountsPanel').waitFor({ state: 'hidden' });
    await page.locator('#settingsBtn').click();
    await page.locator('#accountsBtn').click();
    await override.waitFor();
    await page.locator('#accountList:not([inert]) .acct-group[data-agent=codex] .acct-row').first().waitFor();
    await click(group, '＋ 계정 추가');
    await group.locator('form input').fill(alias);
    await click(group, '저장');
    await row.waitFor();
    assert.equal(await row.locator('.acct-head b b').count(), 0);
    await click(row, '로그인');
    await row.getByText('로그인됨', { exact: false }).first().waitFor();
    const id = (await manage('list')).accounts.find(r => r.alias === alias).id;
    allow = false;
    await override.selectOption(id);
    assert.equal(await override.inputValue(), '');
    allow = true;
    await override.selectOption(id);
    await row.locator('.acct-selected').waitFor();
    assert.equal(await defaults.inputValue(), 'auto');
    assert.equal((await manage('list', { root: conv })).choices.find(c => c.agent === 'codex').selected, id);
    const next = await send('codex', 'after confirmation', conv);
    await done(next);
    assert.equal(path.basename(home(next).CODEX_HOME), id);
    await page.setViewportSize({ width: 375, height: 760 });
    await override.selectOption('');
    await row.locator('.acct-selected').waitFor({ state: 'detached' });
    await defaults.selectOption(id);
    await row.locator('.acct-selected').waitFor();
    assert.equal(await override.inputValue(), '');
    assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await defaults.selectOption('auto');
    await row.locator('.acct-selected').waitFor({ state: 'detached' });
    await click(row, '로그아웃');
    await row.getByText('로그인 필요', { exact: true }).waitFor();
    assert.equal(confirms, 7);
    const agy = page.locator('.acct-group[data-agent=antigravity]');
    const current = agy.locator(':scope > .acct-row');
    const saved = agy.locator('.acct-saved .acct-row');
    await click(current, '현재 계정 저장');
    await current.locator('form input').fill('First');
    await click(current, '저장');
    await current.getByText('First', { exact: true }).waitFor();
    allow = false;
    await click(current, '다른 계정으로 로그인');
    assert.equal((await manage('list')).accounts.find(r => r.agent === 'antigravity').pending, '');
    allow = true;
    await click(current, '다른 계정으로 로그인');
    await current.getByText(/second@/).waitFor();
    await click(current, '현재 계정 저장');
    await current.locator('form input').fill('Second');
    await click(current, '저장');
    await current.getByText('Second', { exact: true }).waitFor();
    await click(saved, '이 계정으로 전환');
    await current.getByText(/다른 계정으로 로그인해 요청을 중지/).waitFor();
    assert.equal(await current.locator('.acct-selected').count(), 0);
    await click(current, '현재 계정 사용');
    await current.locator('.acct-selected').waitFor();
    config.agyLogin = 'first'; configure();
    await click(saved, '이 계정으로 전환');
    await current.getByText(/first@/).waitFor();
    await current.getByText('First', { exact: true }).waitFor();
    assert.ok(await agy.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await click(saved, '별칭 변경');
    await saved.locator('form input').fill('Renamed');
    await click(saved, '저장');
    await saved.getByText('Renamed', { exact: true }).waitFor();
    await click(saved, '목록에서 삭제');
    await saved.waitFor({ state: 'detached' });
    assert.equal(await current.locator('.acct-selected').count(), 1);
    console.log('PASS Antigravity account list, cancel before logout, Google mismatch, accept, switch, rename and forget on mobile');
    assert.deepEqual(errors, []);
    console.log('PASS account settings on desktop and mobile, confirmation, safe alias, chat and default selection, login and logout');
  } finally { await browser.close(); }
}

async function main() {
  fs.mkdirSync(cwd); fs.mkdirSync(path.join(st, 'state'));
  fs.writeFileSync(path.join(st, 'state/webchat-sessions.json'), JSON.stringify({ byFolder: {},
    settings: { autoName: false, parallel: 1, snapshots: false, codexRunner: 'appserver' } }));
  configure();
  await begin();
  if (process.argv.includes('--browser')) return browserTest();
  const initial = await manage('status');
  assert.equal(initial.accounts.length, 3);
  assert.ok(initial.accounts.every(r => r.signedIn));
  assert.equal(account(initial, 'codex').windows.five_hour.pct, 61);
  await call('/api/ai-accounts', { op: 'add', alias: 'test', agent: 'claude' }, 403, { 'X-Agent-Chat': '0' });
  await manage('add', { agent: 'antigravity', alias: 'test' }, 409);
  await manage('login', { agent: 'codex', id: '../outside', confirm: true }, 409);
  for (const agent of ['claude', 'codex']) {
    const data = await manage('add', { agent, alias: 'Work' });
    const id = data.accounts.find(r => r.agent === agent && r.alias === 'Work').id;
    assert.match(id, /^[a-f0-9-]{36}$/);
    await manage('add', { agent, alias: 'work' }, 409);
    await manage('select', { agent, id, confirm: true }, 409);
    await auth('login', agent, id, true);
    await manage('rename', { agent, id, alias: 'Work 2' });
    const first = await send(agent, 'first default');
    const queued = await send(agent, 'queued before switch');
    assert.equal(queued.status, 'queued');
    await select(agent, id);
    const conv = (await done(first)).root;
    await done(queued);
    const key = agent === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
    assert.equal(home(first)[key], null); assert.equal(home(queued)[key], null);
    const changed = await send(agent, 'continue in alternate', conv);
    await manage('logout', { agent, id, confirm: true }, 409);
    await select(agent, 'auto');
    const result = await done(changed);
    assert.equal(result.root, conv);
    assert.equal(path.basename(home(changed)[key]), id);
    for (const name of overrides) {
      assert.equal(home(first)[name], 'inherited-test-value');
      assert.equal(home(changed)[name], null);
    }
    const messages = text => rows('handoff.jsonl').filter(r => r.summary === text && r.agent === agent);
    const newSession = messages('continue in alternate');
    assert.equal(newSession.length, 1);
    const sid = newSession[0].session_id;
    assert.notEqual(sid, conv);
    assert.ok(rows('fake-prompts.jsonl').some(r => r.job === changed.jobId && r.prompt.includes('first default')));
    await select(agent, id, conv);
    const same = await send(agent, 'same login', conv);
    await done(same);
    assert.equal(messages('same login')[0].session_id, sid);
    const back = await send(agent, 'default in another chat');
    await done(back);
    assert.equal(home(back)[key], null);
    const view = await manage('list', { root: conv });
    assert.equal(view.choices.find(r => r.agent === agent).override, id);
    const row = account(view, agent, id);
    assert.ok(row.usage?.rows >= 2, JSON.stringify(row));
    assert.equal(row.windows.five_hour.pct, agent === 'claude' ? 18 : 24);
    if (agent === 'codex') {
      assert.equal(account(view, agent).windows.five_hour.pct, 61);
      const report = await call('/api/usage?days=1', null, 200, { 'X-ACC-Conversation': conv });
      assert.equal(report.limits.codex.windows.five_hour.pct, 24);
    }
    await stop(); await begin();
    await call('/api/setting', { parallel: 2 });
    const originalDelay = config.delay[agent];
    config.delay[agent] = 1600; configure();
    const again = await send(agent, 'after restart', conv);
    const parallel = await send(agent, 'simultaneous default');
    const busy = await manage('list');
    assert.equal(account(busy, agent, id).running, 1);
    assert.equal(account(busy, agent).running, 1);
    assert.equal(again.status, 'running');
    assert.equal(parallel.status, 'running');
    await Promise.all([done(again), done(parallel)]);
    assert.equal(home(parallel)[key], null);
    config.delay[agent] = originalDelay; configure();
    await call('/api/setting', { parallel: 1 });
    assert.equal(path.basename(home(again)[key]), id);
    assert.equal(messages('after restart')[0].session_id, sid);
    await select(agent, '', conv);
    const auto = await send(agent, 'back to default', conv);
    await done(auto);
    assert.equal(home(auto)[key], null);
    assert.notEqual(messages('back to default')[0].session_id, sid);
    await auth('logout', agent, id, false);
    console.log('PASS', agent, 'login, queue, switching, history, accounting, simultaneous profiles after restart and logout');
  }
  const agy = { agent: 'antigravity', id: 'auto' };
  const current = async () => account(await manage('list'), agy.agent);
  const remember = async alias => account(await manage('remember', {
    ...agy, alias, generation: (await current()).shared.generation,
  }), agy.agent);
  const first = await remember('First');
  const target = first.shared.active;
  const change = async () => {
    await manage('change', { ...agy, target, confirm: true });
    return until(async () => {
      const row = await current();
      return !row.pending && !row.checking && row;
    }, 'targeted login');
  };
  const initialJob = await send(agy.agent, 'first sign-in');
  await manage('change', { ...agy, confirm: true }, 409);
  const conversation = (await done(initialJob)).root;
  await auth('change', agy.agent, agy.id, true);
  await manage('remember', { ...agy, generation: first.shared.generation, alias: 'Stale' }, 409);
  const second = await remember('Second');
  assert.notEqual(second.shared.active, target);
  const next = await send(agy.agent, 'second sign-in', conversation);
  assert.equal((await done(next)).root, conversation);
  const agyRecords = rows('handoff.jsonl').filter(r => r.agent === agy.agent && r.role === 'user');
  assert.equal(agyRecords.length, 2);
  assert.notEqual(agyRecords[0].session_id, agyRecords[1].session_id);
  assert.ok((await current()).shared.saved.every(r => r.usage?.rows === 1));
  assert.ok((await change()).shared.blocked);
  await stop(); await begin();
  assert.ok((await current()).shared.blocked);
  const wrong = await send(agy.agent, 'never dispatch', conversation);
  const rejected = await call('/api/job?id=' + wrong.jobId);
  assert.equal(rejected.ok, false);
  assert.ok(!read('handoff.jsonl').includes('never dispatch'));
  config.agyLogin = 'first'; configure();
  const restored = await change();
  assert.equal(restored.shared.active, target);
  assert.equal(restored.shared.blocked, false);
  assert.equal(restored.usage.rows, 1);
  const catalogue = read('.acc-studio/cli-accounts/profiles.json');
  for (const value of [catalogue, read('state/usage.jsonl'), log]) assert.ok(!value.includes('@local.test'));
  console.log('PASS Antigravity verifies the requested identity, blocks mismatches across restart, and restores usage without resuming another login');
  await auth('logout', 'antigravity', 'auto', false);
  config.signInDelay = 6000; configure();
  await manage('login', { agent: 'antigravity', id: 'auto', confirm: true });
  await manage('cancel', { agent: 'antigravity', id: 'auto', confirm: true });
  await until(async () => {
    const r = account(await manage('list'), 'antigravity');
    return !r.pending && !r.checking && !r.signedIn && r.error;
  }, 'cancel sign-in');
  assert.ok(!log.includes('NEVER-EMIT') && !read('state/usage.jsonl').includes('NEVER-EMIT'));
  console.log('PASS Antigravity shared login and cancellation');
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => {
  await stop(); temp.remove();
});
