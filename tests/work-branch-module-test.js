'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorkBranch } = require('../src/server/work-branch');
const { byLang, CONTEXT_END } = require('../src/server/prompts');
const { T } = require('../src/server/i18n');
const B = require('../src/studio/core/studio-branch');
const gate = require('../src/studio/ops/studio-gate');

// The checkout, model queue and merge destination are all in memory.
function fixture(t) {
  const me = { id: 'parent', version: 'v1', agent: 'claude', cwd: 'main', mode: 'safe', status: 'running', root: 'chat' };
  const branch = { id: 'b1', owner: 'codex', title: 'Review', state: 'open' };
  const jobs = [], notes = [], cards = [], writes = [], events = [];
  const spec = { gates: {} }, approval = { behavior: 'allow' };
  const prep = { changed: ['a.js'], ours: { files: {} }, merged: { files: { 'a.js': 'new' } } };
  const versions = {
    record: id => ({ id }),
    studio: { task: () => ({ base: 'old', tip: 'new' }), rev: (_, id) => ({ tree: id === 'new' ? prep.merged : prep.ours }) },
  };
  t.mock.method(B, 'projectOf', (v, folder) => { assert.equal(v, versions); return { p: 'project', folder }; });
  t.mock.method(B, 'branchOf', (_, p, id) => { assert.equal(p, 'project'); assert.equal(id, branch.id); return branch; });
  t.mock.method(B, 'ensureCheckout', () => 'copy');
  t.mock.method(B, 'prepareMerge', () => prep);
  t.mock.method(B, 'specOf', () => spec);
  t.mock.method(B, 'gateSpec', s => s);
  t.mock.method(gate, 'findProtectedChanges', () => ['a.js']);
  t.mock.method(gate, 'check', async () => { events.push('check'); return { ok: true }; });
  t.mock.method(B, 'applyMerge', (_, opts) => { events.push('write'); writes.push(opts); return { written: prep.changed, removed: [] }; });
  const { workBranch } = createWorkBranch({
    versions, T, byLang, CONTEXT_END, NAME: { claude: 'Claude', codex: 'Codex' }, EFFORT_RE: /^(low|high)$/,
    hasAgentAvailable: agent => agent === 'codex', agentLimitsOf: () => ({ depth: 3 }),
    jobRoot: job => job.root, findConversation: () => ({ name: 'Topic' }),
    lastChoiceFor: () => ({ model: 'saved', effort: 'low' }), nextJobId: () => 'child-' + jobs.length,
    attachToConversation(job, root, direct) { job.attached = { root, direct }; },
    enqueue(job) { jobs.push(job); },
    broadcast(type, { jobId, note }) { assert.equal(type, 'job.note'); assert.equal(jobId, me.id); notes.push(note); },
    async approvalAsk(job, card) { events.push('ask'); assert.equal(job, me); cards.push(card); return approval; },
  });
  const call = (op, options) => workBranch(me, { op, branch: branch.id, ...options });
  return { call, me, branch, jobs, notes, cards, writes, events, spec, prep, versions, approval };
}

test('read-only and plan turns may inspect a branch but cannot mutate it', async t => {
  const { call, me, branch } = fixture(t);
  t.mock.method(B, 'status', (_, p) => p);
  t.mock.method(B, 'diff', (_, p, b, path) => ({ b, path }));
  for (const mode of ['readonly', 'plan']) {
    me.mode = mode;
    assert.equal(await call(), 'project');
    assert.deepEqual(await call('diff', { path: 'a.js' }), { b: branch, path: 'a.js' });
    for (const op of ['fork', 'run', 'merge', 'close']) await assert.rejects(call(op), /읽기 전용/);
  }
});

test('fork requires a turn record and both fork and close notify the parent', async t => {
  const { call, me, notes } = fixture(t);
  t.mock.method(B, 'fork', (_, opts) => opts);
  t.mock.method(B, 'close', (_, p, b) => b.id);
  const r = await call('fork', { title: 'Draft', agent: 'codex' });
  assert.deepEqual(r.record, { id: 'v1' });
  assert.equal(r.owner, 'codex');
  assert.equal(r.title, 'Draft');
  assert.equal(await call('close'), 'b1');
  assert.equal(notes.length, 2);
  delete me.version;
  await assert.rejects(call('fork'), /작업 기록/);
});

test('invalid branch runs stop before checkout or enqueue', async t => {
  const { call, branch, me, jobs } = fixture(t);
  const run = () => call('run', { instruction: 'go', wait: false });
  branch.state = 'closed';
  await assert.rejects(run(), /closed/);
  branch.state = 'open';
  branch.owner = 'missing';
  await assert.rejects(run(), /이 PC에 없다/);
  branch.owner = 'claude';
  me.relayDepth = 3;
  await assert.rejects(run(), /3단계/);
  me.relayDepth = 2;
  await assert.rejects(call('run', { instruction: '  ' }), /instruction/);
  me.branchRuns = 6;
  await assert.rejects(run(), /6번/);
  assert.equal(B.ensureCheckout.mock.callCount(), 0);
  assert.equal(jobs.length, 0);
});

