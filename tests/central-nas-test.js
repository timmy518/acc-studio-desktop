'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { createWorker } = require('../src/cluster/worker-agent');

async function until(fn, label, attempts = 200) {
  for (let i = 0; i < attempts; i++) {
    const r = await fn();
    if (r) return r;
    await wait(60);
  }
  throw Error('Timeout: ' + (typeof label === 'function' ? label() : label));
}
async function setup(t, extraEnv = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-central-'));
  const data = path.join(tmp, 'data');
  const cwd = path.join(data, 'projects', 'demo');
  const token = randomUUID();
  const workers = [], warnings = [];
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'hello.txt'), 'first');
  fs.writeFileSync(path.join(cwd, '.env'), 'private');
  fs.writeFileSync(path.join(cwd, 'work-context.json'), JSON.stringify({ project_id: 'demo' }));
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(r => listener.close(r));
  const base = 'http://127.0.0.1:' + port;
  const env = { ...process.env, PORT: String(port), NAS_DATA_DIR: data, NAS_DEFAULT_BACKUP_MOUNT: path.join(tmp, 'backups'),
    ACC_NAS_CENTRAL: '1', CLUSTER_TOKEN: token, AGENTCHAT_MASTER_KEY_FILE: path.join(tmp, 'keys', 'master.key'),
    AGENTCHAT_DISABLE_AUTO_PUSH: '1', LIVE_VIEW_HOST: '127.0.0.1', WORK_ISOLATE_IMPORTS: '1',
    LIVE_VIEW_TOKEN: randomUUID(), CLAUDE_BIN: path.join(tmp, 'absent'), CODEX_BIN: path.join(tmp, 'absent'), AGY_BIN: path.join(tmp, 'absent'), ...extraEnv };
  for (const k of ['AGENT_CHAT_LOOP_PID', 'AGENT_CHAT_JOB', 'LIVE_VIEW_PROXY', 'NAS_BACKUP_DIR', 'BACKUP_PASSPHRASE',
    'WORK_VERSION_STATE_DIR', 'AGENTCHAT_TUNNEL_PORT', 'WORK_VERSIONS_DISABLE', 'AGENTS_HANDOFF_SKIP']) delete env[k];
  let child, output = '';
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    for (const w of workers) await w.stop();
    await stop();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  });
  async function start() {
    child = spawn(process.execPath, [path.resolve(__dirname, '../deploy/start-nas.js')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', d => output += d);
    child.stderr.on('data', d => output += d);
    // Parallel test processes can be starting native tools at the same
    // time on Windows. Use the deployment health check's 45 s startup
    // window, and require the identity response of this coordinator.
    let last = 'waiting';
    await until(async () => {
      if (child.exitCode !== null || child.signalCode) throw Error(output.slice(-1800));
      try {
        const r = await fetch(base + '/api/central/identity', { signal: AbortSignal.timeout(1500) });
        last = 'HTTP ' + r.status;
        const body = await r.json();
        return r.ok && body.role === 'nas-coordinator' && body.protocol === 1 && !body.standby;
      } catch (e) { last = e.cause?.code || e.name; return false; }
    }, () => 'startup (' + last + ', initialized ' + output.includes('[NAS Coordinator]') + ')', 750);
  }
  async function api(route, body, headers = {}) {
    const r = await fetch(base + '/api/' + route, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...headers }, body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok) throw Object.assign(Error(j.error || String(r.status)), { status: r.status });
    return j;
  }
  const send = (text, more) => api('send', { agent: 'codex', text, cwd, mode: 'safe', resume: false, requestId: randomUUID(), ...more });
  async function done(id) {
    return until(async () => {
      const j = await api('job?id=' + id);
      return j.status === 'done' && j;
    }, 'worker ' + id + ' / ' + warnings.join(' '));
  }
  async function worker(workerId, agentExecutor, extra) {
    const w = createWorker({ workerId, token, coordinator: base, hostname: workerId, models: {}, agents: ['codex', 'claude', 'antigravity'],
      agentExecutor, workDir: path.join(tmp, workerId), heartbeatMs: 250, controlMs: 90, pollMs: 300, reconnectMs: 170,
      onWaiting: e => warnings.push(e.message), ...extra });
    workers.push(w);
    await w.start();
    return w;
  }
  await start();
  t.after(() => { if (!t.passed && warnings.length) console.error(warnings.slice(-3)); });
  return { data, tmp, cwd, token, base, api, send, done, worker, start, stop, warnings, output: () => output };
}

