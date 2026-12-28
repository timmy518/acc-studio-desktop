'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createConversationRoutes } = require('../src/server/conversation-routes');

function fixture() {
  const events = [], record = (name, value) => (...args) => { events.push([name, ...args]); return value; };
  const sessions = { links: { member01: 'root0001' }, settings: { parallel: 2 }, byFolder: {} };
  const AGENTS = ['claude', 'codex', 'antigravity'];
  const deps = {
    sessions, saveSessions: record('save'), rootOf: id => sessions.links[id] || id, broadcast: record('event'),
    findConversation: id => id === 'notfound' ? null : { root: id }, defaultCwd: () => 'work', skey: (a, cwd) => a + '|' + cwd,
    AGENTS, asAgent: a => AGENTS.includes(a) ? a : 'claude',
    json: (_, status, data) => ({ status, data }), readBody: r => { events.push(['read']); return r.body; },
    isLoopback: r => r.local, refreshCodexModels: record('catalog'), applySetting: record('settings', { ok: true }),
    setInstructions: record('instructions', { ok: true }), setConvFlags: record('flags', { ok: true }),
    setConvName: record('rename', { ok: true }), deleteConversation: record('delete', { status: 409, error: 'busy' }),
    openElsewhere: record('open', { ok: true }), mergeNote: record('note'), linkConversations: record('link', true),
    splitSends: record('split', [{ from: ['root0002', 'root0003'], into: 'root0001' }]),
  };
  async function call(name, body, local = true, method = body === undefined ? 'GET' : 'POST') {
    const req = { method, local, body: typeof body === 'string' ? body : JSON.stringify(body) };
    const url = { pathname: '/api/' + name };
    const handler = createConversationRoutes(deps).match(req, url);
    return handler ? handler(req, {}, url) : null;
  }
  return { call, deps, events, sessions, seen: name => events.filter(e => e[0] === name) };
}

test('instruction reads reach the status handler and malformed changes never reach a setter', async () => {
  const { call, events, deps } = fixture();
  assert.equal(await call('instructions'), null);
  assert.equal(await call('agent/settings', {}), null);
  for (const op of ['instructions', 'setting', 'name', 'flag', 'link', 'delete', 'reset', 'open']) {
    assert.equal((await call(op, '{')).status, 400);
  }
  assert.ok(events.every(e => e[0] === 'read'));
  deps.setInstructions = () => ({ error: 'invalid folder' });
  assert.equal((await call('instructions', {})).status, 400);
});

test('only the host can change remote terminal and browser access, even when turning it off', async () => {
  const { call, seen } = fixture();
  for (const prop of ['remoteTerminal', 'remoteBrowser']) {
    for (const value of [true, false]) {
      const body = { sidePane: { [prop]: value } };
      assert.equal((await call('setting', body, false)).status, 403);
      assert.equal((await call('setting', body)).status, 200);
    }
  }
  assert.equal(seen('settings').length, 4);
  assert.equal((await call('setting', { parallel: 2 }, false)).status, 200);
});

test('a conditional parallel change cannot overwrite a more recent setting', async () => {
  const { call, deps, seen, sessions } = fixture();
  deps.refreshCodexModels = async () => { sessions.settings.parallel = 1; };
  const change = { parallel: 'unlimited', ifParallel: 2 };
  assert.equal((await call('setting', { ...change, defaults: { codex: {} } })).status, 409);
  assert.equal(seen('settings').length, 0);
  assert.equal((await call('setting', { ...change, ifParallel: 1 })).status, 200);
  assert.equal(seen('settings').length, 1);
});

test('the Codex catalog refresh finishes before defaults are applied and errors pass through', async () => {
  const { call, deps, events } = fixture();
  deps.refreshCodexModels = async () => { await Promise.resolve(); events.push(['catalog']); };
  const body = { defaults: { codex: { model: 'm', effort: 'persistent' } } };
  assert.equal((await call('setting', body)).data.settings.parallel, 2);
  assert.deepEqual(events.map(e => e[0]), ['read', 'catalog', 'settings']);
  deps.applySetting = () => ({ error: 'not available' });
  assert.equal((await call('setting', body)).status, 400);
});

test('opening an app checks the device first and passes only a valid session ID to the launcher', async () => {
  const { call, events, seen } = fixture();
  assert.equal((await call('open', '{', false)).status, 403);
  assert.equal(events.length, 0);
  assert.equal((await call('open', { sessionId: 'short' })).status, 400);
  const sessionId = 'aabbccdd-0011-0022-0033-004455667788';
  await call('open', { agent: 'codex', sessionId, target: 'app' });
  await call('open', { sessionId, target: 'other' });
  assert.deepEqual(seen('open').map(e => e[1].target), ['app', 'terminal']);
  assert.equal(seen('open')[0][1].sessionId, sessionId);
});

test('naming, flags and deletion resolve the same root and preserve a deletion conflict', async () => {
  const { call, seen } = fixture();
  await call('name', { root: 'member01', name: 'example' });
  await call('flag', { root: 'member01', pinned: true });
  assert.equal((await call('delete', { root: 'y' })).status, 400);
  assert.equal((await call('delete', { root: 'member01' })).status, 409);
  for (const op of ['rename', 'flags', 'delete']) assert.deepEqual(seen(op).map(e => e[1]), ['root0001']);
});

test('unlinking saves the former root once and reconnecting checks that both conversations exist', async () => {
  const { call, events, seen } = fixture();
  const args = { session: 'member01' };
  assert.equal((await call('link', args)).data.changed, true);
  assert.deepEqual(events.map(e => e[0]), ['read', 'save', 'note', 'event']);
  assert.equal(seen('note')[0][1].was, 'root0001');
  assert.equal((await call('link', args)).data.changed, false);
  assert.equal((await call('link', { ...args, into: 'notfound' })).status, 404);
  assert.equal((await call('link', { ...args, into: 'root0002' })).data.root, 'root0002');
  assert.equal(seen('save').length, 1);
  assert.deepEqual(seen('link'), [['link', 'member01', 'root0002', 'link']]);
});

test('listing split groups makes no edits and merging broadcasts only once per request', async () => {
  const { call, seen, deps } = fixture();
  assert.equal((await call('split-sends')).data.batches.length, 1);
  assert.equal(seen('link').length, 0);
  assert.equal((await call('split-sends', {})).data.merged, 2);
  assert.equal(seen('link').length, 2);
  deps.linkConversations = () => false;
  assert.equal((await call('split-sends', {})).data.merged, 0);
  assert.deepEqual(seen('event'), [['event', 'conv.renamed', {}]]);
});

test('reset clears only the listed models in the requested folder', async () => {
  const { call, sessions, seen } = fixture();
  sessions.byFolder = { 'codex|work': 'a', 'claude|work': 'b', 'codex|other': 'c', 'antigravity|work': 'd' };
  await call('reset', { agents: ['codex', 'unknown', 'antigravity'] });
  assert.deepEqual(sessions.byFolder, { 'claude|work': 'b', 'codex|other': 'c' });
  await call('reset', { cwd: 'other', agent: 'codex' });
  assert.deepEqual(sessions.byFolder, { 'claude|work': 'b' });
  assert.deepEqual(sessions.links, { member01: 'root0001' });
  assert.equal(seen('save').length, 2);
  await call('reset', { cwd: 'other', agent: 'codex' });
  await call('reset', { agents: ['codex', 'codex', 'unknown'] });
  assert.equal(seen('save').length, 2, 'an empty reset does not rewrite the session file');
  assert.deepEqual(sessions.byFolder, { 'claude|work': 'b' });
});
