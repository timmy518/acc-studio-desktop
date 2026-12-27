'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { createCommand, workerCatalog, commandPlan } = require('../src/server/command-workers');
const { createJobQueue } = require('../src/server/job-queue');

const catalog = {
  claude: [{ slug: '' }, { slug: 'opus' }, { slug: 'sonnet' }], claudeEfforts: ['low', 'high', 'max'],
  codex: [{ slug: 'alpha', levels: ['medium', 'high', 'persistent'] }, { slug: 'beta', levels: ['low'] }],
  antigravity: [{ slug: 'gemini-xhigh' }, { slug: 'gemini-basic' }],
};
const pick = { agent: 'claude', model: 'opus', effort: 'high', role: 'Test' };
const manual = { mode: 'manual', workers: [pick, pick] };
const auto = { mode: 'auto' };
const task = { ...pick, instruction: 'Test', difficulty: 'complex', reason: 'Deep verification' };
const allowed = () => ({ available: true });
const list = workerCatalog(catalog, () => true, allowed);

function harness(config = auto, parallel = 'unlimited', models = catalog) {
  const jobs = new Map(), queues = {}, running = {}, events = [], limits = {}, blocked = new Set();
  const AGENTS = ['claude', 'codex', 'antigravity'];
  for (const a of AGENTS) { queues[a] = []; running[a] = new Set(); }
  const lead = { id: 'lead', root: 'R', mode: 'safe', agent: 'codex', cwd: 'work', agentTools: true,
    command: commandPlan(config, list), status: 'running' };
  running.codex.add(lead); jobs.set(lead.id, lead);
  const getSettings = () => ({ parallel });
  const jobRoot = j => j.root;
  const broadcast = (...args) => events.push(args);
  const queue = createJobQueue({
    AGENTS, jobs, queues, running, jobRoot, getSettings, broadcast, isClaudeUpdating: () => false,
    startJob(j) { running[j.agent].add(j); j.status = 'running'; j.child = { kill: () => finish(j, { ok: false }) }; },
  });
  function finish(j, { ok = true, error } = {}) {
    if (j.status === 'running') j.sessionId = j.resumeId || 'S' + j.id;
    j.status = 'done'; running[j.agent].delete(j);
    Object.assign(j, { ok, error, text_out: 'Result ' + j.id, files: [{ path: 'file-' + j.id }] });
    queue.pump(); j.onDone(j);
  }
  let n = 0;
  const command = createCommand({ jobs, queues, running, broadcast, getSettings, nextJobId: () => 'J' + ++n,
    enqueue: queue.enqueue, finishJob: finish, modelChoices: () => models, hasAgentAvailable: () => true,
    availability: (a, m) => ({ available: !blocked.has(m) }),
    messaging: { jobRoot, agentLimitsOf: () => limits, overTurnLimit: () => '', msgParty: j => ({ jobId: j.id }),
      messenger: { incoming: () => ({ promise: new Promise(() => {}), cancel() {} }),
        post: m => { events.push(m); return { id: 1, state: 'delivered' }; }, pump: async () => {} } },
  });
  command.prepare(lead);
  return { jobs, queues, running, events, limits, blocked, lead, queue, finish, command,
    run: (tasks, wait = false) => command.execute(lead, { op: 'run', tasks, wait }),
    op: (op, args = {}) => command.execute(lead, { op, ...args }) };
}

test('advertise only installed models with remaining quota and model-specific effort', () => {
  const rows = workerCatalog(catalog, a => a !== 'claude', (a, m) => ({ available: m !== 'alpha' }));
  assert.deepEqual(rows.map(x => x.model), ['beta', 'gemini-xhigh', 'gemini-basic']);
  assert.deepEqual(rows.map(x => x.efforts), [['low'], ['xhigh'], []]);
  assert.throws(() => commandPlan({ mode: 'manual', workers: [] }, list));
  assert.throws(() => commandPlan({ mode: 'manual', workers: [{ ...pick, effort: 'persistent' }] }, list));
  assert.throws(() => commandPlan({ mode: 'manual', workers: [{ ...pick, model: 'unknown' }] }, list));
  assert.throws(() => commandPlan({ mode: 'unknown' }, list));
  assert.throws(() => commandPlan(auto, []));
  assert.deepEqual(commandPlan({ ...auto, workers: [pick] }, list), auto);
});

