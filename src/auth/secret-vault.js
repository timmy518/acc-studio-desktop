'use strict';
// AES-256-GCM Secret Vault for AgentChat.
// - Master key (32 bytes CSPRNG) is stored OUTSIDE stateDir & git repos (`agentchat-secrets/master.key`, 0600 + Windows ACL).
// - Ciphertexts are stored in `<stateDir>/secrets.enc.json` with per-item 12-byte CSPRNG Nonce and AAD (`agentchat-vault:v1:<name>`).
// - Plaintext secrets are NEVER written to disk, settings JSON, logs, SQLite, or API responses.
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const VERSION = 1;
const ALGORITHM = 'AES-256-GCM';
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const VALID_NAME = /^[a-zA-Z0-9._-]{1,80}$/;

function masterKeyPath(stateDir) {
  const envPath = (process.env.AGENTCHAT_MASTER_KEY_FILE || '').trim();
  if (envPath) return path.resolve(envPath);
  const parent = path.dirname(path.resolve(stateDir));
  return path.join(parent, 'agentchat-secrets', 'master.key');
}

function vaultPath(stateDir) {
  const envPath = (process.env.AGENTCHAT_VAULT_FILE || '').trim();
  if (envPath) return path.resolve(envPath);
  return path.join(path.resolve(stateDir), 'secrets.enc.json');
}

function backupSettingsPath(stateDir) {
  return path.join(path.resolve(stateDir), 'backup-settings.json');
}

let windowsPrincipal;
function restrictPermissions(filePath, directory = false) {
  if (process.platform !== 'win32') return fs.chmodSync(filePath, directory ? 0o700 : 0o600);
  const system = path.join(process.env.SystemRoot, 'System32');
  const options = { windowsHide: true, timeout: 5000, stdio: 'ignore' };
  if (!windowsPrincipal) {
    // Use the process token, falling back to the well-known OWNER RIGHTS SID.
    windowsPrincipal = '*S-1-3-4';
    try {
      const user = execFileSync(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'],
        { ...options, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
      const sid = /,"(S-1-(?:\d+-)+\d+)"\s*$/i.exec(user);
      if (sid) windowsPrincipal = '*' + sid[1];
    } catch { /* use OWNER RIGHTS */ }
  }
  const grant = windowsPrincipal + (directory ? ':(OI)(CI)F' : ':M');
  execFileSync(path.join(system, 'icacls.exe'), [filePath, '/inheritance:r', '/grant:r', grant], options);
}

function initMasterKey(stateDir) {
  const mp = masterKeyPath(stateDir), parent = path.dirname(mp);
  const created = fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  // Never change permissions on an arbitrary existing parent supplied via --master-key.
  if (created || path.basename(parent).toLowerCase() === 'agentchat-secrets') {
    if (!fs.lstatSync(parent).isDirectory()) throw Error('Invalid master key directory');
    restrictPermissions(parent, true);
  }
  let fd;
  try { fd = fs.openSync(mp, 'wx', 0o600); }
  catch (e) {
    if (e.code !== 'EEXIST' || !fs.lstatSync(mp).isFile()) throw e;
    restrictPermissions(mp);
    return false;
  }
  try {
    // Set the ACL before the first key byte is written, including in custom directories.
    restrictPermissions(mp);
    fs.writeFileSync(fd, crypto.randomBytes(KEY_BYTES).toString('base64') + '\n');
  } catch (e) {
    fs.closeSync(fd);
    fs.unlinkSync(mp);
    throw e;
  }
  fs.closeSync(fd);
  return true;
}

function writeAtomic(filePath, data, restrict = false) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + crypto.randomUUID().slice(0, 8);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      if (restrict) restrictPermissions(tmp);
      fs.writeFileSync(fd, data);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* preserve the write error */ }
    throw e;
  }
}

function keyFingerprint(keyBuf) {
  return crypto.createHash('sha256').update(keyBuf).digest('hex').slice(0, 16);
}

