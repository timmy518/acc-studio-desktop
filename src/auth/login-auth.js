'use strict';
// One-way scrypt authentication & one-time recovery code store for AgentChat web login.
// Plaintext passwords and recovery codes are NEVER written to disk, logs, or API status responses.
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const crypto = require('node:crypto');
const vault = require('./secret-vault');

const VERSION = 1;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 32 };
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (no 0/O/1/I ambiguity)
const MIN_PASSWORD_LEN = 6;
const MAX_PASSWORD_LEN = 256;

function authFilePath(stateDir) {
  return path.join(path.resolve(stateDir), 'login-auth.json');
}

function writeAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + crypto.randomUUID().slice(0, 8);
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try { if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600); } catch {}
}

function hashSecret(plain) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(Buffer.from(String(plain), 'utf8'), salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p
  });
  return {
    salt: salt.toString('base64'),
    hash: derived.toString('base64'),
    params: { ...SCRYPT_PARAMS }
  };
}

function verifySecret(plain, record) {
  if (!record || typeof record.salt !== 'string' || typeof record.hash !== 'string') return false;
  try {
    const salt = Buffer.from(record.salt, 'base64');
    const expected = Buffer.from(record.hash, 'base64');
    const { N, r, p, keylen = expected.length } = record.params ?? SCRYPT_PARAMS;
    if (!Number.isInteger(N) || N < 1024 || N > 1048576 || (N & (N - 1)) !== 0 ||
        !Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16 ||
        keylen !== expected.length || keylen !== SCRYPT_PARAMS.keylen) return false;
    const derived = crypto.scryptSync(Buffer.from(String(plain), 'utf8'), salt, keylen, {
      N, r, p, maxmem: 256 * 1024 * 1024
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function generateRecoveryCode() {
  const bytes = crypto.randomBytes(16);
  let raw = '';
  for (let i = 0; i < 16; i++) raw += RECOVERY_ALPHABET[bytes[i] & 31];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizePassword(pw) {
  const s = String(pw || '').trim();
  if (s.length < MIN_PASSWORD_LEN) throw Error(T`비밀번호는 ${MIN_PASSWORD_LEN}자 이상으로 입력하세요.`);
  if (s.length > MAX_PASSWORD_LEN) throw Error(T`비밀번호는 ${MAX_PASSWORD_LEN}자 이하로 입력하세요.`);
  return s;
}

function loadDoc(stateDir) {
  const file = authFilePath(stateDir);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

function authMtime(stateDir) {
  try { return fs.statSync(authFilePath(stateDir)).mtimeMs; } catch { return 0; }
}

function authStatus(stateDir) {
  const file = authFilePath(stateDir);
  const doc = loadDoc(stateDir);
  return {
    exists: !!doc,
    algorithm: 'scrypt',
    hasPassword: !!(doc && doc.password && doc.password.hash),
    hasRecovery: !!(doc && doc.recovery && doc.recovery.hash),
    updatedAt: doc && doc.password ? doc.password.updatedAt || null : null,
    recoveryCreatedAt: doc && doc.recovery ? doc.recovery.createdAt || null : null,
    file
  };
}

function setPassword(stateDir, newPassword, options = {}) {
  const clean = normalizePassword(newPassword);
  const existing = loadDoc(stateDir) || { version: VERSION, algorithm: 'scrypt' };
  const now = new Date().toISOString();
  const pwRec = hashSecret(clean);
  existing.version = VERSION;
  existing.algorithm = 'scrypt';
  existing.password = { ...pwRec, updatedAt: now };

  let recoveryCode = null;
  const shouldGenerateRecovery = options.generateRecovery === true || (options.ensureRecovery === true && !(existing.recovery && existing.recovery.hash));
  if (shouldGenerateRecovery) {
    recoveryCode = generateRecoveryCode();
    const recRec = hashSecret(normalizeRecoveryCode(recoveryCode));
    existing.recovery = { ...recRec, createdAt: now };
  }

  writeAtomic(authFilePath(stateDir), JSON.stringify(existing, null, 2) + '\n');

  // Scrub legacy reversible live_view.token from secrets.enc.json if present (does not require master.key)
  if (options.scrubLegacyVault !== false) {
    try { vault.deleteSecret(stateDir, 'live_view.token'); } catch {}
  }

  return {
    ok: true,
    updatedAt: now,
    hasRecovery: !!(existing.recovery && existing.recovery.hash),
    recoveryCode
  };
}

function rotateRecoveryCode(stateDir) {
  const existing = loadDoc(stateDir);
  if (!existing || !existing.password || !existing.password.hash) {
    throw Error(T('먼저 접속 비밀번호를 설정하세요.'));
  }
  const now = new Date().toISOString();
  const recoveryCode = generateRecoveryCode();
  const recRec = hashSecret(normalizeRecoveryCode(recoveryCode));
  existing.recovery = { ...recRec, createdAt: now };
  writeAtomic(authFilePath(stateDir), JSON.stringify(existing, null, 2) + '\n');
  return { ok: true, recoveryCode, createdAt: now };
}

function verifyPassword(stateDir, candidate) {
  const doc = loadDoc(stateDir);
  if (!doc || !doc.password) return false;
  const clean = String(candidate || '').trim();
  if (!clean) return false;
  return verifySecret(clean, doc.password);
}

function recoverWithCode(stateDir, recoveryCode, newPassword) {
  const cleanPw = normalizePassword(newPassword);
  const doc = loadDoc(stateDir);
  if (!doc || !doc.recovery || !doc.recovery.hash) {
    throw Error(T('등록된 복구 코드가 없습니다. DSM 터미널 또는 PC에서 비밀번호를 재설정하세요.'));
  }
  const normCode = normalizeRecoveryCode(recoveryCode);
  if (normCode.length < 12) {
    throw Error(T('복구 코드 형식이 올바르지 않습니다.'));
  }
  if (!verifySecret(normCode, doc.recovery)) {
    return { ok: false, error: T('복구 코드가 일치하지 않습니다.') };
  }
  const now = new Date().toISOString();
  const nextRecovery = generateRecoveryCode();
  doc.password = { ...hashSecret(cleanPw), updatedAt: now };
  doc.recovery = { ...hashSecret(normalizeRecoveryCode(nextRecovery)), createdAt: now };
  writeAtomic(authFilePath(stateDir), JSON.stringify(doc, null, 2) + '\n');
  try { vault.deleteSecret(stateDir, 'live_view.token'); } catch {}
  return { ok: true, updatedAt: now, newRecoveryCode: nextRecovery };
}

module.exports = {
  authFilePath,
  authMtime,
  authStatus,
  setPassword,
  rotateRecoveryCode,
  verifyPassword,
  recoverWithCode,
  generateRecoveryCode,
  normalizeRecoveryCode,
  MIN_PASSWORD_LEN
};
