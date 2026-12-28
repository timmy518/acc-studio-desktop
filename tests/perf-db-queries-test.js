'use strict';
// Local SQLite fixtures only. No projects, model processes or listeners.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Worker } = require('node:worker_threads');
delete process.env.NAS_CATALOG_DIR;
delete process.env.WORK_VERSION_LIBRARY;
const { WorkVersions } = require('../src/versions/work-versions');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versions-db-'));
  const file = path.join(dir, 'work-versions.sqlite');
  const connections = [];
  t.after(() => {
    for (const db of connections) if (db.isOpen) db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return {
    dir,
    legacy() {
      const db = new DatabaseSync(file);
      connections.push(db);
      db.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY, folder TEXT NOT NULL, project TEXT NOT NULL,
        parent TEXT, started TEXT NOT NULL, initial TEXT NOT NULL, final TEXT)`);
      return db;
    },
    open() {
      const v = new WorkVersions(dir, dir);
      connections.push(v.db);
      return v;
    },
  };
}

const add = (db, id, initial, final, project = 'p', started = 't') =>
  db.prepare('INSERT INTO runs VALUES(?,?,?,NULL,?,?,?)').run(id, 'folder-' + id, project, started,
    typeof initial === 'string' ? initial : JSON.stringify(initial),
    typeof final === 'string' || final === null ? final : JSON.stringify(final));
const keys = rows => rows.map(r => r.id);
const versions = rows => rows.map(r => r.version);

test('stable pages, indexed conversation order and cached filter shapes', t => {
  const v = fixture(t).open(), { db } = v;
  v.tx(() => {
    for (let i = 0; i < 425; ++i) {
      add(db, String(i), { root: 'r' + i % 2, agent: i % 5 ? 'a' : 'b', request: '요청 ' + i },
        { session: i % 3 ? 's1' : 'r0', changes: [{ file: i + '.js' }], ok: true },
        'p' + i % 3, i < 4 ? 'z' : 'a');
    }
  });
  db.exec('PRAGMA reverse_unordered_selects=ON');
  const prepare = db.prepare.bind(db);
  const shapes = new Map();
  t.mock.method(db, 'prepare', sql => {
    if (sql.includes('visible_work_runs')) shapes.set(sql, (shapes.get(sql) || 0) + 1);
    return prepare(sql);
  });
  const expected = Array.from({ length: 425 }, (_, i) => String(i < 4 ? 3 - i : 428 - i));
  assert.deepEqual(keys([...v.list(), ...v.list('', '200.9'), ...v.list('', 400)]), expected);
  assert.deepEqual(keys(v.list('', -5, 'b', true, 'p1')), expected.filter(i => i % 5 === 0 && i % 3 === 1));
  assert.deepEqual(keys(v.list('요청 421')), ['421']);
  assert.deepEqual(keys(v.list('요청 417')), ['417']);
  assert.deepEqual(keys(v.list('%_')), []);
  const ascending = Array.from({ length: 425 }, (_, i) => String(i));
  assert.deepEqual(versions(v.conversationRuns(['r0', 'r0', 's1'])), ascending);
  assert.deepEqual(versions(v.conversationRuns(['r0'])), ascending.filter(i => i % 2 === 0 || i % 3 === 0));
  assert.deepEqual(v.conversationRuns([]), []);
  const summary = v.historySummary();
  assert.equal(summary.bySession.r0.changeRuns, ascending.filter(i => i % 2 === 0 || i % 3 === 0).length);
  assert.equal(summary.bySession.r0.projects.p0.folder, 'folder-423');
  assert.equal(summary.projects[0].lastAt, 'z');
  assert.ok(shapes.size > 0);
  for (const n of shapes.values()) assert.equal(n, 1);
});

test('reviews, detachments, registrations and journal-only edits stay live', t => {
  const f = fixture(t), v = f.open(), other = f.open(), db = other.db;
  const start = { root: 'r', agent: 'a', request: 'x'.repeat(210) + 'Needle', base: { skipped: [] } };
  add(db, 'old', start, { session: 's', changes: [{ file: 'old.md' }], answer: 'x'.repeat(1700), after: { files: {} } });
  add(db, 'pending', start, null);
  v.active.add('pending');
  assert.equal(v.list()[0].status, '실행 중');
  assert.equal(v.list('needle')[0].request.length, 200);
  assert.equal(v.conversationRuns(['s'])[0].completeDiff, 1);
  assert.equal(v.conversationRuns(['s'])[0].answer.length, 1600);
  assert.equal(v.historySummary().bySession.s.changeRuns, 1);
  db.exec(`INSERT INTO reviewed_changes VALUES('old','t','[]','[{"file":"review.txt"}]','t');
    INSERT INTO registered_projects(project_id,folder,name,created) VALUES('p','folder','프로젝트','t');`);
  assert.deepEqual(keys(v.list('old.md')), []);
  assert.deepEqual(v.list('REVIEW', 0, '', true)[0].files, ['review.txt']);
  assert.deepEqual(v.conversationRuns(['r'])[0].changedFiles, ['review.txt']);
  assert.equal(v.historySummary().bySession.s.projects.p.name, '프로젝트');
  db.exec(`DELETE FROM reviewed_changes;
    INSERT INTO detached_versions VALUES('old','t',NULL,'review','t');
    CREATE TABLE file_journal_turns(id TEXT PRIMARY KEY, run TEXT);
    CREATE TABLE file_journal_entries(turn TEXT, source TEXT, before_hash TEXT, after_hash TEXT);
    INSERT INTO file_journal_turns VALUES('j','pending');
    INSERT INTO file_journal_entries VALUES('j','gap',NULL,'x'),('j','tool','x','x');`);
  assert.equal(v.historySummary().bySession.s, undefined);
  assert.deepEqual(v.conversationRuns(['s']), []);
  assert.deepEqual(v.list('', 0, '', true), []);
  v.fileJournal = true;
  assert.deepEqual(v.list('', 0, '', true), []);
  db.exec("INSERT INTO file_journal_entries VALUES('j','tool','x',NULL)");
  assert.deepEqual(keys(v.list('', 0, '', true)), ['pending']);
  assert.equal(v.historySummary().bySession.r, undefined);
  db.exec(`INSERT INTO reviewed_changes VALUES('pending','t','[]','[{"file":"pending.md"}]','t')`);
  assert.equal(v.historySummary().bySession.r.changeRuns, 1);
  assert.deepEqual(keys(v.list('pending.md')), ['pending']);
  db.exec('DELETE FROM reviewed_changes');
  db.prepare('UPDATE runs SET initial=?,final=? WHERE id=?').run('{"root":"new"}', '{"session":"end","changes":[]}', 'pending');
  assert.deepEqual(v.conversationRuns(['r']), []);
  assert.deepEqual(versions(v.conversationRuns(['new', 'end'])), ['pending']);
});

test('old seven-column runs, invalid JSON and reopening without rewriting history', t => {
  const f = fixture(t), db = f.legacy();
  add(db, 'a', '{', { session: 's', changes: [] });
  add(db, 'b', { root: 'r' }, 'broken');
  add(db, 'c', { root: 'r' }, { session: 's', changes: [{ file: 'ok' }] });
  add(db, 'd', { root: 'r' }, { changes: 'broken' });
  add(db, 'e', { root: 'r' }, { changes: [null] });
  const before = db.prepare('SELECT rowid,* FROM runs ORDER BY rowid').all();
  db.close();
  const v = f.open();
  assert.deepEqual(keys(v.list()), ['e', 'd', 'c', 'b', 'a']);
  assert.deepEqual(keys(v.list('ok')), ['c']);
  assert.deepEqual(versions(v.conversationRuns(['s'])), ['a', 'c']);
  assert.deepEqual(versions(v.conversationRuns(['r'])), ['b', 'c', 'd', 'e']);
  assert.equal(v.historySummary().bySession.s.changeRuns, 1);
  v.db.exec("INSERT INTO reviewed_changes VALUES('c','t','[]','{','t')");
  assert.deepEqual(v.list('', 0, '', true).filter(row => row.id === 'c'), []);
  assert.equal(v.historySummary().bySession.s, undefined);
  v.db.close();
  const next = f.open();
  assert.deepEqual(next.db.prepare('SELECT rowid,* FROM runs ORDER BY rowid').all(), before);
  add(next.db, 'late', 'bad', 'bad');
  add(next.db, 'encoded', { root: 'r' }, { changes: '[{"file":"encoded.md"}]' });
  assert.deepEqual(keys(next.list('encoded.md', 0, '', true)), ['encoded']);
  assert.equal(next.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

for (const existing of [false, true]) test('simultaneous opens of a ' + (existing ? 'legacy' : 'fresh') + ' store', async t => {
  const f = fixture(t);
  if (existing) {
    const db = f.legacy();
    add(db, 'old', { root: 'r' }, { session: 's', changes: [] });
    db.close();
  }
  const ready = new Int32Array(new SharedArrayBuffer(4));
  const worker = () => new Promise((resolve, reject) => {
    const w = new Worker(`
      const { workerData: data } = require('node:worker_threads');
      const { WorkVersions } = require(data.entry);
      if (Atomics.add(data.ready, 0, 1) === 0) Atomics.wait(data.ready, 0, 1, 5000);
      else Atomics.notify(data.ready, 0);
      const v = new WorkVersions(data.dir, data.dir);
      require('node:assert/strict').equal(v.conversationRuns(['s']).length, data.existing ? 1 : 0);
      v.db.close();`, {
      eval: true, workerData: { dir: f.dir, ready, existing, entry: require.resolve('../src/versions/work-versions') },
    });
    w.on('error', reject);
    w.on('exit', code => code ? reject(Error('worker exit ' + code)) : resolve());
  });
  const results = await Promise.allSettled([worker(), worker()]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.deepEqual(keys(f.open().list()), existing ? ['old'] : []);
});

test('version page boundaries retain ties under new writes and fall back for detached or missing anchors', t => {
  const v = fixture(t).open(), { db } = v;
  const addRun = (i, time) => add(db, String(i), { agent: 'test', request: 'sample request' },
    { changes: [{ file: 'visible.md' }], ok: true }, 'project', time);
  v.tx(() => { for (let i = 0; i < 451; i++) addRun(i, i < 180 ? 'a' : 'z'); });
  const get = (skip, cursor) => v.list('sample', skip, 'test', true, 'project', cursor);
  const first = get(0), second = get(200), third = get(400);
  assert.equal(first.length, 200);
  assert.equal(second.length, 200);
  assert.equal(third.length, 51);
  const anchor = first.at(-1).id;
  assert.deepEqual(get(200, anchor), second);
  assert.deepEqual(get(400, second.at(-1).id), third);
  addRun(451, 'zz');
  addRun(452, 'z');
  assert.deepEqual(get(200, anchor), second);
  assert.deepEqual(get(400, second.at(-1).id), third);
  assert.deepEqual(get(200, 'unknown'), get(200));
  assert.deepEqual(get(0, anchor), get(0));
  db.prepare('INSERT INTO detached_versions(version,turn_id,reason,at) VALUES(?,?,?,?)').run(anchor, 'turn', 'review', 'now');
  assert.deepEqual(get(200, anchor), get(200));
});


test('first-page previews match timestamp paging across changes, Unicode and legacy lists', t => {
  const store = fixture(t).open(), { db } = store;
  const header = 'a😀가'.repeat(70);
  const updated = { session: 'last', changes: [{ file: 'app.mjs' }], ok: false };
  add(db, 'legacy', { agent: 'a', request: header }, { changes: ' [ ] ', ok: true });
  add(db, 'array', { agent: 'a', request: 'other' }, { changes: [], ok: true });
  add(db, 'active', { agent: 'a', request: header }, null);
  add(db, 'big', { agent: 'a', request: header, base: { files: { x: 'y'.repeat(80000) } } },
    { ...updated, changes: Array.from({ length: 1200 }, (_, i) => ({ file: 'file' + i })) });
  // The agent and global routes exercise different indexes over these same rows.
  function verify() {
    for (const query of ['', 'other', 'a😀가', 'file117', 'corrected', 'app.mjs']) {
      for (const changed of [false, true]) {
        assert.deepEqual(store.list(query, 0, '', changed), store.list(query, 0, 'a', changed));
      }
    }
    assert.deepEqual(keys(store.list()), ['big', 'active', 'array', 'legacy']);
    assert.equal(store.list()[0].request, Array.from(header).slice(0, 200).join(''));
    assert.equal(store.list()[0].files.length, 1200);
  }
  verify();
  db.prepare('UPDATE runs SET final=? WHERE id=?').run(JSON.stringify(updated), 'active');
  db.prepare('INSERT INTO reviewed_changes VALUES(?,?,?,?,?)')
    .run('array', 't', '[]', '[{"file":"corrected"}]', 'now');
  verify();
  assert.deepEqual(keys(store.list('corrected')), ['array']);
  assert.deepEqual(keys(store.list('app.mjs')), ['active']);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});
