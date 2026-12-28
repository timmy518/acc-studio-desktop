'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTurnNotes, createTurnRunner } = require('../src/server/turn-runner');
const { T } = require('../src/server/i18n');

function fixture(fields = {}) {
  const job = { id: 'id', status: 'queued', agent: 'claude', cwd: '/work', mode: 'safe', text: 'request', ...fields };
  const calls = [], events = [], launches = [], results = [];
  const broadcast = (kind, payload) => { calls.push(kind); events.push([kind, payload]); };
  const notes = createTurnNotes(broadcast);
  const track = (name, value) => () => { calls.push(name); return value; };
  const runner = name => (j, ...args) => {
    assert.equal(j, job);
    launches.push([name, ...args]);
    calls.push(name);
    return name;
  };
  const deps = {
    running: { claude: new Set(), codex: new Set(), antigravity: new Set() }, sessions: { settings: {} },
    broadcast, flushPreNotes: notes.flushPreNotes,
    finishJob(j, result) { j.status = 'done'; calls.push('finish'); results.push(result); },
    setup: {
      refreshCodexModels: track('refresh'), applyDefaults: track('defaults'), resolveProject: track('project'),
      effortModel: track('model', { slug: 'supported', levels: ['high', 'persistent'] }),
      maybeStartFresh: track('fresh'), prepareCross: track('cross'),
    },
    records: {
      versions: null, shouldVersion: track('versioned', true), snapshotsOn: track('snapshots', false),
      takeSnapshot: track('snapshot', { commit: 'abc1234567' }),
      beginTurnRecords(j, bin, text) { calls.push('open'); return { prompt: bin + '/' + text }; },
    },
    buildCommand: track('command', { bin: 'cli', args: ['--flag'] }), composePrompt: track('compose', 'prompt'),
    shouldUseWorker: track('remote?', false), runRemoteTurn: runner('worker'),
    codexRunner: { run: runner('app-server') }, startCliProcess: runner('cli'),
    antigravity: {
      agyCreditsOn: track('credits', false), AGY_CREDITS_MSG: 'credit guard',
      startAgyAcp: runner('acp'), AGY_PRINT: false,
    },
  };
  const run = () => createTurnRunner(deps).startJob(job);
  return { deps, notes, job, calls, events, launches, results, run };
}

test('reserves a Codex slot before catalog refresh and honors a stop or completion during the wait', async () => {
  for (const action of ['run', 'stop', 'done']) {
    const f = fixture({ agent: 'codex' });
    let resume;
    f.deps.setup.refreshCodexModels = () => new Promise(resolve => { resume = resolve; });
    const pending = f.run();
    assert.ok(f.deps.running.codex.has(f.job));
    assert.equal(f.job.status, 'running');
    assert.equal(new Date(f.job.startedAt).toISOString(), f.job.startedAt);
    assert.deepEqual(f.calls, []);
    if (action === 'done') f.job.status = 'done';
    if (action === 'stop') f.job.stopped = true;
    resume();
    await pending;
    assert.equal(f.results.length, Number(action === 'stop'));
    assert.equal(f.launches.length, Number(action === 'run'));
    assert.equal(f.calls.includes('defaults'), action === 'run');
  }
});

test('checks persistent after defaults and checkout, including resumed turns with no explicit model', async () => {
  for (const level of ['persistent', 'high']) {
    const f = fixture({ agent: 'codex', resumeId: 'thread' });
    f.deps.setup.applyDefaults = j => { j.model = 'default'; };
    f.deps.records.versions = { studio: { runtime: { prepare(j) {
      assert.equal(j.model, 'default');
      j.model = ''; j.effort = 'persistent';
      return { name: 'checkout' };
    } } } };
    f.deps.setup.effortModel = (agent, id) => {
      assert.equal(agent, 'codex');
      assert.equal(id, '');
      return { slug: 'resolved', levels: [level] };
    };
    await f.run();
    if (level === 'persistent') {
      assert.equal(f.job.model, 'resolved');
      assert.equal(f.events[0][1].model, 'resolved');
      assert.equal(f.job.runner, 'app-server');
    } else {
      assert.match(f.results[0].error, /persistent/);
      assert.equal(f.launches.length, 0);
      assert.equal(f.calls.includes('open'), false);
    }
  }
});

test('a failed checkout or failed record setup ends the turn before start', async () => {
  for (const where of ['checkout', 'records']) {
    const f = fixture();
    if (where === 'checkout') {
      f.deps.records.versions = { studio: { runtime: { prepare() { throw Error(where); } } } };
    } else f.deps.records.beginTurnRecords = () => ({ error: where });
    await f.run();
    assert.deepEqual(f.results, [{ ok: false, error: where }]);
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.launches, []);
  }
});

