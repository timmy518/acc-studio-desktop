'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { WebSocket } = require('ws');
const { createChromeTabs } = require('../src/server/chrome-tab');
const { findBrowser } = require('../src/server/browser-pane');
const manifest = require('../chrome-extension/manifest.json');

const origin = 'chrome-extension://' + 'b'.repeat(32);
const conv = 'first';
const ctx = { root: conv, running: () => true };
const user = { agent: 'codex' };
async function setup(t, opts) {
  const service = createChromeTabs({ conversation: id => id === conv && 'Demo', ...opts });
  t.after(() => service.close());
  const open = () => service.route('chrome-pair', { conv }, opts?.remote);
  const status = () => service.route('chrome-status', { conv });
  const invite = await open();
  const [, port, token] = invite.code.split(':');
  const connect = (source = origin) => new WebSocket('ws://127.0.0.1:' + port + '/tab', { origin: source });
  const pair = async (patch = {}) => {
    const ws = connect();
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'hello', origin: 'https://example.com', token, ...patch }));
    return ws;
  };
  return { service, invite, open, status, connect, pair };
}
const receive = async ws => JSON.parse((await once(ws, 'message', { signal: AbortSignal.timeout(3000) }))[0]);

test('Chrome is selected explicitly, the extension has no standing site or cookie access', () => {
  assert.equal(findBrowser({ AGENTCHAT_BROWSER: 'off' }), null);
  assert.equal(findBrowser({ AGENTCHAT_BROWSER_BIN: 'nonexistent-browser-for-test' }), null);
  assert.notEqual(findBrowser({})?.name, 'Edge');
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*']);
  assert.match(manifest.content_security_policy.extension_pages, /connect-src ws:\/\/127\.0\.0\.1:\*;/);
  for (const key of ['host_permissions', 'content_scripts', 'externally_connectable','web_accessible_resources']) assert(!(key in manifest));
});
test('single-use invites reject ordinary web pages, invalid codes and private origins', async t => {
  const { service, open, pair, status, invite, connect } = await setup(t);
  assert.equal((await status()).code, undefined);
  assert.equal((await service.route('chrome-status', { conv: 'other' })).state, 'idle');
  await assert.rejects(open());
  await once(connect('https://example.com'), 'error');
  for (const patch of [{ token: 'invalid' }, { origin: 'http://example.com' }, { origin: 'https://127.0.0.1' },
    { origin: 'https://machine.local' }, { origin: 'https://example.com/private' }]) {
    await once(await pair(patch), 'close');
    assert.equal((await status()).state, 'waiting');
  }
  const ws = await pair();
  const legacy = await receive(ws);
  assert.equal(legacy.type, 'paired');
  assert.equal(legacy.permissions, undefined);
  await once(connect(), 'error');
  const state = await status();
  assert.equal(state.state, 'connected');
  assert.equal(state.origin, 'https://example.com');
  assert.equal((await service.route('chrome-close', { conv, id: 'stale' })).state, 'connected');
  assert.equal((await service.route('chrome-close', { conv, id: invite.id })).state, 'idle');
});
test('expired and replaced connections cannot accept old invitations', async t => {
  const { service, status, open, invite } = await setup(t, { ttl: 90 });
  await delay(140);
  assert.equal((await status()).state, 'idle');
  const second = await open();
  assert.notEqual(second.code, invite.code);
  assert.equal((await service.route('chrome-close', { conv, id: invite.id })).id, second.id);
});
test('only approved controls from this conversation and turn are valid, and only once', async t => {
  const { service, pair } = await setup(t);
  const ws = await pair();
  await receive(ws);
  const tool = (b, extra = {}, me = user) => service.tool(me, b, { ...ctx, ...extra });
  const read = { op: 'chrome_read' };
  assert((await tool(read, { root: 'other' })).error);
  const pending = tool(read);
  const task = await receive(ws);
  assert((await tool(read)).error);
  const ref = randomUUID();
  ws.send(JSON.stringify({ type: 'result', id: randomUUID(), text: 'stale', controls: [] }));
  ws.send(JSON.stringify({ type: 'result', id: task.id, text: 'OK', controls: [{ ref, label: 'Next', action: 'click', other: 'ignored' }] }));
  const result = await pending;
  assert.equal(result.text, 'OK');
  assert.equal(result.controls[0].other, undefined);
  const click = { op: 'chrome_click', ref };
  assert((await tool(click, { readOnly: true })).error);
  assert((await tool(click, {}, { agent: 'codex' })).error);
  assert((await tool({ op: 'chrome_fill', ref, text: 'x' })).error);
  const action = tool(click);
  const { id } = await receive(ws);
  ws.send(JSON.stringify({ type: 'error', id }));
  assert((await action).error);
  assert((await tool(click)).error);
  const latest = tool(read);
  await receive(ws);
  ws.close();
  assert((await latest).error);
});
test('a connected tab expires even if the extension window stays open', async t => {
  const { status, pair } = await setup(t, { lifetime: 150 });
  const ws = await pair();
  await receive(ws);
  await once(ws, 'close', { signal: AbortSignal.timeout(3000) });
  assert.equal((await status()).state, 'idle');
});

