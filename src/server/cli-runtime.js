'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { cliCommand } = require('./cli-command');

// A model must not inherit the server's storage, remote-access or launcher settings.
const SERVER_ONLY_ENV = new Set([
  'WORK_VERSION_STATE_DIR', 'WORK_VERSION_AREA', 'WORK_VERSION_LIBRARY',
  'NAS_CATALOG_DIR', 'WORK_ALLOW_ANY_FOLDER', 'WORK_ALLOW_REMOTE',
  'WORK_TRACK_ONLY', 'WORK_ISOLATE_IMPORTS', 'WORK_ENABLE_FILE_JOURNAL',
  'WORK_VERSIONS_DISABLE', 'WORK_ALLOW_TEMP_AUTO', 'WORK_STUDIO_UI',
  'AGENT_CHAT_LOOP_PID', 'WORK_VERSION_CONNECTIONS',
  'LIVE_VIEW_TOKEN', 'LIVE_VIEW_TOKEN_DIR', 'LIVE_VIEW_AUTH_MODE', 'LIVE_VIEW_PROXY', 'LIVE_VIEW_HOST',
  'CLUSTER_TOKEN', 'CLUSTER_ROLE', 'BACKUP_PASSPHRASE',
  'AGENTCHAT_MASTER_KEY_FILE', 'AGENTCHAT_VAULT_FILE', 'AGENTCHAT_TUNNEL_PORT',
  'AGENTCHAT_TRUSTED_PROXIES', 'AGENTCHAT_CLIENT_IP_HEADER', 'AGENTCHAT_LOGIN_GLOBAL_LIMIT',
  'AGENTCHAT_PRIVACY_DENY_FILE',
]);

// Windows treats environment names case-insensitively, but object spreads do not.
function serverOnly(key) {
  return SERVER_ONLY_ENV.has(process.platform === 'win32' ? key.toUpperCase() : key);
}

// The CLI process receives a complete environment. The Codex app-server
// merges overrides into its own environment, so those keys need explicit removal.
function cleanChildEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (serverOnly(k)) delete env[k];
  return env;
}

function cleanChildOverrides(extra = {}) {
  const out = { ...extra };
  for (const k of SERVER_ONLY_ENV) out[k] = undefined;
  if (process.platform === 'win32') {
    for (const k of Object.keys(process.env)) if (serverOnly(k)) out[k] = undefined;
    for (const k of Object.keys(extra)) if (serverOnly(k)) out[k] = undefined;
  }
  return out;
}

function firstExisting(list) {
  for (const file of list) {
    try { if (file && fs.existsSync(file)) return file; }
    catch { /* Try the next location. */ }
  }
  return null;
}

function spawnModel(bin, args, options) {
  return spawn(...cliCommand(bin, args), options);
}

// The turn's MCP helpers authenticate with this key for the lifetime of the job.
function jobKey(job) {
  if (!job.key) job.key = crypto.randomBytes(24).toString('base64url');
  return job.key;
}

function createCliRuntime({ HOME, LOG, APP_ROOT }) {
  const CLAUDE_BIN = process.env.CLAUDE_BIN || firstExisting([
    path.join(HOME, '.local', 'bin', 'claude.exe'),
    path.join(HOME, '.local', 'bin', 'claude'),
  ]) || 'claude';
  const CODEX_BIN = process.env.CODEX_BIN || firstExisting([
    path.join(HOME, 'AppData', 'Roaming', 'npm', 'node_modules', '@openai', 'codex',
      'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
  ]) || 'codex';
  const AGY_BIN = process.env.AGY_BIN || firstExisting([
    path.join(HOME, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
  ]) || 'agy';
  const APPROVAL_MCP = path.join(APP_ROOT, 'hooks', 'approval-mcp.js');
  const AGENTCHAT_MCP = path.join(APP_ROOT, 'hooks', 'agentchat-mcp.js');

  // Conversation naming and summaries use a helper folder. Avoid "aux", a
  // reserved Windows device name, even when the handoff folder is unwritable.
  const HELPER_DIR = path.join(path.dirname(LOG), 'helper');
  const HELPER_FALLBACK = path.join(os.tmpdir(), 'agent-chat-helper');
  function helperDir() {
    for (const dir of [HELPER_DIR, HELPER_FALLBACK]) {
      // Recheck on every call: the folder may have been removed or replaced.
      try { if (fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return dir; }
      catch { /* Fall through to the original creation and fallback path. */ }
      try {
        fs.mkdirSync(dir, { recursive: true });
        if (fs.existsSync(dir)) return dir;
      } catch { /* Try the next location. */ }
    }
    return process.cwd();
  }

  return {
    CLAUDE_BIN, CODEX_BIN, AGY_BIN, HELPER_FALLBACK, helperDir, APPROVAL_MCP, AGENTCHAT_MCP,
    spawnModel, cleanChildEnv, cleanChildOverrides, jobKey,
  };
}

module.exports = { createCliRuntime, cleanChildEnv };
