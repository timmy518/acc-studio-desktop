'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createRemoteTurn } = require('../src/server/remote-turn');

function fixture(t, fields = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-remote-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const LOG = path.join(root, 'handoff', 'handoff.jsonl');
  const events = [], remoteTaskJobs = new Map();
  const track = (label, value) => (...args) => { events.push([label, ...args]); return value; };
  const job = {
    id: 'x1', agent: 'codex', text: 'question', mode: 'safe', model: 'm', effort: 'persistent',
    cwd: 'project', startedAt: '2026-01-01T00:00:00.000Z', ...fields,
  };
  const result = { status: 'done', assignedHost: 'host', result: { answer: 'reply' } };
  const cluster = {
    onlineWorkers: () => [{ agents: ['codex'] }],
    enqueueTask: track('enqueue', { taskId: 't1' }),
    waitTask(id, timeout) {
      events.push(['wait', id, timeout, remoteTaskJobs.get(id) === job]);
      return Promise.resolve(result);
    },
  };
  const studio = {
    v: { tx: fn => fn() }, git: { busy: new Set(), publish: track('publish'), inbox: track('inbox') },
    task: track('task', { tip: 'tip1' }), rev: track('rev', { tree: { files: ['new'] } }),
  };
  const deps = {
    LOG, NAME: { codex: 'Codex' }, PORT: 1234, cluster, remoteTaskJobs,
    versions: { studio, manifest: track('manifest', { project_id: 'p' }) },
    fileJournal: { gap: track('gap') }, jobRoot: j => j.root || j.sessionId,
    rootOf: track('root', 'base'), membersOf: track('members', ['s']),
    transcriptOf: track('history', { text: 'earlier' }), byLang: (_, en) => en, CONTEXT_END: '[end]',
    refresh: track('refresh'), broadcast: (name, data) => track(name)(data),
    finishJob: (j, r, publishMessages) => { publishMessages?.(); events.push(['finish', j.id, r, remoteTaskJobs.size]); return r; },
    findBin: track('bin', null), gitDir: () => 'project-git/test.git', materialize: track('materialize'),
  };
  const run = () => createRemoteTurn(deps).runRemoteTurn(job, 'prompt');
  const rows = () => fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [];
  const all = label => events.filter(e => e[0] === label);
  return { deps, run, rows, job, result, cluster, studio, all, remoteTaskJobs, task: () => all('enqueue')[0][1] };
}

function env(t, name, value) {
  const old = process.env[name];
  process.env[name] = value;
  t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
}

test('only a NAS coordinator selects a worker, considering local binaries and explicit preference', t => {
  env(t, 'CLUSTER_ROLE', 'coordinator');
  const { deps, job, all } = fixture(t);
  const { shouldUseWorker } = createRemoteTurn(deps);
  assert.equal(shouldUseWorker({ preferCluster: true }, 'absent'), false);
  assert.equal(all('bin').length, 0);
  process.env.CLUSTER_ROLE = 'nas-coordinator';
  assert.equal(shouldUseWorker(job, 'absent'), true);
  assert.equal(shouldUseWorker(job, process.execPath), false);
  assert.equal(shouldUseWorker({ preferCluster: true }, process.execPath), true);
  deps.findBin = () => 'local';
  assert.equal(createRemoteTurn(deps).shouldUseWorker(job, 'cli'), false);
});

test('an unavailable model marks a journal gap and fails without opening a session', async t => {
  const f = fixture(t, { agent: 'claude', fileJournal: 'watch' });
  const answer = await f.run();
  assert.equal(answer.ok, false);
  assert.match(answer.error, /claude/);
  assert.equal(f.all('gap')[0][1], 'watch');
  assert.equal(f.all('job.session').length, 0);
  assert.equal(f.all('enqueue').length, 0);
  assert.deepEqual(f.rows(), []);
});

test('a fresh turn shares one coordinator session across the task, events and records', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.run(), { ok: true, finalText: 'reply', error: null, usage: null });
  assert.match(f.job.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(f.all('job.session')[0][1].sessionId, f.job.sessionId);
  assert.deepEqual(f.all('wait'), [['wait', 't1', 600000, true]]);
  assert.equal(f.all('finish')[0][3], 0);
  assert.equal(f.task().projectId, 'p');
  assert.deepEqual(f.task().payload, {
    agent: 'codex', prompt: 'prompt', mode: 'safe', model: 'm', effort: 'persistent', nasCwd: 'project',
    stream: true, branch: null, pushBranch: null, timeoutMs: 600000,
  });
  const rows = f.rows();
  assert.deepEqual(rows.map(r => [r.session_id, r.role, r.summary]), [
    [f.job.sessionId, 'user', 'question'], [f.job.sessionId, 'assistant', 'reply'],
  ]);
  assert.equal(rows[1].model, 'worker:host');
  assert.equal(f.all('job.text').length, 1);
});

