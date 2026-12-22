'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const { bytes, digest, safeHash, selected, excluded, relative, safeFile, hashFile, freeSpace, inventory, readChunk } = require('./workspace-files');

function persist(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flush: true });
  fs.renameSync(tmp, file);
}
function load(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

class WorkspaceServer {
  constructor({ db, stateDir, area, uploads }) {
    this.db = db;
    this.area = fs.realpathSync(area);
    this.uploads = path.resolve(uploads);
    this.stage = path.join(stateDir, 'central-transfers');
    fs.mkdirSync(this.stage, { recursive: true, mode: 0o700 });
    this.locks = new Map();
    this.index = new Map();
    this.recover();
  }

  project(cwd) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw Error(T('프로젝트 폴더를 확인하세요.'));
    const root = fs.realpathSync(cwd);
    const rel = path.relative(this.area, root);
    if (path.resolve(cwd) !== root || !rel || rel === '..' || rel.startsWith('..' + path.sep) ||
      path.isAbsolute(rel) || !fs.statSync(root).isDirectory()) throw Error(T('NAS 프로젝트 폴더 밖에는 쓸 수 없습니다.'));
    return root;
  }

  validatePolicy(p) {
    if (!p || !['copy', 'bound', 'chat', 'hold'].includes(p.mode)) throw Error('Invalid storage policy');
    const worker = String(p.worker || '');
    if (worker && !/^[a-zA-Z0-9_.-]{1,64}$/.test(worker)) throw Error('Invalid worker');
    const binding = p.mode === 'bound' ? String(p.binding || '') : '';
    if (p.mode === 'bound' && (!worker || !/^[a-zA-Z0-9_-]{1,64}$/.test(binding))) throw Error('Choose a worker binding');
    const include = (p.include || []).map(relative);
    const exclude = (p.exclude || []).map(relative);
    const cacheGiB = p.cacheGiB == null || p.cacheGiB === '' ? null : Number(p.cacheGiB);
    if (cacheGiB != null && (!Number.isFinite(cacheGiB) || cacheGiB < 0)) throw Error('Invalid cache budget');
    return { worker, mode: p.mode, binding, include, exclude, cacheGiB, keep: p.mode === 'copy' && !!p.keep };
  }

  async estimate(cwd, raw) {
    const policy = this.validatePolicy(raw);
    const root = this.project(cwd);
    const rows = policy.mode === 'copy' ? await inventory(root, policy, undefined, true) : [];
    return { files: rows.length, bytes: rows.reduce((n, r) => n + r.size, 0) };
  }

  async exclusive(key, fn) {
    const last = this.locks.get(key) || Promise.resolve();
    const here = last.catch(() => {}).then(fn);
    this.locks.set(key, here);
    try { return await here; }
    finally { if (this.locks.get(key) === here) this.locks.delete(key); }
  }

  async manifest(dir, job, policy) {
    if (this.index.has(dir)) return this.index.get(dir);
    const where = path.join(dir, 'base.json');
    if (!fs.existsSync(where)) {
      const files = policy.mode === 'copy' ? await inventory(this.project(job.cwd), policy) : [];
      const attachments = [];
      for (const a of job.attachments || []) {
        const source = fs.realpathSync(a.path);
        const rel = path.relative(fs.realpathSync(this.uploads), source);
        if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) throw Error('Attachment outside uploads');
        const st = fs.statSync(source);
        attachments.push({ path: a.path, type: a.type, name: a.name, size: st.size, hash: await hashFile(source) });
      }
      persist(where, { files, attachments });
    }
    const m = load(where);
    this.index.set(dir, m);
    return m;
  }

  committed(id) { return this.db.prepare('SELECT manifest FROM central_commits WHERE task=?').get(id); }

  async transfer(job, task, b) {
    const id = task.taskId;
    if (!/^ct-[a-f0-9-]+$/.test(id) || !task.central || !job || job.stopped || job.status === 'done')
      throw Error(T('유효한 작업이 아닙니다.'));
    const dir = path.join(this.stage, id);
    const policy = task.central.policy;
    return this.exclusive(id, async () => {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const base = await this.manifest(dir, job, policy);
      if (b.op === 'list') {
        if (!b.paged) return base;
        // Page large inventories separately from file bytes. A new client
        // advertises paging explicitly so an older client still gets its list.
        const offset = b.offset ?? 0, count = base.files.length + base.attachments.length;
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > count) throw Error('Invalid inventory position');
        const end = Math.min(offset + 512, count);
        return { files: base.files.slice(offset, end),
          attachments: base.attachments.slice(Math.max(0, offset - base.files.length), Math.max(0, end - base.files.length)),
          next: end < count ? end : null, bundles: true };
      }
      if (b.op === 'bundle') {
        // One round trip for many small source files over a distant link.
        // No arbitrary paths and no unbounded response if an original changes.
        if (!Array.isArray(b.indexes) || !b.indexes.length || b.indexes.length > 128) throw Error('Invalid file bundle');
        const root = this.project(job.cwd);
        const files = [];
        let total = 0;
        for (const i of b.indexes) {
          const row = base.files[i];
          if (!Number.isSafeInteger(i) || !row || (total += row.size) > bytes) throw Error('Invalid bundle range');
          const buf = await readChunk(safeFile(root, row.name), 0, row.size);
          if (buf.length !== row.size || digest(buf) !== row.hash)
            throw Error(T('가져오는 동안 원본이 변경되었습니다. 다시 시도하세요.'));
          files.push(buf.toString('base64'));
        }
        return { files };
      }
      if (b.op === 'get') {
        const r = (b.attachment ? base.attachments : base.files)[b.index];
        if (!Number.isSafeInteger(b.index) || !r || !Number.isSafeInteger(b.offset) || b.offset < 0 || b.offset > r.size)
          throw Error('Invalid transfer range');
        let file;
        if (b.attachment) {
          file = fs.realpathSync(r.path);
          const rel = path.relative(fs.realpathSync(this.uploads), file);
          if (rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Invalid upload');
        } else file = safeFile(this.project(job.cwd), r.name);
        const data = await readChunk(file, b.offset);
        return { data: data.toString('base64') };
      }
      if (!['copy', 'chat'].includes(policy.mode) || job.mode === 'readonly' || job.mode === 'plan') throw Error('Not a write checkout');
      const root = this.project(job.cwd);
      if (b.op === 'put') {
        if (!safeHash(b.hash) || typeof b.data !== 'string' || !Number.isSafeInteger(b.offset) ||
          !Number.isSafeInteger(b.size) || b.size < 0 || b.offset < 0) throw Error('Invalid transfer header');
        const part = Buffer.from(b.data, 'base64');
        if (part.length > bytes || part.length + b.offset > b.size) throw Error('Invalid transfer chunk');
        const file = path.join(dir, b.hash);
        const offset = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
        if (offset === b.offset) {
          freeSpace(dir, part.length);
          fs.appendFileSync(file, part, { mode: 0o600 });
        } else if (offset < b.offset || offset > b.size) throw Error('Out of order');
        return { next: fs.statSync(file).size };
      }
      if (b.op === 'changes') {
        if (!Number.isSafeInteger(b.page) || b.page < 0 || !Array.isArray(b.rows)) throw Error('Invalid patch page');
        persist(path.join(dir, 'delta-' + b.page + '.json'), b.rows);
        return { ok: true };
      }
      if (b.op !== 'commit' || !Number.isSafeInteger(b.pages) || b.pages < 0) throw Error('Invalid operation');
      const edits = [];
      for (let i = 0; i < b.pages; i++) {
        const rows = load(path.join(dir, 'delta-' + i + '.json'));
        for (const r of rows) edits.push(r);
      }
      if (digest(JSON.stringify(edits)) !== b.digest) throw Error('Incomplete patch');
      return this.exclusive('publish', () => this.publish({ root, dir, job, policy, task, base, edits, signature: b.digest }));
    });
  }

  async publish({ root, dir, job, policy, task, base, edits, signature }) {
    const id = task.taskId;
    const applied = this.committed(id);
    if (applied) {
      if (applied.manifest !== signature) throw Error('Another result was already committed');
      return { applied: true };
    }
    const initial = new Map(base.files.map(f => [f.name, f]));
    const seen = new Set(), plan = [];
    for (const edit of edits) {
      const name = relative(edit.name);
      const folded = name.toLowerCase().normalize('NFC');
      if (seen.has(folded) || !selected(name, policy.include) || excluded(name, policy.exclude)) throw Error('Invalid patch path');
      seen.add(folded);
      const prior = initial.get(name);
      const file = safeFile(root, name);
      const current = fs.statSync(file, { throwIfNoEntry: false });
      if ((prior?.hash || null) !== (current ? await hashFile(file) : null))
        throw Error(T('다른 기기가 먼저 변경했습니다. 원본과 미반영 작업을 보존했습니다. {0}', name));
      if (edit.hash !== null) {
        if (!safeHash(edit.hash) || await hashFile(path.join(dir, edit.hash)) !== edit.hash) throw Error('Content hash mismatch');
      } else if (!prior) throw Error('Untracked deletion');
      plan.push({ name, before: prior?.hash || null, hash: edit.hash, mode: current?.mode || (edit.executable ? 0o755 : 0o644),
        stamp: current ? [current.ino, current.mtimeMs, current.size] : null });
    }
    if (job.stopped || job.status === 'done' || task.status !== 'running') throw Error('Cancelled checkout');
    // Prepare replacements first. Protect the original tree if storage runs out.
    for (const [i, change] of plan.entries()) {
      if (!change.hash) continue;
      const tmp = path.join(dir, 'new-' + i);
      fs.copyFileSync(path.join(dir, change.hash), tmp, fs.constants.COPYFILE_FICLONE);
      fs.chmodSync(tmp, change.mode);
    }
    const undo = { id, root, plan };
    const file = path.join(dir, 'undo.json');
    persist(file, undo);
    try {
      // No awaits in this section: no other HTTP request can observe a partial application.
      for (const [i, change] of plan.entries()) {
        const dest = safeFile(root, change.name);
        const check = fs.statSync(dest, { throwIfNoEntry: false });
        if (JSON.stringify(check ? [check.ino, check.mtimeMs, check.size] : null) !== JSON.stringify(change.stamp)) throw Error('Concurrent project update');
        if (check) fs.renameSync(dest, path.join(dir, 'old-' + i));
        else fs.mkdirSync(path.dirname(dest), { recursive: true });
        if (change.hash) fs.renameSync(path.join(dir, 'new-' + i), dest);
      }
      this.db.prepare('INSERT INTO central_commits VALUES (?,?,?)').run(id, signature, new Date().toISOString());
    } catch (err) {
      this.undo(dir, undo);
      throw err;
    }
    fs.unlinkSync(file);
    return { applied: true, changes: plan.length };
  }

  undo(dir, { root, plan }) {
    this.project(root);
    for (let i = plan.length - 1; i >= 0; i--) {
      const change = plan[i], dest = safeFile(root, change.name);
      const old = path.join(dir, 'old-' + i);
      if (fs.existsSync(old)) fs.renameSync(old, dest);
      else if (!change.before && change.hash && !fs.existsSync(path.join(dir, 'new-' + i)) && fs.existsSync(dest))
        fs.renameSync(dest, path.join(dir, 'new-' + i));
    }
    fs.unlinkSync(path.join(dir, 'undo.json'));
  }

  recover() {
    for (const name of fs.readdirSync(this.stage)) {
      if (!/^ct-[a-f0-9-]+$/.test(name)) continue;
      const dir = path.join(this.stage, name), undo = path.join(dir, 'undo.json');
      if (fs.existsSync(undo)) {
        if (this.committed(name)) fs.unlinkSync(undo);
        else this.undo(dir, load(undo));
      }
    }
  }

  release(task, ok) {
    if (!/^ct-[a-f0-9-]+$/.test(task.taskId)) return;
    const dir = path.join(this.stage, task.taskId);
    this.index.delete(dir);
    if (ok && !fs.existsSync(path.join(dir, 'undo.json'))) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { WorkspaceServer };
