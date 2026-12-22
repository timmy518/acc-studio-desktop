'use strict';
// NAS Main Coordinator & Versioned Agent Studio Launcher (Docker / Native Node 24+; src/server/launch-guard.js refuses older versions).
// - Operational secrets (`cluster.token`, `backup.passphrase`, `nas.password`) live ONLY in AES-256-GCM Secret Vault.
// - Web login password & one-time recovery code live ONLY as irreversible salted scrypt hashes in `login-auth.json`.
// - Plaintext secrets are NEVER written to disk or printed to logs.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../src/auth/secret-vault');
const loginAuth = require('../src/auth/login-auth');

const appRoot = path.resolve(__dirname, '..');
const dataRoot = path.resolve(process.env.NAS_DATA_DIR || path.join(appRoot, 'nas-data'));
const area = path.join(dataRoot, 'projects');
const history = path.join(dataRoot, 'handoff');
const state = path.join(history, 'state');
const library = path.join(dataRoot, 'materials');
const catalog = path.join(dataRoot, 'nas-catalog');
const accessDir = path.join(dataRoot, 'access');
const central = process.env.ACC_NAS_CENTRAL === '1';
if (central) {
  Object.assign(process.env, { WORK_ALLOW_ANY_FOLDER: '0', WORK_ENABLE_FILE_JOURNAL: '1', WORK_ISOLATE_IMPORTS: '1',
    WORK_VERSION_STATE_DIR: state, AGENTCHAT_DISABLE_AUTO_PUSH: '1' });
}

for (const dir of [area, history, state, library, catalog, path.join(dataRoot, 'pending'), accessDir]) {
  fs.mkdirSync(dir, { recursive: true });
}
const seed = (p, body) => { try { fs.writeFileSync(p, body, { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; } };
seed(path.join(history, 'handoff.jsonl'), '');
seed(path.join(state, 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false } }));