test('manual duplicate slots keep exact roles, model, effort, independent sessions and capped permissions', async () => {
  const { lead, run, jobs, command, finish, op } = harness(manual);
  assert.match(lead.commandPrompt, /"slot":2/);
  assert.ok(command.checkCompletion(lead));
  const result = run([{ slot: 1, instruction: 'One', permission: 'auto' }, { slot: 2, instruction: 'Two' }], true);
  const a = jobs.get('J1'), b = jobs.get('J2');
  assert.equal(a.status, 'running'); assert.equal(b.status, 'running');
  assert.equal(a.root, 'R'); assert.equal(a.resumeId, null); assert.equal(b.resumeId, null);
  assert.equal(a.mode, 'safe'); assert.equal(b.mode, 'readonly');
  assert.equal(b.model, 'opus'); assert.equal(b.effort, 'high'); assert.equal(b.worker.role, 'Test');
  await assert.rejects(run([{ slot: 2, instruction: 'Overlapping' }]));
  finish(b); finish(a);
  const { workers } = await result;
  assert.deepEqual(workers.map(w => w.sessionId), ['SJ1', 'SJ2']);
  assert.deepEqual(workers.map(w => w.answer), ['Result J1', 'Result J2']);
  assert.equal(command.checkCompletion(lead), '');
  jobs.delete('J1');
  assert.deepEqual((await op('wait', { id: 'J1' })).workers[0].files, ['file-J1']);
  const follow = op('followup', { id: 'J1', instruction: 'Recheck' });
  assert.equal(jobs.get('J3').resumeId, 'SJ1');
  finish(jobs.get('J3')); await follow;
  await assert.rejects(op('followup', { id: 'J1', instruction: 'Wrong predecessor' }));
});

test('Antigravity Bypass carries through writable Codex workers and follow-ups', async () => {
  const codex = { ...task, agent: 'codex', model: 'alpha' };
  const { lead, run, jobs, finish, op, command } = harness();
  Object.assign(lead, { agent: 'antigravity', mode: 'bypass' });
  command.prepare(lead);
  assert.match(lead.commandPrompt, /권한 무시|Bypass/);
  await run([{ ...codex, permission: 'safe' }, { ...codex, permission: 'auto' }, codex,
    { ...codex, permission: 'readonly' }, { ...task, permission: 'safe' }]);
  assert.deepEqual(['J1', 'J2', 'J3', 'J4', 'J5'].map(id => jobs.get(id).mode),
    ['bypass', 'bypass', 'readonly', 'readonly', 'safe']);
  finish(jobs.get('J1'));
  await op('wait', { id: 'J1' });
  await op('followup', { id: 'J1', instruction: 'Continue', wait: false });
  assert.equal(jobs.get('J6').mode, 'bypass');
  assert.equal(jobs.get('J6').resumeId, 'SJ1');
  finish(jobs.get('J6'));
  await op('wait', { id: 'J6' });
  await op('followup', { id: 'J6', instruction: 'Read', permission: 'readonly', wait: false });
  assert.equal(jobs.get('J7').mode, 'readonly');
  await assert.rejects(run([{ ...codex, permission: 'bypass' }]));
});

test('Antigravity lead passes Bypass to writable Antigravity workers and rechecks follow-ups', async () => {
  const agy = { ...task, agent: 'antigravity', model: 'gemini-xhigh', effort: 'xhigh' };
  const { lead, run, jobs, finish, op, command } = harness();
  Object.assign(lead, { agent: 'antigravity', mode: 'bypass' });
  command.prepare(lead);
  const batch = await run([{ ...agy, permission: 'auto' }, { ...agy, permission: 'safe' },
    agy, { ...agy, permission: 'readonly' }, { ...task, permission: 'auto' }]);
  const modes = ['bypass', 'bypass', 'readonly', 'readonly', 'auto'];
  assert.deepEqual(batch.workers.map(w => w.permission), modes);
  assert.deepEqual(batch.workers.map(w => jobs.get(w.id).mode), modes);
  assert.match(lead.commandPrompt, /Codex.{1,12}Antigravity/);
  await assert.rejects(run([{ ...agy, permission: 'bypass' }]));
  let id = batch.workers[0].id;
  for (const [permission, expected] of [[undefined, 'bypass'], ['readonly', 'readonly'], [undefined, 'readonly']]) {
    finish(jobs.get(id));
    await op('wait', { id });
    const next = await op('followup', { id, instruction: 'Continue', permission, wait: false });
    id = next.workers[0].id;
    assert.equal(jobs.get(id).mode, expected);
    assert.equal(jobs.get(id).resumeId, 'SJ1');
  }
});

