'use strict';
// Watch only this checkout. A PC-bound folder reports relative names, never
// file bodies. For a NAS checkout the verified final delta remains authoritative
// even when the platform coalesces events or drops the watch.
const fs = require('node:fs');
const path = require('node:path');
const { relative, safeFile, selected, excluded, digest, bytes } = require('./workspace-files');
const { secretDir, privateFile } = require('../versions/file-journal');

function watchChanges({ cwd, task, emitLine }) {
  const policy = task.central.policy;
  if (['readonly', 'plan'].includes(task.payload.mode) || !['bound', 'copy', 'chat'].includes(policy.mode))
    return () => [];
  const changed = new Set(), hashes = new Map(), waiting = new Map();
  const event = record => emitLine(JSON.stringify({ _accWrite: record }));
  let watcher;
  function record(name) {
    waiting.delete(name);
    try {
      const file = safeFile(cwd, name);
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      const gone = !st;
      if (st && (!st.isFile() || st.nlink !== 1 || st.isSymbolicLink())) return;
      changed.add(name);
      if (policy.mode === 'bound' || (st && st.size > bytes)) return;
      const data = gone ? null : fs.readFileSync(file);
      if (data && data.length > bytes) return;
      const hash = gone ? null : digest(data);
      if (hashes.get(name) === hash) return;
      hashes.set(name, hash);
      event({ name, hash, data: gone ? null : data.toString('base64') });
    } catch { /* a rename can arrive before the file can be opened */ }
  }
  try {
    watcher = fs.watch(cwd, { recursive: true, persistent: false }, (type, file) => {
      if (!file) return;
      try {
        const name = relative(file.split(path.sep).join('/'));
        if (name.split('/').some(p => secretDir.test(p) || privateFile.test(p)) ||
            !selected(name, policy.include) || excluded(name, policy.exclude)) return;
        clearTimeout(waiting.get(name));
        waiting.set(name, setTimeout(() => record(name), 80));
      } catch {}
    });
    watcher.on('error', () => event({ gap: true }));
  } catch { event({ gap: true }); }
  return () => {
    watcher?.close();
    for (const [name, timer] of waiting) { clearTimeout(timer); record(name); }
    return [...changed];
  };
}

function receiveChange(job, task, journal, line) {
  if (!line.startsWith('{"_accWrite":')) return false;
  let row;
  try { row = JSON.parse(line)._accWrite; } catch { return true; }
  const policy = task.central.policy;
  const state = job.fileJournal;
  if (!state || !journal || !['copy', 'chat'].includes(policy.mode) || ['readonly', 'plan'].includes(job.mode)) return true;
  try {
    if (row.gap) throw Error('Incomplete watch');
    const name = relative(row.name);
    if (!selected(name, policy.include) || excluded(name, policy.exclude)) return true;
    const data = row.hash === null ? null : Buffer.from(row.data, 'base64');
    if (data && (data.length > bytes || digest(data) !== row.hash)) throw Error('Invalid change');
    journal.observe(state, name, data);
  } catch { journal.gap(state, '', 'PC 파일 감시 기록 일부 누락'); }
  return true;
}

module.exports = { watchChanges, receiveChange };
