'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const path = require('node:path');
const { norm } = require('./session-state');
const { ChildSessions } = require('./codex-child-sessions');
const { createAppIndex } = require('./app-sessions');
const { createOpenSession } = require('./open-session');

async function readIndex({ profiles, owners, importHome, ...config }) {
  // Use the same parsers and filters as the live host. Do not send raw
  // transcripts, session credentials or any of the host's active jobs.
  const children = new ChildSessions();
  const profileFolders = agent => profiles[agent];
  const sessions = { cliOwners: owners, created: Object.create(null) };
  const index = createAppIndex({ ...config, norm, codexChildren: children,
    AGENTS: [], profileFolders, getSessions: () => sessions, getRunning: () => ({}) });
  const dirs = [config.CODEX_SESSIONS, ...profiles.codex.map(p => path.join(p, 'sessions'))];
  await children.preload(dirs, 2700);
  index.claudeAppSessions();
  index.codexAppSessions();
  const at = Date.now();
  const links = importHome && createOpenSession({ importHome }).claudeAppLinks();
  return { headers: children.headers, heads: index.headCache, links, at };
}

if (parentPort && workerData?.kind === 'acc-app-index') {
  readIndex(workerData.config).then(result => parentPort.postMessage(result), () => parentPort.postMessage(null));
}
