'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSnapshotGit } = require('../src/server/snapshot-git');

function fixture(t, versions = null) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sessions = { settings: {} }, jobs = new Map(), calls = [];
  function spawn(command, args, options) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const call = { command, args, options, child, kills: 0 };
    child.kill = () => { call.kills++; };
    calls.push(call);
    return child;
  }
  return { ...createSnapshotGit({ spawn, versions, sessions, jobs }), calls, sessions, jobs };
}

test('the automatic snapshot default follows work recording and reads current settings', () => {
  for (const versions of [null, {}]) {
    const sessions = { settings: {} };
    const { snapshotsOn } = createSnapshotGit({ versions, sessions });
    assert.equal(snapshotsOn(), !versions);
    for (const value of [true, false, null, 'true', 0, 1]) {
      sessions.settings = { snapshots: value };
      assert.equal(snapshotsOn(), versions ? value === true : value !== false);
    }
    delete sessions.settings.snapshots;
    assert.equal(snapshotsOn(), !versions);
  }
});

test('restore checks see the running jobs at the time of each request', () => {
  const jobs = new Map();
  const { activeJobs } = createSnapshotGit({ jobs });
  const a = { status: 'queued' }, b = { status: 'running' }, c = { status: 'done' };
  jobs.set(1, a).set(2, b).set(3, c);
  const first = activeJobs();
  assert.deepEqual(first, [b]);
  a.status = 'running';
  assert.deepEqual(activeJobs(), [a, b]);
  jobs.delete(2);
  assert.deepEqual(activeJobs(), [a]);
  a.status = 'done';
  assert.deepEqual(activeJobs(), []);
  assert.equal(first.length, 1);
});

test('Git gets separate arguments, the selected working folder and a private index per call', async t => {
  const { calls, git } = fixture(t);
  const original = process.env.GIT_INDEX_FILE;
  const args = ['cat-file', 'blob', 'rev:한 글 & two'];
  const a = git(args, { cwd: 'one', env: { GIT_INDEX_FILE: 'index A' } });
  const b = git(['status'], { cwd: 'two', env: { GIT_INDEX_FILE: 'index B' } });
  assert.equal(calls[0].command, 'git');
  const prefix = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath='];
  assert.deepEqual(calls[0].args, [...prefix, ...args]);
  assert.deepEqual(calls[1].args, [...prefix, 'status']);
  assert.equal(calls[0].options.cwd, 'one');
  assert.equal(calls[1].options.cwd, 'two');
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.shell, undefined);
  assert.equal(calls[0].options.env.GIT_INDEX_FILE, 'index A');
  assert.equal(calls[1].options.env.GIT_INDEX_FILE, 'index B');
  assert.equal(process.env.GIT_INDEX_FILE, original);
  calls[1].child.emit('close', 0);
  calls[0].child.emit('close', 0);
  assert.deepEqual(await a, await b);
});

test('binary output is byte-exact and split UTF-8 diagnostics are decoded after close', async t => {
  const { calls, git } = fixture(t);
  const result = git(['cat-file'], { cwd: 'one' });
  const { child } = calls[0];
  const bytes = Buffer.from([0, 255, 128, 195, 10, 13, 0]);
  const warning = 'git 경고 🔍\n';
  for (const byte of bytes) child.stdout.emit('data', Buffer.of(byte));
  for (const byte of Buffer.from(warning)) child.stderr.emit('data', Buffer.of(byte));
  child.emit('close', 7);
  assert.deepEqual(await result, { code: 7, out: bytes, err: warning });
  t.mock.timers.tick(61000);
  assert.equal(calls[0].kills, 0);
});

test('a synchronous spawn exception is returned as a failed result', async () => {
  const { git } = createSnapshotGit({ spawn() { throw Error('could not start'); } });
  assert.deepEqual(await git(['status'], { cwd: 'one' }), {
    code: -1, out: Buffer.alloc(0), err: 'could not start',
  });
});

test('an asynchronous spawn failure clears its timer and wins over a later close', async t => {
  const { calls, git } = fixture(t);
  for (const [reason, message] of [['spawn git ENOENT', 'git이 설치되어 있지 않습니다'], ['denied', 'denied']]) {
    const result = git(['status'], { cwd: 'one', timeout: 10 });
    const call = calls.at(-1);
    call.child.stdout.emit('data', Buffer.from('partial'));
    call.child.emit('error', Error(reason));
    t.mock.timers.tick(11);
    assert.equal(call.kills, 0);
    call.child.emit('close', 0);
    assert.deepEqual(await result, { code: -1, out: Buffer.alloc(0), err: message });
  }
});

test('the default minute and the longer add timeout are independent', async t => {
  const { calls, git } = fixture(t);
  const quick = git(['status'], { cwd: 'one' });
  const slow = git(['add', '-A'], { cwd: 'two', timeout: 180000 });
  t.mock.timers.tick(59999);
  assert.deepEqual(calls.map(x => x.kills), [0, 0]);
  t.mock.timers.tick(1);
  assert.deepEqual(calls.map(x => x.kills), [1, 0]);
  calls[0].child.emit('close', null);
  assert.equal((await quick).code, null);
  t.mock.timers.tick(120000);
  assert.deepEqual(calls.map(x => x.kills), [1, 1]);
  calls[1].child.emit('close', 1);
  assert.equal((await slow).code, 1);
});

test('a timeout still waits for the final output if the process already exited', async t => {
  const { calls, git } = fixture(t);
  const result = git(['diff'], { cwd: 'one', timeout: 18 });
  const { child } = calls[0];
  child.kill = () => { throw Error('already exited'); };
  t.mock.timers.tick(18);
  child.stdout.emit('data', Buffer.from('last'));
  child.emit('close', 0);
  assert.deepEqual(await result, { code: 0, out: Buffer.from('last'), err: '' });
});
