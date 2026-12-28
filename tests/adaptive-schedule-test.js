'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const os = require('node:os');

const MiB = 1024 * 1024;
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function machine(t, cores = 8) {
  const m = { cores, heapLimit: 2048, heapFree: 1024, total: 16384, free: 8192, available: 8192, limit: 0, load: 0, loop: 0, time: 0, probes: 0 };
  t.mock.method(os, 'availableParallelism', () => { m.probes++; return m.cores; });
  t.mock.method(require('node:v8'), 'getHeapStatistics', () =>
    ({ heap_size_limit: m.heapLimit * MiB, total_available_size: m.heapFree * MiB }));
  t.mock.method(os, 'totalmem', () => m.total * MiB);
  t.mock.method(os, 'freemem', () => m.free * MiB);
  t.mock.method(process, 'availableMemory', () => m.available * MiB);
  t.mock.method(process, 'constrainedMemory', () => m.limit * MiB);
  t.mock.method(os, 'loadavg', () => {
    if (m.fail) throw Error('probe failed');
    return [m.load, 0, 0];
  });
  t.mock.method(performance, 'eventLoopUtilization', () => ({ utilization: m.loop }));
  t.mock.method(performance, 'now', () => m.time);
  // Each case starts with a cold measurement window and no running workers.
  for (const file of ['server/resource-budget', 'versions/worker-lanes',
    'versions/history-reader', 'versions/snapshot-service']) {
    const id = require.resolve('../src/' + file);
    const saved = require.cache[id];
    delete require.cache[id];
    t.after(() => { if (saved) require.cache[id] = saved; else delete require.cache[id]; });
  }
  m.budget = require('../src/server/resource-budget').resourceBudget;
  m.sample = changes => {
    Object.assign(m, changes);
    m.time += 5000;
    return m.budget();
  };
  return m;
}

function workers() {
  const all = [], sent = [];
  function start() {
    const w = Object.assign(new EventEmitter(), {
      stopped: 0, ref() {}, unref() {},
      async terminate() { this.stopped++; },
      postMessage(input) { sent.push(input); },
      reply(value) { this.emit('message', value); },
    });
    all.push(w);
    return w;
  }
  return { all, sent, start };
}

const store = () => ({
  db: { isOpen: true, location: () => __filename, prepare: () => ({ get: () => ({ data_version: 1, n: 0 }) }) },
  active: new Set(),
});

test('lazy, cached and immutable budgets respect CPU affinity, pressure and recovery', t => {
  const m = machine(t);
  assert.equal(m.probes, 0);
  const high = m.budget();
  assert.deepEqual(high, { level: 'high', lanes: 2, readLanes: 2 });
  assert.ok(Object.isFrozen(high));
  m.time = 4999;
  m.cores = 1;
  for (let i = 0; i < 1000; i++) assert.equal(m.budget(), high);
  assert.equal(m.probes, 1);
  assert.deepEqual(m.sample(), { level: 'low', lanes: 1, readLanes: 2 });
  assert.equal(m.sample({ cores: 4 }).lanes, 1);
  assert.deepEqual(m.sample(), { level: 'normal', lanes: 2, readLanes: 2 });
  assert.equal(m.sample({ cores: 8 }).level, 'normal');
  assert.equal(m.sample().level, 'high');
  assert.equal(m.sample({ load: 8 }).level, 'low');
  assert.equal(m.sample({ load: 0 }).level, 'low');
  assert.equal(m.sample().level, 'high');
  assert.equal(m.sample({ loop: 0.95 }).level, 'low');
});

test('process limits, physical and free memory, zero headroom and failing probes', t => {
  const m = machine(t, 2);
  assert.deepEqual(m.budget(), { level: 'low', lanes: 2, readLanes: 2 });
  assert.equal(m.sample({ cores: 12, limit: 1024 }).lanes, 1);
  assert.equal(m.sample({ limit: 0, total: 1024 }).lanes, 1);
  assert.equal(m.sample({ total: 16384, free: 256 }).lanes, 1);
  assert.equal(m.sample({ free: 8192, available: 0 }).lanes, 1);
  m.sample({ available: 8192 });
  assert.equal(m.sample().level, 'high');
  m.fail = true;
  assert.deepEqual(m.sample(), { level: 'low', lanes: 1, readLanes: 1 });
  assert.equal(m.budget().lanes, 1);
});

