'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { options, environment, seed, exclusive, stopRequested } = require('../../desktop/engine');
const { profile } = require('./fixtures');

test('validate port, locale, reachability choice and absolute profile before making directories', () => {
  const dir = path.resolve('sample');
  for (const port of ['0', '80', '1023', '100000', '65536', '1234abc', '-1024', '8080/']) {
    assert.throws(() => options([port, '0', 'ko'], dir));
  }
  assert.throws(() => options(['1234', '0', 'ko'], 'relative'));
  assert.throws(() => options(['1234', '2', 'ko'], dir));
  assert.throws(() => options(['1234', '0', 'fr'], dir));
  assert.throws(() => options(['1234', '0', 'ko', '--lan'], dir));
  assert.throws(() => options(['47862', '1', 'en', 'true'], dir));
  assert.deepEqual(options(['65535', '1', 'en'], dir), { port: 65535, lan: true, lang: 'en', root: dir, sessions: false });
  assert.equal(options(['47862', '0', 'ko', '1'], dir).sessions, true);
});

test('a dedicated profile isolates parent jobs, tokens, storage, listener and billing', async t => {
  const f = await profile();
  t.after(f.clean);
  const cfg = options([String(f.port), '0', 'en'], f.root);
  const stale = { LIVE_VIEW_PROXY: '1', LIVE_VIEW_TOKEN: 'test', AGENT_CHAT_JOB: 'other', AGENT_CHAT_PORT: '1',
    WORK_VERSION_AREA: 'old', AGENTS_HANDOFF_DIR: 'old', WORK_VERSION_STATE_DIR: 'old', AGENTCHAT_TUNNEL_PORT: '1',
    ACC_NAS_CENTRAL: '1', ACC_CENTRAL_GATE: '1', ACC_LAN_TLS_DIR: 'old', ACC_TAILSCALE_HOST: 'old',
    CLUSTER_ROLE: 'worker', AGENTCHAT_ALLOW_API_KEYS: '1', OPENAI_API_KEY: 'test', NAS_BACKUP_DIR: 'old' };
  const e = environment(cfg, stale, 77);
  for (const k of Object.keys(stale)) assert.notEqual(e[k], stale[k], k);
  assert.equal(e.AGENT_CHAT_LOOP_PID, '77');
  assert.equal(e.LIVE_VIEW_HOST,'127.0.0.1');
  assert.equal(e.WORK_ISOLATE_IMPORTS, '1');
  assert.equal(environment({ ...cfg, sessions: true }, stale, 77).WORK_ISOLATE_IMPORTS, '0');
  assert.equal(environment({ ...cfg, lan: true }, stale, 77).LIVE_VIEW_HOST, '0.0.0.0');
  seed(e);
  assert.equal(JSON.parse(fs.readFileSync(path.join(e.AGENTS_STATE_DIR,'webchat-sessions.json'))).settings.lang, 'en');
  fs.writeFileSync(e.AGENTS_HANDOFF_LOG, 'keep');
  seed(e);
  assert.equal(fs.readFileSync(e.AGENTS_HANDOFF_LOG, 'utf8'), 'keep');
  const db = exclusive(f.root);
  try { assert.throws(() => exclusive(f.root), /locked/); } finally { db.close(); }
  exclusive(f.root).close();
});

test('exit requests are scoped to one pair of processes and expire', () => {
  const marker = { pid: 10, serverPid: 11, expires: 100 };
  assert.ok(stopRequested(marker, 10, 11, 80));
  for (const args of [[null,10,11,80],[marker,10,11,101],[marker,9,11,80],[marker,10,12,80],
    [{ ...marker, expires: 300000 },10,11,100]]) assert.ok(!stopRequested(...args));
});

test('a worker keeps its profile even if its owning window and supervisor are lost', async t => {
  const f = await profile();
  t.after(f.clean);
  const guard = exclusive(f.root, 'worker-lock.sqlite');
  try {
    const second = spawn(process.execPath, [require.resolve('../../desktop/engine'), String(f.port), '0', 'ko'],
      { env: f.env, windowsHide: true, stdio: ['ignore','ignore','inherit'] });
    assert.equal(await new Promise(resolve => second.on('exit', resolve)), 4);
    assert.ok(!fs.existsSync(path.join(f.root, 'runtime.json')));
  } finally { guard.close(); }
});

