'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { cliCommand } = require('./cli-command');

// A model must not inherit the server's storage, remote-access or launcher settings.
const SERVER_ONLY_ENV = [
  'WORK_VERSION_STATE_DIR', 'WORK_VERSION_AREA', 'WORK_VERSION_LIBRARY',
  'NAS_CATALOG_DIR', 'WORK_ALLOW_ANY_FOLDER', 'WORK_ALLOW_REMOTE',
  'WORK_TRACK_ONLY', 'WORK_ISOLATE_IMPORTS', 'WORK_ENABLE_FILE_JOURNAL',
  'WORK_VERSIONS_DISABLE', 'WORK_ALLOW_TEMP_AUTO', 'WORK_STUDIO_UI',
  'AGENT_CHAT_LOOP_PID', 'CLUSTER_TOKEN', 'CLUSTER_COORDINATOR', 'ACC_NAS_CENTRAL', 'CLUSTER_ROLE',
  'AGENTCHAT_MASTER_KEY', 'AGENTCHAT_MASTER_KEY_FILE', 'TS_AUTHKEY', 'TS_AUTH_KEY', 'AGENTCHAT_VAULT_FILE',
  'ACC_CENTRAL_GATE', 'ACC_CENTRAL_STANDBY', 'ACC_LAN_TLS_DIR', 'AGENTCHAT_WORKER_HOME', 'LIVE_VIEW_TOKEN',
];

// The CLI process receives a complete environment. The Codex app-server
// merges overrides into its own environment, so those keys need explicit removal.
function cleanChildEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of SERVER_ONLY_ENV) delete env[k];
  return env;
}

function cleanChildOverrides(extra = {}) {
  const out = { ...extra };
  for (const k of SERVER_ONLY_ENV) out[k] = undefined;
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

module.exports = { createCliRuntime };