test('shrinking busy snapshot lanes preserves folder order and queued boundary validation', async t => {
  const m = machine(t, 4);
  const { all, start, sent } = workers();
  const pool = require('../src/versions/snapshot-service').createSnapshotPool(store(), { start });
  t.after(pool.close);
  const checked = [];
  const submit = (mode, folder) => pool.submit(mode, folder, [], () => {
    checked.push(mode);
    if (mode === 'b2') throw Error('changed boundary');
    return true;
  });
  const a = submit('a1', 'a'), b = submit('b1', 'b');
  const a2 = submit('a2', 'a'), b2 = submit('b2', 'b');
  m.sample({ cores: 1 });
  const c = submit('c1', 'c');
  assert.deepEqual(sent.map(x => x.mode), ['a1', 'b1']);
  all[0].reply('a1');
  await nextTurn();
  assert.equal(all[0].stopped, 1);
  assert.deepEqual(checked, []);
  all[0].reply('late');
  all[1].reply('b1');
  await nextTurn();
  assert.equal(sent.at(-1).mode, 'a2');
  all[1].reply('a2');
  await nextTurn();
  await nextTurn();
  assert.equal(sent.at(-1).mode, 'c1');
  all[1].reply('c1');
  assert.deepEqual(await Promise.all([a, b, a2, b2, c]), ['a1', 'b1', 'a2', null, 'c1']);
  assert.deepEqual(checked, ['a2', 'b2', 'c1']);
  m.sample({ cores: 4 });
  m.sample();
  const d = submit('d', 'd'), e = submit('e', 'e');
  assert.equal(all.length, 3);
  pool.close();
  assert.deepEqual(await Promise.all([d, e]), [null, null]);
  assert.deepEqual(all.map(w => w.stopped), [1, 1, 1]);
});

test('late exits cannot affect a replacement and close releases pending scans and timers', async t => {
  machine(t, 1);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { all, start } = workers();
  const pool = require('../src/versions/worker-lanes').createLanes({ spawn: start });
  t.after(pool.close);
  const first = pool.submit('a', 1), second = pool.submit('b', 2);
  assert.equal(all.length, 1);
  all[0].emit('error', Error('failed'));
  all[0].emit('exit', 1);
  all[0].reply('late');
  all[1].reply(2);
  assert.deepEqual(await Promise.all([first, second]), [null, 2]);
  t.mock.timers.tick(4999);
  assert.equal(all[1].stopped, 0);
  t.mock.timers.tick(1);
  assert.equal(all[1].stopped, 1);
  const a = pool.submit('a', 3), b = pool.submit('a', 4, () => true);
  all[2].reply(3);
  pool.close();
  await nextTurn();
  t.mock.timers.tick(90000);
  assert.deepEqual(await Promise.all([a, b, pool.submit('a', 5)]), [3, null, null]);
  assert.deepEqual(all.map(w => w.stopped), [1, 1, 1]);
});

test('both idle workers are released on normal and high budgets', async t => {
  const m = machine(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createLanes } = require('../src/versions/worker-lanes');
  for (const [cores, idle] of [[8, 30000], [4, 15000]]) {
    m.sample({ cores });
    const { all, start } = workers();
    const pool = createLanes({ spawn: start });
    t.after(pool.close);
    const answers = Promise.all([pool.submit('a', 1), pool.submit('b', 2)]);
    all[0].reply(1);
    all[1].reply(2);
    assert.deepEqual(await answers, [1, 2]);
    t.mock.timers.tick(idle / 2);
    assert.deepEqual(all.map(w => w.stopped), [0, 1]);
    t.mock.timers.tick(idle / 2);
    assert.deepEqual(all.map(w => w.stopped), [1, 1]);
  }
});

