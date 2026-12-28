'use strict';

// The caller owns the object store. Both synchronous tools and server workers
// use this exact traversal, including its order, limits and path exclusions.
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const { versionGit } = require('./version-git');
const { sensitive } = require('./version-inputs');
const { privateFile, secretDir } = require('./file-journal');
const objects = require('../studio/core/studio-objects');
const privateName = name => sensitive(name) || secretDir.test(name) || privateFile.test(name);
const ignore = new Set(['.git', '.jj', '.dolt', 'node_modules', '.venv', 'venv', '__pycache__', '.ssh', '.aws', '.gnupg', '.gradle', '.next', 'dist', 'build', 'target']);
const MAX_FILE_BYTES = Number(process.env.WORK_MAX_FILE_BYTES) || 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = Number(process.env.WORK_MAX_TOTAL_BYTES) || 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES = Number(process.env.WORK_MAX_ENTRIES) || 50000;
const FULL_MODE_MAX_FILES = 3000;
const FULL_MODE_MAX_BYTES = 100 * 1024 * 1024;
const normDir = p => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (root, file) => { const rel = path.relative(root, file); return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
const nativeReal = p => {
  const abs = path.resolve(p);
  try { return fs.realpathSync.native(abs); } catch {}
  try { return path.join(fs.realpathSync.native(path.dirname(abs)), path.basename(abs)); } catch {}
  return abs;
};

function snapshotFilter(store, root) {
  // By default the server creates branch copies under handoff/state/projects.
  // Only a recorded copy can use that parent. Keep exclusions inside the copy.
  const copy = store.isVerifiedCopy(root);
  const realState = nativeReal(store.state);
  const excluded = [store.state, ...(store.autoExcludes || [])].filter(Boolean).map(nativeReal)
    .filter(dir => !copy || !inside(dir, realState));
  const realRoot = nativeReal(root);
  const privateRoot = realRoot.split(path.sep).some(p => secretDir.test(p) && !(copy && /^handoff$/i.test(p)));
  // Resolve once per candidate even when there are many excluded locations.
  const unique = [...new Set(excluded)];
  return (full, parts) => {
    if (privateRoot || parts.some(privateName)) return true;
    if (!unique.length) return false;
    const actual = nativeReal(full);
    return unique.some(dir => inside(dir, actual));
  };
}

// Check from the root down, before resolving a file through any of its parents.
// Missing directories are legitimate for a newly created file.
function safeParents(file, root = path.parse(file).root) {
  let dir = root;
  for (const part of path.relative(root, file).split(path.sep).slice(0, -1)) {
    dir = path.join(dir, part);
    try {
      const st = fs.lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
    } catch (e) { return e.code === 'ENOENT'; }
  }
  return true;
}
// No timestamp-only hits. Recheck recent files, file identity, metadata changes
// (including a backdated write), path safety and the listing on every scan.
// Also refresh periodically on filesystems with coarse metadata.
const CACHE_LIMIT = 50000;
const CACHE_FOLDERS = 24;
const RECHECK_MS = 5 * 60_000;
function sameFile(a, b) {
  return a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs &&
    a.ino === b.ino && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs;
}

function fileIndex(store, real, incremental) {
  const at = Date.now(), folder = normDir(real), next = new Map();
  const previous = incremental && store._snapCache.get(folder);
  const cutoff = BigInt(at - 2000) * 1000000n;
  function read(rel, full, stat) {
    const old = previous && previous.get(rel);
    if (old && old.checked <= at && at - old.checked < RECHECK_MS &&
        stat.ino !== 0n && stat.mtimeNs < cutoff && sameFile(old, stat)) {
      next.set(rel, old);
      return old.key;
    }
    const sizeOnDisk = Number(stat.size);
    const key = store.writer ? store.writer.write(full, sizeOnDisk) : objects.putFile(store.db, full, sizeOnDisk);
    const end = fs.lstatSync(full, { bigint: true });
    if (!end.isFile() || !sameFile(end, stat)) return null;
    const { size, dev, ino, mtimeNs, ctimeNs, birthtimeNs } = stat;
    next.set(rel, { key, checked: at, size, dev, ino, mtimeNs, ctimeNs, birthtimeNs });
    return key;
  }
  function publish() {
    const cache = store._snapCache;
    cache.delete(folder);
    if (next.size > CACHE_LIMIT || store.db.isTransaction) return;
    cache.set(folder, next);
    let total = 0;
    for (const rows of cache.values()) total += rows.size;
    for (const [dir, rows] of cache) {
      if (total <= CACHE_LIMIT && cache.size <= CACHE_FOLDERS) break;
      cache.delete(dir);
      total -= rows.size;
    }
  }
  return { read, publish };
}

class SnapshotTree {
  isVerifiedCopy(dir) {
    if (!dir || !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
    const realDir = nativeReal(dir), realArea = nativeReal(this.area), realState = nativeReal(this.state);
    if (normDir(path.dirname(realDir)) !== normDir(realArea) || !inside(realState, realArea)) return false;
    const base = path.basename(realDir);
    if (normDir(path.basename(dir)) !== normDir(base)) return false;
    const stored = path.join(this.area, base);
    return !!this.db.prepare(`SELECT 1 FROM studio_checkouts c JOIN studio_tasks t ON t.id=c.task AND t.folder=c.folder WHERE c.folder=? OR c.folder=?
      UNION ALL SELECT 1 FROM forks f JOIN spaces s ON s.folder=f.folder WHERE f.folder=? OR f.folder=?`).get(realDir, stored, realDir, stored);
  }
  snapshotGit(folder, incremental = true) {
    const real = fs.realpathSync(folder);
    if (!fs.existsSync(path.join(real, '.git'))) return null;
    const res = versionGit(real, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      timeout: 10000, maxBuffer: 32 * 1024 * 1024,
    });
    if (res.status !== 0 || !res.stdout) return null;
    const list = res.stdout.toString('utf8').split('\0').filter(Boolean);
    const files = Object.create(null), dirSet = new Set(), skipped = [];
    let bytes = 0, count = 0;
    const index = fileIndex(this, real, incremental);
    const excluded = snapshotFilter(this, real);
    for (const rawRel of list) {
      const rel = rawRel.split('\\').join('/');
      const parts = rel.split('/');
      if (parts.some(p => ignore.has(p))) continue;
      if (++count > MAX_ENTRIES) throw Error(T`작업 폴더 항목 한도(${MAX_ENTRIES}) 초과`);
      const full = path.join(real, ...parts);
      if (parts.includes('..') || !inside(real, full) || excluded(full, parts) || !safeParents(full, real)) { skipped.push(rel); continue; }
      let stat;
      try { stat = fs.lstatSync(full, { bigint: true }); } catch { continue; }
      if (stat.isSymbolicLink() || !stat.isFile()) { if (stat.isSymbolicLink()) skipped.push(rel); continue; }
      const size = Number(stat.size);
      if (size > MAX_FILE_BYTES || bytes + size > MAX_TOTAL_BYTES) { skipped.push(rel); continue; }
      let key;
      try { key = index.read(rel, full, stat); } catch { skipped.push(rel); continue; }
      if (!key) { skipped.push(rel); continue; }
      files[rel] = key; bytes += size;
      for (let i = 1; i < parts.length; i++) dirSet.add(parts.slice(0, i).join('/'));
    }
    index.publish();
    return { files, dirs: [...dirSet].sort(), skipped };
  }
  snapshotProject(folder, incremental = true) {
    const real = fs.realpathSync(folder);
    if (fs.existsSync(path.join(real, '.git'))) {
      const gitSnap = this.snapshotGit(real, incremental);
      if (gitSnap) return gitSnap;
    }
    return this.snapshot(real, incremental);
  }
  snapshot(folder, incremental = false) {
    const real = fs.realpathSync(folder);
    if (fs.existsSync(path.join(real, '.git')) && fs.existsSync(path.join(real, '.gitignore'))) {
      const gitSnap = this.snapshotGit(real, incremental);
      if (gitSnap) return gitSnap;
    }
    const files=Object.create(null), dirs=[], skipped=[]; let bytes=0, count=0;
    const index = fileIndex(this, real, incremental);
    const excluded = snapshotFilter(this, real);
    const visit = (dir) => {
      for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
        const full=path.join(dir,entry.name), rel=path.relative(real,full).split(path.sep).join('/');
        if(ignore.has(entry.name)) continue;
        if(++count>MAX_ENTRIES) throw Error(T`작업 폴더 항목 한도(${MAX_ENTRIES}) 초과`);
        if(entry.isSymbolicLink() || excluded(full, [entry.name])) {skipped.push(rel);continue;}
        if(entry.isDirectory()) {dirs.push(rel);visit(full);continue;}
        if(!entry.isFile()) {skipped.push(rel);continue;}
        const stat = fs.lstatSync(full, { bigint: true });
        const size = Number(stat.size);
        if (!stat.isFile() || size > MAX_FILE_BYTES || bytes + size > MAX_TOTAL_BYTES) { skipped.push(rel); continue; }
        const key = index.read(rel, full, stat);
        if (!key) { skipped.push(rel); continue; }
        files[rel] = key; bytes += size;
      }
    };
    visit(real);
    index.publish();
    return {files,dirs,skipped};
  }
  snapshotIncremental(folder) { return this.snapshot(folder, true); }
  assessFolderScale(folder) {
    const real = fs.realpathSync(folder);
    if (fs.existsSync(path.join(real, '.git'))) {
      const res = versionGit(real, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        timeout: 6000, maxBuffer: 32 * 1024 * 1024,
      });
      if (res.status === 0 && res.stdout) {
        const count = res.stdout.toString('utf8').split('\0').filter(Boolean).length;
        return { trackMode: count > 1500 ? 'touched' : 'full', isGit: true, files: count };
      }
      return { trackMode: 'full', isGit: true };
    }
    let files = 0, bytes = 0, over = false;
    const visit = dir => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ignore.has(e.name) || e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { visit(full); if (over) return; }
        else if (e.isFile()) {
          files++;
          try { bytes += fs.statSync(full).size; } catch {}
          if (files > FULL_MODE_MAX_FILES || bytes > FULL_MODE_MAX_BYTES) { over = true; return; }
        }
      }
    };
    try { visit(real); } catch { over = true; }
    return { trackMode: over ? 'touched' : 'full', isGit: false, files, bytes };
  }
}

module.exports = {
  SnapshotTree, snapshotFilter, nativeReal, safeParents, privateName, ignore, MAX_FILE_BYTES,
};