test('a NAS without Chrome pairs only through an opted-in PC and allows only tab actions on direct turns', async t => {
  const h = await setup(t, { AGENTCHAT_BROWSER: 'off' });
  const { id: serverId } = await h.api('central/identity');
  assert.throws(() => createWorker({ chromeTabs: true, token: h.token }), /verified NAS/);
  const actions = [];
  const worker = await h.worker('desk', async ({ port, job, task }) => {
    if (!actions.length) return { answer: 'First turn' };
    assert.equal(task.central.chrome, true);
    const tool = async (op, more = {}) => {
      const res = await fetch('http://127.0.0.1:' + port + '/api/agent/browser', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', 'X-Agent-Key': job.key },
        body: JSON.stringify({ op, ...more })
      });
      return res.json();
    };
    assert((await tool('open', { url: 'https://example.com' })).error);
    const result = await tool('chrome_read', { mode: 'bypass', access: 'control', jobId: 'other' });
    assert.equal(result.text, 'mock content');
    const ref = result.controls[0].ref;
    assert((await tool('chrome_click', { ref })).ok);
    assert((await tool('chrome_click', { ref })).error);
    return { answer: 'Read and clicked' };
  }, { serverId, chromeTabs: true });
  assert.equal((await h.api('browser/tabs')).chrome, false);
  await assert.rejects(h.api('cluster/chrome', { workerId: 'desk', op: 'poll' }), { status: 403 });
  const first = await h.done((await h.send('begin')).jobId);
  assert.equal(first.ok, true, first.error);
  const conv = first.root;
  const invite = worker => h.api('browser/chrome-pair', { conv, worker });
  await assert.rejects(invite('desk'), { status: 403 });
  await h.api('setting', { sidePane: { remoteBrowser: true } });
  const tabs = await h.api('browser/tabs');
  assert.equal(tabs.available, false);
  assert.equal(tabs.chrome, true);
  assert.deepEqual(tabs.chromeWorkers, [{ id: 'desk', name: 'desk' }]);
  assert.equal((await h.api('cluster/status')).workers[0].chrome, undefined);
  await assert.rejects(invite('other'), { status: 400 });
  const pair = await invite('desk');
  const [, port, token] = pair.code.split(':');
  assert.equal((await h.api('cluster/chrome', { op: 'hello', workerId: 'desk', key: 'wrong',
    message: { token, origin: 'https://example.com' } }, { 'X-Cluster-Token': h.token })).closed, true);
  const connect = async code => {
    const ws = new (require('ws').WebSocket)('ws://127.0.0.1:' + port + '/tab', { origin: 'chrome-extension://' + 'a'.repeat(32) });
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'hello', origin: 'https://example.com', token: code, permissions: 'acc-v1' }));
    return ws;
  };
  await once(await connect('b'.repeat(43)), 'close');
  const socket = await connect(token);
  t.after(() => socket.terminate());
  const hello = JSON.parse((await once(socket, 'message', { signal: AbortSignal.timeout(6000) }))[0]);
  assert.equal(hello.type, 'paired');
  assert.equal(hello.permissions, 'acc-v1');
  assert.equal(hello.connection, undefined);
  await once(await connect(token), 'close');
  actions.push(hello.type);
  socket.on('message', raw => {
    const msg = JSON.parse(raw);
    actions.push([msg.type, msg.access]);
    socket.send(JSON.stringify({ type: 'result', id: msg.id, text: 'mock content',
      controls: [{ action: 'click', label: 'Button', ref: randomUUID() }] }));
  });
  const second = await h.done((await h.send('use tab', { sessionId: conv, resume: true })).jobId);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual(actions, ['paired', ['chrome_read', 'ask'], ['chrome_click', 'ask']]);
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(4000) });
  await h.api('setting', { sidePane: { remoteBrowser: false } });
  await closed;
  await h.api('setting', { sidePane: { remoteBrowser: true } });
  assert.equal((await h.api('browser/chrome-status', { conv })).state, 'idle');
  await worker.stop();
  assert.equal((await h.api('browser/tabs')).chrome, false);
});

test('an account choice pins the named PC and cannot resume another profile or expose a home', async t => {
  const h = await setup(t);
  const profiles = require('../src/server/cli-profiles').createProfiles(path.join(h.tmp, 'pc-private'));
  const row = profiles.add('codex', 'Work');
  profiles.mark(row.agent, row.id, true);
  const calls = [];
  const exec = async ({ task, workerId }) => {
    calls.push([workerId, task.central.account?.id, task.central.resume]);
    return { ok: true, answer: 'done', nativeSession: 'native-' + calls.length };
  };
  await h.worker('other-pc', exec);
  await h.worker('chosen-pc', exec, { profiles });
  const info = await h.api('ai-accounts', { op: 'list' });
  assert.ok(!JSON.stringify(info).includes('pc-private'));
  assert.equal(info.local, false);
  const choice = info.accounts.find(r => r.alias === 'Work');
  assert.equal(choice.id, 'chosen-pc:' + row.id);
  await assert.rejects(h.api('ai-accounts', { op: 'login', agent: 'codex', id: choice.id, confirm: true }), { status: 403 });
  await h.api('ai-accounts', { op: 'select', agent: 'codex', id: choice.id, confirm: true });
  const first = await h.done((await h.send('only the named worker')).jobId);
  assert.equal(first.ok, true, first.error);
  await h.done((await h.send('same profile', { sessionId: first.root, resume: true })).jobId);
  await h.api('ai-accounts', { op: 'select', root: first.root, agent: 'codex', id: 'auto', confirm: true });
  await h.done((await h.send('new login', { sessionId: first.root, resume: true })).jobId);
  assert.deepEqual(calls.slice(0, 2), [['chosen-pc', row.id, null], ['chosen-pc', row.id, 'native-1']]);
  assert.deepEqual(calls[2].slice(1), [undefined, null]);
});

