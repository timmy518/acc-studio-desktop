'use strict';
// Branches for several models sharing one project, driven only by the models: the work_branch tool (hooks/agentchat-mcp.js)
// through POST /api/work-branch in live-view.js. People have no page for it (the studio page is closed unless WORK_STUDIO_UI=1).
// The folder the calling turn works in is the main line. A branch is a copy of that folder as it is at fork time, owned by
// one model (a studio task with a checkout folder); the owner works in the copy through branch turns, which have work_version.
// Merging applies the branch's changes to the folder with a three-way merge against the folder as it is now.
// src/server/work-branch.js checks the turn's permissions, asks for approval when needed and runs the checks.
// This module writes the files. The studio's main follows the folder, so it records every fork and merge.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const T = require('./studio-tree'), objects = require('./studio-objects');
const i18n = require('../../server/i18n'); // a branch's default title is in the window's language
const AGENTS = ['claude', 'codex', 'antigravity'];
const own = T.own;
const sameFiles = (a, b) => { const ka = Object.keys(a); return ka.length === Object.keys(b).length && ka.every(k => own(b, k) === a[k]); };
const changedPaths = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => own(a, k) !== own(b, k)).sort();

// The project the calling turn's folder belongs to. A branch copy is not a main line: its turns use work_version.
function projectOf(v, cwd) {
  const folder = fs.realpathSync(cwd);
  if (v.db.prepare('SELECT 1 FROM studio_checkouts WHERE folder=?').get(folder)) throw Error('분기 사본 안에서 도는 턴이다. 분기 안에서는 work_version을 쓰고, 분기 만들기·합치기는 원래 프로젝트 폴더의 턴이 한다.');
  let p = null;
  try { p = v.manifest(folder).project_id || null; } catch (e) { /* not a declared project */ }
  if (!p) p = v.db.prepare('SELECT project FROM spaces WHERE folder=?').get(folder)?.project || null;
  if (!p) throw Error('이 폴더는 작업 기록에 등록된 프로젝트가 아니라 분기를 쓸 수 없다.');
  return { p, folder };
}
function branchOf(v, p, ref) {
  const id = String(ref || '').trim().toLowerCase();
  if (!/^[0-9a-f-]{8,36}$/.test(id)) throw Error('branch에 분기 id(앞 8자 이상)를 넣어라. 목록은 status로 본다.');
  const rows = v.db.prepare('SELECT * FROM studio_tasks WHERE p=? AND id LIKE ? ORDER BY rowid DESC LIMIT 2').all(p, id + '%');
  if (!rows.length) throw Error('이 프로젝트에 그런 분기가 없다: ' + id);
  if (rows.length > 1 && rows[0].id !== id) throw Error('id 앞부분이 여러 분기와 겹친다. 더 길게 적어라.');
  return rows[0];
}
// Make the studio's main equal to the folder (a new revision only when the files differ); returns the main revision id.
function syncMain(v, p, files, by, folder) {
  const s = v.studio, proj = v.db.prepare('SELECT * FROM studio_projects WHERE p=?').get(p);
  if (!proj) {
    const id = s.revision(p, null, { files, context: Object.create(null) }, '프로젝트 폴더 기준', null, null, { point: 'folder', folder, by });
    v.db.prepare('INSERT INTO studio_projects VALUES(?,?,?)').run(p, id, by || id);
    s.op(p, 'main', null, id, null, null, 'initialize');
    return id;
  }
  const main = s.rev(p, proj.main);
  if (sameFiles(main.tree.files, files)) return proj.main;
  const id = s.revision(p, proj.main, { files, context: main.tree.context }, '프로젝트 폴더 반영', null, null, { point: 'folder', folder, by });
  v.db.prepare('UPDATE studio_projects SET main=? WHERE p=?').run(id, p);
  s.op(p, 'main', proj.main, id, null, null, 'folder');
  return id;
}
function fork(v, { p, folder, record, owner, title }) {
  if (!AGENTS.includes(owner)) throw Error('agent에 분기를 맡을 모델(claude/codex/antigravity)을 넣어라.');
  const s = v.studio, now = v.snapshot(folder, true);
  const name = (String(title || '').trim() || owner + (i18n.current() === 'en' ? ' branch' : ' 분기')).slice(0, 180);
  const t = v.tx(() => { syncMain(v, p, now.files, record.id, folder); return s.makeTask({ ...record, project: p }, { owner, title: name }); });
  let out;
  try { out = v.tx(() => s.checkout(s.task(p, t.id))); }
  catch (e) { v.db.prepare("UPDATE studio_tasks SET state='archived' WHERE id=?").run(t.id); throw Error('분기 사본을 만들지 못했다: ' + e.message); }
  return { branch: t.id, owner, title: t.title, folder: out.folder, files: Object.keys(now.files).length, ...(now.skipped.length ? { notCopied: now.skipped.slice(0, 20) } : {}) };
}
// The copy a branch turn runs in; made again when it is gone or no longer matches the branch.
function ensureCheckout(v, p, t) {
  const s = v.studio;
  if (t.folder && fs.existsSync(t.folder)) {
    const c = v.db.prepare('SELECT tip FROM studio_checkouts WHERE folder=?').get(t.folder);
    if (c && c.tip === t.tip) return t.folder;
    v.db.prepare('UPDATE studio_tasks SET folder=NULL WHERE id=?').run(t.id);
  }
  return v.tx(() => s.checkout(s.task(p, t.id))).folder;
}
function status(v, p) {
  const s = v.studio, now = Date.now();
  const branches = v.db.prepare('SELECT * FROM studio_tasks WHERE p=? ORDER BY rowid DESC LIMIT 30').all(p).map(t => {
    const b = { branch: t.id, title: t.title, owner: t.owner, state: t.state };
    if (t.state === 'open') {
      try { b.changed = changedPaths(s.rev(p, t.base).tree.files, s.rev(p, t.tip).tree.files).length; } catch (e) { /* unreadable revision */ }
      b.folder = t.folder || null;
      b.running = !!v.db.prepare('SELECT 1 FROM studio_runner_leases WHERE task=? AND until>?').get(t.id, now);
    }
    return b;
  });
  return { project: p, open: branches.filter(b => b.state === 'open').length, branches };
}
function diff(v, p, t, file) {
  const s = v.studio, base = s.rev(p, t.base).tree, tip = s.rev(p, t.tip).tree;
  if (!file) return { branch: t.id, title: t.title, owner: t.owner, state: t.state, files: changedPaths(base.files, tip.files).map(f => ({ path: f, change: !own(base.files, f) ? '추가' : !own(tip.files, f) ? '삭제' : '수정' })) };
  const r = require('../../versions/work-diff').workDiff(v.db, null, new URLSearchParams({ view: 'patch', path: T.rel(String(file)), offset: '0' }), [base, tip]);
  if (r && typeof r.patch === 'string' && r.patch.length > 24000) r.patch = r.patch.slice(0, 24000) + '\n…(이하 생략)';
  return r;
}
// New paths the project's own .gitignore excludes are not written into the folder (build output made in the copy, local settings).
function gitIgnored(folder, paths) {
  if (!paths.length || !fs.existsSync(path.join(folder, '.git'))) return new Set();
  const r = spawnSync('git', ['-c', 'safe.directory=*', '-C', folder, 'check-ignore', '--no-index', '-z', '--stdin'], { input: paths.join('\0') + '\0', windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  if (r.error || ![0, 1].includes(r.status)) return new Set();
  return new Set(String(r.stdout || '').split('\0').filter(Boolean).map(x => x.split('\\').join('/')));
}
// Everything a merge needs, nothing written yet. Returns { conflicts } when the two sides changed the same place and no choice settles it.
function prepareMerge(v, { p, folder, t, choices }) {
  const s = v.studio;
  if (t.state !== 'open') throw Error(`열린 분기만 합칠 수 있다 (지금 상태: ${t.state})`);
  s.idle(t, true);
  if (t.folder && fs.existsSync(t.folder)) { // edits made in the copy outside a branch turn belong to the branch too
    try { v.tx(() => s.runtime.checkpoint(s.task(p, t.id))); } catch (e) { throw Error('분기 사본을 기록하지 못해 합치지 않았다(비밀 파일·링크·크기 한도 파일이 있으면 지워라): ' + e.message); }
    t = s.task(p, t.id);
  }
  const base = s.rev(p, t.base).tree, task = s.rev(p, t.tip).tree;
  const now = v.snapshot(folder, true);
  const mainId = v.db.prepare('SELECT main FROM studio_projects WHERE p=?').get(p)?.main;
  const ours = { files: now.files, context: mainId ? s.rev(p, mainId).tree.context : Object.create(null) };
  const merged = v.tx(() => T.threeWay(v, base, ours, task));
  const left = [];
  for (const c of merged.conflicts) {
    const ch = (choices || []).find(x => x && String(x.path) === c.name && (x.kind || 'files') === c.kind);
    if (!ch) { left.push(c); continue; }
    const use = String(ch.use || '');
    let key;
    if (use === 'folder') key = c.main; else if (use === 'branch') key = c.task; else if (use === 'base') key = c.base;
    else if (use === 'text') key = v.put(Buffer.from(String(ch.text ?? ''), 'utf8'));
    else throw Error('choices의 use는 folder·branch·base·text 중 하나다 · ' + c.name);
    if (key) merged.tree[c.kind][c.name] = key; else delete merged.tree[c.kind][c.name];
  }
  if (left.length) return { conflicts: left.map(c => ({ path: c.name, ...(c.kind !== 'files' ? { kind: c.kind } : {}), reason: c.reason || '양쪽이 같은 곳을 바꿨다', ...(c.conflictText ? { text: String(c.conflictText).slice(0, 6000) } : {}) })) };
  const ignored = gitIgnored(folder, Object.keys(merged.tree.files).filter(k => !own(ours.files, k)));
  for (const k of ignored) delete merged.tree.files[k];
  T.valid(merged.tree.files);
  s.assertClaims(t, ours, merged.tree);
  return { t, ours, merged: merged.tree, changed: changedPaths(ours.files, merged.tree.files), folderFiles: now.files, ignored: [...ignored] };
}
// Check both the working folder and the leaf, including broken links. Recheck
// immediately before mutations, including rollback after a partial merge.
function checkedPath(folder, ...parts) {
  let dest = folder;
  for (const part of ['', ...parts]) {
    if (part) dest = path.join(dest, part);
    if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw Error('심볼릭 링크는 작업할 수 없습니다.');
    }
  }
  return dest;
}

// Write a prepared merge into the folder (only if the folder is still what the merge was computed against) and record it.
function applyMerge(v, { p, folder, prep, evidence, approvedBy, by }) {
  const s = v.studio, t = prep.t;
  const destination = name => checkedPath(folder, ...T.rel(name).split('/'));
  for (const name of prep.changed) destination(name);
  if (!sameFiles(v.snapshot(folder, true).files, prep.folderFiles)) throw Error('검사하는 동안 프로젝트 폴더가 바뀌었다. merge를 다시 불러라.');
  // Every file about to change is copied aside first. If writing stops half-way (a locked file, a full disk), the files already written
  // are put back, so the folder is never left half merged.
  const keep = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-merge-')), kept = new Map();
  try {
    for (const name of prep.changed) {
      const dest = destination(name);
      if (fs.existsSync(dest)) { const copy = path.join(keep, String(kept.size)); fs.copyFileSync(dest, copy); kept.set(name, copy); } else kept.set(name, null);
    }
  } catch (e) { fs.rmSync(keep, { recursive: true, force: true }); throw Error(`합치기 전에 바뀔 파일을 보관하지 못해 합치지 않았다: ${e.message}`); }
  const written = [], removed = [];
  try {
    for (const name of prep.changed) {
      const dest = destination(name), key = own(prep.merged.files, name);
      if (key) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = name + '.wb-' + crypto.randomBytes(8).toString('hex') + '.tmp';
        try {
          objects.restore(v.db, key, destination(tmp));
          fs.renameSync(destination(tmp), destination(name));
        } catch (e) {
          try { fs.rmSync(destination(tmp), { force: true }); } catch { /* gone or unsafe */ }
          throw e;
        }
        written.push(name);
      } else {
        try { fs.unlinkSync(dest); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        removed.push(name);
      }
    }
  } catch (e) {
    const stuck = [];
    for (const name of [...written, ...removed].reverse()) {
      const copy = kept.get(name);
      try {
        if (copy) {
          fs.mkdirSync(path.dirname(destination(name)), { recursive: true });
          fs.copyFileSync(copy, destination(name));
        } else fs.rmSync(destination(name), { force: true });
      } catch { stuck.push(name); }
    }
    if (stuck.length) {
      const recovery = stuck.slice(0, 20).map(name => kept.get(name) ? `${name} (${path.basename(kept.get(name))})` : name);
      throw Error(`프로젝트 폴더에 쓰다가 멈췄고, ${stuck.length}개를 되돌리지 못했다. 복구 폴더 ${keep} · ${recovery.join(', ')} · ${e.message}`);
    }
    fs.rmSync(keep, { recursive: true, force: true });
    throw Error(`프로젝트 폴더에 쓰다가 멈춰서, 쓴 파일 ${written.length + removed.length}개를 원래대로 되돌렸다(폴더는 합치기 전 그대로다): ${e.message}`);
  }
  fs.rmSync(keep, { recursive: true, force: true });
  let before, tip;
  v.tx(() => {
    before = syncMain(v, p, prep.folderFiles, by, folder);
    tip = s.revision(p, before, prep.merged, '합치기 · ' + t.title, null, t.tip, { point: 'folder', folder, branch: t.id, owner: t.owner, approvedBy, checks: evidence.steps || null });
    v.db.prepare('UPDATE studio_projects SET main=? WHERE p=?').run(tip, p);
    v.db.prepare("UPDATE studio_tasks SET state='merged',folder=NULL WHERE id=?").run(t.id);
    v.db.prepare('DELETE FROM studio_claims WHERE task=?').run(t.id);
    s.op(p, 'main', before, tip, null, null, 'merge');
  });
  try {
    v.contextIndex?.recordStudioEvent({ projectId: p, taskId: null, revId: tip, parentRevId: before, actor: 'merge',
      title: `[분기 합치기] ${t.title} → 프로젝트 폴더 (분기 ${t.id.slice(0, 8)}, 담당 ${t.owner})`,
      detail: `바뀐 파일 ${prep.changed.length}개: ${prep.changed.slice(0, 20).join(', ')}\n승인: ${approvedBy}`,
      changedFiles: prep.changed, extraLabels: ['merge', 'decision', 'code_change'] });
  } catch (e) { /* the index is a convenience */ }
  const removedCopy = removeCheckout(v, t.folder);
  return { branch: t.id, title: t.title, owner: t.owner, written, removed, ...(prep.ignored.length ? { notWritten: prep.ignored } : {}), checks: (evidence.steps || []).map(x => `${x.name}: ${x.ok ? '통과' : '실패'}`), approvedBy, removedCopy };
}
function removeCheckout(v, folder) {
  if (!folder) return false;
  let real; try { real = fs.realpathSync(folder); } catch (e) { return false; }
  if (path.dirname(real) !== v.area || !/^agent-/.test(path.basename(real))) return false;
  v.db.prepare('DELETE FROM studio_checkouts WHERE folder IN (?,?)').run(folder, real);
  try { fs.rmSync(real, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { return false; } // a file just written may be held a moment (antivirus scan)
  return !fs.existsSync(real);
}
function close(v, p, t) {
  const s = v.studio;
  if (t.state === 'open') {
    s.idle(t, true);
    v.tx(() => {
      v.db.prepare("UPDATE studio_queue SET status='cancelled' WHERE task=? AND status IN ('pending','testing','conflict')").run(t.id);
      v.db.prepare("UPDATE studio_tasks SET state='archived',folder=NULL WHERE id=?").run(t.id);
      v.db.prepare('DELETE FROM studio_claims WHERE task=?').run(t.id);
      v.db.prepare('DELETE FROM studio_mounts WHERE task=?').run(t.id);
      s.op(p, t.id, t.tip, t.tip, t.base, t.base, 'archive');
    });
  }
  return { branch: t.id, state: t.state === 'open' ? 'archived' : t.state, removedCopy: removeCheckout(v, t.folder) };
}
function specOf(v, p) {
  try { const stable = v.studio.config.channel(p).stable; return stable ? (v.studio.config.draft(p, stable).spec || {}) : {}; } catch (e) { return {}; }
}
// A project without tests still gets the path, security and syntax checks; one that sets allowNoTests: false must have tests.
function gateSpec(spec) {
  const gates = { ...(spec.gates || {}) };
  if (gates.allowNoTests === undefined) gates.allowNoTests = true;
  return { ...spec, gates };
}
module.exports = { checkedPath, projectOf, branchOf, fork, ensureCheckout, status, diff, prepareMerge, applyMerge, close, specOf, gateSpec, changedPaths };
