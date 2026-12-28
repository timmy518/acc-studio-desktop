'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const { setImmediate: turn } = require('node:timers/promises');

// Never discover tools, contact Tailscale, bind sockets or launch an agent.
const bins = require('../src/studio/ops/studio-bins');
const findBin = bins.findBin;
bins.findBin = () => null;
const { ClusterCoordinator, STALE_MS } = require('../src/cluster/cluster-coordinator');
const { createWorker } = require('../src/cluster/worker-agent');
bins.findBin = findBin;
const { createClusterRoutes } = require('../src/server/cluster-routes');

function fixture() {
  const cluster = new ClusterCoordinator({ token: 'fixture' });
  let probes = 0;
  const routes = createClusterRoutes({
    cluster, isLoopback: req => !!req.local, workRemoteOk: req => req.allowed,
    readBody: req => JSON.stringify(req.body),
    json: (_, status, data) => ({ status, data }),
    capabilities: () => ({ probe: ++probes }),
  });
  async function send(op, body, { headers = {}, local, allowed, res = {} } = {}) {
    const req = { method: op === 'status' ? 'GET' : 'POST', body, local, allowed,
      headers: { 'x-cluster-token': 'fixture', ...headers } };
    const url = { pathname: '/api/cluster/' + op };
    return (routes.matchWorker(req, url) || routes.matchWindow(req, url))(req, res, url);
  }
  return { cluster, send };
}

test('minimal heartbeat is opt-in and preserves auth, errors, registration and worker state', async () => {
  const { send, cluster } = fixture();
  const body = { workerId: 'w', models: { codex: [{ slug: 'm', levels: ['high'] }] } };
  const headers = { prefer: 'return=minimal' };
  const denied = { 'x-cluster-token': 'wrong' };
  assert.deepEqual(await send('heartbeat', body, { headers: { ...headers, ...denied } }),
    await send('heartbeat', body, { headers: denied }));
  assert.equal((await send('heartbeat', body, { headers: { ...headers, ...denied } })).status, 403);
  assert.deepEqual(await send('heartbeat', body, { headers }), await send('heartbeat', body));
  assert.equal((await send('heartbeat', body, { headers })).status, 404);
  const register = await send('register', body, { headers });
  assert.equal(register.data.worker.workerId, 'w');
  assert.deepEqual(await send('heartbeat', { ...body, activeJobs: 2 }, { headers }),
    { status: 200, data: { ok: true } });
  assert.equal(cluster.workers.get('w').activeJobs, 2);
  const full = await send('heartbeat', { workerId: 'w' });
  assert.deepEqual(full.data.worker.models.codex[0].levels, ['high']);
  assert.deepEqual(full.data.worker, register.data.worker);
});

test('status shares probes only, and scheduling and polling skip completed history', async t => {
  let now = 100, cpuCalls = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(os, 'cpus', () => { cpuCalls++; return [{}, {}]; });
  const { cluster: c, send } = fixture();
  c.registerWorker({ workerId: 'w', cpus: 3 });
  const history = [];
  for (let i = 0; i < 2000; i++) {
    const task = c.enqueueTask();
    c.completeTask(task.taskId, 'w', { ok: true, result: i });
    history.push(task);
  }
  const scans = t.mock.method(c.tasks, 'values');
  const local = await send('status', {}, { local: true, allowed: true });
  assert.equal(local.data.clusterTokenHint, 'fixture');
  local.data.tailscale.peers.push({});
  assert.deepEqual(local.data.tasks, history.slice(-50).reverse());
  assert.equal((await c.waitTask(history[0].taskId)).result, 0);
  c.heartbeat('w', { memFreeMb: 42 });
  const poll = c.pollTask('w');
  const task = c.enqueueTask();
  assert.equal(await poll, task);
  for (let i = 0; i < 100; i++) {
    const { data } = await send('status', {}, { allowed: true });
    assert.equal(data.tasks[0], task);
    assert.equal(data.totalCpus, 3);
    assert.equal(data.totalMemFreeMb, 42);
    assert.equal(data.capabilities.probe, 1);
    assert.equal(data.tailscale.peers.length, 0);
    assert.ok(!('clusterTokenHint' in data));
  }
  assert.equal((await send('status')).status, 403);
  assert.equal(cpuCalls, 1);
  assert.equal(scans.mock.callCount(), 0);
  now += 5001;
  assert.equal((await send('status', {}, { allowed: true })).data.capabilities.probe, 2);
  assert.equal(cpuCalls, 2);
});