test('two Antigravity worker accounts can run side by side and a changed OS login fails closed', async t => {
  const h = await setup(t), agent = 'antigravity', calls = [], users = ['one', 'two'];
  for (let i = 0; i < users.length; i++) {
    const pc = 'pc-' + i;
    const profiles = require('../src/server/cli-profiles').createProfiles(path.join(h.tmp, pc, 'private'));
    profiles.identify(agent, 'auto', users[i]);
    profiles.saveAgy('Alias ' + i);
    await h.worker(pc, async ({ workerId, task }) => {
      calls.push([workerId, task.central.account.id]);
      return { ok: true, answer: 'done', nativeSession: randomUUID() };
    }, { profiles, accountAuth: { run: async () => ({ signedIn: true, email: users[i] }) } });
  }
  const info = await h.api('ai-accounts', { op: 'list' });
  const choices = users.map((_, i) => info.accounts.find(r => r.agent === agent && r.alias === 'Alias ' + i));
  for (const r of choices) assert.ok(r.signedIn && !r.shared && !r.email);
  const select = r => h.api('ai-accounts', { op: 'select', agent, id: r.id, confirm: true });
  await select(choices[0]);
  const a = await h.send('first', { agent });
  await select(choices[1]);
  const b = await h.send('second', { agent });
  for (const j of await Promise.all([h.done(a.jobId), h.done(b.jobId)])) assert.ok(j.ok, j.error);
  assert.deepEqual(calls.map(c => c.join(':')).sort(), choices.map(r => r.id));
  users[1] = 'unexpected';
  const rejected = await h.done((await h.send('wrong account', { agent })).jobId);
  assert.equal(rejected.ok, false);
  assert.equal(calls.length, 2);
});

test('NAS persists queued work, prevents cross-device duplicates and resumes the owning PC session', async t => {
  const h = await setup(t);
  const id = await h.api('central/identity');
  assert.equal(id.role, 'nas-coordinator');
  const requestId = randomUUID();
  const jobs = await Promise.all([1, 2, 3].map(() => h.send('queued one', { requestId })));
  const j = jobs[0];
  assert.ok(jobs.every(r => r.jobId === j.jobId));
  assert.equal((await h.api('cluster/status')).central.queued, 1);
  await assert.rejects(h.send('different', { requestId }), { status: 409 });
  await assert.rejects(h.api('cluster/register', { workerId: 'unauth' }), { status: 403 });
  await h.stop();
  await h.start();
  assert.deepEqual(await h.api('central/identity'), id);
  const seen = [];
  await h.worker('worker-a', async ({ cwd, task, job, port, emitLine }) => {
    assert.equal(task.payload.timeoutMs, 0);
    assert.ok(!fs.existsSync(path.join(cwd, '.env')));
    const file = path.join(cwd, 'hello.txt');
    seen.push([task.central.resume, fs.readFileSync(file, 'utf8')]);
    fs.writeFileSync(file, 'second');
    const response = await fetch('http://127.0.0.1:' + port + '/api/agent/conversations', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', 'X-Agent-Key': job.key },
      body: JSON.stringify({ jobId: 'other' }),
    });
    assert.equal(response.status, 200);
    emitLine(JSON.stringify({ _cx: 'text', text: 'result' }));
    return { ok: true, answer: 'result', nativeSession: 'native-a', usage: { input: 15, output: 3, model: 'fake' } };
  });
  const first = await h.done(j.jobId);
  assert.equal(first.ok, true, first.error);
  assert.equal(fs.readFileSync(path.join(h.cwd, 'hello.txt'), 'utf8'), 'second');
  assert.equal((await h.send('queued one', { requestId })).duplicate, true);
  const second = await h.done((await h.send('another', { sessionId: first.root, resume: true })).jobId);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual(seen, [[null, 'first'], ['native-a', 'second']]);
  await h.stop();
  await h.start();
  const archived = await h.api('job?id=' + first.id);
  assert.deepEqual(archived, first);
  assert.equal(archived.text, 'result');
  assert.equal((await h.send('queued one', { requestId })).jobId, first.id);
  await assert.rejects(h.api('job?id=missing'), { status: 404 });
  const saved = new (require('node:sqlite').DatabaseSync)(path.join(h.data, 'handoff/state/work-versions.sqlite'), { readOnly: true });
  try {
    const receipt = saved.prepare('SELECT receipt FROM central_jobs WHERE id=?').get(first.id).receipt;
    assert.equal(receipt.includes('queued one'), false);
    assert.equal(receipt.includes('result'), false);
  } finally { saved.close(); }
  await h.api('delete', { root: first.root });
  await assert.rejects(h.api('job?id=' + first.id), { status: 404 });
  await h.stop();
  await h.start();
  await assert.rejects(h.api('job?id=' + first.id), { status: 404 });
  assert.equal(fs.readFileSync(path.join(h.data, 'handoff/state/usage.jsonl'), 'utf8').trim().split('\n').length, 2);
});

