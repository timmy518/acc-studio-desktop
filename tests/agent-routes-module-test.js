'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentRoutes, settingsToolOn } = require('../src/server/agent-routes');

function fixture() {
  const events = [];
  const record = (name, result) => (...args) => { events.push([name, ...args]); return result; };
  const me = { id: 'me', agent: 'codex', status: 'running', root: 'a', key: 'my-key', mode: 'safe', cwd: __dirname, project: 'here' };
  const other = { id: 'other', agent: 'claude', status: 'running', root: 'b', key: 'second-key' };
  const jobs = new Map([[me.id, me], [other.id, other]]);
  const conversation = root => ({ root, name: 'Window ' + root, agents: ['claude', 'codex'], cwd: __dirname });
  const deps = {
    readBody: r => r.body, json: (_, status, data) => ({ status, data }), safeEq: (x, y) => x === y,
    validAttachment: file => file.path === 'attached', isLoopback: r => r.local,
    broadcast: record('event'), refresh: record('refresh'), versions: {}, workBranch: record('branch', { ok: true }),
    turnQuery: (_, context) => context, findConversation: conversation,
    jobs, queues: { claude: [], codex: [] }, nextJobId: () => 'child', finishJob: record('finish'),
    enqueue: j => { j.status = 'queued'; jobs.set(j.id, j); },
    approvals: {
      askTool: record('ask', { behavior: 'deny' }), approvalSummary: String,
      approvalDecide: record('decide', true), approvalAsk: record('card', { behavior: 'allow' }),
    },
    messaging: {
      jobRoot: j => j.root, msgParty: j => j.id, resolveConversation: id => ({ conv: conversation(id) }),
      refersTo: (ref, conv) => ref === conv.root, noteEntry: record('note', { ok: true }),
      messenger: { post: record('post', { id: 'q' }), hookPickup: record('pickup', 'message') },
      agentLimitsOf: () => ({}), overTurnLimit: () => null, relayTurn: record('relay', { id: 'next', agent: 'claude' }),
      attachToConversation: (j, root) => { j.root = root; }, lastChoiceFor: () => ({ model: 'previous', effort: 'high' }),
    },
    models: {
      NAME: { codex: 'Codex', claude: 'Claude' }, AGENTS: ['codex', 'claude'], EFFORT_RE: /^high$/,
      availability: () => ({ available: true }), refreshCodexModels: record('refreshModels'),
    },
    tools: { agentSettings: { plan: () => ({
      key: 'test', label: 'example', shown: { before: 'a', after: 'b' }, ask: true, apply: record('apply', {}),
    }) } },
  };
  function call(op, body = {}, headers = {}, local = true) {
    const url = { pathname: op.startsWith('/') ? op : '/api/agent/' + op };
    const req = { method: 'POST', headers: { 'x-agent-key': me.key, ...headers }, local,
      body: typeof body === 'string' ? body : JSON.stringify({ jobId: me.id, ...body }) };
    return createAgentRoutes(deps).match(req, url)(req, {}, url);
  }
  return { call, jobs, me, other, deps, seen: name => events.filter(e => e[0] === name) };
}

test('only model and approval POST paths match, and a job ID alone cannot read turn records', async () => {
  const { call, me, deps, seen } = fixture();
  const { match } = createAgentRoutes(deps);
  assert.equal(match({ method: 'GET' }, { pathname: '/api/agent/turns' }), null);
  for (const pathname of ['/api/agent', '/api/approval/list', '/api/job', '/api/work-branch/extra']) {
    assert.equal(match({ method: 'POST' }, { pathname }), null);
  }
  assert.equal((await call('turns', '{')).status, 400);
  assert.equal((await call('turns', {}, { 'x-agent-key': 'second-key' })).status, 403);
  assert.equal(seen('refresh').length, 0);
  assert.deepEqual((await call('turns', { project: 'elsewhere' })).data, { conv: 'a', cwd: me.cwd, project: 'here' });
  assert.equal((await call('unknown')).status, 404);
});

test('the branch key is distinct from the turn key and only accepted locally', async () => {
  const { call, me, seen } = fixture();
  me.branchKey = 'branch';
  const key = { 'x-work-key': 'branch' };
  assert.equal((await call('/api/work-branch')).status, 403);
  assert.equal((await call('/api/work-branch', {}, key, false)).status, 403);
  assert.equal((await call('/api/work-branch', {}, key)).data.ok, true);
  me.status = 'done';
  assert.equal((await call('/api/work-branch', {}, key)).status, 403);
  assert.equal(seen('branch').length, 1);
});

test('the approval helper asks once for a safe command and never for a denied plan command', async () => {
  const { call, me, seen } = fixture();
  const ask = async (tool_name, headers) => (await call('/api/approval/ask', { tool_name, input: { file_path: 'attached' } }, headers)).data;
  assert.equal((await ask('Read')).behavior, 'allow');
  assert.equal((await ask('Edit')).behavior, 'allow');
  assert.equal((await ask('Bash', { 'x-agent-key': '' })).behavior, 'deny');
  assert.equal((await ask('Bash')).behavior, 'deny');
  me.mode = 'plan';
  assert.equal((await ask('Bash')).behavior, 'deny');
  assert.equal((await ask('ExitPlanMode')).behavior, 'deny');
  assert.equal(seen('ask').length, 1);
  assert.equal(seen('ask')[0][1], me);
});

test('a remote decision can grant this conversation only and cannot grant permanent access', async () => {
  const { call, seen } = fixture();
  const decide = (choice, local) => call('/api/approval/decide', { id: 'card', allow: true, choice }, {}, local);
  assert.equal((await decide('always', false)).status, 403);
  assert.equal((await decide('session', false)).status, 200);
  assert.equal((await decide('always', true)).status, 200);
  assert.deepEqual(seen('decide').map(e => e.at(-1)), ['session', 'always']);
});