test('only a versioned non-studio turn needs a new branch key and it stays out of the start event', async () => {
  for (const kind of ['ordinary', 'studio', 'existing', 'untracked']) {
    const f = fixture();
    f.deps.records.versions = { studio: { runtime: { prepare: () => kind === 'studio' ? {} : null } } };
    f.deps.records.shouldVersion = () => kind !== 'untracked';
    if (kind === 'existing') f.job.branchKey = 'original';
    await f.run();
    if (kind === 'ordinary') assert.match(f.job.branchKey, /^[a-f0-9]{48}$/);
    else assert.equal(f.job.branchKey, kind === 'existing' ? 'original' : undefined);
    assert.ok(!('branchKey' in f.events[0][1]));
  }
});

test('prepares the command before prompt composition and passes the recorded prompt to the CLI', async () => {
  const f = fixture();
  assert.equal(await f.run(), 'cli');
  assert.deepEqual(f.calls, [
    'defaults', 'project', 'fresh', 'cross', 'command', 'compose', 'open', 'job.start', 'snapshots', 'remote?', 'cli',
  ]);
  assert.deepEqual(f.launches, [['cli', 'cli', ['--flag'], 'cli/prompt']]);
});

test('the complete start event precedes setup notes and later notes are immediate', async () => {
  const f = fixture({
    sendGroup: 'group', model: 'model', effort: 'high', resumeId: 'thread', fork: true, root: 'root',
    crossFrom: 'cross', instr: 'body', review: 'yes', ultracode: true, forkFrom: 'from', relayFrom: 'relay',
    relayBy: 'codex', roleName: 'role', teamRun: 'team', delegateFromAgent: 'antigravity',
  });
  f.deps.setup.maybeStartFresh = j => f.notes.preStartNote(j, 'first');
  f.deps.setup.prepareCross = j => f.notes.preStartNote(j, 'second');
  await f.run();
  f.notes.preStartNote(f.job, 'third');
  f.notes.flushPreNotes(f.job);
  assert.equal(f.job.preNotes, null);
  assert.deepEqual(f.events, [
    ['job.start', {
      promptSource: { kind: 'review' }, jobId: 'id', agent: 'claude', group: 'group', cwd: '/work', mode: 'safe', model: 'model', effort: 'high',
      resumeId: 'thread', fork: true, root: 'root', cross: true, instr: true, review: true, ultracode: true,
      forkFrom: 'from', relayFrom: 'relay', relayBy: 'codex', role: 'role', team: 'team',
      delegateFrom: 'antigravity', text: 'request', startedAt: f.job.startedAt,
    }],
    ...['first', 'second', 'third'].map(note => ['job.note', { jobId: 'id', note }]),
  ]);
});

test('snapshot eligibility excludes read-only, plan, studio and debate turns without work tools', async () => {
  for (const [fields, expected] of [
    [{}, true], [{ mode: 'readonly' }, false], [{ mode: 'plan' }, false], [{ studio: {} }, false],
    [{ debateId: 'd' }, false], [{ debateId: 'd', debateTools: 'work' }, true],
  ]) {
    const f = fixture(fields);
    f.deps.records.snapshotsOn = () => true;
    await f.run();
    assert.equal(f.calls.includes('snapshot'), expected);
    assert.equal(f.job.snapshot?.commit, expected ? 'abc1234567' : undefined);
    assert.equal(f.launches.length, 1);
  }
});

test('a snapshot failure is optional, while a stop during the snapshot prevents any launch', async () => {
  for (const action of ['fail', 'skip', 'stop', 'preempt']) {
    const f = fixture({ text: 'r'.repeat(300), resumeId: 'thread' });
    f.deps.records.snapshotsOn = () => true;
    let captured;
    f.deps.records.takeSnapshot = async (cwd, info) => {
      captured = { cwd, info };
      if (action === 'fail') throw Error('unavailable');
      if (action === 'skip') return { skipped: 'unchanged' };
      f.job.stopped = true;
      f.job.preempted = action === 'preempt';
      return { same: true, commit: 'abc123456789' };
    };
    await f.run();
    assert.deepEqual(captured, {
      cwd: '/work', info: { kind: 'turn', agent: 'claude', jobId: 'id', text: 'r'.repeat(120), root: null, sessionId: 'thread' },
    });
    if (action === 'skip') assert.match(f.events[1][1].note, /unchanged/);
    if (f.job.stopped) {
      assert.equal(f.launches.length, 0);
      assert.equal(f.results[0].error, action === 'preempt' ? T('새 요청으로 전환되어 중단') : T('사용자가 중단'));
      assert.match(f.events[1][1].note, /abc1234/);
    } else assert.equal(f.launches.length, 1);
  }
});