test('an accepted task survives server loss and is never reassigned to an idle PC', async t => {
  const h = await setup(t);
  let invoked = 0, other = 0;
  const hold = Promise.withResolvers(), started = Promise.withResolvers();
  await h.worker('worker-a', async ({ cwd, emitLine }) => {
    invoked++;
    fs.writeFileSync(path.join(cwd, 'after.txt'), 'survived');
    emitLine(JSON.stringify({ _cx: 'text', text: 'live' }));
    started.resolve();
    await hold.promise;
    fs.writeFileSync(path.join(cwd, 'after.txt'), 'survived-again');
    await wait(240);
    return { ok: true, answer: 'complete', usage: { input: 55, output: 12 } };
  });
  const job = await h.send('restart test');
  await started.promise;
  await wait(350);
  const view = await h.api('cluster/status');
  const task = view.tasks.find(r => r.jobId === job.jobId);
  assert.ok(task);
  assert.equal(task.claim, undefined);
  assert.equal(task.central, undefined);
  await assert.rejects(h.api('cluster/complete', { taskId: task.taskId, workerId: 'worker-a', ok: true }, { 'X-Cluster-Token': h.token }), { status: 409 });
  await h.stop();
  hold.resolve();
  const pending = path.join(h.tmp, 'worker-a/central/pending', task.taskId + '.json');
  await until(() => JSON.parse(fs.readFileSync(pending, 'utf8')).phase === 'publish', 'local outbox');
  await h.start();
  await h.worker('worker-b', async () => { other++; return { answer: 'wrong' }; });
  const done = await h.done(job.jobId);
  assert.equal(done.ok, true, done.error);
  assert.equal(fs.readFileSync(path.join(h.cwd, 'after.txt'), 'utf8'), 'survived-again');
  const db = new (require('node:sqlite').DatabaseSync)(path.join(h.data, 'handoff/state/work-versions.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare("SELECT turn, after_hash FROM file_journal_entries WHERE file='after.txt' AND source='worker' ORDER BY id").all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].turn, rows[1].turn);
    assert.notEqual(rows[0].after_hash, rows[1].after_hash);
  } finally { db.close(); }
  assert.equal(invoked, 1);
  assert.equal(other, 0);
  await until(() => !fs.existsSync(pending), 'durable receipt');
  assert.equal(fs.readFileSync(path.join(h.data, 'handoff/handoff.jsonl'), 'utf8').trim().split('\n').length, 2);
});

test('two workers edit one baseline, keep the losing checkout and never publish a partial patch', async t => {
  const h = await setup(t);
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  await h.worker('worker-a', async ({ cwd }) => {
    fs.writeFileSync(path.join(cwd, 'hello.txt'), 'incoming');
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'must not leak');
    ready.resolve();
    await release.promise;
    return { ok: true, answer: 'one' };
  }, { agents: ['codex'] });
  const job = await h.send('concurrent edit');
  await ready.promise;
  await h.worker('worker-b', async ({ cwd }) => {
    fs.writeFileSync(path.join(cwd, 'hello.txt'), 'winner');
    return { ok: true, answer: 'two' };
  }, { agents: ['claude'] });
  const b = await h.done((await h.send('winning edit', { agent: 'claude' })).jobId);
  assert.equal(b.ok, true, b.error);
  release.resolve();
  const done = await h.done(job.jobId);
  assert.equal(done.ok, false);
  assert.match(done.error, /hello.txt/);
  assert.equal(fs.readFileSync(path.join(h.cwd, 'hello.txt'), 'utf8'), 'winner');
  assert.ok(!fs.existsSync(path.join(h.cwd, 'a.txt')));
  const runs = path.join(h.tmp, 'worker-a/central/runs');
  const dir = path.join(runs, fs.readdirSync(runs)[0]);
  assert.equal(fs.readFileSync(path.join(dir, 'files/hello.txt'), 'utf8'), 'incoming');
  await until(() => fs.existsSync(path.join(dir, 'recovery.json')), 'recovery info');
});

