'use strict';
// Session discovery and conversation views. The server supplies live state; this
// factory owns only its transcript cache and never starts polling or a server.
const fs = require('fs');
const path = require('path');
const { CONTEXT_END, ULTRA_LINES } = require('./prompts');
const { rolloutId } = require('./codex-child-sessions');

const isAutomated = t => !t || /^\s*</.test(t) || /^\[Request interrupted/i.test(t) || /^This session is being continued/.test(t);
function readHead(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try { const st = fs.fstatSync(fd); const n = Math.min(bytes, st.size); const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, 0); return b.toString('utf8'); } finally { fs.closeSync(fd); }
}

// The desktop app's (or the user's) title for a Claude session is stored in its transcript as custom-title records; the last one wins.
function lastCustomTitle(text) {
  let last = null; const re = /"type":"custom-title","customTitle":"((?:[^"\\]|\\.)*)"/g; let m;
  while ((m = re.exec(text))) last = m[1];
  if (last == null) return null;
  try { return JSON.parse('"' + last + '"'); } catch (e) { return last; }
}

function readTail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try { const st = fs.fstatSync(fd); const n = Math.min(bytes, st.size); const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, st.size - n); return b.toString('utf8'); } finally { fs.closeSync(fd); }
}

// A short display name made from a first prompt when no app title exists.
function shortName(t) {
  let s = stripContext(String(t || '')).replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, '').replace(/[*_#>`]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const cut = s.search(/[.?!。？！\n]|(?<=[가-힣])\s(?=그리고|그럼|근데|그런데)/);
  if (cut > 8) s = s.slice(0, cut);
  return s.length > 32 ? s.slice(0, 32).trim() + '…' : s;
}

function stripContext(t) {
  const s = String(t || ''); const i = s.lastIndexOf(CONTEXT_END); const u = i >= 0 ? s.slice(i + CONTEXT_END.length) : s;
  const v = u.replace(/^\s+/, '');
  const ul = ULTRA_LINES.find(l => v.startsWith(l));
  return ul ? v.slice(ul.length).replace(/^\s+/, '') : u;
}

function createConversations({
  getSessions, getEntries, getRunning, getUsageLog, captureChildUsage,
  AGENTS, profileFolders = () => [], CLAUDE_PROJECTS, CODEX_SESSIONS, CODEX_INDEX, AGY_BRAIN,
  LOG, HELPER_FALLBACK, INTERNAL_DIR, norm, refresh, isDeleted, rootOf,
  claudeAppLinks, claudeModelName, codexChildren, claudeSubFiles, convNameCache,
}) {
  // ---------- conversation list: shared log + each app's own session files ----------
  const headCache = new Map();
  // Named homes are shared by the user's ACC processes. Never import a
  // different server's transcript, or treat it as an automatic CLI login.
  function ownsProfile(profile, id) {
    return !profile || getSessions().cliOwners?.[id]?.split('/')[0] === profile;
  }
  function claudeAppSessions() {
    const out = [], files = [], folders = [];
    for (const base of [CLAUDE_PROJECTS, ...profileFolders('claude').map(p => path.join(p, 'projects'))]) {
      const profile = base === CLAUDE_PROJECTS ? null : path.basename(path.dirname(base));
      try { for (const d of fs.readdirSync(base)) folders.push({ dir: path.join(base, d), profile }); } catch {}
    }
    for (const { dir, profile } of folders) {
      let names = []; try { names = fs.readdirSync(dir); } catch (e) { continue; }
      for (const n of names) {
        const id = n.slice(0, -6);
        if (!n.endsWith('.jsonl') || !ownsProfile(profile, id)) continue;
        const f = path.join(dir, n);
        try { const st = fs.statSync(f); files.push({ f, mtime: st.mtimeMs, size: st.size, id }); } catch {}
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    // A transcript written by `claude -p` (entrypoint sdk-cli: a script, a test or another tool on this PC) is listed only when this
    // window ran that session; Claude's desktop app leaves such runs out of its own list too. Until 1.6.0 every one was listed, and a
    // check run by hand showed up as a conversation of its own.
    // a turn this window is running now counts as its own too: its session reaches `created` (and the shared log) only when it ends,
    // and a new conversation's first turn is listed through its transcript meanwhile
    const live = new Set(); for (const a of AGENTS) for (const j of getRunning()[a] || []) if (j && j.sessionId) live.add(j.sessionId);
    const keep = info => { if (!(info.sdk && !getSessions().created[info.session_id] && !live.has(info.session_id))) out.push(info); };
    for (const it of files.slice(0, 80)) {
      const c = headCache.get(it.f);
      if (c && c.mtime === it.mtime) { if (c.info) keep(c.info); continue; }
      // talk: the transcript holds a conversation (a prompt someone wrote, or an answer). A run of a slash command alone (claude -p /usage
      // or /cost without --no-session-persistence) leaves a transcript with neither; it was listed as an empty "(제목 없음)" until 1.6.0.
      let cwd = null, title = null, appTitle = null, talk = false, said = null, entry = '';
      try {
        const head = readHead(it.f, 200 * 1024);
        for (const line of head.split('\n')) {
          let o; try { o = JSON.parse(line); } catch (e) { continue; }
          if (!cwd && o.cwd) cwd = o.cwd;
          if (!entry && o.entrypoint) entry = String(o.entrypoint);
          if (o.type === 'assistant' && o.message && !o.isSidechain) { talk = true; if (!said && Array.isArray(o.message.content)) { const t = o.message.content.filter(x => x && x.type === 'text').map(x => x.text).join(' ').replace(/\s+/g, ' ').trim(); if (t) said = t.slice(0, 120); } }
          if (!title && o.type === 'user' && o.message && !o.toolUseResult && !o.isMeta) {
            const ct = o.message.content; const t = typeof ct === 'string' ? ct : (ct || []).filter(x => x.type === 'text').map(x => x.text).join(' ');
            if (!isAutomated(t)) { title = stripContext(t).trim().slice(0, 120); talk = true; }
          }
        }
        appTitle = lastCustomTitle(head);
        if (it.size > 200 * 1024) { const t = lastCustomTitle(readTail(it.f, 256 * 1024)); if (t) appTitle = t; }
      } catch (e) { continue; }
      if ((!cwd && !title && !appTitle) || (!talk && !appTitle && it.size <= 200 * 1024) || (cwd && (norm(cwd).startsWith(norm(path.dirname(LOG))) || norm(cwd).startsWith(norm(HELPER_FALLBACK))))) { headCache.set(it.f, { mtime: it.mtime, info: null }); continue; } // skip helper runs (helper folder) and transcripts with no conversation in them
      const info = { agent: 'claude', session_id: it.id, cwd: cwd || '', project: cwd ? path.basename(cwd) : '', title: title || said || '(제목 없음)', appTitle, last_ts: new Date(it.mtime).toISOString(), count: 0, source: 'app', ...(/^sdk/i.test(entry) ? { sdk: true } : {}) };
      headCache.set(it.f, { mtime: it.mtime, info }); keep(info);
    }
    return out;
  }
  function codexThreadNames() {
    const m = {};
    try { for (const l of fs.readFileSync(CODEX_INDEX, 'utf8').split('\n')) { try { const o = JSON.parse(l); if (o.id && o.thread_name) m[o.id] = o.thread_name; } catch (e) { /* skip */ } } } catch (e) { /* none */ }
    return m;
  }
  const CLAUDE_KIDS = 60; // the newest Claude subagents a conversation's helper list shows
  function refreshCodexChildren() {
    const files = [];
    const walk = (dir, depth, profile) => { let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; } for (const d of names) { const p = path.join(dir, d.name); if (d.isDirectory()) { if (depth < 4) walk(p, depth + 1, profile); } else if (d.isFile() && d.name.startsWith('rollout-') && d.name.endsWith('.jsonl')) { try { const st = fs.statSync(p); files.push({ f: p, mtime: st.mtimeMs, size: st.size, profile }); } catch (e) { /* ignore */ } } } };
    walk(CODEX_SESSIONS, 0);
    for (const p of profileFolders('codex')) walk(path.join(p, 'sessions'), 0, path.basename(p));
    files.sort((a, b) => b.mtime - a.mtime);
    const parents = codexChildren.refresh(files, path.dirname(CODEX_INDEX));
    captureChildUsage?.();
    return { files, parents };
  }
  function codexAppSessions() {
    const out = [], { files, parents } = refreshCodexChildren();
    const names = codexThreadNames();
    let ordinary = 0;
    for (const it of files) {
      const fileId = rolloutId(it.f);
      if (!ownsProfile(it.profile, fileId)) continue;
      if (codexChildren.children.has(fileId) || codexChildren.guardians.has(fileId)) continue;
      if (++ordinary > 80 && !parents.has(fileId)) continue;
      const c = headCache.get(it.f);
      if (c && c.mtime === it.mtime) { if (c.info) out.push(c.info); continue; }
      let id = null, cwd = null, title = null, imported = false;
      try {
        for (const line of readHead(it.f, 300 * 1024).split('\n')) {
          let o; try { o = JSON.parse(line); } catch (e) { continue; }
          const p = o.payload || {};
          if (o.type === 'session_meta') { id = p.id || id; cwd = p.cwd || cwd; if (p.source && /vscode|import/i.test(JSON.stringify(p.source)) && p.originator !== 'agent_chat') imported = true; } // threads this window runs through app-server are stamped "vscode" too, with originator agent_chat: its own, not copies
          if (!title && o.type === 'event_msg' && p.type === 'user_message' && !isAutomated(String(p.message || ''))) title = stripContext(String(p.message)).trim().slice(0, 120);
          if (!title && o.type === 'response_item' && p.type === 'message' && p.role === 'user') {
            const t = (p.content || []).map(c => c.text || '').join(' ').trim();
            if (!isAutomated(t) && !/^#\s*AGENTS\.md/i.test(t)) title = stripContext(t).trim().slice(0, 120);
          }
          if (id && cwd && title) break;
        }
      } catch (e) { continue; }
      if (!id) { const m = it.f.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i); id = m ? m[1] : null; }
      if (!id || (cwd && INTERNAL_DIR.test(cwd))) { headCache.set(it.f, { mtime: it.mtime, info: null }); continue; }
      const info = { agent: 'codex', session_id: id, cwd: cwd || '', project: cwd ? path.basename(cwd) : '', title: title || '(제목 없음)', appTitle: names[id] || null, last_ts: new Date(it.mtime).toISOString(), count: 0, source: imported ? 'import' : 'app' };
      headCache.set(it.f, { mtime: it.mtime, info }); out.push(info);
    }
    return out;
  }
  // Antigravity: the conversations this page ran itself (usage records + the last one per folder), so that a turn the Stop hook
  // did not log (stopped, failed, or ended without an answer) can still be picked and resumed, as Claude's and Codex's can.
  function agyKnownSessions() {
    const m = new Map();
    const put = (id, cwd, ts) => { if (!id) return; const p = m.get(id); if (p && String(p.last_ts) >= String(ts || '')) return; const c = cwd || (p && p.cwd) || ''; m.set(id, { agent: 'antigravity', session_id: id, cwd: c, project: c ? path.basename(c) : '', title: '(제목 없음)', appTitle: null, last_ts: ts || (p && p.last_ts) || new Date(0).toISOString(), count: 0, source: 'app' }); };
    for (const r of getUsageLog()) if (r.agent === 'antigravity' && r.kind !== 'helper') put(r.session_id, r.cwd, r.ts);
    for (const [k, v] of Object.entries(getSessions().byFolder)) if (k.startsWith('antigravity|') && v) put(v.session_id, v.cwd, v.updated);
    return [...m.values()].filter(s => typeof s.session_id === 'string' && /^[0-9a-f-]{20,}$/i.test(s.session_id) && fs.existsSync(path.join(AGY_BRAIN, s.session_id))); // only what agy still has on disk
  }
  // Every known session (log first, then app files), one record per session id.
  function allSessions(includeImports) {
    refresh();
    const apps = claudeAppSessions().concat(codexAppSessions(), agyKnownSessions());
    // A note left in a conversation is filed under that conversation's id with whichever model's name was at hand. It is not a session
    // of that model: it counts with the session that really has this id (known from its own turns, else from the app's own files).
    const owner = new Map();
    for (const e of getEntries()) if (e.session_id && e.role !== 'note' && !owner.has(e.session_id)) owner.set(e.session_id, e.agent);
    for (const a of apps) if (!owner.has(a.session_id)) owner.set(a.session_id, a.agent);
    const byId = new Map();
    for (const e of getEntries()) {
      if (!e.session_id) continue;
      const agent = e.role === 'note' ? owner.get(e.session_id) || e.agent : e.agent;
      if (e.role === 'note' && !owner.has(e.session_id) && codexChildren.guardians.has(e.session_id)) continue;
      const k = `${agent}|${e.session_id}`;
      let s = byId.get(k);
      if (!s) { s = { agent, session_id: e.session_id, cwd: e.cwd || '', project: e.project || '', title: null, firstAnswer: null, first_ts: e.ts, last_ts: e.ts, count: 0, source: 'log' }; byId.set(k, s); }
      s.count++; if (String(e.ts) > String(s.last_ts)) { s.last_ts = e.ts; if (e.cwd) { s.cwd = e.cwd; s.project = e.project || s.project; } } /* a session's folder is the one it used last: a desktop session that began in the app's scratch folder and moved to a project folder is listed under the project folder */ if (String(e.ts) < String(s.first_ts)) s.first_ts = e.ts;
      if (e.role === 'user' && !s.title && !isAutomated(String(e.summary || ''))) s.title = stripContext(String(e.summary)).trim().slice(0, 120);
      if (e.role !== 'user' && e.role !== 'note' && !s.firstAnswer) s.firstAnswer = String(e.summary || '').trim().slice(0, 120);
    }
    // A fork can be opened and resumed before its first turn reaches the history log.
    for (const agent of AGENTS) for (const j of getRunning()[agent]) {
      if (j.kind !== 'fork' || !j.root || !j.sessionId) continue;
      const k = agent + '|' + j.sessionId;
      if (!byId.has(k)) byId.set(k, { agent, session_id: j.sessionId, cwd: j.cwd, project: path.basename(j.cwd), title: j.forkName, first_ts: j.startedAt, last_ts: j.startedAt, count: 0, source: 'log' });
    }
    // A session this window ran whose turn ended without an answer (stopped or failed) has nothing in the log: the CLI's hook writes a turn
    // when it ends with an answer. It still belongs to its conversation (a turn moved to a fresh session by the context threshold), or is
    // a conversation of its own (a new conversation stopped at once), so that its request and its stopped or failed card are drawn there.
    for (const [id, q] of Object.entries(getSessions().quiet || {})) {
      const k = (q && q.agent) + '|' + id;
      if (!q || !q.agent || byId.has(k)) continue;
      byId.set(k, { agent: q.agent, session_id: id, cwd: q.cwd || '', project: q.cwd ? path.basename(q.cwd) : '', title: q.request || null, firstAnswer: null, first_ts: q.at, last_ts: q.at, count: 0, source: 'log' });
    }
    const appById = new Map(apps.map(a => [`${a.agent}|${a.session_id}`, a]));
    const list = [];
    for (const s of byId.values()) {
      const a = appById.get(`${s.agent}|${s.session_id}`);
      const appFirst = a && a.title !== '(제목 없음)' ? a.title : null;
      list.push({ ...s, title: s.title || appFirst || s.firstAnswer || '(제목 없음)', appTitle: a ? a.appTitle || null : null, firstAnswer: undefined });
    }
    const have = new Set(list.map(s => `${s.agent}|${s.session_id}`));
    for (const s of apps) {
      if (have.has(`${s.agent}|${s.session_id}`)) continue;
      if (s.source === 'import' && !includeImports) continue;
      list.push({ ...s, first_ts: s.last_ts });
    }
    return list.filter(s => !(s.agent === 'codex' && codexChildren.guardians.has(s.session_id)) && !isDeleted(s.session_id, s.last_ts));
  }
  // Conversations = sessions grouped by their root (cross-agent links).
  function conversationList(includeImports, limit=200) {
    const groups = new Map();
    for (const s of allSessions(includeImports)) {
      if (codexChildren.children.has(s.session_id)) continue;
      const root = rootOf(s.session_id);
      let g = groups.get(root);
      if (!g) { g = { root, session_id: root, members: [], agents: new Set(), latest: {}, latestTs: {}, title: null, rootTitle: null, appTitle: null, rootAppTitle: null, cwd: '', project: '', last_ts: '', first_ts: null, count: 0, source: 'log', webchat: false }; groups.set(root, g); }
      g.members.push(s.session_id); g.agents.add(s.agent); g.count += s.count; if (s.agent === 'claude') (g.claude || (g.claude = [])).push(s.session_id);
      if (String(s.last_ts) > String(g.last_ts)) { g.last_ts = s.last_ts; }
      if (!g.first_ts || String(s.first_ts) < String(g.first_ts)) { g.first_ts = s.first_ts; g.title = s.title; g.appTitle = s.appTitle || g.appTitle; g.cwd = s.cwd; g.project = s.project; g.source = s.source; }
      if (s.session_id === root) { g.rootTitle = s.title; g.rootAppTitle = s.appTitle || null; g.cwd = s.cwd || g.cwd; g.project = s.project || g.project; }
      if (!(getSessions().branchSessions && getSessions().branchSessions[s.session_id]) && (!g.latestTs[s.agent] || String(s.last_ts) > String(g.latestTs[s.agent]))) { g.latestTs[s.agent] = s.last_ts; g.latest[s.agent] = s.session_id; }
      if (getSessions().created[s.session_id]) g.webchat = true;
    }
    const list = [];
    const links = claudeAppLinks();
    for (const g of groups.values()) {
      const title = g.rootTitle || g.title || '(제목 없음)';
      const name = getSessions().names[g.root] || g.rootAppTitle || g.appTitle || shortName(title) || '(이름 없음)';
      const appLinks = {}; for (const m of g.members) if (links[m]) appLinks[m] = links[m].link;
      list.push({ root: g.root, session_id: g.root, members: g.members, agents: AGENTS.filter(a => g.agents.has(a)).concat([...g.agents].filter(a => !AGENTS.includes(a))) /* always in the same order, whichever spoke first */, latest: g.latest, name, named: !!getSessions().names[g.root], title, cwd: g.cwd, project: g.project, last_ts: g.last_ts, count: g.count, source: g.source, webchat: g.webchat, pinned: !!getSessions().pins[g.root], hidden: !!getSessions().hidden[g.root], appLinks, review: getSessions().review[g.root] || null, forkOf: getSessions().forks[g.root] || null, role: getSessions().roles[g.root] || null });
    }
    const childGroups = codexChildren.byConversation(rootOf);
    for (const conv of list) {
      // helper sessions: the threads Codex started by itself, then Claude's subagents (newest first, at most CLAUDE_KIDS)
      const kids = (childGroups.get(conv.root) || []).map(c => ({ ...c, agent: 'codex' }));
      const claude = [];
      for (const sid of (groups.get(conv.root) || {}).claude || []) for (const c of claudeSubFiles.children(sid)) claude.push(c);
      claude.sort((a, b) => b.mtime - a.mtime);
      for (const c of claude.slice(0, CLAUDE_KIDS)) kids.push({ id: c.id, parent: '', name: c.name, last_ts: c.last_ts, depth: 1, agent: 'claude', type: c.type, model: claudeModelName(c.model) || c.model, ...(c.bg ? { bg: true } : {}) });
      if (kids.length) conv.childSessions = kids;
      if (claude.length > CLAUDE_KIDS) conv.childMore = claude.length - CLAUDE_KIDS;
    }
    list.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || String(b.last_ts).localeCompare(String(a.last_ts)));
    for (const c of list) convNameCache.set(c.root, c.name);
    return list.slice(0, limit);
  }
  function findConversation(root) { return conversationList(true).find(c => c.root === root) || null; }

  return { allSessions, conversationList, findConversation, refreshCodexChildren };
}

module.exports = { createConversations, readHead, readTail, stripContext };
