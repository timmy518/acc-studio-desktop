'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWindowEvents, createWindowStatus } = require('../src/server/window-status');

function endpoint({ checkAuth, blocked = false } = {}) {
  const req = Object.assign(new EventEmitter(), { checkAuth, headers: {} });
  const res = Object.assign(new EventEmitter(), {
    frames: [], blocked, ends: 0,
    writeHead(status) { assert.equal(status, 200); },
    write(message) { this.frames.push(message); return !this.blocked; },
    end() { this.ends++; },
    destroy() { this.ends++; this.destroyed = true; },
  });
  return { req, res };
}

function connect(events, opts, replay = () => {}) {
  const { req, res } = endpoint(opts);
  events.connect(req, res, replay);
  return { req, res };
}

function detached({ req, res }) {
  assert.equal(res.ends, 1);
  assert.deepEqual(req.eventNames(), []);
  assert.deepEqual(res.eventNames(), []);
}

test('blocked replay and live decisions keep the exact wire order over multiple drains', () => {
  const events = createWindowEvents({});
  const replay = send => {
    send('job.start', { jobId: 'job', replay: true });
    send('jobs.snapshot', { active: ['job'] });
    send('approval.ask', { id: 'old' });
  };
  const slow = connect(events, { blocked: true }, replay);
  const fast = connect(events, {}, replay);
  const messages = [
    ['job.text', { text: 'one\ntwo' }], ['job.step', { step: { kind: 'tool' } }],
    ['approval.done', { id: 'old' }], ['user.prompt', { id: 'q' }],
    ['user.prompt.done', { id: 'q' }], ['approval.ask', { id: 'new' }],
    ['approval.done', { id: 'new' }], ['job.done', { ok: true }],
  ];
  for (const [type, data] of messages) events.broadcast(type, data);
  messages[0][1].text = 'later';
  events.ping();
  assert.deepEqual(slow.res.frames, [': connected\n\n']);
  assert.equal(fast.res.frames.length, 5 + messages.length);
  for (let i = 0; i < 4; i++) {
    assert.equal(slow.res.listenerCount('drain'), 1);
    slow.res.emit('drain');
    assert.equal(slow.res.frames.length, i + 2);
  }
  slow.res.blocked = false;
  slow.res.emit('drain');
  assert.equal(slow.res.listenerCount('drain'), 0);
  assert.deepEqual(slow.res.frames, fast.res.frames.slice(0, -1));
  events.broadcast('job.text', { text: 'next' });
  assert.equal(slow.res.frames.at(-1), 'event: job.text\ndata: {"text":"next"}\n\n');
});

test('revocation, errors and cancellation dispose queued frames and hooks', () => {
  const events = createWindowEvents({});
  for (const action of ['aborted', 'close', 'error', 'finish', 'revoke', 'expired', 'auth-error', 'write-error']) {
    let allowed = true;
    const stream = connect(events, { blocked: true, checkAuth() {
      if (!allowed && action === 'auth-error') throw Error('revoked');
      return allowed;
    } });
    const { req, res } = stream;
    events.broadcast('user.prompt', { id: 'pending' });
    allowed = false;
    if (action === 'revoke') events.pruneRevoked();
    else if (action === 'expired' || action === 'auth-error') res.emit('drain');
    else if (action === 'aborted') req.emit(action);
    else if (action === 'write-error') {
      allowed = true;
      res.write = () => { throw Error('gone'); };
      res.emit('drain');
    } else res.emit(action);
    detached(stream);
    res.emit('drain');
    events.ping();
    assert.equal(res.frames.length, 1);
  }
});

test('timeout, byte and count limits disconnect only the slow reader', t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const events = createWindowEvents({});
  const { res: fast } = connect(events);
  const stuck = connect(events, { blocked: true });
  t.mock.timers.tick(61000);
  events.ping();
  detached(stuck);
  const large = connect(events, { blocked: true });
  const chunk = { text: '\uac00'.repeat(512 * 1024) };
  for (let i = 0; i < 11; i++) events.broadcast('job.text', chunk);
  detached(large);
  const many = connect(events, { blocked: true });
  for (let i = 0; i < 16385; i++) events.broadcast('job.text', { i });
  detached(many);
  events.broadcast('job.done', { ok: true });
  assert.equal(fast.frames.length, 1 + 1 + 11 + 16385 + 1);
  assert.equal(fast.ends, 0);
});

