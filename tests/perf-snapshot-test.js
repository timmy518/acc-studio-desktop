'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { WorkVersions } = require('../src/versions/work-versions');
const { createSnapshotPool } = require('../src/versions/snapshot-service');

delete process.env.NAS_CATALOG_DIR;
delete process.env.WORK_VERSION_LIBRARY;
process.env.AGENTCHAT_DISABLE_AUTO_PUSH = '1';

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-scan-'));
  const area = path.join(tmp, 'area');
  const root = path.join(area, 'files');
  fs.mkdirSync(root, { recursive: true });
  const cwd = fs.realpathSync(root);
  const write = (name, data) => fs.writeFileSync(path.join(cwd, name), data);
  const store = new WorkVersions(path.join(tmp, 'db'), area);
  store.autoExcludes = [path.join(root, 'excluded')];
  store.snapshotPool = createSnapshotPool(store);
  const job = { id: 'one', agent: 'codex', root: 'group', text: 'test', cwd, editedPaths: [] };
  t.after(() => {
    store.snapshotPool.close();
    if (store.db.isOpen) store.db.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 });
  });
  return { store, job, cwd, write };
}

test('worker and direct tree match, preserve null prototypes and recheck content identity', async t => {
  const { store, job, cwd, write } = setup(t);
  fs.mkdirSync(path.join(cwd, 'excluded'));
  write('excluded/file', 'private');
  write('.env', 'not in snapshot');
  write('constructor', '');
  write('__proto__', Buffer.alloc(730000, 17));
  write('한글.txt', 'first');
  const backdated = new Date(Date.now() - 86400000);
  fs.utimesSync(path.join(cwd, '한글.txt'), backdated, backdated);
  const run = async () => {
    const prepared = await store.prepareTurnSnapshots(job, 'start', () => true);
    const result = prepared('run', cwd);
    assert.ok(result);
    assert.equal(prepared('run', cwd), undefined);
    return result.snapshot;
  };
  const first = await run();
  assert.deepEqual(first, store.snapshot(cwd));
  assert.equal(Object.getPrototypeOf(first.files), null);
  assert.deepEqual(Object.keys(first.files).sort(), ['__proto__', 'constructor', '한글.txt'].sort());
  assert.deepEqual(store.object(first.files.__proto__), Buffer.alloc(730000, 17));
  assert.deepEqual(await run(), first);
  write('한글.txt', 'other');
  fs.utimesSync(path.join(cwd, '한글.txt'), backdated, backdated);
  fs.renameSync(path.join(cwd, 'constructor'), path.join(cwd, 'new'));
  const second = await run();
  assert.deepEqual(second, store.snapshot(cwd));
  assert.notEqual(first.files['한글.txt'], second.files['한글.txt']);
  assert.equal(store.object(second.files['한글.txt']).toString(), 'other');
});

test('begin and finish use worker snapshots with short host transactions, immutable objects and a stable parent', async t => {
  const { store, job, cwd, write } = setup(t);
  write('file.txt', 'before');
  const open = await store.prepareTurnSnapshots(job, 'start', () => true);
  const direct = t.mock.method(store, 'snapshot', () => { throw Error('unexpected sync scan'); });
  job.version = store.begin(job, {}, {}, 'prompt', [], open);
  assert.equal(store.active.has(job.version), true);
  write('file.txt', 'after');
  job.editedPaths.push('file.txt');
  store.event(job.version, 'file.edited', { path: 'file.txt' });
  const closed = await store.prepareTurnSnapshots(job, 'finish');
  store.finish(job.version, job, { ok: true, answer: 'ok' }, closed);
  assert.equal(direct.mock.callCount(), 0);
  assert.equal(store.db.isTransaction, false);
  assert.equal(store.active.has(job.version), false);
  const record = store.record(job.version);
  assert.equal(record.folder, cwd);
  assert.equal(record.final.ok, true);
  assert.deepEqual(record.final.changes.map(x => x.file), ['file.txt']);
  assert.equal(store.object(record.initial.base.files['file.txt']).toString(), 'before');
  assert.equal(store.object(record.final.after.files['file.txt']).toString(), 'after');
  assert.equal(store.db.prepare('SELECT head FROM spaces WHERE folder=?').get(cwd).head, job.version);
});