test('remote execution takes precedence over local runners and receives the completed prompt', async () => {
  for (const agent of ['codex', 'claude', 'antigravity']) {
    const f = fixture({ agent });
    f.deps.shouldUseWorker = () => true;
    assert.equal(await f.run(), 'worker');
    assert.deepEqual(f.launches, [['worker', 'cli/prompt']]);
    assert.ok(!f.calls.includes('credits'));
  }
});

test('Codex uses exec when explicitly selected or when the app-server is absent', async () => {
  for (const mode of ['default', 'exec', 'unavailable']) {
    const f = fixture({ agent: 'codex' });
    if (mode === 'exec') f.deps.sessions.settings.codexRunner = 'exec';
    if (mode === 'unavailable') f.deps.codexRunner = null;
    const expected = mode === 'default' ? 'app-server' : 'cli';
    assert.equal(await f.run(), expected);
    assert.equal(f.job.runner, mode === 'default' ? 'app-server' : undefined);
    assert.equal(f.launches.length, 1);
  }
});

test('Antigravity never dispatches a verified PC login to an unbound worker, a different login or after a stop', async () => {
  for (const agyPrint of [false, true]) {
    for (const state of ['wrong', 'worker', 'stop', 'ready']) {
      const f = fixture({ agent: 'antigravity', agyPrint, account: { id: 'auto' } });
      f.deps.shouldUseWorker = () => state === 'worker';
      f.job.verifyAccount = async () => {
        if (state === 'wrong') throw Error('Changed sign-in');
        if (state === 'stop') f.job.stopped = true;
      };
      await f.run();
      assert.deepEqual(f.launches.map(a => a[0]), state === 'ready' ? [agyPrint ? 'cli' : 'acp'] : []);
      if (state !== 'ready') assert.equal(f.results[0].ok, false);
    }
  }
});

test('Antigravity checks credits before either local mode and notes the automatic print fallback', async t => {
  const saved = process.env.AGY_ALLOW_CREDITS;
  t.after(() => {
    if (saved === undefined) delete process.env.AGY_ALLOW_CREDITS;
    else process.env.AGY_ALLOW_CREDITS = saved;
  });
  for (const agyPrint of [false, true]) {
    for (const state of ['blocked', 'allowed', 'explicit', 'default']) {
      const f = fixture({ agent: 'antigravity', agyPrint });
      process.env.AGY_ALLOW_CREDITS = state === 'allowed' ? '1' : '0';
      f.deps.antigravity.agyCreditsOn = () => ['blocked', 'allowed'].includes(state);
      f.deps.antigravity.AGY_PRINT = state === 'explicit';
      await f.run();
      if (state === 'blocked') {
        assert.equal(f.results[0].error, 'credit guard');
        assert.deepEqual(f.launches, []);
      } else {
        assert.equal(f.launches[0][0], agyPrint ? 'cli' : 'acp');
        assert.equal(f.events.length, agyPrint && state !== 'explicit' ? 2 : 1);
      }
    }
  }
});

test('a queued worker refreshes its CLI before launch and cannot run a withdrawn choice', async () => {
  const f = fixture({ worker: { agent: 'claude' }, queuedWhy: 'capacity' });
  let refreshed = false;
  f.deps.command = {
    async refreshModels(force, only) { assert.equal(force, true); assert.equal(only, 'claude'); refreshed = true; },
    prepare() { assert.equal(refreshed, true); throw Error('withdrawn'); },
  };
  await f.run();
  assert.equal(f.launches.length, 0);
  assert.equal(f.results[0].error, 'withdrawn');
  assert.equal(f.calls.includes('defaults'), false);
});

test('a queued AI task or impersonating relay from an older server cannot launch after upgrade', async () => {
  for (const fields of [{kind:'delegate', delegateFrom:'old'}, {kind:'relay', relayBy:'agent', relayKind:'instruction'}]) {
    const f = fixture({ ...fields, promptSource:{kind:'user'} });
    await f.run();
    assert.deepEqual(f.launches, []);
    assert.equal(f.results[0].ok, false);
  }
});

test('stopping during baseline capture cannot open a version or launch a CLI', async () => {
  const f = fixture();
  const gate = Promise.withResolvers();
  f.deps.records.versions = {
    studio: { runtime: { prepare() { return null; } } },
    prepareTurnSnapshots(job, phase) {
      assert.equal(phase, 'start');
      assert.equal(job, f.job);
      return gate.promise;
    },
  };
  const pending = f.run();
  assert.equal(f.job.status, 'running');
  f.job.stopped = true;
  gate.resolve(() => null);
  await pending;
  assert.equal(f.results.length, 1);
  assert.equal(f.results[0].ok, false);
  assert.equal(f.calls.includes('open'), false);
  assert.equal(f.launches.length, 0);
});
