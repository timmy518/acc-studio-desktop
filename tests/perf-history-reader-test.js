'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { Worker } = require('node:worker_threads');
const { createHistoryReader } = require('../src/versions/history-reader');
const { createVersionAssets } = require('../src/server/version-assets');
const { WorkVersions } = require('../src/versions/work-versions');
const { timed, record, summary } = require('../src/server/service-timing');

delete process.env.NAS_CATALOG_DIR;
delete process.env.WORK_VERSION_LIBRARY;
process.env.AGENTCHAT_DISABLE_AUTO_PUSH = '1';

function fixture(t, fallback = false) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-reads-'));
  const v = new WorkVersions(tmp, tmp);
  const file = v.db.location();
  const { dev, ino } = fs.statSync(file, { bigint: true });
  const inputs = [];
  const reader = createHistoryReader(v, {
    start() {
      if (fallback) throw Error('unavailable');
      const w = new Worker(require.resolve('../src/versions/history-worker'), {
        execArgv: [], workerData: { file, dev, ino, kind: 'acc-read' },
      });
      w.on('message', data => inputs.push(data != null));
      return w;
    },
  });
  const db = new DatabaseSync(file);
  t.after(() => {
    reader.close();
    db.close();
    v.db.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  });
  function put(id, initial, final) {
    v.db.prepare('INSERT INTO runs VALUES(?,?,?,NULL,?,?,?)').run(
      id, tmp, 'p', '2026', JSON.stringify({ job: id, request: id, root: 'root',
        agent: 'codex', base: { files: {}, skipped: [] }, ...initial }),
      final ? JSON.stringify({ after: { files: {}, skipped: [] }, ok: true, changes: [], ...final }) : null
    );
  }
  return { v, db, reader, inputs, put };
}

test('read-only history methods preserve response JSON, ordering, active status and error text', async t => {
  const { v, reader, inputs, put } = fixture(t);
  put('child', { parentJob: 'parent' }, {});
  put('review', { reviewOf: 'parent' }, {});
  put('parent', { concurrent: ['child'] }, { changes: [{ file: '간단.txt' }] });
  put('running', {});
  v.active.add('running');
  const methods = [['list'], ['list', '간단', 0, '', true, 'p'], ['record', 'parent'],
    ['file', 'parent', 'file'], ['definition', 'parent'], ['historySummary'],
    ['compareFiles', 'parent', new URLSearchParams({ view: 'list' })]];
  for (const [method, ...args] of methods) {
    const expected = await v[method](...args);
    const actual = await reader.query(method, args);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), method);
  }
  assert.deepEqual(v.record('parent').related.map(item => item.id), ['child', 'review']);
  assert.equal(inputs.length, methods.length);
  assert.ok(inputs.every(Boolean), 'every method ran in a worker');
  let original;
  try { v.record('missing'); } catch (error) { original = error.message; }
  await assert.rejects(reader.query('record', ['missing']), e => e.message === original);
  await assert.rejects(reader.query('material', ['parent', 'missing']));
  await assert.rejects(reader.query('fork', ['parent', 'before']), /Unknown history query/);
  const first = await reader.query('list', []);
  v.active.delete('running');
  const second = await reader.query('list', []);
  assert.notEqual(first[0].status, second[0].status);
});

test('coalescing, reviews, updates from old writers, detach and rollback do not leak stale history', async t => {
  const { v, db, reader, inputs, put } = fixture(t);
  put('a', {}, { changes: [{ file: 'before' }] });
  const list = () => reader.query('list', []);
  const pages = await Promise.all(Array.from({ length: 15 }, list));
  assert.equal(inputs.length, 1);
  pages[0][0].files.length = 0;
  assert.deepEqual((await list())[0].files, ['before']);
  db.prepare('INSERT INTO reviewed_changes VALUES(?,?,?,?,?)').run('a', 't', '[]', '[{"file":"after"}]', '2026');
  assert.deepEqual((await list())[0].files, ['after']);
  assert.deepEqual(v.completionRecord('a').final.changes, v.record('a').final.changes);
  assert.equal((await reader.query('historySummary', [])).bySession.root.changeRuns, 1);
  v.db.exec('BEGIN');
  put('b', {}, {});
  assert.equal((await list()).length, 2);
  v.db.exec('ROLLBACK');
  assert.equal((await list()).length, 1);
  db.prepare('INSERT INTO detached_versions VALUES(?,?,NULL,?,?)').run('a', 't', 'test', '2026');
  assert.deepEqual(await list(), []);
  const summary = await reader.query('historySummary', []);
  assert.equal(Object.getPrototypeOf(summary.bySession), null);
  assert.deepEqual(Object.keys(summary.bySession), []);
});

test('missing worker keeps the direct path', async t => {
  const { v, reader, put } = fixture(t, true);
  put('a', {}, {});
  assert.deepEqual(await reader.query('list', []), v.list());
});

