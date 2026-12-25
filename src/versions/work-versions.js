'use strict';
// Local trial store. Each turn records a baseline before dispatch, followed by an immutable terminal record.
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const { captureMaterials, gitHead, configFiles, sensitive, utf8 } = require('./version-inputs');
const { privateFile, secretDir } = require('./file-journal');
const privateName = name => sensitive(name) || secretDir.test(name) || privateFile.test(name);
const ignore = new Set(['.git', '.jj', '.dolt', 'node_modules', '.venv', 'venv', '__pycache__', '.ssh', '.aws', '.gnupg', '.gradle', '.next', 'dist', 'build', 'target']);
const MAX_FILE_BYTES = Number(process.env.WORK_MAX_FILE_BYTES) || 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = Number(process.env.WORK_MAX_TOTAL_BYTES) || 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES = Number(process.env.WORK_MAX_ENTRIES) || 50000;
const FULL_MODE_MAX_FILES = 3000;
const FULL_MODE_MAX_BYTES = 100 * 1024 * 1024;
const PREVIEW_MAX_BYTES = Number(process.env.WORK_DIFF_MAX_BYTES) || 16 * 1024 * 1024; // file and material contents are shown in full up to this size, the same limit as the change-history view
const normDir = p => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (root, file) => { const rel = path.relative(root, file); return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
// Absolute path with symlinks resolved as far as the file (or, for a deleted file, its folder) still exists.
const realish = p => {
  const abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch {}
  try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch {}
  return abs;
};
const normAbs = p => normDir(realish(p));
const nativeReal = p => {
  const abs = path.resolve(p);
  try { return fs.realpathSync.native(abs); } catch {}
  try { return path.join(fs.realpathSync.native(path.dirname(abs)), path.basename(abs)); } catch {}
  return abs;
};
const WATCH_KEEP_MS = 2 * 3600 * 1000; // ended turns stay comparable for two hours
const { recordScope } = require('./record-scope');
const MTIME_SLACK_MS = 2000; // a file modified this long after another turn ended cannot be that turn's write

// Millisecond timestamps can tie even for distinct turns. Use the order observed by this
// registry only for ties. In particular, end(A), start(B) is not an overlap.
function startedBeforeEnd(a, b) {
  if (b.endedAt == null) return true;
  return a.startedAt < b.endedAt || (a.startedAt === b.endedAt && a.startOrder < b.endOrder);
}
// Paths a `git status --porcelain -z` listing names (renames list the new path, then the old one).
const porcelainPaths = out => {
  const parts = String(out || '').split('\0'), names = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    names.push(e.slice(3));
    if (/^[RC]/.test(e)) names.push(parts[++i] || '');
  }
  return names.filter(Boolean);
};
// Auto-commit message: 'auto-push turn <run8>' + ' · conv <root8>' + ' · <agent>' when known.
const autoPushReason = (runId, conv, agent) => ['auto-push turn ' + String(runId).slice(0, 8), conv ? 'conv ' + String(conv).slice(0, 8) : '', agent || ''].filter(Boolean).join(' · ');
// the turn's model rides along so the commit credits it by name ("Claude Opus 5.5"), see studio/vcs/coauthors.js
const turnAgent = (job, result) => ({ agent: job.agent, model: (result && result.model) || job.model || null });
function snapshotFilter(store, root) {
  // By default the server creates branch copies under handoff/state/projects.
  // Only a recorded copy can use that parent. Keep exclusions inside the copy.
  const copy = store.isVerifiedCopy(root);
  const realState = nativeReal(store.state);
  const excluded = [store.state, ...(store.autoExcludes || [])].filter(Boolean).map(nativeReal)
    .filter(dir => !copy || !inside(dir, realState));
  const realRoot = nativeReal(root);
  const privateRoot = realRoot.split(path.sep).some(p => secretDir.test(p) && !(copy && /^handoff$/i.test(p)));
  return (full, parts) => privateRoot || parts.some(privateName) || excluded.some(dir => inside(dir, nativeReal(full)));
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
function isExcludedAutoPath(absPath, extraExcludes = [], registered = false) {
  if (!absPath || typeof absPath !== 'string' || absPath.includes('\0')) return true;
  const resolved = path.resolve(absPath);
  const low = resolved.replace(/\\/g, '/').toLowerCase();
  if (process.platform === 'win32') {
    if (/^[a-z]:\/(windows|program files|program files \(x86\)|programdata|\$recycle\.bin)(\/|$)/i.test(low)) return true;
    if (!registered && process.env.WORK_ALLOW_TEMP_AUTO !== '1' && /^[a-z]:\/users\/[^/]+\/appdata(\/|$)/i.test(low)) return true;
  } else {
    if (/^\/(etc|bin|sbin|usr|var|proc|sys|dev)(\/|$)/.test(low)) return true;
    if (!registered && process.env.WORK_ALLOW_TEMP_AUTO !== '1' && /^\/tmp(\/|$)/.test(low)) return true;
  }
  const parts = low.split('/').filter(Boolean);
  if (parts.some(p => secretDir.test(p) || /^(?:\.git|\.jj|\.dolt|node_modules|\.venv|venv|__pycache__|agentchat-backup)$/.test(p))) return true;
  const base = path.basename(resolved);
  if (privateName(base) || /^backup-settings\.json$/i.test(base) || /\.(?:agbackup|agpack)$/i.test(base)) return true;
  for (const ex of extraExcludes) {
    if (!ex) continue;
    try { if (inside(path.resolve(ex), resolved)) return true; } catch {}
  }
  return false;
}
// Full-mode registrations already allow explicit projects under a temp folder.
// Keep the same exclusions when an out-of-project edit uses per-file capture.
function editTarget(store, job, file, excludes) {
  if (!safeParents(file) || coveredBySnapshot(store, job, file)) return null;
  const root = store.recordScopes?.get(job)?.managed(normDir(file));
  if (isExcludedAutoPath(file, [...excludes, ...(store.autoExcludes || [])], !!root)) return null;
  if (root && !inside(realish(root), realish(file))) return null;
  return { git: root && fs.existsSync(path.join(root, '.git')) ? root : null };
}
function gitAllows(root, file) {
  if (!root) return true;
  const check = spawnSync('git', ['-c', 'safe.directory=' + root.replace(/\\/g, '/'), '-C', root,
    'check-ignore', '-q', '--', path.relative(root, file)], { windowsHide: true, timeout: 10000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return check.status === 1; // tracked or not ignored; on a Git error do not retain the file
}
function coveredBySnapshot(store, job, file) {
  if (store.recordScopes?.get(job)?.allows(normAbs(file)) === false) return false;
  if (job.version && job.cwd && inside(realish(job.cwd), file)) return true;
  return (job.watchedBaselines || []).some(b => inside(b.folder, file));
}
const objects=require('../studio/core/studio-objects');
const {changedFiles:diff,workDiff} = require('./work-diff');
class WorkVersions {
  constructor(state, area) {
    require('../studio/ops/studio-secrets').capture();
    this.area = fs.realpathSync(area);
    this.library = process.env.WORK_VERSION_LIBRARY ? fs.realpathSync(process.env.WORK_VERSION_LIBRARY) : null;
    fs.mkdirSync(state, {recursive:true});
    this.db = new DatabaseSync(path.join(state, 'work-versions.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=15000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS objects (hash TEXT PRIMARY KEY, body BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS spaces (folder TEXT PRIMARY KEY, project TEXT NOT NULL, head TEXT);
      CREATE TABLE IF NOT EXISTS forks (folder TEXT PRIMARY KEY, point TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pins (folder TEXT PRIMARY KEY, materials TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS definitions (id TEXT PRIMARY KEY, project TEXT NOT NULL, source TEXT NOT NULL, parent TEXT, created TEXT NOT NULL, name TEXT NOT NULL, spec TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS definitions_project ON definitions(project);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, folder TEXT NOT NULL, project TEXT NOT NULL, parent TEXT, started TEXT NOT NULL, initial TEXT NOT NULL, final TEXT);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, run TEXT NOT NULL, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_run ON events(run,seq);
      CREATE TABLE IF NOT EXISTS registered_projects (project_id TEXT PRIMARY KEY, folder TEXT NOT NULL UNIQUE, name TEXT NOT NULL, materials_dir TEXT, github_repo TEXT, auto_push INTEGER NOT NULL DEFAULT 0, nas_catalog_dir TEXT, created TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}');
      CREATE TABLE IF NOT EXISTS unattributed_changes (id TEXT PRIMARY KEY, folder TEXT NOT NULL, file TEXT NOT NULL, jobs_json TEXT, convs_json TEXT, first_seen TEXT NOT NULL, settled_at TEXT, commit_sha TEXT);
      CREATE INDEX IF NOT EXISTS unattributed_open ON unattributed_changes(folder, file) WHERE settled_at IS NULL;`);
    this._snapCache = new Map();
    this.tx(()=>{
      const cols=this.db.prepare('PRAGMA table_info(forks)').all();
      if(!cols.some(c=>c.name==='source')) {
        this.db.exec(`ALTER TABLE forks ADD COLUMN source TEXT;
          UPDATE forks SET source=coalesce(
            (SELECT parent FROM runs WHERE runs.folder=forks.folder ORDER BY runs.rowid LIMIT 1),
            (SELECT head FROM spaces WHERE spaces.folder=forks.folder));`);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS forks_source ON forks(source); CREATE INDEX IF NOT EXISTS runs_parent ON runs(parent)');
    });
    objects.initObjects(this.db);
    this.state=state;
    this.active = new Set();
    this.watchOrder = 0;
    this.recordScopes = new WeakMap();
    this.watch = new Map(); // jobId -> running turn's watched folders and claimed files
    this.recentWatch = new Map(); // ended turns, kept WATCH_KEEP_MS for overlap checks
    this._runJob = new Map(); // active version-space run -> jobId
    this.contextIndex = new (require('../studio/ops/studio-context-index').ContextIndex)(this.db);
    require('./version-corrections').initHistoryView(this.db);
    this.studio=new (require('../studio/core/studio').Studio)(this);
    require('../studio/core/studio-operations').start(this.studio);
  }
  tx(fn) { this.db.exec('BEGIN IMMEDIATE'); try {const result=fn(); this.db.exec('COMMIT'); return result;} catch(e){this.db.exec('ROLLBACK'); throw e;} }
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
  put(buffer) { return objects.put(this.db,buffer); }
  // ---- turn watch registry: which running turn watched which folder and claimed which file ----
  _pruneWatch() {
    const t = Date.now();
    // Running turns can last for days. This is an in-memory registry: finish
    // releases a watch, and a server exit discards all watches.
    let oldestOpen = Infinity;
    for (const w of this.watch.values()) oldestOpen = Math.min(oldestOpen, w.startedAt);
    // keep an ended turn while it is recent, or while a still-running turn started before it ended
    for (const w of this.recentWatch.values()) if (w.endedAt < t - WATCH_KEEP_MS && oldestOpen > w.endedAt) this.recentWatch.delete(w.jobId);
  }
  _watchOf(job) { return job && job.id != null ? (this.watch.get(String(job.id)) || this.recentWatch.get(String(job.id)) || null) : null; }
  watchBegin(job, folders = []) {
    if (!job || job.id == null) return null;
    let w = this._watchOf(job);
    if (!w) {
      this._pruneWatch();
      const t = Date.now(), began = Date.parse(job.startedAt || ''); // the turn's own start time when it has one
      w = { jobId: String(job.id), conv: job.root || job.sessionId || job.resumeId || null, project: job.project || null, agent: job.agent || null, model: job.model || null,
        startedAt: began <= t ? began : t, startOrder: ++this.watchOrder, endedAt: null, endOrder: null,
        scope: this.recordScopes.get(job), folders: new Set(), claims: new Map(), runs: new Map() };
      this.watch.set(w.jobId, w);
    }
    for (const f of folders || []) if (f && typeof f === 'string') w.folders.add(normAbs(f));
    return w;
  }
  // claims: normalized absolute path -> time and order of this turn's last confirmed edit.
  // bump=false only records a file not claimed yet (end-of-turn editedPaths must not move an earlier claim later).
  _claimInto(w, job, rawFile, at = Date.now(), bump = true) {
    if (!w || !rawFile || typeof rawFile !== 'string' || rawFile.includes('\0')) return;
    try {
      const key = normAbs(path.resolve(job?.cwd || '', rawFile));
      const prior = w.claims.get(key);
      if (!prior || (bump && at >= prior.at)) w.claims.set(key, { at, order: ++this.watchOrder });
    } catch {}
  }
  // Call only for a confirmed edit (tool reported success); a denied or failed edit claims nothing.
  watchClaim(job, rawFile, at = Date.now()) { this._claimInto(this.watchBegin(job), job, rawFile, at); }
  // settle=false: the caller records this turn's unknown files first and settles afterwards.
  watchEnd(job, { settle = true } = {}) {
    const w = this._watchOf(job);
    if (!w) return null;
    for (const raw of (Array.isArray(job.editedPaths) ? job.editedPaths : [])) this._claimInto(w, job, raw, Date.now(), false);
    if (w.endedAt == null) {
      w.endedAt = Date.now(); w.endOrder = ++this.watchOrder;
      this.watch.delete(w.jobId); this.recentWatch.set(w.jobId, w);
    }
    if (settle) this.settleUnattributed();
    return w;
  }
  // Split a folder's changes into this turn's own files, files another overlapping turn claimed, and unknown ones.
  attribute(job, folder, changes = []) {
    const me = this._watchOf(job) || this.watchBegin(job) || { jobId: null, startedAt: Date.now(), startOrder: ++this.watchOrder, endedAt: null, folders: new Set(), claims: new Map(), runs: new Map() };
    for (const raw of (Array.isArray(job?.editedPaths) ? job.editedPaths : [])) this._claimInto(me, job, raw, Date.now(), false);
    const root = realish(folder), rootKey = normDir(root);
    // another turn's claim counts only when made at or after this turn started; an earlier one is already in this turn's baseline
    const claimAt = (o, key) => {
      const claim = o.claims.get(key);
      return claim && (claim.at > me.startedAt || (claim.at === me.startedAt && claim.order > me.startOrder));
    };
    const related = [];
    for (const o of [...this.watch.values(), ...this.recentWatch.values()]) {
      if (o === me || (me.jobId != null && o.jobId === me.jobId)) continue;
      if (!startedBeforeEnd(o, me) || !startedBeforeEnd(me, o)) continue;
      // same folder watched (either nested in the other), or a file inside it claimed: the other turn could have written here
      if ([...o.folders].some(f => inside(f, rootKey) || inside(rootKey, f)) || [...o.claims.keys()].some(c => claimAt(o, c) && inside(rootKey, c))) related.push(o);
    }
    const scope = this.recordScopes.get(job);
    const own = [], foreign = [], unknown = [];
    for (const c of changes) {
      const abs = path.join(root, ...String(c.file).split('/')), key = normAbs(abs);
      if (scope && !scope.allows(key)) continue;
      if (me.claims.has(key)) { own.push(c); continue; }
      const o = related.find(x => claimAt(x, key));
      if (o) { foreign.push({ file: c.file, change: c.change, jobId: o.jobId, conv: o.conv || null, runId: o.runs.get(rootKey) || null }); continue; }
      // an unclaimed change is ambiguous only while some related turn could have made it: a file last modified
      // well after a related turn ended is not that turn's write (deleted files have no time and stay ambiguous)
      let mtime = null;
      try { mtime = fs.lstatSync(abs).mtimeMs; } catch {}
      // A nested watcher cannot explain an unrelated sibling file. An explicit
      // claim from outside the scope was already handled above.
      const could = related.filter(x => (!x.scope || x.scope.allows(key)) &&
        [...x.folders].some(f => inside(f, key)) &&
        (x.endedAt == null || mtime == null || mtime <= x.endedAt + MTIME_SLACK_MS));
      if (!could.length) own.push(c);
      else unknown.push(c);
    }
    return { own, foreign, unknown, related };
  }
  // ---- changes no turn can be named for: kept per folder+file until no related turn runs, then committed as shared ----
  _recordUnattributed(job, folder, unknown, related = []) {
    if (!Array.isArray(unknown) || !unknown.length) return;
    try {
      const me = this._watchOf(job);
      const jobs = [me?.jobId ?? (job?.id != null ? String(job.id) : null), ...related.map(o => o.jobId)].filter(Boolean);
      const convs = [me?.conv || job?.root || job?.sessionId || null, ...related.map(o => o.conv)].filter(Boolean);
      const dir = realish(folder), at = now();
      const find = this.db.prepare('SELECT id,jobs_json,convs_json FROM unattributed_changes WHERE folder=? AND file=? AND settled_at IS NULL');
      const merge = (json, add) => JSON.stringify([...new Set([...(JSON.parse(json || '[]') || []), ...add])]);
      for (const c of unknown) {
        const file = String(c.file);
        const row = find.get(dir, file);
        if (row) this.db.prepare('UPDATE unattributed_changes SET jobs_json=?,convs_json=? WHERE id=?').run(merge(row.jobs_json, jobs), merge(row.convs_json, convs), row.id);
        else this.db.prepare('INSERT INTO unattributed_changes(id,folder,file,jobs_json,convs_json,first_seen) VALUES(?,?,?,?,?,?)')
          .run(id(), dir, file, JSON.stringify([...new Set(jobs)]), JSON.stringify([...new Set(convs)]), at);
      }
    } catch {}
  }
  // Settle every folder whose unsettled entries no running turn is related to any more. Never throws.
  settleUnattributed() {
    try {
      if (!this.db.isOpen) return;
      const rows = this.db.prepare('SELECT * FROM unattributed_changes WHERE settled_at IS NULL ORDER BY first_seen').all();
      if (!rows.length) return;
      const byFolder = new Map();
      for (const r of rows) (byFolder.get(r.folder) || byFolder.set(r.folder, []).get(r.folder)).push(r);
      const running = [...this.watch.values()].filter(o => o.endedAt == null);
      for (const [folder, list] of byFolder) {
        const key = normDir(folder);
        if (running.some(o => [...o.folders].some(f => inside(f, key) || inside(key, f)) || [...o.claims.keys()].some(c => inside(key, c)))) continue;
        const ids = list.map(r => r.id);
        // marked now so a repeated watchEnd cannot settle the same entries twice; the commit itself follows queued own-file pushes
        this.db.prepare('UPDATE unattributed_changes SET settled_at=? WHERE settled_at IS NULL AND id IN (SELECT value FROM json_each(?))').run(now(), JSON.stringify(ids));
        const jobs = [...new Set(list.flatMap(r => { try { return JSON.parse(r.jobs_json || '[]') || []; } catch { return []; } }))];
        const labels = jobs.map(j => { const w = this.watch.get(j) || this.recentWatch.get(j); const run = w?.runs.get(key); return run ? String(run).slice(0, 8) : String(j); });
        // no one can say which of these turns wrote the files: the commit credits the models of all of them, the owner authors it
        const agents = jobs.map(j => {
          const w = this.watch.get(j) || this.recentWatch.get(j);
          if (!w || !w.agent) return null;
          const run = w.runs.get(key);
          let model = w.model || null;
          if (run) { try { model = this.db.prepare("SELECT json_extract(final,'$.model') m FROM runs WHERE id=?").get(run)?.m || model; } catch {} }
          return { agent: w.agent, model };
        }).filter(Boolean);
        const entries = list.map(r => ({ id: r.id, file: r.file }));
        setImmediate(() => { try { this._commitUnattributed(folder, entries, labels, agents); } catch {} }).unref();
      }
    } catch {}
  }
  _commitUnattributed(folder, entries, labels, agents = []) {
    if (!this.db.isOpen || !entries.length || !fs.existsSync(path.join(folder, '.git'))) return null; // non-git folder: settled, nothing to commit
    const differs = new Set();
    const files = [...new Set(entries.map(e => e.file))];
    for (let i = 0; i < files.length; i += 200) {
      const res = spawnSync('git', ['-c', 'safe.directory=*', '-c', 'core.quotePath=false', '--literal-pathspecs', '-C', folder, 'status', '--porcelain', '-z', '--untracked-files=all', '--', ...files.slice(i, i + 200)], {
        windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
      if (res.status !== 0) return null;
      for (const p of porcelainPaths(res.stdout)) differs.add(normDir(p));
    }
    const remaining = files.filter(f => differs.has(normDir(f)));
    if (!remaining.length) return null;
    const key = normDir(folder);
    const reg = this.listRegisteredProjects().find(r => { try { return normDir(fs.realpathSync(r.folder)) === key; } catch { return false; } });
    if (!reg || !reg.auto_push || !this.studio?.catalog) return null;
    const res = this._autoPush({ projectId: reg.project_id, folder, paths: remaining, agents: Array.isArray(agents) ? agents : [], ownerAuthors: true,
      reason: 'auto-push shared · 출처 불명 · turns ' + (labels.length ? labels.join(',') : '?') });
    if (res && res.ok && res.committed && res.head && this.db.isOpen) {
      const done = new Set((res.paths || remaining).map(normDir));
      const ids = entries.filter(e => done.has(normDir(e.file))).map(e => e.id);
      this.db.prepare('UPDATE unattributed_changes SET commit_sha=? WHERE id IN (SELECT value FROM json_each(?))').run(res.head, JSON.stringify(ids));
    } else if (res && res.ok === false && this.db.isOpen) {
      // The entries were marked settled before the commit; a commit that failed puts them back, so a later turn's end tries again
      // (three times per folder while the server runs, so a lasting failure such as a found secret does not repeat for ever).
      const tries = (this._unattributedTries || (this._unattributedTries = new Map()));
      const n = (tries.get(key) || 0) + 1; tries.set(key, n);
      if (n < 3) this.db.prepare('UPDATE unattributed_changes SET settled_at=NULL WHERE commit_sha IS NULL AND id IN (SELECT value FROM json_each(?))').run(JSON.stringify(entries.map(e => e.id)));
    }
    return res;
  }
  snapshotGit(folder, incremental = true) {
    const real = fs.realpathSync(folder);
    if (!fs.existsSync(path.join(real, '.git'))) return null;
    const res = spawnSync('git', ['-c', 'safe.directory=*', '-C', real, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      windowsHide: true, timeout: 10000, maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    });
    if (res.status !== 0 || !res.stdout) return null;
    const list = res.stdout.toString('utf8').split('\0').filter(Boolean);
    const files = Object.create(null), dirSet = new Set(), skipped = [];
    let bytes = 0, count = 0;
    const prevCache = incremental ? this._snapCache.get(normDir(real)) : null;
    const nextCache = new Map();
    const freshCutoff = Date.now() - 2000;
    const excluded = snapshotFilter(this, real);
    for (const rawRel of list) {
      const rel = rawRel.split('\\').join('/');
      const parts = rel.split('/');
      if (parts.some(p => ignore.has(p))) continue;
      if (++count > MAX_ENTRIES) throw Error(T`작업 폴더 항목 한도(${MAX_ENTRIES}) 초과`);
      const full = path.join(real, ...parts);
      if (parts.includes('..') || !inside(real, full) || excluded(full, parts) || !safeParents(full, real)) { skipped.push(rel); continue; }
      let stat;
      try { stat = fs.lstatSync(full); } catch { continue; }
      if (stat.isSymbolicLink() || !stat.isFile()) { if (stat.isSymbolicLink()) skipped.push(rel); continue; }
      if (stat.size > MAX_FILE_BYTES || bytes + stat.size > MAX_TOTAL_BYTES) { skipped.push(rel); continue; }
      const cached = prevCache && prevCache.get(rel);
      let key;
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && stat.mtimeMs < freshCutoff) {
        key = cached.key;
      } else {
        try {
          key = objects.putFile(this.db, full, stat.size);
          const end = fs.statSync(full);
          if (end.size !== stat.size || end.mtimeMs !== stat.mtimeMs) { skipped.push(rel); continue; }
        } catch { skipped.push(rel); continue; }
      }
      files[rel] = key; bytes += stat.size;
      nextCache.set(rel, { size: stat.size, mtimeMs: stat.mtimeMs, key });
      for (let i = 1; i < parts.length; i++) dirSet.add(parts.slice(0, i).join('/'));
    }
    this._snapCache.set(normDir(real), nextCache);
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
    const prevCache = incremental ? this._snapCache.get(normDir(real)) : null;
    const nextCache = new Map();
    const freshCutoff = Date.now() - 2000;
    const excluded = snapshotFilter(this, real);
    const visit = (dir) => {
      for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
        const full=path.join(dir,entry.name), rel=path.relative(real,full).split(path.sep).join('/');
        if(ignore.has(entry.name)) continue;
        if(++count>MAX_ENTRIES) throw Error(T`작업 폴더 항목 한도(${MAX_ENTRIES}) 초과`);
        if(entry.isSymbolicLink() || excluded(full, [entry.name])) {skipped.push(rel);continue;}
        if(entry.isDirectory()) {dirs.push(rel);visit(full);continue;}
        if(!entry.isFile()) {skipped.push(rel);continue;}
        const stat=fs.statSync(full);
        if(stat.size>MAX_FILE_BYTES || bytes+stat.size>MAX_TOTAL_BYTES){skipped.push(rel);continue;}
        const cached = prevCache && prevCache.get(rel);
        let key;
        if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && stat.mtimeMs < freshCutoff) {
          key = cached.key;
        } else {
          key=objects.putFile(this.db,full,stat.size);
          const end=fs.statSync(full);
          if(end.size!==stat.size || stat.mtimeMs!==end.mtimeMs){skipped.push(rel);continue;}
        }
        files[rel]=key; bytes+=stat.size;
        nextCache.set(rel, { size: stat.size, mtimeMs: stat.mtimeMs, key });
      }
    };
    visit(real);
    this._snapCache.set(normDir(real), nextCache);
    return {files,dirs,skipped};
  }
  snapshotIncremental(folder) { return this.snapshot(folder, true); }
  assessFolderScale(folder) {
    const real = fs.realpathSync(folder);
    if (fs.existsSync(path.join(real, '.git'))) {
      const res = spawnSync('git', ['-c', 'safe.directory=*', '-C', real, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        windowsHide: true, timeout: 6000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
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
  scopeFor(job) {
    if (!job) return null;
    if (!this.recordScopes.has(job)) {
      const scope = recordScope(job, this.projectRegistry, this.listRegisteredProjects(), normAbs);
      this.recordScopes.set(job, scope);
    }
    return this.recordScopes.get(job);
  }
  canSnapshotCwd(job) { return this.scopeFor(job)?.cwd !== false; }
  captureAutoCwdBaseline(cwd, existingBaselines = [], extraExcludes = [], job = null) {
    if (!this.canSnapshotCwd(job)) return null;
    const baseline = this._captureAutoCwdBaseline(cwd, existingBaselines, extraExcludes);
    if (baseline && job) this.watchBegin(job, [baseline.folder]);
    return baseline;
  }
  _captureAutoCwdBaseline(cwd, existingBaselines = [], extraExcludes = []) {
    try {
      if (!cwd || !fs.existsSync(cwd)) return null;
      const real = fs.realpathSync(cwd);
      if (isExcludedAutoPath(real, extraExcludes)) return null;
      const low = real.replace(/\\/g, '/').toLowerCase();
      // Never full-scan drive root, user home, Desktop root, or workspace aggregator folders
      if (/^[a-z]:\/?$/.test(low) || /^[a-z]:\/users\/[^/]+(?:\/(?:desktop|documents|downloads))?\/?$/.test(low)) return null;
      if (/\/desktop\/(?:클로드 프로젝트|개인프로젝트)\/?$/i.test(low)) return null;
      const realNorm = normDir(real);
      if (existingBaselines.some(b => normDir(b.folder) === realNorm)) return null;
      if (this.listRegisteredProjects().some(r => { try { return normDir(fs.realpathSync(r.folder)) === realNorm; } catch { return false; } })) return null;
      const scale = this.assessFolderScale(real);
      if (scale.trackMode !== 'full') return null;
      const base = this.snapshotProject(real, true);
      return {
        project_id: 'auto-' + hash(realNorm).slice(0, 12),
        name: path.basename(real) || real,
        folder: real,
        base,
        gitHeadBefore: gitHead(real),
        registered: false,
        autoPush: false
      };
    } catch { return null; }
  }
  captureRegisteredBaselines(excludeFolder = null, job = null) {
    let excludeNorm = '';
    if (excludeFolder) {
      try { excludeNorm = normDir(fs.realpathSync(excludeFolder)); } catch { excludeNorm = normDir(path.resolve(excludeFolder)); }
    }
    const scope = this.scopeFor(job);
    const baselines = [];
    for (const reg of this.listRegisteredProjects()) {
      try {
        if (!reg.folder || reg.meta?.trackMode === 'touched') continue;
        // Registered paths were canonical when stored. Skip unrelated folders
        // before any filesystem probe, then check the current path as well.
        if (scope && !scope.registered(normDir(reg.folder))) continue;
        const real = fs.realpathSync(reg.folder);
        if (excludeNorm && normDir(real) === excludeNorm) continue;
        if (scope && !scope.registered(normDir(real))) continue;
        const base = this.snapshotProject(real, true);
        baselines.push({ project_id: reg.project_id, name: reg.name, folder: real, base, gitHeadBefore: gitHead(real) });
      } catch { /* ignore unavailable or offline registered folder */ }
    }
    if (job) this.watchBegin(job, baselines.map(b => b.folder));
    return baselines;
  }
  resolveTargetProject(absPath, jobCwd = '') {
    const resolved = path.resolve(absPath);
    // 1. Longest matching registered project folder
    const regs = this.listRegisteredProjects().filter(r => r.folder && fs.existsSync(r.folder))
      .sort((a, b) => b.folder.length - a.folder.length);
    for (const reg of regs) {
      try {
        const rf = fs.realpathSync(reg.folder);
        if (inside(rf, resolved)) return { project_id: reg.project_id, name: reg.name, folder: rf, registered: true, autoPush: !!reg.auto_push };
      } catch {}
    }
    // 2. Nearest ancestor .git repository
    let cur = path.dirname(resolved);
    for (let depth = 0; depth < 12; depth++) {
      if (fs.existsSync(path.join(cur, '.git'))) {
        const real = fs.realpathSync(cur);
        return { project_id: 'auto-' + hash(normDir(real)).slice(0, 12), name: path.basename(real), folder: real, registered: false, autoPush: false };
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    // 3. First subfolder under common workspace aggregators (e.g. Desktop/클로드 프로젝트/<proj> or Desktop/개인프로젝트/<proj>)
    const normLow = resolved.replace(/\\/g, '/');
    const aggMatch = /^([A-Za-z]:\/Users\/[^/]+\/Desktop\/(?:클로드 프로젝트|개인프로젝트)\/[^/]+)\//i.exec(normLow);
    if (aggMatch && fs.existsSync(aggMatch[1])) {
      const real = fs.realpathSync(aggMatch[1]);
      return { project_id: 'auto-' + hash(normDir(real)).slice(0, 12), name: path.basename(real), folder: real, registered: false, autoPush: false };
    }
    // 4. Job cwd if file sits inside a non-excluded cwd, otherwise file's parent directory
    const fallbackDir = (jobCwd && fs.existsSync(jobCwd) && inside(path.resolve(jobCwd), resolved) && !isExcludedAutoPath(jobCwd))
      ? fs.realpathSync(jobCwd)
      : (fs.existsSync(path.dirname(resolved)) ? fs.realpathSync(path.dirname(resolved)) : path.dirname(resolved));
    return { project_id: 'auto-' + hash(normDir(fallbackDir)).slice(0, 12), name: path.basename(fallbackDir) || fallbackDir, folder: fallbackDir, registered: false, autoPush: false };
  }
  captureBeforeEdit(job, rawFile, extraExcludes = []) {
    if (!job || !rawFile || typeof rawFile !== 'string') return;
    const absPath = path.resolve(job.cwd || '', rawFile);
    const target = editTarget(this, job, absPath, extraExcludes);
    if (!target) return;
    const key = normDir(absPath);
    const map = (job.touchedBefore ||= new Map());
    if (map.has(key)) return; // keep the very first pre-edit bytes for the turn
    let beforeKey = null;
    try {
      const st = fs.lstatSync(absPath);
      if (st.isFile() && !st.isSymbolicLink() && st.size <= MAX_FILE_BYTES) {
        // Read before spawning Git: a streaming CLI may start writing immediately.
        if (target.git) {
          const bytes = fs.readFileSync(absPath);
          if (!gitAllows(target.git, absPath)) return;
          beforeKey = objects.put(this.db, bytes);
        } else beforeKey = objects.putFile(this.db, absPath, st.size);
      }
    } catch { beforeKey = null; } // file did not exist before this turn
    map.set(key, { absPath, beforeKey });
  }
  commitTouchedEdits(job, config, workflow, prompt, result, extraExcludes = []) {
    this.watchEnd(job);
    // A pre-edit read alone (cancelled/denied tool) is never evidence of a write.
    const map = new Map();
    for (const rawPath of (job.editedPaths || [])) {
      if (!rawPath || typeof rawPath !== 'string') continue;
      const absPath = path.resolve(job.cwd || '', rawPath);
      const k = normDir(absPath);
      if (map.has(k)) continue;
      const target = editTarget(this, job, absPath, extraExcludes);
      if (!target || !gitAllows(target.git, absPath)) continue;
      map.set(k, job.touchedBefore?.get(k) || { absPath, beforeKey: null });
    }
    if (!map.size) return [];

    // Group touched files by their resolved project folder
    const groups = new Map();
    for (const entry of map.values()) {
      const target = this.resolveTargetProject(entry.absPath, job.cwd || '');
      const gk = normDir(target.folder);
      if (!groups.has(gk)) groups.set(gk, { target, entries: [] });
      groups.get(gk).entries.push(entry);
    }

    const recorded = [];
    const autoPushList = [];
    for (const { target, entries } of groups.values()) {
      const baseFiles = Object.create(null), afterFiles = Object.create(null);
      const editedRels = [];
      for (const { absPath, beforeKey } of entries) {
        const rel = path.relative(target.folder, absPath).split(path.sep).join('/');
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
        if (beforeKey) baseFiles[rel] = beforeKey;
        try {
          const st = fs.lstatSync(absPath);
          if (st.isFile() && !st.isSymbolicLink() && st.size <= MAX_FILE_BYTES) {
            afterFiles[rel] = objects.putFile(this.db, absPath, st.size);
          }
        } catch { /* deleted -> absent in afterFiles */ }
        editedRels.push(rel);
      }
      const changes = diff(baseFiles, afterFiles);
      if (!changes.length) continue;
      try {
        this.tx(() => {
          this.db.prepare('INSERT OR IGNORE INTO spaces VALUES (?,?,NULL)').run(target.folder, target.project_id);
          const space = this.db.prepare('SELECT * FROM spaces WHERE folder=?').get(target.folder);
          const version = id();
          const base = { files: baseFiles, dirs: [], skipped: [] };
          const after = { files: afterFiles, dirs: [], skipped: [] };
          const cfg = { ...config, projectInstructionFiles: {} };
          const initial = {
            definitionRevision: null,
            gitHead: gitHead(target.folder),
            materials: [],
            branchPoint: null,
            reviewOf: job.reviewOf || null,
            relayFrom: job.relayFrom || null,
            relayKind: job.relayKind || null,
            concurrent: [],
            catalogVersion: null,
            host: require('node:os').hostname(),
            root: job.root || job.sessionId || null,
            resume: job.resumeId || null,
            parentJob: job.delegateFrom || null,
            teamRun: job.teamRun || null,
            debate: job.debateId || null,
            job: job.id,
            request: job.text,
            agent: job.agent,
            config: cfg,
            workflow,
            prompt,
            configVersion: hash(JSON.stringify(cfg)),
            workflowVersion: hash(JSON.stringify(workflow)),
            contextVersion: hash(prompt),
            attachments: [],
            base,
            captureMode: 'touched',
            registered: target.registered,
            watchedFromCwd: job.cwd || null
          };
          initial.promptSha256 = hash(prompt);
          initial.contextVersion = hash(JSON.stringify({ prompt: initial.promptSha256, attachments: [], materials: [] }));
          this.db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,NULL)').run(version, target.folder, space.project, space.head, job.startedAt || now(), JSON.stringify(initial));
          for (const rel of new Set(editedRels)) {
            this.db.prepare('INSERT INTO events(run,at,type,body) VALUES(?,?,?,?)').run(version, now(), 'file.edited', JSON.stringify({
              source: version, agent: job.agent, file: rel, windows: process.platform === 'win32'
            }));
          }
          const final = {
            at: now(),
            ok: !!result.ok,
            error: result.error || null,
            executionOk: !!result.ok,
            captureError: null,
            answer: result.answer || '',
            model: result.model || null,
            session: job.sessionId || job.root || null,
            usage: result.usage || null,
            gitHead: gitHead(target.folder),
            gitCheckpoint: job.snapshot?.commit || null,
            after,
            changes
          };
          this.db.prepare('UPDATE runs SET final=? WHERE id=? AND final IS NULL').run(JSON.stringify(final), version);
          this.db.prepare('UPDATE spaces SET head=? WHERE folder=?').run(version, target.folder);
          if (final.ok && target.registered && target.autoPush) {
            autoPushList.push({ projectId: space.project, folder: target.folder, runId: version, agents: [turnAgent(job, result)], paths: changes.map(c => c.file),
              reason: autoPushReason(version, job.root || job.sessionId, job.agent) });
          }
          try {
            const convRoot = job.root || job.sessionId || job.resumeId || target.folder;
            this.contextIndex.recordTurn({
              projectId: space.project,
              convRoot,
              parentConv: job.forkFrom || job.crossFrom || null,
              runId: version,
              taskId: null,
              revId: this.db.prepare('SELECT main FROM studio_projects WHERE p=?').get(space.project)?.main || null,
              parentRevId: null,
              agent: job.agent,
              requestText: job.text || '',
              answerText: result.answer || '',
              toolsText: '',
              changedFiles: changes.map(c => c.file),
              ok: final.ok
            });
          } catch {}
          recorded.push({
            version,
            project: space.project,
            projectName: target.name,
            folder: target.folder,
            changedFiles: changes.map(c => c.file),
            completeDiff: 1,
            captureMode: 'touched',
            registered: target.registered
          });
        });
      } catch {}
    }
    for (const info of autoPushList) setImmediate(() => this._autoPush(info)).unref();
    return recorded;
  }
  // Auto-push of a turn's files. A push that failed because git was busy (index.lock) or the network hiccuped is tried once more 20 s
  // later; one that still fails is reported to the page (onAutoPushFail, set by live-view.js) besides auto_push_log.
  _autoPush(info, attempt = 0) {
    let res = null;
    try { if (this.db.isOpen) res = this.studio?.catalog?.runAutoPush(this, info); } catch (e) { res = { ok: false, error: String(e.message || e) }; }
    if (!res || res.ok !== false) return res;
    const transient = /index\.lock|unable to access|could not resolve host|timed out|ETIMEDOUT|ECONNRESET|connection reset|early EOF|HTTP 5\d\d|returned error: 5\d\d/i.test(String(res.error || ''));
    if (transient && attempt < 1) { setTimeout(() => this._autoPush(info, attempt + 1), 20000).unref(); return res; }
    try { if (typeof this.onAutoPushFail === 'function') this.onAutoPushFail({ project: info.projectId, folder: info.folder || null, error: res.error, retried: attempt > 0 }); } catch {}
    return res;
  }
  commitWatchedChanges(baselines, job, config, workflow, prompt, result) {
    if (!Array.isArray(baselines) || !baselines.length) return [];
    this.watchBegin(job, baselines.map(b => b && b.folder).filter(Boolean)); // also covers baselines captured without the job
    const watched = this.watchEnd(job, { settle: false });
    const recorded = [];
    const autoPushList = [];
    const editedPaths = Array.isArray(job.editedPaths) ? job.editedPaths : [];
    for (const item of baselines) {
      let after = null, gitHeadAfter = null;
      try {
        if (!fs.existsSync(item.folder)) continue;
        after = this.snapshotProject(item.folder, true);
        gitHeadAfter = gitHead(item.folder);
      } catch { continue; }
      const attr = this.attribute(job, item.folder, diff(item.base.files, after.files));
      const changes = attr.own; // only files this turn wrote; other turns' and unattributable files are listed, not taken
      this._recordUnattributed(job, item.folder, attr.unknown, attr.related); // kept even when this turn owns nothing here
      if (!changes.length) continue;
      let version = null;
      try {
        this.tx(() => {
          this.db.prepare('INSERT OR IGNORE INTO spaces VALUES (?,?,NULL)').run(item.folder, item.project_id);
          const space = this.db.prepare('SELECT * FROM spaces WHERE folder=?').get(item.folder);
          version = id();
          const cfg = { ...config, projectInstructionFiles: configFiles(item.base.files) };
          const initial = {
            definitionRevision: null,
            gitHead: item.gitHeadBefore,
            materials: [],
            branchPoint: null,
            reviewOf: job.reviewOf || null,
            relayFrom: job.relayFrom || null,
            relayKind: job.relayKind || null,
            concurrent: [],
            catalogVersion: null,
            host: require('node:os').hostname(),
            root: job.root || job.sessionId || null,
            resume: job.resumeId || null,
            parentJob: job.delegateFrom || null,
            teamRun: job.teamRun || null,
            debate: job.debateId || null,
            job: job.id,
            request: job.text,
            agent: job.agent,
            config: cfg,
            workflow,
            prompt,
            configVersion: hash(JSON.stringify(cfg)),
            workflowVersion: hash(JSON.stringify(workflow)),
            contextVersion: hash(prompt),
            attachments: [],
            base: item.base,
            registered: item.registered !== false,
            watchedFromCwd: job.cwd || null,
            attribution: 2
          };
          initial.promptSha256 = hash(prompt);
          initial.contextVersion = hash(JSON.stringify({ prompt: initial.promptSha256, attachments: [], materials: [] }));
          this.db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,NULL)').run(version, item.folder, space.project, space.head, job.startedAt || now(), JSON.stringify(initial));
          const seenRel = new Set();
          for (const rawPath of editedPaths) {
            if (typeof rawPath !== 'string' || !rawPath || rawPath.includes('\0')) continue;
            const target = path.resolve(job.cwd || item.folder, rawPath);
            if (!inside(item.folder, target) || watched?.scope?.allows(normAbs(target)) === false) continue;
            const rel = path.relative(item.folder, target).split(path.sep).join('/');
            if (!rel || seenRel.has(rel)) continue;
            seenRel.add(rel);
            this.db.prepare('INSERT INTO events(run,at,type,body) VALUES(?,?,?,?)').run(version, now(), 'file.edited', JSON.stringify({
              source: version, agent: job.agent, file: rel, windows: process.platform === 'win32'
            }));
          }
          const final = {
            at: now(),
            ok: !!result.ok,
            error: result.error || null,
            executionOk: !!result.ok,
            captureError: null,
            answer: result.answer || '',
            model: result.model || null,
            session: job.sessionId || job.root || null,
            usage: result.usage || null,
            gitHead: gitHeadAfter,
            gitCheckpoint: job.snapshot?.commit || null,
            after,
            changes,
            foreign: attr.foreign,
            unknown: attr.unknown.map(c => ({ file: c.file, change: c.change }))
          };
          this.db.prepare('UPDATE runs SET final=? WHERE id=? AND final IS NULL').run(JSON.stringify(final), version);
          this.db.prepare('UPDATE spaces SET head=? WHERE folder=?').run(version, item.folder);
          if (watched) watched.runs.set(normDir(item.folder), version);
          if (final.ok && item.registered !== false) autoPushList.push({ projectId: space.project, folder: item.folder, runId: version, agents: [turnAgent(job, result)],
            paths: changes.map(c => c.file), reason: autoPushReason(version, job.root || job.sessionId, job.agent) });
          try {
            const convRoot = job.root || job.sessionId || job.resumeId || item.folder;
            this.contextIndex.recordTurn({
              projectId: space.project,
              convRoot,
              parentConv: job.forkFrom || job.crossFrom || null,
              runId: version,
              taskId: null,
              revId: this.db.prepare('SELECT main FROM studio_projects WHERE p=?').get(space.project)?.main || null,
              parentRevId: null,
              agent: job.agent,
              requestText: job.text || '',
              answerText: result.answer || '',
              toolsText: '',
              changedFiles: changes.map(c => c.file),
              ok: final.ok
            });
          } catch {}
          recorded.push({
            version,
            project: space.project,
            projectName: item.name,
            folder: item.folder,
            changedFiles: changes.map(c => c.file),
            completeDiff: (!item.base.skipped.length && !after.skipped.length) ? 1 : 0
          });
        });
      } catch {}
    }
    for (const info of autoPushList) setImmediate(() => this._autoPush(info)).unref();
    this.settleUnattributed(); // after this turn's unknown files are recorded and its own pushes queued
    return recorded;
  }
  registerProject(opts = {}) {
    if (!opts.folder || !fs.existsSync(opts.folder)) throw Error(T('등록할 프로젝트 폴더가 존재하지 않습니다'));
    const folder = fs.realpathSync(opts.folder);
    if (!fs.statSync(folder).isDirectory()) throw Error(T('폴더 경로를 지정하세요'));
    const existing = this.resolveRegistered(folder);
    const projectId = String(opts.projectId || existing?.project_id || id()).trim();
    if (!/^[\w-]{1,100}$/.test(projectId)) throw Error(T('잘못된 프로젝트 ID'));
    const name = String(opts.name || existing?.name || path.basename(folder)).trim().slice(0, 120);
    const materialsDir = opts.materialsDir ? fs.realpathSync(opts.materialsDir) : (existing?.materials_dir || null);
    const githubRepo = opts.githubRepo !== undefined ? (opts.githubRepo ? String(opts.githubRepo).trim() : null) : (existing?.github_repo || null);
    const autoPush = opts.autoPush !== undefined ? (opts.autoPush ? 1 : 0) : (existing?.auto_push || 0);
    const nasCatalogDir = opts.nasCatalogDir !== undefined ? (opts.nasCatalogDir ? String(opts.nasCatalogDir).trim() : null) : (existing?.nas_catalog_dir || null);
    const scale = (!opts.meta?.trackMode && !opts.trackMode) ? this.assessFolderScale(folder) : null;
    const trackMode = opts.trackMode || opts.meta?.trackMode || (existing ? JSON.parse(existing.meta || '{}').trackMode : null) || scale?.trackMode || 'full';
    const extra = { ...(opts.meta || {}) }; // allowPublicPush: auto-push may go to a public repository; publicDeny: words a public push must not add
    if ('allowPublicPush' in extra) extra.allowPublicPush = !!extra.allowPublicPush;
    if ('publicDeny' in extra) extra.publicDeny = (Array.isArray(extra.publicDeny) ? extra.publicDeny : []).map(s => String(s || '').trim().slice(0, 100)).filter(Boolean).slice(0, 50);
    const meta = JSON.stringify({ ...(existing ? JSON.parse(existing.meta || '{}') : {}), ...extra, trackMode });
    this.tx(() => {
      this.db.prepare(`INSERT INTO registered_projects(project_id,folder,name,materials_dir,github_repo,auto_push,nas_catalog_dir,created,meta)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET folder=excluded.folder,name=excluded.name,materials_dir=excluded.materials_dir,github_repo=excluded.github_repo,auto_push=excluded.auto_push,nas_catalog_dir=excluded.nas_catalog_dir,meta=excluded.meta`)
        .run(projectId, folder, name, materialsDir, githubRepo, autoPush, nasCatalogDir, existing?.created || now(), meta);
    });
    return this.getRegisteredProject(projectId);
  }
  unregisterProject(projectId) {
    const r = this.db.prepare('DELETE FROM registered_projects WHERE project_id=?').run(projectId);
    return { removed: r.changes > 0 };
  }
  getRegisteredProject(projectId) {
    const r = this.db.prepare('SELECT * FROM registered_projects WHERE project_id=?').get(projectId);
    return r ? { ...r, auto_push: !!r.auto_push, meta: JSON.parse(r.meta || '{}') } : null;
  }
  listRegisteredProjects() {
    return this.db.prepare('SELECT * FROM registered_projects ORDER BY created DESC').all()
      .map(r => ({ ...r, auto_push: !!r.auto_push, meta: JSON.parse(r.meta || '{}') }));
  }
  resolveRegistered(folder) {
    const real = fs.realpathSync(folder);
    const target = normDir(real);
    return this.db.prepare('SELECT * FROM registered_projects').all().find(r => normDir(r.folder) === target) || null;
  }
  isTrackedFolder(folder) {
    try {
      if (!folder || !fs.existsSync(folder)) return false;
      const real = fs.realpathSync(folder);
      if (inside(this.area, real) && path.dirname(real) === this.area) return true;
      if (this.resolveRegistered(real)) return true;
      if (this.db.prepare('SELECT 1 FROM spaces WHERE folder=?').get(real)) return true;
      if (fs.existsSync(path.join(real, 'work-context.json'))) return true;
      return false;
    } catch { return false; }
  }
  isAllowedFolder(folder) {
    const real = fs.realpathSync(folder);
    if (inside(this.area, real) && path.dirname(real) === this.area) return true;
    if (this.resolveRegistered(real)) return true;
    if (this.db.prepare('SELECT 1 FROM spaces WHERE folder=?').get(real)) return true;
    if (process.env.WORK_ALLOW_ANY_FOLDER === '1') {
      const root = path.parse(real).root;
      if (real === root) return false;
      if (process.platform === 'win32' && /^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\|$)/i.test(real)) return false;
      if (process.platform !== 'win32' && /^\/(etc|bin|sbin|usr|var|proc|sys|dev)(\/|$)/.test(real)) return false;
      return fs.statSync(real).isDirectory();
    }
    return false;
  }
  manifest(cwd){
    const folder=fs.realpathSync(cwd);
    if(!this.isAllowedFolder(folder))throw Error(T('등록된 프로젝트 또는 시험 프로젝트 폴더를 선택하세요'));
    const reg = this.resolveRegistered(folder);
    const file=path.join(folder,'work-context.json');
    if(!fs.existsSync(file))return reg ? { project_id: reg.project_id } : {};
    if(!fs.lstatSync(file).isFile() || fs.statSync(file).size>65536)throw Error(T('work-context.json 파일을 확인하세요'));
    const m=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(!m || typeof m!=='object' || Array.isArray(m))throw Error(T('잘못된 프로젝트 정의'));
    if(m.project_id && !/^[\w-]{1,100}$/.test(m.project_id))throw Error(T('잘못된 프로젝트 ID'));
    if(m.workflow!=null && typeof m.workflow!=='string')throw Error(T('workflow는 문장이어야 합니다'));
    if(m.agents!=null && (typeof m.agents!=='object' || Array.isArray(m.agents) || Object.values(m.agents).some(s=>typeof s!=='string')))throw Error(T('agents에는 모델별 지침 문장을 지정하세요'));
    if(reg && !m.project_id) m.project_id = reg.project_id;
    return m;
  }
  handoff(cwd) {
    const r=this.db.prepare('SELECT s.head,r.folder,r.final,r.initial FROM spaces s JOIN runs r ON r.id=s.head WHERE s.folder=?').get(fs.realpathSync(cwd));
    if(!r || r.folder===fs.realpathSync(cwd))return '';
    const prev=JSON.parse(r.initial),final=JSON.parse(r.final);
    const point=this.db.prepare('SELECT point FROM forks WHERE folder=?').get(fs.realpathSync(cwd))?.point;
    const details=point==='before'?'시작 전 파일을 복원했습니다.':JSON.stringify({result:final?.answer,changed:final?.changes.map(c=>c.file),error:final?.error}).slice(0,3000);
    return '[분기된 작업 이력 · 이전 요청은 참고용] '+r.head+'\n'+prev.request.slice(0,1200)+'\n'+details;
  }
  review(version) {
    const row = this.db.prepare('SELECT commits, changes FROM reviewed_changes WHERE version=?').get(version);
    return row ? { commits: JSON.parse(row.commits), changes: JSON.parse(row.changes) } : null;
  }
  compareFiles(version,params) { return workDiff(this.db,version,params,null,{review:this.review(version)}); }
  file(version,name){
    const r=this.record(version); const read=s=>{
      const key=s && Object.hasOwn(s.files,name) && s.files[name];if(!key)return null;
      const bytes=objects.sizeOf(this.db,key);
      return (bytes<=PREVIEW_MAX_BYTES ? utf8(this.object(key)) : null)??{sha256:key,bytes};
    };return {file:name,before:read(r.initial.base),after:read(r.final?.after)};
  }
  object(key) {return objects.read(this.db,key); }
  materials(folder,manifest) {
    const real = fs.realpathSync(folder);
    const pin=this.db.prepare('SELECT materials FROM pins WHERE folder=?').get(real);
    const reg = this.resolveRegistered(real) || (manifest.project_id ? this.getRegisteredProject(manifest.project_id) : null);
    const lib = (reg && reg.materials_dir && fs.existsSync(reg.materials_dir)) ? path.dirname(reg.materials_dir) : this.library;
    // If reg.materials_dir points directly to a project's dedicated materials folder, pass it cleanly via custom library wrapper
    if (reg && reg.materials_dir && fs.existsSync(reg.materials_dir) && path.basename(reg.materials_dir) !== manifest.project_id) {
      return captureMaterials(manifest, folder, reg.materials_dir, pin ? JSON.parse(pin.materials) : [], key => this.object(key), true);
    }
    return captureMaterials(manifest,folder,lib,pin?JSON.parse(pin.materials):[],key=>this.object(key));
  }
  material(version,key) {
    const input=this.record(version).initial.materials?.find(row=>row.id===key);
    if(!input) throw Error(T('이 작업의 자료 목록에 없는 ID입니다'));
    const body=this.object(input.sha256);
    return {...input,content:body.length<=PREVIEW_MAX_BYTES?utf8(body):null};
  }
  begin(job, config, workflow, prompt, materials=[]) {
    const folder=fs.realpathSync(job.cwd);
    if(!this.isAllowedFolder(folder)) throw Error(T('등록된 프로젝트 또는 시험 프로젝트 폴더에서만 실행할 수 있습니다'));
    return this.tx(()=>{
      const declared=this.manifest(folder);
      this.db.prepare('INSERT OR IGNORE INTO spaces VALUES (?,?,NULL)').run(folder,declared.project_id||id());
      const space=this.db.prepare('SELECT * FROM spaces WHERE folder=?').get(folder);
      if(declared.project_id && space.project!==declared.project_id)throw Error(T('기존 프로젝트 ID와 다릅니다'));
      const version=id(), base=this.snapshot(folder);
      const concurrent=this.db.prepare('SELECT id FROM runs WHERE folder=? AND final IS NULL').all(folder).filter(r=>this.active.has(r.id));
      for(const other of concurrent)this.event(other.id,'workspace.shared',{other:version});
      config={...config,projectInstructionFiles:configFiles(base.files)};
      for (const {data} of materials) this.put(data);
      const origin=this.db.prepare('SELECT point FROM forks WHERE folder=?').get(folder);
      const initial={definitionRevision:declared.definition_revision||null,gitHead:gitHead(folder),materials:materials.map(m=>m.ref),
        branchPoint:space.head && this.db.prepare('SELECT folder FROM runs WHERE id=?').get(space.head)?.folder!==folder ? origin?.point : null,
        reviewOf:job.reviewOf || null,relayFrom:job.relayFrom || null,relayKind:job.relayKind || null,concurrent:concurrent.map(r=>r.id),catalogVersion:declared.catalog_version||null,host:require('node:os').hostname(),root:job.root||null,resume:job.resumeId||null,parentJob:job.delegateFrom||null,teamRun:job.teamRun||null,debate:job.debateId||null,job:job.id,request:job.text,agent:job.agent,config,workflow,prompt,
        configVersion:hash(JSON.stringify(config)),workflowVersion:hash(JSON.stringify(workflow)),contextVersion:hash(prompt),
        attachments:(job.attachments||[]).map(a=>{
          const bytes=fs.statSync(a.path).size;
          return {name:a.name,path:a.path,type:a.type,bytes,sha256:objects.putFile(this.db,a.path,bytes)};
        }),base};
      initial.promptSha256=hash(prompt);
      initial.contextVersion=hash(JSON.stringify({prompt:initial.promptSha256,attachments:initial.attachments.map(a=>a.sha256),materials:initial.materials.map(m=>m.sha256)}));
      this.db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,NULL)').run(version,folder,space.project,space.head,now(),JSON.stringify(initial));
      this.studio.runtime.bind(job,version,base);
      const watched=this.watchBegin(job,[folder]);
      if(watched){watched.runs.set(normDir(folder),version);this._runJob.set(version,watched.jobId);}
      this.active.add(version); return version;
    });
  }
  // A missing Codex rollout is discovered after capturing the baseline but
  // before the model can run. Keep that baseline and bind the actual input.
  recoverCodexPrompt(version, job, prompt) {
    if (!this.active.has(version)) return;
    const row = this.db.prepare('SELECT initial FROM runs WHERE id=? AND final IS NULL').get(version);
    if (!row) return;
    const initial = JSON.parse(row.initial);
    if (initial.job !== job.id || initial.agent !== 'codex' || initial.resume !== job.freshFrom) return;
    Object.assign(initial, { root: job.root, freshFrom: job.freshFrom, resume: null, prompt, promptSha256: hash(prompt) });
    initial.contextVersion = hash(JSON.stringify({ prompt: initial.promptSha256,
      attachments: initial.attachments.map(a => a.sha256), materials: initial.materials.map(m => m.sha256) }));
    this.db.prepare('UPDATE runs SET initial=? WHERE id=? AND final IS NULL').run(JSON.stringify(initial), version);
  }
  event(version,type,body) {
    if(!this.active.has(version))return;
    if(type==='file.edited'){
      const source=this.db.prepare("SELECT folder,json_extract(initial,'$.agent') agent FROM runs WHERE id=?").get(version);
      if(!source || typeof body.path!=='string' || !body.path || body.path.includes('\0'))return;
      if(process.platform!=='win32' && path.win32.isAbsolute(body.path) && !path.isAbsolute(body.path))return;
      const target=path.resolve(source.folder,body.path),relative=path.relative(source.folder,target);
      if(!relative || !inside(source.folder,target))return;
      const claimer=this._runJob.get(version);
      const watcher=claimer && (this.watch.get(claimer)||this.recentWatch.get(claimer));
      if(watcher)this._claimInto(watcher,null,target);
      // The edit is claimed above but its event belongs on the separate touched run.
      if(watcher?.scope?.allows(normAbs(target))===false)return;
      const parts=relative.split(path.sep);
      const excluded = snapshotFilter(this, source.folder);
      if (parts.some(name => ignore.has(normDir(name))) || excluded(target, parts)) return;
      // Capture the observers at the instant the tool reports success. An overlapping
      // turn can see earlier/later snapshots, but must not inherit this entire run's edits.
      const entry={source:version,agent:source.agent,file:parts.join('/'),windows:process.platform==='win32'};
      this.db.prepare(`INSERT INTO events(run,at,type,body)
        SELECT id,?,?,? FROM runs WHERE folder=? AND id IN (SELECT value FROM json_each(?))`)
        .run(now(),type,JSON.stringify(entry),source.folder,JSON.stringify([...this.active]));
      return;
    }
    this.db.prepare('INSERT INTO events(run,at,type,body) VALUES(?,?,?,?)').run(version,now(),type,JSON.stringify(body));
  }
  finish(version,job,result) {
    if(!this.active.has(version)) return;
    let autoPushInfo = null;
    this.watchEnd(job,{settle:false});
    try{this.tx(()=>{
      const r=this.record(version);
      let after=null, captureError=job.versionError || '';
      try { after=this.snapshot(r.folder); } catch(e) {captureError=[captureError,e.message].filter(Boolean).join(' · ');}
      if(captureError)job.versionError=captureError;
      const all=after?diff(r.initial.base.files,after.files):[];
      // A studio run works in its own folder; a window turn keeps only the files it wrote itself.
      const attr=job.studio?null:this.attribute(job,r.folder,all);
      const final={at:now(),ok:!!result.ok && !captureError,error:[result.error,captureError].filter(Boolean).join(' · ')||null,
        executionOk:!!result.ok,captureError:captureError||null,answer:result.answer,model:result.model,session:job.sessionId||null,
        usage:result.usage||null,gitHead:gitHead(r.folder),gitCheckpoint:job.snapshot?.commit||null,after,changes:attr?attr.own:all,
        ...(attr?{foreign:attr.foreign,unknown:attr.unknown.map(c=>({file:c.file,change:c.change})),attribution:2}:{})};
      if(attr)this._recordUnattributed(job,r.folder,attr.unknown,attr.related);
      if(job.studio){
        this.db.exec('SAVEPOINT frame_capture');
        try {this.studio.runtime.capture(job,version,after,'end',result);this.db.exec('RELEASE frame_capture');}
        catch(e){this.db.exec('ROLLBACK TO frame_capture; RELEASE frame_capture');job.versionError=e.message;final.ok=false;final.captureError=e.message;final.error=[final.error,e.message].filter(Boolean).join(' · ');}
      }
      this.db.prepare('UPDATE runs SET final=? WHERE id=? AND final IS NULL').run(JSON.stringify(final),version);
      if(job.studio){const assignment=this.db.prepare('SELECT * FROM studio_assignments WHERE run=?').get(version);if(assignment)this.studio.config.observe(r.project,assignment);}
      this.db.prepare('UPDATE spaces SET head=? WHERE folder=?').run(version,r.folder);
      if(final.ok && !job.studio && final.changes?.length){
        autoPushInfo={projectId:r.project,folder:r.folder,runId:version,agents:[turnAgent(job,result)],paths:final.changes.map(c=>c.file),
          reason:autoPushReason(version,r.initial.root||job.root||job.sessionId,job.agent)};
      }
      // Archive lossless plaintext + auto-labels + active pre-edit decisions + FTS5 index + token-drop compaction check
      try {
        const latestRev = job.studio ? (this.db.prepare('SELECT tip FROM studio_tasks WHERE id=?').get(job.studio.task)?.tip || null)
          : (this.db.prepare('SELECT main FROM studio_projects WHERE p=?').get(r.project)?.main || null);
        const evRows = this.db.prepare("SELECT type, body FROM events WHERE run=? AND type IN ('tool.result','job.step') ORDER BY seq LIMIT 60").all(version);
        const toolsText = evRows.map(e => {
          try {
            const b = JSON.parse(e.body);
            if (e.type === 'tool.result') return `[tool:${b.toolId || ''} ${b.state || ''}] ${String(b.output || '').slice(0, 1200)}`;
            if (e.type === 'job.step' && b.step) return `[step:${b.step.tool || b.step.kind || ''}] ${b.step.label || ''} ${String(b.step.detail || '').slice(0, 300)}`;
          } catch {}
          return '';
        }).filter(Boolean).join('\n');
        const convRoot = job.studio ? ('studio-task:' + job.studio.task) : (job.root || job.sessionId || job.resumeId || r.folder);
        this.contextIndex.recordTurn({
          projectId: r.project,
          convRoot,
          parentConv: job.forkFrom || job.crossFrom || null,
          runId: version,
          taskId: job.studio?.task || null,
          revId: latestRev,
          parentRevId: job.studio?.tip || null,
          agent: job.agent,
          requestText: r.initial.request || '',
          answerText: result.answer || '',
          toolsText,
          changedFiles: (final.changes || []).map(c => c.file),
          ok: final.ok
        });
        if (result.usage) {
          this.contextIndex.observeUsage({ projectId: r.project, convRoot, sessionId: job.sessionId || job.resumeId, agent: job.agent, usage: result.usage });
        }
      } catch { /* context archiving must never break run finish */ }
    });}finally{this.active.delete(version);this._runJob.delete(version);if(job.studio)this.db.prepare('DELETE FROM studio_runner_leases WHERE run=? AND worker=?').run(version,this.studio.worker);}
    if(autoPushInfo){
      setImmediate(()=>{
        try{ if(this.db.isOpen) this.studio?.catalog?.runAutoPush(this, autoPushInfo); }
        catch{}
      }).unref();
    }
    this.settleUnattributed();
  }
  detachedVersions() {
    return new Map(this.db.prepare('SELECT version, replacement FROM detached_versions').all().map(d => [d.version, d.replacement]));
  }
  record(version) {
    const r=this.db.prepare('SELECT * FROM runs WHERE id=?').get(version);
    if(!r) throw Error(T('작업 버전을 찾을 수 없습니다'));
    if (this.db.prepare('SELECT 1 FROM detached_versions WHERE version=?').get(version)) r.detached = true;
    r.initial=JSON.parse(r.initial);r.final=JSON.parse(r.final);
    const review = this.review(version);
    if (review) {
      r.reviewedCommits = review.commits;
      r.final.changes = review.changes;
      r.final.unknown = [];
    }
    r.status=r.final?(r.final.ok?'성공':'실패·중단'):(this.active.has(version)?'실행 중':'종료 기록 없음');
    r.events=this.db.prepare('SELECT seq,at,type,body FROM events WHERE run=? ORDER BY seq').all(version).map(e=>({...e,body:JSON.parse(e.body)}));
    const reported=r.events.filter(e=>e.type==='agent.ready').map(e=>e.body);
    r.observedConfigVersion=hash(JSON.stringify({requested:r.initial.configVersion,model:r.final?.model??null,reported}));
    r.children=this.db.prepare("SELECT id,folder,json_extract(initial,'$.agent') agent,substr(json_extract(initial,'$.request'),1,120) request FROM runs WHERE parent=? ORDER BY rowid").all(r.id);
    r.branches=this.db.prepare('SELECT folder,point FROM forks WHERE source=? ORDER BY rowid').all(r.id);
    const {job,parentJob,reviewOf,teamRun,debate,concurrent=[]}=r.initial;
    r.related=this.db.prepare(`SELECT id,json_extract(initial,'$.agent') agent,substr(json_extract(initial,'$.request'),1,120) request
      FROM runs WHERE id<>? AND (json_extract(initial,'$.job') IN (?,?) OR json_extract(initial,'$.parentJob')=?
      OR json_extract(initial,'$.reviewOf')=? OR json_extract(initial,'$.teamRun')=? OR json_extract(initial,'$.debate')=?
      OR id IN (SELECT value FROM json_each(?))) ORDER BY rowid`).all(r.id,parentJob??null,reviewOf??null,job,job,teamRun??null,debate??null,JSON.stringify(concurrent));
    return r;
  }
  list(query='', offset=0, agent='', changedOnly=false, project=''){
    return this.db.prepare(`SELECT r.id,r.project,coalesce(rp.name,r.project) AS projectName,r.parent,r.started,r.folder,
      json_extract(r.initial,'$.agent') agent,json_extract(r.initial,'$.root') root,json_extract(r.final,'$.session') session,
      json_extract(r.initial,'$.captureMode') captureMode,
      substr(json_extract(r.initial,'$.request'),1,200) request,json_extract(r.final,'$.ok') ok,r.owned_changes changes
      FROM visible_work_runs r LEFT JOIN registered_projects rp ON rp.project_id=r.project
      WHERE ${changedOnly ? `(json_array_length(r.owned_changes)>0 ${this.fileJournal ? "OR EXISTS(SELECT 1 FROM file_journal_turns t JOIN file_journal_entries e ON e.turn=t.id WHERE t.run=r.id AND e.source<>'gap' AND e.after_hash IS NOT e.before_hash)" : ''}) AND` : ''} (?='' OR r.project=?) AND (?='' OR json_extract(r.initial,'$.agent')=?) AND
      (?='' OR instr(lower(json_extract(r.initial,'$.request')),lower(?))>0 OR instr(lower(coalesce(rp.name,r.folder)),lower(?))>0 OR EXISTS
        (SELECT 1 FROM json_each(r.owned_changes) c WHERE instr(lower(json_extract(c.value,'$.file')),lower(?))>0))
      ORDER BY r.started DESC, r.rowid DESC LIMIT 200 OFFSET ?`).all(project,project,agent,agent,query,query,query,query,Math.max(0,Math.trunc(Number(offset)||0))).map(r=>({...r,files:JSON.parse(r.changes||'[]').map(c=>c.file),changes:undefined,status:r.ok===null?(this.active.has(r.id)?'실행 중':'종료 기록 없음'):(r.ok?'성공':'실패·중단')}));
  }
  historySummary(){
    const regs = new Map(this.listRegisteredProjects().map(p => [p.project_id, p]));
    const rows = this.db.prepare(`SELECT r.id,r.project,r.folder,coalesce(rp.name,r.project) AS projectName,
      json_extract(r.initial,'$.root') root,json_extract(r.final,'$.session') session,
      json_extract(r.initial,'$.captureMode') captureMode,
      coalesce(json_array_length(r.owned_changes),0) changeCount,r.started
      FROM visible_work_runs r LEFT JOIN registered_projects rp ON rp.project_id=r.project
      WHERE coalesce(json_array_length(r.owned_changes),0) > 0
      ORDER BY r.rowid DESC`).all();
    const bySession = Object.create(null);
    const projMap = new Map();
    for (const p of regs.values()) {
      projMap.set(p.project_id, { project: p.project_id, name: p.name, folder: p.folder, registered: true, trackMode: p.meta?.trackMode || 'full', autoPush: !!p.auto_push, changeRuns: 0, lastAt: null });
    }
    for (const r of rows) {
      const reg = regs.get(r.project);
      const displayName = reg?.name || (r.projectName && r.projectName !== r.project ? r.projectName : path.basename(r.folder || r.project));
      let pm = projMap.get(r.project);
      if (!pm) {
        pm = { project: r.project, name: displayName, folder: r.folder, registered: false, trackMode: r.captureMode || 'touched', autoPush: false, changeRuns: 0, lastAt: null };
        projMap.set(r.project, pm);
      }
      pm.changeRuns++;
      if (!pm.lastAt || String(r.started) > pm.lastAt) pm.lastAt = r.started;
      const keys = [...new Set([r.root, r.session].filter(Boolean))];
      for (const k of keys) {
        const cur = bySession[k] || (bySession[k] = { changeRuns: 0, projects: {} });
        cur.changeRuns++;
        const pe = cur.projects[r.project] || (cur.projects[r.project] = { project: r.project, name: displayName, folder: r.folder, registered: !!reg, count: 0 });
        pe.count++;
      }
    }
    const projects = [...projMap.values()].sort((a, b) => (b.changeRuns - a.changeRuns) || String(b.lastAt || '').localeCompare(String(a.lastAt || '')) || a.name.localeCompare(b.name));
    return { bySession, projects };
  }
  conversationRuns(ids){
    const jsonIds=JSON.stringify(ids);
    return this.db.prepare(`SELECT r.id AS version,r.project,r.folder,coalesce(rp.name,r.project) AS projectName,
      CASE WHEN rp.project_id IS NOT NULL THEN 1 ELSE 0 END AS registered,
      json_extract(r.initial,'$.captureMode') captureMode,
      json_extract(r.initial,'$.job') jobId,json_extract(r.initial,'$.agent') agent,
      json_extract(r.initial,'$.request') request,coalesce(json_extract(r.final,'$.at'),r.started) ts,
      r.started,coalesce(json_extract(r.final,'$.session'),json_extract(r.initial,'$.root')) session_id,
      substr(json_extract(r.final,'$.answer'),1,1600) answer,r.owned_changes changes,
      CASE WHEN json_type(r.final,'$.after.files')='object' AND coalesce(json_array_length(r.initial,'$.base.skipped'),0)=0
        AND coalesce(json_array_length(r.final,'$.after.skipped'),0)=0 THEN 1 ELSE 0 END completeDiff,
      json_extract(r.final,'$.ok') ok,json_extract(r.final,'$.error') error FROM visible_work_runs r
      LEFT JOIN registered_projects rp ON rp.project_id=r.project
      WHERE (coalesce(json_extract(r.final,'$.session'),json_extract(r.initial,'$.root')) IN (SELECT value FROM json_each(?))
        OR json_extract(r.initial,'$.root') IN (SELECT value FROM json_each(?)))`).all(jsonIds,jsonIds)
      .map(({changes,...r})=>({...r,projectName:(r.projectName&&r.projectName!==r.project)?r.projectName:path.basename(r.folder||r.project),changedFiles:changes?JSON.parse(changes).map(c=>c.file):null}));
  }
  definition(version) {
    const r=this.record(version);
    const key=r.initial.base.files['work-context.json'];
    const m=key ? JSON.parse(this.object(key).toString('utf8').replace(/^\uFEFF/,'')) : {};
    const history=this.db.prepare('SELECT id,project,source,parent,created,name,spec FROM definitions WHERE project=? ORDER BY rowid DESC').all(r.project);
    return {base:{agents:m.agents||{},workflow:m.workflow||''},active:m.definition_revision||null,
      history:history.map(row=>({...row,spec:JSON.parse(row.spec)}))};
  }
  saveDefinition(version,input) {
    const r=this.record(version);
    const name=String(input.name||'').trim(), raw=input.spec;
    if(!name || name.length>120 || !raw || typeof raw!=='object') throw Error(T('구성 이름과 내용을 확인하세요'));
    const spec={agents:{},workflow:raw.workflow??''};
    if(typeof spec.workflow!=='string' || spec.workflow.length>8000) throw Error(T('워크플로는 8000자 이하의 문장으로 입력하세요'));
    for(const agent of ['claude','codex','antigravity']) {
      const text=raw.agents?.[agent]??'';
      if(typeof text!=='string' || text.length>8000) throw Error(T('모델별 지침은 8000자 이하로 입력하세요'));
      if(text) spec.agents[agent]=text;
    }
    return this.tx(()=>{
      const parent=input.parent||null, body=JSON.stringify(spec);
      if(parent && !this.db.prepare('SELECT 1 FROM definitions WHERE project=? AND id=?').get(r.project,parent))
        throw Error(T('같은 프로젝트의 구성만 부모로 선택할 수 있습니다'));
      const existing=this.db.prepare('SELECT id FROM definitions WHERE project=? AND source=? AND parent IS ? AND name=? AND spec=?').get(r.project,r.id,parent,name,body);
      if(existing)return existing;
      const revision=id();
      this.db.prepare('INSERT INTO definitions VALUES (?,?,?,?,?,?,?)').run(revision,r.project,r.id,parent,now(),name,body);
      return {id:revision};
    });
  }
  fork(version,point,definitionId=null) {
    const r=this.record(version);
    if(this.active.has(version)) throw Error(T('실행이 끝난 뒤 분기할 수 있습니다'));
    if(!['before','after'].includes(point))throw Error(T('복원 시점을 선택하세요'));
    const snap=point==='before'?r.initial.base:r.final?.after;
    if(!snap)throw Error(T('완전한 체크포인트가 없어 분기할 수 없습니다'));
    // Files the checkpoint could not keep (.env and other secrets by rule, links, files over the size limit) do not block the branch any
    // more: the new folder is made without them and the answer lists them, as work_branch does.
    const preset=definitionId ? this.db.prepare('SELECT id,spec FROM definitions WHERE project=? AND id=?').get(r.project,definitionId) : null;
    if(definitionId && !preset)throw Error(T('프로젝트의 구성 버전을 찾을 수 없습니다'));
    const dir=fs.mkdtempSync(path.join(this.area,'branch-'));
    try {
      for(const rel of snap.dirs||[]){const sub=path.resolve(dir,rel);if(!inside(dir,sub))throw Error(T('잘못된 폴더'));fs.mkdirSync(sub,{recursive:true});}
      for(const [rel,key] of Object.entries(snap.files)) {
        const dest=path.resolve(dir,rel);
        if(!inside(dir,dest))throw Error(T('잘못된 파일 경로'));
        fs.mkdirSync(path.dirname(dest),{recursive:true});objects.restore(this.db,key,dest);
      }
      if(preset) {
        const m=this.manifest(dir),spec=JSON.parse(preset.spec);
        const text=JSON.stringify({...m,project_id:r.project,agents:spec.agents,workflow:spec.workflow,definition_revision:preset.id},null,2);
        if(Buffer.byteLength(text)>65536) throw Error(T('적용 후 프로젝트 정의가 64 KiB를 초과합니다'));
        fs.writeFileSync(path.join(dir,'work-context.json'),text+'\n');
      }
      this.tx(()=>{this.db.prepare('INSERT INTO spaces VALUES (?,?,?)').run(dir,r.project,version);
        this.db.prepare('INSERT INTO forks(folder,point,source) VALUES (?,?,?)').run(dir,point,version);
        this.db.prepare('INSERT INTO pins VALUES (?,?)').run(dir,JSON.stringify(r.initial.materials||[]));});
      return {folder:dir,parent:version,project:r.project,point,...(snap.skipped.length?{notCopied:snap.skipped.slice(0,50),notCopiedCount:snap.skipped.length}:{})};
    } catch(e){fs.rmSync(dir,{recursive:true,force:true});throw e;}
  }
}
module.exports={WorkVersions,diff};
