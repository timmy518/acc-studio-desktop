'use strict';

// Native app discovery is independent of the shared journal, version
// database, queue and HTTP server. No CLI process is started here.
const fs = require('node:fs');
const path = require('node:path');
const { CONTEXT_END, ULTRA_LINES } = require('./prompts');
const { rolloutId, fileStamp: stamp } = require('./codex-child-sessions');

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

// Claude can rename a session near the end. Read both existing windows
// through one handle, sharing bytes when they overlap. Decode separately
// so a title outside either original byte range cannot become visible.
const CLAUDE_HEAD = 200 * 1024, CLAUDE_TAIL = 256 * 1024;
function claudeWindows(it) {
  if (it.size <= CLAUDE_HEAD) return { head: readHead(it.f, CLAUDE_HEAD) };
  const fd = fs.openSync(it.f, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, CLAUDE_HEAD + CLAUDE_TAIL));
    if (size === buf.length) {
      fs.readSync(fd, buf, 0, size, 0);
    } else {
      fs.readSync(fd, buf, 0, CLAUDE_HEAD, 0);
      fs.readSync(fd, buf, CLAUDE_HEAD, CLAUDE_TAIL, size - CLAUDE_TAIL);
    }
    return { head: buf.toString('utf8', 0, CLAUDE_HEAD),
      tail: buf.toString('utf8', Math.max(0, buf.length - CLAUDE_TAIL)) };
  } finally { fs.closeSync(fd); }
}

// Most Codex rollouts identify the conversation in their first few lines.
// Stop reading as soon as the caller has the same fields it used to find
// in the 300 KiB prefix. Decode only complete UTF-8 lines across blocks.
function* codexHeadLines(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const limit = Math.min(300 * 1024, fs.fstatSync(fd).size);
    const buf = Buffer.allocUnsafe(Math.min(16 * 1024, limit));
    const decoder = new (require('node:string_decoder').StringDecoder)('utf8');
    let pending = '';
    for (let pos = 0; pos < limit;) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, limit - pos), pos);
      if (!n) break;
      pos += n;
      const lines = decoder.write(buf.subarray(0, n)).split('\n');
      lines[0] = pending + lines[0];
      pending = lines.pop();
      yield* lines;
    }
    yield pending + decoder.end();
  } finally { fs.closeSync(fd); }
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

