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
const { runWalk, resolvePath } = require('./snapshot-io');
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

function pathPolicy(store, root) {
  // By default the server creates branch copies under handoff/state/projects.
  // Only a recorded copy can use that parent. Keep exclusions inside the copy.
  const copy = store.isVerifiedCopy(root);
  const realState = nativeReal(store.state);
  const excluded = [realState, ...(store.autoExcludes || []).filter(Boolean).map(nativeReal)]
    .filter(dir => !copy || !inside(dir, realState));
  const realRoot = nativeReal(root);
  const privateRoot = realRoot.split(path.sep).some(p => secretDir.test(p) && !(copy && /^handoff$/i.test(p)));
  // Resolve once per candidate even when there are many excluded locations.
  const unique = [...new Set(excluded)];
  return {
    private: parts => privateRoot || parts.some(privateName),
    resolve: unique.length > 0,
    excluded: actual => !inside(realRoot, actual) || unique.some(dir => inside(dir, actual)),
  };
}

function snapshotFilter(store, root) {
  const policy = pathPolicy(store, root);
  return (full, parts) => policy.private(parts) || (policy.resolve && policy.excluded(nativeReal(full)));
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
// This only limits reusable identities. Always walk and capture every file
// allowed by the original traversal and storage limits.
const budget = require('../server/resource-budget');
const cacheLimits = {
  tight: { files: 4096, folders: 2 },
  low: { files: 16384, folders: 6 },
  normal: { files: 50000, folders: 24 },
};
const RECHECK_MS = 5 * 60_000;
function sameFile(a, b) {
  return a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs &&
    a.ino === b.ino && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs;
}

function fileIndex(store, real, incremental) {
  const at = Date.now(), folder = normDir(real), next = new Map();
  const { level, readLanes } = budget.resourceBudget();
  const limits = cacheLimits[readLanes === 1 ? 'tight' : level === 'low' ? 'low' : 'normal'];
  const previous = incremental && store._snapCache.get(folder);
  let hits = 0;
  const cutoff = BigInt(at - 2000) * 1000000n;
  function read(rel, full, stat, checkParent) {
    const old = previous && previous.get(rel);
    if (old && old.checked <= at && at - old.checked < RECHECK_MS &&
        stat.ino !== 0n && stat.mtimeNs < cutoff && sameFile(old, stat)) {
      hits++;
      if (next.size < limits.files) next.set(rel, old);
      return old.key;
    }
    if (checkParent && !checkParent()) throw Error('Folder changed during capture');
    const sizeOnDisk = Number(stat.size);
    const key = store.writer ? store.writer.write(full, sizeOnDisk) : objects.putFile(store.db, full, sizeOnDisk);
    const end = fs.lstatSync(full, { bigint: true });
    if (!end.isFile() || !sameFile(end, stat)) return null;
    const { size, dev, ino, mtimeNs, ctimeNs, birthtimeNs } = stat;
    if (next.size < limits.files) next.set(rel, { key, checked: at, size, dev, ino, mtimeNs, ctimeNs, birthtimeNs });
    return key;
  }
  function publish() {
    const cache = store._snapCache;
    cache.delete(folder);
    if (store.db.isTransaction) return;
    cache.set(folder, next);
    let total = 0;
    for (const rows of cache.values()) total += rows.size;
    for (const [dir, rows] of cache) {
      if (total <= limits.files && cache.size <= limits.folders) break;
      cache.delete(dir);
      total -= rows.size;
    }
  }
  return { read, publish, get hits() { return hits; } };
}

// Keep directory descent and writes in listing order. Only canonical lookups
// for neighbouring files may overlap in a worker. No database transaction is
// held while waiting, and the synchronous entry points never supply a window.
function* scanFiles(store, real, incremental, git, io) {
  const files = Object.create(null), dirs = [], dirSet = new Set(), skipped = [];
  const index = fileIndex(store, real, incremental);
  const policy = pathPolicy(store, real);
  let bytes = 0, count = 0;

  function capture({ rel, full, parts }, checkParent) {
    let stat;
    try { stat = io ? io.leafStat(full) : fs.lstatSync(full, { bigint: true }); }
    catch (error) { if (git) return; throw error; }
    if (!stat.isFile()) {
      if (!git || stat.isSymbolicLink()) skipped.push(rel);
      return;
    }
    const size = Number(stat.size);
    if (size > MAX_FILE_BYTES || bytes + size > MAX_TOTAL_BYTES) { skipped.push(rel); return; }
    let key;
    try { key = index.read(rel, full, stat, checkParent); }
    catch (error) { if (!git) throw error; }
    if (!key) { skipped.push(rel); return; }
    files[rel] = key;
    bytes += size;
    if (git) for (let i = 1; i < parts.length; i++) dirSet.add(parts.slice(0, i).join('/'));
  }

  function* visit(dir, prefix) {
    // A plain directory listing contains only siblings. Check their common
    // directory once after the wait. If any later entry actually needs I/O,
    // check again before opening it. Cache hits still require a fresh lstat.
    let identity;
    function sameDirectory() {
      const st = fs.lstatSync(dir, { bigint: true });
      return st.isDirectory() && st.ino === identity.ino && st.dev === identity.dev &&
        st.birthtimeNs === identity.birthtimeNs && (st.ino !== 0n || fs.realpathSync(dir) === dir);
    }
    const entries = git || fs.readdirSync(dir, { withFileTypes: true });
    for (let i = 0; i < entries.length;) {
      const batch = [];
      const width = policy.resolve && io ? io.scanWidth(index.hits) : 1;
      while (i < entries.length && batch.length < width) {
        const entry = entries[i++];
        const rel = git ? entry.replaceAll('\\', '/') : prefix + entry.name;
        const parts = git ? rel.split('/') : [entry.name];
        if (parts.some(name => ignore.has(name))) continue;
        if (++count > MAX_ENTRIES) throw Error(T`작업 폴더 항목 한도(${MAX_ENTRIES}) 초과`);
        const full = path.join(dir, ...parts);
        if (policy.private(parts) || (git ? parts.includes('..') || !inside(real, full) || !safeParents(full, real) :
            entry.isSymbolicLink() || !(entry.isFile() || entry.isDirectory()))) {
          batch.push({ rel });
          continue;
        }
        const folder = !git && entry.isDirectory();
        batch.push({ rel, parts, full, folder });
        if (folder) break;
      }
      const parallel = batch.length > 1;
      if (parallel) identity ??= fs.lstatSync(dir, { bigint: true });
      const resolved = parallel ? yield Promise.all(batch.map(item => item.full && resolvePath(item.full))) : null;
      if (parallel && !sameDirectory()) throw Error('Folder changed during capture');
      for (let j = 0; j < batch.length; j++) {
        const item = batch[j], { rel, full, folder } = item;
        if (!full) { skipped.push(rel); continue; }
        // Recheck parents after any wait and take a fresh leaf stat in capture.
        const actual = policy.resolve && (resolved?.[j] || (io ? io.measure(() => nativeReal(full)) : nativeReal(full)));
        if ((actual && policy.excluded(actual)) || (parallel && git && !safeParents(full, real))) {
          skipped.push(rel);
          continue;
        }
        if (folder) {
          if (j > 0 && !sameDirectory()) throw Error('Folder changed during capture');
          if (!fs.lstatSync(full).isDirectory()) { skipped.push(rel); continue; }
          dirs.push(rel);
          yield* visit(full, rel + '/');
        } else capture(item, j > 0 && !git ? sameDirectory : null);
      }
    }
  }
  yield* visit(real, '');
  index.publish();
  return { files, dirs: git ? [...dirSet].sort() : dirs, skipped };
}

// Size probes decide between full and touched mode only. Never transfer this
// metadata to scanFiles, even when capture follows immediately.
function* folderScale(real, io) {
  let files = 0, bytes = 0;
  function overLimit(size) {
    files++;
    bytes += size;
    return files > FULL_MODE_MAX_FILES || bytes > FULL_MODE_MAX_BYTES;
  }
  function size(full) {
    try { return fs.lstatSync(full).size; } catch { return 0; }
  }
  async function asyncSize(full) {
    try { return (await fs.promises.lstat(full)).size; } catch { return 0; }
  }
  function* visit(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (ignore.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (fs.lstatSync(full).isDirectory() && (yield* visit(full))) return true;
      } else if (entry.isFile()) {
        if (!io || io.width === 1) {
          if (overLimit(io ? io.measure(() => size(full)) : size(full))) return true;
          continue;
        }
        const batch = [full];
        while (batch.length < io.width && files + batch.length <= FULL_MODE_MAX_FILES) {
          const next = entries[i + 1];
          if (!next?.isFile() || ignore.has(next.name)) break;
          batch.push(path.join(dir, next.name));
          i++;
        }
        const sizes = yield Promise.all(batch.map(asyncSize));
        for (const n of sizes) if (overLimit(n)) return true;
      }
    }
    return false;
  }
  let over;
  try { over = yield* visit(real); } catch { over = true; }
  return { trackMode: over ? 'touched' : 'full', isGit: false, files, bytes };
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
    return runWalk(scanFiles(this, real, incremental, list, this._metadataWindow?.(real)));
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
    return runWalk(scanFiles(this, real, incremental, null, this._metadataWindow?.(real)));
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
    return runWalk(folderScale(real, this._metadataWindow?.(real)));
  }
}

module.exports = {
  SnapshotTree, snapshotFilter, nativeReal, safeParents, privateName, ignore, MAX_FILE_BYTES,
};