test('remote revocation invalidates outstanding invitations but leaves local connections alone', async t => {
  const local = await setup(t);
  const ws = await local.pair();
  await receive(ws);
  local.service.closeRemote();
  assert.equal((await local.status()).state, 'connected');
  const remote = await setup(t, { remote: true });
  remote.service.closeRemote();
  assert.equal((await remote.status()).state, 'idle');
  await once(remote.connect(), 'error');
});
test('permission mode comes from the live turn and changes immediately on the same connection', async t => {
  const { service, pair, status } = await setup(t, { remote: true });
  const ws = await pair({ permissions: 'acc-v1' });
  assert.equal((await receive(ws)).permissions, 'acc-v1');
  assert.equal((await status()).managed, true);
  let handle;
  async function run(mode, expected, me = user, readOnly = false) {
    const pending = service.tool(me, { op: 'chrome_read', turn: 'fake', access: 'control', mode: 'bypass' }, { ...ctx, mode, readOnly });
    const msg = await receive(ws);
    assert.equal(msg.access, expected);
    assert.notEqual(msg.turn, 'fake');
    handle ||= msg.turn;
    assert.equal(msg.turn === handle, me === user);
    ws.send(JSON.stringify({ type: 'result', id: msg.id, text: 'OK', controls: [] }));
    assert((await pending).ok);
  }
  await run('safe', 'ask');
  await run('auto', 'control');
  await run('bypass', 'control');
  await run('bypass', 'read', user, true);
  await run('plan', 'read');
  await run('readonly', 'read');
  await run('unknown', 'ask', { agent: 'codex' });
  const pending = service.tool(user, { op: 'chrome_read' }, { ...ctx, mode: 'safe' });
  await receive(ws);
  service.closeRemote();
  assert((await pending).error);
  assert.equal((await status()).state, 'idle');
});

test('an ACC login binds the channel, handles and actions to one session, conversation and live turn', async t => {
  const service = createChromeTabs({ conversation: id => id === conv && 'Demo' });
  t.after(() => service.close());
  let active = true;
  const login = { key: {}, valid: () => active };
  const account = (action, body = {}, owner = login, remote = true) =>
    service.route('chrome-account', { conv, action, ...body }, remote, owner);
  const target = { origin: 'https://example.com' };
  for (const patch of [{ conv: '*' }, { conv: 'other' }, { origin: 'https://example.com/path' }, { origin: 'http://example.com' }])
    assert.equal((await account('open', { ...target, ...patch })).status, 403);
  assert.equal((await account('open', target, null)).status, 403);
  const { connection, message } = await account('open', target);
  assert.equal(message.permissions, 'acc-v1');
  assert.equal((await account('open', target)).status, 409);
  const status = await service.route('chrome-status', { conv });
  assert(status.account && status.managed && !JSON.stringify(status).includes(connection));
  for (const action of ['poll', 'reply', 'close', 'verify']) {
    assert.equal((await account(action, { connection }, { key: {}, valid: login.valid })).status, 403);
    assert.equal((await account(action, { connection }, login, false)).status, 403);
    assert.equal((await account(action, { connection: status.id })).status, 403);
  }
  const req = service.tool(user, { op: 'chrome_read', access: 'control' }, { ...ctx, mode: 'plan' });
  const task = (await account('poll', { connection })).message;
  assert.equal(task.access, 'read');
  assert.equal((await account('verify', { connection, id: randomUUID() })).verified, false);
  assert.equal((await account('verify', { connection, id: task.id })).verified, true);
  const ref = randomUUID();
  await account('reply', { connection, message: { type: 'result', id: task.id, text: 'Test',
    controls: [{ action: 'click', ref, label: 'Next' }] } });
  assert.equal((await req).text, 'Test');
  assert.equal((await account('verify', { connection, id: task.id })).verified, false);
  assert((await service.tool(user, { op: 'chrome_click', ref }, { ...ctx, readOnly: true })).error);
  const click = service.tool(user, { op: 'chrome_click', ref }, { ...ctx, mode: 'safe' });
  const request = (await account('poll', { connection })).message;
  assert.equal(request.access, 'ask');
  const pull = account('poll', { connection });
  active = false;
  assert.equal((await account('verify', { connection, id: request.id })).status, 403);
  assert.equal((await service.route('chrome-status', { conv })).state, 'idle');
  assert((await pull).closed && (await click).error);
  active = true;
  const next = await account('open', target);
  assert.notEqual(next.connection, connection);
  assert.equal((await account('poll', { connection })).status, 403);
  assert((await service.tool(user, { op: 'chrome_click', ref }, ctx)).error);
  service.closeRemote();
  assert.equal((await service.route('chrome-status', { conv })).state, 'idle');
});

test('an undelivered Chrome action is discarded when the turn ends, with no replay', async t => {
  const service = createChromeTabs({ conversation: () => 'Demo' });
  t.after(() => service.close());
  const owner = { key: {}, valid: () => true };
  const call = body => service.route('chrome-account', { conv, ...body }, false, owner);
  const { connection } = await call({ action: 'open', origin: 'https://example.com' });
  let running = true;
  const past = service.tool(user, { op: 'chrome_read' }, { ...ctx, running: () => running, mode: 'auto' });
  running = false;
  assert((await past).error);
  const current = service.tool(user, { op: 'chrome_read' }, { ...ctx, mode: 'safe' });
  const request = (await call({ action: 'poll', connection })).message;
  assert.equal(request.access, 'ask');
  const poll = call({ action: 'poll', connection });
  assert((await call({ action: 'poll', connection })).closed);
  assert((await poll).closed && (await current).error);
});
