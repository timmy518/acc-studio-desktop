'use strict';

// Exercise the boundaries in-process, with temporary workspaces and no model or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { T } = require('../src/server/i18n');
const { createAgentRoutes, hiddenConversations } = require('../src/server/agent-routes');
const { createFileView } = require('../src/server/file-view');
const { createContextContinuation } = require('../src/server/context-continuation');
const { TurnContext } = require('../src/studio/ops/turn-context');
const objects = require('../src/studio/core/studio-objects');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const json = (_, status, data) => ({ status, data });
const readBody = req => req.body;
function agentClient(job, deps) {
  const routes = createAgentRoutes({
    json, readBody, jobs: new Map([[job.id, job]]), safeEq: (a, b) => a === b,
    refresh() {}, broadcast() {}, findConversation: root => ({ root }),
    messaging: { jobRoot: j => j.root }, models: { NAME: { claude: 'Claude' } },
    tools: {}, approvals: {}, ...deps,
  });
  return (pathname, body) => {
    const req = { method: 'POST', headers: { 'x-agent-key': job.key, 'x-work-key': job.branchKey }, body: JSON.stringify({ jobId: job.id, ...body }) };
    const url = { pathname };
    return routes.match(req, url)(req, {}, url);
  };
}

test('live version analysis checks the same private folders as file view', async t => {
  const live = fs.readFileSync(path.resolve(__dirname, '../src/server/live-view.js'), 'utf8');
  assert.match(live, /createVersionRoutes\(\{[^}]*\bfileView\b/);
  assert.match(live, /createContextContinuation\(\{[^}]*\bgetHiddenConvs\b/);
  const folder = temp(t);
  const routes = require('../src/server/version-routes').createVersionRoutes({
    json, readBody, isLoopback: () => true, workRemoteOk: () => true,
    versions: { studio: { catalog: { analyzeProject: () => ({ ok: true }) } } },
    fileView: { isBlocked: dir => dir === folder },
  });
  const url = { pathname: '/api/work-versions/analyze' };
  const req = { method: 'POST', headers: { 'x-agent-chat': '1' }, body: JSON.stringify({ folder }) };
  assert.equal((await routes.match(req, url)(req, {}, url)).status, 403);
});

test('Claude auto-allows workspace edits only and asks for outside, hook and private paths', async t => {
  const job = { id: 'edit', agent: 'claude', key: 'test', status: 'running', cwd: temp(t) };
  const asked = [];
  const call = agentClient(job, {
    blockedDirs: [path.join(job.cwd, 'private')],
    approvals: {
      approvalSummary: String,
      askTool(_, tool, input) { asked.push({ tool, input }); return { behavior: 'deny' }; },
    },
  });
  for (const mode of ['safe', 'auto']) {
    job.mode = mode;
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      const field = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path';
      const ask = file => call('/api/approval/ask', { tool_name: tool, input: { [field]: file } });
      const file = path.join(job.cwd, 'src', 'new.txt');
      assert.deepEqual((await ask(file)).data, { behavior: 'allow', updatedInput: { [field]: file } });
      assert.equal(asked.length, 0);
      for (const target of ['../outside.txt', '.git/hooks/pre-push', 'private/item']) {
        assert.equal((await ask(target)).data.behavior, 'deny');
        assert.deepEqual(asked.splice(0), [{ tool, input: { [field]: target } }]);
      }
    }
  }
});

test('child environment and app-server overrides cannot reintroduce credentials', t => {
  const dir = temp(t);
  const runtime = require('../src/server/cli-runtime').createCliRuntime({ HOME: dir, APP_ROOT: dir, LOG: path.join(dir, 'log') });
  const keys = ['LIVE_VIEW_TOKEN', 'CLUSTER_TOKEN', 'BACKUP_PASSPHRASE', 'AGENTCHAT_MASTER_KEY_FILE', 'AGENTCHAT_VAULT_FILE'];
  if (process.platform === 'win32') keys.push(...keys.map(k => k.toLowerCase()));
  const extra = Object.fromEntries(keys.map(k => [k, 'fake']));
  const env = runtime.cleanChildEnv(extra), overrides = runtime.cleanChildOverrides(extra);
  for (const key of keys) {
    assert.equal(Object.hasOwn(env, key), false);
    assert.ok(Object.hasOwn(overrides, key));
    assert.equal(overrides[key], undefined);
    assert.equal(extra[key], 'fake');
  }
});

test('handoff drains a valid entry and drops an HTML agent from a checkout log', t => {
  const cwd = temp(t), central = path.join(cwd, 'central');
  const local = path.join(cwd, '.agents', 'handoff.jsonl');
  fs.mkdirSync(path.dirname(local));
  const row = { ts: new Date().toISOString(), role: 'assistant', summary: '<sample>', cwd: '..' };
  fs.writeFileSync(local, [{ agent: 'codex' }, { agent: 'codex', ts: '2025-01-01', session_id: null, summary: 'legacy' },
    { agent: '"><img src=x>' }, { agent: 'codex', session_id: [], summary: 'invalid' }]
    .map(entry => JSON.stringify({ ...row, ...entry })).join('\n'));
  const start = () => cp.execFileSync(process.execPath, [path.resolve(__dirname, '../hooks/handoff.js'), '--event', 'start', '--agent', 'claude'], {
    cwd, input: JSON.stringify({ cwd, session_id: 'sample' }), windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, AGENTS_HANDOFF_DIR: central, AGENTS_HANDOFF_PENDING: path.join(cwd, 'pending') },
  });
  fs.writeFileSync(central, 'unavailable');
  const direct = JSON.parse(start()).hookSpecificOutput.additionalContext;
  assert.match(direct, /legacy/);
  assert.doesNotMatch(direct, /img src|invalid/);
  fs.unlinkSync(central);
  start();
  const log = fs.readFileSync(path.join(central, 'handoff.jsonl'), 'utf8');
  assert.equal(fs.existsSync(local), false);
  assert.doesNotMatch(log, /[<>]/);
  const entries = log.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(entries.map(e => e.summary), [row.summary, 'legacy']);
  assert.ok(entries.every(e => !Object.hasOwn(e, 'session_id')));
  const [entry] = entries;
  assert.equal(entry.agent, 'codex');
  assert.equal(entry.cwd, cwd);
  assert.equal(entry.summary, row.summary);
});