test('capacity, stable ties, disconnects and stale running vs assigned work', async () => {
  const c = new ClusterCoordinator();
  const info = { workerId: 'w', maxJobs: 2 };
  const w = c.registerWorker(info);
  const a = c.enqueueTask(), b = c.enqueueTask(), d = c.enqueueTask();
  assert.equal(d.status, 'queued');
  assert.equal(await c.pollTask('w'), a);
  const done = c.waitTask(a.taskId);
  w.lastSeenMs -= STALE_MS + 1;
  c.pruneStale();
  assert.equal((await done).status, 'failed');
  assert.equal(b.status, 'queued');
  assert.equal(b.requeuedFrom, 'w');
  c.registerWorker({ ...info, maxJobs: 1 });
  assert.equal(await c.pollTask('w'), b);
  assert.equal(d.status, 'queued');
  c.unregisterWorker('w');
  c.registerWorker(info);
  assert.equal(await c.pollTask('w'), b);
  assert.equal(await c.pollTask('w'), d);
  assert.throws(() => c.completeTask(b.taskId, 'other', { ok: true }));
  c.completeTask(b.taskId, 'w', { ok: true });
  assert.throws(() => c.completeTask(b.taskId, 'w', { ok: true }));
  c.completeTask(d.taskId, 'w', { ok: true });
  c.registerWorker({ ...info, workerId: 'x' });
  assert.equal(c.pickWorker({}).workerId, 'w');
  assert.equal(c.pickWorker({}, new Set(['w'])).workerId, 'x');
  c.heartbeat('x', { memFreeMb: 1 });
  assert.equal(c.pickWorker({}).workerId, 'x');
  c.heartbeat('x', { activeJobs: 1 });
  assert.equal(c.pickWorker({}).workerId, 'w');
});

test('closed polls cannot consume work and empty waiter lists are released', async () => {
  const { cluster: c, send } = fixture();
  c.registerWorker({ workerId: 'w' });
  const res = new EventEmitter();
  const closed = send('poll', { workerId: 'w' }, { res });
  await turn();
  assert.equal(c.pollWaiters.size, 1);
  res.emit('close');
  assert.equal(await closed, undefined);
  assert.equal(c.pollWaiters.size, 0);
  const polls = Array.from({ length: 100 }, () => c.pollTask('w'));
  const tasks = polls.map(() => c.enqueueTask());
  assert.deepEqual(await Promise.all(polls), tasks);
  assert.equal(c.pollWaiters.size, 0);
  const last = c.pollTask('w');
  c.unregisterWorker('w');
  assert.equal(await last, null);
  assert.equal(c.pollWaiters.size, 0);
  await Promise.all([
    assert.rejects(c.waitTask(tasks[0].taskId, 1), /시간 초과/),
    new Promise(resolve => setTimeout(resolve, 5))
  ]);
  assert.equal(c.waiters.size, 0);
});

test('busy worker wakes for reconnect and completion, accepts legacy and minimal heartbeat replies', async t => {
  const calls = [], task = { taskId: 't', kind: 'agent', payload: { stream: true } };
  const gate = Promise.withResolvers();
  const idle = Promise.withResolvers();
  let beat, polls = 0, beats = 0;
  t.mock.method(global, 'setInterval', fn => { beat = fn; return { unref() {}, ref() {} }; });
  t.mock.method(global, 'fetch', async (url, options) => {
    const op = url.split('/').pop(), body = JSON.parse(options.body);
    calls.push({ op, body, headers: options.headers });
    let data = { ok: true };
    if (op === 'register') data.worker = body;
    if (op === 'heartbeat') {
      if (++beats === 1) data.worker = { workerId: 'w' };
      if (beats === 3) return { ok: false, status: 404, text: async () => '{"error":"미등록 워커입니다."}' };
    }
    if (op === 'poll') data.task = ++polls === 1 ? task : await idle.promise;
    if (op === 'approval') data.choice = 'decline';
    return { ok: true, text: async () => JSON.stringify(data) };
  });
  const worker = createWorker({
    coordinator: 'https://example.test', workerId: 'w', token: 'fixture',
    maxJobs: 1, workDir: __dirname, models: { codex: [{ slug: 'm' }] },
    agentExecutor: async ({ emitLine, requestApproval }) => {
      for (let i = 0; i < 12; i++) emitLine(JSON.stringify({ _cx: 'tool', i }));
      await requestApproval({ kind: 'codex-card' });
      await gate.promise;
      emitLine('{"_cx":"text","text":"첫째"}');
      emitLine('{"_cx":"text","text":"second"}');
    },
  });
  try {
    await worker.start();
    await turn();
    for (let i = 0; i < 3; i++) {
      await beat();
      await turn();
      assert.equal(polls, 1);
      assert.equal(calls.filter(c => c.op === 'register').length, i === 2 ? 2 : 1);
    }
    const registrations = calls.filter(c => c.op === 'register');
    assert.equal(registrations[1].body.activeJobs, 1);
    assert.deepEqual(registrations[1].body.models, registrations[0].body.models);
    gate.resolve();
    await turn();
    assert.equal(polls, 2);
    for (const c of calls) {
      assert.equal(c.headers['X-Cluster-Token'], 'fixture');
      assert.equal(c.headers.Prefer, c.op === 'heartbeat' ? 'return=minimal' : undefined);
    }
    assert.deepEqual(calls.filter(c => ['stream', 'approval', 'complete'].includes(c.op))
      .map(c => c.body.lines?.length ?? c.op), [10, 2, 'approval', 2, 'complete']);
    assert.equal(calls.find(c => c.op === 'complete').body.result.answer, '첫째\n\nsecond');
  } finally {
    gate.resolve();
    await worker.stop();
    idle.resolve(null);
  }
});