test('selected files, direct attachments, scoped tools, cached objects and large responses work across devices', async t => {
  const h = await setup(t);
  await h.api('cluster/project', { cwd: h.cwd, worker: 'worker-a', mode: 'copy', include: ['hello.txt', 'src'] });
  await assert.rejects(h.api('cluster/project', { cwd: h.cwd, worker: 'worker-a', mode: 'copy', include: ['../escape'] }));
  fs.writeFileSync(path.join(h.cwd, 'skip.txt'), 'large file outside scope');
  const estimate = await h.api('cluster/estimate', { cwd: h.cwd, mode: 'copy', include: ['hello.txt', 'src'] });
  assert.deepEqual(estimate, { files: 1, bytes: 5 });
  await assert.rejects(h.api('cluster/estimate', { cwd: h.tmp, mode: 'copy' }));
  const files = [];
  for (let i = 0; i < 14; i++) {
    const raw = await h.api('upload', { name: 'sample-' + i + '.txt', type: 'text/plain', data: Buffer.alloc(i ? 10 : 1100000, 97).toString('base64') });
    files.push(raw.attachment || raw.file || raw);
  }
  const requestId = randomUUID();
  const list = await h.api('upload/list', { offset: 0, files });
  const s = await h.send('upload', { fileList: { listId: list.listId, count: files.length }, requestId });
  const retry = await h.api('upload/list', { offset: 0, files });
  assert.equal((await h.send('upload', { fileList: { listId: retry.listId, count: files.length }, requestId })).jobId, s.jobId);
  assert.equal((await h.send('upload', { attachments: files, requestId })).duplicate, true);
  await assert.rejects(h.send('upload', { attachments: files.slice(1), requestId }), { status: 409 });
  await h.worker('worker-a', async ({ cwd, attachments, port, prompt }) => {
    assert.equal(attachments.length, 14);
    assert.ok(prompt.includes(attachments[0].path));
    assert.equal(fs.statSync(attachments[0].path).size, 1100000);
    assert.ok(!fs.existsSync(path.join(cwd, 'skip.txt')));
    const denied = await fetch('http://127.0.0.1:' + port + '/api/agent/conversations', { method: 'POST' });
    assert.equal(denied.status, 403);
    fs.mkdirSync(path.join(cwd, 'src'));
    fs.writeFileSync(path.join(cwd, 'src/saved.txt'), 'x'.repeat(1600000));
    return { answer: '가'.repeat(1010000) };
  }, { cacheBytes: 6 });
  const done = await h.done(s.jobId);
  assert.equal(done.ok, true, done.error);
  assert.equal(fs.statSync(path.join(h.cwd, 'src/saved.txt')).size, 1600000);
  const records = fs.readFileSync(path.join(h.data, 'handoff/handoff.jsonl'), 'utf8').trim().split('\n');
  assert.equal(JSON.parse(records.at(-1)).summary.length, 1010000);
  const cache = path.join(h.tmp, 'worker-a/central/cache');
  assert.ok(fs.readdirSync(cache).reduce((n, name) => n + fs.statSync(path.join(cache, name)).size, 0) <= 6);
});

test('a worker retains the unconfirmed stream tail, resends only missing records and seals it before publishing', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-stream-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { workerStream } = require('../src/cluster/worker-stream');
  let saved = 0, last = 0, crash = true;
  const received = [];
  const transport = async (op, b) => {
    assert.equal(op, 'stream');
    if (b.seal) {
      if (crash) { last = saved; crash = false; }
      if (b.seq > last) return { replayFrom: last + 1 };
      return { ok: true, saved: last };
    }
    if (b.seq > last + 1) return { replayFrom: last + 1 };
    if (b.seq === last + 1) received.push((last = b.seq));
    if (last === 1) saved = last;
    return { ok: true, saved };
  };
  const w = workerStream(dir, transport);
  for (let i = 0; i < 3; i++) { w.emitLine('update-' + i); await w.flush(); }
  assert.deepEqual(fs.readdirSync(dir), ['2.json', '3.json']);
  await w.done();
  assert.deepEqual(received, [1, 2, 3, 2, 3]);
  last = 1;
  await workerStream(dir, transport).replay();
  assert.equal(last, 3);
});

test('one PC runs different agents together in a shared chat and keeps follow-ups in order', async t => {
  const h = await setup(t);
  const local = path.join(h.tmp, 'shared-pc');
  fs.mkdirSync(local);
  await h.api('cluster/project', { cwd: h.cwd, mode: 'bound', worker: 'pc', binding: 'source' });
  const running = new Set(), release = Promise.withResolvers();
  let hold = false;
  await h.worker('pc', async ({ agent, cwd }) => {
    assert.equal(cwd, fs.realpathSync(local));
    if (hold) {
      assert(!running.has(agent));
      running.add(agent);
      try { await release.promise; } finally { running.delete(agent); }
    }
    fs.appendFileSync(path.join(cwd, agent + '.txt'), 'ok\n');
    return { answer: agent };
  }, { bindings: { source: local }, maxJobs: 2 });
  const first = await h.done((await h.send('open chat')).jobId);
  assert.ok(first.root);
  const chat = { sessionId: first.root, resume: true, mode: 'bypass' };
  hold = true;
  let a, b, next, other;
  try {
    a = await h.send('GPT on the desktop', chat);
    await until(() => running.has('codex'), 'Codex started');
    b = await h.send('AGY on another device', { ...chat, agent: 'antigravity' });
    assert.notEqual(b.status, 'queued', b.reason);
    await until(() => running.has('antigravity'), 'Antigravity started alongside Codex');
    assert.equal(running.size, 2);
    next = await h.send('same model', chat);
    assert.equal(next.reason, 'lane');
    other = await h.send('independent chat', { agent: 'claude' });
    assert.equal(other.reason, 'project');
  } finally { hold = false; release.resolve(); }
  for (const j of [a, b, next]) {
    const result = await h.done(j.jobId);
    assert.ok(result.ok, result.error);
    assert.equal(result.root, first.root);
  }
  assert.ok((await h.done(other.jobId)).ok);
  assert.equal(fs.readFileSync(path.join(local, 'codex.txt'), 'utf8'), 'ok\nok\nok\n');
  assert.equal(fs.readFileSync(path.join(local, 'antigravity.txt'), 'utf8'), 'ok\n');
});