function loadMasterKey(stateDir, createIfMissing = false) {
  const mp = masterKeyPath(stateDir);
  if (!fs.existsSync(mp)) {
    if (!createIfMissing) return null;
    initMasterKey(stateDir);
  }
  const rawText = fs.readFileSync(mp, 'utf8').trim();
  let key = Buffer.from(rawText, 'base64');
  if (key.length !== KEY_BYTES && /^[a-f0-9]{64}$/i.test(rawText)) {
    key = Buffer.from(rawText, 'hex');
  }
  if (key.length !== KEY_BYTES) {
    throw Error(T('마스터 키 파일 형식이 올바르지 않습니다(32바이트 필요).'));
  }
  return key;
}

function loadVaultDoc(stateDir) {
  const vp = vaultPath(stateDir);
  if (!fs.existsSync(vp)) return { version: VERSION, algorithm: ALGORITHM, key_id: null, secrets: {} };
  const doc = JSON.parse(fs.readFileSync(vp, 'utf8'));
  if (!doc || typeof doc !== 'object' || doc.version !== VERSION || typeof doc.secrets !== 'object') {
    throw Error(T('암호 금고 파일 형식이 손상되었습니다.'));
  }
  return doc;
}

function setSecret(stateDir, name, plaintext) {
  if (!VALID_NAME.test(String(name || ''))) throw Error(T('잘못된 금고 항목 이름입니다.'));
  if (typeof plaintext !== 'string' || !plaintext.length) throw Error(T('저장할 비밀값을 입력하세요.'));
  const key = loadMasterKey(stateDir, true);
  const keyId = keyFingerprint(key);
  const doc = loadVaultDoc(stateDir);
  if (doc.key_id && doc.key_id !== keyId && Object.keys(doc.secrets || {}).length > 0) {
    throw Error(T('현재 마스터 키가 기존 암호 금고의 키 ID와 일치하지 않습니다.'));
  }
  const nonce = crypto.randomBytes(NONCE_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(`agentchat-vault:v${VERSION}:${name}`, 'utf8'));
  const enc = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  doc.version = VERSION;
  doc.algorithm = ALGORITHM;
  doc.key_id = keyId;
  doc.updated_at = new Date().toISOString();
  doc.secrets[name] = {
    nonce: nonce.toString('base64'),
    tag: tag.toString('base64'),
    ct: enc.toString('base64'),
    updated_at: doc.updated_at
  };
  writeAtomic(vaultPath(stateDir), JSON.stringify(doc, null, 2) + '\n', true);
  return { ok: true, name, keyId, updatedAt: doc.updated_at };
}

