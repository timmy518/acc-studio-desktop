'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTurnCompletion } = require('../src/server/turn-completion');

function fixture(fields = {}) {
  const events = [], timers = [];
  const track = (name, result) => (...args) => { events.push([name, ...args]); return result; };
  const job = {
    id: 'j1', agent: 'claude', sessionId: 's1', root: 'r1', cwd: 'work',
    status: 'running', startedAt: '2026-01-02T00:00:00.000Z', text: 'request', text_out: 'partial',
    ...fields,
  };
  const sessions = { created: {}, byFolder: {} }, snapshots = [{ id: 'snap' }];
  const jobs = new Map([[job.id, job]]), running = { [job.agent]: new Set([job]) };
  const versions = {
    finish: track('version'), watchEnd: track('release'),
    commitWatchedChanges: track('watched', []), commitTouchedEdits: track('touched', []),
    record: track('record', { project: 'p', folder: 'work', final: { changes: [{ file: 'f' }] } }),
    getRegisteredProject: track('registered', { name: 'P' }),
  };
  const deps = {
    sessions, skey: (a, dir) => a + '|' + dir, stripContext: s => s.replace('[context]', ''),
    markBranchSession: track('branch'), toolsHeadVer: () => 4, linkSession: track('link'), saveSessions: track('save'),
    approvalsOf: track('approvals', [{ id: 'a' }, { id: 'b' }]), approvalDecide: track('close'),
    versions, AUTO_EXCLUDES: ['secret'], fileJournal: { capture: track('capture'), stop: track('stop') },
    jobRoot: j => j.root, recordTurnFiles: track('files'), recordTurnSteps: j => track('steps')(j.end),
    recordUsage: (j, u) => track('usage')(j.ok, u), ctxFinish: track('ctx'), turnCtx: { finish: track('finishCtx') },
    tcToolOn: j => !!j.tool, snapshotStore: { list: () => snapshots }, saveSnapshots: track('snapshots'),
    flushPreNotes: track('notes'), broadcast: (name, body) => track(name)(body),
    userPrompts: { cancel: track('cancel') }, releaseJob: track('releaseJob'), onJobFault: track('fault'),
    running, messenger: { jobEnded: track('notify') }, pump: () => track('pump')(running[job.agent].size),
    maybeAutoReview: track('review'), refresh: track('refresh'), maybeAutoName: async j => track('name')(j),
    jobs, setTimer: (fn, ms) => timers.push({ fn, ms }),
  };
  const finish = result => createTurnCompletion(deps).finishJob(job, result);
  const all = name => events.filter(e => e[0] === name);
  return { job, deps, events, timers, sessions, snapshots, jobs, running, versions, finish, all,
    done: () => all('job.done')[0][1], names: () => events.map(e => e[0]) };
}

test('a result and exit complete once, close approvals and release the slot before pumping', () => {
  const f = fixture();
  f.job.onDone = () => f.events.push(['callback']);
  const { finishJob } = createTurnCompletion(f.deps);
  finishJob(f.job, { ok: true, finalText: 'answer' });
  finishJob(f.job, { ok: false, error: 'late' });
  assert.deepEqual(f.names(), [
    'cancel', 'branch', 'link', 'save', 'approvals', 'close', 'close', 'release', 'files', 'steps', 'usage', 'ctx',
    'job.done', 'releaseJob', 'notify', 'pump', 'review', 'callback',
  ]);
  assert.deepEqual(f.all('close').map(e => e.slice(1, 4)), [['a', false, false], ['b', false, false]]);
  assert.equal(f.done().end, 'ok');
  assert.equal(f.done().finalText, 'answer');
  assert.equal(f.job.error, null);
  assert.equal(f.all('pump')[0][1], 0);
  assert.deepEqual(f.timers.map(t => t.ms), [4000, 600000]);
  f.timers[0].fn();
  assert.deepEqual(f.names().slice(-2), ['refresh', 'name']);
  assert.ok(f.jobs.has('j1'));
  f.timers[1].fn();
  assert.equal(f.jobs.size, 0);
});

