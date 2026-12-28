'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TurnContext } = require('../src/studio/ops/turn-context');
const { openReader, searchRows } = require('../src/studio/ops/turn-search');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-perf-search-'));
  const file = path.join(dir, 'synthetic.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  const tc = new TurnContext({ db });
  const reader = openReader(file);
  t.after(() => {
    reader.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const turn = db.prepare(`INSERT INTO tc_turns(id,conv_root,session_id,resume_id,project,cwd,started_at,prompt_ref)
    VALUES(?,?,?,?,?,?,?,'i:privatePromptOnly')`);
  const entry = db.prepare("INSERT INTO tc_entries(turn_id,seq,kind,tool_kind) VALUES(?,1,'tool',?)");
  const doc = db.prepare('INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES(?,?,?,?)');
  function add(i, conv = 'here', at = i, tool = 'read') {
    const id = i.toString(16).padStart(8, '0');
    turn.run(id, conv, 's' + i, 'r' + i, 'p', 'Folder', String(100000 + at));
    entry.run(id, tool);
    for (const seq of [1, 0]) doc.run(id, seq, conv, `검색 "한글" 😎x common ${i} ${seq}`);
    return id;
  }
  return { db, tc, reader, add };
}

test('frequent phrases and short strings preserve scope, order, ties, exclusions and distant matches', t => {
  const { db, reader, add } = fixture(t);
  db.exec('BEGIN');
  for (let i = 1; i <= 2100; i++) add(i, i % 2 ? 'here' : 'away', i, i === 3 ? 'edit' : 'read');
  db.exec('COMMIT');
  const base = { conv: 'here', cwd: 'FOLDER', family: ['p'], hiddenConvs: ['s2099', 'r2097', 'away'], limit: 7 };
  for (const scope of ['all', 'conversation', 'project', 'folder']) {
    for (const query of ['검', '검색', '😎x', '"한글"', 'COMMON']) {
      const input = { ...base, query, scope };
      const rows = reader.read(input);
      assert.equal(rows.length, 7);
      assert.match(rows[0].line, /^v0000082f#1 /);
      assert.deepEqual(rows, searchRows(db, input));
      const deep = reader.read({ ...input, kind: 'edit' });
      assert.equal(deep.length, 1);
      assert.match(deep[0].line, /^v00000003#1 /);
    }
  }
  db.exec("UPDATE tc_fts SET text=text||' 희귀' WHERE rowid%83=0");
  for (const limit of [7, 12, 100]) {
    const input = { scope: 'all', query: '희귀', limit };
    assert.deepEqual(reader.read(input), searchRows(db, input));
  }
  db.exec("UPDATE tc_turns SET started_at='same'");
  for (const query of ['검', 'common']) {
    const input = { ...base, query, scope: 'all', limit: 100 };
    const rows = reader.read(input);
    assert.equal(rows.length, 100);
    assert.match(rows[0].line, /^v00000001#1 /);
    assert.deepEqual(rows, searchRows(db, input));
  }
  assert.deepEqual(reader.read({ ...base, query: 'privatePromptOnly', scope: 'all' }), []);
  const phrase = '가나다라 '.repeat(800);
  db.prepare("UPDATE tc_fts SET text=? WHERE rowid=1").run(phrase);
  const long = { query: phrase, scope: 'all' };
  assert.equal(reader.read(long).length, 1);
  assert.deepEqual(reader.read(long), searchRows(db, long));
});

test('the map follows truncation, recycled suffixes, appends and visibility changes', t => {
  const { db, reader, add } = fixture(t);
  db.exec('BEGIN');
  for (let i = 1; i <= 200; i++) add(i);
  db.exec('COMMIT');
  const input = { scope: 'conversation', conv: 'here', query: '검색', limit: 5 };
  const check = () => assert.deepEqual(reader.read(input), searchRows(db, input));
  check();
  db.exec('CREATE TABLE unrelated(n); INSERT INTO unrelated VALUES(0)');
  check();
  db.exec('BEGIN; DELETE FROM tc_fts WHERE rowid>360; DELETE FROM tc_turns WHERE rowid>180');
  for (let i = 301; i <= 325; i++) add(i, i === 325 ? 'other' : 'here');
  db.exec('COMMIT');
  check();
  assert.match(reader.read(input)[0].line, /324 1/);
  assert.match(reader.read({ ...input, conv: 'other' })[0].line, /325 1/);
  db.exec('DELETE FROM tc_fts WHERE rowid>400');
  check();
  add(326);
  check();
  const hidden = new Set(['s326']);
  assert.match(reader.read({ ...input, hiddenConvs: hidden })[0].line, /320 1/);
  hidden.add('r320');
  assert.match(reader.read({ ...input, hiddenConvs: hidden })[0].line, /319 1/);
  db.exec("UPDATE tc_turns SET session_id='s326' WHERE conv_root='here'");
  assert.deepEqual(reader.read({ ...input, hiddenConvs: hidden }), []);
  db.exec('DELETE FROM tc_fts');
  check();
  add(327);
  check();
});

test('bulk purge keeps the cutoff, session, resume and rollback semantics of the FTS rows', t => {
  const { db, tc, reader, add } = fixture(t);
  add(1);
  add(2, 'other');
  add(3, 'other');
  add(4, 'other');
  add(5);
  db.exec("UPDATE tc_turns SET session_id=NULL WHERE resume_id='r3'");
  const purge = ['here', 's2', 'r3', 'r4', 'here'].map(id => ({ id, until: '100004' }));
  const input = { query: '검색', scope: 'all' };
  assert.equal(reader.read(input).length, 10);
  db.exec('BEGIN');
  assert.equal(tc.deleteTurns(purge), 3);
  assert.equal(tc.search(input).lines.length, 4);
  assert.ok(db.isTransaction);
  db.exec('ROLLBACK');
  assert.equal(tc.search(input).lines.length, 10);
  assert.equal(tc.deleteTurns(purge), 3);
  assert.equal(tc.deleteTurns(purge), 0);
  assert.equal(db.prepare('SELECT count(*) n FROM tc_fts').get().n, 4);
  assert.equal(db.prepare('SELECT count(*) n FROM tc_entries').get().n, 2);
  assert.deepEqual(reader.read(input).map(r => r.root), ['here', 'here', 'other', 'other']);
});

test('cold short search uses only the known layout and accepts a different compatible FTS generation', t => {
  const { db, reader, add } = fixture(t);
  add(1);
  add(2);
  const input = { query: '검', scope: 'conversation', conv: 'here' };
  assert.deepEqual(reader.read(input), searchRows(db, input));
  db.exec(`BEGIN;
    DROP TABLE tc_fts;
    CREATE VIRTUAL TABLE tc_fts USING fts5(text,conv_root UNINDEXED,turn_id UNINDEXED,seq UNINDEXED,tokenize='trigram');
    INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES('00000002',1,'here','검색 after migration');
    COMMIT`);
  const rows = reader.read(input);
  assert.equal(rows.length, 1);
  assert.match(rows[0].line, /after migration/);
  assert.deepEqual(rows, searchRows(db, input));
  assert.deepEqual(reader.read({ ...input, scope: 'all' }), rows);
});

test('phrase probes on either side of the cutoff preserve ranked snippets, ties and visibility', t => {
  const { db, reader, add } = fixture(t);
  db.exec('BEGIN');
  for (let i = 1; i <= 2049; i++) add(i, i % 7 ? 'here' : 'hidden', (i * 23) % 59, i % 9 ? 'read' : 'edit');
  db.exec('COMMIT');
  const input = { scope: 'all', query: '"한글"', hiddenConvs: ['hidden', 's2011', 'r2009'] };
  function check(extra) {
    const request = { ...input, ...extra };
    const rows = reader.read(request);
    assert.deepEqual(rows, searchRows(db, request));
    assert.ok(rows.every(row => row.root !== 'hidden'));
    return rows;
  }
  for (const count of [4098, 4096, 4095, 1024, 256, 3, 1, 0]) {
    db.prepare('DELETE FROM tc_fts WHERE rowid>?').run(BigInt(count));
    assert.equal(check({ limit: 1 }).length, count ? 1 : 0);
    check({ kind: 'read', limit: 100 });
    check({ kind: 'edit', scope: 'folder', cwd: 'folder' });
    check({ query: '😎x common', scope: 'conversation', conv: 'here', limit: 45 });
  }
  // Large gaps in the source rowids use the individual fetch path.
  const id = add(2100);
  db.prepare('INSERT INTO tc_fts(rowid,turn_id,seq,conv_root,text) VALUES(900001,?,1,?,?)')
    .run(id, 'here', 'far away common');
  assert.equal(check({ query: 'common', limit: 10 }).length, 3);
  assert.equal(check({ query: 'common', hiddenConvs: ['s2100'] }).length, 0);
});