test('a PC-bound agent can wait for a relayed instruction to another agent in its own chat', async t => {
  const h = await setup(t);
  const local = path.join(h.tmp, 'relay-pc');
  fs.mkdirSync(local);
  await h.api('cluster/project', { cwd: h.cwd, mode: 'bound', worker: 'pc', binding: 'src' });
  let root, forwarded;
  await h.worker('pc', async ({ agent, port, job }) => {
    if (agent === 'antigravity') {
      const response = await fetch('http://127.0.0.1:' + port + '/api/agent/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', 'X-Agent-Key': job.key },
        body: JSON.stringify({ conversation: root, agent: 'codex', as_user_instruction: true, message: 'answer while I wait' })
      });
      forwarded = await response.json();
      assert.ok(forwarded.ok, forwarded.error);
      assert.equal(forwarded.queued, false);
      const reply = await h.done(forwarded.jobId);
      assert.ok(reply.ok, reply.error);
      assert.equal(reply.root, root);
    }
    return { answer: agent };
  }, { bindings: { src: local }, maxJobs: 2 });
  root = (await h.done((await h.send('open')).jobId)).root;
  const ask = await h.send('ask GPT', { agent: 'antigravity', sessionId: root, resume: true });
  const result = await h.done(ask.jobId);
  assert.ok(result.ok, result.error);
  assert.ok(forwarded?.jobId);
  assert.equal(result.root, root);
});

test('separate chats serialize writes to a PC-bound folder and block unconnected projects', async t => {
  const h = await setup(t);
  await h.api('cluster/project', { cwd: h.cwd, mode: 'hold' });
  await assert.rejects(h.send('hold this'), { status: 409 });
  await h.api('cluster/project', { cwd: h.cwd, mode: 'bound', worker: 'specific', binding: 'source' });
  const local = path.join(h.tmp, 'private-work');
  fs.mkdirSync(local);
  const inFlight = Promise.withResolvers(), release = Promise.withResolvers();
  const order = [];
  await h.worker('specific', async ({ cwd, agent }) => {
    assert.equal(cwd, fs.realpathSync(local));
    order.push(agent);
    if (agent === 'codex') { inFlight.resolve(); await release.promise; }
    fs.appendFileSync(path.join(cwd, 'work.txt'), agent + '\n');
    return { answer: 'ok' };
  }, { bindings: { source: local } });
  const a = await h.send('first');
  await inFlight.promise;
  const b = await h.send('second', { agent: 'claude' });
  assert.equal((await h.api('job?id=' + b.jobId)).status, 'queued');
  assert.deepEqual(order, ['codex']);
  await assert.rejects(h.api('cluster/project', { cwd: h.cwd, mode: 'copy' }));
  release.resolve();
  assert.equal((await h.done(a.jobId)).ok, true);
  assert.equal((await h.done(b.jobId)).ok, true);
  assert.deepEqual(order, ['codex', 'claude']);
  assert.equal(fs.readFileSync(path.join(local, 'work.txt'), 'utf8'), 'codex\nclaude\n');
  assert.ok(!fs.existsSync(path.join(h.cwd, 'work.txt')));
});

