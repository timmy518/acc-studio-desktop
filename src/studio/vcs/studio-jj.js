'use strict';
// Native Jujutsu (jj) backend: zero-staging commits, real op log / op undo / op restore,
// first-class conflicts, and isolated `jj workspace` management backed by Git.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { findBin } = require('../ops/studio-bins');
const T = require('../core/studio-tree');
const O = require('../core/studio-objects');
const { checkedPath } = require('../core/studio-branch');

const JJ_USER = ['--config', 'user.name=Work Versions', '--config', 'user.email=studio@localhost'];

function jjBin() {
  const bin = findBin('jj');
  if (!bin) throw Error('jj(Jujutsu) 바이너리가 설치되어 있지 않습니다.');
  return bin;
}

function repoDir(s, p) {
  // Keep path short for Windows MAX_PATH (jj creates 128-char hex index segment filenames inside .jj/repo/index/segments/)
  return checkedPath(s.v.state, 'jj', T.digest(Buffer.from(p)).slice(0, 12));
}

function runJj(cwd, args, timeout = 25000) {
  const bin = jjBin();
  const env = { ...process.env, JJ_CONFIG: '', NO_COLOR: '1' };
  return execFileSync(bin, ['--no-pager', '--color=never', ...JJ_USER, ...args], {
    cwd, env, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
  });
}

function checkRevision(value) {
  if (typeof value !== 'string' || !value.trim() || /^\s*-|[\0\r\n]/.test(value)) throw Error('잘못된 jj 리비전 또는 북마크입니다.');
}

function workspacePath(s, p, name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(String(name || ''))) throw Error('잘못된 jj workspace 이름입니다.');
  const key = T.digest(Buffer.from(p)).slice(0, 12);
  const base = path.join(s.v.state, 'jj-workspaces', key);
  const wsRoot = checkedPath(s.v.state, 'jj-workspaces', key, name);
  if (path.dirname(path.resolve(wsRoot)) !== path.resolve(base)) throw Error('잘못된 jj workspace 경로입니다.');
  return wsRoot;
}

function writeTreeFiles(db, files, targetDir) {
  const target = rel => checkedPath(targetDir, ...rel.split('/'));
  checkedPath(targetDir);
  for (const name of Object.keys(files)) {
    if (/^\.jj(?:\/|$)/i.test(name)) throw Error('잘못된 jj 작업 경로입니다.');
    target(T.rel(name));
  }
  // Remove tracked files not in `files` (never touch .jj or .git)
  const expected = new Set(Object.keys(files).map(f => f.toLowerCase()));
  function clean(dir, relPrefix = '') {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!relPrefix && /^\.(jj|git)$/i.test(ent.name)) continue;
      const rel = relPrefix ? relPrefix + '/' + ent.name : ent.name;
      const full = target(rel);
      if (ent.isDirectory()) {
        clean(full, rel);
        target(rel);
        try { if (!fs.readdirSync(full).length) fs.rmdirSync(full); } catch { /* ignore */ }
      } else if (!expected.has(rel.toLowerCase())) {
        fs.rmSync(full, { force: true });
      }
    }
  }
  clean(targetDir);
  for (const [rel, hash] of Object.entries(files)) {
    const dest = target(rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const data = O.read(db, hash);
    if (fs.existsSync(dest)) {
      try {
        const cur = fs.readFileSync(dest);
        if (cur.equals(data)) continue;
      } catch { /* rewrite */ }
      fs.rmSync(target(rel), { force: true });
    }
    fs.writeFileSync(target(rel), data, { flag: 'wx' });
  }
}

function readWorkingTree(db, dir) {
  const files = Object.create(null);
  function walk(cur, prefix = '') {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (!prefix && (ent.name === '.jj' || ent.name === '.git')) continue;
      const full = path.join(cur, ent.name);
      const rel = prefix ? prefix + '/' + ent.name : ent.name;
      if (ent.isDirectory()) walk(full, rel);
      else if (ent.isFile()) files[rel] = O.putFile(db, full, fs.statSync(full).size);
    }
  }
  walk(dir);
  return files;
}