test('fixed lane and idle options survive resource pressure, including postMessage failures', async t => {
  machine(t, 1);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { all, start } = workers();
  const pool = require('../src/versions/snapshot-service').createSnapshotPool(store(), { start, lanes: 2, idle: 123 });
  t.after(pool.close);
  const a = pool.submit('run', 'a', []), b = pool.submit('run', 'b', []);
  assert.equal(all.length, 2);
  all[0].reply(1);
  all[1].reply(2);
  assert.deepEqual(await Promise.all([a, b]), [1, 2]);
  all[0].postMessage = () => { throw Error('failed to clone'); };
  assert.equal(await pool.submit('run', 'a', []), null);
  assert.equal(all[0].stopped, 1);
  t.mock.timers.tick(122);
  assert.equal(all[1].stopped, 0);
  t.mock.timers.tick(1);
  assert.equal(all[1].stopped, 1);
});

test('overlapping reads may use two workers on one CPU, but must shed one under low memory', async t => {
  const m = machine(t, 1);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { all, start, sent } = workers();
  const reader = require('../src/versions/history-reader').createHistoryReader(store(), { start });
  t.after(reader.close);
  const read = () => reader.query('record', ['id']);
  const answer = { value: { final: { ok: true } } };
  const a = read();
  assert.equal(all.length, 1);
  const b = read();
  assert.equal(all.length, 2);
  all[1].reply(answer);
  all[0].reply(answer);
  await Promise.all([a, b]);
  t.mock.timers.tick(2500);
  assert.deepEqual(all.map(w => w.stopped), [0, 1]);
  m.sample({ available: 240 });
  const c = read(), d = read();
  assert.equal(sent.length, 3);
  assert.equal(all.length, 2);
  all[0].reply(answer);
  assert.equal(sent.length, 4);
  all[0].reply(answer);
  await Promise.all([c, d]);
  t.mock.timers.tick(5000);
  assert.deepEqual(all.map(w => w.stopped), [1, 1]);
});

test('history cache shrinks under pressure, coalesces safely and expires independently of workers', async t => {
  const m = machine(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { all, start } = workers();
  let reads = 0;
  const reader = require('../src/versions/history-reader').createHistoryReader(store(), {
    start() {
      const w = start();
      w.postMessage = ({ args }) => {
        reads++;
        const text = args[1] === 5 ? 'x'.repeat(130 * 1024) : String(args[1]);
        queueMicrotask(() => w.reply({ value: [{ ok: true, text }] }));
      };
      return w;
    },
  });
  t.after(reader.close);
  const list = (page, term = '') => reader.query('list', [term, page]);
  const pages = await Promise.all([list(1), list(1)]);
  pages[0][0].text = '';
  assert.equal(pages[1][0].text, '1');
  await list(2);
  await list(1);
  assert.equal(reads, 2);
  m.sample({ available: 128 });
  await list(1);
  await list(2);
  await list(1);
  assert.equal(reads, 5);
  await list(5);
  await list(5);
  await list(1, 'search');
  await list(1, 'search');
  assert.equal(reads, 9);
  t.mock.timers.tick(5000);
  assert.equal(all[0].stopped, 1);
  await list(1);
  assert.equal(reads, 9);
  t.mock.timers.tick(10001);
  await list(1);
  assert.equal(reads, 10);
  reader.close();
  t.mock.timers.tick(90000);
  assert.deepEqual(all.map(w => w.stopped), [1, 1]);
});

test('a small heap and low headroom override a large host without oscillating on recovery', t => {
  const m = machine(t, 12);
  assert.equal(m.budget().level, 'high');
  assert.equal(m.sample({ heapLimit: 384, heapFree: 300 }).level, 'low');
  assert.deepEqual(m.sample({ heapLimit: 192, heapFree: 120 }), { level: 'low', lanes: 1, readLanes: 2 });
  assert.deepEqual(m.sample({ heapFree: 32 }), { level: 'low', lanes: 1, readLanes: 1 });
  assert.equal(m.sample({ heapLimit: 2048, heapFree: 800 }).readLanes, 1);
  assert.equal(m.sample().level, 'high');
});