function getSecret(stateDir, name) {
  if (!VALID_NAME.test(String(name || ''))) return null;
  const vp = vaultPath(stateDir);
  if (!fs.existsSync(vp)) return null;
  const doc = loadVaultDoc(stateDir);
  const item = doc.secrets && doc.secrets[name];
  if (!item) return null;
  const key = loadMasterKey(stateDir, false);
  if (!key) throw Error(T('암호 금고 마스터 키 파일을 찾을 수 없습니다.'));
  try {
    const nonce = Buffer.from(item.nonce, 'base64');
    const tag = Buffer.from(item.tag, 'base64');
    const ct = Buffer.from(item.ct, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from(`agentchat-vault:v${VERSION}:${name}`, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    throw Error(T`금고 항목(${name}) 복호화에 실패했습니다(마스터 키 불일치 또는 파일 변조).`);
  }
}

function deleteSecret(stateDir, name) {
  if (!VALID_NAME.test(String(name || ''))) return { ok: false, removed: false };
  const vp = vaultPath(stateDir);
  if (!fs.existsSync(vp)) return { ok: true, removed: false };
  const doc = loadVaultDoc(stateDir);
  const existed = Object.prototype.hasOwnProperty.call(doc.secrets || {}, name);
  if (existed) {
    delete doc.secrets[name];
    doc.updated_at = new Date().toISOString();
    writeAtomic(vp, JSON.stringify(doc, null, 2) + '\n', true);
  }
  return { ok: true, removed: existed };
}

function vaultStatus(stateDir) {
  const mp = masterKeyPath(stateDir);
  const vp = vaultPath(stateDir);
  const hasMasterKey = fs.existsSync(mp);
  const vaultExists = fs.existsSync(vp);
  let keyId = null, keys = [], updatedAt = null, error = null;
  try {
    if (hasMasterKey) keyId = keyFingerprint(loadMasterKey(stateDir, false));
    if (vaultExists) {
      const doc = loadVaultDoc(stateDir);
      keys = Object.keys(doc.secrets || {}).sort();
      updatedAt = doc.updated_at || null;
      if (doc.key_id && keyId && doc.key_id !== keyId) {
        error = T('마스터 키 ID와 금고 파일의 키 ID가 다릅니다.');
      }
    }
  } catch (e) {
    error = e.message;
  }
  return {
    ok: !error,
    algorithm: ALGORITHM,
    version: VERSION,
    hasMasterKey,
    vaultExists,
    keyId,
    keys,
    updatedAt,
    error
  };
}

// Backup retention (backup-incremental.js): the newest `recent` points, plus the newest point of each of the last
// `dailyDays` days, a complete archive every `fullEveryDays` days (0 = none) and the newest `fullKeep` of those.
const RETENTION_DEFAULTS = Object.freeze({ recent: 20, dailyDays: 30, fullEveryDays: 7, fullKeep: 4 });
const RETENTION_LIMITS = Object.freeze({ recent: [1, 1000], dailyDays: [0, 3650], fullEveryDays: [0, 365], fullKeep: [1, 100] });
const RETENTION_NAMES = { recent: '최근 시점 개수', dailyDays: '하루 1개씩 남길 날 수', fullEveryDays: '전체 백업 주기(일)', fullKeep: '전체 백업 개수' };
function normalizeRetention(input, base = RETENTION_DEFAULTS, strict = false) {
  const out = { ...RETENTION_DEFAULTS, ...base };
  for (const [k, [lo, hi]] of Object.entries(RETENTION_LIMITS)) {
    const v = input && input[k];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) {
      if (strict) throw Error(T`${T(RETENTION_NAMES[k])}은(는) ${lo}~${hi} 사이의 정수로 입력하세요.`);
      continue;
    }
    out[k] = n;
  }
  return out;
}

// Non-secret backup settings stored in backup-settings.json; ANY passwords go ONLY to encrypted secrets.enc.json!
// Two locations: `local` (this PC; on by default, an empty folder means the default next to the program's data) and
// `extra` (a NAS share or another disk, added by the user). The first layout of this file had one `directory`, which
// was the NAS share: it is read as `extra`, with `local` on.
function loadBackupSettings(stateDir) {
  const file = backupSettingsPath(stateDir);
  const str = v => (typeof v === 'string' ? v.trim() : '');
  const cfg = {
    version: 2, local: { enabled: true, directory: '' }, extra: { enabled: false, directory: '' },
    retention: { ...RETENTION_DEFAULTS }, encryptArchive: false, nasUsername: '', updatedAt: null, saved: false
  };
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed.local || parsed.extra || parsed.version === 2) {
        const local = parsed.local || {}, extra = parsed.extra || {};
        cfg.local = { enabled: local.enabled !== false, directory: str(local.directory) };
        cfg.extra = { directory: str(extra.directory), enabled: extra.enabled !== false && !!str(extra.directory) };
      } else {
        cfg.extra = { directory: str(parsed.directory), enabled: parsed.enabled !== false && !!str(parsed.directory) };
      }
      cfg.retention = normalizeRetention(parsed.retention);
      cfg.encryptArchive = parsed.encryptArchive === true;
      cfg.nasUsername = str(parsed.nasUsername).slice(0, 120);
      cfg.updatedAt = parsed.updatedAt || null;
      cfg.saved = true;
    } catch {}
  }
  const st = vaultStatus(stateDir);
  const hasPassphrase = st.keys.includes('backup.passphrase');
  const hasNasPassword = st.keys.includes('nas.password');
  // `directory` and `enabled` keep the first layout's meaning for older callers: the added location, and "backing up at all".
  return { ...cfg, directory: cfg.extra.directory, enabled: cfg.local.enabled || cfg.extra.enabled, hasPassphrase, hasNasPassword, vaultKeyId: st.keyId, vaultOk: st.ok };
}

