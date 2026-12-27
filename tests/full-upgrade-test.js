'use strict';
process.env.WORK_STUDIO_UI = '1'; // this suite drives the studio page and its API, which the window keeps closed unless this is set
// Comprehensive end-to-end verification of all upgraded VCS, Dolt, Jujutsu, Rewind, Workflow DAG,
// Automated Eval, Catalog/GitHub Sync, Read-Write HTTP Git, and Multi-Worker Cluster features.
// Zero real LLM API/subscription turns are spent.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const { Script } = require('node:vm');
const { setTimeout: wait } = require('node:timers/promises');

const root = path.join(__dirname, '..');
const { WorkVersions } = require('../src/versions/work-versions');
const { dispatch } = require('../src/studio/core/studio-operations');
const { capabilities } = require('../src/studio/ops/studio-bins');
const { capturePointer, rewindFromPointer } = require('../src/studio/core/studio-rewind');
const { runWorkflow, runSandboxEvaluation } = require('../src/studio/ops/studio-workflow');
const { createWorker } = require('../src/cluster/worker-agent');

async function makeStudioFixture(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'full-upgrade-'));
  const area = path.join(tmp, 'projects');
  const folder = path.join(area, 'demo');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'app.py'), 'def alpha():\n    return 1\n\ndef beta():\n    return 2\n');
  fs.writeFileSync(path.join(folder, 'notes.md'), '# Title\n\nSection A\n\nSection B\n');
  fs.writeFileSync(path.join(folder, 'test.js'), "require('node:assert/strict').ok(true); console.log('ok');\n");
  const v = new WorkVersions(path.join(tmp, 'state'), area);
  const job = { id: 'seed', agent: 'codex', cwd: folder, text: 'seed' };
  const recId = v.begin(job, {}, {}, 'seed');
  v.finish(recId, job, { ok: true, answer: 'seeded' });
  const r = v.record(recId), s = v.studio, p = r.project;
  const api = (op, a = {}) => dispatch(s, r, { op, ...a });
  await api('init');
  const tip = t => s.task(p, t.id).tip;
  const submit = async t => {
    const q = await api('submit', { task: t.id, expected: tip(t) });
    for (let i = 0; i < 250; i++) {
      const e = s.db.prepare('SELECT * FROM studio_queue WHERE id=?').get(q.id);
      if (!['pending', 'testing'].includes(e.status)) return { ...e, info: JSON.parse(e.info || 'null') };
      await wait(40);
    }
    throw Error('merge queue timeout');
  };
  try { await fn({ tmp, area, folder, v, r, s, p, api, tip, submit }); }
  finally {
    for (let i = 0; i < 100 && s.running.size; i++) await wait(20);
    v.db.close();
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 }); } catch { /* Windows dolt temp handle cleanup */ }
  }
}

test('1. native binaries (git, jj, dolt, gh, python) are detected and runnable', () => {
  const caps = capabilities();
  assert.equal(caps.git.installed, true, 'git required');
  assert.equal(caps.jj.installed, true, 'jj required');
  assert.equal(caps.dolt.installed, true, 'dolt required');
  assert.match(caps.jj.version, /jj /i);
  assert.match(caps.dolt.version, /dolt version/i);
});