// Ensure at least one valid project folder exists under /data/projects so chat works out of the box
let defaultProjectDir = path.join(area, 'default');
try {
  const existing = fs.readdirSync(area, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .map(d => path.join(area, d.name));
  if (existing.length > 0 && !central) {
    defaultProjectDir = existing.includes(defaultProjectDir) ? defaultProjectDir : existing[0];
  } else {
    fs.mkdirSync(defaultProjectDir, { recursive: true });
    seed(path.join(defaultProjectDir, 'work-context.json'), JSON.stringify({ project_id: 'default' }, null, 2) + '\n');
  }
} catch {
  fs.mkdirSync(defaultProjectDir, { recursive: true });
}

// Resolve master key location (prefer read-only container secret mount if present)
if (!process.env.AGENTCHAT_MASTER_KEY_FILE) {
  const containerKey = '/run/secrets/agentchat/master.key';
  process.env.AGENTCHAT_MASTER_KEY_FILE = fs.existsSync(containerKey)
    ? containerKey
    : path.join(path.dirname(dataRoot), 'agentchat-secrets', 'master.key');
}

if (central && process.env.ACC_CENTRAL_GATE === '1' && !fs.existsSync(process.env.AGENTCHAT_MASTER_KEY_FILE)) {
  throw Error('Missing central master key. Restore the original keys mount, or prepare a new empty instance before starting.');
}

// Load or mint cluster.token inside AES-256-GCM encrypted vault (ZERO plaintext token files!)
let clusterToken = (process.env.CLUSTER_TOKEN || '').trim();
if (clusterToken) {
  vault.setSecret(state, 'cluster.token', clusterToken);
} else {
  clusterToken = vault.getSecret(state, 'cluster.token') || '';
  if (!clusterToken) {
    clusterToken = crypto.randomBytes(24).toString('hex');
    vault.setSecret(state, 'cluster.token', clusterToken);
  }
}

// Initialize or migrate one-way scrypt web login password hash (NEVER kept in plaintext or reversible vault!)
const authSt = loginAuth.authStatus(state);
if (!authSt.hasPassword) {
  const envLogin = (process.env.LIVE_VIEW_TOKEN || '').trim();
  if (envLogin && envLogin.length >= loginAuth.MIN_PASSWORD_LEN) {
    loginAuth.setPassword(state, envLogin, { ensureRecovery: false, scrubLegacyVault: true });
    console.log('[NAS Coordinator] 초기 접속 비밀번호를 단방향 해시(scrypt)로 저장했습니다.');
  } else {
    let legacy = '';
    try { legacy = vault.getSecret(state, 'live_view.token') || ''; } catch {}
    if (legacy && legacy.length >= loginAuth.MIN_PASSWORD_LEN) {
      loginAuth.setPassword(state, legacy, { ensureRecovery: false, scrubLegacyVault: true });
      console.log('[NAS Coordinator] 기존 접속 비밀번호를 단방향 해시(scrypt)로 자동 전환하고 금고의 복호화 가능 항목을 삭제했습니다.');
    } else {
      const randomInit = crypto.randomBytes(16).toString('base64url');
      loginAuth.setPassword(state, randomInit, { ensureRecovery: false, scrubLegacyVault: true });
      console.log('[NAS Coordinator] 접속 비밀번호를 아직 설정하지 않았습니다. 터미널에서 `node /app/deploy/vault-cli.js set-password`를 실행해 비밀번호와 복구 코드를 설정하세요.');
    }
  }
} else {
  // Always scrub any lingering reversible live_view.token entry from secrets.enc.json
  try { vault.deleteSecret(state, 'live_view.token'); } catch {}
}
delete process.env.LIVE_VIEW_TOKEN;

// Auto-configure the mounted /backups directory as this container's own (local) backup location, path-only integrity
// mode, if no backup settings exist yet. Inside the container it is the local disk; nothing is added on top of it.
const backupMount = process.env.NAS_DEFAULT_BACKUP_MOUNT || '/backups';
if (fs.existsSync(backupMount) && !fs.existsSync(vault.backupSettingsPath(state))) {
  try {
    vault.saveBackupSettings(state, { local: { enabled: true, directory: backupMount }, extra: { enabled: false, directory: '' }, encryptArchive: false });
  } catch {}
}

const port = String(process.env.PORT || 47862);
Object.assign(process.env, {
  WORK_VERSION_AREA: area,
  WORK_VERSION_LIBRARY: library,
  NAS_CATALOG_DIR: catalog,
  AGENTS_HANDOFF_DIR: history,
  AGENTS_HANDOFF_PENDING: path.join(dataRoot, 'pending'),
  AGENTS_HANDOFF_LOG: path.join(history, 'handoff.jsonl'),
  AGENTS_STATE_DIR: state,
  AGENTS_DEFAULT_CWD: defaultProjectDir,
  LIVE_VIEW_HOST: process.env.LIVE_VIEW_HOST || '0.0.0.0',
  LIVE_VIEW_AUTH_MODE: 'hash',
  LIVE_VIEW_TOKEN_DIR: accessDir,
  CLUSTER_ROLE: 'nas-coordinator',
  CLUSTER_TOKEN: clusterToken,
  WORK_ALLOW_REMOTE: '1',
  PORT: port
});

const vSt = vault.vaultStatus(state);
const aSt = loginAuth.authStatus(state);
console.log(`[NAS Coordinator] data=${dataRoot} port=${port} vaultKeyId=${vSt.keyId} keys=${vSt.keys.join(',')} auth=scrypt(hasRecovery=${aSt.hasRecovery})`);
process.argv = [process.execPath, path.join(appRoot, 'src', 'server', 'live-view.js'), port, ...(central && process.env.LIVE_VIEW_HOST === '127.0.0.1' ? [] : ['--lan'])];
require(path.join(appRoot, 'src', 'server', 'live-view.js'));