test('Claude MCP allows legacy permission modes but rejects bypass before dispatch', t => {
  const hook = path.resolve(__dirname, '../hooks/claude-mcp.js');
  const requests = [{ id: 1, method: 'tools/list' }, { id: 2, method: 'tools/call',
    params: { name: 'claude_ask', arguments: { permission_mode: 'bypassPermissions' } } }];
  const output = cp.execFileSync(process.execPath, [hook], {
    cwd: temp(t), windowsHide: true, encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot, CLAUDE_BIN: process.execPath },
    input: requests.map(r => JSON.stringify(r)).join('\n') + '\n',
  });
  const [list, denied] = output.trim().split('\n').map(line => JSON.parse(line).result);
  for (const name of ['claude_ask', 'claude_resume']) {
    const modes = list.tools.find(t => t.name === name).inputSchema.properties.permission_mode.enum;
    assert.ok(modes.includes('manual') && modes.includes('dontAsk') && !modes.includes('bypassPermissions'));
  }
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /permission_mode/);
});

test('shared log never treats a supplied non-string as an agent', t => {
  const LOG = path.join(temp(t), 'log.jsonl');
  const log = require('../src/server/shared-log').createSharedLog({ LOG, T, getDeleted: () => ({}) });
  const values = [null, 2, false, ['codex'], {}, '', 'bad tag', 'x'.repeat(41), 'demo-1.x', undefined];
  fs.writeFileSync(LOG, values.map((agent, i) => JSON.stringify({ ts: String(i + 10), agent }) + '\n').join(''));
  log.refresh();
  assert.deepEqual(log.cache.entries.map(e => e.agent), [...Array(8).fill('unknown'), 'demo-1.x', undefined]);
});

test('chat escapes agent attributes, display names and class names in history and live cards', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../web/chat.html'), 'utf8');
  const card = html.slice(html.indexOf('function card(e)')).split('\nfunction ')[0];
  assert.equal(card.match(/data-agent="\{0\}"[^\n]*?esc\(e\.agent\|\|''\)/g)?.length, 2);
  assert.ok(card.includes('esc(agentClass(e.agent))') && card.includes('esc(who)'));
  const live = html.slice(html.indexOf('function liveCard(j)')).split('\nfunction ')[0];
  assert.ok(live.includes('esc(agentClass(j.agent))') && live.includes('esc(agentName(j.agent))'));
  assert.doesNotMatch(card + live, /\+\s*[ej]\.agent\s*\+/);
});

test('forgetWorkspace refuses traversal before invoking jj', t => {
  const { JjBridge } = require('../src/studio/vcs/studio-jj');
  const jj = new JjBridge({ v: { state: temp(t) } });
  jj.ensure = () => assert.fail('unexpected workspace access');
  assert.throws(() => jj.forgetWorkspace('demo', '../other'), /jj workspace/);
});

