'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const { openProjectRegistry, createProjectRecords } = require('../src/server/project-records');

function fixture(t, offline = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 60000 });
  const assignments = new Map(), effects = [], jobs = new Map(), maps = [];
  const sessions = { settings: {}, names: {}, links: {}, created: {}, forks: {} };
  const registry = {
    group: id => id === 'project' ? { id } : null,
    convProject: root => assignments.get(root),
    setConvProject(root, id, by) { assignments.set(root, { group_id: id, set_by: by }); },
    familyOf: id => [id, 'child'], foldersOf: () => ['one', 'two'],
    resolveJob({ convRoot, cwd }) {
      const a = assignments.get(convRoot);
      return a ? { project: a.group_id, source: 'assignment' } : cwd === 'one' ? { project: 'folder', source: 'path' } : {};
    },
    groupOfPath(cwd) { effects.push(['lookup', cwd]); return { id: 'folder' }; },
    writeHookMap(file, data) { maps.push({ file, data }); },
  };
  const rootOf = id => sessions.links[id] || id;
  const deps = {
    registry: offline ? null : registry, versions: null, STATE_DIR: 'state', sessions, jobs, rootOf, norm: s => s.toLowerCase(),
    jobRoot: j => rootOf(j.root || j.group?.root || j.sessionId || (j.kind === 'fork' ? '' : j.resumeId) || ''),
    turnCtx: { setProjectForConversation: (...args) => effects.push(['tc', ...args]) },
    fileJournal: { bind: (...args) => effects.push(['bind', ...args]) },
    saveSessions: () => effects.push(['save']), broadcast: (...args) => effects.push(['event', ...args]),
    getClaudeIds: () => ({ alias: 'resolved-name' }),
    conversationList: () => [
      { root: 'assigned', members: ['a', 'linked'], cwd: 'one' },
      { root: 'second', members: ['b'], cwd: 'ONE' }, { root: 'third', members: ['c'], cwd: 'one' },
    ],
  };
  return { ...createProjectRecords(deps), assignments, effects, jobs, sessions, maps, registry };
}

test('the registry shares its database and refreshes the folder list at five seconds', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let count = 0, time = 100;
  t.mock.method(Date, 'now', () => time);
  const versions = { db, listRegisteredProjects() { count++; return []; } };
  const registry = openProjectRegistry({ versions });
  assert.equal(registry.db, db);
  registry.registered();
  time += 4999; registry.registered();
  assert.equal(count, 1);
  time++; registry.registered();
  assert.equal(count, 2);
});

test('a new conversation keeps its choice until the first session is known', t => {
  const f = fixture(t);
  const job = { cwd: 'one', chosenProject: 'project', tc: {} };
  f.resolveProject(job);
  assert.equal(job.projectSource, 'chosen');
  assert.deepEqual(job.projectFamily, ['project', 'child']);
  assert.deepEqual(job.projectFolders, ['one', 'two']);
  assert.equal(f.assignments.size, 0);
  job.sessionId = 'first';
  f.linkSession(job);
  assert.equal(job.tc.conv, 'first');
  assert.deepEqual(f.assignments.get('first'), { group_id: 'project', set_by: 'user' });
  assert.deepEqual(f.effects[0], ['tc', 'first', 'project', { overwrite: true }]);
  assert.equal(job.chosenProject, null);
});

test('explicit assignment wins over the current folder and delegated tasks can inherit', t => {
  const f = fixture(t);
  const parent = { root: 'known', cwd: 'one', chosenProject: 'project' };
  f.resolveProject(parent);
  assert.equal(parent.project, 'project');
  f.jobs.set('parent', parent);
  const child = { delegateFrom: 'parent', cwd: 'outside' };
  f.resolveProject(child);
  assert.equal(child.project, parent.project);
  assert.equal(child.projectSource, 'delegate');
  const local = { delegateFrom: 'parent', cwd: 'one' };
  f.resolveProject(local);
  assert.equal(local.project, 'folder');
});

