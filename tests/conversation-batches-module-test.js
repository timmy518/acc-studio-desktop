'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConversationBatches } = require('../src/server/conversation-batches');
const { stripContext } = require('../src/server/conversations');

const start = Date.parse('2025-01-01T00:00:00Z');
const folder = 'Example/Project';
const request = 'Review this change';
const norm = cwd => String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const skey = (agent, cwd) => [agent, norm(cwd)].join('|');

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-batches-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stateDir = path.join(tmp, 'state');
  const sessions = { byFolder: {}, links: {}, names: {}, autoNamed: {}, pins: {}, created: {}, hidden: {}, forks: {} };
  const cache = { entries: [] };
  const state = { entries: [], saves: 0, reads: 0 };
  function rootOf(id) {
    while (sessions.links[id]) id = sessions.links[id];
    return id;
  }
  const api = createConversationBatches({
    AGENTS: ['claude', 'codex', 'antigravity'], STATE_DIR: stateDir, sessions, cache, skey, norm, rootOf, stripContext,
    saveSessions() { state.saves++; },
    refresh() { state.reads++; cache.entries = state.entries; },
  });
  function entry(session_id, agent, offset, fields = {}) {
    sessions.created[session_id] = true;
    const row = { session_id, agent, ts: new Date(start + offset).toISOString(), cwd: folder, role: 'user', summary: request, ...fields };
    state.entries.push(row);
    return row;
  }
  return { api, sessions, state, stateDir, entry };
}

test('a batch keeps its identity and settled state through six hours from its creation', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const { api } = fixture(t);
  const first = api.sendBatch('first');
  assert.deepEqual(first, { id: 'first', at: start, conv: undefined, root: null });
  first.conv = 'old-conversation';
  first.root = 'first-session';
  t.mock.timers.tick(1);
  const second = api.sendBatch('second');
  t.mock.timers.tick(6 * 3600 * 1000 - 1);
  assert.equal(api.sendBatch('first'), first);
  t.mock.timers.tick(1);
  assert.equal(api.sendBatch('second'), second);
  assert.deepEqual(api.sendBatch('first'), { id: 'first', at: Date.now(), conv: undefined, root: null });
});

test('deleting a conversation forgets batches with a matching root only', t => {
  const { api } = fixture(t);
  const removed = api.sendBatch('removed');
  const kept = api.sendBatch('kept');
  const unsettled = api.sendBatch('unsettled');
  removed.root = 'deleted';
  kept.root = 'other';
  kept.conv = 'deleted';
  api.forgetBatches(new Set(['deleted', null]));
  assert.notEqual(api.sendBatch('removed'), removed);
  assert.equal(api.sendBatch('kept'), kept);
  assert.equal(api.sendBatch('unsettled'), unsettled);
});

test('resuming together requires two distinct supported agents with the same current folder root', t => {
  const { api, sessions } = fixture(t);
  const members = ['claude', 'codex', 'codex', 'unknown'];
  sessions.byFolder[skey('claude', folder)] = { session_id: 'one' };
  assert.equal(api.sharedConversationOf(members, folder), null);
  sessions.byFolder[skey('codex', folder)] = { session_id: 'two' };
  assert.equal(api.sharedConversationOf(members, folder), null);
  Object.assign(sessions.links, { two: 'middle', middle: 'one' });
  assert.equal(api.sharedConversationOf(members, 'EXAMPLE\\PROJECT/'), 'one');
  for (const agents of [null, 'claude', ['claude', 'unknown', 'claude']]) {
    assert.equal(api.sharedConversationOf(agents, folder), null);
  }
  assert.equal(api.sharedConversationOf(members, 'elsewhere'), null);
  sessions.byFolder[skey('codex', folder)].session_id = '';
  assert.equal(api.sharedConversationOf(members, folder), null);
});

test('merging roots fills missing metadata once and appends merge and unlink audit records', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const { api, sessions, state, stateDir } = fixture(t);
  Object.assign(sessions.links, { child: 'source', leaf: 'target' });
  Object.assign(sessions.names, { source: 'First title', second: 'Second title' });
  sessions.autoNamed.source = true;
  Object.assign(sessions.pins, { source: 17, second: 31 });
  assert.equal(api.linkConversations('child', 'leaf', 'split-sends'), true);
  assert.equal(api.linkConversations('child', 'leaf', 'split-sends'), false);
  assert.equal(api.linkConversations('', 'leaf', 'link'), false);
  assert.equal(api.linkConversations('second', 'leaf', 'link'), true);
  assert.deepEqual(sessions.links, { child: 'source', leaf: 'target', source: 'target', second: 'target' });
  assert.deepEqual([sessions.names.target, sessions.autoNamed.target, sessions.pins.target], ['First title', true, 17]);
  assert.equal(state.saves, 2);
  api.mergeNote({ from: 'child', into: null, was: 'source', by: 'link' });
  const at = new Date(start).toISOString();
  const lines = fs.readFileSync(path.join(stateDir, 'merge-log.jsonl'), 'utf8').trimEnd().split('\n');
  assert.deepEqual(lines.map(line => JSON.parse(line)), [
    { at, from: 'source', into: 'target', by: 'split-sends' },
    { at, from: 'second', into: 'target', by: 'link' },
    { at, from: 'child', into: null, was: 'source', by: 'link' },
  ]);
});

