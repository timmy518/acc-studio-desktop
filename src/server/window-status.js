'use strict';

const { turns: turnTimes } = require('./service-timing');

const { randomUUID } = require('node:crypto');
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
const MAX_PENDING_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_EVENTS = 16384;
const DRAIN_TIMEOUT_MS = 60000;

function createWindowEvents({ versions, jobs, journal }) {
  const clients = new Set();
  const signal = journal && require('./journal-signal').createJournalSignal(journal, changed => {
    for (const client of clients) {
      if (!client.feed || !authorized(client)) continue;
      if (changed) client.dirty = true;
      if (client.blocked) continue;
      send(client, eventLine('entries.status', client.dirty));
      client.dirty = false;
    }
  });

  function close(client, failed = false) {
    if (!clients.delete(client)) return;
    if (client.feed) signal.unsubscribe();
    const { req, res, disconnect, drain } = client;
    req.off?.('close', disconnect);
    req.off?.('aborted', disconnect);
    res.off?.('close', disconnect);
    res.off?.('finish', disconnect);
    res.off?.('error', disconnect);
    res.off?.('drain', drain);
    client.first = client.last = null;
    try {
      if (res.destroyed || res.writableEnded) return;
      if ((failed || client.blocked) && res.destroy) res.destroy();
      else res.end();
    } catch { /* already gone */ }
  }

  function authorized(client) {
    if (client.req.aborted || client.res.destroyed || client.res.writableEnded) {
      close(client, true);
      return false;
    }
    try {
      if (!client.checkAuth) return true;
      if (client.checkAuth()) return clients.has(client);
    } catch { /* fail closed */ }
    close(client);
    return false;
  }

  function pruneRevoked() {
    for (const client of clients) authorized(client);
  }

  // A false return accepts this frame. Only later frames wait for drain.
  function write(client, message) {
    try {
      if (client.res.write(message) === false && clients.has(client)) {
        client.blocked = true;
        client.since = Date.now();
        client.res.once('drain', client.drain);
      }
    } catch { close(client, true); }
  }

  function resume(client) {
    if (!clients.has(client) || !authorized(client)) return;
    client.blocked = false;
    while (client.first && !client.blocked) {
      const frame = client.first;
      client.first = frame.next;
      if (!client.first) client.last = null;
      client.count--;
      client.bytes -= frame.bytes;
      write(client, frame.message);
    }
  }

  function send(client, message) {
    if (client.stream) message = 'id: ' + client.stream + '.' + (++client.sequence) + '\n' + message;
    if (!client.blocked) return write(client, message);
    const bytes = Buffer.byteLength(message);
    if (client.count >= MAX_PENDING_EVENTS || client.bytes + bytes > MAX_PENDING_BYTES) {
      // Never drop individual deltas or decisions and then continue a partial stream.
      return close(client, true);
    }
    const frame = { message, bytes, next: null };
    if (client.last) client.last.next = frame;
    else client.first = frame;
    client.last = frame;
    client.count++;
    client.bytes += bytes;
  }

  function ping() {
    for (const client of clients) {
      if (!authorized(client)) continue;
      if (!client.blocked) write(client, ': ping\n\n');
      else if (Date.now() - client.since >= DRAIN_TIMEOUT_MS) close(client, true);
    }
  }

  function broadcast(type, data) {
    if (type === 'job.text' && data?.text) turnTimes.text(jobs?.get(data.jobId));
    if (versions && data?.jobId &&
        (type === 'job.start' || type === 'job.session' || type === 'job.note' || type === 'approval.done' ||
         (type === 'job.step' && data.step?.kind === 'tool') || type === 'approval.ask')) {
      const version = jobs.get(data.jobId)?.version;
      if (version) {
        const event = type === 'approval.ask' ? { id: data.id, tool: data.tool, summary: data.summary } : data;
        try { versions.event(version, type, event); }
        catch (e) {
          console.error('작업 버전 이벤트 저장 실패', e.message);
          jobs.get(data.jobId).versionError = e.message;
        }
      }
    }
    if (!clients.size) return;
    // A batch can acquire a conversation root only when the first session exists.
    if (type === 'job.session' && data && !data.root) {
      const j = jobs.get(data.jobId);
      if (j && j.root) data = { ...data, root: j.root };
    }
    let message;
    for (const client of clients) {
      if (!authorized(client)) continue;
      message ??= eventLine(type, data);
      send(client, message);
    }
  }

  function connect(req, res, replay, checkAuth = req.checkAuth, sequence = false, feed = false) {
    // Legacy parsers require exactly event/data. Opt-in IDs belong to one
    // connection only. Even with Last-Event-ID, rebuild from authorized state:
    // old terminal output, prompts and decisions must never cross sessions.
    const client = {
      req, res, checkAuth, stream: sequence ? randomUUID() : null, sequence: 0,
      feed: !!(feed && signal), dirty: true,
      blocked: false, since: 0, first: null, last: null, count: 0, bytes: 0,
      disconnect: () => close(client, true), drain: () => resume(client),
    };
    clients.add(client);
    if (client.feed) signal.subscribe();
    try {
      req.on('close', client.disconnect);
      req.on('aborted', client.disconnect);
      res.on?.('close', client.disconnect);
      res.on?.('finish', client.disconnect);
      res.on?.('error', client.disconnect);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      write(client, ': connected\n\n');
      if (!clients.has(client) || !authorized(client)) return;
      replay((type, data) => {
        if (!clients.has(client)) return false;
        send(client, eventLine(type, data));
        return clients.has(client);
      });
    } catch { close(client, true); }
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