function createAppIndex({
  getSessions, getRunning, captureChildUsage, AGENTS, profileFolders,
  CLAUDE_PROJECTS, CODEX_SESSIONS, CODEX_INDEX, LOG, HELPER_FALLBACK, INTERNAL_DIR,
  norm, codexChildren,
}) {
  // ---------- conversation list: shared log + each app's own session files ----------
  const headCache = new Map();
  let namesCache, scanFailed = false;
  function remember(it, info) {
    headCache.set(it.f, { stamp: it.stamp, info });
    if (headCache.size > 512) headCache.delete(headCache.keys().next().value);
  }
  function failed(e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') scanFailed = true; }
  // Named homes are shared by the user's ACC processes. Never import a
  // different server's transcript, or treat it as an automatic CLI login.
  function ownsProfile(profile, id) {
    return !profile || getSessions().cliOwners?.[id]?.split('/')[0] === profile;
  }
  function claudeAppSessions() {
    const out = [], files = [], folders = [];
    for (const base of [CLAUDE_PROJECTS, ...profileFolders('claude').map(p => path.join(p, 'projects'))]) {
      const profile = base === CLAUDE_PROJECTS ? null : path.basename(path.dirname(base));
      try { for (const d of fs.readdirSync(base)) folders.push({ dir: path.join(base, d), profile }); } catch (e) { failed(e); }
    }
    for (const { dir, profile } of folders) {
      let names = []; try { names = fs.readdirSync(dir); } catch (e) { failed(e); continue; }
      for (const n of names) {
        const id = n.slice(0, -6);
        if (!n.endsWith('.jsonl') || !ownsProfile(profile, id)) continue;
        const f = path.join(dir, n);
        try { const st = fs.statSync(f); files.push({ f, mtime: st.mtimeMs, size: st.size, stamp: stamp(st), id }); } catch (e) { failed(e); }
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
      if (c && c.stamp === it.stamp) { if (c.info) keep(c.info); continue; }
      // talk: the transcript holds a conversation (a prompt someone wrote, or an answer). A run of a slash command alone (claude -p /usage
      // or /cost without --no-session-persistence) leaves a transcript with neither; it was listed as an empty "(제목 없음)" until 1.6.0.
      let cwd = null, title = null, appTitle = null, talk = false, said = null, entry = '';
      try {
        const { head, tail } = claudeWindows(it);
        for (const line of head.split('\n')) {
          // Once all three fields are set, only a custom title can change
          // the result. Keep the existing rejection of null records.
          if (cwd && entry && title && line.trim() !== 'null') continue;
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
        if (tail) appTitle = lastCustomTitle(tail) || appTitle;
      } catch (e) { failed(e); continue; }
      if ((!cwd && !title && !appTitle) || (!talk && !appTitle && it.size <= CLAUDE_HEAD) || (cwd && (norm(cwd).startsWith(norm(path.dirname(LOG))) || norm(cwd).startsWith(norm(HELPER_FALLBACK))))) { remember(it, null); continue; } // skip helper runs (helper folder) and transcripts with no conversation in them
      const info = { agent: 'claude', session_id: it.id, cwd: cwd || '', project: cwd ? path.basename(cwd) : '', title: title || said || '(제목 없음)', appTitle, last_ts: new Date(it.mtime).toISOString(), count: 0, source: 'app', ...(/^sdk/i.test(entry) ? { sdk: true } : {}) };
      remember(it, info); keep(info);
    }
    return out;
  }
  function codexThreadNames() {
    const names = Object.create(null);
    try {
      const key = stamp(fs.statSync(CODEX_INDEX));
      if (key === namesCache?.key) return namesCache.names;
      for (const line of fs.readFileSync(CODEX_INDEX, 'utf8').split('\n')) {
        if (!line) continue;
        try { const o = JSON.parse(line); if (o.id && o.thread_name) names[o.id] = o.thread_name; } catch { /* partial line */ }
      }
      namesCache = { key, names };
    } catch (e) { failed(e); namesCache = null; }
    return names;
  }
  function refreshCodexChildren() {
    const files = [];
    const walk = (dir, depth, profile) => {
      let names;
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { failed(e); return; }
      for (const d of names) {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (depth < 4) walk(p, depth + 1, profile);
        } else if (d.isFile() && d.name.startsWith('rollout-') && d.name.endsWith('.jsonl')) {
          try {
            const st = fs.statSync(p);
            files.push({ f: p, mtime: st.mtimeMs, size: st.size, stamp: stamp(st), profile });
          } catch (e) { failed(e); }
        }
      }
    };
    walk(CODEX_SESSIONS, 0);
    for (const p of profileFolders('codex')) walk(path.join(p, 'sessions'), 0, path.basename(p));
    files.sort((a, b) => b.mtime - a.mtime);
    // A replacement with a preserved mtime and size must recheck its
    // guardian/child header as well as its conversation title.
    for (const it of files) {
      const header = codexChildren.headers?.get(it.f);
      if (header && header.stamp !== it.stamp) codexChildren.headers.delete(it.f);
    }
    const parents = codexChildren.refresh(files, path.dirname(CODEX_INDEX));
    for (const it of files) {
      const header = codexChildren.headers?.get(it.f);
      if (header) header.stamp = it.stamp;
    }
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
      if (c && c.stamp === it.stamp) { if (c.info) out.push({ ...c.info, appTitle: names[c.info.session_id] || null }); continue; }
      let id = null, cwd = null, title = null, imported = false;
      try {
        for (const line of codexHeadLines(it.f)) {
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
      } catch (e) { failed(e); continue; }
      if (!id) { const m = it.f.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i); id = m ? m[1] : null; }
      if (!id || (cwd && INTERNAL_DIR.test(cwd))) { remember(it, null); continue; }
      const info = { agent: 'codex', session_id: id, cwd: cwd || '', project: cwd ? path.basename(cwd) : '', title: title || '(제목 없음)', appTitle: names[id] || null, last_ts: new Date(it.mtime).toISOString(), count: 0, source: imported ? 'import' : 'app' };
      remember(it, info); out.push(info);
    }
    return out;
  }

  function reset() { scanFailed = false; }
  function healthy() { return !scanFailed; }

  // Warmed entries are hints. Every use still verifies profile ownership,
  // file identity, the live set and the window's own session catalogue.
  async function preload(importHome, claudeAppLinks) {
    const original = codexChildren.headers;
    const profiles = { claude: profileFolders('claude'), codex: profileFolders('codex') };
    const roots = [CLAUDE_PROJECTS, CODEX_SESSIONS, ...profiles.claude, ...profiles.codex];
    if (!roots.some(dir => dir && fs.existsSync(dir))) return false;
    const owners = Object.create(null);
    for (const [id, value] of Object.entries(getSessions().cliOwners || {})) {
      if (typeof value === 'string') owners[id] = value.split('/')[0];
    }
    const result = await readIndex({ profiles, owners, importHome, CLAUDE_PROJECTS, CODEX_SESSIONS,
      CODEX_INDEX, LOG, HELPER_FALLBACK, INTERNAL_DIR });
    if (!result || original !== codexChildren.headers || headCache.size) return false;
    codexChildren.headers = result.headers;
    for (const [file, item] of result.heads) headCache.set(file, item);
    if (result.links) claudeAppLinks?.prime?.(result.links, result.at);
    return true;
  }
  return { claudeAppSessions, codexAppSessions, refreshCodexChildren, reset, healthy, preload, headCache };
}

// Only a one-off background reader. A missing worker, a slow share or an
// older installation always falls back to the existing synchronous reader.
function readIndex(config) {
  const { Worker } = require('node:worker_threads');
  return new Promise(resolve => {
    let worker, timer, done = false;
    function finish(data = null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker?.terminate().catch(() => {});
      resolve(data);
    }
    try {
      worker = new Worker(path.join(__dirname, 'app-index-worker.js'), {
        workerData: { kind: 'acc-app-index', config }, execArgv: [], env: {}, name: 'acc-app-index',
      });
      worker.once('message', finish);
      worker.once('error', () => finish());
      worker.once('exit', () => finish());
      timer = setTimeout(finish, 3600);
    } catch { finish(); }
  });
}

module.exports = { createAppIndex, isAutomated, readHead, readTail, shortName, stripContext };
