'use strict';
// Automatic backups. A local folder on this PC is the default location, so a one-PC setup is backed up without any
// configuration; a NAS share or another disk can be added as a second location. After a turn finishes, its run is
// queued; the queue is turned into one incremental point per location (backup-incremental.js), runs that finished
// meanwhile share that point. Now and then a complete archive is written and old points are removed by the retention
// rules. A location that cannot be reached (an unmounted share, an unplugged disk) is retried later without holding
// up the others. The work itself runs in a separate process (backup-state.js runBackupJob).
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const {randomUUID} = require('node:crypto');
const vault = require('../auth/secret-vault');
const inc = require('./backup-incremental');

const KEYS = ['local', 'extra'];
const LABELS = { local: '이 PC', extra: '추가 위치' };

function captureBackupConfig(env = process.env) {
  const directory = env.NAS_BACKUP_DIR || '';
  const passphrase = env.BACKUP_PASSPHRASE || '';
  const encryptArchive = env.NAS_BACKUP_ENCRYPT === '0' || env.NAS_BACKUP_ENCRYPT === 'false' ? false : undefined;
  delete env.BACKUP_PASSPHRASE;
  delete env.NAS_BACKUP_DIR;
  delete env.NAS_BACKUP_ENCRYPT;
  return {directory, passphrase, ...(encryptArchive === false ? {encryptArchive: false} : {})};
}