test('the PC uses the real adapter paths with isolated Claude, Codex app-server and Antigravity ACP fixtures', async t => {
  const h = await setup(t);
  const profile = path.join(h.tmp, 'fake-pc');
  const bins = require('./shared-conversation/instance').fakeBins(profile);
  const set = { ...bins, AGENT_CHAT_CLI_RUNNER: process.execPath, AGENTS_HANDOFF_LOG: path.join(profile, 'log.jsonl'),
    AGENTS_STATE_DIR: path.join(profile, 'state'), CODEX_HOME: path.join(profile, '.codex'), HOME: profile, USERPROFILE: profile, AGY_PRINT: '0', AGY_ALLOW_CREDITS: '0' };
  fs.mkdirSync(set.AGENTS_STATE_DIR);
  fs.writeFileSync(set.AGENTS_HANDOFF_LOG, '');
  fs.writeFileSync(path.join(profile, 'fake.json'), JSON.stringify({ args: true, ctxTokens: { codex: 256 } }));
  const old = {};
  for (const [k, value] of Object.entries(set)) { old[k] = process.env[k]; process.env[k] = value; }
  t.after(() => {
    for (const [k, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[k]; else process.env[k] = value;
    }
  });
  await h.worker('with-adapters', undefined);
  for (const agent of ['claude', 'codex', 'antigravity']) {
    const job = await h.send('fixture-' + agent, { agent });
    const result = await h.done(job.jobId);
    assert.equal(result.ok, true, agent + ': ' + result.error);
    const records = fs.readFileSync(path.join(h.data, 'handoff/handoff.jsonl'), 'utf8').trim().split('\n').map(r => JSON.parse(r));
    const pair = records.filter(r => r.centralJob === job.jobId);
    assert.equal(pair.length, 2, agent);
    assert.ok(pair[1].summary.includes('fixture-' + agent), agent + ': ' + pair[1].summary.slice(-200));
    assert.equal(pair[1].session_id, pair[0].session_id);
  }
  const logged = fs.readFileSync(path.join(h.data, 'handoff/state/usage.jsonl'), 'utf8').trim().split('\n').map(r => JSON.parse(r));
  assert.equal(logged.filter(r => r.agent === 'claude' && r.input + r.output > 0).length, 1);
  assert.equal(logged.filter(r => r.agent === 'codex' && r.input + r.output > 0).length, 1);
  assert.equal(logged.filter(r => r.agent === 'antigravity' && r.input + r.output > 0).length, 1);
});


test('one multi-model conversation survives restart between two device submissions', async t => {
  const h = await setup(t);
  const group = 'g' + randomUUID();
  const groupAgents = ['codex', 'claude'];
  const worker = await h.worker('worker-batch', async () => ({ ok: true, answer: 'one' }));
  const first = await h.done((await h.send('one message', { group, groupAgents })).jobId);
  assert.ok(first.ok, first.error);
  await worker.stop();
  await h.stop();
  await h.start();
  await h.worker('worker-batch-2', async () => ({ ok: true, answer: 'two' }));
  const second = await h.done((await h.send('one message', { group, groupAgents, agent: 'claude' })).jobId);
  assert.ok(second.ok, second.error);
  assert.ok(first.root);
  assert.equal(second.root, first.root);
});

test('NAS keeps Codex child counters from the owning PC across retries, but no local rollout text', async t => {
  const h = await setup(t);
  const dir = path.join(h.tmp, 'pc-sessions'), parent = randomUUID(), child = randomUUID();
  fs.mkdirSync(dir);
  const writeThread = (id, owner, input) => {
    const rows = [
      { type: 'session_meta', payload: { id, source: { subagent: { thread_spawn: { parent_thread_id: owner } } } } },
      { type: 'turn_context', payload: { model: 'example-model', cwd: 'never-store-this' } },
      { type: 'event_msg', timestamp: '2026-01-02T00:15:00Z',
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: 3, output_tokens: 7 } } } },
    ];
    fs.writeFileSync(path.join(dir, 'rollout-' + id + '.jsonl'), rows.map(x => JSON.stringify(x)).join('\n') + '\n');
  };
  writeThread(child, parent, 12);
  writeThread(randomUUID(), randomUUID(), 91);
  await h.worker('usage-worker', async () => ({ answer: 'ok', nativeSession: parent, usage: { input: 5, output: 1 } }), { codexSessions: dir });
  const first = await h.done((await h.send('first')).jobId);
  assert.ok(first.ok, first.error);
  const follow = async text => h.done((await h.send(text, { sessionId: first.root, resume: true })).jobId);
  assert.equal((await follow('unchanged')).ok, true);
  const file = path.join(h.data, 'handoff/state/usage-codex-children.jsonl');
  const rows = () => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows().map(r => [r.input, r.cached, r.output]), [[9, 3, 7]]);
  writeThread(child, parent, 115);
  assert.equal((await follow('increased')).ok, true);
  assert.deepEqual(rows().map(r => r.input), [9, 112]);
  const data = fs.readFileSync(file, 'utf8');
  assert.ok(![dir, child, parent, 'never-store-this'].some(s => data.includes(s)));
  fs.rmSync(dir, { recursive: true });
  await h.stop();
  await h.start();
  assert.equal(fs.readFileSync(file, 'utf8'), data);
});

test('many small files share a bounded cache scan and damaged entries download again', async t => {
  const { prepareCheckout } = require('../src/cluster/worker-checkout');
  const { digest } = require('../src/cluster/workspace-files');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-cache-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 }));
  const cache = path.join(home, 'cache'), original = fs.readdirSync;
  let scans = 0, reads = 0;
  t.mock.method(fs, 'readdirSync', function (dir, ...args) {
    if (dir === cache) scans++;
    return original(dir, ...args);
  });
  const budget = 256, blob = i => Buffer.from(String(i).padStart(8, '0'));
  const files = Array.from({ length: 96 }, (_, i) => ({ name: 'src/' + i + '.txt',
    hash: digest(blob(i)), size: 8, executable: false }));
  const get = async (rows, cacheBytes = budget) => prepareCheckout({
    home, cacheBytes, task: { taskId: 'ct-' + randomUUID(), central: { policy: { mode: 'copy' } }, payload: { prompt: '' } },
    transfer: async b => {
      if (b.op === 'list') return { files: rows, attachments: [] };
      assert.equal(b.op, 'get');
      reads++;
      return { data: blob(Number(path.parse(rows[b.index].name).name)).toString('base64') };
    },
  });
  await get(files);
  assert.equal(scans, 1);
  assert.equal(reads, files.length);
  assert.equal(original(cache).length * 8, budget);
  const last = files.at(-1);
  const hit = path.join(cache, last.hash);
  const warm = await get([last]);
  assert.equal(reads, files.length);
  assert.deepEqual(fs.readFileSync(path.join(warm.cwd, last.name)), blob(95));
  fs.writeFileSync(hit, 'damaged!');
  const repaired = await get([last]);
  assert.equal(reads, files.length + 1);
  assert.deepEqual(fs.readFileSync(hit), blob(95));
  assert.deepEqual(fs.readFileSync(path.join(repaired.cwd, last.name)), blob(95));
  const before = scans;
  await Promise.all([get(files.slice(0, 40)), get(files.slice(40, 80))]);
  assert.equal(scans, before + 1);
  assert.ok(original(cache).length * 8 <= budget);
  await get([last], 0);
  assert.equal(original(cache).length, 0);
  assert.deepEqual(fs.readFileSync(path.join(warm.cwd, last.name)), blob(95));
});

