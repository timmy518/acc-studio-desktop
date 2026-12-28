'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const norm = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const skey = (agent, cwd) => `${agent}|${norm(cwd)}`;

function readSessions(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { /* A missing or unreadable file starts with an empty window. */ }

  const data = raw?.byFolder ? raw : {};
  const objectOrEmpty = value => value && typeof value === 'object' ? value : {};
  const sessions = {
    byFolder: data.byFolder || {},
    created: data.created || {},
    links: data.links || {},
    cliOwners: objectOrEmpty(data.cliOwners),
    names: data.names || {},
    pins: data.pins || {},
    hidden: data.hidden || {},
    autoNamed: data.autoNamed || {},
    summaries: data.summaries || {},
    review: data.review || {},
    schedules: Array.isArray(data.schedules) ? data.schedules : [],
    forks: data.forks || {},
    roles: data.roles || {},
    teams: data.teams || {},
    toolsSeen: data.toolsSeen || {},
    // Timestamps and continuation flags are keyed by CLI session ID.
    turnStart: objectOrEmpty(data.turnStart),
    tcSessions: objectOrEmpty(data.tcSessions),
    branchSessions: objectOrEmpty(data.branchSessions),
    deleted: objectOrEmpty(data.deleted),
    deletePending: Array.isArray(data.deletePending) ? data.deletePending : [],
    // A turn with no reply has no entry in the shared log.
    quiet: Array.isArray(data.quiet) ? {} : objectOrEmpty(data.quiet),
    settings: Object.assign({ autoName: true }, data.settings || {}),
  };
  // Early files contained just the folder map. Recover the creation index in
  // memory and keep the original file intact until the next normal save.
  if (raw && typeof raw === 'object' && !raw.byFolder) {
    sessions.byFolder = raw;
    for (const record of Object.values(raw)) {
      if (record && record.session_id) sessions.created[record.session_id] = record.updated || '';
    }
  }
  return sessions;
}

function createSessionState(stateDir) {
  const file = path.join(stateDir, 'webchat-sessions.json');
  const sessions = readSessions(file);

  function saveSessions() {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      const tmp = file + '.tmp-' + crypto.randomUUID().slice(0, 8);
      fs.writeFileSync(tmp, JSON.stringify(sessions, null, 1));
      fs.renameSync(tmp, file);
      saveSessions.pending = false;
    } catch (e) { saveSessions.pending = true; /* memory only until a later save */ }
  }

  function rootOf(id) {
    let root = id;
    // Bound the walk even if a saved link chain contains a loop.
    for (let n = 0; n < 20 && sessions.links[root]; n++) root = sessions.links[root];
    return root;
  }

  function membersOf(root) {
    const members = new Set([root]);
    for (const [id, parent] of Object.entries(sessions.links)) {
      if (rootOf(parent) === root) members.add(id);
    }
    return members;
  }

  return { sessions, saveSessions, norm, skey, rootOf, membersOf };
}

module.exports = { createSessionState, norm };