test('manual Antigravity assignments respect the lead permission and provider', async () => {
  const config = { mode: 'manual', workers: [{ agent: 'antigravity', model: 'gemini-xhigh', effort: 'xhigh' }] };
  for (const [agent, mode, expected] of [['antigravity', 'bypass', 'bypass'], ['antigravity', 'auto', 'auto'],
    ['antigravity', 'safe', 'safe'], ['antigravity', 'plan', 'readonly'], ['antigravity', 'readonly', 'readonly'],
    ['codex', 'bypass', 'auto'], ['claude', 'bypass', 'auto']]) {
    const { lead, run, jobs } = harness(config);
    Object.assign(lead, { agent, mode });
    await run([{ slot: 1, instruction: 'Check', permission: 'auto' }]);
    assert.equal(jobs.get('J1').mode, expected);
  }
});

test('manual workers use the actual lead mode, independent of worker selection mode', async () => {
  const config = { mode: 'manual', workers: [{ agent: 'codex', model: 'alpha', effort: 'high' }] };
  for (const [owner, mode, expected] of [['antigravity', 'bypass', 'bypass'], ['antigravity', 'auto', 'auto'],
    ['antigravity', 'safe', 'safe'], ['antigravity', 'plan', 'readonly'], ['claude', 'bypass', 'auto']]) {
    const { lead, run, jobs } = harness(config);
    Object.assign(lead, { agent: owner, mode });
    await run([{ slot: 1, instruction: 'Run', permission: 'auto' }]);
    assert.equal(jobs.get('J1').mode, expected);
  }
});

test('bad manual assignments and exhausted limits reject the whole batch before launching', async () => {
  const { run, jobs, lead, limits, blocked } = harness(manual);
  const good = { slot: 1, instruction: 'One' };
  for (const override of [{ slot: 3 }, { slot: 1 }, { effort: 'low' }, { role: 'Override' }, { model: 'sonnet' }, { permission: 'bypass' }]) {
    await assert.rejects(run([good, { slot: 2, instruction: 'Two', ...override }]));
  }
  blocked.add('opus'); await assert.rejects(run([good])); blocked.clear();
  limits.perTurn = 1; await assert.rejects(run([good, { ...good, slot: 2 }]));
  limits.depth = 1; lead.relayDepth = 1; await assert.rejects(run([good]));
  assert.equal(jobs.size, 1); assert.equal(lead.agentOut, undefined);
});

test('automatic choices require actual supported effort, difficulty and a reason', async () => {
  const { run, jobs, lead, command, blocked } = harness();
  for (const override of [{ difficulty: '' }, { reason: '' }, { effort: '' }, { model: 'fake' }, { effort: 'ultra' }]) {
    await assert.rejects(run([{ ...task, ...override }]));
  }
  lead.mode = 'readonly';
  await run([{ ...task, permission: 'auto', agent: 'antigravity', model: 'gemini-xhigh', effort: 'xhigh' },
    { ...task, agent: 'codex', model: 'alpha', effort: 'persistent' }]);
  const agy = jobs.get('J1'), codex = jobs.get('J2');
  assert.equal(agy.mode, 'readonly'); assert.equal(agy.effort, ''); assert.equal(agy.worker.effort, 'xhigh');
  assert.equal(codex.status, 'running'); assert.equal(codex.effort, 'persistent');
  command.prepare(agy); command.prepare(codex);
  codex.model = 'beta'; assert.throws(() => command.prepare(codex));
  blocked.add('gemini-xhigh'); assert.throws(() => command.prepare(agy));
});

