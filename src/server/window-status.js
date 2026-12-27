'use strict';

const os = require('node:os');
const i18n = require('./i18n');

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push({ name, address: i.address });
  }
  return out;
}

function eventLine(type, data) {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

// The server owns the heartbeat timer. Creating this stream opens no connections or timers.
function createWindowEvents({ versions, jobs }) {
  const clients = new Set();

  function close(client) {
    if (!clients.delete(client)) return;
    try { client.res.end(); } catch { /* already gone */ }
  }

  function pruneRevoked() {
    for (const client of clients) {
      try {
        if (client.checkAuth && !client.checkAuth()) close(client);
      } catch { close(client); }
    }
  }

  function sendAll(message) {
    pruneRevoked();
    for (const client of clients) {
      try { client.res.write(message); } catch { close(client); }
    }
  }

  function ping() { sendAll(': ping\n\n'); }

  function broadcast(type, data) {
    if (versions && data?.jobId) {
      const version = jobs.get(data.jobId)?.version;
      if (version && (type === 'job.start' || type === 'job.session' || type === 'job.note' || type === 'approval.done' ||
          (type === 'job.step' && data.step?.kind === 'tool') || type === 'approval.ask')) {
        const event = type === 'approval.ask' ? { id: data.id, tool: data.tool, summary: data.summary } : data;
        try { versions.event(version, type, event); }
        catch (e) {
          console.error('작업 버전 이벤트 저장 실패', e.message);
          jobs.get(data.jobId).versionError = e.message;
        }
      }
    }
    // A batch can acquire a conversation root only when the first session exists.
    if (type === 'job.session' && data && !data.root) {
      const j = jobs.get(data.jobId);
      if (j && j.root) data = { ...data, root: j.root };
    }
    sendAll(eventLine(type, data));
  }

  function connect(req, res, replay, checkAuth = req.checkAuth) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const client = { res, checkAuth };
    clients.add(client);
    req.on('close', () => clients.delete(client));
    try {
      if (checkAuth && !checkAuth()) return close(client);
      replay((type, data) => res.write(eventLine(type, data)));
    } catch { close(client); }
  }

  return { broadcast, ping, connect, pruneRevoked };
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
    for (const a of AGENTS) {
      for (const j of running[a]) {
        send('job.start', {
          ...(j.command && { command: j.command }), ...(j.worker && { worker: j.worker, delegateFrom: j.delegateFromAgent }),
          promptSource: j.promptSource, relayFrom: j.relayFrom || null, relayBy: j.relayBy || null,
          jobId: j.id, agent: j.agent, group: j.sendGroup || null, cwd: j.cwd, mode: j.mode,
          model: j.model || '', effort: j.effort || '', resumeId: j.resumeId, root: jobRoot(j) || null,
          sessionId: j.sessionId || null, fork: !!j.fork, forkFrom: j.forkFrom || null,
          cross: !!j.crossFrom, instr: !!j.instr, text: j.text, startedAt: j.startedAt, replay: true,
          // Completed steps already contain the earlier text. Replay only the unflushed tail with them.
          textSoFar: j.steps && j.steps.length ? (j.sayBuf || '') : (j.text_out || ''), steps: j.steps || [],
        });
      }
      for (const j of queues[a]) send('job.queued', queuedView(j, queues[a].indexOf(j) + 1));
    }
    const active = AGENTS.flatMap(agent => [...running[agent], ...queues[agent]].map(job => job.id));
    send('jobs.snapshot', { active });
    for (const card of pendingApprovals()) send('approval.ask', card);
  }

  if (windowEvents?.pruneRevoked) access?.onAuthRevoke?.(windowEvents.pruneRevoked);

  function events(req, res) {
    windowEvents.connect(req, res, replay, access?.authed ? () => access.authed(req) : req.checkAuth);
  }

  function approvals(req, res) {
    return json(res, 200, { pending: pendingApprovals() });
  }

  return { match };
}

module.exports = { createWindowEvents, createWindowStatus, lanAddresses };
