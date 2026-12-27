'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createJobQueue } = require('../src/server/job-queue');
const { T, current } = require('../src/server/i18n');

function fixture(parallel) {
  const AGENTS = ['claude', 'codex', 'antigravity'];
  const jobs = new Map(), running = {}, queues = {}, events = [], cards = new Map();
  for (const agent of AGENTS) { running[agent] = new Set(); queues[agent] = []; }
  const state = { settings: { parallel }, updating: false };
  const job = (id, root, extra = {}) => ({
    id, root, status: 'new', agent: 'claude', cwd: 'shared', text: id,
    child: { kill: () => events.push(['kill', id]) }, ...extra,
  });
  const api = createJobQueue({
    AGENTS, jobs, running, queues, getSettings: () => state.settings,
    jobRoot: j => j.root || j.group?.root || j.sessionId || (j.kind === 'fork' ? '' : j.resumeId) || '',
    isClaudeUpdating: () => state.updating,
    startJob(j) {
      assert.equal(jobs.get(j.id), j);
      running[j.agent].add(j);
      j.status = 'running';
      events.push(['start', j.id]);
      return j.id;
    },
    approvalsOf: id => cards.get(id) || [],
    approvalDecide: (...args) => events.push(['decide', ...args]),
    broadcast: (...args) => events.push(args), T,
  });
  function end(j) { j.status = 'done'; running[j.agent].delete(j); }
  return { ...api, state, job, end, jobs, running, queues, events, cards };
}

test('only the same agent and conversation wait, even in a shared writable folder', () => {
  const f = fixture(4);
  assert.equal(f.enqueue(f.job('a', 'one')), 'a');
  const next = f.job('b', 'one', { sendGroup: 'send', promptSource: { kind:'user' }, model: 'selected', effort: 'high' });
  assert.equal(f.enqueue(next), undefined);
  assert.deepEqual(f.events.at(-1), ['job.queued', {
    promptSource: { kind:'user' }, jobId: 'b', agent: 'claude', group: 'send', position: 1, reason: 'lane', cwd: 'shared',
    text: 'b', root: 'one', model: 'selected', effort: 'high',
  }]);
  assert.equal(f.enqueue(f.job('c', 'two')), 'c');
  assert.equal(f.enqueue(f.job('d', 'one', { agent: 'codex' })), 'd');
  assert.equal(f.enqueue(f.job('e', '', { kind: 'fork', resumeId: 'one' })), 'e');
  assert.deepEqual(f.queues.claude, [next]);
});

test('queued jobs keep their actual source before start or cancellation, even if their text is identical', () => {
  const f = fixture(1);
  f.enqueue(f.job('live', 'one'));
  const variants = [
    [{promptSource:{kind:'user'}}, {kind:'user'}],
    [{kind:'delegate', worker:{number:2}, delegateFromAgent:'codex', promptSource:{kind:'user'}}, {kind:'delegate', agent:'codex', number:2}],
    [{relayFrom:'one', relayBy:'user'}, {kind:'forward'}],
    [{kind:'review'}, {kind:'review'}], [{kind:'team'}, {kind:'team'}],
    [{kind:'schedule'}, {kind:'schedule'}], [{kind:'debate'}, {kind:'debate'}],
    [{relayBy:'agent', relayKind:'instruction'}, {kind:'peer'}], [{}, {kind:'system'}],
  ];
  for (const [n, [fields, source]] of variants.entries()) {
    const queued = f.job('queued-' + n, 'two', { text:'[위임] same', ...fields });
    f.enqueue(queued);
    assert.equal(queued.status, 'queued');
    assert.deepEqual(f.events.at(-1)[1].promptSource, source);
    assert.deepEqual(f.queuedView(queued, n + 1).promptSource, source);
    assert.deepEqual(queued.promptSource, source);
  }
});

test('a shared group serializes before a root exists, but work branches only consume capacity', () => {
  const f = fixture(2), group = {};
  const parent = f.job('p', '', { group }), branch = f.job('b', '', { group, branchOf: 'p' });
  f.enqueue(parent);
  assert.equal(f.blockedBy(f.job('a', '', { group })), 'lane');
  assert.equal(f.blockedBy(f.job('other', '', { group: {} })), null);
  assert.equal(f.enqueue(branch), 'b');
  assert.equal(f.blockedBy(f.job('c', '', { group, branchOf: 'p' })), 'limit');
  f.end(parent);
  assert.equal(f.blockedBy(f.job('d', '', { group })), null);
});