function assertReleased(f) {
  assert.equal(f.job.status, 'done');
  assert.equal(f.running.claude.has(f.job), false);
  assert.deepEqual(f.all('cancel'), [['cancel', f.job]]);
  assert.deepEqual(f.all('close').map(e => e[1]), ['a', 'b']);
  assert.deepEqual(f.all('releaseJob'), [['releaseJob', f.job]]);
  assert.deepEqual(f.all('pump'), [['pump', 0]]);
  assert.ok(f.names().indexOf('releaseJob') < f.names().indexOf('pump'));
  assert.equal(f.all('job.done').length, 1);
}

test('a failed write is visible, does not trigger rollback and cannot strand the generation', async t => {
  t.mock.method(console, 'error', () => {});
  for (const key of ['publishMessages', 'saveSessions', 'recordTurnFiles', 'recordTurnSteps', 'recordUsage', 'ctxFinish', 'saveSnapshots']) {
    const f = fixture({ snapshot: { id: 'snap' } });
    const fail = () => { f.events.push(['write']); throw Object.assign(Error('disk full'), { code: 'ENOSPC' }); };
    if (key !== 'publishMessages') f.deps[key] = fail;
    if (key === 'recordTurnSteps') f.versions.prepareTurnSnapshots = async () => null;
    const { finishJob } = createTurnCompletion(f.deps);
    const first = finishJob(f.job, { ok: true, finalText: 'answer' }, key === 'publishMessages' ? fail : undefined);
    finishJob(f.job, { ok: false, error: 'late exit' });
    await first;
    assertReleased(f);
    assert.equal(f.all('write').length, 1);
    assert.equal(f.all('fault').length, 0);
    assert.equal(f.done().ok, false, key);
    assert.equal(f.done().end, 'error');
    assert.match(f.done().error, /disk full/);
    assert.equal(f.done().finalText, 'answer');
    if (key === 'recordTurnFiles') assert.equal(f.all('steps')[0][1], 'error');
  }
});

test('a completion bug reports the original error once before releasing the owner', t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture({ stopped: true });
  const bug = new TypeError('broken record');
  f.deps.recordTurnFiles = () => { throw bug; };
  f.deps.onJobFault = (job, err) => { f.events.push(['fault', job, err]); throw Error('offline'); };
  f.finish({ ok: false, error: 'stop requested' });
  assertReleased(f);
  assert.deepEqual(f.all('fault'), [['fault', f.job, bug]]);
  assert.ok(f.names().indexOf('fault') < f.names().indexOf('releaseJob'));
  assert.equal(f.done().end, 'stopped');
  assert.match(f.done().error, /stop requested/);
});

test('a broken completion listener reports a fault without replaying a saved result', t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture({ version: 'v' });
  const bug = new ReferenceError('broken listener');
  const send = f.deps.broadcast;
  f.deps.broadcast = (...args) => { send(...args); throw bug; };
  f.versions.prepareTurnSnapshots = () => {
    finishJob(f.job, { ok: false, error: 'duplicate' });
    throw Error('use synchronous snapshot');
  };
  const { finishJob } = createTurnCompletion(f.deps);
  finishJob(f.job, { ok: true });
  assertReleased(f);
  assert.equal(f.done().ok, true);
  assert.equal(f.job.end, 'ok');
  assert.equal(f.all('version').length, 1);
  assert.equal(f.all('steps').length, 1);
  assert.deepEqual(f.all('fault'), [['fault', f.job, bug]]);
  assert.ok(f.names().indexOf('fault') < f.names().indexOf('releaseJob'));
});