// options: run (the job runner, replaced in tests), now, start (false: no timer), records ({log, stateDir, handoffDir}:
// the chat records to include), defaultLocalDir (where the local location is when none is set).
function automaticBackups(versions, config = {}, options = {}) {
  const db = versions.db;
  const run = options.run || ((op,args) => require('./backup-state').runBackupJob(op,args));
  const now = options.now || Date.now;
  const records = options.records || null;
  const defaultLocal = options.defaultLocalDir || inc.defaultLocalBackupDir(versions.state);
  const leaseMs = 15 * 60 * 1000;
  const maintenanceEvery = options.maintenanceEvery ?? 10 * 60 * 1000;
  const owner = randomUUID();
  let envConfig = config && config.directory ? config : null;
  let busy = false, timer = null, lastPollError = '', lastMaintenance = 0;
  const last = { point: null, full: null, prune: null };
  let state = { source: 'vault', destinations: [], encryptArchive: false, envPassphrase: '', retention: vault.normalizeRetention(), configured: false, problem: '' };

  function resolveState() {
    const saved = vault.loadBackupSettings(versions.state);
    const fromEnv = !!envConfig;
    const encryptArchive = fromEnv ? envConfig.encryptArchive !== false : !!saved.encryptArchive;
    const destinations = [];
    if (saved.local.enabled) destinations.push({ key: 'local', directory: saved.local.directory || defaultLocal, create: true });
    const extraDir = fromEnv ? String(envConfig.directory) : (saved.extra.enabled ? saved.extra.directory : '');
    if (extraDir) destinations.push({ key: 'extra', directory: extraDir, create: false });
    let problem = '';
    for (const d of destinations) if (!path.isAbsolute(d.directory)) problem = T('백업 폴더 경로는 절대 경로여야 합니다: {0}', d.directory);
    if (!problem && encryptArchive) {
      if (fromEnv && String(envConfig.passphrase || '').length < 8) problem = T('서버 백업 암호를 8자 이상으로 설정하세요.');
      else if (!fromEnv && !saved.vaultOk) problem = T('암호 금고 상태를 확인하세요(마스터 키 불일치 또는 손상).');
      else if (!fromEnv && !saved.hasPassphrase) problem = T('백업 파일 암호화가 켜져 있으나 금고에 백업 암호가 없습니다.');
    }
    state = {
      source: fromEnv ? 'env' : 'vault', destinations, encryptArchive,
      envPassphrase: fromEnv ? String(envConfig.passphrase || '') : '',
      retention: saved.retention, configured: destinations.length > 0, problem
    };
  }

  function currentPassphrase() {
    if (!state.encryptArchive) return '';
    if (state.source === 'env') return state.envPassphrase;
    return vault.getSecret(versions.state, 'backup.passphrase') || '';
  }
  const redact = text => {
    const pass = currentPassphrase();
    const s = String(text || '');
    return (pass ? s.split(pass).join('[REDACTED]') : s).slice(0, 500);
  };

  const hasTable = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  function ensureSchema() {
    db.exec(`CREATE TABLE IF NOT EXISTS backup_queue (
      run_id TEXT PRIMARY KEY, project TEXT, git_head TEXT, queued_at TEXT,
      local_status TEXT NOT NULL DEFAULT 'pending', extra_status TEXT NOT NULL DEFAULT 'pending',
      local_point TEXT, extra_point TEXT, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, done_at TEXT
    );
    CREATE TABLE IF NOT EXISTS backup_lease (id INTEGER PRIMARY KEY CHECK (id = 1), owner TEXT, until INTEGER NOT NULL DEFAULT 0);`);
    if (!state.configured || !hasTable('runs')) return;
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS queue_backup_point AFTER UPDATE OF final ON main.runs
    WHEN OLD.final IS NULL AND NEW.final IS NOT NULL AND json_extract(NEW.final,'$.ok')=1
    BEGIN
      INSERT OR IGNORE INTO backup_queue(run_id,project,git_head,queued_at)
      VALUES(NEW.id,NEW.project,json_extract(NEW.final,'$.gitHead'),strftime('%Y-%m-%dT%H:%M:%SZ','now'));
    END;`);
  }

  // One writer at a time, also across two server processes that share the database.
  function takeLease() {
    const t = now();
    db.prepare('INSERT OR IGNORE INTO backup_lease(id,owner,until) VALUES(1,NULL,0)').run();
    const r = db.prepare('UPDATE backup_lease SET owner=?, until=? WHERE id=1 AND (owner IS NULL OR owner=? OR until<=?)').run(owner, t + leaseMs, owner, t);
    return r.changes === 1;
  }
  function releaseLease() { try { db.prepare('UPDATE backup_lease SET owner=NULL, until=0 WHERE id=1 AND owner=?').run(owner); } catch { /* closed */ } }

  function ensureTimer() {
    if (options.start === false) return;
    if (state.configured && !state.problem) {
      if (!timer) { timer = setInterval(poll, 5000); timer.unref(); }
      setImmediate(poll).unref();
    } else if (timer) { clearInterval(timer); timer = null; }
  }

  resolveState();
  ensureSchema();

  const baseArgs = () => ({
    stateDir: versions.state, areaDir: versions.area, libraryDir: versions.library, records,
    passphrase: currentPassphrase(), encryptArchive: state.encryptArchive
  });
  const destArgs = list => list.map(d => ({ key: d.key, directory: d.directory, create: d.create }));
  const reachable = d => { try { return fs.statSync(d.directory).isDirectory(); } catch { return !!d.create; } };

  // Writes one point to `dests` for the queued `rows` and records the outcome per location.
  async function pointFor(dests, rows, label) {
    const tail = rows[rows.length - 1];
    const trigger = tail ? { runId: tail.run_id, projectId: tail.project, gitHead: tail.git_head, runs: rows.length }
      : { runId: 'manual-' + randomUUID().slice(0, 8), projectId: label, gitHead: null, runs: 0 };
    // Every run queued before the snapshot is covered by it, including runs still waiting for a retry.
    const upTo = db.prepare('SELECT coalesce(max(rowid),0) AS m FROM backup_queue').get().m;
    const res = await run('point', { ...baseArgs(), destinations: destArgs(dests), trigger });
    const errors = [];
    for (const r of res.results || []) {
      if (!KEYS.includes(r.key)) continue;
      if (r.ok) db.prepare(`UPDATE backup_queue SET ${r.key}_status='done', ${r.key}_point=? WHERE rowid<=? AND ${r.key}_status='pending'`).run(path.basename(r.pointFile), upTo);
      else errors.push(T(LABELS[r.key]) + ': ' + r.error);
    }
    const t = now();
    if (errors.length) {
      const text = redact(errors.join(' / '));
      const back = db.prepare(`UPDATE backup_queue SET attempts=attempts+1, retry_at=?, last_error=? WHERE run_id=? AND (local_status='pending' OR extra_status='pending')`);
      for (const r of rows) back.run(t + Math.min(60 * 60 * 1000, 30000 * 2 ** Math.min(r.attempts || 0, 7)), text, r.run_id);
    }
    db.prepare(`UPDATE backup_queue SET done_at=?, last_error=NULL
      WHERE rowid<=? AND local_status!='pending' AND extra_status!='pending' AND done_at IS NULL`).run(new Date(t).toISOString(), upTo);
    // ok only when every location took the point; partial when some did and some did not (each location's error is in results)
    last.point = { at: new Date(t).toISOString(), ok: !!res.ok && !errors.length, partial: !!res.ok && errors.length > 0, counts: res.counts || null, results: (res.results || []).map(r => ({
      key: r.key, ok: r.ok, error: r.error ? redact(r.error) : undefined, pointBytes: r.pointBytes, newRows: r.newRows, newBytes: r.newBytes,
      packs: (r.packs || []).length })) };
    if (!res.ok) throw Error(redact(errors.join(' / ') || T('백업 시점을 만들지 못했습니다.')));
    return res;
  }

  async function maintenance(force = false) {
    const t = now();
    if (!force && t - lastMaintenance < maintenanceEvery) return;
    lastMaintenance = t;
    const dests = state.destinations.filter(reachable);
    if (!dests.length) return;
    const r = state.retention;
    if (r.fullEveryDays > 0) {
      const due = dests.filter(d => {
        const s = inc.summarizeDestination(d.directory, true);
        return s.points > 0 && (!s.lastFull || t - s.lastFull >= r.fullEveryDays * 86400000);
      });
      if (due.length) {
        const res = await run('full', { ...baseArgs(), destinations: destArgs(due), trigger: { runId: 'full-' + randomUUID().slice(0, 8), projectId: 'full', gitHead: null } });
        const fails = (res.results || []).filter(x => !x.ok).length;
        last.full = { at: new Date(now()).toISOString(), ok: !!res.ok && !fails, partial: !!res.ok && fails > 0, results: (res.results || []).map(x => ({ key: x.key, ok: x.ok, bytes: x.bytes, error: x.error ? redact(x.error) : undefined, rehearsal: x.rehearsal || null })) };
      }
    }
    const pruned = await run('prune', { destinations: destArgs(dests), retention: r, passphrase: currentPassphrase(), encryptArchive: state.encryptArchive });
    last.prune = { at: new Date(now()).toISOString(), results: pruned };
    if (hasTable('backup_queue')) db.prepare('DELETE FROM backup_queue WHERE done_at IS NOT NULL AND done_at < ?').run(new Date(t - 90 * 86400000).toISOString());
  }

  function pendingRows(ignoreRetry) {
    if (!hasTable('backup_queue')) return [];
    return db.prepare(`SELECT * FROM backup_queue WHERE (local_status='pending' OR extra_status='pending')${ignoreRetry ? '' : ' AND retry_at<=?'} ORDER BY rowid`)
      .all(...(ignoreRetry ? [] : [now()]));
  }
  // Runs queued for a location that is now off are not owed to it.
  function skipOff() {
    const on = new Set(state.destinations.map(d => d.key));
    for (const k of KEYS) if (!on.has(k)) db.prepare(`UPDATE backup_queue SET ${k}_status='skip' WHERE ${k}_status='pending'`).run();
    db.prepare(`UPDATE backup_queue SET done_at=? WHERE done_at IS NULL AND local_status!='pending' AND extra_status!='pending'`).run(new Date(now()).toISOString());
  }

  async function tick() {
    if (busy || !state.configured || state.problem) return;
    busy = true;
    let leased = false;
    try {
      skipOff();
      const rows = pendingRows(false);
      const due = state.destinations.filter(d => rows.some(r => r[d.key + '_status'] === 'pending'));
      if (!due.length && now() - lastMaintenance < maintenanceEvery) return;
      if (!(leased = takeLease())) return;
      if (due.length) await pointFor(due, rows, 'auto');
      await maintenance();
      lastPollError = '';
    } catch (e) {
      lastPollError = redact(e.message);
    } finally {
      if (leased) releaseLease();
      busy = false;
    }
  }

  // "지금 즉시 백업+검증": a point to every location, then a full restore rehearsal of it at each location.
  async function runNow(label = 'manual') {
    if (!state.configured || state.problem) throw Error(state.problem || T('먼저 백업 폴더를 설정하세요.'));
    for (let i = 0; busy && i < 1200; i++) await new Promise(r => setTimeout(r, 500));
    if (busy) throw Error(T('다른 백업 작업이 끝나지 않았습니다. 잠시 뒤에 다시 시도하세요.'));
    busy = true;
    let leased = false;
    try {
      if (!(leased = takeLease())) throw Error(T('다른 서버가 백업 중입니다. 잠시 뒤에 다시 시도하세요.'));
      skipOff();
      const res = await pointFor(state.destinations, pendingRows(true), label);
      const passphrase = currentPassphrase();
      const checks = [];
      for (const r of res.results.filter(x => x.ok)) {
        try {
          const v = await run('verify', { backupFile: r.pointFile, passphrase });
          checks.push({ key: r.key, ok: !!v.ok, filled: v.incremental ? v.incremental.filled : 0, sqliteCheck: v.sqliteCheck || null });
        } catch (e) { checks.push({ key: r.key, ok: false, error: redact(e.message) }); }
      }
      await maintenance(true);
      const first = res.results.find(x => x.ok);
      const failed = res.results.filter(x => !x.ok).map(x => ({ key: x.key, error: redact(x.error) }));
      return {
        ok: checks.length > 0 && checks.every(c => c.ok) && !failed.length,
        encrypted: !!state.encryptArchive, backupFile: first ? first.pointFile : null,
        created: { format: res.format, counts: res.counts, records: res.records, results: res.results.map(x => ({ key: x.key, ok: x.ok, pointFile: x.pointFile, pointBytes: x.pointBytes, newRows: x.newRows, newBytes: x.newBytes, error: x.error ? redact(x.error) : undefined })) },
        verified: { ok: checks.length > 0 && checks.every(c => c.ok), results: checks },
        failed
      };
    } finally {
      if (leased) releaseLease();
      busy = false;
    }
  }

  function status() {
    const saved = vault.loadBackupSettings(versions.state);
    const recent = hasTable('backup_queue') ? db.prepare(`SELECT run_id,project,git_head,queued_at,local_status,extra_status,local_point,extra_point,attempts,last_error,done_at
      FROM backup_queue ORDER BY rowid DESC LIMIT 30`).all() : [];
    const totals = hasTable('backup_queue') ? db.prepare(`SELECT local_status,extra_status,count(*) AS count FROM backup_queue GROUP BY local_status,extra_status`).all() : [];
    const legacyQueue = hasTable('automatic_backups') ? db.prepare('SELECT count(*) AS n FROM automatic_backups').get().n : 0;
    const slot = (key, enabled, directory, extra = {}) => ({ key, label: T(LABELS[key]), enabled, directory: directory || '', ...extra,
      summary: directory ? inc.summarizeDestination(directory) : null });
    const extraDir = state.source === 'env' ? String(envConfig.directory) : saved.extra.directory;
    const destinations = [
      slot('local', saved.local.enabled, saved.local.directory || defaultLocal, { isDefault: !saved.local.directory, defaultDirectory: defaultLocal }),
      slot('extra', state.source === 'env' ? true : saved.extra.enabled, extraDir, { fromEnv: state.source === 'env' })
    ];
    const firstOn = state.destinations[0];
    return {
      configured: state.configured,
      ready: state.configured && !state.problem,
      source: state.source,
      directory: firstOn ? firstOn.directory : null,
      encryptArchive: state.encryptArchive,
      nasUsername: saved.nasUsername || '',
      hasPassphrase: state.source === 'env' ? state.envPassphrase.length >= 8 : saved.hasPassphrase,
      hasNasPassword: saved.hasNasPassword,
      vaultKeyId: saved.vaultKeyId,
      vaultOk: saved.vaultOk,
      error: state.problem || lastPollError || null,
      retention: state.retention,
      destinations,
      defaultLocalDir: defaultLocal,
      layout: inc.LAYOUT,
      legacy: { queueRows: legacyQueue, files: destinations.reduce((n, d) => n + (d.summary ? d.summary.legacy.count : 0), 0),
        bytes: destinations.reduce((n, d) => n + (d.summary ? d.summary.legacy.bytes : 0), 0) },
      last,
      totals,
      recent
    };
  }

  function reconfigure(input = {}) {
    vault.saveBackupSettings(versions.state, input);
    envConfig = null; // a setting saved from the page replaces the server's NAS_BACKUP_DIR from then on
    resolveState();
    ensureSchema();
    ensureTimer();
    lastPollError = '';
    lastMaintenance = 0;
    return status();
  }

  function poll() { tick().catch(e => { lastPollError = redact(e.message); }); }
  ensureTimer();
  return { tick, status, reconfigure, runNow, maintenance: () => maintenance(true), stop() { if (timer) { clearInterval(timer); timer = null; } } };
}

module.exports = {captureBackupConfig, automaticBackups};
