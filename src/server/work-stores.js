'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { openProjectRegistry } = require('./project-records');

// Set defaults before loading the version store. Existing installations with a work
// area keep their tracking policy, and explicit settings always win.
function workFolders(STATE_DIR) {
  const env = process.env;
  const disabled = env.WORK_VERSIONS_DISABLE === '1';
  if (!disabled) {
    if (env.WORK_ALLOW_ANY_FOLDER === undefined) env.WORK_ALLOW_ANY_FOLDER = '1';
    if (env.WORK_ALLOW_REMOTE === undefined) env.WORK_ALLOW_REMOTE = '1';
    if (env.WORK_TRACK_ONLY === undefined && !env.WORK_VERSION_AREA) env.WORK_TRACK_ONLY = '1';
  }
  const state = env.WORK_VERSION_STATE_DIR || STATE_DIR;
  const area = disabled ? '' : (env.WORK_VERSION_AREA || path.join(state, 'projects'));
  if (area) {
    for (const dir of [state, area, env.WORK_VERSION_LIBRARY]) {
      if (dir) try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    }
  }
  return { state, area };
}

// Turn history and project membership also work with version recording disabled.
function openTurnContext(versions, STATE_DIR) {
  try {
    let db = versions && versions.db;
    if (!db) {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      db = new (require('node:sqlite').DatabaseSync)(path.join(STATE_DIR, 'turn-context.sqlite'));
    }
    const { TurnContext } = require('../studio/ops/turn-context');
    return new TurnContext({ db, objects: require('../studio/core/studio-objects') });
  } catch (e) {
    console.error('턴 컨텍스트 저장소를 열지 못했습니다:', e.message);
    return null;
  }
}

function openWorkStores({ APP_ROOT, STATE_DIR, LOG, backupDir = '', getSessions }) {
  // Startup already removed NAS_BACKUP_DIR from the environment. Backup locations must be absolute.
  const backupPath = path.isAbsolute(backupDir) ? backupDir : null;
  const { state: WORK_STATE_DIR, area } = workFolders(STATE_DIR);
  const versions = area ? new (require('../versions/work-versions').WorkVersions)(WORK_STATE_DIR, area) : null;
  const logPath = path.basename(path.dirname(LOG)).toLowerCase() === 'handoff' ? path.dirname(LOG) : LOG;
  const fileJournal = versions && process.env.WORK_ENABLE_FILE_JOURNAL === '1'
    ? new (require('../versions/file-journal').FileJournal)(versions, [
      logPath, STATE_DIR, process.env.AGENTCHAT_MASTER_KEY_FILE, process.env.AGENTCHAT_VAULT_FILE,
      backupPath, process.env.NAS_CATALOG_DIR, process.env.WORK_VERSION_LIBRARY,
      process.env.LIVE_VIEW_TOKEN_DIR || path.join(APP_ROOT, 'access'), path.join(APP_ROOT, '접속용 비밀번호'),
    ]) : null;
  if (versions) versions.fileJournal = fileJournal;

  const turnCtx = openTurnContext(versions, STATE_DIR);
  const registry = openProjectRegistry({ versions, STATE_DIR });
  if (versions) {
    versions.projectRegistry = registry;
    try { versions.snapshotPool = require('../versions/snapshot-service').createSnapshotPool(versions); }
    catch { /* In-memory fixtures or an unavailable worker keep the direct path. */ }
    try { versions.historyReader = require('../versions/history-reader').createHistoryReader(versions); }
    catch { /* The direct read API remains available. */ }
  }
  // conversationList fills the cache. Sessions become available after the stores open.
  const convNameCache = new Map();
  if (turnCtx) {
    try {
      turnCtx.setResolver({
        convName: root => getSessions().names[root] || convNameCache.get(root) || null,
        familyOf: p => registry ? registry.familyOf(p) : [p],
      });
    } catch { /* labels fall back to ids */ }
  }

  function shouldVersion(cwd) {
    return !!(versions && (process.env.WORK_TRACK_ONLY !== '1' || (cwd && versions.isTrackedFolder(cwd))));
  }

  // Wait for sign-in setup to settle the actual password file and its legacy location.
  function autoExcludes({ TOKEN_DIR, TOKEN_FILE, tokenFiles }) {
    return [
      logPath, STATE_DIR, process.env.AGENTCHAT_MASTER_KEY_FILE && path.dirname(process.env.AGENTCHAT_MASTER_KEY_FILE),
      backupPath, TOKEN_DIR, path.dirname(TOKEN_FILE), tokenFiles.legacyDirFor(TOKEN_DIR),
      fs.existsSync(path.join(APP_ROOT, 'option-a.local.json')) ? APP_ROOT : null,
    ].filter(Boolean);
  }

  return { versions, WORK_STATE_DIR, fileJournal, turnCtx, registry, convNameCache, shouldVersion, autoExcludes };
}

async function checkStudioProjects(versions, cluster) {
  try {
    for (const { p } of versions.db.prepare('SELECT p FROM studio_projects').all()) {
      try {
        const { doctor } = require('../studio/ops/studio-ops-health');
        const health = await doctor(versions.studio, p, { coordinator: cluster });
        if (health.status !== 'healthy') {
          console.warn('Studio 기동 점검', p, health.status, health.drifts.length, health.warnings.length);
        }
      } catch (e) { console.warn('Studio 점검 실패', p, e.message); }
    }
  } catch (e) { console.warn('Studio 기동 점검 실패', e.message); }
}

module.exports = { openWorkStores, checkStudioProjects };