test('a resumed conversation includes recent history once and keeps an existing session ID', async t => {
  const f = fixture(t, { resumeId: 'old' });
  await f.run();
  assert.equal(f.job.sessionId, 'old');
  assert.deepEqual(f.all('members'), [['members', 'base']]);
  assert.match(f.task().payload.prompt, /base.*\nearlier\n\[end\]\nprompt$/);
  const cross = fixture(t, { resumeId: 'old', sessionId: 'active', crossFrom: 'c' });
  await cross.run();
  assert.equal(cross.job.sessionId, 'active');
  assert.equal(cross.all('history').length, 0);
  assert.equal(cross.task().payload.prompt, 'prompt');
  const unavailable = fixture(t, { root: 'r' });
  unavailable.deps.transcriptOf = () => { throw new Error('offline'); };
  await unavailable.run();
  assert.equal(unavailable.task().payload.prompt, 'prompt');
});

test('streamed text is not echoed and the final event wins over partial and fallback answers', async t => {
  const term = { ok: true, finalText: 'last answer', usage: { output: 2 } };
  const f = fixture(t, { text_out: 'partial', remoteTerminal: term, modelSeen: 'observed' });
  assert.deepEqual(await f.run(), { ok: true, finalText: 'last answer', error: null, usage: term.usage });
  assert.equal(f.all('job.text').length, 0);
  assert.equal(f.rows()[1].model, 'observed');
  assert.equal(f.rows()[1].summary, 'last answer');
  const part = fixture(t, { text_out: 'received' });
  assert.equal((await part.run()).finalText, 'received');
  assert.equal(part.all('job.text').length, 0);
});

test('terminal and task failures retain their reason and do not append a successful turn', async t => {
  for (const terminal of [null, { ok: false, error: 'model stopped' }]) {
    const f = fixture(t, { remoteTerminal: terminal });
    if (!terminal) f.result.status = 'failed';
    f.result.error = 'worker stopped';
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.equal(result.error, terminal ? 'model stopped' : 'worker stopped');
    assert.deepEqual(f.rows(), []);
    assert.equal(f.remoteTaskJobs.size, 0);
  }
});

test('a failed wait removes only its own task before completing the job', async t => {
  const f = fixture(t);
  f.remoteTaskJobs.set('other', {});
  f.cluster.waitTask = async () => { throw new Error('wait interrupted'); };
  const result = await f.run();
  assert.equal(result.ok, false);
  assert.match(result.error, /wait interrupted/);
  assert.equal(f.all('finish').length, 1);
  assert.equal(f.all('finish')[0][3], 1);
  assert.deepEqual([...f.remoteTaskJobs.keys()], ['other']);
});

test('a Studio turn publishes the task branch and restores the returned tree', async t => {
  env(t, 'CLUSTER_ADVERTISE_URL', 'http://test.invalid///');
  const f = fixture(t, { id: 'x/1:<', studio: { p: 'project', task: 'branch' } });
  f.result.result.pushedBranch = 'turn-x1';
  assert.equal((await f.run()).ok, true);
  assert.deepEqual(f.all('publish'), [['publish', 'project', false]]);
  assert.equal(f.task().repoUrl, 'http://test.invalid/work-git/test.git');
  assert.equal(f.task().payload.branch, 'tasks/branch');
  assert.equal(f.task().payload.pushBranch, 'turn-x1');
  assert.equal(f.all('manifest').length, 0);
  assert.equal(f.all('inbox')[0][2], 'turn-x1');
  assert.deepEqual(f.all('materialize')[0].slice(2), [['new'], 'project']);
});

test('publishing failures stop dispatch, but applying returned changes only warns', async t => {
  const publish = fixture(t, { studio: { p: 'p', task: 'q' } });
  publish.studio.git.publish = async () => { throw new Error('publish failed'); };
  assert.equal((await publish.run()).ok, false);
  assert.equal(publish.all('enqueue').length, 0);
  const apply = fixture(t, { studio: { p: 'p', task: 'q' } });
  apply.result.result.pushedBranch = 'turn-x1';
  apply.deps.materialize = () => { throw new Error('apply failed'); };
  assert.equal((await apply.run()).ok, true);
  assert.match(apply.all('job.note').at(-1)[1].note, /apply failed/);
});

test('history clips long messages, preserves the full answer and skips an empty reply', async t => {
  const f = fixture(t, { text: 'a'.repeat(13000) });
  f.result.result = { stdout: 'b'.repeat(25000) };
  assert.equal((await f.run()).finalText.length, 25000);
  assert.deepEqual(f.rows().map(r => r.summary.length), [12000, 24000]);
  const empty = fixture(t);
  empty.result.result = {};
  assert.equal((await empty.run()).ok, true);
  assert.deepEqual(empty.rows().map(r => r.role), ['user']);
  assert.equal(empty.all('job.text').length, 0);
});