test('parallel capacity defaults to three and is clamped from one to four per agent', () => {
  for (const [parallel, count] of [[undefined, 3], [0, 3], ['invalid', 3], [-1, 1], ['2', 2], [6, 4]]) {
    const f = fixture(parallel);
    for (let n = 0; n <= count; n++) f.enqueue(f.job('j' + n, 'r' + n));
    assert.equal(f.running.claude.size, count);
    assert.equal(f.queues.claude[0].queuedWhy, 'limit');
    assert.equal(f.blockedBy(f.job('other', 'r0', { agent: 'antigravity' })), null);
  }
});

test('unlimited releases independent jobs for each model but retains same-session and update waits', () => {
  const f = fixture(4);
  for (const agent of Object.keys(f.running)) {
    for (let n = 0; n < 32; n++) f.enqueue(f.job(agent + n, 'r' + n, { agent }));
    f.enqueue(f.job(agent + '-next', 'r0', { agent }));
    assert.equal(f.running[agent].size, 4);
  }
  f.state.updating = true;
  f.state.settings.parallel = 'unlimited';
  f.pump();
  assert.equal(f.running.claude.size, 4);
  assert.equal(f.running.codex.size, 32);
  assert.equal(f.preemptJob(f.jobs.get('claude-next')).ok, false);
  f.state.updating = false;
  f.pump();
  for (const agent of Object.keys(f.running)) {
    assert.equal(f.running[agent].size, 32);
    assert.deepEqual(f.queues[agent].map(j => f.blockedBy(j)), ['lane']);
    assert.equal(f.enqueue(f.job(agent + '-new', '', { agent })), agent + '-new');
  }
  f.state.settings.parallel = 2;
  f.pump();
  assert.equal(f.running.codex.size, 33);
  assert.equal(f.blockedBy(f.job('another', '')), 'limit');
  assert.equal(f.events.some(([kind]) => kind === 'kill'), false);
});

test('Claude update takes precedence on reconnect and a new parallel setting is read on every pump', () => {
  const f = fixture(1), a = f.job('a', 'one'), b = f.job('b', 'two');
  f.enqueue(a);
  f.enqueue(b);
  const initial = f.events.at(-1)[1];
  assert.equal(initial.reason, 'limit');
  f.state.updating = true;
  assert.deepEqual(f.queuedView(b, 1), { ...initial, reason: 'update' });
  assert.equal(f.blockedBy(f.job('c', 'one')), 'update');
  assert.equal(f.enqueue(f.job('d', 'one', { agent: 'codex' })), 'd');
  f.state.settings = { parallel: 2 };
  f.pump();
  assert.equal(b.status, 'queued');
  f.state.updating = false;
  assert.deepEqual(f.queuedView(b, 1), initial);
  f.pump();
  assert.equal(b.status, 'running');
  assert.deepEqual(f.queues.claude, []);
});

test('pump reads replacement queues, removes stale entries and skips past blocked conversations', () => {
  const f = fixture(1);
  const jobs = ['one', 'one', 'two', 'three', 'four', 'four'].map((root, i) => f.job(String(i), root));
  for (const j of jobs) f.enqueue(j);
  f.queues.claude = f.queues.claude.filter(j => j !== jobs[2]);
  jobs[3].status = 'done';
  f.state.settings.parallel = 4;
  f.pump();
  assert.deepEqual(f.queues.claude, [jobs[1], jobs[5]]);
  assert.deepEqual([...f.running.claude], [jobs[0], jobs[4]]);
  assert.equal(f.queuedView(jobs[5], 2).position, 2);
});