test('a changed registration boundary invalidates a pending result, direct capture is outside the writer lock', async t => {
  const { store, job, cwd, write } = setup(t);
  write('kept', 'yes');
  write('remove', 'private');
  const prepared = await store.prepareTurnSnapshots(job, 'start', () => true);
  store.autoExcludes.push(path.join(cwd, 'remove'));
  const transactions = [];
  const fn = store.snapshot.bind(store);
  t.mock.method(store, 'snapshot', (...args) => { transactions.push(store.db.isTransaction); return fn(...args); });
  job.version = store.begin(job, {}, {}, 'prompt', [], prepared);
  store.finish(job.version, job, { ok: true, answer: 'ok' });
  assert.deepEqual(transactions, [false, false]);
  assert.deepEqual(Object.keys(store.record(job.version).initial.base.files), ['kept']);
});

test('registered baselines, concurrent claims, removals and unclaimed changes keep their attribution', async t => {
  const { store, job, cwd, write } = setup(t);
  store.registerProject({ projectId: 'p', folder: cwd, name: 'test', trackMode: 'full' });
  const b = { ...job, id: 'two', root: 'other', agent: 'claude', editedPaths: [] };
  write('a', '1'); write('b', '2');
  for (const j of [job, b]) {
    const ready = await store.prepareTurnSnapshots(j, 'start', () => false);
    j.watchedMeta = {};
    j.watchedBaselines = store.captureRegisteredBaselines(null, j, ready);
    assert.equal(j.watchedBaselines.length, 1);
  }
  write('a', 'changed'); write('unknown', 'x');
  fs.unlinkSync(path.join(cwd, 'b'));
  job.editedPaths.push('a'); store.watchClaim(job, 'a');
  b.editedPaths.push('b'); store.watchClaim(b, 'b');
  for (const j of [job, b]) {
    const ready = await store.prepareTurnSnapshots(j, 'finish');
    const rows = store.commitWatchedChanges(j.watchedBaselines, j, {}, {}, 'prompt', { ok: true }, ready);
    assert.deepEqual(rows.map(r => r.changedFiles), [j.editedPaths]);
    assert.deepEqual(store.record(rows[0].version).final.unknown.map(c => c.file), ['unknown']);
    store.watchEnd(j);
  }
});

test('queued captures of the same workspace follow committed heads without recapturing on the host', async t => {
  const { store, job, write } = setup(t);
  const jobs = [job, { ...job, id: 'two', root: 'other', agent: 'claude', editedPaths: [] },
    { ...job, id: 'three', root: 'third', agent: 'antigravity', editedPaths: [] }];
  const direct = t.mock.method(store, 'snapshot', () => { throw Error('unexpected sync scan'); });
  for (const j of jobs) write(j.id, 'before');
  await Promise.all(jobs.map(async j => {
    const ready = await store.prepareTurnSnapshots(j, 'start', () => true);
    j.version = store.begin(j, {}, {}, 'prompt', [], ready);
  }));
  for (const j of jobs) {
    write(j.id, 'after ' + j.id);
    j.editedPaths.push(j.id);
    store.event(j.version, 'file.edited', { path: j.id });
    store.watchClaim(j, j.id);
  }
  await Promise.all(jobs.map(async j => {
    const ready = await store.prepareTurnSnapshots(j, 'finish');
    store.finish(j.version, j, { ok: true, answer: 'ok' }, ready);
  }));
  assert.equal(direct.mock.callCount(), 0);
  for (const j of jobs) {
    const { initial, final } = store.record(j.version);
    assert.equal(final.ok, true);
    assert.deepEqual(final.changes.map(c => c.file), [j.id]);
    assert.equal(store.object(initial.base.files[j.id]).toString(), 'before');
    assert.equal(store.object(final.after.files[j.id]).toString(), 'after ' + j.id);
  }
});