test('applyMerge refuses writes through a symlinked directory', t => {
  const { applyMerge } = require('../src/studio/core/studio-branch');
  const folder = temp(t), outside = temp(t);
  try { fs.symlinkSync(outside, path.join(folder, 'link'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (e) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(e.code)) return t.skip('directory links unavailable');
    throw e;
  }
  const prep = { changed: ['link/file.txt'], merged: { files: { 'link/file.txt': 'new' } } };
  assert.throws(() => applyMerge({}, { folder, prep }), /심볼릭 링크/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('failed rollback keeps the backup and identifies its recovery path', t => {
  const { applyMerge } = require('../src/studio/core/studio-branch');
  const folder = temp(t), a = path.join(folder, 'a.txt'), saved = path.join(folder, 'backup');
  fs.writeFileSync(a, 'original');
  t.mock.method(fs, 'mkdtempSync', () => { fs.mkdirSync(saved); return saved; });
  const copy = fs.copyFileSync;
  t.mock.method(fs, 'copyFileSync', (from, to) => {
    if (to === a) throw Error('locked');
    copy(from, to);
  });
  t.mock.method(objects, 'restore', () => { throw Error('write failed'); });
  const prep = { changed: ['a.txt', 'b.txt'], folderFiles: {}, merged: { files: { 'b.txt': 'new' } } };
  assert.throws(() => applyMerge({ snapshot: () => ({ files: {} }) }, { folder, prep }),
    e => e.message.includes(saved) && e.message.includes('a.txt') && e.message.includes('write failed'));
  assert.equal(fs.readFileSync(path.join(saved, '0'), 'utf8'), 'original');
});

test('only recorded branch copies under the state directory can snapshot and auto-edit ordinary project files', async t => {
  const { WorkVersions } = require('../src/versions/work-versions');
  const dir = temp(t), log = path.join(dir, 'handoff'), state = path.join(log, 'state');
  const area = path.join(state, 'projects');
  fs.mkdirSync(area, { recursive: true });
  const v = new WorkVersions(state, area);
  try {
    const root = fs.mkdtempSync(path.join(v.area, 'agent-'));
    const blocked = path.join(root, 'excluded');
    v.autoExcludes = [log, state, blocked];
    fs.writeFileSync(path.join(root, 'app.js'), 'demo');
    fs.writeFileSync(path.join(root, '.env'), 'demo');
    fs.mkdirSync(blocked);
    fs.writeFileSync(path.join(blocked, 'private.txt'), 'demo');
    assert.deepEqual(Object.keys(v.snapshot(root).files), []);
    v.db.prepare('INSERT INTO studio_checkouts(folder,task,tip) VALUES(?,?,?)').run(root, 'task', 'tip');
    assert.deepEqual(Object.keys(v.snapshot(root).files), []);
    v.db.prepare('INSERT INTO studio_tasks(id,p,owner,base,tip,folder,source) VALUES(?,?,?,?,?,?,?)')
      .run('task', 'demo', 'claude', 'base', 'tip', root, 'source');
    const snap = v.snapshot(root);
    assert.deepEqual(Object.keys(snap.files), ['app.js']);
    assert.deepEqual(snap.skipped.sort(), ['.env', 'excluded']);
    assert.deepEqual(Object.keys(v.snapshot(state).files), []);
    t.mock.method(v, 'record', () => ({ project: 'demo', initial: { base: snap } }));
    const fork = v.fork('source', 'before').folder;
    const fake = fs.mkdtempSync(path.join(v.area, 'branch-'));
    v.db.prepare('INSERT INTO spaces VALUES (?,?,?)').run(fake, 'demo', 'source');
    fs.writeFileSync(path.join(fake, 'app.js'), 'demo');
    assert.equal(v.isVerifiedCopy(fake), false);
    assert.deepEqual(Object.keys(v.snapshot(fake).files), []);
    const job = { id: 'job', key: 'test', status: 'running', cwd: fake, mode: 'safe' };
    const call = agentClient(job, { versions: v, blockedDirs: v.autoExcludes,
      approvals: { approvalSummary: String, askTool: () => ({ behavior: 'deny' }) } });
    const edit = async file_path => (await call('/api/approval/ask', { tool_name: 'Edit', input: { file_path } })).data.behavior;
    assert.equal(await edit('app.js'), 'deny');
    for (const cwd of [root, fork]) {
      job.cwd = cwd;
      assert.equal(v.isVerifiedCopy(cwd), true);
      fs.writeFileSync(path.join(cwd, 'credentials.json'), 'demo');
      v.autoExcludes.push(path.join(cwd, 'excluded'));
      fs.mkdirSync(path.join(cwd, 'excluded'), { recursive: true });
      fs.writeFileSync(path.join(cwd, 'excluded', 'file'), 'demo');
      const link = path.join(cwd, 'link');
      fs.symlinkSync(fake, link, process.platform === 'win32' ? 'junction' : 'dir');
      assert.deepEqual(Object.keys(v.snapshot(cwd).files), ['app.js']);
      for (const mode of ['safe', 'auto']) {
        job.mode = mode;
        assert.equal(await edit('app.js'), 'allow');
        for (const name of ['../out', 'link/app.js', 'excluded/file', '.git/hooks/pre-push', '.env', 'credentials.json', 'handoff/data']) {
          assert.equal(await edit(name), 'deny', name);
        }
      }
    }
  } finally { v.db.close(); }
});

test('an automatic protected merge waits for approval and bypass does not transfer to a branch', async t => {
  const B = require('../src/studio/core/studio-branch');
  const { createWorkBranch } = require('../src/server/work-branch');
  const { byLang, CONTEXT_END } = require('../src/server/prompts');
  const branch = { id: 'b', title: 'Test', state: 'open', owner: 'claude' };
  const changed = ['package.json'], cards = [], jobs = [];
  t.mock.method(B, 'projectOf', () => ({ p: 'project', folder: 'main' }));
  t.mock.method(B, 'branchOf', () => branch);
  t.mock.method(B, 'specOf', () => ({ gates: {} }));
  t.mock.method(B, 'prepareMerge', () => ({ changed, ours: { files: {} }, merged: { files: { 'package.json': 'new' } } }));
  t.mock.method(B, 'ensureCheckout', () => 'copy');
  t.mock.method(B, 'applyMerge', () => assert.fail('unapproved merge'));
  const { workBranch } = createWorkBranch({
    T, byLang, CONTEXT_END, NAME: { claude: 'Claude' }, EFFORT_RE: /^high$/,
    versions: {}, jobRoot: () => '', nextJobId: () => 'child', broadcast() {},
    availability: () => ({ available: true }), enqueue: job => jobs.push(job),
    approvalAsk: (_, card) => { cards.push(card); return { behavior: 'deny' }; },
  });
  const parent = { id: 'parent', mode: 'auto', status: 'running', agent: 'claude' };
  assert.equal((await workBranch(parent, { op: 'merge', branch: 'b' })).ok, false);
  assert.deepEqual(cards.map(card => card.input.files), [changed]);
  parent.mode = 'bypass';
  parent.noRelay = true;
  parent.branchKey = 'test';
  const run = { op: 'run', branch: 'b', instruction: 'review', wait: false };
  const call = agentClient(parent, { isLoopback: () => true, versions: {}, workBranch: () => assert.fail('relay') });
  assert.match((await call('/api/work-branch', run)).data.error, /위임|delegate/);
  await assert.rejects(workBranch(parent, run), /위임/);
  parent.noRelay = false;
  const gate = require('../src/studio/ops/studio-gate');
  for (const stop of [{ stopped: true }, { status: 'done' }]) {
    const me = { ...parent };
    const check = t.mock.method(gate, 'check', async () => { Object.assign(me, stop); return { ok: true }; });
    assert.deepEqual(await workBranch(me, { op: 'merge', branch: 'b' }), { ok: false, branch: 'b', error: '턴이 끝나 합치지 않았다.' });
    check.mock.restore();
  }
  await workBranch(parent, { op: 'run', branch: 'b', instruction: 'review', wait: false });
  assert.deepEqual(jobs.map(job => job.mode), ['safe']);
});

// Capture module-scoped dependencies without leaving the stub in the require cache.
function withDependency(t, moduleName, dependency, method, implementation) {
  const id = require.resolve(moduleName), original = require.cache[id];
  const stub = t.mock.method(dependency, method, implementation);
  delete require.cache[id];
  try { return require(id); }
  finally {
    stub.mock.restore();
    if (original) require.cache[id] = original;
    else delete require.cache[id];
  }
}

test('gate detects UTF-16 secrets in either byte order, with and without a BOM', async () => {
  const { check } = require('../src/studio/ops/studio-gate');
  for (const bom of ['', '\ufeff']) for (const bigEndian of [false, true]) {
    const bytes = Buffer.from(bom + 'sample sk-' + 'x'.repeat(32), 'utf16le');
    if (bigEndian) bytes.swap16();
    const r = await check({ object: () => bytes }, { files: {} }, { files: { 'example.txt': 'new' } }, { gates: { allowNoTests: true } });
    assert.equal(r.ok, false);
    assert.match(r.error, /OpenAI\/Anthropic Key/);
  }
});

test('Git history scans UTF-16 batches and large blobs across chunk boundaries', t => {
  const dir = temp(t), smallId = 'a'.repeat(40), largeId = 'b'.repeat(40);
  const sample = 'sk-' + 'x'.repeat(32);
  const small = Buffer.from('\ufeff' + sample, 'utf16le');
  const large = Buffer.alloc(2 * 1024 * 1024 + 2);
  Buffer.from(' ' + sample, 'utf16le').swap16().copy(large, 256 * 1024 - 14);
  const header = smallId + ' blob ' + small.length;
  const { CatalogManager } = withDependency(t, '../src/studio/vcs/studio-catalog', cp, 'execFileSync', (_, args, opts) => {
    if (args.includes('--is-shallow-repository')) return 'false';
    if (args.includes('rev-parse')) return 'head';
    if (args.includes('rev-list')) return smallId + ' small\n' + largeId + ' large';
    if (args.includes('--batch')) return Buffer.concat([Buffer.from(header + '\n'), small, Buffer.from('\n')]);
    if (args.includes('blob')) return fs.writeFileSync(opts.stdio[1], large);
    return header + '\n' + largeId + ' blob ' + large.length;
  });
  const scan = new CatalogManager(dir, dir).scanGitHistorySecrets(dir);
  assert.equal(scan.scannedBlobs, 2);
  assert.deepEqual(scan.findings.map(f => f.path).sort(), ['large', 'small']);
});

test('gate stops when an allowed binary is missing instead of using the supplied path', async t => {
  const bins = require('../src/studio/ops/studio-bins');
  const gate = withDependency(t, '../src/studio/ops/studio-gate', bins, 'findBin', () => null);
  const empty = { files: {} };
  const r = await gate.check({}, empty, empty, { gates: { commands: [['./missing/git', 'status']] } });
  assert.equal(r.ok, false);
  assert.match(r.error, /게이트 실행기를 찾을 수 없습니다: git/);
});

test('readonly Dolt rejects side effects before opening a database', async () => {
  const { DoltBridge } = require('../src/studio/db/studio-dolt');
  const dolt = new DoltBridge({});
  dolt.withLock = () => assert.fail('unexpected database access');
  for (const sql of ["SELECT dolt_commit('-am', 'test')", "CALL/*x*/dolt_commit('-am', 'test')", "SELECT 1 INTO OUTFILE 'out'",
    'SELECT `dolt_reset` /* comment */ ()', 'SELECT dolt_backup()', "SELECT LOAD_FILE('file')", "SELECT 1 INTO/**/DUMPFILE 'a'",
    'WITH q AS (SELECT 1) DELETE FROM data', 'SELECT 1; SELECT 2', 'SELECT /*!12345 anything */ 1', 'LOAD DATA', '/* x */ UPDATE t SET x=1']) {
    await assert.rejects(dolt.query('demo', { readonly: true, sql }), /읽기 전용/);
  }
  dolt.withLock = () => 'read';
  for (const sql of ["SELECT 'DROP; -- still text', \"CALL\", `update` FROM `delete`;", "SELECT 'it''s /* LOAD DATA */', `a``b;insert` # end"]) {
    assert.equal(await dolt.query('demo', { readonly: true, sql }), 'read');
  }
});

test('turn queries filter hidden roots and members, including direct references, and keep steps window-only', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const turnCtx = new TurnContext({ db, objects }), cwd = temp(t);
  const { turnQuery } = createContextContinuation({ turnCtx });
  const file = path.join(cwd, 'demo.txt');
  fs.writeFileSync(file, 'sample');
  function record(root, sessionId) {
    const job = { id: root, agent: 'claude', cwd, sessionId, text: 'needle ' + root, startedAt: new Date().toISOString() };
    turnCtx.begin(job, { prompt: job.text, convRoot: root });
    turnCtx.step(job, { kind: 'tool', tool: 'Read', id: 'read', input: { file_path: file }, detail: file });
    turnCtx.toolResult(job, 'read', 'done', 'sample');
    job.finishedAt = new Date().toISOString();
    return 'v' + turnCtx.finish(job, { convRoot: root, ok: true, finalText: 'done' }).slice(0, 8);
  }
  const visible = record('current', 'mine');
  const hidden = [record('hidden', 'other'), record('old-root', 'member')];
  const call = agentClient({ id: 'job', key: 'test', agent: 'claude', status: 'running', cwd, root: 'current' }, {
    conversationList: () => [{ root: 'hidden', hidden: true, members: ['member'] }, { root: 'current', hidden: true }],
    turnQuery,
  });
  const turns = body => call('/api/agent/turns', body);
  for (const op of ['toc', 'search', 'file']) {
    const q = { op, scope: 'all', query: 'needle', file };
    assert.equal(turnQuery(q, { cwd }).lines.length, 3);
    const { data } = await turns(q);
    assert.equal(data.lines.length, 1);
    assert.ok(data.lines[0].includes(visible));
  }
  for (const op of ['version', 'open', 'refs']) {
    const query = ref => turns({ op, ref, part: 'prompt' });
    assert.equal((await query(visible)).data.error, undefined);
    for (const ref of hidden) assert.match((await query(ref)).data.error, /버전을 찾을 수 없습니다/);
  }
  assert.equal((await turns({ op: 'steps', job: 'job' })).status, 403);
});

test('rollover and cross-model handoff keep the caller and visible siblings only', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const turnCtx = new TurnContext({ db, objects }), cwd = temp(t);
  const conversations = () => [{ root: 'current', hidden: true, members: ['mine'] },
    { root: 'hidden', hidden: true, members: ['member'] }];
  for (const [root, sessionId, resumeId] of [['current', 'mine'], ['hidden', 'other'], ['previous', 'member'],
    ['resumed', 'new', 'member'], ['public', 'visible']]) {
    const job = { agent: 'claude', cwd, project: 'demo', sessionId, resumeId, text: 'request-' + root };
    turnCtx.begin(job, { convRoot: root, prompt: job.text });
    turnCtx.finish(job, { convRoot: root, finalText: 'answer', ok: true, ctxTokens: 300000 });
  }
  const api = createContextContinuation({
    turnCtx, sessions: { settings: {} }, getHiddenConvs: root => hiddenConversations(conversations, root),
    preStartNote() {}, T, hasAgentChatMcp: () => true, byLang: (_, en) => en, NAME: {},
    transcriptOf: () => ({ dropped: 2 }), cache: { entries: ['mine', 'member'].map(session_id => ({ session_id, summary: 'entry-' + session_id })) },
  });
  const fresh = { agent: 'claude', root: 'current', members: new Set(['mine']), project: 'demo', resumeId: 'mine', cwd };
  const cross = { crossFrom: 'current', members: new Set(['mine', 'member']), project: 'demo', cwd };
  api.maybeStartFresh(fresh);
  api.prepareCross(cross);
  assert.equal(cross.crossTc, true);
  assert.deepEqual([...cross.members], ['mine']);
  for (const text of [fresh.contextPack, cross.crossIndex]) {
    assert.match(text, /request-current/);
    assert.match(text, /request-public/);
    assert.doesNotMatch(text, /request-(hidden|previous|resumed)|entry-member/);
  }
});

test('diff and gitinit stop at private folders and diff refuses remote secret reveals', async t => {
  const cwd = temp(t), privateDir = path.join(cwd, 'private');
  fs.mkdirSync(privateDir);
  const fileView = createFileView({ never: () => [privateDir] });
  const deps = { fileView, json, readBody, isLoopback: req => !!req.local, git: () => assert.fail('unexpected git call') };
  const history = require('../src/server/history-routes').createHistoryRoutes({
    ...deps, conversations: {}, log: {}, children: {}, steps: {},
  });
  const projects = require('../src/server/project-routes').createProjectRoutes(deps);
  for (const local of [true, false]) {
    const req = { local, method: 'POST', body: JSON.stringify({ cwd: privateDir }) };
    assert.equal((await projects.match(req, { pathname: '/api/gitinit' })(req, {})).status, 403);
    for (const file of ['private/file.txt', '.env']) {
      const url = { pathname: '/api/diff', searchParams: new URLSearchParams({ cwd, file, reveal: local ? '0' : '1' }) };
      const result = await history.matchRecords(url)({ method: 'GET', local }, {}, url);
      assert.equal(result.status, 403);
    }
  }
});

test('file view rejects an unregistered UNC share before resolving any path', t => {
  const view = createFileView({ scope: () => ({ folders: [] }), never: () => [] });
  const real = t.mock.method(fs.realpathSync, 'native', () => assert.fail('unexpected realpath'));
  const result = view.locate({ file: '\\\\example.invalid\\share\\file.txt' });
  assert.equal(result.status, 403);
  assert.equal(result.body.code, 'outside');
  assert.equal(real.mock.callCount(), 0);
});

test('failed tool edits leave only previously successful files in the turn', () => {
  const events = [], job = {};
  const files = require('../src/server/turn-files').createTurnFiles({ versionEvent: (_, name, data) => events.push([name, data.path]) });
  for (const [id, file, ok] of [['1', 'a.txt', true], ['2', 'b.txt', false], ['3', 'a.txt', false]]) {
    files.addFile(job, file);
    files.rememberToolFile(job, id, file);
    files.finishToolFile(job, id, ok);
  }
  assert.equal(job.pendingFileEdits.size, 0);
  assert.deepEqual(job.files, [{ path: 'a.txt', kind: 'edit' }]);
  assert.deepEqual(job.editedPaths, ['a.txt']);
  assert.deepEqual(events, [['file.edited', 'a.txt']]);
});

test('cancelled edits are absent from both completion and persisted files', t => {
  const TURN_FILES = path.join(temp(t), 'files.jsonl');
  const files = require('../src/server/turn-files').createTurnFiles({ TURN_FILES, versionEvent() {} });
  const job = {};
  files.addFile(job, 'pending.txt');
  files.rememberToolFile(job, 'pending', 'pending.txt');
  files.recordTurnFiles(job);
  assert.deepEqual(job.files, []);
  assert.equal(fs.existsSync(TURN_FILES), false);
  files.addFile(job, 'confirmed.txt', 'edit', true);
  files.addFile(job, 'pending.txt');
  files.rememberToolFile(job, 'again', 'confirmed.txt');
  files.recordTurnFiles(job);
  assert.deepEqual(job.files, [{ path: 'confirmed.txt', kind: 'edit' }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(TURN_FILES, 'utf8')).files, job.files);
});

test('Chrome skips controls whose form has an externally associated password', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../chrome-extension/worker.js'), 'utf8');
  const describe = require('node:vm').runInNewContext('(' + src.slice(src.indexOf('function describe(el)'), src.indexOf('function read()', src.indexOf('function describe(el)'))) + ')',
    { visible: () => true, document: { elementFromPoint() {} }, getComputedStyle: () => ({ webkitTextSecurity: 'none' }) });
  for (const type of ['button', 'textarea']) {
    const form = { elements: [], querySelector: () => null };
    const el = { form, isConnected: true, closest: () => null, contains: () => true, getAttribute: () => 'test',
      getBoundingClientRect: () => ({ width: 1, height: 1 }), matches: selector => selector.split(',').includes(type) };
    assert.equal(describe(el).action, type === 'button' ? 'click' : 'fill');
    form.elements.push({ type: 'password' });
    assert.equal(describe(el), undefined);
  }
});

test('browser recognizes mapped, dotted and private network hostnames without DNS', () => {
  const { loopHost, privateHost } = require('../src/server/browser-pane');
  for (const name of ['[::ffff:0:0]', 'localhost..']) assert.equal(loopHost(name), true);
  for (const name of ['example.ts.net', '127.0.0.1.nip.io']) assert.equal(privateHost(name), true);
  assert.equal(privateHost('example.invalid'), false);
});

test('Gemini rejects short aliases and Git filters, and skips workspace binaries on PATH', async t => {
  const base = temp(t), cwd = path.join(base, 'work'), bin = path.join(base, 'bin');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.mkdirSync(bin);
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const dir of [cwd, bin]) fs.writeFileSync(path.join(dir, name), '', { mode: 0o755 });
  const called = [];
  const { createGeminiTools } = withDependency(t, '../src/server/gemini-tools', cp, 'execFile', (exe, args, opts, done) => {
    assert.equal(opts.env.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(opts.env.GIT_CONFIG_GLOBAL, process.platform === 'win32' ? 'NUL' : '/dev/null');
    called.push(exe);
    done(null, 'ok', '');
    return {};
  });
  const tools = createGeminiTools(), conv = { cwd }, task = { style: 'tools', mode: 'safe' };
  fs.writeFileSync(path.join(cwd, 'SAMPLE~1.txt'), 'test');
  assert.throws(() => tools.plan(conv, task, { tool: 'read', path: 'SAMPLE~1.txt' }), /^Error: file$/);
  const cmd = { tool: 'run', command: 'git status' };
  const run = () => tools.run(conv, task, cmd, tools.plan(conv, task, cmd), new AbortController().signal);
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = [cwd, bin].join(path.delimiter);
    assert.match(await run(), /^exit 0/);
    for (const config of ['[filter "sample"]', '[core]\n attributesFile = sample', 'core.attributesFile=sample']) {
      fs.writeFileSync(path.join(cwd, '.git', 'config'), config + '\n');
      await assert.rejects(run(), /^Error: policy$/);
    }
    assert.deepEqual(called, [fs.realpathSync.native(path.join(bin, name))]);
  } finally {
    if (oldPath == null) delete process.env.PATH;
    else process.env.PATH = oldPath;
  }
});