test('the Antigravity hook can use its session ID only with the matching key', async () => {
  const { call, other, seen } = fixture();
  other.agent = 'antigravity';
  other.sessionId = 'session';
  const read = key => call('hook_inbox', { jobId: '', conversationId: 'session' }, { 'x-agent-key': key });
  assert.equal((await read('wrong')).data.text, '');
  assert.equal((await read(other.key)).data.text, 'message');
  other.status = 'done';
  assert.equal((await read(other.key)).data.text, '');
  assert.equal(seen('pickup').length, 1);
});

test('read-only turns can leave notes but cannot send, stop or change settings', async () => {
  const { call, me, other, seen } = fixture();
  me.mode = 'readonly';
  const note = { conversation: 'b', message: 'check' };
  assert.equal((await call('note', note)).data.ok, true);
  assert.ok((await call('send', note)).data.error);
  assert.ok((await call('stop', note)).data.error);
  assert.ok((await call('settings', { op: 'set', key: 'test' })).data.error);
  assert.equal(other.stopped, undefined);
  assert.deepEqual(seen('post').map(e => e[1].kind), ['notice']);
  assert.deepEqual(seen('apply'), []);
});

test('settings changes check that the requesting turn still runs after approval', async () => {
  const { call, me, deps, seen } = fixture();
  const update = () => call('settings', { key: 'test', op: 'set', value: 'b' });
  assert.equal((await update()).data.approved_by, 'user');
  deps.approvals.approvalAsk = async () => { me.status = 'done'; return { behavior: 'allow' }; };
  assert.equal((await update()).data.ok, false);
  assert.equal(seen('apply').length, 1);
});

test('an instruction reaches an active peer in the same conversation, skipping branch and delegated work', async () => {
  const { call, me, other, jobs, seen } = fixture();
  other.root = me.root;
  other.startedAt = '1';
  jobs.set('d', { ...other, id: 'd', kind: 'delegate', startedAt: '2' });
  jobs.set('b', { ...other, id: 'b', branchOf: 'task', startedAt: '3' });
  const message = { conversation: me.root, agent: other.agent, message: 'please check', as_user_instruction: true };
  assert.equal((await call('send', message)).data.into_running_turn, true);
  assert.equal(seen('post')[0][1].to, other.id);
  assert.equal(seen('post')[0][1].kind, 'instruction');
  for (const flag of ['kind', 'teamRun', 'branchOf', 'delegateFrom', 'review', 'relayFrom', 'debateId']) {
    assert.equal(settingsToolOn({ [flag]: 'task' }), false);
  }
  me.kind = 'relay';
  assert.ok((await call('send', message)).data.error);
  assert.equal(seen('post').length, 1);
  assert.deepEqual(seen('relay'), []);
});

test('only writable Codex delegations from Antigravity Bypass inherit Bypass', async () => {
  for (const [agent, mode, permission, expected] of [
    ['antigravity', 'bypass', 'safe', 'bypass'], ['antigravity', 'bypass', 'auto', 'bypass'],
    ['antigravity', 'bypass', 'readonly', 'readonly'], ['antigravity', 'bypass', undefined, 'readonly'],
    ['antigravity', 'safe', 'auto', 'safe'], ['antigravity', 'auto', 'bypass', 'readonly'],
    ['antigravity', 'plan', 'safe', 'readonly'], ['claude', 'bypass', 'safe', 'safe'],
  ]) {
    const { jobs, me, deps, call } = fixture();
    Object.assign(me, { agent, mode });
    deps.models.hasAgentAvailable = () => true;
    await call('delegate', { agent: 'codex', instruction: 'check', permission, wait: false });
    assert.equal(jobs.get('child').mode, expected);
  }
});

test('a delegated job keeps the permission ceiling and its result reaches the sender once', async () => {
  const { call, jobs, me, other, seen } = fixture();
  assert.equal((await call('job', { id: other.id })).data.error, 'no such job');
  const files = Array.from({ length: 15 }, () => __filename);
  const answer = await call('delegate', { agent: 'claude', instruction: 'read', permission: 'auto', wait: false, files: [__dirname, ...files] });
  assert.equal(answer.data.queued, true);
  const child = jobs.get(answer.data.childJobId);
  assert.deepEqual(child.attachments.map(a => a.path), files.map(f => f.replace(/\\/g, '/')));
  assert.equal(child.mode, 'safe');
  assert.equal(child.root, me.root);
  assert.equal(child.model, 'previous');
  assert.equal(child.effort, 'high');
  assert.equal(child.delegateFrom, me.id);
  Object.assign(child, { status: 'done', ok: true, text_out: 'done' });
  child.onDone(child);
  assert.equal((await call('delegate_status', { child_job_id: child.id })).data.answer, 'done');
  assert.deepEqual(seen('post').map(e => e[1].kind), ['result']);
});

test('a stop targets only the requested conversation and removes queued work before finishing it', async () => {
  const { call, jobs, me, other, deps, seen } = fixture();
  const queued = { ...other, status: 'queued', id: 'waiting' };
  jobs.set(queued.id, queued);
  deps.queues.claude.push(queued);
  let killed = 0;
  other.child = { kill() { killed++; } };
  const result = await call('stop', { conversation: 'b' });
  assert.equal(result.data.stopped, 2);
  assert.equal(killed, 1);
  assert.equal(me.stopped, undefined);
  assert.deepEqual(deps.queues.claude, []);
  assert.equal(seen('finish')[0][1], queued);
  assert.equal(seen('note').length, 1);
});