class JjBridge {
  constructor(studio) {
    this.s = studio;
  }

  available() {
    return !!findBin('jj');
  }

  ensure(p) {
    const dir = repoDir(this.s, p);
    if (!fs.existsSync(path.join(dir, '.jj'))) {
      fs.mkdirSync(dir, { recursive: true });
      runJj(dir, ['git', 'init', '--colocate']);
      const main = this.s.project(p).main;
      const tree = this.s.rev(p, main).tree.files;
      writeTreeFiles(this.s.db, tree, dir);
      runJj(dir, ['describe', '-m', 'init main ' + main.slice(0, 8)]);
      runJj(dir, ['bookmark', 'set', 'main', '-r', '@']);
      runJj(dir, ['new', '-m', 'working copy']);
    }
    return dir;
  }

  divergentChanges(p) {
    const dir = this.ensure(p);
    const raw = runJj(dir, ['log', '-r', 'divergent()', '--no-graph', '-T', 'change_id.short() ++ "\t" ++ commit_id.short() ++ "\t" ++ description.first_line() ++ "\n"']).trim();
    if (!raw) return [];
    return raw.split(/\r?\n/).filter(Boolean).map(line => {
      const [changeId, commitId, ...rest] = line.split('\t');
      return { changeId, commitId, description: rest.join('\t') };
    });
  }

  assertNoDivergent(p) {
    const div = this.divergentChanges(p);
    if (div.length) {
      throw Error(`jj 저장소에 divergent change ${div.length}건이 감지되어 작업을 중단했습니다 (${div.slice(0, 4).map(d => d.changeId + '@' + d.commitId).join(', ')}). jj op-restore 또는 해결 후 진행하세요.`);
    }
  }

  syncRevision(p, revId, bookmark = null, message = '', fromRev = null) {
    if (bookmark != null) checkRevision(bookmark);
    if (fromRev != null) checkRevision(fromRev);
    const dir = this.ensure(p);
    this.assertNoDivergent(p);
    const rev = this.s.rev(p, revId);
    if (fromRev) runJj(dir, ['new', fromRev, '-m', 'branch']);
    writeTreeFiles(this.s.db, rev.tree.files, dir);
    const desc = (message || rev.label || 'revision') + ' [' + revId.slice(0, 8) + ']';
    runJj(dir, ['describe', '-m', desc]);
    if (bookmark) runJj(dir, ['bookmark', 'set', bookmark, '-r', '@']);
    const changeId = runJj(dir, ['log', '-r', '@', '--no-graph', '-T', 'change_id.short() ++ " " ++ commit_id.short() ++ " " ++ conflict']).trim();
    runJj(dir, ['new', 'main', '-m', 'next']);
    const [change, commit, conflict] = changeId.split(/\s+/);
    return { repo: dir, changeId: change, commitId: commit, conflict: conflict === 'true', bookmark };
  }

  status(p) {
    const dir = this.ensure(p);
    const st = runJj(dir, ['status']);
    const log = runJj(dir, ['log', '-n', '15', '--no-graph', '-T', 'change_id.short() ++ "\t" ++ commit_id.short() ++ "\t" ++ conflict ++ "\t" ++ description.first_line() ++ "\n"'])
      .trim().split(/\r?\n/).filter(Boolean).map(line => {
        const [changeId, commitId, conflict, ...rest] = line.split('\t');
        return { changeId, commitId, conflict: conflict === 'true', description: rest.join('\t') };
      });
    const bookmarks = runJj(dir, ['bookmark', 'list', '-T', 'name ++ "\t" ++ normal_target.change_id().short() ++ "\n"'])
      .trim().split(/\r?\n/).filter(Boolean).map(l => {
        const [name, changeId] = l.split('\t');
        return { name, changeId };
      });
    const divergent = this.divergentChanges(p);
    return { available: true, repo: dir, statusText: st.trim(), log, bookmarks, divergent, hasDivergent: divergent.length > 0 };
  }

