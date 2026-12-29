'use strict';

const { createWindowEvents } = require('./window-events');
const os = require('node:os');
const i18n = require('./i18n');

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push({ name, address: i.address });
  }
  return out;
}

function createWindowStatus({
  json, windowEvents, AGENTS, LOG, LAN, PORT, sessions, norm, defaultCwd, instructionsFor,
  cache, refresh, running, queues, jobRoot, queuedView, pendingApprovals, busyReason,
  bins, leadAvailable,
  refreshCodexModels, modelChoices, claudeCliState, hasAgentAvailable,
  access, terminals, browserPane, reviewDefault, turnTimeoutMs,
}) {
  function folderList() {
    const seen = new Map();
    for (let i = cache.entries.length - 1; i >= 0 && seen.size < 15; i--) {
      const c = cache.entries[i].cwd; if (!c || /[\\/]Temp[\\/]|scratch-workspaces|[\\/]OpenAI[\\/]Codex/i.test(c)) continue;
      const k = norm(c); if (!seen.has(k)) seen.set(k, c);
    }
    const list = [...seen.values()];
    const dflt = defaultCwd(); if (!list.some(c => norm(c) === norm(dflt))) list.unshift(dflt);
    return list;
  }

  function match(req, url) {
    if (req.method === 'GET' && url.pathname === '/api/instructions') return instructions;
    if (url.pathname === '/api/meta') return meta;
    if (url.pathname === '/api/events') return events;
    if (url.pathname === '/api/approval/list') return approvals;
    return null;
  }

  function instructions(req, res, url) {
    const cwd = String(url.searchParams.get('cwd') || '');
    const s = sessions.settings.instructions || {};
    return json(res, 200, { global: s.global || null, folder: cwd ? ((s.folders || {})[norm(cwd)] || null) : null,
      folders: Object.entries(s.folders || {}).map(([k, v]) => ({ key: k, cwd: v.cwd || k, text: v.text, on: v.on !== false, apply: v.apply || 'both' })),
      effective: cwd ? Object.fromEntries(AGENTS.map(a => [a, instructionsFor(cwd, a)])) : null });
  }

  async function meta(req, res) {
    await refreshCodexModels();
    refresh();
    return json(res, 200, {
      log: LOG, logSize: cache.cur.size, archives: cache.archives.size, total: cache.entries.length,
      host: os.hostname(), lang: { current: i18n.current(), chosen: i18n.chosen(), system: i18n.systemLang() },
      defaultCwd: defaultCwd(), folders: folderList(), sessions: sessions.byFolder,
      running: Object.fromEntries(AGENTS.map(a => [a, [...running[a]].map(j => j.id)])),
      queued: Object.fromEntries(AGENTS.map(a => [a, queues[a].length])),
      leadMode: true, leadAgents: AGENTS.filter(leadAvailable || hasAgentAvailable),
      busy: busyReason(), bins, models: modelChoices(), claudeCli: claudeCliState(), agy: hasAgentAvailable('antigravity'),
      ...access.info(req),
      addresses: LAN ? lanAddresses().map(a => `http://${a.address}:${PORT}`) : [], settings: sessions.settings, summaries: sessions.summaries, autoNamed: sessions.autoNamed, reviewDefault: reviewDefault(),
      turnTimeoutMin: Math.round(turnTimeoutMs() / 60000), // in effect now (⚙, or the environment's starting value)
      terminal: terminals.info(req), // the side pane's terminals: on, how, whether this window may type
      browser: browserPane.meta(req),
    });
  }

  function replay(send) {
    const active = [];
    for (const a of AGENTS) {
      for (const j of running[a]) {
        active.push(j.id);
        if (send('job.start', {
          ...(j.command && { command: j.command }), ...(j.worker && { worker: j.worker, delegateFrom: j.delegateFromAgent }),
          promptSource: j.promptSource, relayFrom: j.relayFrom || null, relayBy: j.relayBy || null,
          jobId: j.id, agent: j.agent, group: j.sendGroup || null, cwd: j.cwd, mode: j.mode,
          model: j.model || '', effort: j.effort || '', resumeId: j.resumeId, root: jobRoot(j) || null,
          sessionId: j.sessionId || null, fork: !!j.fork, forkFrom: j.forkFrom || null,
          cross: !!j.crossFrom, instr: !!j.instr, text: j.text, startedAt: j.startedAt, replay: true,
          // Completed steps already contain the earlier text. Replay only the unflushed tail with them.
          textSoFar: j.steps && j.steps.length ? (j.sayBuf || '') : (j.text_out || ''), steps: j.steps || [],
        }) === false) return;
      }
      const queue = queues[a];
      for (let i = 0; i < queue.length; i++) {
        active.push(queue[i].id);
        if (send('job.queued', queuedView(queue[i], i + 1)) === false) return;
      }
    }
    if (send('jobs.snapshot', { active }) === false) return;
    for (const card of pendingApprovals()) if (send('approval.ask', card) === false) return;
  }

  if (windowEvents?.pruneRevoked) access?.onAuthRevoke?.(windowEvents.pruneRevoked);

  function events(req, res, url) {
    const checkAuth = access?.authed ? () => access.authed(req) : req.checkAuth;
    windowEvents.connect(req, res, replay, checkAuth, url?.searchParams?.get('seq') === '1',
      url?.searchParams?.get('feed') === '1');
  }

  function approvals(req, res) {
    return json(res, 200, { pending: pendingApprovals() });
  }

  return { match };
}

module.exports = { createWindowEvents, createWindowStatus, lanAddresses };
