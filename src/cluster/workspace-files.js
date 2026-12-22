'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { T } = require('../server/i18n');
const { sensitive } = require('../versions/version-inputs');

const bytes = 512 * 1024;
const digest = s => crypto.createHash('sha256').update(s).digest('hex');
const safeHash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const reserved = /^(?:\.git|\.jj|\.svn|\.hg|\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.pypirc|node_modules|\.acc-stage|\.acc-private|agentchat-secrets|master\.key|.*\.(?:pem|key|p12|pfx)|secrets\.enc\.json|option-a\.local\.json|\.agentchat-project\.json|work-context\.json|\.DS_Store)$/i;
const hidden = part => reserved.test(part) || sensitive(part) ||
  /^(?:\.codex|\.gemini|\.claude|\.kube|\.docker|\.netrc|\.config|handoff|login-auth\.json|webchat-logins\.json|password\.txt|\.dolt)$/i.test(part);
const excluded = (name, rules = []) => rules.some(key => key.includes('/') ? name === key || name.startsWith(key + '/') : name.split('/').includes(key));
const windowsName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function relative(name) {
  if (typeof name !== 'string' || !name || /[\\:\x00-\x1f<>"|?*]/.test(name) ||
    name.split('/').some(p => !p || p === '.' || /[. ]$/.test(p) || hidden(p) || windowsName.test(p))) {
    throw Error(T('허용되지 않은 작업 파일 경로입니다.'));
  }
  return name;
}

// Two aliases can address the same local directory, or a parent and
// its subproject. Report the aliases alone, never the user's PC paths.
function overlappingBindings(bindings = {}) {
  const rows = Object.entries(bindings).map(([alias, dir]) => {
    const full = path.resolve(dir);
    return [alias, process.platform === 'win32' ? full.toLowerCase() : full];
  });
  const overlap = [];
  for (let i = 0; i < rows.length; i++) {
    const [a, x] = rows[i];
    for (let j = i + 1; j < rows.length; j++) {
      const [b, y] = rows[j];
      if (x === y || x.startsWith(y + path.sep) || y.startsWith(x + path.sep) ||
          x === path.parse(y).root || y === path.parse(x).root) overlap.push([a, b]);
    }
  }
  return overlap;
}

function selected(name, include = []) {
  return !include.length || include.some(dir => name === dir || name.startsWith(dir + '/'));
}

function safeFile(root, name) {
  const parts = relative(name).split('/');
  let here = root;
  for (const [index, entry] of parts.entries()) {
    here = path.join(here, entry);
    const st = fs.lstatSync(here, { throwIfNoEntry: false });
    if (st && (st.isSymbolicLink() || (index + 1 < parts.length ? !st.isDirectory() : !st.isFile() || st.nlink > 1)))
      throw Error(T('링크와 특수 파일은 동기화할 수 없습니다.'));
  }
  return here;
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function freeSpace(dir, needed) {
  const stats = fs.statfsSync(dir);
  if (stats.bavail * stats.bsize < needed) throw Error(T('작업 사본을 저장할 공간이 부족합니다.'));
}

async function inventory(dir, policy = {}, skipped = () => {}, sizesOnly = false) {
  const files = [], names = new Set();
  async function walk(parent) {
    const list = await fs.promises.readdir(path.join(dir, parent), { withFileTypes: true });
    for (const e of list) {
      const name = parent ? parent + '/' + e.name : e.name;
      if (hidden(e.name) || excluded(name, policy.exclude)) { skipped(name); continue; }
      if (!selected(name, policy.include) && !policy.include?.some(f => f.startsWith(name + '/'))) { skipped(name); continue; }
      relative(name);
      const key = name.normalize('NFC').toLowerCase();
      if (names.has(key)) throw Error(T('대소문자만 다른 작업 파일 이름이 있습니다.'));
      names.add(key);
      const file = path.join(dir, name);
      if (e.isSymbolicLink()) throw Error(T('링크와 특수 파일은 동기화할 수 없습니다.'));
      if (e.isDirectory()) { await walk(name); continue; }
      if (!e.isFile()) continue;
      const st = await fs.promises.lstat(file);
      if (st.nlink !== 1 || st.isSymbolicLink()) throw Error(T('링크와 특수 파일은 동기화할 수 없습니다.'));
      files.push({ name, hash: sizesOnly ? null : await hashFile(file), size: st.size, executable: !!(st.mode & 0o111) });
    }
  }
  await walk('');
  return files.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
}

async function readChunk(file, offset, limit = bytes) {
  const f = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.min(bytes, limit));
    const { bytesRead } = await f.read(buf, 0, buf.length, offset);
    return buf.subarray(0, bytesRead);
  } finally { await f.close(); }
}

module.exports = { overlappingBindings, bytes, digest, safeHash, selected, excluded, relative, safeFile, hashFile, freeSpace, inventory, readChunk };