test('ask_gemini_web redacts keys before the account controller polls the question', async () => {
  const { createGeminiWeb } = require('../src/server/gemini-web');
  const owner = { key: {}, valid: () => true };
  const web = createGeminiWeb({
    json, readBody, isLoopback: () => true, chromeLogin: () => owner, browserPane: { meta: () => ({ control: true }) },
    findConversation: root => ({ root }), cache: { entries: [] }, refresh() {}, broadcast() {},
  });
  const call = async (op, body) => (await web({
    method: 'POST', headers: { 'x-agent-chat': '1' }, body: JSON.stringify({ op, ...body }),
  }, {})).data;
  const { link, key } = await call('openAccount');
  assert.ok(link && key);
  try {
    const job = { agent: 'claude', status: 'running', mode: 'safe' };
    const question = 'Inspect sk-' + 'x'.repeat(32) + ' and AIza' + 'y'.repeat(35);
    assert.equal(web.fromAgent(job, 'demo', { question }, () => null).pending, true);
    const poll = await call('pollAccount', { link, key });
    assert.equal(poll.question, '[claude → Gemini Web]\nInspect […] and […]');
  } finally { await call('closeAccount', { link, key }); }
});

test('remote turns reject any returned branch other than the issued short name', async t => {
  const { createRemoteTurn } = require('../src/server/remote-turn');
  const cwd = temp(t);
  let payload;
  for (const pushedBranch of ['turn-other', 'inbox/turn-job', ['turn-job'], 'turn-job']) {
    const received = [];
    const api = createRemoteTurn({
      NAME: {}, LOG: path.join(cwd, 'log'), remoteTaskJobs: new Map(), jobRoot: () => '', gitDir: () => 'demo.git',
      cluster: {
        onlineWorkers: () => [{ agents: ['claude'] }],
        enqueueTask: task => { payload = task.payload; return { taskId: 'task' }; },
        waitTask: async () => ({ status: 'done', assignedTo: 'worker', result: { pushedBranch } }),
      },
      versions: { studio: { v: { tx: f => f() }, git: { busy: new Set(), publish() {}, inbox: (_, name) => received.push(name) },
        task: () => ({ tip: 'tip' }), rev: () => ({ tree: { files: {} } }) } },
      broadcast() {}, refresh() {}, materialize() {}, finishJob: (_, result) => result,
    });
    const result = await api.runRemoteTurn({ id: 'job', agent: 'claude', mode: 'safe', cwd, studio: { p: 'p', task: 't' } }, 'demo');
    assert.equal(payload.pushBranch, 'turn-job');
    const valid = pushedBranch === payload.pushBranch;
    assert.equal(result.ok, valid);
    assert.deepEqual(received, valid ? ['turn-job'] : []);
  }
});

