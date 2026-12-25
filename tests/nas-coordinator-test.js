'use strict';
// End-to-end verification of Option B (NAS Docker Coordinator + Vault-Only Secrets + PC Worker Auto-Offload).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

const root = path.join(__dirname, '..');
const vault = require('../src/auth/secret-vault');
const { loadOrSaveConfig } = require('../bin/worker');
const { createWorker } = require('../src/cluster/worker-agent');

test('1. NAS vault-cli + start-worker store cluster & login tokens encrypted only (zero plaintext on disk)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nas-vault-'));
  const stateDir = path.join(tmp, 'data', 'handoff', 'state');
  const keyFile = path.join(tmp, 'agentchat-secrets', 'master.key');
  const workerHome = path.join(tmp, 'worker-home');
  fs.mkdirSync(stateDir, { recursive: true });
  const prevHome = process.env.AGENTCHAT_WORKER_HOME;
  process.env.AGENTCHAT_WORKER_HOME = workerHome;
  try {
    const initOut = JSON.parse(execFileSync(process.execPath, [
      path.join(root, 'deploy', 'vault-cli.js'), 'init-key', '--state', stateDir, '--master-key', keyFile
    ], { encoding: 'utf8', windowsHide: true }));
    assert.equal(initOut.ok, true);
    assert.equal(initOut.created, true);
    assert.ok(fs.existsSync(keyFile));

    const tokOut = JSON.parse(execFileSync(process.execPath, [
      path.join(root, 'deploy', 'vault-cli.js'), 'ensure-nas-tokens', '--state', stateDir, '--master-key', keyFile
    ], { encoding: 'utf8', windowsHide: true }));
    assert.equal(tokOut.ok, true);
    assert.equal(tokOut.createdCluster, true);
    assert.equal(tokOut.createdLogin, true);

    // Read token via start-worker referencing NAS vault directly (zero plaintext copied into worker config.json!)
    const cfg = loadOrSaveConfig([
      '--coordinator', 'http://127.0.0.1:47862',
      '--vault-state', stateDir,
      '--master-key', keyFile
    ]);
    assert.ok(cfg.token.length >= 32);
    const cfgJson = fs.readFileSync(path.join(workerHome, 'config.json'), 'utf8');
    assert.ok(!cfgJson.includes(cfg.token), 'worker config.json must never contain plaintext token');
    const vaultRaw = fs.readFileSync(path.join(stateDir, 'secrets.enc.json'), 'utf8');
    assert.ok(!vaultRaw.includes(cfg.token), 'secrets.enc.json must never contain plaintext token');
  } finally {
    if (prevHome === undefined) delete process.env.AGENTCHAT_WORKER_HOME; else process.env.AGENTCHAT_WORKER_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('2. NAS coordinator with NO local CLIs auto-offloads chat turns to online PC worker and archives context on NAS', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nas-coord-'));
  const dataRoot = path.join(tmp, 'nas-data');
  const backupMount = path.join(tmp, 'nas-backups');
  const keyFile = path.join(tmp, 'agentchat-secrets', 'master.key');
  const projDir = path.join(dataRoot, 'projects', 'demo-nas');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(backupMount, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'hello.js'), 'exports.x = 1;\n');
  fs.writeFileSync(path.join(projDir, 'work-context.json'), JSON.stringify({ project_id: 'nas-demo-proj' }));

  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const base = 'http://127.0.0.1:' + port;

  const env = {
    ...process.env,
    SHARED_TEST_DIR: dataRoot, // Keep fake workers independent of the host CLI account catalogue.
    NAS_DATA_DIR: dataRoot,
    NAS_DEFAULT_BACKUP_MOUNT: backupMount,
    AGENTCHAT_MASTER_KEY_FILE: keyFile,
    PORT: String(port),
    LIVE_VIEW_HOST: '127.0.0.1',
    CLUSTER_ADVERTISE_URL: base,
    CLAUDE_BIN: path.join(tmp, 'missing-claude-bin'),
    CODEX_BIN: path.join(tmp, 'missing-codex-bin'),
    AGY_BIN: path.join(tmp, 'missing-agy-bin'),
    AGENTCHAT_DISABLE_AUTO_PUSH: '1'
  };
  for (const k of ['AGENT_CHAT_LOOP_PID', 'AGENT_CHAT_JOB', 'LIVE_VIEW_PROXY', 'LIVE_VIEW_TOKEN', 'CLUSTER_TOKEN', 'NAS_BACKUP_DIR', 'BACKUP_PASSPHRASE']) delete env[k];

  let out = '';
  const child = spawn(process.execPath, [path.join(root, 'deploy', 'start-nas.js')], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', d => out += d);
  child.stderr.on('data', d => out += d);

  let worker = null;
  try {
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw Error('NAS coordinator exited: ' + out);
      try { if ((await fetch(base + '/api/work-versions/capabilities')).ok) break; } catch {}
      await wait(100);
    }

    // Verify zero plaintext cluster-token.txt was created!
    assert.equal(fs.existsSync(path.join(dataRoot, 'access', 'cluster-token.txt')), false);
    const stateDir = path.join(dataRoot, 'handoff', 'state');
    process.env.AGENTCHAT_MASTER_KEY_FILE = keyFile;
    const clusterToken = vault.getSecret(stateDir, 'cluster.token');
    assert.ok(clusterToken && clusterToken.length >= 32);

    const api = async (route, body) => {
      const r = await fetch(base + route, body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify(body)
      });
      const j = await r.json();
      if (!r.ok) throw Error(j.error || String(r.status));
      return j;
    };

    // Backup status auto-configured /backups in path-only AGBK03 mode!
    const bkSt = await api('/api/work-versions/backup/status');
    assert.equal(bkSt.configured, true);
    assert.equal(bkSt.ready, true);
    assert.equal(bkSt.encryptArchive, false);

    // 1) Before any PC worker connects -> friendly error instead of ENOENT!
    await api('/api/send', { agent: 'codex', text: '워커 없을 때 테스트', cwd: projDir, mode: 'safe', resume: false });
    let rNoWorker = null;
    for (let i = 0; i < 80; i++) {
      const list = await api('/api/work-versions?q=' + encodeURIComponent('워커 없을'));
      const hit = list.find(x => x.request === '워커 없을 때 테스트' && x.status !== '실행 중');
      if (hit) { rNoWorker = await api('/api/work-versions/' + hit.id); break; }
      await wait(80);
    }
    assert.ok(rNoWorker);
    assert.equal(rNoWorker.final.ok, false);
    assert.match(rNoWorker.final.error, /온라인 PC 워커가 연결되어 있지 않습니다/);

    // 2) Connect PC worker -> chat turn auto-offloads to PC worker & archives context on NAS!
    // First verify NAS coordinator exposes fallback Codex + Antigravity models & saves defaults even BEFORE any worker connects!
    const metaBefore = await api('/api/meta');
    assert.equal(metaBefore.agy, true, 'NAS coordinator must enable Antigravity UI even without local agy binary');
    assert.ok(metaBefore.models.codex.length >= 4, 'NAS coordinator must expose Codex models');
    assert.ok(metaBefore.models.antigravity.length >= 6, 'NAS coordinator must expose Antigravity models');

    // Save defaults for Codex & Antigravity via /api/setting
    const setRes = await api('/api/setting', {
      defaults: {
        claude: { model: 'opus', effort: 'high' },
        codex: { model: 'gpt-6.2-sol', effort: 'xhigh' },
        antigravity: { model: 'gemini-4-neon-high', effort: '' }
      }
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.settings.defaults.codex.model, 'gpt-6.2-sol');
    assert.equal(setRes.settings.defaults.codex.effort, 'xhigh');
    assert.equal(setRes.settings.defaults.antigravity.model, 'gemini-4-neon-high');

    let receivedModel = null, receivedEffort = null;
    worker = createWorker({
      coordinator: base, token: clusterToken, hostname: 'my-win-pc', agents: ['codex', 'claude', 'antigravity'],
      models: {
        codex: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol (Live PC)', levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }],
        antigravity: [{ slug: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High Live)' }]
      },
      workDir: path.join(tmp, 'pc-worker-tmp'),
      agentExecutor: async ({ agent, prompt, model, effort, emitLine }) => {
        receivedModel = model;
        receivedEffort = effort;
        const text = `[PC:${agent}] NAS 오프로드 응답 완료 · 핵심 결정: NAS 전용 저장 확정 (${prompt.slice(0, 30)})`;
        if (emitLine && agent === 'antigravity') {
          emitLine(JSON.stringify({ _acp: 'init', model: model || 'gemini-4-neon-xhigh' }));
          emitLine(JSON.stringify({ _acp: 'update', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '안티그래비티 생각 과정: 파일 목록을 확인합니다.' } } }));
          emitLine(JSON.stringify({ _acp: 'update', update: { sessionUpdate: 'tool_call', toolCallId: 'tc1', name: 'list_dir', kind: 'read', title: '폴더 목록 조회', rawInput: { DirectoryPath: '.' } } }));
          emitLine(JSON.stringify({ _acp: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed', name: 'list_dir', kind: 'read', rawOutput: { output: 'work-context.json' } } }));
          emitLine(JSON.stringify({ _acp: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } }));
          emitLine(JSON.stringify({ _acp: 'result', ok: true, error: null, finalText: text, usage: { input_tokens: 90, output_tokens: 30, cache_read_tokens: 0 } }));
        } else if (emitLine) {
          emitLine(JSON.stringify({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: '요청을 분석하고 NAS 저장 구조를 확인합니다.' } }));
          emitLine(JSON.stringify({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'git status' } }));
          emitLine(JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'git status', exit_code: 0 } }));
          emitLine(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text } }));
          emitLine(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 45 } }));
        }
        return { ok: true, answer: text };
      }
    });
    await worker.start();

    // Verify worker-reported live model catalog synced to NAS /api/meta & persisted cache!
    const metaAfter = await api('/api/meta');
    assert.equal(metaAfter.models.codex[0].name, 'GPT-6.2-Sol (Live PC)');
    assert.equal(metaAfter.models.antigravity[0].name, 'Gemini 4 Neon (High Live)');
    assert.ok(fs.existsSync(path.join(stateDir, 'worker-models-cache.json')));

    const sendRes = await api('/api/send', { agent: 'codex', text: 'NAS에서 PC로 위임 테스트', cwd: projDir, mode: 'safe', resume: false });
    let rOffload = null;
    for (let i = 0; i < 120; i++) {
      const list = await api('/api/work-versions?q=' + encodeURIComponent('NAS에서 PC로'));
      const hit = list.find(x => x.request === 'NAS에서 PC로 위임 테스트' && x.status !== '실행 중');
      if (hit) { rOffload = await api('/api/work-versions/' + hit.id); break; }
      await wait(80);
    }
    assert.ok(rOffload);
    assert.equal(rOffload.final.ok, true);
    assert.match(rOffload.final.answer, /\[PC:codex\] NAS 오프로드 응답 완료/);
    assert.equal(rOffload.final.model, 'worker:my-win-pc');
    // Saved Codex defaults (gpt-6.2-sol / xhigh) MUST have been delivered to PC worker!
    assert.equal(receivedModel, 'gpt-6.2-sol');
    assert.equal(receivedEffort, 'xhigh');

    // Verify streamed thinking + command execution steps were recorded on NAS (/api/steps)!
    const entriesNow = await api('/api/entries?limit=20');
    const asstEntry = entriesNow.entries.find(e => e.role === 'assistant' && e.summary.includes('NAS 오프로드 응답 완료'));
    assert.ok(asstEntry && asstEntry.session_id, 'assistant entry has session_id');
    const stepsRes = await api('/api/steps?session=' + encodeURIComponent(asstEntry.session_id));
    assert.ok(stepsRes.records.length >= 1, 'streamed thinking & tool steps must be persisted on NAS');
    const allSteps = stepsRes.records.flatMap(r => r.steps || []);
    assert.ok(allSteps.some(s => s.kind === 'think' && String(s.detail || s.label).includes('요청을 분석')), 'thinking step recorded');
    assert.ok(allSteps.some(s => s.kind === 'tool' && String(s.detail || s.label).includes('git status')), 'command tool step recorded');

    // Verify NAS context FTS5 indexed the offloaded turn!
    const ctxHits = await api('/api/work-versions/context/search?projectId=nas-demo-proj&q=' + encodeURIComponent('NAS 전용 저장'));
    assert.equal(ctxHits.results.length, 1);

    // Verify offloaded turn was persisted to NAS handoff.jsonl & appears in /api/entries and /api/sessions!
    const entriesRes = await api('/api/entries?limit=20');
    assert.ok(entriesRes.entries.some(e => e.role === 'user' && e.summary.includes('NAS에서 PC로 위임 테스트')), 'user turn saved to handoff.jsonl');
    assert.ok(entriesRes.entries.some(e => e.role === 'assistant' && e.summary.includes('NAS 오프로드 응답 완료')), 'assistant turn saved to handoff.jsonl');
    const sessRes = await api('/api/sessions');
    assert.ok(sessRes.sessions.length >= 1, 'offloaded conversation appears in sidebar /api/sessions');

    // Verify passing parent WORK_VERSION_AREA (/data/projects) auto-maps cleanly to default project folder!
    const sendDefaultRes = await api('/api/send', { agent: 'antigravity', text: '안티 ACP 생각 스트리밍 테스트', cwd: path.join(dataRoot, 'projects'), mode: 'safe', resume: false });
    assert.ok(sendDefaultRes.jobId);
    assert.notEqual(sendDefaultRes.cwd, path.join(dataRoot, 'projects'));

    // Wait for Antigravity ACP turn to complete & verify thinking + tool steps recorded (ZERO raw JSON in answer!)
    let agyEntry = null;
    for (let i = 0; i < 80; i++) {
      const en = await api('/api/entries?limit=30');
      agyEntry = en.entries.find(e => e.agent === 'antigravity' && e.role === 'assistant');
      if (agyEntry) break;
      await wait(60);
    }
    assert.ok(agyEntry, 'Antigravity ACP assistant turn persisted');
    assert.ok(!agyEntry.summary.includes('"event":"init"'), 'raw NDJSON must never appear in chat answer');
    const agyStepsRes = await api('/api/steps?session=' + encodeURIComponent(agyEntry.session_id));
    const agySteps = agyStepsRes.records.flatMap(r => r.steps || []);
    assert.ok(agySteps.some(s => s.kind === 'think' && String(s.detail || s.label).includes('안티그래비티 생각 과정')), 'Antigravity ACP thinking chunk recorded');
    assert.ok(agySteps.some(s => s.kind === 'tool' && String(s.tool) === 'list_dir'), 'Antigravity ACP tool call recorded');
  } finally {
    delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    if (worker) await worker.stop();
    if (child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
});

