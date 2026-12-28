'use strict';
// Session discovery and conversation views. The server supplies live state; this
// factory owns only its transcript cache and never starts polling or a server.
const fs = require('fs');
const path = require('path');
const { snapshotFor } = require('./shared-log');
const { createAppIndex, isAutomated, readHead, readTail, shortName, stripContext } = require('./app-sessions');

function createConversations({
  getSessions, getEntries, getRunning, getUsageLog, captureChildUsage,
  AGENTS, profileFolders = () => [], CLAUDE_PROJECTS, CODEX_SESSIONS, CODEX_INDEX, AGY_BRAIN,
  LOG, HELPER_FALLBACK, INTERNAL_DIR, norm, refresh, isDeleted, rootOf,
  claudeAppLinks, claudeModelName, codexChildren, claudeSubFiles, convNameCache,
}) {
  const CLAUDE_KIDS = 60;
  const appIndex = createAppIndex({
    getSessions, getRunning, captureChildUsage, AGENTS, profileFolders,
    CLAUDE_PROJECTS, CODEX_SESSIONS, CODEX_INDEX, LOG, HELPER_FALLBACK, INTERNAL_DIR, norm, codexChildren,
  });
  const { claudeAppSessions, codexAppSessions, refreshCodexChildren } = appIndex;

  // Antigravity: the conversations this page ran itself (usage records + the last one per folder), so that a turn the Stop hook
  // did not log (stopped, failed, or ended without an answer) can still be picked and resumed, as Claude's and Codex's can.
  function agyKnownSessions() {
    const m = new Map();
    const put = (id, cwd, ts) => { if (!id) return; const p = m.get(id); if (p && String(p.last_ts) >= String(ts || '')) return; const c = cwd || (p && p.cwd) || ''; m.set(id, { agent: 'antigravity', session_id: id, cwd: c, project: c ? path.basename(c) : '', title: '(제목 없음)', appTitle: null, last_ts: ts || (p && p.last_ts) || new Date(0).toISOString(), count: 0, source: 'app' }); };
    for (const r of getUsageLog()) if (r.agent === 'antigravity' && r.kind !== 'helper') put(r.session_id, r.cwd, r.ts);
    for (const [k, v] of Object.entries(getSessions().byFolder)) if (k.startsWith('antigravity|') && v) put(v.session_id, v.cwd, v.updated);
    return [...m.values()].filter(s => typeof s.session_id === 'string' && /^[0-9a-f-]{20,}$/i.test(s.session_id) && fs.existsSync(path.join(AGY_BRAIN, s.session_id))); // only what agy still has on disk
  }
  // A generation covers ordinary appends and late inserts. Rotation, rewrites
  // and deletion changes start a fresh one. Plain mutable arrays are uncached.
  const summaries = new WeakMap();
  function loggedSessions(fallback, canExtend) {
    const rows = getEntries();
    const view = snapshotFor?.(rows);
    let state = view && summaries.get(view.generation);
    if (!state || state.count > rows.length) {
      state = { count: 0, view, sizes: new Map(), owners: new Map(), unresolved: new Map(), byId: new Map(), first: new WeakMap() };
      if (view) summaries.set(view.generation, state);
    }
    const { owners, unresolved, byId, first, sizes } = state;
    const unknown = id => fallback.get(id) || (codexChildren.guardians.has(id) ? false : null);
    function own(e) {
      if (e.session_id && e.role !== 'note' && !owners.has(e.session_id)) owners.set(e.session_id, e.agent);
    }
    // Adjacent request/reply rows and per-session replays often share
    // the same owner. Never reuse this pointer across a refresh.
    let recent;
    function add(e) {
      if (!e.session_id) return;
      // Only indexed log generations can receive an out-of-order batch.
      // Plain arrays are rebuilt on every call, so skip ordinal tracking.
      const ordinal = view ? sizes.get(e.session_id) || 0 : 0;
      if (view) sizes.set(e.session_id, ordinal + 1);
      let agent = e.agent;
      if (e.role === 'note') {
        if (owners.has(e.session_id)) agent = owners.get(e.session_id) || agent;
        else {
          const source = unknown(e.session_id);
          unresolved.set(e.session_id, source);
          if (source === false) return;
          agent = source || agent;
        }
      }
      let s = recent;
      if (!s || s.agent !== agent || s.session_id !== e.session_id) {
        const k = `${agent}|${e.session_id}`;
        s = byId.get(k);
        if (!s) {
          s = { agent, session_id: e.session_id, cwd: e.cwd || '', project: e.project || '', title: null,
            firstAnswer: null, first_ts: e.ts, last_ts: e.ts, count: 0, source: 'log' };
          byId.set(k, s);
          if (view) first.set(s, ordinal);
        }
        recent = s;
      }
      s.count++;
      // Sessions can start in a scratch folder before moving to a project.
      if (String(e.ts) > String(s.last_ts)) {
        s.last_ts = e.ts;
        if (e.cwd) { s.cwd = e.cwd; s.project = e.project || s.project; }
      }
      if (String(e.ts) < String(s.first_ts)) s.first_ts = e.ts;
      if (e.role === 'user' && !s.title && !isAutomated(String(e.summary || ''))) s.title = stripContext(String(e.summary)).trim().slice(0, 120);
      if (e.role !== 'user' && e.role !== 'note' && !s.firstAnswer) s.firstAnswer = String(e.summary || '').trim().slice(0, 120);
    }

    // A late batch replaces the sorted view but only adds to each session.
    // Bucket sizes reveal all changes, even after several missed refreshes.
    const positions = state.view !== view ? view.positions() : null;
    const dirty = positions && new Set();
    let replay = false;
    if (positions) {
      for (const [id, bucket] of positions) {
        if (!id) continue;
        // Legacy numeric IDs can share a string key with another session.
        if (typeof id !== 'string') { replay = true; break; }
        if (bucket.length !== sizes.get(id)) dirty.add(id);
      }
    } else {
      for (let i = state.count; i < rows.length; i++) own(rows[i]);
    }
    for (const [id, previous] of unresolved) {
      if (owners.has(id) || unknown(id) !== previous) {
        if (positions) dirty.add(id);
        else { replay = true; break; }
      }
    }
    if (replay) {
      owners.clear();
      unresolved.clear();
      byId.clear();
      sizes.clear();
      state.count = 0;
      for (const e of rows) own(e);
    }
    if (positions && !replay) {
      for (const [key, s] of byId) if (dirty.has(s.session_id)) byId.delete(key);
      for (const id of dirty) {
        owners.delete(id);
        unresolved.delete(id);
        sizes.delete(id);
        const bucket = positions.get(id);
        for (const i of bucket) own(rows[i]);
        for (const i of bucket) add(rows[i]);
      }
      // Group order breaks ties. The first contribution's ordinal within
      // its session survives insertions into other sessions.
      const rank = s => positions.get(s.session_id)[first.get(s)];
      state.byId = new Map([...byId].sort((a, b) => rank(a[1]) - rank(b[1])));
    } else {
      for (let i = state.count; i < rows.length; i++) add(rows[i]);
    }
    state.count = rows.length;
    state.view = view;
    // Only this call's live and stopped sessions may extend the map.
    return view && canExtend ? new Map(state.byId) : state.byId;
  }

  // Every known session (log first, then app files), one record per session id.
  function allSessions(includeImports) {
    refresh();
    appIndex.reset();
    const apps = claudeAppSessions().concat(codexAppSessions(), agyKnownSessions());
    // A note left in a conversation is filed under that conversation's id with whichever model's name was at hand. It is not a session
    // of that model: it counts with the session that really has this id (known from its own turns, else from the app's own files).
    const owner = new Map();
    for (const a of apps) if (!owner.has(a.session_id)) owner.set(a.session_id, a.agent);
    const quiet = Object.entries(getSessions().quiet || {});
    const running = getRunning();
    const byId = loggedSessions(owner, quiet.length || AGENTS.some(a => running[a].length !== 0));
    // A fork can be opened and resumed before its first turn reaches the history log.
    for (const agent of AGENTS) for (const j of running[agent]) {
      if (j.kind !== 'fork' || !j.root || !j.sessionId) continue;
      const k = agent + '|' + j.sessionId;
      if (!byId.has(k)) byId.set(k, { agent, session_id: j.sessionId, cwd: j.cwd, project: path.basename(j.cwd), title: j.forkName, first_ts: j.startedAt, last_ts: j.startedAt, count: 0, source: 'log' });
    }
    // A session this window ran whose turn ended without an answer (stopped or failed) has nothing in the log: the CLI's hook writes a turn
    // when it ends with an answer. It still belongs to its conversation (a turn moved to a fresh session by the context threshold), or is
    // a conversation of its own (a new conversation stopped at once), so that its request and its stopped or failed card are drawn there.
    for (const [id, q] of quiet) {
      const k = (q && q.agent) + '|' + id;
      if (!q || !q.agent || byId.has(k)) continue;
      byId.set(k, { agent: q.agent, session_id: id, cwd: q.cwd || '', project: q.cwd ? path.basename(q.cwd) : '', title: q.request || null, firstAnswer: null, first_ts: q.at, last_ts: q.at, count: 0, source: 'log' });
    }
    const appById = new Map();
    for (const a of apps) appById.set(a.agent + '|' + a.session_id, a);
    const list = [];
    for (const [key, s] of byId) {
      const a = appById.get(key);
      const appFirst = a && a.title !== '(제목 없음)' ? a.title : null;
      list.push({ ...s, title: s.title || appFirst || s.firstAnswer || '(제목 없음)', appTitle: a ? a.appTitle || null : null, firstAnswer: undefined });
    }
    for (const s of apps) {
      if (byId.has(`${s.agent}|${s.session_id}`)) continue;
      if (s.source === 'import' && !includeImports) continue;
      list.push({ ...s, first_ts: s.last_ts });
    }
    return list.filter(s => !(s.agent === 'codex' && codexChildren.guardians.has(s.session_id)) && !isDeleted(s.session_id, s.last_ts));
  }
  // Conversations = sessions grouped by their root (cross-agent links).
  function conversationList(includeImports, limit=200) {
    const groups = new Map();
    const rows = allSessions(includeImports);
    const sessions = getSessions();
    for (const s of rows) {
      if (codexChildren.children.has(s.session_id)) continue;
      const root = rootOf(s.session_id);
      let g = groups.get(root);
      if (!g) { g = { root, session_id: root, members: [], agents: new Set(), latest: {}, latestTs: {}, title: null, rootTitle: null, appTitle: null, rootAppTitle: null, cwd: '', project: '', last_ts: '', first_ts: null, count: 0, source: 'log', webchat: false }; groups.set(root, g); }
      g.members.push(s.session_id); g.agents.add(s.agent); g.count += s.count; if (s.agent === 'claude') (g.claude || (g.claude = [])).push(s.session_id);
      if (String(s.last_ts) > String(g.last_ts)) { g.last_ts = s.last_ts; }
      if (!g.first_ts || String(s.first_ts) < String(g.first_ts)) { g.first_ts = s.first_ts; g.title = s.title; g.appTitle = s.appTitle || g.appTitle; g.cwd = s.cwd; g.project = s.project; g.source = s.source; }
      if (s.session_id === root) { g.rootTitle = s.title; g.rootAppTitle = s.appTitle || null; g.cwd = s.cwd || g.cwd; g.project = s.project || g.project; }
      if (!(sessions.branchSessions && sessions.branchSessions[s.session_id]) && (!g.latestTs[s.agent] || String(s.last_ts) > String(g.latestTs[s.agent]))) { g.latestTs[s.agent] = s.last_ts; g.latest[s.agent] = s.session_id; }
      if (sessions.created[s.session_id]) g.webchat = true;
    }
    const list = [...groups.values()];
    const links = claudeAppLinks();
    for (const g of list) g.pinned = !!sessions.pins[g.root];
    list.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || String(b.last_ts).localeCompare(String(a.last_ts)));
    // A name is needed for every root, including rows below the page limit.
    // Build the complete public shape only for the rows being returned.
    const page = [], shown = limit >= 0 ? Math.trunc(limit) : list.slice(0, limit).length;
    for (const g of list) {
      const title = g.rootTitle || g.title || '(제목 없음)';
      const name = sessions.names[g.root] || g.rootAppTitle || g.appTitle || shortName(title) || '(이름 없음)';
      convNameCache.set(g.root, name);
      if (page.length >= shown) continue;
      const appLinks = {};
      for (const m of g.members) if (links[m]) appLinks[m] = links[m].link;
      page.push({ root: g.root, session_id: g.root, members: g.members, agents: g.agents.size === 1 ? [...g.agents] : AGENTS.filter(a => g.agents.has(a)).concat([...g.agents].filter(a => !AGENTS.includes(a))) /* always in the same order, whichever spoke first */, latest: g.latest, name, named: !!sessions.names[g.root], title, cwd: g.cwd, project: g.project, last_ts: g.last_ts, count: g.count, source: g.source, webchat: g.webchat, pinned: g.pinned, hidden: !!sessions.hidden[g.root], appLinks, review: sessions.review[g.root] || null, forkOf: sessions.forks[g.root] || null, role: sessions.roles[g.root] || null });
    }
    const childGroups = codexChildren.byConversation(rootOf);
    for (const conv of page) {
      // helper sessions: the threads Codex started by itself, then Claude's subagents (newest first, at most CLAUDE_KIDS)
      const kids = (childGroups.get(conv.root) || []).map(c => ({ ...c, agent: 'codex' }));
      const claude = [];
      for (const sid of (groups.get(conv.root) || {}).claude || []) for (const c of claudeSubFiles.children(sid)) claude.push(c);
      claude.sort((a, b) => b.mtime - a.mtime);
      for (const c of claude.slice(0, CLAUDE_KIDS)) kids.push({ id: c.id, parent: '', name: c.name, last_ts: c.last_ts, depth: 1, agent: 'claude', type: c.type, model: claudeModelName(c.model) || c.model, ...(c.bg ? { bg: true } : {}) });
      if (kids.length) conv.childSessions = kids;
      if (claude.length > CLAUDE_KIDS) conv.childMore = claude.length - CLAUDE_KIDS;
    }
    return page;
  }
  function findConversation(root) { return conversationList(true).find(c => c.root === root) || null; }

  // Sidebar-only cache validation. Read the actual running sets (including
  // SDK sessions) and profile catalogue, even if no journal row has arrived.
  conversationList.sidebarState = () => {
    if (!appIndex.healthy()) return null;
    const live = [];
    for (const agent of AGENTS) for (const j of getRunning()[agent]) {
      if (!j?.sessionId) continue;
      live.push([agent, j.id, j.sessionId, j.root, j.startedAt, j.kind, j.cwd, j.forkName,
        !!(j.worker || j.branchOf || j.studio || j.resumeId || j.fork || j.freshFrom || j.crossFrom),
        stripContext(j.text).trim().slice(0, 120)]);
    }
    return [profileFolders('claude'), profileFolders('codex'), live];
  };

  return { allSessions, conversationList, findConversation, refreshCodexChildren, preload: appIndex.preload };
}

module.exports = { createConversations, readHead, readTail, stripContext };
