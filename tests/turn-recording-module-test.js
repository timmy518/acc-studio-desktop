'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { createTurnRecording } = require('../src/server/turn-recording');

function fixture(t, fields = {}) {
  const original = {};
  for (const key of ['SHARED_TEST_DIR', 'CLUSTER_ROLE', 'WORK_DISABLE_TOUCHED']) {
    original[key] = process.env[key];
    delete process.env[key];
  }
  process.env.SHARED_TEST_DIR = 'mock';
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const events = [];
  const track = (name, value) => (...args) => { events.push([name, ...args]); return value; };
  const root = path.resolve(__dirname, '..');
  const job = {
    id: 'j', cwd: root, agent: 'codex', root: 'r', resumeId: 's', agentTools: true, text: 'edit src/example.js',
    model: 'model', effort: 'persistent', mode: 'safe', ...fields,
  };
  const manifest = { project_id: 'id', agents: { codex: 'guidance' }, workflow: 'workflow' };
  const materials = [{ ref: { id: 'i', version: 'v', sha256: 'hash', excerpt: 'data' } }];
  const recovery = { text: 'context', decisionsCount: 1, indexedCount: 2, reason: 'compaction', compactionId: 'c' };
  const versions = {
    manifest: track('manifest', manifest), materials: track('materials', materials), handoff: track('handoff', 'earlier'),
    contextIndex: { buildRecoveryPrompt: track('recover', recovery) },
    db: { prepare: track('sql', { run: track('update'), get: track('get', { project: 'from-db' }) }) },
    begin: track('begin', 'run1'),
    captureRegisteredBaselines: track('registered', ['reg']), captureAutoCwdBaseline: track('auto', 'cwd'),
    studio: {
      runtime: { prompt: track('studio', 'branch') }, task: () => ({ base: 'a', tip: 'b' }),
      rev: (_, id) => ({ tree: { files: id === 'a' ? { x: 'a', y: 'b' } : { x: 'a', z: 'c' } } }),
    },
  };
  const deps = {
    versions, shouldVersion: () => true, APP_ROOT: root, AUTO_EXCLUDES: ['skip'],
    sessions: { settings: {}, review: { r: 'auto' } }, teamRuns: new Map(), debates: new Map(), codexRunner: {},
    fileJournal: { start: track('journal', 'watch') }, turnCtx: { begin: track('context') },
    jobRoot: j => j.root, preStartNote: track('note'), roleFor: () => 'role', instructionsFor: () => 'rules',
    toolsHeadVer: () => 3, byLang: (_, en) => en,
  };
  const run = () => createTurnRecording(deps).beginTurnRecords(job, 'fake-cli', 'prompt');
  const all = name => events.filter(e => e[0] === name);
  return { run, deps, job, versions, all, events, manifest, materials, recovery, root };
}

const branch = () => ({
  p: 'project', task: 'task', tip: 'tip', assignment: { id: 'draft', channel: 'ch' },
  allowed: ['read'], route: { steps: ['one'] },
});