test('a detached run uses the branch copy, caps permission and falls back to the last model choice', async t => {
  const { call, me, jobs } = fixture(t);
  const result = await call('run', { wait: false, instruction: '  go  ', permission: 'auto', model: 'bad name', effort: 'invalid' });
  const job = jobs[0];
  assert.equal(result.childJobId, 'child-0');
  assert.deepEqual([job.agent, job.branchOf, job.cwd, job.delegateFrom, job.relayDepth], ['codex', 'b1', 'copy', me.id, 1]);
  assert.deepEqual([job.mode, job.model, job.effort], ['safe', 'saved', 'low']);
  assert.deepEqual(job.attached, { root: 'chat', direct: false });
  assert.ok(job.text.includes(CONTEXT_END + '\n' + byLang('[분기 작업]', '[Branch task]') + ' go\n'));
  delete me.root;
  await call('run', { wait: false, instruction: 'go', permission: 'readonly', model: 'other', effort: 'high' });
  assert.deepEqual([jobs[1].attached, jobs[1].mode, jobs[1].model, jobs[1].effort], [undefined, 'readonly', 'other', 'high']);
});

test('waiting returns a bounded answer and the branch diff, or the child error if revision lookup fails', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, jobs, versions } = fixture(t);
  const first = call('run', { instruction: 'go' });
  jobs[0].onDone({ ...jobs[0], ok: true, text_out: 'x'.repeat(20001) });
  const ok = await first;
  assert.equal(ok.answer.length, 20000);
  assert.deepEqual(ok.branchChanged, ['a.js']);
  assert.ok(ok.next);
  versions.studio.task = () => { throw Error('missing'); };
  const second = call('run', { instruction: 'go' });
  jobs[1].onDone({ ...jobs[1], ok: false, error: 'failed' });
  const failed = await second;
  assert.deepEqual([failed.ok, failed.error, failed.next, failed.branchChanged], [false, 'failed', undefined, []]);
});

test('a short wait is clamped to 30 seconds and expiry keeps the child running', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, jobs, notes } = fixture(t);
  const pending = call('run', { instruction: 'go', timeout_sec: 1 });
  t.mock.timers.tick(30000);
  const r = await pending;
  assert.deepEqual([r.ok, r.running, r.childJobId], [false, true, jobs[0].id]);
  assert.match(r.note, /^30초/);
  jobs[0].onDone({ ok: true, text_out: 'late answer' });
  assert.match(notes.at(-1), /late answer/);
});

test('a conflict returns before review or writes', async t => {
  const { call, prep, events } = fixture(t);
  prep.conflicts = ['a.js'];
  const choices = [{ file: 'a.js', use: 'folder' }];
  const result = await call('merge', { choices });
  assert.deepEqual(B.prepareMerge.mock.calls[0].arguments[1].choices, choices);
  assert.deepEqual(result.conflicts, prep.conflicts);
  assert.deepEqual(events, []);
});

test('safe merges and projects requiring review wait for approval before checking and writing', async t => {
  const { call, me, spec, events, cards, writes } = fixture(t);
  const result = await call('merge');
  assert.deepEqual(result.protectedFiles, ['a.js']);
  assert.deepEqual(cards[0].input, { branch: 'b1', folder: 'main', files: ['a.js'] });
  me.mode = 'auto';
  spec.gates.requireReview = true;
  await call('merge');
  assert.deepEqual(events, ['ask', 'check', 'write', 'ask', 'check', 'write']);
  for (const w of writes) assert.deepEqual([w.approvedBy, w.by, w.evidence.ok], ['user', 'v1', true]);
});

test('a denied request or a completed parent prevents the merge', async t => {
  const { call, me, approval, events } = fixture(t);
  approval.behavior = 'deny';
  approval.message = 'blocked';
  assert.match((await call('merge')).error, /blocked/);
  approval.behavior = 'allow';
  me.status = 'done';
  assert.equal((await call('merge')).ok, false);
  assert.deepEqual(events, ['ask', 'ask']);
});

test('automatic merges prompt for protected changes and pre-approved merges still run checks', async t => {
  const { call, me, spec, events, writes } = fixture(t);
  me.mode = 'auto';
  await call('merge');
  me.mode = 'bypass';
  spec.gates.requireReview = true;
  await call('merge');
  me.mode = 'safe';
  me.allowTools = new Set(['분기 합치기']);
  await call('merge');
  assert.deepEqual(events, ['ask', 'check', 'write', 'check', 'write', 'check', 'write']);
  assert.deepEqual(writes.map(w => w.approvedBy), ['user', 'auto', 'auto']);
  gate.check.mock.mockImplementation(async () => ({ ok: false, error: 'syntax', steps: ['parse'] }));
  const r = await call('merge');
  assert.equal(r.ok, false);
  assert.deepEqual(r.checks, ['parse']);
  assert.equal(writes.length, 3);
});