test('a failing approval, notification or release cannot skip the remaining cleanup or change the result', t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture({ preNotes: ['ready'], watchedBaselines: [1], watchedMeta: {}, fileJournal: 'watch' });
  f.versions.commitWatchedChanges = () => [{ version: 'one', projectName: 'P', changedFiles: ['f'] }];
  const failAfter = fn => (...args) => { fn(...args); throw Error('offline'); };
  f.deps.userPrompts.cancel = failAfter(f.deps.userPrompts.cancel);
  for (const key of ['approvalDecide', 'flushPreNotes', 'broadcast', 'releaseJob', 'pump']) {
    f.deps[key] = failAfter(f.deps[key]);
  }
  f.job.onDone = () => f.events.push(['callback']);
  f.finish({ ok: true });
  assertReleased(f);
  assert.equal(f.all('release').length, 1);
  assert.equal(f.all('stop').length, 1);
  assert.equal(f.all('callback').length, 1);
  assert.equal(f.all('fault').length, 0);
  assert.equal(f.done().end, 'ok');
});

test('a delayed completion faults its original generation and leaves no draining owner after publication', async t => {
  t.mock.method(console, 'error', () => {});
  const { createRouter } = require('../src/server/generation-router');
  const original = { handlers: {} };
  let current = original;
  const faults = [];
  const { dispatch, draining } = createRouter(() => current, owner => faults.push(owner));
  const f = fixture();
  const starts = [];
  original.handlers.startJob = job => {
    starts.push(job);
    f.running.claude.add(job);
    job.status = 'running';
  };
  const gate = Promise.withResolvers();
  f.versions.prepareTurnSnapshots = () => gate.promise;
  original.handlers.finishJob = createTurnCompletion({
    ...f.deps, releaseJob: dispatch.releaseJob, onJobFault: dispatch.onJobFault,
    recordTurnSteps() { throw new ReferenceError('broken writer'); },
    broadcast() { throw new TypeError('broken notification'); },
  }).finishJob;
  dispatch.startJob(f.job);
  current = { handlers: {} };
  assert.deepEqual(starts, [f.job]);
  assert.equal(dispatch.ownerOf(f.job), original.handlers);
  const finishing = dispatch.finishJob(f.job, { ok: true });
  dispatch.finishJob(f.job, { ok: false, error: 'late' });
  assert.equal(draining(), 1);
  gate.resolve(null);
  await finishing;
  assert.deepEqual(faults, [original]);
  assert.equal(f.job.ok, false);
  assert.equal(dispatch.ownerOf(f.job), undefined);
  assert.equal(draining(), 0);
  assert.deepEqual(f.all('pump'), [['pump', 0]]);
});

test('the step and event agree on cancellation, stop, preemption, timeout and failure', () => {
  for (const [fields, end] of [
    [{ status: 'new', stopped: true }, 'cancelled'], [{ status: 'queued', stopped: true }, 'cancelled'],
    [{ stopped: true }, 'stopped'], [{ preempted: true, stopped: true }, 'preempted'],
    [{ timedOut: true, stopped: true }, 'timeout'], [{}, 'error'],
  ]) {
    const f = fixture({ ...fields, preNotes: ['pending'] });
    f.finish({ ok: false, error: 'interrupted' });
    assert.equal(f.job.end, end);
    assert.equal(f.all('steps')[0][1], end);
    assert.equal(f.done().end, end);
    assert.equal(f.done().finalText, 'partial');
    assert.equal(f.names().indexOf('notes'), f.names().indexOf('job.done') - 1);
  }
});

test('failed conversations keep the first request without the attached context', () => {
  const f = fixture({ text: '[context]  hello\n\nworld   ' + 'a'.repeat(200) });
  f.finish({ ok: false });
  assert.equal(f.sessions.quiet.s1.request, 'hello world ' + 'a'.repeat(108));
  assert.equal(f.sessions.quiet.s1.at, f.job.startedAt);
  assert.equal(f.sessions.turnStart.s1, f.job.startedAt);
  assert.equal(f.sessions.byFolder['claude|work'].session_id, 's1');
  const next = fixture();
  next.sessions.quiet = f.sessions.quiet;
  next.finish({ ok: false });
  assert.equal(next.sessions.quiet.s1.request, 'hello world ' + 'a'.repeat(108));
});

