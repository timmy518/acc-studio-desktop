'use strict';
// Chat records in a backup: the shared log (handoff.jsonl), the window's state files (conversation names, ⚙ settings,
// schedules, usage, session maps), the step records and the uploads. On a one-disk setup they sit next to the work DB,
// so a backup that left them out would lose them together with the disk. Login sessions and secrets stay out.
// They go into the archive under records/… and come back there on restore; they are never written over live files.
const fs = require('node:fs');
const path = require('node:path');

const { sensitive } = require('../versions/version-inputs');
const SECRET = /^(?:webchat-logins\.json|login-auth\.json|secrets\.enc\.json|master\.key|webchat-token\.txt|password\.txt|비밀번호\.txt)$/i;
const RECORD_FILE = /\.(?:json|jsonl|md|txt)$/i;
const HANDOFF_TREES = ['uploads', 'digests', 'imported'];

const isFile = p => { try { return fs.lstatSync(p).isFile(); } catch { return false; } };
const isDir = p => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };

// A log that is being appended to may change while it is copied: copy again until two reads agree, and keep the
// last copy when it never settles (a JSONL reader skips a half-written last line).
function stableCopy(src, dest) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = fs.statSync(src);
    fs.copyFileSync(src, dest);
    const after = fs.statSync(src);
    if (before.size === after.size && before.mtimeMs === after.mtimeMs) return true;
    fs.rmSync(dest, { force: true });
  }
  fs.copyFileSync(src, dest);
  return false;
}

function captureRecords({ records, stageDir, addFile, safeParts }) {
  if (!records || typeof records !== 'object') return null;
  const info = { version: 1, files: 0, bytes: 0, unstable: [], skipped: [] };
  const base = fs.mkdtempSync(path.join(stageDir, 'records-'));
  let n = 0;
  const take = (rel, src) => {
    const name = 'records/' + rel;
    try { safeParts(name); } catch { info.skipped.push(rel); return; }
    const dest = path.join(base, String(n++));
    try {
      if (!stableCopy(src, dest)) info.unstable.push(rel);
      addFile(name, dest);
    } catch (e) {
      if (e && e.code === 'ENOENT') return; // removed while we looked (an upload deleted, a session file replaced)
      if (/중복 백업 경로/.test(String(e && e.message))) { info.skipped.push(rel); return; }
      throw e;
    }
    info.files++;
    info.bytes += fs.statSync(dest).size;
  };
  const walk = (rel, dir, depth = 0) => {
    if (depth > 8) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const full = path.join(dir, e.name);
      if ((rel === 'imported' || rel.startsWith('imported/')) && sensitive(e.name)) continue;
      if (e.isDirectory()) walk(rel + '/' + e.name, full, depth + 1);
      else if (e.isFile() && !SECRET.test(e.name)) take(rel + '/' + e.name, full);
    }
  };
  const log = records.log ? path.resolve(records.log) : null;
  if (log && isFile(log)) take('handoff.jsonl', log);
  if (records.stateDir && isDir(records.stateDir)) {
    for (const e of fs.readdirSync(records.stateDir, { withFileTypes: true })) {
      if (e.isFile() && RECORD_FILE.test(e.name) && !SECRET.test(e.name) && !sensitive(e.name)) take('state/' + e.name, path.join(records.stateDir, e.name));
    }
    const steps = path.join(records.stateDir, 'steps');
    if (isDir(steps)) walk('state/steps', steps);
  }
  const handoffDir = records.handoffDir || (log ? path.dirname(log) : null);
  if (handoffDir) for (const name of HANDOFF_TREES) {
    const dir = path.join(handoffDir, name);
    if (isDir(dir)) walk(name, dir);
  }
  return info;
}

module.exports = { captureRecords };