test('paged NAS inventories transfer small files in batches and keep attachments in order', async t => {
  const { WorkspaceServer } = require('../src/cluster/workspace-server');
  const { prepareCheckout } = require('../src/cluster/worker-checkout');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-inventory-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 }));
  const area = path.join(tmp, 'projects'), cwd = path.join(area, 'app'), uploads = path.join(tmp, 'uploads');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(uploads);
  for (let i = 0; i < 510; ++i) fs.writeFileSync(path.join(cwd, i + '.txt'), 'text ' + i);
  fs.writeFileSync(path.join(cwd, 'zero.txt'), '');
  const attachments = Array.from({ length: 5 }, (_,i) => {
    const name = 'image-' + i + '.txt', file = path.join(uploads, name);
    fs.writeFileSync(file, 'upload ' + i);
    return { name, path: file };
  });
  const server = new WorkspaceServer({ db: null, stateDir: path.join(tmp, 'state'), area, uploads });
  const job = { cwd, status: 'running', attachments };
  const task = { taskId: 'ct-' + randomUUID(), central: { policy: { mode: 'copy' } }, payload: { prompt: 'test' } };
  const calls = [];
  const transfer = b => { calls.push(b); return server.transfer(job, task, b); };
  const result = await prepareCheckout({ task, transfer, home: path.join(tmp, 'pc'), cacheBytes: 0 });
  assert.deepEqual(calls.filter(b => b.op === 'list').map(b => b.offset), [0, 512]);
  assert.equal(calls.filter(b => b.op === 'bundle').length, 4);
  assert.equal(calls.filter(b => b.op === 'get').length, 5);
  assert.equal(result.data.files.length, 511);
  assert.equal(fs.readFileSync(path.join(result.cwd, '509.txt'), 'utf8'), 'text 509');
  assert.equal(fs.statSync(path.join(result.cwd, 'zero.txt')).size, 0);
  assert.deepEqual(result.attachments.map(f => fs.readFileSync(f.path, 'utf8')), attachments.map((_,i) => 'upload ' + i));
  await assert.rejects(transfer({ op: 'bundle', indexes: new Array(129).fill(0) }));
  await assert.rejects(transfer({ op: 'bundle', indexes: [2, 50000] }));
  await assert.rejects(transfer({ op: 'list', paged: true, offset: -1 }));
  fs.writeFileSync(path.join(cwd, '0.txt'), 'edited');
  await assert.rejects(transfer({ op: 'bundle', indexes: [0] }));
});

test('two projects bound to overlapping PC folders serialize writes without sending the paths to the NAS', async t => {
  const h = await setup(t);
  const local = path.join(h.tmp, 'pc-root'), sub = path.join(local, 'sub');
  const nested = path.join(h.data, 'projects', 'nested');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(nested);
  const mode = 'bound', worker = 'pc';
  await h.api('cluster/project', { mode, worker, cwd: h.cwd, binding: 'parent' });
  await h.api('cluster/project', { mode, worker, cwd: nested, binding: 'child' });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const seen = [];
  await h.worker(worker, async ({ cwd }) => {
    seen.push(cwd);
    if (cwd === fs.realpathSync(local)) { started.resolve(); await release.promise; }
    return { answer: 'ok' };
  }, { bindings: { parent: local, same: local, child: sub, other: local + '-separate' } });
  const status = await h.api('cluster/status');
  assert.equal(JSON.stringify(status).includes('pc-root'), false);
  const a = await h.send('parent');
  await started.promise;
  try {
    const b = await h.send('child', { cwd: nested, agent: 'claude' });
    assert.equal((await h.api('job?id=' + b.jobId)).status, 'queued');
    assert.deepEqual(seen, [fs.realpathSync(local)]);
    release.resolve();
    assert.equal((await h.done(a.jobId)).ok, true);
    assert.equal((await h.done(b.jobId)).ok, true);
    assert.deepEqual(seen, [fs.realpathSync(local), fs.realpathSync(sub)]);
  } finally { release.resolve(); }
});