test('delegates, Studio jobs and jobs without a session keep their distinct session rules', () => {
  for (const fields of [{ kind: 'delegate' }, { studio: true }, { sessionId: null }]) {
    const f = fixture(fields);
    f.deps.versions = null;
    f.finish({ ok: false });
    assert.equal(f.sessions.quiet, undefined);
    assert.equal(!!f.sessions.byFolder['claude|work'], !!fields.studio);
    assert.equal(!!f.sessions.created.s1, fields.sessionId !== null);
    assert.equal(f.all('save').length, fields.sessionId === null ? 0 : 1);
  }
});

test('resumed sessions inherit matching tool instruction versions outside debates', () => {
  for (const [fields, v, n] of [[{}, 4, 3], [{ toolsHeadSent: true }, 3, 1], [{}, 3, undefined], [{ debateId: 'd' }, 4, undefined]]) {
    const f = fixture({ agentTools: true, resumeId: 'old', fork: true, ...fields });
    f.sessions.toolsSeen = { old: { v, n: 2 } };
    f.finish({ ok: true });
    assert.equal(f.sessions.toolsSeen.s1?.n, n);
    assert.equal(f.done().forkedFrom, 'old');
  }
});

test('session histories only shrink after crossing their individual limits', () => {
  const history = (n, record) => Object.fromEntries(Array.from({ length: n }, (_, i) => {
    const at = '2000-' + String(i).padStart(5, '0');
    return ['id' + i, record ? { at } : at];
  }));
  for (const over of [0, 1]) {
    const f = fixture({ agentTools: true, toolsHeadSent: true, tc: {}, tool: true });
    f.sessions.toolsSeen = history(999 + over, true);
    f.sessions.turnStart = history(999 + over, false);
    f.sessions.tcSessions = history(1999 + over, false);
    f.finish({ ok: true });
    for (const [name, limit] of [['toolsSeen', 500], ['turnStart', 500], ['tcSessions', 1000]]) {
      const map = f.sessions[name];
      assert.equal(Object.keys(map).length, over ? limit : 2 * limit);
      assert.equal(!!map.id0, !over);
      assert.ok(map.s1);
    }
    const failed = fixture();
    failed.sessions.quiet = history(999 + over, true);
    failed.finish({ ok: false });
    assert.equal(Object.keys(failed.sessions.quiet).length, over ? 500 : 1000);
  }
});

test('a version failure overrides success before steps, usage and context are recorded', () => {
  const f = fixture({ version: 'v', tc: {}, watchedBaselines: ['base'], watchedMeta: {}, modelSeen: 'observed' });
  f.versions.finish = () => { throw new Error('write failed'); };
  const usage = { input: 7, model: 'fallback' };
  f.finish({ ok: true, usage });
  assert.match(f.done().error, /write failed/);
  assert.equal(f.all('watched')[0].at(-1).ok, false);
  assert.equal(f.all('watched')[0].at(-1).model, 'observed');
  assert.equal(f.all('steps')[0][1], 'error');
  assert.deepEqual(f.all('usage')[0].slice(1), [false, usage]);
  assert.equal(f.all('finishCtx')[0][2].ok, false);
  assert.equal(f.done().ok, false);
  assert.equal(f.done().end, 'error');
});

test('the journal stops even when capture fails, using the root without a session', () => {
  const f = fixture({ version: 'v', sessionId: null, fileJournal: 'watch' });
  f.deps.fileJournal.capture = () => { throw new Error('capture failed'); };
  f.finish({ ok: true });
  assert.deepEqual(f.all('stop'), [['stop', 'watch', 'r1']]);
  assert.match(f.done().error, /capture failed/);
  assert.equal(f.all('usage')[0][1], false);
  assert.equal(f.done().end, 'error');
});