test('3. NAS scrypt one-way login auth: zero plaintext, hot-reload set-password, web change-password, and 1-time external recovery code', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nas-auth-'));
  const dataRoot = path.join(tmp, 'nas-data');
  const keyFile = path.join(tmp, 'agentchat-secrets', 'master.key');
  const stateDir = path.join(dataRoot, 'handoff', 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  // Verify removed commands are rejected
  assert.throws(() => execFileSync(process.execPath, [
    path.join(root, 'deploy', 'vault-cli.js'), 'show-masked', 'live_view.token', '--state', stateDir, '--master-key', keyFile
  ], { encoding: 'utf8', stdio: 'pipe', windowsHide: true }));
  assert.throws(() => execFileSync(process.execPath, [
    path.join(root, 'deploy', 'vault-cli.js'), 'set', 'live_view.token', '--value', 'abc12345', '--state', stateDir, '--master-key', keyFile
  ], { encoding: 'utf8', stdio: 'pipe', windowsHide: true }));

  // Seed legacy live_view.token inside vault to verify automatic migration + scrubbing on NAS boot!
  const legacyPw = 'Old$Pass#2026!';
  process.env.AGENTCHAT_MASTER_KEY_FILE = keyFile;
  vault.setSecret(stateDir, 'live_view.token', legacyPw);

  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const base = 'http://127.0.0.1:' + port;

  const env = {
    ...process.env,
    SHARED_TEST_DIR: dataRoot, // Keep fake workers independent of the host CLI account catalogue.
    NAS_DATA_DIR: dataRoot,
    AGENTCHAT_MASTER_KEY_FILE: keyFile,
    PORT: String(port),
    LIVE_VIEW_HOST: '127.0.0.1',
    LIVE_VIEW_PROXY: '1',
    AGENTCHAT_DISABLE_AUTO_PUSH: '1'
  };
  for (const k of ['AGENT_CHAT_LOOP_PID', 'AGENT_CHAT_JOB', 'LIVE_VIEW_TOKEN', 'CLUSTER_TOKEN', 'NAS_BACKUP_DIR', 'BACKUP_PASSPHRASE']) delete env[k];

  let out = '';
  const child = spawn(process.execPath, [path.join(root, 'deploy', 'start-nas.js')], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', d => out += d);
  child.stderr.on('data', d => out += d);

  const proxyHeaders = (extra = {}) => ({
    'X-Forwarded-For': '203.0.113.42',
    'X-Forwarded-Proto': 'https',
    'X-Agent-Chat': '1',
    ...extra
  });

  try {
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw Error('NAS auth server exited: ' + out);
      try { const r = await fetch(base + '/login', { headers: proxyHeaders() }); if (r.ok) break; } catch {}
      await wait(100);
    }

    // 1) Legacy live_view.token was migrated to scrypt hash AND scrubbed from secrets.enc.json!
    assert.equal(vault.getSecret(stateDir, 'live_view.token'), null, 'legacy live_view.token must be scrubbed from vault');
    const authRaw = fs.readFileSync(path.join(stateDir, 'login-auth.json'), 'utf8');
    assert.ok(!authRaw.includes(legacyPw), 'login-auth.json must never contain plaintext password');

    // 2) Remote HTTPS proxy client requires login & sets Secure HttpOnly cookie
    const unauth = await fetch(base + '/api/meta', { headers: proxyHeaders() });
    assert.equal(unauth.status, 401);
    const badLogin = await fetch(base + '/api/login', {
      method: 'POST', headers: proxyHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ token: 'wrong-pass' })
    });
    assert.equal(badLogin.status, 401);

    const okLogin = await fetch(base + '/api/login', {
      method: 'POST', headers: proxyHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ token: legacyPw })
    });
    assert.equal(okLogin.status, 200);
    const setCookie = okLogin.headers.get('set-cookie') || '';
    assert.match(setCookie, /agentchat=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    const cookieHeader = setCookie.split(';')[0];

    const metaRes = await fetch(base + '/api/meta', { headers: proxyHeaders({ Cookie: cookieHeader }) });
    const meta = await metaRes.json();
    assert.equal(meta.authMode, 'hash');
    assert.equal(meta.token, undefined, '/api/meta must never expose plaintext token in hash mode');

    // 3) Authenticated web password change + recovery code issuance
    const pw2 = 'WebChanged$99!';
    const chgRes = await fetch(base + '/api/auth/change-password', {
      method: 'POST', headers: proxyHeaders({ 'Content-Type': 'application/json', Cookie: cookieHeader }),
      body: JSON.stringify({ currentPassword: legacyPw, newPassword: pw2 })
    });
    assert.equal(chgRes.status, 200);

    const recIssue = await fetch(base + '/api/auth/recovery-code', {
      method: 'POST', headers: proxyHeaders({ 'Content-Type': 'application/json', Cookie: cookieHeader }),
      body: JSON.stringify({ currentPassword: pw2 })
    });
    const recJson = await recIssue.json();
    assert.equal(recJson.ok, true);
    assert.match(recJson.recoveryCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.ok(!fs.readFileSync(path.join(stateDir, 'login-auth.json'), 'utf8').includes(recJson.recoveryCode), 'recovery code must be hashed only');

    // 4) External unauthenticated recovery with 1-time code resets password & rotates code
    const pw3 = 'Recovered$Mobile#77';
    const recUse = await fetch(base + '/api/auth/recover', {
      method: 'POST', headers: proxyHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ recoveryCode: recJson.recoveryCode.toLowerCase().replace(/-/g, ''), newPassword: pw3 })
    });
    const recUseJson = await recUse.json();
    assert.equal(recUse.status, 200);
    assert.equal(recUseJson.ok, true);
    assert.ok(recUseJson.newRecoveryCode && recUseJson.newRecoveryCode !== recJson.recoveryCode);

    // Reusing the spent recovery code MUST fail!
    const reuse = await fetch(base + '/api/auth/recover', {
      method: 'POST', headers: proxyHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ recoveryCode: recJson.recoveryCode, newPassword: 'ShouldFail123' })
    });
    assert.equal(reuse.status, 401);

    // Old session cookie was invalidated by recovery!
    const staleAfterRec = await fetch(base + '/api/meta', { headers: proxyHeaders({ Cookie: cookieHeader }) });
    assert.equal(staleAfterRec.status, 401);

    // 5) External CLI set-password hot-reloads immediately WITHOUT restarting NAS server!
    await wait(25);
    const pw4 = 'CliHotReload$2026!';
    const cliOut = JSON.parse(execFileSync(process.execPath, [
      path.join(root, 'deploy', 'vault-cli.js'), 'set-password', '--state', stateDir, '--json'
    ], { encoding: 'utf8', env: { ...process.env, VAULT_NEW_PASSWORD: pw4 }, windowsHide: true }));
    assert.equal(cliOut.ok, true);

    const loginAfterCli = await fetch(base + '/api/login', {
      method: 'POST', headers: proxyHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ token: pw4 })
    });
    assert.equal(loginAfterCli.status, 200, 'new CLI password must work immediately without restart');
  } finally {
    delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    if (child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
});