test('queued scans discard changed exclusions and finished scans still reject a newer head', async t => {
  const { store, job, write, cwd } = setup(t);
  write('file', 'ok');
  const first = store.prepareTurnSnapshots(job, 'start', () => true);
  const next = store.prepareTurnSnapshots(job, 'start', () => true);
  store.autoExcludes.push(path.join(cwd, 'file'));
  for (const ready of await Promise.all([first, next])) assert.equal(ready('run', cwd), undefined);
  store.autoExcludes.pop();
  const open = await store.prepareTurnSnapshots(job, 'start', () => true);
  job.version = store.begin(job, {}, {}, 'prompt', [], open);
  const close = await store.prepareTurnSnapshots(job, 'finish');
  store.finish(job.version, job, { ok: true }, close);
  const headCheck = await store.prepareTurnSnapshots(job, 'start', () => true);
  store.db.prepare('UPDATE spaces SET head = NULL WHERE folder = ?').run(cwd);
  assert.equal(headCheck('run', cwd), undefined);
});

test('worker flushes bounded immutable batches before exposing the tree, including duplicate objects', async t => {
  const { store, job, cwd, write } = setup(t);
  for (let i = 0; i < 142; i++) write('a' + i, Buffer.alloc(9012, i % 71));
  write('large', Buffer.alloc(801728, 177));
  const prepared = await store.prepareTurnSnapshots(job, 'start', () => true);
  const tree = prepared('run', cwd).snapshot;
  assert.equal(Object.keys(tree.files).length, 143);
  for (const [file, key] of Object.entries(tree.files)) {
    assert.deepEqual(store.object(key), fs.readFileSync(path.join(cwd, file)));
  }
  assert.deepEqual(tree, store.snapshot(cwd));
});

test('a rejected write rolls back the batch and cannot leave a cached but missing file', async t => {
  const { store, job, cwd, write } = setup(t);
  write('x', 'ok'); write('y', 'reject'); write('z', 'also ok');
  store.db.exec(`CREATE TRIGGER reject_test BEFORE INSERT ON objects WHEN length(NEW.body)=6
    BEGIN SELECT RAISE(ABORT, 'test write failure'); END`);
  const blocked = await store.prepareTurnSnapshots(job, 'start', () => true);
  assert.equal(blocked('run', cwd), undefined);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM objects').get().n, 0);
  store.db.exec('DROP TRIGGER reject_test');
  const retry = await store.prepareTurnSnapshots(job, 'start', () => true);
  const tree = retry('run', cwd).snapshot;
  assert.deepEqual(Object.keys(tree.files).sort(), ['x', 'y', 'z']);
  assert.equal(store.object(tree.files.y).toString(), 'reject');
});

test('worker errors release a lane and a closed pool cannot hold work', async t => {
  const { store, job, cwd, write } = setup(t);
  write('one', 'ok');
  let count = 0;
  store.snapshotPool.close();
  store.snapshotPool = createSnapshotPool(store, { lanes: 1, start() {
    count++;
    return Object.assign(new EventEmitter(), {
      ref() {}, unref() {}, terminate: async () => {},
      postMessage() { queueMicrotask(() => this.emit('error', Error('worker stopped'))); },
    });
  } });
  const [a, b] = await Promise.all([store.prepareTurnSnapshots(job, 'start', () => true),
    store.prepareTurnSnapshots(job, 'start', () => true)]);
  assert.equal(count, 2);
  assert.equal(a('run', cwd), undefined);
  job.version = store.begin(job, {}, {}, 'prompt', [], b);
  assert.deepEqual(Object.keys(store.record(job.version).initial.base.files), ['one']);
  store.snapshotPool.close();
  assert.equal(await store.snapshotPool.submit('run', cwd, []), null);
});