test('a failed audit write still leaves a successful merge saved and the existing file intact', t => {
  const { api, sessions, state, stateDir } = fixture(t);
  fs.writeFileSync(stateDir, 'existing file');
  assert.equal(api.linkConversations('a', 'b', 'link'), true);
  assert.equal(sessions.links.a, 'b');
  assert.equal(state.saves, 1);
  assert.equal(fs.readFileSync(stateDir, 'utf8'), 'existing file');
});

test('legacy candidates use the first request, normalized text and folder, and inclusive two-minute window', t => {
  const { api, sessions, state, entry } = fixture(t);
  const text = request.repeat(8);
  entry('three', 'antigravity', 120000, { summary: text + '\n(위 파일을 읽어 참고하라. 첨부)' });
  entry('one', 'claude', 45000, { summary: 'later unrelated request' });
  entry('one', 'claude', -20, { role: 'note' });
  const first = entry('one', 'claude', 0, { summary: 'earlier context<<<HANDOFF_CONTEXT_END>>>\n' + text });
  entry('two', 'codex', 60000, { cwd: 'EXAMPLE\\PROJECT/', summary: text.replaceAll(' ', '\n   ') + '\n(Read the files above for reference. Attached)' });
  entry('extra', 'codex', 60001, { summary: text });
  sessions.links.three = 'two';
  assert.deepEqual(api.splitSends(), [{
    ts: first.ts, cwd: folder, text: text.slice(0, 80),
    sessions: [
      { agent: 'claude', session_id: 'one', root: 'one' },
      { agent: 'codex', session_id: 'two', root: 'two' },
      { agent: 'antigravity', session_id: 'three', root: 'two' },
    ], into: 'one', from: ['two'],
  }]);
  state.entries = [];
  assert.deepEqual(api.splitSends(), []);
  assert.equal(state.reads, 2);
});

test('legacy matching excludes forks, hidden roots, external sessions and conversations already joined', t => {
  const { api, sessions, entry } = fixture(t);
  entry('one', 'claude', 0);
  entry('hidden', 'codex', 10);
  entry('branch', 'antigravity', 11);
  entry('external', 'antigravity', 12);
  entry('assistant-first', 'codex', 13, { role: 'assistant' });
  entry('assistant-first', 'codex', 14);
  entry('unknown', 'external-agent', 15);
  entry('another-folder', 'codex', 16, { cwd: 'other' });
  entry('already-joined', 'codex', 17);
  Object.assign(sessions.links, { hidden: 'hidden-root', branch: 'fork-root', 'already-joined': 'one' });
  sessions.hidden['hidden-root'] = true;
  sessions.forks['fork-root'] = true;
  delete sessions.created.external;
  assert.deepEqual(api.splitSends(), []);
  delete sessions.hidden['hidden-root'];
  assert.deepEqual(api.splitSends().map(candidate => candidate.from), [['hidden-root']]);
});

test('the two-minute window runs from the first request and each session is grouped once', t => {
  const { api, entry } = fixture(t);
  entry('one', 'claude', 0);
  entry('two', 'codex', 90000);
  entry('three', 'antigravity', 120001);
  entry('four', 'claude', 160000);
  assert.deepEqual(api.splitSends().map(({ into, from }) => ({ into, from })), [
    { into: 'one', from: ['two'] }, { into: 'three', from: ['four'] },
  ]);
});

test('repair separates AI work from a direct send even with identical text and time', t => {
  const { api, entry } = fixture(t);
  const direct = {kind:'user'};
  const summary = '[위임] 사용자가 직접 인용한 내용';
  entry('direct', 'claude', 0, {summary, promptSource:direct});
  entry('also-direct', 'codex', 1, {summary, promptSource:direct});
  entry('delegated', 'antigravity', 2, {summary, promptSource:{kind:'delegate', agent:'claude'}});
  for (const [n,kind] of ['delegate','review','peer','forward','team','schedule','system','unknown'].entries()) {
    const plain = 'same body ' + n;
    entry('human-' + n, 'claude', 10+n, {summary:plain, promptSource:direct});
    entry('other-' + n, 'codex', 10+n, {summary:plain, promptSource:{kind}});
  }
  assert.deepEqual(api.splitSends().map(({into,from})=>({into,from})), [{into:'direct', from:['also-direct']}]);
});

test('automatic requests in both languages and short text are excluded even when identical', t => {
  const { api, entry } = fixture(t);
  const summaries = ['1234567', '[Auto review] inspect', '[자동 검토] 변경 사항', '[Fork] compare', '[포크] 변경 사항', '[Note · helper] reminder', '[위임] 작업을 시작해'];
  for (const [i, summary] of summaries.entries()) {
    entry('a' + i, 'claude', i * 10, { summary });
    entry('b' + i, 'codex', i * 10 + 1, { summary });
  }
  assert.deepEqual(api.splitSends(), []);
  entry('a8', 'claude', 100, { summary: '12345678' });
  entry('b8', 'codex', 101, { summary: '12345678' });
  assert.deepEqual(api.splitSends().map(candidate => candidate.from), [['b8']]);
});