test('no audience skips serialization while version records remain intact', () => {
  const recorded = [];
  const events = createWindowEvents({
    jobs: new Map([['job', { version: 'v' }]]),
    versions: { event: (...args) => recorded.push(args) },
  });
  let count = 0;
  const data = { jobId: 'job', id: 'id', tool: 'tool', summary: 'title', toJSON() { count++; return {}; } };
  events.broadcast('approval.ask', data);
  assert.deepEqual(recorded, [['v', 'approval.ask', { id: 'id', tool: 'tool', summary: 'title' }]]);
  let allowed = true;
  connect(events, { checkAuth: () => allowed });
  allowed = false;
  events.broadcast('job.text', data);
  assert.equal(count, 0);
  connect(events);
  connect(events);
  events.broadcast('job.text', data);
  assert.equal(count, 1);
});

test('opt-in IDs restart on fresh snapshots, never replaying another stream by ID', () => {
  const events = createWindowEvents({});
  let cards = [{ id: 'first' }];
  const status = createWindowStatus({
    windowEvents: events, AGENTS: [], pendingApprovals: () => cards,
    access: { authed: req => req.allowed },
  });
  function open(query, allowed, lastId) {
    const { req, res } = endpoint();
    req.allowed = allowed;
    req.headers['last-event-id'] = lastId;
    const url = new URL('/api/events' + query, 'http://test');
    status.match(req, url)(req, res, url);
    return res.frames.slice(1);
  }
  const legacy = open('', true);
  assert.equal(legacy[0], 'event: jobs.snapshot\ndata: {"active":[]}\n\n');
  const old = open('?seq=1', true);
  const id = /^id: (.+)\.1\n/.exec(old[0])[1];
  assert.deepEqual(old, legacy.map((frame, i) => 'id: ' + id + '.' + (i + 1) + '\n' + frame));
  events.broadcast('term.output', { text: 'private' });
  cards = [{ id: 'second' }];
  assert.deepEqual(open('?seq=1', false, id + '.1'), []);
  const fresh = open('?seq=1', true, id + '.1');
  assert.equal(fresh.length, 2);
  assert.ok(!fresh.join('').includes(id));
  assert.match(fresh[0], /^id: .+\.1\nevent: jobs\.snapshot/);
  assert.match(fresh[1], /^id: .+\.2\nevent: approval\.ask\ndata: {"id":"second"}\n\n$/);
});

test('journal signal shares one async stat, backs off offline and drops probes after the last close', async () => {
  const { createJournalSignal } = require('../src/server/journal-signal');
  const sent = [], pending = [], stopped = [];
  let next, starts = 0;
  const signal = createJournalSignal('file', changed => sent.push(changed), {
    stat: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    every: (fn, ms) => { assert.equal(ms, 1500); next = fn; return ++starts; },
    cancel: x => stopped.push(x),
  });
  assert.equal(starts, 0);
  signal.subscribe();
  signal.subscribe();
  assert.equal(starts, 1);
  async function tick(st) {
    const request = next();
    await next();
    assert.equal(pending.length, 1);
    if (st) pending.shift().resolve(st); else pending.shift().reject(Error('offline'));
    await request;
  }
  await tick({ size: 1n, mtimeNs: 1n });
  await tick({ size: 1n, mtimeNs: 1n });
  await tick({ size: 1n, mtimeNs: 1n });
  await tick({ size: 1n, mtimeNs: 2n });
  await tick();
  await tick({ size: 1n, mtimeNs: 2n });
  assert.deepEqual(sent, [true, false, true, true]);
  const stale = next();
  signal.unsubscribe();
  assert.deepEqual(stopped, []);
  signal.unsubscribe();
  assert.deepEqual(stopped, [1]);
  signal.subscribe();
  pending.shift().resolve({ size: 3n });
  await stale;
  assert.equal(sent.length, 4);
  await tick({ size: 3n });
  assert.equal(sent.length, 5);
  signal.unsubscribe();
  assert.deepEqual(stopped, [1, 2]);
});

test('log notifications require explicit subscription and live authorization, and survive backpressure', t => {
  let notify, count = 0;
  t.mock.method(require('../src/server/journal-signal'), 'createJournalSignal', (_file, send) => {
    notify = send;
    return { subscribe: () => count++, unsubscribe: () => count-- };
  });
  const events = createWindowEvents({ journal: 'test' });
  const legacy = connect(events);
  const opted = endpoint({ blocked: true });
  let ok = true;
  events.connect(opted.req, opted.res, () => {}, () => ok, true, true);
  assert.equal(count, 1);
  notify(true);
  assert.equal(opted.res.frames.length, 1);
  opted.res.blocked = false;
  opted.res.emit('drain');
  notify(false);
  assert.match(opted.res.frames[1], /^id: .+\.1\nevent: entries\.status\ndata: true\n\n$/);
  notify(false);
  assert.match(opted.res.frames[2], /data: false\n\n$/);
  ok = false;
  notify(true);
  detached(opted);
  assert.equal(count, 0);
  assert.equal(opted.res.frames.length, 3);
  assert.equal(legacy.res.frames.length, 1);
  legacy.req.emit('close');
});
