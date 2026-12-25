'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createCliRuntime } = require('../src/server/cli-runtime');

const serverOnly = [
  'WORK_VERSION_STATE_DIR', 'WORK_VERSION_AREA', 'WORK_VERSION_LIBRARY', 'NAS_CATALOG_DIR',
  'WORK_ALLOW_ANY_FOLDER', 'WORK_ALLOW_REMOTE', 'WORK_TRACK_ONLY', 'WORK_ISOLATE_IMPORTS',
  'WORK_ENABLE_FILE_JOURNAL', 'WORK_VERSIONS_DISABLE', 'WORK_ALLOW_TEMP_AUTO', 'WORK_STUDIO_UI',
  'AGENT_CHAT_LOOP_PID', 'WORK_VERSION_CONNECTIONS',
  'LIVE_VIEW_TOKEN', 'LIVE_VIEW_TOKEN_DIR', 'LIVE_VIEW_AUTH_MODE', 'LIVE_VIEW_PROXY', 'LIVE_VIEW_HOST',
  'CLUSTER_TOKEN', 'CLUSTER_ROLE', 'BACKUP_PASSPHRASE',
  'AGENTCHAT_MASTER_KEY_FILE', 'AGENTCHAT_VAULT_FILE', 'AGENTCHAT_TUNNEL_PORT',
  'AGENTCHAT_TRUSTED_PROXIES', 'AGENTCHAT_CLIENT_IP_HEADER', 'AGENTCHAT_LOGIN_GLOBAL_LIMIT',
  'AGENTCHAT_PRIVACY_DENY_FILE',
];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-runtime-'));
  const keys = ['CLAUDE_BIN', 'CODEX_BIN', 'AGY_BIN', 'AGENT_CHAT_CLI_RUNNER', ...serverOnly];
  const saved = new Map(keys.map(k => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  t.after(() => {
    for (const [k, value] of saved) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const at = rel => path.join(root, rel);
  const write = (rel, body = '') => {
    const file = at(rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    return file;
  };
  const create = () => createCliRuntime({ HOME: at('user'), LOG: at('log/turns.jsonl'), APP_ROOT: at('app') });
  return { at, write, create };
}

test('a fresh profile uses command names and resolves both MCP scripts under the app', t => {
  const { at, create } = fixture(t);
  const c = create();
  assert.deepEqual([c.CLAUDE_BIN, c.CODEX_BIN, c.AGY_BIN], ['claude', 'codex', 'agy']);
  assert.equal(c.APPROVAL_MCP, at('app/hooks/approval-mcp.js'));
  assert.equal(c.AGENTCHAT_MCP, at('app/hooks/agentchat-mcp.js'));
  assert.equal(fs.existsSync(at('log/helper')), false);
});

test('default installs are detected in order and explicit paths take precedence at startup', t => {
  const { write, create } = fixture(t);
  const portable = write('user/.local/bin/claude');
  assert.equal(create().CLAUDE_BIN, portable);
  const claude = write('user/.local/bin/claude.exe');
  const codex = write('user/AppData/Roaming/npm/node_modules/@openai/codex/node_modules/' +
    '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
  const agy = write('user/AppData/Local/agy/bin/agy.exe');
  const local = create();
  for (const name of ['CLAUDE_BIN', 'CODEX_BIN', 'AGY_BIN']) process.env[name] = 'chosen ' + name;
  assert.deepEqual([local.CLAUDE_BIN, local.CODEX_BIN, local.AGY_BIN], [claude, codex, agy]);
  const selected = create();
  for (const name of ['CLAUDE_BIN', 'CODEX_BIN', 'AGY_BIN']) assert.equal(selected[name], 'chosen ' + name);
});

test('helper work uses the log folder and only creates it when called', t => {
  const { at, create } = fixture(t);
  const c = create();
  assert.equal(fs.existsSync(at('log')), false);
  assert.equal(c.helperDir(), at('log/helper'));
  assert.equal(c.helperDir(), at('log/helper'));
  assert.ok(fs.statSync(at('log/helper')).isDirectory());
});

test('blocked helper folders fall back to a temporary folder and finally the working folder', t => {
  const { at, create, write } = fixture(t);
  write('log');
  t.mock.method(os, 'tmpdir', () => at('temp'));
  const c = create();
  assert.equal(c.HELPER_FALLBACK, at('temp/agent-chat-helper'));
  assert.equal(c.helperDir(), c.HELPER_FALLBACK);
  write('blocked');
  os.tmpdir.mock.mockImplementation(() => at('blocked'));
  assert.equal(create().helperDir(), process.cwd());
});

test('full environments omit server-only values even if the caller includes them', t => {
  const c = fixture(t).create();
  const extra = { AGENT_CHAT_JOB: 'test-id', PROJECT: 'test-project' };
  for (const key of serverOnly) {
    process.env[key] = 'server';
    extra[key] = 'override';
  }
  const env = c.cleanChildEnv(extra);
  for (const key of serverOnly) {
    assert.ok(!Object.hasOwn(env, key));
    assert.equal(process.env[key], 'server');
    assert.equal(extra[key], 'override');
  }
  assert.equal(env.AGENT_CHAT_JOB, 'test-id');
  assert.equal(env.PROJECT, 'test-project');
});

test('app-server overrides explicitly clear inherited server options and leave other entries alone', t => {
  const c = fixture(t).create();
  const extras = { AGENT_CHAT_PORT: '123', AGENT_CHAT_LOOP_PID: 'injected' };
  const overrides = c.cleanChildOverrides(extras);
  assert.equal(overrides.AGENT_CHAT_PORT, '123');
  assert.equal(extras.AGENT_CHAT_LOOP_PID, 'injected');
  for (const name of serverOnly) {
    assert.ok(Object.hasOwn(overrides, name));
    assert.equal(overrides[name], undefined);
  }
  assert.equal(Object.keys(overrides).length, serverOnly.length + 1);
});

test('MCP helpers reuse a key within one job only', t => {
  const { jobKey } = fixture(t).create();
  const first = {}, second = {};
  const key = jobKey(first);
  assert.match(key, /^[a-zA-Z0-9_-]{32}$/);
  assert.equal(jobKey(first), key);
  assert.notEqual(jobKey(second), key);
  assert.equal(jobKey({ key: 'existing' }), 'existing');
});

test('native and script launchers preserve arguments, working directory and filtered environment', async t => {
  const { at, write, create } = fixture(t);
  const file = write('tools/echo script.cjs',
    'console.log(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.AGENT_CHAT_JOB, process.env.WORK_ALLOW_REMOTE]));');
  const c = create();
  const args = ['two words', '세션', '--flag'];
  for (const script of [false, true]) {
    if (script) process.env.AGENT_CHAT_CLI_RUNNER = process.execPath;
    const child = c.spawnModel(script ? file : process.execPath, script ? args : [file, ...args], {
      windowsHide: true, cwd: at('tools'),
      env: c.cleanChildEnv({ AGENT_CHAT_JOB: 'turn', WORK_ALLOW_REMOTE: '1' }),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let text = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { text += chunk; });
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    const [argv, cwd, job, remote] = JSON.parse(text);
    assert.deepEqual(argv, args);
    assert.equal(fs.realpathSync(cwd), fs.realpathSync(at('tools')));
    assert.equal(job, 'turn');
    assert.equal(remote, null);
  }
});