  opLog(p, limit = 30) {
    const dir = this.ensure(p);
    const n = Math.min(Math.max(Number(limit) || 30, 1), 200);
    const raw = runJj(dir, ['op', 'log', '-n', String(n), '--no-graph', '-T', 'id.short(16) ++ "\t" ++ time.start().format("%Y-%m-%dT%H:%M:%S%z") ++ "\t" ++ description ++ "\n"']);
    return raw.trim().split(/\r?\n/).filter(Boolean).map(line => {
      const [id, at, ...desc] = line.split('\t');
      return { id, at, description: desc.join('\t') };
    });
  }

  opUndo(p, steps = 1) {
    const dir = this.ensure(p);
    const count = Math.min(Math.max(Number(steps) || 1, 1), 20);
    if (count === 1) {
      runJj(dir, ['undo']);
    } else {
      const ops = this.opLog(p, count + 2);
      if (ops.length <= count) throw Error('되돌릴 이전 jj 작업 이력이 부족합니다.');
      runJj(dir, ['op', 'restore', ops[count].id]);
    }
    const files = readWorkingTree(this.s.db, dir);
    return { ok: true, ops: this.opLog(p, 10), files };
  }

  opRestore(p, opId) {
    if (!/^[a-f0-9]{6,128}$/i.test(String(opId || ''))) throw Error('유효한 jj operation ID를 입력하세요.');
    const dir = this.ensure(p);
    runJj(dir, ['op', 'restore', opId]);
    const files = readWorkingTree(this.s.db, dir);
    return { ok: true, restoredOp: opId, ops: this.opLog(p, 10), files };
  }

  // Create a native isolated jj workspace (zero-copy git object sharing, no index.lock!)
  createWorkspace(p, name, revExpr = 'main') {
    checkRevision(revExpr);
    const wsRoot = workspacePath(this.s, p, name);
    const dir = this.ensure(p);
    fs.mkdirSync(path.dirname(wsRoot), { recursive: true });
    if (fs.existsSync(wsRoot)) {
      try { runJj(dir, ['workspace', 'forget', '--', name]); } catch { /* ignore */ }
      fs.rmSync(workspacePath(this.s, p, name), { recursive: true, force: true });
    }
    runJj(dir, ['workspace', 'add', '--name', name, '-r', revExpr, wsRoot]);
    return { workspace: name, folder: wsRoot, repo: dir };
  }

  forgetWorkspace(p, name) {
    const wsRoot = workspacePath(this.s, p, name);
    const dir = this.ensure(p);
    try { runJj(dir, ['workspace', 'forget', '--', name]); } catch { /* ignore */ }
    if (fs.existsSync(wsRoot)) fs.rmSync(workspacePath(this.s, p, name), { recursive: true, force: true });
    return { ok: true };
  }

  // Demonstrate & record first-class jj conflict commit between two bookmarks without aborting
  mergeBookmarks(p, leftBookmark, rightBookmark, message = 'jj merge') {
    checkRevision(leftBookmark);
    checkRevision(rightBookmark);
    const dir = this.ensure(p);
    this.assertNoDivergent(p);
    runJj(dir, ['new', leftBookmark, rightBookmark, '-m', message]);
    const info = runJj(dir, ['log', '-r', '@', '--no-graph', '-T', 'change_id.short() ++ "\t" ++ commit_id.short() ++ "\t" ++ conflict']).trim().split('\t');
    const conflict = info[2] === 'true';
    const files = readWorkingTree(this.s.db, dir);
    return { changeId: info[0], commitId: info[1], conflict, status: runJj(dir, ['status']).trim(), files };
  }
}

module.exports = { JjBridge, repoDir, runJj };