test('the main version is included once alongside registered project changes', () => {
  for (const version of [null, 'one', 'main']) {
    const f = fixture({ version, watchedMeta: {}, watchedBaselines: [1] });
    f.versions.commitWatchedChanges = () => [{ version: 'one', projectName: 'P1', changedFiles: ['change'] }];
    f.finish({ ok: true });
    assert.equal(f.done().version, version || 'one');
    assert.deepEqual(f.done().versions.map(r => r.version), version === 'main' ? ['main', 'one'] : ['one']);
    assert.equal(f.job.watchedVersions.length, 1);
    assert.equal(f.all('job.note').length, 1);
    assert.equal(f.all('release').length, 1);
  }
});

test('context, snapshot and completion event keep the same version and session', () => {
  const f = fixture({
    tc: {}, tool: true, ctxTokens: 9, files: [null, { path: 'f' }, {}],
    version: 'v', snapshot: { id: 'snap', commit: 'c' },
  });
  f.finish({ ok: true, finalText: 'final' });
  assert.deepEqual(f.all('finishCtx')[0][2], {
    ok: true, error: null, finalText: 'final', usage: undefined, ctxTokens: 9, vcsId: 'v',
    files: ['f'], convRoot: 'r1',
  });
  assert.deepEqual(f.snapshots[0], { id: 'snap', sessionId: 's1', root: 'r1' });
  assert.equal(f.sessions.tcSessions.s1, f.job.finishedAt);
  assert.deepEqual(f.done().snapshot, { id: 'snap', commit: 'c', skipped: null });
  assert.equal(f.done().sessionId, 's1');
});

test('optional follow-up failures do not keep the slot or suppress cleanup', () => {
  const fail = () => { throw new Error('offline'); };
  const f = fixture({ tc: {}, onDone: fail });
  f.deps.turnCtx.finish = f.deps.messenger.jobEnded = f.deps.maybeAutoReview = fail;
  f.finish({ ok: true });
  assert.equal(f.job.tc, null);
  assert.equal(f.done().end, 'ok');
  assert.equal(f.all('pump').length, 1);
  assert.equal(f.running.claude.size, 0);
  assert.equal(f.timers.length, 2);
});

test('a version from another folder never sends relative paths to the working folder journal', () => {
  const f = fixture({ version: null, watchedMeta: {}, watchedBaselines: [1], fileJournal: 'watch' });
  f.versions.commitWatchedChanges = () => [{ version: 'remote', projectName: 'P', changedFiles: ['f'] }];
  f.finish({ ok: true });
  assert.equal(f.done().version, 'remote');
  assert.equal(f.all('capture').length, 0);
  assert.equal(f.all('stop').length, 1);
});

test('preparing a final snapshot holds the slot and publishes one outcome even on worker exit', async () => {
  for (const fail of [false, true]) {
    const f = fixture({ version: 'v' });
    const gate = Promise.withResolvers();
    f.versions.prepareTurnSnapshots = (job, phase) => {
      assert.equal(phase, 'finish');
      assert.equal(job, f.job);
      return gate.promise;
    };
    const { finishJob } = createTurnCompletion(f.deps);
    let published = 0;
    const first = finishJob(f.job, { ok: true, finalText: 'first' }, () => published++);
    assert.equal(published, 0);
    finishJob(f.job, { ok: false, error: 'duplicate' });
    assert.equal(f.job.status, 'running');
    assert.equal(f.running.claude.size, 1);
    assert.equal(f.all('job.done').length, 0);
    const prepared = () => null;
    if (fail) gate.reject(Error('unavailable'));
    else gate.resolve(prepared);
    await first;
    assert.equal(published, 1);
    assert.equal(f.all('version').length, 1);
    assert.equal(f.all('version')[0][4], fail ? undefined : prepared);
    assert.equal(f.all('job.done').length, 1);
    assert.equal(f.done().finalText, 'first');
    assert.equal(f.running.claude.size, 0);
    assert.equal(f.all('pump').length, 1);
  }
});