test('4. PC worker auto-reconnects after NAS restart (unlimited maxJobs=0) and falls back to local encrypted vault if NAS SMB is offline', async () => {
  const http = require('node:http');
  const { ClusterCoordinator } = require('../src/cluster/cluster-coordinator');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nas-reconn-'));
  const nasState = path.join(tmp, 'nas-state');
  const nasKey = path.join(tmp, 'nas-key', 'master.key');
  const workerHome = path.join(tmp, 'worker-home');
  fs.mkdirSync(nasState, { recursive: true });
  const prevHome = process.env.AGENTCHAT_WORKER_HOME;
  process.env.AGENTCHAT_WORKER_HOME = workerHome;

  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const base = 'http://127.0.0.1:' + port;

  const makeMockNas = (token) => {
    const cc = new ClusterCoordinator({ token, role: 'nas-coordinator' });
    const srv = http.createServer(async (req, res) => {
      let body = '';
      for await (const ch of req) body += ch;
      const b = body ? JSON.parse(body) : {};
      if (!cc.checkToken(req)) { res.writeHead(403); return res.end('{"error":"bad token"}'); }
      try {
        if (req.url === '/api/cluster/register') { res.writeHead(200); return res.end(JSON.stringify({ ok: true, worker: cc.registerWorker(b) })); }
        if (req.url === '/api/cluster/heartbeat') {
          const w = cc.heartbeat(b.workerId, b);
          if (!w) { res.writeHead(404); return res.end(JSON.stringify({ error: '미등록 워커입니다.' })); }
          res.writeHead(200); return res.end(JSON.stringify({ ok: true, worker: w }));
        }
        if (req.url === '/api/cluster/poll') {
          const task = await cc.pollTask(b.workerId, Math.min(Number(b.waitMs) || 500, 500));
          res.writeHead(200); return res.end(JSON.stringify({ ok: true, task }));
        }
        if (req.url === '/api/cluster/complete') {
          const t = cc.completeTask(b.taskId, b.workerId, b);
          res.writeHead(200); return res.end(JSON.stringify({ ok: true, task: t }));
        }
        if (req.url === '/api/cluster/unregister') { res.writeHead(200); return res.end(JSON.stringify(cc.unregisterWorker(b.workerId))); }
      } catch (e) {
        res.writeHead(404); return res.end(JSON.stringify({ error: e.message }));
      }
      res.writeHead(404); res.end('{}');
    });
    return { cc, srv };
  };

  let nas1 = null, nas2 = null, worker = null;
  try {
    // Seed NAS vault & verify loadOrSaveConfig mirrors token encrypted locally (survives NAS SMB disappearing!)
    process.env.AGENTCHAT_MASTER_KEY_FILE = nasKey;
    const tok = 'reconn-cluster-tok-' + Date.now() + '-abcdef123456';
    vault.setSecret(nasState, 'cluster.token', tok);
    delete process.env.AGENTCHAT_MASTER_KEY_FILE;

    const cfg1 = loadOrSaveConfig(['--coordinator', base, '--vault-state', nasState, '--master-key', nasKey, '--max-jobs', '0']);
    assert.equal(cfg1.token, tok);
    assert.equal(cfg1.maxJobs, 0);

    // Simulate A:\ SMB share offline at Windows boot -> loadOrSaveConfig MUST still recover token from local encrypted vault!
    fs.rmSync(nasState, { recursive: true, force: true });
    const cfg2 = loadOrSaveConfig([]);
    assert.equal(cfg2.token, tok);
    assert.equal(cfg2.maxJobs, 0);

    // Start NAS #1 -> worker connects with unlimited maxJobs=0
    nas1 = makeMockNas(tok);
    await new Promise(r => nas1.srv.listen(port, '127.0.0.1', r));
    let reconnectCount = 0;
    worker = createWorker({
      coordinator: base, token: tok, hostname: 'pc-3990x', maxJobs: 0,
      agents: ['claude', 'codex', 'antigravity'],
      models: { codex: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', levels: ['high'] }], antigravity: [] },
      pollMs: 400, heartbeatMs: 500, reconnectMs: 200, retryForever: true,
      onReconnect: () => { reconnectCount++; },
      agentExecutor: async ({ prompt }) => ({ ok: true, answer: 'after-restart:' + prompt })
    });
    await worker.start({ retryForever: true });
    assert.equal(nas1.cc.onlineWorkers().length, 1);
    assert.equal(nas1.cc.onlineWorkers()[0].maxJobs, 0);

    // Simulate NAS restart (kill NAS #1, start fresh empty NAS #2 on same port!)
    await new Promise(r => nas1.srv.close(r));
    nas1 = null;
    await wait(250);
    nas2 = makeMockNas(tok);
    await new Promise(r => nas2.srv.listen(port, '127.0.0.1', r));

    // Wait for PC worker to auto-reconnect to NAS #2 WITHOUT restarting worker!
    for (let i = 0; i < 40 && nas2.cc.onlineWorkers().length === 0; i++) await wait(100);
    assert.equal(nas2.cc.onlineWorkers().length, 1, 'worker must auto-reconnect after NAS restart');
    assert.ok(reconnectCount >= 1, 'onReconnect callback must fire');
    assert.equal(nas2.cc.mergedModels().codex[0].slug, 'gpt-6.2-sol', 'models must re-sync on reconnect');

    // Run a task on NAS #2 via the auto-reconnected worker!
    const t = nas2.cc.enqueueTask({ kind: 'agent', requireAgent: 'codex', payload: { agent: 'codex', prompt: 'ping' } });
    const done = await nas2.cc.waitTask(t.taskId, 5000);
    assert.equal(done.status, 'done');
    assert.equal(done.result.answer, 'after-restart:ping');
  } finally {
    if (worker) await worker.stop();
    if (nas1) await new Promise(r => nas1.srv.close(r));
    if (nas2) await new Promise(r => nas2.srv.close(r));
    if (prevHome === undefined) delete process.env.AGENTCHAT_WORKER_HOME; else process.env.AGENTCHAT_WORKER_HOME = prevHome;
    delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('5. Remote browser approval cards work end-to-end for Claude, Codex, and Antigravity over NAS worker offload', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nas-appr-'));
  const dataRoot = path.join(tmp, 'nas-data');
  const keyFile = path.join(tmp, 'agentchat-secrets', 'master.key');
  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const base = 'http://127.0.0.1:' + port;

  const env = {
    ...process.env,
    SHARED_TEST_DIR: dataRoot, // Keep fake workers independent of the host CLI account catalogue.
    NAS_DATA_DIR: dataRoot,
    AGENTCHAT_MASTER_KEY_FILE: keyFile,
    PORT: String(port),
    LIVE_VIEW_HOST: '127.0.0.1',
    CLAUDE_BIN: path.join(tmp, 'no-claude'),
    CODEX_BIN: path.join(tmp, 'no-codex'),
    AGY_BIN: path.join(tmp, 'no-agy'),
    AGENTCHAT_DISABLE_AUTO_PUSH: '1'
  };
  for (const k of ['AGENT_CHAT_LOOP_PID', 'AGENT_CHAT_JOB', 'LIVE_VIEW_PROXY', 'LIVE_VIEW_TOKEN', 'CLUSTER_TOKEN', 'NAS_BACKUP_DIR', 'BACKUP_PASSPHRASE']) delete env[k];

  let out = '';
  const child = spawn(process.execPath, [path.join(root, 'deploy', 'start-nas.js')], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', d => out += d);
  child.stderr.on('data', d => out += d);

  let worker = null;
  try {
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw Error('NAS approval server exited: ' + out);
      try { if ((await fetch(base + '/api/meta')).ok) break; } catch {}
      await wait(100);
    }
    const stateDir = path.join(dataRoot, 'handoff', 'state');
    process.env.AGENTCHAT_MASTER_KEY_FILE = keyFile;
    const clusterToken = vault.getSecret(stateDir, 'cluster.token');

    const api = async (route, body) => {
      const r = await fetch(base + route, body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify(body)
      });
      const j = await r.json();
      if (!r.ok) throw Error(j.error || String(r.status));
      return j;
    };

    const decisions = {};
    worker = createWorker({
      coordinator: base, token: clusterToken, hostname: 'pc-approvals', maxJobs: 0,
      agents: ['claude', 'codex', 'antigravity'],
      workDir: path.join(tmp, 'w-tmp'),
      agentExecutor: async ({ agent, emitLine, requestApproval }) => {
        if (agent === 'claude') {
          const editOk = await requestApproval({ kind: 'claude', tool: 'Edit', input: { file_path: 'a.js' } });
          decisions.claudeEdit = editOk.behavior;
          const bashOk = await requestApproval({ kind: 'claude', tool: 'Bash', input: { command: 'ls -la' } });
          decisions.claudeBash = bashOk.behavior;
          emitLine(JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-test', content: [{ type: 'thinking', thinking: '클로드 생각 확인' }, { type: 'text', text: '클로드 승인 완료' }] } }));
          emitLine(JSON.stringify({ type: 'result', is_error: false, result: '클로드 승인 완료' }));
          return { ok: true, answer: '클로드 승인 완료' };
        }
        if (agent === 'codex') {
          emitLine(JSON.stringify({ _cx: 'think', text: '코덱스 추론 과정 확인' }));
          const cxChoice = await requestApproval({
            kind: 'codex-card',
            card: { requestId: 1, kind: 'command', tool: 'command', summary: 'dir', input: { command: 'dir' }, choices: [{ key: 'accept', label: '허용' }, { key: 'decline', label: '거부' }] }
          });
          decisions.codexCard = cxChoice.choice;
          emitLine(JSON.stringify({ _cx: 'text', text: '코덱스 승인 완료' }));
          emitLine(JSON.stringify({ _cx: 'result', ok: true, finalText: '코덱스 승인 완료' }));
          return { ok: true, answer: '코덱스 승인 완료' };
        }
        emitLine(JSON.stringify({ _acp: 'update', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '안티 생각 확인' } } }));
        const agyOk = await requestApproval({ kind: 'agy', tool: 'run_command', input: { command: 'Get-ChildItem' } });
        decisions.agyCmd = agyOk.behavior;
        emitLine(JSON.stringify({ _acp: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '안티 승인 완료' } } }));
        emitLine(JSON.stringify({ _acp: 'result', ok: true, finalText: '안티 승인 완료' }));
        return { ok: true, answer: '안티 승인 완료' };
      }
    });
    await worker.start();

    const approveNext = async (expectedAgent, extra = {}) => {
      for (let i = 0; i < 80; i++) {
        const list = await api('/api/approval/list');
        const card = (list.pending || []).find(a => a.agent === expectedAgent);
        if (card) {
          await api('/api/approval/decide', { id: card.id, allow: true, ...extra });
          return card;
        }
        await wait(50);
      }
      throw Error('approval card did not appear for ' + expectedAgent);
    };

    // 1) Claude safe mode: Edit auto-allows, Bash pops approval card!
    await api('/api/send', { agent: 'claude', text: '클로드 승인 테스트', mode: 'safe', resume: false });
    await approveNext('claude');
    for (let i = 0; i < 80 && !decisions.claudeBash; i++) await wait(50);
    assert.equal(decisions.claudeEdit, 'allow');
    assert.equal(decisions.claudeBash, 'allow');

    // 2) Codex safe mode: codex-card pops approval card & accepts 'accept'!
    await api('/api/send', { agent: 'codex', text: '코덱스 승인 테스트', mode: 'safe', resume: false });
    await approveNext('codex', { choice: 'accept' });
    for (let i = 0; i < 80 && !decisions.codexCard; i++) await wait(50);
    assert.equal(decisions.codexCard, 'accept');

    // 3) Antigravity safe mode: run_command pops approval card!
    await api('/api/send', { agent: 'antigravity', text: '안티 승인 테스트', mode: 'safe', resume: false });
    await approveNext('antigravity');
    for (let i = 0; i < 80 && !decisions.agyCmd; i++) await wait(50);
    assert.equal(decisions.agyCmd, 'allow');
  } finally {
    delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    if (worker) await worker.stop();
    if (child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
});
