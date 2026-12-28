'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { EventEmitter } = require('node:events');
const budget = require('../src/server/resource-budget');
const { createSearchPool } = require('../src/server/turn-search');
const { TurnContext } = require('../src/studio/ops/turn-context');
const { openReader, searchRows } = require('../src/studio/ops/turn-search');
const { ContextIndex } = require('../src/studio/ops/studio-context-index');

function fixture(t) {
  t.mock.method(budget, 'resourceBudget', () => ({ level: 'low' }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-adaptive-search-'));
  const file = path.join(dir, 'synthetic.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  const tc = new TurnContext({ db });
  const reader = openReader(file);
  t.after(() => {
    reader.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { db, reader, tc };
}

test('sparse rowids reuse only the same visible scope and preserve both original tie orders', t => {
  const { db, reader, tc } = fixture(t);
  db.exec(`BEGIN;
    INSERT INTO tc_turns(id,conv_root,session_id,resume_id,project,cwd,started_at) VALUES
      ('first','a','s1','r1','p','Folder','now'), ('second','a','s2','r2','p','Folder','now'),
      ('third','b','private','r3','p','Folder','now'), ('fourth','b','s4','private','p','Folder','now'),
      ('fifth','hidden','s5','r5','p','Folder','now');
    INSERT INTO tc_fts(rowid,turn_id,seq,conv_root,text)
      SELECT rowid+900000,id,0,conv_root,'한글 😎x 😎🐈 "quoted" A%_* ' || id FROM tc_turns;
    COMMIT`);
  const hiddenConvs = ['private', 'hidden'];
  const opts = { conv: 'a', family: ['p'], cwd: 'folder', hiddenConvs };
  for (const scope of ['conversation', 'project', 'folder', 'all']) {
    for (const query of ['한', '한글', '😎x', '😎🐈', '%_', '"quoted"', '없', '미스']) {
      const input = { ...opts, scope, query };
      const rows = reader.read(input);
      const sync = searchRows(db, input);
      const expected = ['없', '미스'].includes(query) ? [] : ['first', 'second'];
      const ids = result => result.map(row => row.line.slice(1).split('#')[0]);
      assert.deepEqual(ids(sync), expected);
      const reverse = scope === 'conversation' && query !== '"quoted"';
      assert.deepEqual(ids(rows), reverse ? [...expected].reverse() : expected);
      assert.deepEqual(rows, reverse ? sync.reverse() : sync);
    }
  }
  const request = { ...opts, scope: 'project', query: '한' };
  assert.equal(reader.read({ ...request, hiddenConvs: [] }).length, 5);
  assert.equal(reader.read(request).length, 2);
  assert.equal(reader.read({ ...request, scope: 'conversation', conv: 'missing' }).length, 0);
  assert.equal(tc.deleteTurns([{ id: 'a', until: 'now' }]), 2);
  assert.deepEqual(reader.read(request), []);
  db.exec("UPDATE tc_turns SET session_id='public' WHERE id='third'");
  assert.match(reader.read(request)[0].line, /^vthird/);
  assert.equal(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'tc_search_%'").get().n, 0);
});

test('a dense scope beyond the memory budget never cuts a tie or loses a distant hit', t => {
  const { db, reader } = fixture(t);
  db.exec(`BEGIN;
    INSERT INTO tc_turns(id,conv_root,started_at) VALUES('old','a','then'),('new','a','then');
    INSERT INTO tc_entries(turn_id,seq,kind,tool_kind) VALUES('old',1,'tool','edit');
    INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES('old',1,'a','검색 abc 희귀');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<33000)
    INSERT INTO tc_fts(turn_id,seq,conv_root,text) SELECT 'new',i,'a','검색 abc' FROM n;
    COMMIT`);
  const opts = { scope: 'conversation', conv: 'a', limit: 4 };
  for (const query of ['검', '검색', '색']) {
    assert.deepEqual(reader.read({ ...opts, query }).map(r => r.line.split(' ')[0]),
      ['vnew#1', 'vnew#2', 'vnew#3', 'vnew#4']);
  }
  for (const extra of [{ query: '희귀' }, { query: '검색', kind: 'edit' }, { query: '없' },
    { query: 'abc' }, { query: '검색', scope: 'all' }]) {
    const input = { ...opts, ...extra };
    assert.deepEqual(reader.read(input), searchRows(db, input));
  }
  db.exec('DELETE FROM tc_fts WHERE rowid>2');
  assert.equal(reader.read({ ...opts, query: '검' }).length, 2);
});

test('context FTS ranks visible archive ids before snippets even after reindexing', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const idx = new ContextIndex(db);
  const add = (runId, change) => idx.recordTurn({
    projectId: 'p', convRoot: 'a', runId, requestText: '새로운 검색 abc "quote" ' + runId, ...change
  });
  const pin = add('pinned');
  const preferred = add('preferred', { changedFiles: ['src/main.js'] });
  const recent = add('recent');
  add('detached', { pinned: true });
  add('foreign', { projectId: 'q', pinned: true });
  add('other', { convRoot: 'b', pinned: true });
  idx.pinEntry(pin.entry_uid, { projectId: 'p' });
  db.exec("INSERT INTO detached_versions VALUES('detached','t',NULL,'removed','now')");
  const opts = { projectId: 'p', scope: 'conversation', convRoot: 'a' };
  for (const query of ['새로운', 'ABC "quote"', '검색', '색', 'Ab']) {
    const hits = idx.search({ ...opts, query, preferredFiles: ['src/main.js'], limit: 2 });
    assert.deepEqual(hits.map(r => r.entry_uid), [preferred.entry_uid, pin.entry_uid]);
    assert.equal('request_text' in hits[0], false);
    if (query.length >= 3) assert.match(hits[1].snippet, /«.+»/);
  }
  assert.deepEqual(idx.search({ ...opts, query: 'abc', limit: 2 }).map(r => r.entry_uid),
    [pin.entry_uid, recent.entry_uid]);
});

test('low memory reaps the spare reader first and never interrupts a new task', async t => {
  t.mock.method(budget, 'resourceBudget', () => ({ level: 'low' }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = [];
  const start = () => {
    const c = new EventEmitter();
    c.unref = () => {};
    c.send = m => { c.id = m.id; };
    c.reply = () => c.emit('message', { id: c.id, rows: [] });
    c.kill = () => { c.killed = true; c.emit('close'); };
    children.push(c);
    return c;
  };
  const pool = createSearchPool('fixture', { start });
  t.after(() => pool.close());
  const pair = [pool.submit({ query: 'a' }), pool.submit({ query: 'b' })];
  children.forEach(c => c.reply());
  await Promise.all(pair);
  t.mock.timers.tick(2001);
  assert.equal(children[1].killed, true);
  assert.ok(!children[0].killed);
  t.mock.timers.tick(12000);
  const running = pool.submit({ query: 'c' });
  t.mock.timers.tick(1000);
  assert.ok(!children[0].killed);
  children[0].reply();
  await running;
  t.mock.timers.tick(15001);
  assert.equal(children[0].killed, true);
});