test('version assets track replacement, support gzip, and never reuse a deleted source', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-assets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const send = createVersionAssets(dir, 4567);
  const file = path.resolve(dir, 'versions.html');
  async function get() {
    let reply;
    await send({ method: 'GET', headers: { 'accept-encoding': 'gzip' } }, {
      writeHead(status, headers) { reply = { status, headers }; },
      end(body) { reply.body = zlib.gunzipSync(body).toString(); },
    }, 'versions.html');
    return reply;
  }
  fs.writeFileSync(file, 'old');
  const pair = await Promise.all([get(), get()]);
  assert.equal(pair[0].body, 'old');
  assert.equal(pair[1].headers['Cache-Control'], 'no-store');
  fs.writeFileSync(file + '.next', 'new');
  fs.renameSync(file + '.next', file);
  assert.equal((await get()).body, 'new');
  fs.unlinkSync(file);
  await assert.rejects(get(), /ENOENT/);
});

test('diagnostics contain only timing and a fixed label, including failures, in a bounded window', () => {
  const channel = require('node:diagnostics_channel').channel('acc.performance');
  const samples = [];
  const listener = value => samples.push(value);
  channel.subscribe(listener);
  try {
    const receive = timed('test.timing', function(value) { assert.equal(this.n, 2); return value; });
    assert.equal(receive.call({ n: 2 }, 'private'), 'private');
    assert.throws(() => timed('test.timing', () => { throw Error('private'); })());
    for (let i = 1; i <= 128; i++) record('test.timing', i);
    assert.deepEqual(summary()['test.timing'], { count: 130, window: 128, p50: 64, p95: 122, p99: 127 });
    assert.equal(samples.length, 130);
    assert.ok(samples.every(value => Object.keys(value).join() === 'operation,ms'));
    assert.equal(JSON.stringify(samples).includes('private'), false);
  } finally { channel.unsubscribe(listener); }
});

test('a turn starting as a worker opens the database never looks finished', async t => {
  const { v, put } = fixture(t);
  const file = v.db.location(), { dev, ino } = fs.statSync(file, { bigint: true });
  let published = false;
  const reader = createHistoryReader(v, { start() {
    const worker = new Worker(require.resolve('../src/versions/history-worker'), {
      execArgv: [], workerData: { file, dev, ino, kind: 'acc-read' },
    });
    const post = worker.postMessage.bind(worker);
    worker.postMessage = input => {
      if (!published) {
        published = true;
        put('started', {});
        v.active.add('started');
      }
      post(input);
    };
    return worker;
  } });
  t.after(() => reader.close());
  const list = await reader.query('list', ['started']);
  assert.deepEqual(list, v.list('started'));
  assert.equal(list[0].status, '실행 중');
});

test('HTTP timings omit dynamic routes, private arguments and expired operation history', () => {
  const { routeLabel, recentTimings } = require('../src/server/service-timing');
  assert.equal(routeLabel('/api/meta'), 'http.meta');
  assert.equal(routeLabel('/api/meta?name=private'), undefined);
  assert.equal(routeLabel('/api/work-versions/identifier'), undefined);
  for (let i = 0; i < 20; i++) record('http.sessions', 100 + i);
  const recent = recentTimings();
  assert.equal(recent.length, 8);
  assert.ok(recent.every(x => x.operation === 'http.sessions' && x.ms >= 112 && x.ago >= 0));
});

test('per-attempt timings separate queue, preparation, provider, stream and publication without job content', t => {
  const { turns } = require('../src/server/service-timing');
  const events = [];
  const ch = require('node:diagnostics_channel').channel('acc.performance');
  const receive = event => events.push(event);
  ch.subscribe(receive);
  t.after(() => ch.unsubscribe(receive));
  const job = Object.freeze({ text: 'private-test-content' });
  turns.queue(job);
  turns.start(job);
  turns.dispatch(job);
  turns.text(job);
  turns.text(job);
  turns.finish(job);
  turns.finish(job);
  turns.text(job);
  turns.published(job);
  turns.published(job);
  assert.deepEqual(events.map(e => e.operation), ['turn.queue', 'turn.prepare', 'turn.firstText', 'turn.provider', 'turn.stream', 'turn.persist']);
  assert.ok(events.every(e => Number.isFinite(e.ms) && e.ms >= 0 && Object.keys(e).length === 2));
  assert.ok(!JSON.stringify(events).includes(job.text));
  const ms = name => events.find(e => e.operation === name).ms;
  assert.ok(Math.abs(ms('turn.provider') - ms('turn.firstText') - ms('turn.stream')) < 0.001);
  events.length = 0;
  turns.start(job);
  turns.dispatch(job);
  turns.finish(job);
  turns.published(job);
  assert.deepEqual(events.map(e => e.operation), ['turn.prepare', 'turn.provider', 'turn.persist']);
});