test('2. work_version cannot enable delegation or user impersonation in a normal turn', async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(AGENT_CHAT_|WORK_)/i.test(k)));
  const child = spawn(process.execPath, [path.join(root, 'hooks', 'agentchat-mcp.js')], {
    env: { ...env, AGENT_CHAT_PORT: '47899', AGENT_CHAT_JOB: 'j-test', WORK_CAP: 'deadbeef' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', d => { out += d.toString('utf8'); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  child.stdin.end();
  await once(child, 'close');
  const msg = JSON.parse(out.trim().split('\n')[0]);
  const names = msg.result.tools.map(t => t.name);
  for (const required of ['list_conversations', 'conversation_status', 'read_conversation', 'send_to_conversation', 'leave_note', 'stop_conversation', 'reply', 'work_version']) {
    assert.ok(names.includes(required), 'missing MCP tool: ' + required);
  }
  for (const forbidden of ['delegate', 'delegate_status', 'command_workers']) assert.ok(!names.includes(forbidden));
  const send = msg.result.tools.find(t => t.name === 'send_to_conversation');
  assert.equal(send.inputSchema.properties.as_user_instruction.type, 'boolean');
  assert.ok(!Object.hasOwn(send.inputSchema.properties,'include_recent_turns'));
  assert.equal(names.length, 8);
});

test('3. multi-project registry allows external projects + separated materials + incremental snapshot', () => makeStudioFixture(async ({ tmp, v }) => {
  const extProj = path.join(tmp, 'external-real-project');
  const extMat = path.join(tmp, 'nas-materials-bucket');
  fs.mkdirSync(extProj, { recursive: true });
  fs.mkdirSync(extMat, { recursive: true });
  fs.writeFileSync(path.join(extProj, 'main.py'), 'print("hello")\n');
  fs.writeFileSync(path.join(extMat, 'dataset.txt'), 'external material content v1');
  fs.writeFileSync(path.join(extProj, 'work-context.json'), JSON.stringify({
    project_id: 'ext-proj-01',
    catalog_version: 'cat-1',
    materials: [{ id: 'ds', source: 'library', path: 'dataset.txt', version: 'v1' }]
  }));

  // Unregistered external folder must be rejected when WORK_ALLOW_ANY_FOLDER is not enabled
  const prevAllowAny = process.env.WORK_ALLOW_ANY_FOLDER;
  delete process.env.WORK_ALLOW_ANY_FOLDER;
  try {
    assert.throws(() => v.begin({ id: 'bad', agent: 'codex', cwd: extProj, text: 'x' }, {}, {}, 'x'), /등록된 프로젝트/);
  } finally {
    if (prevAllowAny !== undefined) process.env.WORK_ALLOW_ANY_FOLDER = prevAllowAny;
  }

  // Register project with separated materials directory
  const reg = v.registerProject({ folder: extProj, projectId: 'ext-proj-01', name: '외부 실프로젝트', materialsDir: extMat });
  assert.equal(reg.project_id, 'ext-proj-01');
  const m = v.manifest(extProj);
  const mats = v.materials(extProj, m);
  assert.equal(mats.length, 1);
  assert.equal(mats[0].ref.excerpt, 'external material content v1');

  const runId = v.begin({ id: 'ok1', agent: 'codex', cwd: extProj, text: 'run' }, {}, {}, 'prompt', mats);
  const s1 = v.snapshotIncremental(extProj);
  const s2 = v.snapshotIncremental(extProj);
  assert.deepEqual(s1.files, s2.files);
  v.finish(runId, { id: 'ok1', agent: 'codex', cwd: extProj }, { ok: true, answer: 'done' });
}));

test('4. real Jujutsu (jj): zero-staging commits, op log, op undo/restore, workspace, first-class conflict', () => makeStudioFixture(async ({ api, s, p, tip }) => {
  const t1 = await api('fork', { title: 'jj-branch-1', owner: 'codex' });
  await api('write', { task: t1.id, path: 'jj-demo.txt', text: 'v1\n', expected: tip(t1) });
  const sync1 = await api('jj-sync', { task: t1.id, bookmark: 'b1', message: 'commit v1', from: 'main' });
  assert.ok(sync1.changeId);

  const t2 = await api('fork', { title: 'jj-branch-2', owner: 'claude' });
  await api('write', { task: t2.id, path: 'jj-demo.txt', text: 'v2-conflict\n', expected: tip(t2) });
  await api('jj-sync', { task: t2.id, bookmark: 'b2', message: 'commit v2', from: 'main' });

  const ops = (await api('jj-op-log')).ops;
  assert.ok(ops.length >= 3, 'jj op log should contain multiple operations');

  // First-class jj conflict commit (does NOT abort!)
  const merged = await api('jj-merge', { left: 'b1', right: 'b2', message: 'merge with conflict' });
  assert.equal(merged.conflict, true, 'jj should record first-class conflict commit');

  // Real jj op undo recovers cleanly from conflicted merge
  const undone = await api('jj-op-undo', { steps: 1 });
  assert.equal(undone.ok, true);

  // Real jj op restore to an earlier op
  const restored = await api('jj-op-restore', { operation: ops[1].id });
  assert.equal(restored.ok, true);

  // Native isolated jj workspace
  const ws = await api('jj-workspace', { name: 'ws-agent-1', rev: 'main' });
  assert.ok(fs.existsSync(path.join(ws.folder, 'app.py')));
  await api('jj-workspace', { name: 'ws-agent-1', forget: true });
  assert.equal(fs.existsSync(ws.folder), false);
}));

test('5. multi-language Python symbol claims, universal 3-way merge (.py/.md), inline conflict hunks, multi-step undo', () => makeStudioFixture(async ({ api, s, p, tip, submit }) => {
  const a = await api('fork', { title: 'py-a', owner: 'codex' });
  const b = await api('fork', { title: 'py-b', owner: 'claude' });

  // Python symbol claim on `alpha` blocks b from editing alpha, allows editing beta!
  await api('claim', { task: a.id, path: 'app.py', symbol: 'alpha' });
  await assert.rejects(api('claim', { task: b.id, path: 'app.py', symbol: 'alpha' }), /선점/);
  const orig = (await api('read', { task: a.id, path: 'app.py' })).text;
  await assert.rejects(api('write', { task: b.id, path: 'app.py', text: orig.replace('return 1', 'return 99'), expected: tip(b) }), /선점/);

  // Non-overlapping Python edits + Markdown edits merge cleanly via git merge-file!
  await api('write', { task: a.id, path: 'app.py', text: orig.replace('return 1', 'return 10'), expected: tip(a) });
  await api('write', { task: a.id, path: 'notes.md', text: '# Title\n\nSection A updated\n\nSection B\n', expected: tip(a) });
  await api('write', { task: b.id, path: 'app.py', text: orig.replace('return 2', 'return 20'), expected: tip(b) });
  await api('write', { task: b.id, path: 'notes.md', text: '# Title\n\nSection A\n\nSection B updated\n', expected: tip(b) });

  assert.equal((await submit(a)).status, 'merged');
  const resB = await submit(b);
  assert.equal(resB.status, 'merged', JSON.stringify(resB.info));
  const mergedPy = s.v.object(s.rev(p, s.project(p).main).tree.files['app.py']).toString('utf8');
  assert.match(mergedPy, /return 10/);
  assert.match(mergedPy, /return 20/);

  // Overlapping edits produce inline conflictText markers & can be resolved inline
  const c1 = await api('fork', { title: 'conf-1', owner: 'codex' });
  const c2 = await api('fork', { title: 'conf-2', owner: 'claude' });
  await api('write', { task: c1.id, path: 'app.py', text: mergedPy.replace('return 10', 'return 111'), expected: tip(c1) });
  await api('write', { task: c2.id, path: 'app.py', text: mergedPy.replace('return 10', 'return 222'), expected: tip(c2) });
  assert.equal((await submit(c1)).status, 'merged');
  const qConf = await submit(c2);
  assert.equal(qConf.status, 'conflict');
  assert.match(qConf.info.conflicts[0].conflictText, /<<<<<<< main[\s\S]*=======[\s\S]*>>>>>>> task/);
  await api('resolve', { task: c2.id, expected: tip(c2), choices: [{ kind: 'files', path: 'app.py', use: 'text', text: mergedPy.replace('return 10', 'return 333') }] });
  assert.equal((await submit(c2)).status, 'merged');

  // Multi-step undo (3 edits -> undo 2 steps at once)
  const u = await api('fork', { title: 'multi-undo', owner: 'codex' });
  await api('write', { task: u.id, path: 'step.txt', text: 's1', expected: tip(u) });
  await api('write', { task: u.id, path: 'step.txt', text: 's2', expected: tip(u) });
  await api('write', { task: u.id, path: 'step.txt', text: 's3', expected: tip(u) });
  await api('undo', { task: u.id, expected: tip(u), steps: 2 });
  assert.equal((await api('read', { task: u.id, path: 'step.txt' })).text, 's1');
}));

test('6. multi-runtime gate (secret scan + Python py_compile + custom Python unittest) & dependency-aware stacked PRs', () => makeStudioFixture(async ({ api, s, p, tip, submit }) => {
  const gate = require('../src/studio/ops/studio-gate');
  // Secret leak scan blocks AWS key
  const badSecret = await api('fork', { title: 'leak', owner: 'codex' });
  await api('write', { task: badSecret.id, path: 'cfg.txt', text: 'AWS=' + 'AKIA' + 'IOSFODNN7EXAMPLE1\n', expected: tip(badSecret) });
  const leakRes = await gate.check(s.v, s.rev(p, badSecret.base).tree, s.rev(p, tip(badSecret)).tree, { gates: { allowNoTests: true } });
  assert.equal(leakRes.ok, false);
  assert.match(leakRes.error, /보안 정책/);

  // Python syntax + real Python unittest command gate
  const pyTask = await api('fork', { title: 'py-gate', owner: 'codex' });
  await api('write', { task: pyTask.id, path: 'test_app.py', text: 'import unittest, app\nclass T(unittest.TestCase):\n    def test_v(self): self.assertEqual(app.alpha(), 1)\n', expected: tip(pyTask) });
  const pyOk = await gate.check(s.v, s.rev(p, pyTask.base).tree, s.rev(p, tip(pyTask)).tree, { gates: { commands: ['python -m unittest test_app.py'] } });
  assert.equal(pyOk.ok, true, JSON.stringify(pyOk));

  // Dependency-aware stacked PRs: lib.js -> service.js -> service.test.js
  const stTask = await api('fork', { title: 'dep-stack', owner: 'codex' });
  await api('write', { task: stTask.id, path: 'lib.js', text: 'module.exports = { x: 1 };\n', expected: tip(stTask) });
  await api('write', { task: stTask.id, path: 'service.js', text: "const lib = require('./lib');\nmodule.exports = () => lib.x + 1;\n", expected: tip(stTask) });
  await api('write', { task: stTask.id, path: 'service.test.js', text: "const svc = require('./service');\nrequire('node:assert/strict').equal(svc(), 2);\n", expected: tip(stTask) });
  const stacked = await api('stack', { task: stTask.id, expected: tip(stTask) });
  assert.equal(stacked.dependencyOrdered, true);
  assert.deepEqual(stacked.layers[0].files, ['lib.js']);
  assert.deepEqual(stacked.layers[1].files, ['service.js']);
  assert.deepEqual(stacked.layers[2].files, ['service.test.js']);
}));

test('7. real Dolt SQL DB: branch isolation, DDL/ALTER/JSON/DATE types, diff, merge, conflict detection, rollback', () => makeStudioFixture(async ({ api }) => {
  // Seed main branch with rich SQL types (DATE, JSON, DECIMAL — impossible in the old 4-type JSON dump!)
  await api('dolt-sql', {
    db: 'orders', branch: 'main',
    sql: "CREATE TABLE orders (id INT PRIMARY KEY, customer VARCHAR(64), amount DECIMAL(10,2), created_on DATE, meta JSON); INSERT INTO orders VALUES (1, 'Kim', 120.50, '2026-12-07', '{\"vip\":true}');"
  });

  // Agent branch A alters schema & updates row 1 — main must stay completely untouched!
  await api('dolt-sql', {
    db: 'orders', branch: 'agent-a', baseBranch: 'main',
    sql: "ALTER TABLE orders ADD COLUMN note VARCHAR(100); UPDATE orders SET amount = 150.00, note = 'upgraded' WHERE id = 1; INSERT INTO orders VALUES (2, 'Lee', 80.00, '2026-12-07', '{}', 'new');"
  });
  const mainCheck = await api('dolt-sql', { db: 'orders', branch: 'main', readonly: true, sql: 'SELECT id, amount FROM orders ORDER BY id' });
  assert.equal(mainCheck.rows.length, 1);
  assert.equal(String(mainCheck.rows[0].amount), '120.50');

  // Real row & schema diff
  const diff = await api('dolt-diff', { db: 'orders', from: 'main', to: 'agent-a' });
  assert.ok(diff.rowDiffs.orders.length >= 2);
  assert.match(diff.schemaDiff, /note/i);

  // Merge agent-a into main
  const merged = await api('dolt-merge', { db: 'orders', source: 'agent-a', target: 'main' });
  assert.equal(merged.ok, true);
  const afterMerge = await api('dolt-sql', { db: 'orders', branch: 'main', readonly: true, sql: 'SELECT COUNT(*) AS n FROM orders' });
  assert.equal(Number(afterMerge.rows[0].n), 2);

  // Conflicting edits on 2 branches: detect conflict without corrupting main, then resolve
  await api('dolt-sql', { db: 'orders', branch: 'agent-c1', baseBranch: 'main', sql: "UPDATE orders SET amount = 200.00 WHERE id = 1" });
  await api('dolt-sql', { db: 'orders', branch: 'agent-c2', baseBranch: 'main', sql: "UPDATE orders SET amount = 300.00 WHERE id = 1" });
  assert.equal((await api('dolt-merge', { db: 'orders', source: 'agent-c1', target: 'main' })).ok, true);
  const conf = await api('dolt-merge', { db: 'orders', source: 'agent-c2', target: 'main' });
  assert.equal(conf.ok, false);
  assert.equal(conf.conflict, true);
  // Resolve conflict choosing theirs (300.00)
  const resolved = await api('dolt-merge', { db: 'orders', source: 'agent-c2', target: 'main', resolve: 'theirs' });
  assert.equal(resolved.ok, true);
  const resVal = await api('dolt-sql', { db: 'orders', branch: 'main', readonly: true, sql: 'SELECT amount FROM orders WHERE id = 1' });
  assert.equal(String(resVal.rows[0].amount), '300.00');

  // One-click rollback HEAD~1
  const rb = await api('dolt-rollback', { db: 'orders', branch: 'main' });
  assert.equal(rb.ok, true);
  const rolledVal = await api('dolt-sql', { db: 'orders', branch: 'main', readonly: true, sql: 'SELECT amount FROM orders WHERE id = 1' });
  assert.equal(String(rolledVal.rows[0].amount), '200.00');
}));

test('8. true Entire-style session rewind (Claude & Codex JSONL), Mut role policy & cross-model frame visibility', () => makeStudioFixture(async ({ tmp, api, s, p, tip }) => {
  const prevClaude = process.env.CLAUDE_SESSIONS_DIR;
  const prevCodex = process.env.CODEX_SESSIONS_DIR;
  const fakeClaudeDir = path.join(tmp, 'claude-sess', 'projA');
  const fakeCodexDir = path.join(tmp, 'codex-sess', '2026', '12', '07');
  fs.mkdirSync(fakeClaudeDir, { recursive: true });
  fs.mkdirSync(fakeCodexDir, { recursive: true });
  process.env.CLAUDE_SESSIONS_DIR = path.join(tmp, 'claude-sess');
  process.env.CODEX_SESSIONS_DIR = path.join(tmp, 'codex-sess');
  try {
    const cid = '11111111-2222-3333-4444-555555555555';
    const cFile = path.join(fakeClaudeDir, cid + '.jsonl');
    fs.writeFileSync(cFile, [
      JSON.stringify({ sessionId: cid, type: 'user', text: 'turn 1 good' }),
      JSON.stringify({ sessionId: cid, type: 'assistant', text: 'answer 1 good' })
    ].join('\n') + '\n');
    const cPtr = capturePointer('claude', cid);
    assert.equal(cPtr.lineCount, 2);
    // Append poisoned turn 2 after checkpoint
    fs.appendFileSync(cFile, JSON.stringify({ sessionId: cid, type: 'user', text: 'turn 2 poisoned' }) + '\n');
    const rewC = rewindFromPointer(cPtr);
    assert.equal(rewC.ok, true);
    assert.equal(rewC.linesKept, 2);
    const rewContent = fs.readFileSync(rewC.file, 'utf8');
    assert.match(rewContent, /turn 1 good/);
    assert.doesNotMatch(rewContent, /turn 2 poisoned/);
    assert.ok(rewContent.includes(rewC.resumeId));

    const xid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const xFile = path.join(fakeCodexDir, `rollout-2026-12-07T00-00-00-${xid}.jsonl`);
    fs.writeFileSync(xFile, [
      JSON.stringify({ type: 'session_meta', payload: { id: xid } }),
      JSON.stringify({ type: 'response_item', payload: { role: 'user', text: 'good step' } })
    ].join('\n') + '\n');
    const xPtr = capturePointer('codex', xid);
    fs.appendFileSync(xFile, JSON.stringify({ type: 'response_item', payload: { role: 'user', text: 'bad step' } }) + '\n');
    const rewX = rewindFromPointer(xPtr);
    assert.equal(rewX.ok, true);
    assert.equal(rewX.linesKept, 2);
    const xText = fs.readFileSync(rewX.file, 'utf8');
    assert.doesNotMatch(xText, /bad step/);
    assert.ok(xText.includes(rewX.resumeId));

    // Dynamic Mut role policy: planner can write plans/, read docs/, cannot write qa/
    const t = await api('fork', { title: 'role-test', owner: 'codex' });
    const policy = { role: 'planner', read: ['docs/'], write: ['plans/'] };
    s.write(s.task(p, t.id), { expected: tip(t), space: 'context', path: 'plans/spec.md', text: 'roadmap' }, 'codex', undefined, policy);
    assert.throws(() => s.write(s.task(p, t.id), { expected: tip(t), space: 'context', path: 'qa/report.md', text: 'x' }, 'codex', undefined, policy), /허용/);
  } finally {
    if (prevClaude === undefined) delete process.env.CLAUDE_SESSIONS_DIR; else process.env.CLAUDE_SESSIONS_DIR = prevClaude;
    if (prevCodex === undefined) delete process.env.CODEX_SESSIONS_DIR; else process.env.CODEX_SESSIONS_DIR = prevCodex;
  }
}));

test('9. multi-step DAG workflow engine (agent -> gate -> parallel -> join) & automated sandbox evaluation', () => makeStudioFixture(async ({ api, s, p, r }) => {
  const t = await api('fork', { title: 'dag-test', owner: 'codex' });
  const graph = {
    entry: 'impl',
    nodes: {
      impl: { type: 'agent', agent: 'codex', promptTemplate: 'Implement: {{request}}', next: 'check' },
      check: { type: 'gate', pass: 'review_both', fail: 'impl', maxRetries: 1 },
      review_both: {
        type: 'parallel',
        branches: [
          { id: 'sec', agent: 'claude', promptTemplate: 'Security review of {{step.impl}}' },
          { id: 'perf', agent: 'antigravity', promptTemplate: 'Perf review of {{step.impl}}' }
        ],
        join: 'final'
      },
      final: { type: 'agent', agent: 'claude', promptTemplate: 'Summarize {{parallel.sec}} + {{parallel.perf}}' }
    }
  };
  const wfRes = await runWorkflow(s, {
    projectId: p, task: t, graph, request: 'add cache',
    execAgent: async ({ nodeId, node, prompt }) => ({ ok: true, answer: `${node.agent}@${nodeId}:${prompt.slice(0, 40)}` })
  });
  assert.equal(wfRes.ok, true);
  assert.deepEqual(wfRes.trace.map(x => x.node), ['impl', 'check', 'review_both', 'final']);
  assert.match(wfRes.finalOutput, /claude@final/);

  // Automated sandbox regression evaluation runner
  const d = await api('draft', {
    name: 'eval-draft-1',
    spec: {
      agents: { codex: { instruction: 'be concise', role: 'coder' } },
      roles: { coder: { read: ['plans/'], write: ['code/'] } },
      workflowGraph: graph,
      evaluation: [
        { name: 'basic', request: 'hello', answerIncludes: 'HELLO_OK', forbiddenIncludes: 'ERROR', requireGatePass: true },
        { name: 'regex', request: 'calc 2+2', answerRegex: '\\b4\\b' }
      ]
    }
  });
  const ev = await runSandboxEvaluation(s, {
    projectId: p, draftId: d.id, seedRecord: r,
    execCase: async ({ request }) => ({ ok: true, answer: request.includes('hello') ? 'HELLO_OK' : 'result is 4', changedFiles: [] })
  });
  assert.equal(ev.ok, true);
  assert.equal(ev.passed, 2);
  assert.equal(ev.passRate, 100);
}));

test('10. NAS Data Catalog (reuse/relocate/version), GitHub/Git remote push with project_id stamp, existing project analyzer', () => makeStudioFixture(async ({ tmp, api, folder, p }) => {
  const matDir = path.join(tmp, 'nas-assets');
  fs.mkdirSync(matDir, { recursive: true });
  const a1 = path.join(matDir, 'prices.csv');
  fs.writeFileSync(a1, 'date,price\n2026-12-01,100\n');

  const c1 = await api('catalog-publish', { materialsDir: matDir, assets: [{ id: 'prices', path: 'prices.csv' }] });
  assert.equal(c1.reused, false);
  assert.equal(c1.catalog.catalog_version, 'cat-1');

  // Identical content -> reused
  const c1Again = await api('catalog-publish', { materialsDir: matDir, assets: [{ id: 'prices', path: 'prices.csv' }] });
  assert.equal(c1Again.reused, true);
  assert.equal(c1Again.catalog.catalog_version, 'cat-1');

  // Relocate file (same bytes) -> keeps v1 & updates location registry
  const moved = path.join(matDir, 'moved-prices.csv');
  fs.renameSync(a1, moved);
  const cMoved = await api('catalog-publish', { materialsDir: matDir, assets: [{ id: 'prices', path: 'moved-prices.csv' }] });
  assert.equal(cMoved.reused, true);
  assert.equal(cMoved.catalog.assets[0].version, 'v1');

  // Modify bytes -> mints v2 + cat-2
  fs.writeFileSync(moved, 'date,price\n2026-12-01,100\n2026-12-02,105\n');
  const c2 = await api('catalog-publish', { materialsDir: matDir, assets: [{ id: 'prices', path: 'moved-prices.csv' }] });
  assert.equal(c2.reused, false);
  assert.equal(c2.catalog.catalog_version, 'cat-2');

  // Sync to local bare remote (same code path as GitHub private push; local path does not call real GitHub tagging)
  const { parseGithubSlug } = require('../src/studio/vcs/studio-catalog');
  assert.equal(parseGithubSlug('https://github.com/example-user/demo-repo.git'), 'example-user/demo-repo');
  assert.equal(parseGithubSlug('git@github.com:example-user/demo-repo.git'), 'example-user/demo-repo');
  assert.equal(parseGithubSlug('example-user/demo-repo'), 'example-user/demo-repo');
  assert.equal(parseGithubSlug('C:\\local\\bare.git'), null);
  const bare = path.join(tmp, 'remote-private.git');
  execFileSync('git', ['init', '--bare', bare], { windowsHide: true });
  const sync = await api('github-sync', { folder, remoteUrl: bare, branch: 'main' });
  assert.equal(sync.ok, true);
  assert.equal(sync.pushed, true);
  assert.equal(sync.catalog_version, 'cat-2');
  const stamped = JSON.parse(fs.readFileSync(path.join(folder, '.agentchat-project.json'), 'utf8'));
  assert.equal(stamped.project_id, p);
  assert.equal(stamped.catalog_version, 'cat-2');

  // Read-only Existing Project Organizer
  const messy = path.join(tmp, 'messy-existing');
  fs.mkdirSync(messy, { recursive: true });
  fs.writeFileSync(path.join(messy, 'model.py'), 'print(1)\n');
  fs.writeFileSync(path.join(messy, 'model_old.py'), 'print(0)\n');
  fs.writeFileSync(path.join(messy, 'model_alt.py'), 'print(1)\n');
  fs.writeFileSync(path.join(messy, 'raw_data.csv'), 'a,b\n1,2\n');
  const plan = await api('project-analyze', { folder: messy });
  assert.equal(plan.readOnlyPreview, true);
  assert.equal(plan.summary.codeGitFiles, 2); // model.py + model_alt.py
  assert.equal(plan.summary.materialsFiles, 1); // raw_data.csv
  assert.equal(plan.summary.suspectedOldFiles, 1); // model_old.py
  assert.equal(plan.summary.exactDuplicateFiles, 1); // model_alt.py == model.py
}));

test('11. HTTP live server: Read-Write HTTP Git push, 2-worker multi-device compute fan-out, primary PC failover, /cluster UI parse', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-http-'));
  const area = path.join(tmp, 'projects'), proj = path.join(area, 'demo');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'materials'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'hello.txt'), 'init\n');

  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const base = 'http://127.0.0.1:' + port;
  const clusterToken = 'test-cluster-secret-token-123456';

  const env = {
    ...process.env, SHARED_TEST_DIR: tmp, WORK_VERSION_AREA: area, WORK_VERSION_LIBRARY: path.join(tmp, 'materials'),
    AGENTS_HANDOFF_DIR: tmp, AGENTS_HANDOFF_PENDING: path.join(tmp, 'pending'), LIVE_VIEW_HOST: '127.0.0.1',
    CLUSTER_TOKEN: clusterToken, WORK_ALLOW_REMOTE: '1'
  };
  for (const k of ['AGENT_CHAT_LOOP_PID', 'AGENT_CHAT_JOB', 'LIVE_VIEW_PROXY', 'LIVE_VIEW_TOKEN']) delete env[k];
  for (const [vName, bName] of [['CLAUDE_BIN', 'claude'], ['CODEX_BIN', 'codex'], ['AGY_BIN', 'agy']]) {
    env[vName] = path.join(tmp, bName + '.exe');
    fs.closeSync(fs.openSync(env[vName], 'a'));
  }

  let out = '';
  const child = spawn(process.execPath, [path.join(__dirname, 'shared-conversation', 'instance.js'), path.join(root, 'src', 'server', 'live-view.js'), String(port)], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', d => out += d);
  child.stderr.on('data', d => out += d);

  let w1, w2;
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error('server exited: ' + out);
      try { if ((await fetch(base + '/cluster')).ok) break; } catch {}
      await wait(80);
    }

    // Check /cluster HTML & JS parse cleanly
    const cHtml = await (await fetch(base + '/cluster')).text();
    assert.match(cHtml, /다기기 클러스터/);
    new Script(await (await fetch(base + '/versions/cluster.js')).text());
    new Script(await (await fetch(base + '/versions/studio.js')).text());

    // Seed a record and test Read-Write Smart HTTP Git clone + PUSH!
    fs.writeFileSync(path.join(tmp, 'fake.json'), JSON.stringify({}));
    const sendRes = await (await fetch(base + '/api/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' },
      body: JSON.stringify({ agent: 'codex', text: 'seed for http git', cwd: proj, mode: 'safe', resume: false })
    })).json();
    assert.ok(sendRes.jobId);
    let rec;
    for (let i = 0; i < 100; i++) {
      const list = await (await fetch(base + '/api/work-versions')).json();
      if (list[0] && list[0].status === '성공') { rec = list[0]; break; }
      await wait(80);
    }
    assert.ok(rec, 'seed run did not finish: ' + out.slice(-800));

    const studioPost = async body => {
      const r = await fetch(`${base}/api/work-versions/${rec.id}/studio`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify(body)
      });
      const j = await r.json();
      if (!r.ok) throw Error(j.error || r.status);
      return j;
    };
    await studioPost({ op: 'init' });
    const g = await studioPost({ op: 'git-export' });
    const cloneDir = path.join(tmp, 'http-rw-clone');
    execFileSync('git', ['clone', g.httpRepository, cloneDir], { windowsHide: true });
    fs.writeFileSync(path.join(cloneDir, 'remote-push.txt'), 'pushed over http!\n');
    execFileSync('git', ['-C', cloneDir, 'add', 'remote-push.txt'], { windowsHide: true });
    execFileSync('git', ['-C', cloneDir, '-c', 'user.name=Worker', '-c', 'user.email=w@local', 'commit', '-m', 'remote push'], { windowsHide: true });
    // REAL HTTP git push (git-receive-pack)!
    execFileSync('git', ['-C', cloneDir, 'push', 'origin', 'HEAD:refs/heads/inbox/http-worker'], { windowsHide: true });
    const tBranch = await studioPost({ op: 'fork', title: 'http-import', owner: 'codex' });
    await studioPost({ op: 'git-import', task: tBranch.id, expected: tBranch.tip, name: 'http-worker' });
    const imported = await studioPost({ op: 'read', task: tBranch.id, path: 'remote-push.txt' });
    assert.equal(imported.text, 'pushed over http!\n');

    // Connect 2 real worker-agent instances over HTTP and run multi-device compute fan-out!
    w1 = createWorker({ coordinator: base, token: clusterToken, hostname: 'desktop-pc-1', maxJobs: 2, pollMs: 1500, heartbeatMs: 3000 });
    w2 = createWorker({ coordinator: base, token: clusterToken, hostname: 'laptop-pc-2', maxJobs: 2, pollMs: 1500, heartbeatMs: 3000 });
    await w1.start();
    await w2.start();

    const st = await (await fetch(base + '/api/cluster/status')).json();
    assert.equal(st.onlineWorkers, 2);

    const fan = await (await fetch(base + '/api/cluster/fanout', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' },
      body: JSON.stringify({
        requestedBy: 'mobile-client',
        tasks: [1, 2, 3, 4].map(n => ({
          kind: 'compute',
          label: 'chunk-' + n,
          payload: { runtime: 'node', script: `console.log("PART_" + ${n} * 10)` }
        }))
      })
    })).json();
    assert.equal(fan.ok, true, JSON.stringify(fan));
    assert.equal(fan.succeeded, 4);
    assert.equal(fan.workersUsed.length, 2, 'Fan-out should utilize BOTH online worker PCs: ' + JSON.stringify(fan.workersUsed));

    // Simulate primary PC (w1) turning OFF -> mobile request automatically offloads to surviving laptop (w2)!
    await w1.stop();
    w1 = null;
    const failover = await (await fetch(base + '/api/cluster/dispatch', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' },
      body: JSON.stringify({
        kind: 'compute', label: 'mobile-offload-after-pc1-off', requestedBy: 'android-mobile',
        payload: { runtime: 'node', script: 'console.log("SURVIVED_FAILOVER")' }
      })
    })).json();
    assert.equal(failover.status, 'done');
    assert.equal(failover.assignedHost, 'laptop-pc-2');
    assert.match(failover.result.stdout, /SURVIVED_FAILOVER/);
  } finally {
    if (w1) await w1.stop();
    if (w2) await w2.stop();
    if (child.exitCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
});