test('a fork inherits the original project only after acquiring its own session', t => {
  const f = fixture(t);
  f.registry.setConvProject('parent', 'project', 'user');
  const j = { kind: 'fork', fork: true, resumeId: 'parent', forkFrom: 'parent', startedAt: 'start', forkName: 'fork' };
  f.resolveProject(j);
  assert.equal(j.inheritProject, 'project');
  j.sessionId = 'new';
  f.linkSession(j);
  assert.equal(j.root, 'new');
  assert.equal(f.sessions.forks.new.from, 'parent');
  assert.equal(f.assignments.get('new').set_by, 'auto');
  assert.equal(f.assignments.get('parent').set_by, 'user');
  assert.deepEqual(f.effects.map(x => x[0]), ['save', 'event', 'tc']);
  f.linkSession(j);
  assert.equal(f.effects.length, 3);
});

test('a shared batch links later sessions to the first and binds the file journal', t => {
  const f = fixture(t), group = {};
  f.linkSession({ group, sessionId: 'one' });
  f.linkSession({ group, fileJournal: 'journal', sessionId: 'two' });
  assert.equal(group.root, 'one');
  assert.equal(f.sessions.links.two, 'one');
  assert.deepEqual(f.effects[0], ['bind', 'journal', 'two']);
});

test('a work branch is marked once even when session linkage is retried', t => {
  const f = fixture(t), j = { branchOf: 'original', sessionId: 'branch' };
  f.markBranchSession(j);
  f.linkSession(j);
  assert.equal(f.sessions.branchSessions.branch, 'original');
  assert.deepEqual(f.effects, [['save']]);
});

test('map updates coalesce and include in-flight sessions with the latest assignment', t => {
  const f = fixture(t);
  f.registry.setConvProject('assigned', 'project', 'user');
  f.jobs.set('in-flight', { root: 'assigned', sessionId: 'fresh', project: 'previous' });
  f.scheduleHookMap(); f.scheduleHookMap();
  t.mock.timers.tick(1);
  assert.equal(f.maps.length, 1);
  const { file, data } = f.maps[0];
  assert.equal(file, path.resolve('state', 'project-map.json'));
  assert.deepEqual(data.fresh, { conv: 'assigned', project: 'project' });
  assert.deepEqual(data.linked, data.a);
  assert.equal(data.c.project, 'folder');
  assert.equal(f.effects.filter(x => x[0] === 'lookup').length, 1);
  f.scheduleHookMap(); f.scheduleHookMap();
  t.mock.timers.tick(1999);
  assert.equal(f.maps.length, 1);
  t.mock.timers.tick(1);
  assert.equal(f.maps.length, 2);
  f.writeHookMapNow();
  assert.equal(f.maps.length, 3);
});

test('the hook gets the input source assigned to this job, even without a project', t => {
  const f = fixture(t);
  assert.equal(f.projEnv({agent:'claude'}).AGENT_CHAT_PROMPT_SOURCE, '');
  for (const promptSource of [{kind:'user'}, {kind:'delegate', agent:'codex', number:4}, {kind:'forward'}]) {
    const env = f.projEnv({agent:'claude', promptSource});
    assert.deepEqual(JSON.parse(env.AGENT_CHAT_PROMPT_SOURCE), promptSource);
  }
});

test('the CLI receives the resolved model and current commit credit settings', t => {
  const f = fixture(t);
  const job = { agent: 'claude', model: 'alias', project: 'project', root: 'a' };
  assert.equal(f.projEnv(job).AGENT_CHAT_MODEL, 'resolved-name');
  f.sessions.settings.commit = { author: 'model', owner: 'fixture', credit: false };
  const env = f.projEnv(job);
  assert.equal(env.AGENT_CHAT_CONV, 'a');
  assert.equal(env.AGENT_CHAT_PROJECT, 'project');
  assert.equal(env.AGENT_CHAT_COMMIT_AUTHOR, 'model');
  assert.equal(env.AGENT_CHAT_COMMIT_OWNER, 'fixture');
  assert.equal(env.AGENT_CHAT_COMMIT_CREDIT, '0');
  assert.equal(f.projEnv({ ...job, agent: 'codex' }).AGENT_CHAT_MODEL, 'alias');
});

test('an unavailable registry leaves session links usable without a project', async t => {
  const f = fixture(t, true);
  const j = { root: 'r', sessionId: 's', project: 'stale' };
  f.resolveProject(j); f.linkSession(j);
  assert.equal(j.project, null);
  assert.deepEqual(j.projectFamily, []);
  assert.equal(f.sessions.links.s, 'r');
  await f.startProjectRecords();
  t.mock.timers.tick(5000);
  assert.equal(f.maps.length, 0);
});