test('preemption closes only matching approvals once and waits for process exit before the selected job starts', () => {
  const f = fixture(3), a = f.job('a', 'r'), other = f.job('x', 's');
  const earlier = f.job('b', 'r'), selected = f.job('c', 'r');
  for (const j of [a, other, earlier, selected]) f.enqueue(j);
  f.cards.set('a', [{ id: 'approve-a' }]);
  f.cards.set('x', [{ id: 'approve-x' }]);
  f.events.length = 0;
  const result = { ok: true, stopped: ['a'] };
  assert.deepEqual(f.preemptJob(selected), result);
  assert.deepEqual(f.preemptJob(selected), result);
  assert.deepEqual(f.queues.claude, [selected, earlier]);
  assert.deepEqual(f.events.map(e => e[0]), ['decide', 'job.note', 'kill', 'job.note']);
  assert.deepEqual(f.events[0], ['decide', 'approve-a', false, false,
    current() === 'en' ? 'Stopped: replaced by a new request' : '새 요청으로 전환되어 중단되었습니다']);
  assert.deepEqual(f.events[2], ['kill', 'a']);
  assert.equal(a.stopped && a.preempted, true);
  assert.equal(other.stopped, undefined);
  f.pump();
  assert.equal(selected.status, 'queued');
  f.end(a);
  f.pump();
  assert.equal(selected.status, 'running');
  assert.equal(earlier.status, 'queued');
  assert.deepEqual(f.preemptJob(selected), { ok: true, already: 'running', stopped: [] });
});

test('a capacity-only wait cannot interrupt another conversation and can start once a slot opens', () => {
  const f = fixture(1), a = f.job('a', 'one'), b = f.job('b', 'two');
  f.enqueue(a);
  f.enqueue(b);
  assert.equal(f.preemptJob(b).ok, false);
  assert.equal(a.stopped, undefined);
  assert.equal(f.preemptJob(null).ok, false);
  f.end(a);
  assert.deepEqual(f.preemptJob(b), { ok: true, stopped: [], started: true });
  assert.deepEqual(f.preemptJob(a), { ok: true, already: 'done', stopped: [] });
});

test('preemption tolerates an exited child and skips already interrupted targets and branches', () => {
  const f = fixture(4);
  const a = f.job('a', 'one', { child: { kill() { throw Error('gone'); } } });
  const b = f.job('b', 'two', { preempted: true }), branch = f.job('branch', 'one', { branchOf: 'a' });
  const incoming = f.job('c', 'one');
  for (const j of [a, b, branch, incoming]) f.enqueue(j);
  b.root = 'one';
  assert.deepEqual(f.preemptJob(incoming), { ok: true, stopped: ['a', 'b'] });
  assert.equal(branch.stopped, undefined);
  assert.equal(f.events.filter(e => e[0] === 'job.note').length, 2);
  assert.equal(f.events.some(e => e[0] === 'kill'), false);
});

test('lowering capacity must not stop an earlier turn if its replacement would still be blocked', () => {
  const f = fixture('unlimited');
  const a = f.job('a', 'one'), b = f.job('b', 'two'), next = f.job('a2', 'one');
  for (const job of [a, b, next]) f.enqueue(job);
  assert.equal(next.queuedWhy, 'lane');
  f.state.settings.parallel = 1;
  f.pump();
  assert.equal(f.events.at(-1)[1].reason, 'limit');
  assert.equal(f.preemptJob(next).ok, false);
  assert.equal(f.events.some(([kind]) => kind === 'kill'), false);
  assert.equal(a.stopped, undefined);
  f.end(b);
  f.pump();
  assert.equal(f.events.at(-1)[1].reason, 'lane');
  assert.deepEqual(f.preemptJob(next).stopped, ['a']);
});

test('the queue refreshes the reason and position when a different conversation takes the free slot', () => {
  const f = fixture(1);
  const a = f.job('first', 'one'), b = f.job('fresh', 'two'), c = f.job('next', 'one');
  for (const job of [a, b, c]) f.enqueue(job);
  assert.equal(b.queuedWhy, 'limit');
  assert.equal(c.queuedWhy, 'lane');
  f.end(a);
  f.pump();
  assert.equal(b.status, 'running');
  assert.equal(c.status, 'queued');
  assert.deepEqual(f.events.at(-1), ['job.queued', { ...f.queuedView(c, 1), reason: 'limit' }]);
  const before = f.events.length;
  f.pump();
  assert.equal(f.events.length, before);
  f.state.settings.parallel = 2;
  f.pump();
  assert.equal(c.status, 'running');
  assert.equal(b.status, 'running');
  assert.equal(f.events.some(([kind]) => kind === 'kill'), false);
});
