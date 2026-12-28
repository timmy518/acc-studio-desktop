'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { current } = require('../server/i18n');
const { record } = require('../server/service-timing');
const { nativeReal } = require('./snapshot-tree');

const keyOf = folder => process.platform === 'win32' ? folder.toLowerCase() : folder;
const key = (mode, folder) => mode + '\0' + keyOf(folder);

// Up to two lazy lanes per store by default. Same-folder captures stay in arrival order and
// share a bounded file index. No live Job, prompt or session crosses the port.
function createSnapshotPool(store, { idle, start, lanes } = {}) {
  const file = store.db.location?.() || store.db.prepare('PRAGMA database_list').get()?.file;
  if (!file) return null;
  const { dev, ino } = fs.statSync(file, { bigint: true });
  const workerData = { kind: 'acc-snapshot', state: store.state, area: store.area, file };
  const spawn = start || (() => new Worker(path.join(__dirname, 'snapshot-worker.js'), {
    workerData, execArgv: [], name: 'acc-snapshot',
  }));
  const pool = require('./worker-lanes').createLanes({ spawn, idle, lanes });
  async function submit(mode, folder, excludes, beforeScan) {
    const input = { mode, folder, excludes, lang: current(), identity: { dev, ino } };
    const answer = await pool.submit(keyOf(folder), input, beforeScan);
    // Preserve literal "__proto__" and other file names after structured clone.
    if (answer?.snapshot) Object.setPrototypeOf(answer.snapshot.files, null);
    return answer;
  }
  return { submit, close: pool.close };
}

// Bind a prepared scan to the same store, folder and project boundary. The
// consumer still performs normal permission, scope, registration and lease
// checks. A changed head or exclusion policy discards the speculative scan.
function boundary(store, folder) {
  const { dev, ino } = fs.lstatSync(folder, { bigint: true });
  const row = store.db.prepare('SELECT project,head FROM spaces WHERE folder=?').get(folder);
  return {
    scope: JSON.stringify([String(dev), String(ino), nativeReal(folder), store.autoExcludes, store.isVerifiedCopy(folder)]),
    project: row?.project, head: row?.head,
  };
}

function prepareTurnSnapshots(store, job, phase, shouldVersion, excludes) {
  const pool = store.snapshotPool;
  if (!pool || !store.db.isOpen || store.db.isTransaction) return;
  const pending = new Map();
  function add(mode, dir) {
    if (!dir) return;
    try {
      const folder = fs.realpathSync(dir), k = key(mode, folder);
      if (pending.has(k)) return;
      let stamp = boundary(store, folder);
      const ready = pool.submit(mode, folder, store.autoExcludes || [], () => {
        // A prior turn may have created this workspace or advanced its head
        // while we waited. A queued scan has not read any files yet. Keep
        // the original scope and reject a replaced directory or project.
        if (!store.db.isOpen || store.db.isTransaction) return false;
        const next = boundary(store, folder);
        if (next.scope !== stamp.scope || (stamp.project != null && next.project !== stamp.project)) return false;
        stamp = next;
        return true;
      });
      pending.set(k, ready.then(data => data && { data, stamp }, () => null));
    } catch { /* The regular capture path owns all error reporting. */ }
  }
  try {
    if (phase === 'start') {
      const main = job.studio || (shouldVersion(job.cwd) && store.canSnapshotCwd(job));
      if (main && store.isAllowedFolder(job.cwd)) {
        const folder = fs.realpathSync(job.cwd), manifest = store.manifest(folder);
        const row = store.db.prepare('SELECT project FROM spaces WHERE folder=?').get(folder);
        if (!row || !manifest.project_id || row.project === manifest.project_id) add('run', folder);
      }
      if (!job.studio) {
        const targets = store.registeredTargets(main ? job.cwd : null, job);
        for (const t of targets) add('project', t.folder);
        if (!main && job.cwd && process.env.WORK_DISABLE_TOUCHED !== '1' && store.canSnapshotCwd(job)) {
          add('auto', store.autoFolder(job.cwd, targets, excludes));
        }
      }
    } else {
      if (job.version && store.active.has(job.version)) {
        add('run', store.db.prepare('SELECT folder FROM runs WHERE id=? AND final IS NULL').get(job.version)?.folder);
      }
      if (job.watchedMeta) for (const t of job.watchedBaselines || []) add('project', t.folder);
    }
  } catch { /* Keep the available subset. */ }
  if (!pending.size) return;
  const start = performance.now();
  return Promise.all([...pending.values()]).then(results => {
    record(phase === 'start' ? 'snapshot.begin' : 'snapshot.finish', performance.now() - start);
    const byKey = new Map();
    let i = 0;
    for (const k of pending.keys()) byKey.set(k, results[i++]);
    return (mode, folder) => {
      const k = key(mode, folder), prepared = byKey.get(k);
      byKey.delete(k);
      if (!prepared) return;
      try {
        const next = boundary(store, folder), { scope, project, head } = prepared.stamp;
        if (next.scope !== scope || next.project !== project || next.head !== head) return;
        if (!prepared.data.skip && prepared.data.copy !== store.isVerifiedCopy(folder)) return;
        return prepared.data;
      } catch { /* An unavailable folder is handled exactly as on a cold path. */ }
    };
  });
}

module.exports = { createSnapshotPool, prepareTurnSnapshots };