function saveBackupSettings(stateDir, input = {}) {
  const current = loadBackupSettings(stateDir);
  const absolute = (value, label) => {
    const dir = String(value || '').trim();
    if (dir && !path.isAbsolute(dir)) throw Error(T`${T(label)} 경로는 절대 경로여야 합니다 (예: D:\\agentchat-backups 또는 \\\\NAS\\share\\backups).`);
    return dir;
  };
  const local = { ...current.local }, extra = { ...current.extra };
  if (input.local && typeof input.local === 'object') {
    if (input.local.directory !== undefined) local.directory = absolute(input.local.directory, '이 PC 백업 폴더');
    if (input.local.enabled !== undefined) local.enabled = Boolean(input.local.enabled);
  }
  if (input.extra && typeof input.extra === 'object') {
    if (input.extra.directory !== undefined) {
      extra.directory = absolute(input.extra.directory, '추가 백업 위치');
      if (input.extra.enabled === undefined) extra.enabled = !!extra.directory;
    }
    if (input.extra.enabled !== undefined) extra.enabled = Boolean(input.extra.enabled);
  }
  // The first layout's fields: `directory` is the added location; `enabled` alone switches automatic backup on or off.
  if (input.directory !== undefined) {
    extra.directory = absolute(input.directory, '추가 백업 위치');
    extra.enabled = input.enabled !== undefined ? Boolean(input.enabled) : !!extra.directory;
  } else if (input.enabled !== undefined && !input.local && !input.extra) {
    local.enabled = Boolean(input.enabled);
    extra.enabled = Boolean(input.enabled) && !!extra.directory;
  }
  extra.enabled = extra.enabled && !!extra.directory;
  const retention = input.retention !== undefined ? normalizeRetention(input.retention, current.retention, true) : current.retention;
  const nasUsername = input.nasUsername !== undefined ? String(input.nasUsername || '').trim().slice(0, 120) : current.nasUsername;

  // Store or clear secrets ONLY in AES-256-GCM encrypted vault (NEVER in backup-settings.json!)
  if (input.clearPassphrase === true) {
    deleteSecret(stateDir, 'backup.passphrase');
  } else if (typeof input.backupPassphrase === 'string' && input.backupPassphrase.length > 0) {
    if (input.backupPassphrase.length < 8) throw Error(T('백업 파일 암호는 8자 이상으로 입력하세요.'));
    setSecret(stateDir, 'backup.passphrase', input.backupPassphrase);
  }
  if (input.clearNasPassword === true) {
    deleteSecret(stateDir, 'nas.password');
  } else if (typeof input.nasPassword === 'string' && input.nasPassword.length > 0) {
    setSecret(stateDir, 'nas.password', input.nasPassword);
  }

  const afterVault = vaultStatus(stateDir);
  const hasPass = afterVault.keys.includes('backup.passphrase');
  // Encryption follows an explicit choice; a newly stored passphrase turns it on, a cleared one off; otherwise it stays.
  const encryptArchive = input.encryptArchive !== undefined ? Boolean(input.encryptArchive) :
    (typeof input.backupPassphrase === 'string' && input.backupPassphrase.length > 0) ? true :
    input.clearPassphrase === true ? false : (current.saved ? current.encryptArchive : hasPass);
  if (encryptArchive && !hasPass) {
    throw Error(T('백업 파일 암호화를 켜려면 백업 암호를 8자 이상 입력해 암호 금고에 저장하세요.'));
  }

  const plainDoc = {
    version: 2,
    local,
    extra,
    retention,
    encryptArchive,
    nasUsername,
    updatedAt: new Date().toISOString()
  };
  writeAtomic(backupSettingsPath(stateDir), JSON.stringify(plainDoc, null, 2) + '\n', false);
  return loadBackupSettings(stateDir);
}

// A recovered journal uses the same separately retained master key as its source.
function fileJournalKey(stateDir, create) {
  const key = loadMasterKey(stateDir, create);
  if (!key) throw Error(T('파일 이력을 복원하려면 기존 마스터 키가 필요합니다'));
  return Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), 'agentchat/file-journal/v1', 32));
}

module.exports = {
  fileJournalKey,
  masterKeyPath,
  initMasterKey,
  vaultPath,
  backupSettingsPath,
  setSecret,
  getSecret,
  deleteSecret,
  vaultStatus,
  loadBackupSettings,
  saveBackupSettings,
  normalizeRetention,
  RETENTION_DEFAULTS
};
