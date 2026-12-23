'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionState } = require('../src/server/session-state');

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-state-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'state');
  const file = path.join(dir, 'webchat-sessions.json');
  function write(data) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  }
  return { dir, file, write, read: () => fs.readFileSync(file, 'utf8'), open: () => createSessionState(dir) };
}

test('fresh windows have independent settings and create no files on open', t => {
  const f = fixture(t);
  const a = f.open().sessions, b = f.open().sessions;
  assert.equal(fs.existsSync(f.dir), false);
  assert.deepEqual(a.settings, { autoName: true });
  a.settings.lang = 'en';
  a.schedules.push('item');
  a.links.child = 'parent';
  assert.deepEqual(b.settings, { autoName: true });
  assert.deepEqual(b.schedules, []);
  assert.deepEqual(b.links, {});
});

test('unreadable JSON and non-object values leave the original file untouched', t => {
  const f = fixture(t);
  const empty = f.open().sessions;
  for (const body of ['{"byFolder":', 'null', 'false', '3', '"text"']) {
    f.write(body);
    assert.deepEqual(f.open().sessions, empty);
    assert.equal(f.read(), body);
  }
});

test('a legacy folder map recovers session IDs and timestamps in memory before the first save', t => {
  const f = fixture(t);
  const legacy = {
    'codex|c:/project': { session_id: 'a', updated: 'time' },
    'claude|c:/project': { session_id: 'b' },
    ignored: {}, missing: null,
  };
  f.write(legacy);
  const state = f.open();
  assert.deepEqual(state.sessions.byFolder, legacy);
  assert.deepEqual(state.sessions.created, { a: 'time', b: '' });
  assert.equal(f.read(), JSON.stringify(legacy));
  state.saveSessions();
  assert.deepEqual(f.open().sessions, state.sessions);
});

test('session, conversation and deletion records survive a save and reload', t => {
  const f = fixture(t);
  const data = { settings: { lang: 'ko', autoName: false, custom: true } };
  for (const key of [
    'byFolder', 'created', 'links', 'names', 'pins', 'hidden', 'autoNamed', 'summaries', 'review',
    'forks', 'roles', 'teams', 'toolsSeen', 'turnStart', 'cliOwners', 'tcSessions', 'branchSessions', 'deleted', 'quiet',
  ]) data[key] = { id: key };
  data.schedules = [{ id: 'task' }];
  data.deletePending = [{ ids: ['old'] }];
  f.write({ ...data, unused: 'not a state field' });
  const s = f.open();
  assert.deepEqual(s.sessions, data);
  s.sessions.settings.lang = 'en';
  s.sessions.names.id = '새 대화 🔍';
  s.saveSessions();
  assert.equal(f.read(), JSON.stringify(s.sessions, null, 1));
  assert.deepEqual(fs.readdirSync(f.dir), ['webchat-sessions.json']);
  assert.deepEqual(f.open().sessions, s.sessions);
});

test('missing or malformed optional collections use the original defaults', t => {
  const f = fixture(t);
  const empty = f.open().sessions;
  f.write({
    byFolder: {}, schedules: {}, deletePending: 'old', quiet: [], deleted: 'bad', turnStart: 7,
    tcSessions: false, branchSessions: 'invalid', settings: { lang: 'en' },
  });
  assert.deepEqual(f.open().sessions, { ...empty, settings: { autoName: true, lang: 'en' } });
});

test('save creates missing directories and captures the current state without a stale copy', t => {
  const f = fixture(t);
  const s = f.open();
  s.sessions.links = { first: 'root' };
  s.saveSessions();
  const old = f.open();
  s.sessions.links.second = 'first';
  s.saveSessions();
  assert.equal(old.rootOf('second'), 'second');
  assert.equal(f.open().rootOf('second'), 'root');
});

test('a failed save leaves the in-memory window usable', t => {
  const f = fixture(t);
  fs.writeFileSync(f.dir, 'occupied');
  const s = f.open();
  s.sessions.names.a = 'A';
  assert.doesNotThrow(() => s.saveSessions());
  assert.equal(s.sessions.names.a, 'A');
  assert.equal(fs.readFileSync(f.dir, 'utf8'), 'occupied');
});

test('folder keys normalize separators and case and keep agents distinct', t => {
  const { norm, skey } = fixture(t).open();
  assert.equal(norm(null), '');
  assert.equal(norm('D:\\Mixed\\폴더///'), 'd:/mixed/폴더');
  assert.equal(skey('codex', 'D:\\Mixed\\폴더\\'), 'codex|d:/mixed/폴더');
  assert.equal(skey('claude', 'd:/MIXED/폴더'), 'claude|d:/mixed/폴더');
  assert.equal(skey('antigravity', '//Host/Share/'), 'antigravity|//host/share');
});

test('root and membership queries follow current links and include the root once', t => {
  const { sessions, rootOf, membersOf } = fixture(t).open();
  sessions.links = { a: 'root', b: 'a', c: 'b', x: 'other' };
  assert.equal(rootOf('c'), 'root');
  assert.deepEqual([...membersOf('root')], ['root', 'a', 'b', 'c']);
  assert.deepEqual([...membersOf('unused')], ['unused']);
  sessions.links.a = 'other';
  assert.equal(rootOf('c'), 'other');
  assert.deepEqual([...membersOf('other')], ['other', 'a', 'b', 'c', 'x']);
  assert.deepEqual([...membersOf('root')], ['root']);
});

test('cycles and long chains stop after at most twenty links', t => {
  const { sessions, rootOf } = fixture(t).open();
  sessions.links = { a: 'b', b: 'c', c: 'a', self: 'self' };
  assert.equal(rootOf('self'), 'self');
  assert.equal(rootOf('a'), 'c');
  for (let i = 0; i < 27; i++) sessions.links['s' + i] = 's' + (i + 1);
  assert.equal(rootOf('s0'), 's20');
  assert.equal(rootOf('s25'), 's27');
});