test('prompt order and recovery markers match the version, baseline and context input', t => {
  const f = fixture(t), { prompt } = f.run();
  assert.match(prompt, /^context\n\nearlier\n\n\[프로젝트 작업 지침\]\nguidance\nworkflow\n\n\[입력 자료/);
  assert.ok(prompt.endsWith(JSON.stringify(f.materials[0].ref) + '\n\nprompt'));
  assert.equal(f.all('begin')[0][4], prompt);
  assert.equal(f.all('context')[0][2].prompt, prompt);
  assert.equal(f.job.watchedMeta.prompt, prompt);
  assert.equal(f.all('registered')[0][1], f.root);
  assert.equal(f.all('auto').length, 0);
  assert.equal(f.job.version, 'run1');
  assert.equal(f.all('update')[0][1], 'run1');
  assert.equal(f.all('update')[0][3], 'c');
  assert.ok(f.events.findIndex(e => e[0] === 'begin') < f.events.findIndex(e => e[0] === 'update'));
  assert.equal(f.job.fileJournal, 'watch');
  assert.deepEqual(f.all('journal')[0].slice(2), ['r', true]);
});

test('the config captures actual adapter hashes and keeps project details out of watch metadata', t => {
  const f = fixture(t);
  f.run();
  const [, , config, workflow] = f.all('begin')[0];
  assert.equal(config.projectInstructions, 'guidance');
  assert.equal(config.effort, 'persistent');
  assert.equal(config.runner, 'app-server');
  assert.equal(workflow.definition, 'workflow');
  assert.equal(workflow.review, 'auto');
  for (const rel of ['hooks/agentchat-mcp.js', 'src/server/codex-appserver.js']) {
    const expected = crypto.createHash('sha256').update(fs.readFileSync(path.join(f.root, rel))).digest('hex');
    assert.equal(config.adapterFiles[path.basename(rel)], expected);
  }
  const { adapterFiles, ...plain } = config;
  assert.deepEqual(Object.keys(adapterFiles), ['agentchat-mcp.js', 'codex-appserver.js']);
  assert.deepEqual(f.job.watchedMeta.config, { ...plain, projectInstructions: '' });
  assert.deepEqual(f.job.watchedMeta.workflow, { ...workflow, definition: null });
});

test('adapter hashes come exclusively from the supplied generation, including missing files', t => {
  const f = fixture(t);
  const hash = crypto.createHash('sha256').update('original adapter').digest('hex');
  const names = [];
  f.deps.APP_ROOT = undefined;
  f.deps.sourceHash = name => {
    names.push(name);
    return name === 'src/server/codex-appserver.js' ? hash : undefined;
  };
  f.run();
  assert.deepEqual(names, ['hooks/agentchat-mcp.js', 'src/server/codex-appserver.js']);
  assert.deepEqual(f.all('begin')[0][2].adapterFiles, { 'codex-appserver.js': hash });
});

test('a Studio branch uses the changed file union and its task identity', t => {
  const f = fixture(t, { studio: branch() });
  f.deps.shouldVersion = () => { throw new Error('unexpected folder check'); };
  const { prompt } = f.run();
  assert.ok(prompt.startsWith('context\n\nbranch\n\n'));
  assert.equal(f.job.studio.promptPrefix, 'branch');
  assert.deepEqual(f.all('recover')[0][1], {
    projectId: 'project', convRoot: 'studio-task:task', sessionId: 's', taskId: 'task',
    tipRevId: 'tip', files: ['src/example.js', 'y', 'z'], toolHint: 'work_version',
  });
  assert.deepEqual(f.all('begin')[0][2].studio, {
    task: 'task', revision: 'tip', draft: 'draft', channel: 'ch', tools: ['read'], route: ['one'],
  });
  assert.equal(f.all('registered').length, 0);
  assert.equal(f.all('handoff').length, 0);
});

test('a failed Studio version stops the turn before other recording starts', t => {
  const f = fixture(t, { studio: branch() });
  f.versions.begin = () => { throw new Error('cannot start'); };
  const result = f.run();
  assert.match(result.error, /cannot start/);
  for (const key of ['update', 'registered', 'journal', 'context']) assert.equal(f.all(key).length, 0);
});

test('a normal folder keeps the assembled prompt and falls back to baseline capture on failure', t => {
  const f = fixture(t);
  t.mock.method(console, 'error', () => {});
  f.versions.begin = () => { throw new Error('limit'); };
  const { prompt } = f.run();
  assert.match(prompt, /^context\n\nearlier/);
  assert.equal(f.job.version, null);
  assert.equal(f.job.versionError, 'limit');
  assert.match(f.all('note').at(-1)[2], /limit/);
  assert.equal(f.all('update').length, 0);
  assert.equal(f.all('registered')[0][1], null);
  assert.deepEqual(f.job.watchedBaselines, ['reg', 'cwd']);
  assert.equal(f.all('context')[0][2].prompt, prompt);
});

test('untracked folders still capture registered projects, respecting the touched-file switch', t => {
  const f = fixture(t, { sessionId: 'session' });
  f.deps.shouldVersion = () => false;
  process.env.WORK_DISABLE_TOUCHED = '1';
  assert.deepEqual(f.run(), { prompt: 'prompt' });
  assert.equal(f.all('manifest').length, 0);
  assert.deepEqual(f.job.watchedBaselines, ['reg']);
  assert.equal(f.all('auto').length, 0);
  assert.equal(f.all('journal')[0][2], 'session');
});

test('version lookup can fall back to the folder while context recovery is optional', t => {
  const f = fixture(t, { root: '', resumeId: '' });
  delete f.manifest.project_id;
  let recovery;
  f.versions.contextIndex.buildRecoveryPrompt = params => {
    recovery = params;
    throw new Error('unavailable');
  };
  assert.ok(f.run().prompt.startsWith('earlier\n\n'));
  assert.equal(recovery.projectId, 'from-db');
  assert.equal(recovery.convRoot, fs.realpathSync(f.root));
  assert.deepEqual(f.all('get')[0].slice(1), [fs.realpathSync(f.root)]);
  assert.equal(f.job.version, 'run1');
  assert.equal(f.all('update').length, 0);
});

test('the record identifies the actual CLI runner and hashes only participating adapters', t => {
  const f = fixture(t, { agentTools: false });
  for (const [agent, runner, mode, files] of [
    ['codex', 'exec', 'safe', []], ['claude', 'print', 'safe', ['approval-mcp.js']],
    ['claude', 'print', 'readonly', []], ['antigravity', 'acp', 'safe', []], ['antigravity', 'print', 'plan', []],
  ]) {
    Object.assign(f.job, { agent, mode, agyPrint: runner === 'print', effort: '', model: '' });
    f.deps.sessions.settings.codexRunner = runner;
    f.run();
    const config = f.all('begin').at(-1)[2];
    assert.equal(config.runner, runner);
    assert.equal(config.model, 'CLI default');
    assert.equal(config.effort, 'default');
    assert.deepEqual(Object.keys(config.adapterFiles), files);
  }
});

test('team and debate metadata are limited to the recorded workflow fields', t => {
  const f = fixture(t, { teamRun: 't1', debateId: 'd1' });
  const team = { name: 'Team', flow: 'pipeline', merge: 'm', members: ['a'] };
  const debate = { first: 'a', second: 'b', rounds: 2, style: 's', tools: 'read' };
  f.deps.teamRuns.set('t1', { ...team, extra: true });
  f.deps.debates.set('d1', { ...debate, extra: true });
  f.run();
  assert.deepEqual(f.job.watchedMeta.workflow, { definition: null, type: 'debate', review: 'auto', team, debate });
});

test('baseline, journal and context failures stay independent of the work version', t => {
  const f = fixture(t);
  t.mock.method(console, 'error', () => {});
  const fail = () => { throw new Error('offline'); };
  f.versions.captureRegisteredBaselines = fail;
  f.deps.fileJournal.start = f.deps.turnCtx.begin = fail;
  const { prompt } = f.run();
  assert.ok(prompt.endsWith('prompt'));
  assert.equal(f.job.version, 'run1');
  assert.equal(f.job.watchedMeta, undefined);
  assert.equal(f.job.fileJournal, null);
  assert.equal(f.job.tc, null);
  assert.match(f.all('note').at(-1)[2], /offline/);
});

test('a missing Codex rollout keeps the captured prefix and records the prompt actually sent', t => {
  const { DatabaseSync } = require('node:sqlite');
  const { TurnContext } = require('../src/studio/ops/turn-context');
  const { WorkVersions } = require('../src/versions/work-versions');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const tc = new TurnContext({ db, objects: require('../src/studio/core/studio-objects') });
  const f = fixture(t, { members: new Set(['r', 's']), interim: 'yesterday', startedAt: new Date().toISOString() });
  const { job, deps, versions } = f;
  db.exec('CREATE TABLE runs (id TEXT PRIMARY KEY, initial TEXT, final TEXT)');
  Object.assign(versions, { active: new Set(['run1']), recoverCodexPrompt: WorkVersions.prototype.recoverCodexPrompt });
  Object.assign(deps, { turnCtx: tc, transcriptOf(members, after, until) {
    assert.equal(members, job.members);
    assert.equal(until, job.startedAt);
    return { turns: 1, text: 'previous', dropped: 0 };
  }, composePrompt: j => {
    assert.equal(j.resumeId, null);
    assert.equal(j.interim, null);
    j.toolsHeadSent = true;
    return j.contextPack + '\n' + j.text;
  } });
  const original = f.run().prompt;
  versions.db = db;
  db.prepare('INSERT INTO runs VALUES (?, ?, NULL)').run('run1', JSON.stringify({
    job: job.id, agent: 'codex', resume: 's', prompt: original, base: 'unchanged', materials: [{ sha256: 'm' }], attachments: [],
  }));
  const { recoverCodexResume } = createTurnRecording(deps);
  const actual = recoverCodexResume(job, original);
  assert.ok(actual.startsWith(original.slice(0, -'prompt'.length)));
  assert.ok(actual.endsWith('previous\n' + job.text));
  assert.equal(job.toolsHeadSent, true);
  assert.equal(job.watchedMeta.prompt, actual);
  assert.equal(job.freshFrom, 's');
  const row = db.prepare('SELECT * FROM tc_turns').get();
  assert.equal(tc.getText(row.prompt_ref), actual);
  assert.equal(row.prompt_bytes, Buffer.byteLength(actual));
  assert.equal(row.fresh_from, 's');
  assert.equal(row.resume_id, null);
  const version = () => JSON.parse(db.prepare('SELECT initial FROM runs').get().initial);
  const hash = text => crypto.createHash('sha256').update(text).digest('hex');
  assert.equal(version().base, 'unchanged');
  assert.equal(version().prompt, actual);
  assert.equal(version().contextVersion, hash(JSON.stringify({ prompt: hash(actual), attachments: [], materials: ['m'] })));
  assert.equal(recoverCodexResume(job, original), null);
  db.exec("UPDATE runs SET final='{}'; UPDATE tc_turns SET finished_at='now'");
  const again = { ...job, freshFrom: null };
  versions.recoverCodexPrompt('run1', again, 'do not overwrite');
  tc.recoverCodexPrompt(again, 'do not overwrite');
  assert.equal(version().prompt, actual);
  assert.equal(tc.getText(db.prepare('SELECT prompt_ref FROM tc_turns').get().prompt_ref), actual);
});

test('recovery checks other running writers and drops hidden records before restoring an ordinary conversation', t => {
  const { job, deps } = fixture(t, { members: new Set(['r', 's', 'hidden']), recordedPromptPrefix: 'prefix ' });
  const other = { agent: 'codex', status: 'running', sessionId: 's' };
  const jobs = new Map([['self', job], ['other', other]]);
  const api = createTurnRecording({ ...deps, jobs, getHiddenConvs: () => new Set(['hidden']),
    transcriptOf: members => ({ turns: 1, text: [...members].join(','), dropped: 0 }),
    composePrompt: j => j.contextPack + ' CURRENT', rewritePromptAttachments: value => value.replace('CURRENT', 'MAPPED') });
  assert.equal(api.recoverCodexResume(job, 'bad'), null);
  assert.equal(job.resumeId, 's');
  other.status = 'done';
  const text = api.recoverCodexResume(job, 'bad');
  assert.doesNotMatch(text, /hidden/);
  assert.match(text, /^prefix /);
  assert.match(text, /r,s MAPPED$/);
  assert.equal(job.root, 'r');
  assert.equal(job.freshFrom, 's');
  assert.equal(job.resumeId, null);
});

test('rollout recovery never mixes worker, fork, relay, team or stopped sessions into chat', t => {
  const { job, deps } = fixture(t);
  const { recoverCodexResume } = createTurnRecording(deps);
  for (const fields of [{ worker: {} }, { kind: 'relay' }, { kind: 'delegate' }, { fork: true }, { studio: {} },
    { relayFrom: 'other' }, { turnOnlyTier: 'win' }, { timedOut: true }, { teamRun: 'team' }, { stopped: true }, { sessionId: 'active' }, { agent: 'claude' }, { debateId: 'd' }]) {
    assert.equal(recoverCodexResume({ ...job, ...fields }, 'prompt'), null);
  }
});
