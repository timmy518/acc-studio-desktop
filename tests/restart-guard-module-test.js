'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const childProcess = require('node:child_process');
const { CHECKED_MODULES, createRestartGuard } = require('../src/server/restart-guard');

const entry = path.join(__dirname, '..', 'src', 'server', 'live-view.js');
const make = (jobs = new Map()) => createRestartGuard({ jobs, entry, T: (...args) => args });

test('queued and running jobs take priority over holds, and job state is read on each request', () => {
  const job = { status: 'done' };
  const { holdWork, busyReason } = make(new Map([[1, job]]));
  assert.equal(busyReason(), '');
  const release = holdWork('between steps');
  for (const status of ['queued', 'running']) {
    job.status = status;
    assert.deepEqual(busyReason(), ['진행 중인 작업이 끝난 뒤 다시 시작하세요']);
  }
  job.status = 'failed';
  assert.equal(busyReason(), 'between steps');
  release();
  assert.equal(busyReason(), '');
});

test('holds keep insertion order and release only their own conversation reference', () => {
  const { holdWork, busyReason, underWayRoot } = make();
  const a = holdWork('first', 'shared');
  const b = holdWork('second', 'shared');
  const c = holdWork('third');
  const d = holdWork('last', 'other');
  assert.deepEqual([...underWayRoot.values()], ['shared', 'shared', 'other']);
  assert.equal(busyReason(), 'first');
  assert.equal(make().busyReason(), '');
  a();
  a();
  d();
  assert.equal(busyReason(), 'second');
  assert.deepEqual([...underWayRoot.values()], ['shared']);
  b();
  assert.equal(underWayRoot.size, 0);
  assert.equal(busyReason(), 'third');
  c();
  assert.equal(busyReason(), '');
});

test('the timer releases the conversation before handing off to the next step', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { later, busyReason, underWayRoot } = make();
  const events = [];
  later(50, 'debate', () => events.push([busyReason(), underWayRoot.size]), 'root');
  t.mock.timers.tick(49);
  assert.equal(busyReason(), 'debate');
  assert.deepEqual([...underWayRoot.values()], ['root']);
  assert.deepEqual(events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(events, [['', 0]]);
});

test('early release leaves the scheduled callback intact', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { later, busyReason, underWayRoot } = make();
  let calls = 0;
  const release = later(10, 'pending', () => { calls++; }, 'root');
  release();
  assert.equal(busyReason(), '');
  assert.equal(underWayRoot.size, 0);
  t.mock.timers.tick(20);
  assert.equal(calls, 1);
});

function preflight(t, { pid = '1234', failure, probe } = {}) {
  const old = process.env.AGENT_CHAT_LOOP_PID;
  t.after(() => {
    if (old === undefined) delete process.env.AGENT_CHAT_LOOP_PID;
    else process.env.AGENT_CHAT_LOOP_PID = old;
  });
  process.env.AGENT_CHAT_LOOP_PID = pid;
  const checked = [], probes = [];
  t.mock.method(childProcess, 'spawnSync', (bin, args, options) => {
    checked.push({ bin, args, options });
    return failure?.(checked.length) || { status: 0 };
  });
  t.mock.method(process, 'kill', (id, signal) => {
    probes.push([id, signal]);
    if (probe) throw Object.assign(new Error(probe), { code: probe });
    return true;
  });
  return { checked, probes, result: make().restartBlocker() };
}

test('the entry and modules are checked in order before probing the autostart loop', t => {
  const { checked, probes, result } = preflight(t);
  assert.equal(result, null);
  assert.deepEqual(checked, [entry, ...CHECKED_MODULES.map(name => path.join(path.dirname(entry), name))].map(file => ({
    bin: process.execPath, args: ['--check', file], options: { encoding: 'utf8', windowsHide: true, timeout: 30000 },
  })));
  assert.deepEqual(probes, [[1234, 0]]);
});

test('the first syntax error blocks force and reports five nonempty lines', t => {
  const failure = i => i === 3 && { status: 1, stderr: '  one \r\n  \n two \nthree\nfour\nfive\nsix\n' };
  const { checked, probes, result } = preflight(t, { failure });
  assert.equal(checked.length, 3);
  assert.deepEqual(probes, []);
  assert.equal(result.forceable, false);
  assert.deepEqual(result.error.slice(1), [CHECKED_MODULES[1], 'one two three four five']);
});

test('an entry error is identified by basename and its detail is limited to 400 characters', t => {
  const failure = () => ({ status: 1, stderr: 'x'.repeat(410) });
  const { checked, result } = preflight(t, { failure });
  assert.equal(checked.length, 1);
  assert.equal(result.forceable, false);
  assert.deepEqual(result.error.slice(1), ['live-view.js', 'x'.repeat(400)]);
});

test('a failed checker launch is distinct from a syntax error and later files are still checked', t => {
  const failure = i => {
    if (i === 1) throw new Error('spawn');
    if (i === 2) return { error: new Error('timeout'), status: null };
    return { status: 1 };
  };
  const { result } = preflight(t, { failure });
  assert.deepEqual(result.error.slice(1), [CHECKED_MODULES[1], '']);
});

test('an absent loop id gives a forceable warning without probing a process', t => {
  const { result, probes } = preflight(t, { pid: '' });
  assert.equal(result.forceable, true);
  assert.match(result.error[0], /acc-studio-autostart\.vbs/);
  assert.deepEqual(probes, []);
});

test('a missing loop process gives a forceable warning', t => {
  const { result, probes } = preflight(t, { probe: 'ESRCH' });
  assert.equal(result.forceable, true);
  assert.deepEqual(probes, [[1234, 0]]);
});

test('a loop that exists but does not allow a probe is treated as alive', t => {
  const { result, probes } = preflight(t, { probe: 'EPERM' });
  assert.equal(result, null);
  assert.deepEqual(probes, [[1234, 0]]);
});

test('exit is scheduled half a second after accepting a restart', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const exits = [];
  t.mock.method(process, 'exit', code => exits.push(code));
  t.mock.method(console, 'log', () => {});
  make().scheduleExit();
  t.mock.timers.tick(499);
  assert.deepEqual(exits, []);
  t.mock.timers.tick(1);
  assert.deepEqual(exits, [0]);
});

test('a late disk recovery holds an already accepted restart until the last write', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const exits = [];
  t.mock.method(process, 'exit', code => exits.push(code));
  t.mock.method(console, 'log', () => {});
  const guard = make();
  guard.scheduleExit();
  const release = guard.holdWork('recovery');
  t.mock.timers.tick(500);
  t.mock.timers.tick(500);
  assert.deepEqual(exits, []);
  release();
  t.mock.timers.tick(500);
  assert.deepEqual(exits, [0]);
});
