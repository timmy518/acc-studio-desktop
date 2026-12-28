'use strict';
// Git snapshots own their persisted records. Live server callbacks keep restore
// guards and conversation ownership current without retaining a startup copy.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Validate Git's relative path and every existing component, including the
// destination. A symlink may have replaced a directory since the snapshot.
function restorePath(repo, relative) {
  const parts = relative.split('/');
  if (path.isAbsolute(relative) || /[:\\]/.test(relative) || parts.some(p => !p || p === '.' || p === '..')) return null;
  let current = path.resolve(repo);
  if (fs.lstatSync(current).isSymbolicLink()) return null;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return null;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return current;
}

// Count every NUL-delimited status/path pair, decoding only the paths that
// preview or restore will consume. Neither newlines nor tabs delimit Git paths.
function readChanges(out, limit) {
  const changes = [];
  let total = 0, status = null;
  for (let start = 0; start < out.length;) {
    let end = out.indexOf(0, start);
    if (end < 0) end = out.length;
    if (end !== start) {
      if (status === null) status = String.fromCharCode(out[start]);
      else {
        if (total < limit) changes.push({ status, path: out.toString('utf8', start, end) });
        total++;
        status = null;
      }
    }
    start = end + 1;
  }
  return { changes, total };
}

function createSnapshots({ stateDir, git, T, activeJobs, norm, holdWork, rootOf, broadcast }) {
  const SNAP_FILE = path.join(stateDir, 'snapshots.json');
  // ---------- snapshots: before a turn that may edit files, the working folder (a git work tree) is saved as a commit under refs/agent-chat/*;
  // any turn can later be undone file-wise (commits and branches are left alone; the state right before an undo is saved too) ----------
  let snapshots = [];
  try { snapshots = JSON.parse(fs.readFileSync(SNAP_FILE, 'utf8')); if (!Array.isArray(snapshots)) snapshots = []; } catch (e) { /* none yet */ }
  function saveSnapshots() { try { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(SNAP_FILE, JSON.stringify(snapshots.slice(-2000), null, 1)); } catch (e) { /* ignore */ } }
  const GIT_ID = { GIT_AUTHOR_NAME: 'agent-chat', GIT_AUTHOR_EMAIL: 'agent-chat@localhost', GIT_COMMITTER_NAME: 'agent-chat', GIT_COMMITTER_EMAIL: 'agent-chat@localhost' };
  async function takeSnapshot(cwd, meta) {
    if (!cwd || !fs.existsSync(cwd)) return { skipped: T('폴더가 없습니다') };
    const top = await git(['rev-parse', '--show-toplevel'], { cwd });
    if (top.code !== 0) return { skipped: /설치/.test(top.err) ? top.err : T('git 저장소가 아닙니다') };
    const repo = top.out.toString('utf8').trim().replace(/\\/g, '/');
    const idx = path.join(os.tmpdir(), `agentchat-idx-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    const env = { ...GIT_ID, GIT_INDEX_FILE: idx };
    try {
      const add = await git(['add', '-A', '--', '.'], { cwd: repo, env, timeout: 180000 });
      if (add.code !== 0) return { skipped: T('git add 실패: {0}', add.err.slice(0, 200)) };
      const wt = await git(['write-tree'], { cwd: repo, env }); if (wt.code !== 0) return { skipped: T('write-tree 실패: {0}', wt.err.slice(0, 200)) };
      const tree = wt.out.toString('utf8').trim();
      const sameTree = s => s.repo === repo && s.tree === tree;
      let last = snapshots.findLast(sameTree);
      let parent = null;
      if (!last?.commit) {
        const head = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: repo });
        parent = head.code === 0 ? head.out.toString('utf8').trim() : null;
        // Another turn may have saved the tree while HEAD was being resolved.
        last = snapshots.findLast(sameTree);
      }
      let commit = last ? last.commit : null;
      if (!commit) {
        const ct = await git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `agent-chat snapshot: ${String(meta.text || meta.kind || '').slice(0, 80)}`], { cwd: repo, env });
        if (ct.code !== 0) return { skipped: T('commit-tree 실패: {0}', ct.err.slice(0, 200)) };
        commit = ct.out.toString('utf8').trim();
      }
      const rec = { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, ts: new Date().toISOString(), repo, cwd: String(cwd).replace(/\\/g, '/'), tree, commit, same: !!last, ...meta };
      delete rec.noRecord;
      if (!meta.noRecord) { await git(['update-ref', `refs/agent-chat/${rec.id}`, commit], { cwd: repo }); snapshots.push(rec); saveSnapshots(); }
      return rec;
    } finally { try { fs.unlinkSync(idx); } catch (e) { /* none */ } }
  }
  // A restart in the middle of a restore would leave the folder half restored, so a restore counts as work under way.
  async function restoreSnapshot(id, dry) {
    if (dry) return restoreSnapshotNow(id, true);
    const snap = snapshots.find(x => x.id === id), owner = snap && (snap.root || snap.sessionId);
    const release = holdWork(T('파일을 되돌리는 중입니다. 끝난 뒤 다시 시작하세요'), owner ? rootOf(owner) : null);
    try { return await restoreSnapshotNow(id, false); } finally { release(); }
  }
  async function restoreSnapshotNow(id, dry) {
    const s = snapshots.find(x => x.id === id); if (!s) return { error: T('스냅샷이 없습니다') };
    if (!fs.existsSync(s.repo)) return { error: T('폴더가 없습니다: {0}', s.repo) };
    if (activeJobs().some(j => norm(j.cwd).startsWith(norm(s.repo)))) return { error: T('이 폴더에서 작업이 진행 중입니다. 끝난 뒤 되돌리세요.') };
    const cur = await takeSnapshot(s.repo, dry ? { kind: 'preview', noRecord: true } : { kind: 'before-restore', text: `되돌리기 직전 상태 (${s.commit.slice(0, 7)} 로 되돌리기 전)`, sessionId: s.sessionId || null, root: s.root || null });
    if (cur.skipped) return { error: cur.skipped };
    const diff = await git(['diff', '--name-status', '--no-renames', '-z', s.commit, cur.commit], { cwd: s.repo });
    if (diff.code !== 0) return { error: T('git diff 실패: {0}', diff.err.slice(0, 200)) };
    const { changes, total } = readChanges(diff.out, dry ? 500 : 5000);
    if (dry) return { ok: true, dry: true, snapshot: s, changes, total };
    let restored = 0, deleted = 0; const errors = [];
    for (const c of changes) {
      try {
        const abs = restorePath(s.repo, c.path);
        if (!abs) { errors.push(c.path); continue; }
        if (c.status === 'A') { fs.rmSync(abs, { force: true }); deleted++; }
        else {
          const blob = await git(['cat-file', 'blob', `${s.commit}:${c.path}`], { cwd: s.repo });
          // Git ran asynchronously. Check again immediately before touching the tree.
          if (blob.code !== 0 || !restorePath(s.repo, c.path)) { errors.push(c.path); continue; }
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, blob.out, { flag: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0) });
          restored++;
        }
      } catch (e) { errors.push(`${c.path}: ${e.message}`); }
    }
    s.restoredAt = new Date().toISOString(); saveSnapshots();
    broadcast('snapshot.restored', { id: s.id, repo: s.repo, restored, deleted, undo: cur.id });
    return { ok: true, restored, deleted, errors: errors.slice(0, 20), total, undo: cur.id };
  }
  // refs older than 45 days are dropped so the repositories do not keep every old tree forever
  async function pruneSnapshots() {
    const cutoff = Date.now() - 45 * 86400000; const old = snapshots.filter(s => new Date(s.ts).getTime() < cutoff);
    for (const s of old) { try { await git(['update-ref', '-d', `refs/agent-chat/${s.id}`], { cwd: s.repo }); } catch (e) { /* ignore */ } }
    if (old.length) { snapshots = snapshots.filter(s => new Date(s.ts).getTime() >= cutoff); saveSnapshots(); }
  }

  // Read the current array even after pruning replaces it. Records remain mutable
  // so a completed turn can attach its final session and conversation IDs.
  return { list: () => snapshots, saveSnapshots, takeSnapshot, restoreSnapshot, pruneSnapshots };
}

module.exports = { createSnapshots };