test('show account CLI sessions on request, separately from the private log', { timeout: 140000 }, async t => {
  const f = await profile();
  t.after(async () => { await f.stop(); f.clean(); });
  const session = '02410000-1234-4abc-84fa-000000000001';
  const account = path.join(f.profile, '.codex', 'sessions');
  fs.mkdirSync(account, { recursive: true });
  const file = path.join(account, 'rollout-2026-01-01T00-00-00-' + session + '.jsonl');
  const text = [
    { type: 'session_meta', payload: { id: session, cwd: path.join(f.profile, 'example'), source: 'cli' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Sample account turn' } },
  ].map(v => JSON.stringify(v)).join('\n') + '\n';
  fs.writeFileSync(file, text);
  const profiles = require('../../src/server/cli-profiles').createProfiles(path.join(f.profile, '.acc-studio', 'cli-accounts'));
  const { id } = profiles.add('codex', 'Local');
  const named = session.slice(0, -1) + '2', other = session.slice(0, -1) + '3';
  const folder = path.join(profiles.dir, id, 'sessions');
  fs.mkdirSync(folder, { recursive: true });
  for (const sid of [named, other]) fs.writeFileSync(path.join(folder, 'rollout-' + sid + '.jsonl'), text.replace(session, sid));
  fs.mkdirSync(path.join(f.root, 'handoff', 'state'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'handoff', 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, cliOwners: { [named]: id } }));
  for (const enabled of [false, true, false]) {
    const supervisor = spawn(process.execPath, [require.resolve('../../desktop/engine'),
      String(f.port), '0', 'en', enabled ? '1' : '0'],
      { env: f.env, windowsHide: true, stdio: ['ignore','ignore','inherit'] });
    await f.ready();
    assert.equal(f.read('runtime').sessions, enabled);
    const page = await (await fetch('http://127.0.0.1:' + f.port + '/')).text();
    assert.doesNotMatch(page, /ACC Studio · (작업 버전 )?시험판/);
    const listing = await (await f.request('sessions?imports=1')).json();
    assert.equal(listing.sessions.some(item => item.members.includes(session)), enabled);
    assert.equal(listing.sessions.some(item => item.members.includes(named)), enabled);
    assert.equal(listing.sessions.some(item => item.members.includes(other)), false);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.doesNotMatch(fs.readFileSync(path.join(f.root, 'handoff/handoff.jsonl'), 'utf8'), /Sample account turn/);
    await f.stop();
    if (supervisor.exitCode == null) await new Promise(resolve => supervisor.on('exit', resolve));
    assert.equal(supervisor.exitCode, 0);
  }
});

test('a disconnected supervisor leaves the worker and active turn available until an explicit idle stop', { timeout: 150000 }, async t => {
  const f = await profile();
  const supervisor = spawn(process.execPath, [require.resolve('../../desktop/engine'), String(f.port), '0', 'en'],
    { env: f.env, windowsHide: true, stdio: ['ignore','ignore','inherit'] });
  t.after(async () => { await f.stop(); f.clean(); });
  const status = await f.ready();
  assert.equal(f.read('runtime').pid, supervisor.pid);
  const meta = async () => (await f.request('meta')).json();
  const start = await meta();
  const job = await (await f.request('send', { agent: 'claude', text: 'Turn survived supervisor exit',
    cwd: start.defaultCwd, mode: 'readonly', resume: false })).json();
  assert.ok(job.jobId);
  const stopped = new Promise(resolve => supervisor.once('exit', resolve));
  supervisor.kill();
  await stopped;
  for (let n = 0; n < 80 && !f.read('runtime').detached; n++) await sleep(50);
  assert.equal(f.read('runtime').detached, true);
  assert.equal(f.read('runtime').serverPid, status.pid);
  assert.equal((await f.request('restart', { force: true })).status, 409);
  for (let n = 0; n < 120 && (await meta()).busy; n++) await sleep(250);
  assert.ok(!(await meta()).busy);
  const saved = fs.readFileSync(start.log, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.ok(saved.some(entry => entry.role === 'assistant' && entry.summary.includes('claude')));
  assert.ok(fs.readFileSync(start.log, 'utf8').includes('Turn survived supervisor exit'));
  assert.equal((await f.request('restart', {}, 90000)).status, 409);
  assert.equal((await f.ready()).pid, status.pid);
  await f.stop();
  assert.ok(!fs.existsSync(path.join(f.root, 'runtime.json')));
});

test('shared HTTP engine, duplicate protection, busy refusal, restart and clean shutdown', { timeout: 190000 }, async t => {
  const f = await profile();
  const start = () => spawn(process.execPath, [require.resolve('../../desktop/engine'), String(f.port), '0', 'en'],
    { env: f.env, windowsHide: true, stdio: ['ignore','ignore','inherit'] });
  const child = start();
  t.after(async () => { await f.stop(); f.clean(); });
  const status = await f.ready();
  assert.equal(status.version, require('../../package.json').version);
  const meta = async () => (await f.request('meta')).json();
  const first = await meta();
  assert.equal(first.local, true);
  assert.equal(first.lan, false);
  assert.equal(first.lang.current, 'en');
  assert.equal(first.leadMode, true);
  assert.equal(first.log, path.join(f.root, 'handoff', 'handoff.jsonl'));
  const second = start();
  assert.equal(await new Promise(resolve => second.on('exit', resolve)), 4);
  for (const route of ['projects','work-versions/summary','reload']) assert.equal((await f.request(route)).status, 200, route);
  const job = await (await f.request('send', { agent: 'claude', text: 'Desktop smoke', cwd: first.defaultCwd, mode: 'readonly', resume: false })).json();
  assert.ok(job.jobId, JSON.stringify(job));
  assert.equal((await f.request('restart', {})).status, 409);
  for (let n = 0; n < 80 && (await meta()).busy; n++) await sleep(250);
  assert.ok(!(await meta()).busy);
  assert.ok(fs.readFileSync(first.log, 'utf8').includes('Desktop smoke'));
  assert.equal((await f.request('restart', {}, 90000)).status, 200);
  const after = await f.ready(status.pid);
  assert.notEqual(status.pid, after.pid);
  assert.ok(fs.readFileSync((await meta()).log, 'utf8').includes('Desktop smoke'));
  // Only interrupt the idle child of this test's private supervisor.
  const info = f.read('runtime');
  assert.equal(info.pid, child.pid);
  assert.equal(info.serverPid, after.pid);
  assert.equal(info.port, f.port);
  assert.equal((await meta()).log, first.log);
  process.kill(info.serverPid, 'SIGKILL');
  const recovered = await f.ready(after.pid);
  assert.notEqual(recovered.pid, after.pid);
  assert.equal(f.read('runtime').pid, child.pid);
  assert.ok(fs.readFileSync((await meta()).log, 'utf8').includes('Desktop smoke'));
  await f.stop();
  if (child.exitCode == null) await new Promise(resolve => child.on('exit', resolve));
  assert.equal(child.exitCode, 0);
});