test('worker-only folders use lexical edit checks while local folders also require real containment', async t => {
  const { createClusterRoutes } = require('../src/server/cluster-routes');
  const dir = temp(t), cwd = path.join(dir, 'remote');
  const job = { mode: 'safe', status: 'running', cwd };
  const { matchWorker } = createClusterRoutes({
    json, readBody, cluster: {}, isLoopback: () => true, remoteTaskJobs: new Map([['task', job]]),
    broadcast() {}, approvalSummary: String,
  });
  const url = { pathname: '/api/cluster/approval' };
  const ask = async (file_path, extra = {}) => {
    const req = { method: 'POST', body: JSON.stringify({ taskId: 'task', kind: 'claude', tool: 'Edit', input: { file_path, ...extra } }) };
    return (await matchWorker(req, url)(req, {}, url)).data.behavior;
  };
  for (const local of [false, true]) {
    if (local) fs.mkdirSync(cwd);
    assert.equal(await ask('src/new.txt'), 'allow');
    assert.equal(await ask(path.join(cwd, 'new.txt')), 'allow');
    for (const file of ['../outside', 'dir\\..\\item', '.git/hooks/test', 'dir\\.git\\hooks\\test', 'sub/.env', 'credentials.json']) {
      assert.equal(await ask(file), 'deny', file);
    }
    assert.equal(await ask('good', { path: '../bad' }), 'deny');
  }
  assert.equal(await ask(path.join(dir, 'outside')), 'deny');
  const outside = temp(t);
  fs.symlinkSync(outside, path.join(cwd, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await ask('link/new'), 'deny');
});

test('failed vault permissions preserve the prior file and remove the temporary file', t => {
  const dir = temp(t), vault = path.join(dir, 'vault.json'), prior = process.env.AGENTCHAT_VAULT_FILE;
  process.env.AGENTCHAT_VAULT_FILE = vault;
  t.after(() => {
    if (prior === undefined) delete process.env.AGENTCHAT_VAULT_FILE;
    else process.env.AGENTCHAT_VAULT_FILE = prior;
  });
  const doc = JSON.stringify({ version: 1, secrets: { sample: {} } });
  fs.writeFileSync(vault, doc);
  const reject = file => {
    assert.ok(file.startsWith(vault + '.tmp-'));
    assert.equal(fs.statSync(file).size, 0);
    throw Error('ACL failed');
  };
  const api = withDependency(t, '../src/auth/secret-vault', cp, 'execFileSync', (exe, args) => {
    if (exe.endsWith('icacls.exe')) reject(args[0]);
    return '';
  });
  if (process.platform !== 'win32') t.mock.method(fs, 'chmodSync', reject);
  assert.throws(() => api.deleteSecret(dir, 'sample'), /ACL failed/);
  assert.equal(fs.readFileSync(vault, 'utf8'), doc);
  assert.deepEqual(fs.readdirSync(dir), ['vault.json']);
});

test('cluster rejects equal character counts with different byte lengths and fails closed on an empty token', () => {
  const { ClusterCoordinator } = require('../src/cluster/cluster-coordinator');
  const cluster = new ClusterCoordinator({ token: 'demo' });
  const check = value => cluster.checkToken({ headers: { 'x-cluster-token': value } });
  assert.equal(check('demo'), true);
  assert.equal(check('가나다라'), false);
  cluster.token = '';
  assert.equal(check(''), false);
  assert.equal(check('demo'), false);
});

test('rotation requires a header and revokes remote event streams while this PC stays passwordless', t => {
  const { createWindowAccess } = require('../src/server/window-access');
  const { createWindowEvents, createWindowStatus } = require('../src/server/window-status');
  const root = temp(t);
  fs.writeFileSync(path.join(root, 'webchat-logins.json'), JSON.stringify({ demo: { created: new Date().toISOString() } }));
  const saved = { ...process.env };
  const env = { LIVE_VIEW_TOKEN_DIR: path.join(root, 'access'), LIVE_VIEW_TOKEN: 'demo', LIVE_VIEW_AUTH_MODE: 'token' };
  t.after(() => {
    for (const k of Object.keys(env)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  Object.assign(process.env, env);
  const access = createWindowAccess({ APP_ROOT: root, STATE_DIR: root, reqTrust: { isLocal: r => r.local }, json });
  const windowEvents = createWindowEvents({ jobs: new Map() });
  const status = createWindowStatus({ windowEvents, access, AGENTS: [], pendingApprovals: () => [] });
  function stream(local, cookie = '') {
    const req = { local, headers: { cookie }, on() {} };
    const res = { ended: false, writeHead() {}, write() {}, end() { this.ended = true; } };
    status.match(req, { pathname: '/api/events' })(req, res);
    assert.equal(res.ended, false);
    return { req, res };
  }
  const pc = stream(true), remote = stream(false, 'agentchat=demo');
  assert.equal(access.rotate(pc.req, {}).status, 403);
  assert.equal(remote.res.ended, false);
  pc.req.headers['x-agent-chat'] = '1';
  assert.equal(access.rotate(pc.req, {}).status, 200);
  assert.equal(remote.res.ended, true);
  assert.equal(pc.res.ended, false);
  assert.equal(access.authed(pc.req), true);
  assert.equal(access.info(pc.req).local, true);
});

test('recovery checks the new password length before loading or verifying the recovery code', t => {
  const { recoverWithCode, MIN_PASSWORD_LEN } = require('../src/auth/login-auth');
  const dir = temp(t);
  assert.throws(() => recoverWithCode(dir, 'bad', 'x'), { message: T('비밀번호는 {0}자 이상으로 입력하세요.', MIN_PASSWORD_LEN) });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('incremental restore refuses external FTS content before executing the DDL', t => {
  const { fillIncremental } = require('../src/backup/backup-incremental');
  const storeDir = temp(t), dbFile = path.join(storeDir, 'restore.db');
  const db = new DatabaseSync(dbFile);
  try { db.exec('CREATE TABLE idx__fts_rows(fts_rowid INTEGER, body TEXT)'); }
  finally { db.close(); }
  const restore = columns => fillIncremental({ dbFile, storeDir, incremental: {
    version: 1, fts: [{ name: 'idx', plain: 'idx__fts_rows', columns: ['body'], sql: 'CREATE VIRTUAL TABLE idx USING fts5(' + columns + ')' }],
  } });
  assert.throws(() => restore("body, CoNtEnT = 'external'"), { message: T('검색 색인 정보가 올바르지 않습니다.') });
  assert.equal(restore('body').searchIndexes, 1);
});