test('no fixed worker ceiling, same-provider lead stays in its own session and lane', async () => {
  const { run, running, queue, lead, jobs } = harness();
  const worker = { ...task, agent: 'codex', model: 'alpha', effort: 'high' };
  await run(Array.from({ length: 105 }, () => worker));
  assert.equal(running.codex.size, 106);
  const next = { id: 'new', agent: lead.agent, root: lead.root };
  queue.enqueue(next);
  assert.equal(next.queuedWhy, 'lane');
  assert.equal(queue.blockedBy(jobs.get('J12')), null);
});

test('finite capacity queues workers without blocking the lead forever, cancellation drains the whole family', async () => {
  const { run, running, command, lead, queues, jobs } = harness(auto, 1);
  await assert.rejects(run([{ ...task, agent: 'codex', model: 'alpha', effort: 'high' }]));
  await run([task, task, task]);
  assert.equal(queues.claude.length, 2); assert.equal(jobs.get('J2').queuedWhy, 'limit');
  assert.equal(running.claude.size, 1);
  command.stopChildren(lead);
  assert.equal(queues.claude.length, 0); assert.equal(running.claude.size, 0);
  assert.equal(jobs.get('J2').sessionId, undefined);
  assert.equal(lead.status, 'running');
});

test('message, ask, stop and results are restricted to an exact lead and worker pair', async () => {
  const { run, op, lead, command, jobs, events, finish } = harness();
  await run([task, task]);
  const child = jobs.get('J2');
  await op('message', { id: 'J2', message: 'Confirm' });
  assert.equal(events.at(-1).to.jobId, 'J2'); assert.ok(events.at(-1).meta.exactJob);
  await command.execute(child, { op: 'ask', message: 'Question' });
  assert.equal(events.at(-1).to.jobId, lead.id);
  await assert.rejects(command.execute(child, { op: 'stop', id: 'J1' }));
  await assert.rejects(op('stop', { id: lead.id }));
  await op('stop', { id: 'J1' }); assert.equal(child.status, 'running');
  finish(child);
  assert.ok(command.checkCompletion(lead));
  const result = await op('wait');
  assert.equal(result.pending, false); assert.equal(command.checkCompletion(lead), '');
  lead.status = 'done'; await assert.rejects(op('run', { tasks: [task] }));
});

test('only command turns receive the dedicated MCP tool, with worker-only ask', () => {
  for (const role of ['', 'lead', 'worker']) {
    const r = spawnSync(process.execPath, [path.resolve(__dirname, '../hooks/agentchat-mcp.js')], {
      input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n', encoding: 'utf8', windowsHide: true,
      env: { ...process.env, AGENT_CHAT_COMMAND: role },
    });
    assert.equal(r.status, 0, r.stderr);
    const tools = JSON.parse(r.stdout).result.tools;
    const command = tools.find(t => t.name === 'command_workers');
    assert.equal(!!command, !!role);
    assert.equal(tools.some(t => t.name === 'delegate'), false);
    const send = tools.find(t => t.name === 'send_to_conversation');
    assert.equal(!!send, role !== 'worker');
    if (send) assert.equal(send.inputSchema.properties.as_user_instruction.type, 'boolean');
    if (role === 'worker') assert.deepEqual(command.inputSchema.properties.op.enum, ['ask']);
    if (role === 'lead') assert.ok(command.inputSchema.properties.op.enum.includes('followup'));
  }
});

test('automatic dispatch cannot silently redirect a known alias before the next status read', async () => {
  const entry = { slug: 'opus', id: 'opus-v1', levels: ['high'] };
  const { run, op, jobs } = harness(auto, 'unlimited', { ...catalog, claude: [entry] });
  entry.id = 'opus-v2';
  await assert.rejects(run([task]), /status/);
  assert.equal(jobs.size, 1);
  const { catalog: fresh } = await op('status', { refresh: true });
  assert.equal(fresh.find(x => x.model === 'opus').resolvedModel, 'opus-v2');
  await run([task]);
  assert.equal(jobs.get('J1').worker.resolvedModel, 'opus-v2');
});
