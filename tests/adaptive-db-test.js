'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { WorkVersions } = require('../src/versions/work-versions');
const { initHistoryView, initVersionCorrections } = require('../src/versions/version-corrections');
const { initVersionQueries, summaryRows, listRuns } = require('../src/versions/version-queries');

// Import a seven-column catalog with no project directory, worker or server.
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY,folder TEXT NOT NULL,project TEXT NOT NULL,
    parent TEXT,started TEXT NOT NULL,initial TEXT NOT NULL,final TEXT);
    CREATE TABLE registered_projects(project_id TEXT PRIMARY KEY,folder TEXT,name TEXT,
      created TEXT,auto_push INTEGER,meta TEXT);`);
  initVersionCorrections(db);
  initHistoryView(db);
  const store = Object.assign(Object.create(WorkVersions.prototype), { db, active: new Set() });
  const insert = db.prepare('INSERT INTO runs VALUES (?,?,?,NULL,?,?,?)');
  function add(id, request, changes, opts = {}) {
    const { agent = 'custom_%', project = 'p', root = 'r', session = root, at = 't', mode } = opts;
    insert.run(id, 'dir/' + id, project, at, JSON.stringify({ request, agent, root, captureMode: mode }),
      changes === null ? null : JSON.stringify({ changes, session, ok: true }));
  }
  return { db, store, add };
}

test('agent text search agrees with project filtering across index bounds and live edits', t => {
  const { db, store, add } = fixture(t);
  const token = '가😀_%';
  for (const n of [255, 256, 257, 8192]) {
    const text = 'x'.repeat(n - Buffer.byteLength(token)) + token;
    add('q' + n, text, [{ file: 'plain' }]);
    add('f' + n, 'file', [{ file: 'x'.repeat(n - Buffer.byteLength(token) - 13) + token }]);
  }
  add('legacy', 'old', JSON.stringify([{ file: 'a"b\\c.js' }]));
  add('pending', token, null);
  add('bad', 'ignored', '{');
  add('outside', token, [{ file: token }], { agent: 'custom_ab', project: 'other' });
  db.exec("INSERT INTO runs VALUES('broken','dir','p',NULL,'t','{','{')");
  const original = db.prepare('SELECT rowid,* FROM runs ORDER BY rowid').all();
  initVersionQueries(db);
  initVersionQueries(db);
  assert.deepEqual(db.prepare('SELECT rowid,* FROM runs ORDER BY rowid').all(), original);
  const search = (q, changed = true) => store.list(q, 0, 'custom_%', changed);
  function compare() {
    for (const q of [token, 'PLAIN', 'a"b\\c', '확인', 'review', 'absent']) {
      for (const changed of [true, false]) {
        assert.deepEqual(search(q, changed), store.list(q, 0, 'custom_%', changed, 'p'));
      }
    }
  }
  compare();
  assert.equal(search(token).length, 8);
  assert.equal(search('a"b\\c')[0].id, 'legacy');
  store.active.add('pending');
  assert.equal(search(token, false)[0].status, '실행 중');
  store.active.clear();
  assert.equal(search(token, false)[0].status, '종료 기록 없음');
  db.exec(`ANALYZE;
    INSERT INTO registered_projects VALUES('p','dir','확인','t',0,'{}');
    INSERT INTO reviewed_changes VALUES('pending','t','[]','[{"file":"review"}]','t');
    INSERT INTO detached_versions VALUES('legacy','t',NULL,'test','t');
    UPDATE runs SET final='{"changes":[]}' WHERE id='q256';`);
  compare();
  assert.equal(search('review')[0].id, 'pending');
  assert.equal(search(token).length, 8);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('ties, cursors and summary order survive out-of-order timestamps and rollback', t => {
  const { db, store, add } = fixture(t);
  initVersionQueries(db);
  for (let i = 0; i < 405; i++) {
    add(String(i), 'query', [{ file: 'edit' }], {
      at: i === 1 ? 'z' : 'a', session: i % 2 ? 'linked' : 'r', mode: i === 404 ? 'full' : 'touched',
    });
  }
  db.exec('ANALYZE; PRAGMA reverse_unordered_selects=ON');
  const list = (offset, after) => store.list('QUERY', offset, 'custom_%', true, '', after);
  const first = list(0), second = list(200), last = list(400);
  const expected = ['1', ...Array.from({ length: 405 }, (_, i) => String(404 - i)).filter(id => id !== '1')];
  assert.deepEqual([...first, ...second, ...last].map(r => r.id), expected);
  assert.deepEqual(list(200, first.at(-1).id), second);
  assert.deepEqual(list(400, second.at(-1).id), last);
  const summary = store.historySummary();
  assert.equal(Object.getPrototypeOf(summary.bySession), null);
  assert.equal(summary.bySession.r.changeRuns, 405);
  assert.equal(summary.bySession.linked.changeRuns, 202);
  assert.equal(summary.bySession.linked.projects.p.folder, 'dir/403');
  assert.equal(summary.projects[0].trackMode, 'full');
  assert.equal(summary.projects[0].lastAt, 'z');
  assert.equal(summaryRows(db)[0].projectName, 'p');
  db.exec('BEGIN');
  add('new', 'query', null, { root: 'linked', mode: 'full' });
  db.exec(`INSERT INTO reviewed_changes VALUES('new','t','[]','[{"file":"edit"}]','t');
    INSERT INTO registered_projects VALUES('p','dir','등록','t',1,'{"trackMode":"custom"}');`);
  const updated = store.historySummary();
  assert.equal(updated.bySession.linked.projects.p.folder, 'dir/new');
  assert.equal(updated.bySession.r.projects.p.name, '등록');
  assert.equal(updated.projects[0].trackMode, 'custom');
  assert.equal(updated.projects[0].autoPush, true);
  db.exec('ROLLBACK');
  assert.deepEqual(store.historySummary(), summary);
});

test('page tuples and named query results alternate without leaking statement mode or mutable files', t => {
  const { db, store, add } = fixture(t);
  add('b', 'wait', null, { at: '2', root: 'pending' });
  add('a', 'done', [{ file: 'original' }], { at: '1', session: 'session', mode: 'full' });
  initVersionQueries(db);
  store.active.add('b');
  const first = store.list();
  const names = () => listRuns(db, '', 0, '', false, '', false, '');
  const rows = names();
  assert.equal(rows[1].id, 'a');
  assert.equal(rows[1].changes, '[{"file":"original"}]');
  for (const key of Object.keys(rows[1])) {
    if (key !== 'changes') assert.equal(first[1][key], rows[1][key], key);
  }
  assert.equal(first[0].status, '실행 중');
  assert.equal(first[1].status, '성공');
  assert.deepEqual(first[1].files, ['original']);
  first[1].files[0] = 'edited';
  store.active.clear();
  const next = store.list();
  assert.deepEqual(next[1].files, ['original']);
  assert.equal(next[0].status, '종료 기록 없음');
  assert.deepEqual(names(), rows);
});
