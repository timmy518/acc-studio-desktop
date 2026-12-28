'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { canonicalPath, isUnc } = require('./request-trust');
const { T } = require('./i18n');
const zlib = require('node:zlib');
const { selectorFor } = require('./shared-log');
const { resourceBudget } = require('./resource-budget');

// A recorded version takes precedence. Only the final fallback inspects the working tree.
function gitDiff(cwd, absFile, realFile) {
  return new Promise(resolve => {
    let workDir = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : '';
    let rel = workDir ? path.relative(workDir, absFile) : '..';
    if (!workDir || rel.startsWith('..') || path.isAbsolute(rel)) {
      const parent = path.dirname(absFile);
      if (!fs.existsSync(parent)) return resolve({ error: T('대상 파일의 폴더를 찾을 수 없습니다') });
      workDir = parent;
      rel = path.basename(absFile);
    }
    const run = (args, cb) => {
      const c = spawn('git', ['-c', 'safe.directory=*', '-c', 'core.fsmonitor=false',
        '-c', 'core.hooksPath=', '--literal-pathspecs', ...args], { cwd: workDir, windowsHide: true });
      let out = '', err = '';
      c.stdout.on('data', d => out += d);
      c.stderr.on('data', d => err += d);
      c.on('error', () => cb(null, 'git 없음'));
      c.on('close', code => cb(out, code ? err : null));
    };
    run(['rev-parse', '--is-inside-work-tree'], (out, err) => {
      if (err || !/true/.test(out || '')) return resolve({ error: T('git 저장소가 아니라 변경 전후 비교를 만들 수 없습니다'), untracked: true });
      run(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--', rel], (diff, err2) => {
        if (err2) return resolve({ error: err2.slice(0, 300) });
        if (diff && diff.trim()) return resolve({ diff });
        run(['status', '--porcelain', '--', rel], (st) => {
          if (/^\?\?/.test(st || '')) { let head = ''; try { head = fs.readFileSync(realFile, 'utf8').split('\n').slice(0, 200).join('\n'); } catch (e) { /* ignore */ }
          return resolve({ newFile: true, content: head }); }
          run(['diff', '--no-ext-diff', '--no-textconv', '--no-color', 'HEAD~1', '--', rel], (d2) => resolve(d2 && d2.trim() ? { diff: d2, note: T('이미 커밋됨: 직전 커밋과의 차이') } : { error: T('변경 내용이 없습니다(이미 커밋되었거나 되돌려졌습니다)') }));
        });
      });
    });
  });
}

function createHistoryRoutes({
  json, readBody, pageBuild, NAME, norm, workRemoteOk, isLoopback, fileView,
  conversations: { sessions, rootOf, membersOf, findConversation, conversationList, summarize },
  log: { cache, refresh, isDeleted, getUsageLog, usageReport, turnQuery, ctxView },
  children: { claudeSubFiles, claudeModelName, codexChildren, readWorkPage },
  steps: { turnStepStore, endedFields, claudeStepOf, turnStepsFor },
  jobs, jobRoot, versions, fileJournal, turnFilesFor, snapshotStore, snapshotsOn, git,
}) {
  const secretName = fileView?.secretName || require('./file-view').secretName;

  // Keep the three original positions relative to the side pane and the POST header check.
  function match(req, url) {
    switch (url.pathname) {
      case '/api/entries': return entries;
      case '/api/deleted': return deleted;
      case '/api/sessions': return listSessions;
      case '/api/usage': return usage;
      case '/api/snapshots': return snapshots;
    }
    if (req.method !== 'GET') return null;
    switch (url.pathname) {
      case '/api/child-session-log': return childLog;
      case '/api/turns': return turns;
      case '/api/context-usage': return contextUsage;
      default: return null;
    }
  }

  function matchRecords(url) {
    switch (url.pathname) {
      case '/api/files': return files;
      case '/api/steps': return steps;
      case '/api/diff': return diff;
      default: return null;
    }
  }

  function matchExport(req, url) {
    if (url.pathname === '/api/export') return exportMarkdown;
    if (req.method === 'POST' && url.pathname === '/api/summarize') return summarizeConversation;
    return null;
  }

  function sessionEntries(members, since = '', limit = Infinity) {
    if (cache.select) return cache.select(members, since, limit);
    // An older live host can still supply a plain log cache after a route reload.
    return cache.entries.filter(e => members.has(e.session_id) && (!since || String(e.ts) > since)).slice(-limit);
  }

  // Only the chat page asks for links. Each delivery is still one entry in
  // its own conversation. Never add the other half to a model's context.
  const sendKey = e => {
    const p = e.promptSource;
    if (!e.inboxJob || p?.kind !== 'peer' ||
        !(e.role === 'user' || (e.role === 'note' && p.channel === 'answer')) ||
        !['question', 'guidance', 'instruction', 'answer'].includes(p.channel) ||
        !Number.isSafeInteger(p.number) || p.number <= 0 || !p.agent || !e.agent) return;
    const from = [p.agent, p.senderWorker], to = [e.agent, p.recipientWorker];
    return JSON.stringify([e.host, p.number, ...(p.channel === 'answer' ? [to, from] : [from, to])]);
  };
  // The shared log replaces its array on deletion, reorder or rotation.
  // A normal poll only indexes the appended suffix, never rereads the log.
  const sendIndexes = new WeakMap();
  function sendPairs(list) {
    const positions = new Map();
    for (let i = 0; i < list.length; i++) if (sendKey(list[i])) positions.set(list[i], i);
    if (!positions.size) return [];
    const log = cache.entries;
    let sends = sendIndexes.get(log);
    if (!sends || sends.size > log.length) {
      sends = { size: 0, groups: new Map(), verified: new WeakMap() };
      sendIndexes.set(log, sends);
    }
    for (; sends.size < log.length; sends.size++) {
      const e = log[sends.size], key = sendKey(e);
      if (!key) continue;
      if (!sends.groups.has(key)) sends.groups.set(key, { asks: [], answers: [] });
      const g = sends.groups.get(key);
      (e.promptSource.channel === 'answer' ? g.answers : g.asks).push(e);
    }
    // Older hosts did not save the other job ID. Only trust an exact
    // exchange in the recipient's own journal, never a reused number.
    // Journal text is only compared, never returned to the browser.
    const records = new Map();
    const sameBody = (saved, text) => typeof saved === 'string' && !!saved &&
      (saved === text || saved.replace(/\n│ /g, '\n') === text);
    let liveMessages;
    function exchangeFor(q) {
      const session = q.session_id, job = jobs.get(q.inboxJob);
      // A reload can happen before a pre-update turn writes its journal.
      // Resolve that turn against its live exchange without a disk read.
      if (job && job.status !== 'done') {
        if ((job.sessionId || job.root) !== session || !turnStepStore.messageReader) return;
        try {
          liveMessages ||= turnStepStore.messageReader();
          return liveMessages({ jobId: job.id, started: job.startedAt, live: true });
        } catch { return; }
      }
      if (!records.has(session)) {
        const byJob = new Map();
        try {
          for (const r of turnStepStore.read(session)) {
            if (r.session_id === session && Array.isArray(r.messages)) byJob.set(r.jobId, r.messages);
          }
        } catch { /* A missing journal leaves the received messages intact. */ }
        records.set(session, byJob);
      }
      return records.get(session).get(q.inboxJob);
    }
    function matches(q, a) {
      if (q.inboxJob === a.inboxJob) return false;
      if (q.inboxPeer || a.inboxPeer) {
        return (!q.inboxPeer || q.inboxPeer === a.inboxJob) &&
          (!a.inboxPeer || a.inboxPeer === q.inboxJob);
      }
      if (sends.verified.get(q) === a) return true;
      if (!q.session_id || a.ts < q.ts || !versions) return false;
      const ms = exchangeFor(q);
      if (!ms?.some(m => m?.incoming && m.number === q.promptSource.number && m.kind === q.promptSource.channel &&
          m.at <= q.ts && m.answeredAt >= q.ts && m.answeredAt <= a.ts &&
          Date.parse(a.ts) - Date.parse(m.answeredAt) <= 20 * 60000 &&
          sameBody(m.text, q.summary) && sameBody(m.answer, a.summary))) return false;
      sends.verified.set(q, a);
      return true;
    }
    // Use response offsets for halves already on this page. The projection
    // of an off-page partner includes only the fields the Send row needs.
    const ref = e => positions.get(e) ?? { ts: e.ts, agent: e.agent, role: e.role, host: e.host,
      session_id: e.session_id, inboxJob: e.inboxJob, promptSource: e.promptSource, summary: e.summary };
    const pairs = [], seen = new Set();
    for (const e of positions.keys()) {
      const group = sends.groups.get(sendKey(e));
      if (!group?.answers.length || !group.asks.length || seen.has(group)) continue;
      seen.add(group);
      const candidateAnswers = group.answers.some(a => positions.has(a));
      for (const q of group.asks) {
        if (!candidateAnswers && !positions.has(q)) continue;
        const answers = group.answers.filter(a => matches(q, a));
        if (answers.length !== 1) continue;
        const a = answers[0];
        if (!positions.has(q) && !positions.has(a)) continue;
        if (group.asks.some(other => other !== q && matches(other, a))) continue;
        pairs.push([ref(q), ref(a)]);
      }
    }
    return pairs;
  }


  function entries(req, res, url) {
    refresh();
    const since = url.searchParams.get('since') || '';
    const session = url.searchParams.get('session') || '';
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 400, 1), 5000);
    const cursor = !session && url.searchParams.get('cursor');
    const feed = cursor && cache.feed?.(cursor);
    let list;
    if (feed?.added) list = feed.added;
    else if (session) {
      const m = membersOf(rootOf(session));
      list = sessionEntries(m, since, url.searchParams.get('history') === '1' ? Infinity : limit);
    } else if (since) {
      list = cache.select ? cache.select(null, since) : cache.entries.filter(e => String(e.ts) > since);
    } else list = cache.entries.slice(-limit);
    // On a stale cursor include the recent tail as well. Page deduplication
    // makes this safe across log rotation, restarts and long disconnections.
    if (feed && !feed.added && cursor !== '1' && since && list.length < limit) {
      const tail = cache.entries.slice(-limit);
      const covered = new Set(tail);
      list = list.filter(e => !covered.has(e)).concat(tail);
    }
    return sendList(req, res, list.length, {
      ...(feed ? { cursor: feed.cursor } : {}),
      now: new Date().toISOString(),
      total: cache.entries.length,
      logSize: cache.cur.size,
      error: cache.error,
      build: pageBuild(),
      ...(url.searchParams.get('sendPairs') === '1' && { sendPairs: sendPairs(list) }),
      entries: list
    });
  }

  function deleted(req, res, url) {
    const id = String(url.searchParams.get('session') || '');
    const removed = id && Object.prototype.hasOwnProperty.call(sessions.deleted, id) && sessions.deleted[id];
    return json(res, 200, { session: id, deleted: removed || null });
  }

  // Only the ordinary sidebar poll may reuse discovery. Sending, permissions,
  // history, imports and explicit refreshes always use the live conversation list.
  let sidebar;
  function sidebarState() {
    let live;
    if (conversationList.sidebarState) {
      live = conversationList.sidebarState();
      if (!live) return null;
    } else {
      // During an update the host can still own an older discovery factory.
      if (Object.keys(sessions.cliOwners || {}).length) return null;
      live = [];
      for (const j of jobs.values()) if (j.status === 'running' && j.sessionId) {
        live.push([j.id, j.sessionId, j.root, j.agent, j.startedAt, j.kind, j.cwd, j.forkName, j.text,
          !!(j.worker || j.branchOf || j.studio || j.resumeId || j.fork || j.freshFrom || j.crossFrom)]);
      }
    }
    const { links, created, names, pins, hidden, review, forks, roles, deleted,
      quiet, branchSessions, cliOwners, byFolder } = sessions;
    return JSON.stringify([links, created, names, pins, hidden, review, forks, roles,
      deleted, quiet, branchSessions, cliOwners, byFolder, live, getUsageLog().length]);
  }

  function listSessions(req, res, url) {
    const pending = conversationList.warming?.();
    if (pending) return pending.then(() => {
      if (!res.destroyed && !res.writableEnded) return listSessions(req, res, url);
    });
    const p = url.searchParams;
    const imports = p.get('imports') === '1', history = p.get('history') === '1';
    const ordinary = req.method === 'GET' && !imports && !history && !p.has('fresh');
    const start = Date.now();
    if (ordinary && sidebar && start >= sidebar.at && start < sidebar.until) {
      refresh();
      if (!cache.error && sidebar.entries === cache.entries && sidebar.size === cache.cur.size &&
          sidebar.count === cache.entries.length && sidebar.children === codexChildren.children &&
          sidebar.guardians === codexChildren.guardians && sidebar.state === sidebarState()) {
        return sendSessions(req, res, sidebar.rows);
      }
    }
    sidebar = null;
    const rows = conversationList(imports, history ? Infinity : 200);
    const end = Date.now(), cost = end - start;
    if (ordinary && !cache.error && rows.length) {
      const state = sidebarState();
      // Coalesce bursts on fast hosts. Bound external-only discovery lag on
      // slow filesystems, measuring from completion like the desktop reader.
      const ttl = cost < 80 ? 1000 : Math.min(60000, Math.max(16000, cost * 15));
      if (state) sidebar = { rows, entries: cache.entries, size: cache.cur.size, count: cache.entries.length,
        children: codexChildren.children, guardians: codexChildren.guardians, state, at: end, until: end + ttl };
    }
    return sendSessions(req, res, rows);
  }

  function sendSessions(req, res, rows) {
    return sendList(req, res, rows.length, { now: new Date().toISOString(), sessions: rows });
  }

  // Keep separate slots so an ordinary sidebar poll cannot evict a long
  // history between clicks. Authorize and select rows on every request.
  const lists = { entries: {}, sessions: {} };
  function listBody(data, key) {
    const slot = lists[key], rows = data[key];
    const tight = resourceBudget().level === 'low';
    const limit = (key === 'entries' ? (tight ? 1792 : 3840) : 256) * 1024;
    if (slot.value && slot.value.bytes.length > limit) {
      clearTimeout(slot.expiry);
      slot.value = null;
    }
    const recent = slot.value;
    const indexed = data.entries && cache.select && selectorFor?.(cache.entries) === cache.select;
    if (indexed && recent?.source?.deref() === cache.entries && recent.rows.length === rows.length &&
        rows.every((row, i) => row === recent.rows[i])) return recent;

    // Session discovery and older hosts may return mutable rows. Only reuse
    // their compressed bytes after comparing the entire serialized list.
    const text = JSON.stringify(rows) + '}';
    if (text.length > limit || Buffer.byteLength(text) > limit) return { text };
    const bytes = Buffer.from(text);
    if (!indexed && recent && bytes.equals(recent.bytes)) return recent;
    const value = slot.value = { bytes };
    if (indexed) { value.source = new WeakRef(cache.entries); value.rows = rows; }
    clearTimeout(slot.expiry);
    slot.expiry = setTimeout(() => { slot.value = null; }, tight ? 8000 : 15000).unref();
    return value;
  }

  // Avoid the zlib queue and even parsing Accept-Encoding for the common
  // empty/one-row poll. Small replies use the original serializer.
  function sendList(req, res, count, data) {
    if (req.method !== 'GET' || count < 10) return json(res, 200, data);
    const encodings = String(req.headers?.['accept-encoding'] || '').split(',');
    const accepts = encodings.some(value => {
      const match = /^\s*gzip\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(value);
      return match && (match[1] === undefined || Number(match[1]) > 0);
    });
    if (count >= (data.sessions ? 96 : 256) && count <= 16384 && (accepts || (data.entries && json.serialized))) {
      if (res.destroyed || res.writableEnded) return;
      const { entries, sessions, ...meta } = data;
      const key = entries ? 'entries' : 'sessions';
      const prefix = Buffer.from(JSON.stringify(meta).slice(0, -1) + ',"' + key + '":');
      // An off-page Send partner can contribute a large projection. Never
      // compress a large, changing header on the main thread.
      if (accepts && prefix.length > 65535) return sendCompressed(res, data);
      const body = listBody(data, key);
      if (accepts) return sendCompressed(res, data, body, prefix);
      return json.serialized(res, 200, body.text ? prefix + body.text : Buffer.concat([prefix, body.bytes]));
    }
    if (!accepts) return json(res, 200, data);
    return sendCompressed(res, data);
  }

  // One gzip member, so strict decoders also see the entire response.
  // Z_SYNC_FLUSH ends the changing prefix on a byte boundary. The final
  // DEFLATE blocks are independent, and the trailer covers both parts.
  async function encodeList(body, prefix) {
    body.pending ??= new Promise(resolve => {
      zlib.deflateRaw(body.bytes, { level: 3 }, (err, bytes) => resolve(err ? null : bytes));
    });
    const blocks = await body.pending;
    if (!blocks) { body.pending = null; return null; }
    const header = zlib.gzipSync(prefix, { level: 0, finishFlush: zlib.constants.Z_SYNC_FLUSH });
    const trailer = Buffer.allocUnsafe(8);
    trailer.writeUInt32LE(zlib.crc32(body.bytes, zlib.crc32(prefix)), 0);
    trailer.writeUInt32LE(prefix.length + body.bytes.length, 4);
    return Buffer.concat([header, blocks, trailer]);
  }

  async function sendCompressed(res, data, body, prefix) {
    const compressed = body?.bytes ? await encodeList(body, prefix).catch(() => null) : await new Promise(resolve => {
      zlib.gzip(body ? prefix + body.text : JSON.stringify(data), { level: 1 }, (err, bytes) => resolve(err ? null : bytes));
    });
    if (res.destroyed || res.writableEnded) return;
    if (!compressed) return json(res, 200, data);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' });
    return res.end(compressed);
  }

  async function childLog(req, res, url) {
    const id = url.searchParams.get('session'), root = url.searchParams.get('root');
    const sub = claudeSubFiles.child(id); // a Claude subagent the helper list found (never a path from the client)
    if (sub) {
      if (rootOf(sub.session) !== root) return json(res, 404, { error: T('보조 세션을 찾을 수 없습니다.') });
      try { return json(res, 200, await claudeSubFiles.page(sub, Number(url.searchParams.get('cursor') || 0), { stepOf: claudeStepOf, T, modelName: claudeModelName })); }
      catch (e) { return json(res, e instanceof RangeError ? 400 : 404, { error: T('작업 로그를 읽을 수 없습니다.') }); }
    }
    // Only resolve server-indexed child IDs. Never take a filesystem path from a client.
    const child = codexChildren.children.get(id), lineage = child && codexChildren.lineage(id);
    if (!lineage || rootOf(lineage.ancestor) !== root) return json(res, 404, { error: T('보조 세션을 찾을 수 없습니다.') });
    try { return json(res, 200, await readWorkPage(child, Number(url.searchParams.get('cursor') || 0))); }
    catch (e) { return json(res, e instanceof RangeError ? 400 : 404, { error: T('작업 로그를 읽을 수 없습니다.') }); }
  }

  async function turns(req, res, url) {
    const p = Object.fromEntries(url.searchParams);
    try { return json(res, 200, await turnQuery(p, {
      conv: p.conv ? rootOf(String(p.conv)) : '',
      cwd: p.cwd || '',
      project: p.project !== undefined ? (p.project || null) : undefined
    })); } catch (e) { return json(res, 400, { error: e.message }); }
  }

  function usage(req, res, url) {
    const q = url.searchParams;
     const root = req.headers?.['x-acc-conversation'] || '';
     const report = query => root && /^[a-zA-Z0-9.:_~-]{1,256}$/.test(root)
       ? usageReport(query, rootOf(root)) : usageReport(query);
     if (!['from', 'to', 'period'].some(k => q.has(k)))
      return json(res, 200, report(Number(q.get('days')) || 7));
    const invalid = () => json(res, 400, { error: 'invalid_usage_range' });
    if (q.has('days') || ['from', 'to', 'period'].some(k => q.getAll(k).length > 1)) return invalid();
    try {
      return json(res, 200, report({ from: q.get('from'), to: q.get('to'), period: q.get('period') }));
    } catch (e) {
      if (e.code === 'invalid_usage_range') return invalid();
      throw e;
    }
  }

  function contextUsage(req, res, url) {
    const q = String(url.searchParams.get('root') || '');
    return json(res, 200, ctxView(q ? rootOf(q) : ''));
  }

  async function snapshots(req, res, url) {
    const sid = url.searchParams.get('session') || ''; const cwd = url.searchParams.get('cwd') || '';
    const before = url.searchParams.get('before') || '';
    const root = sid ? rootOf(sid) : '';
    const members = sid ? membersOf(root) : new Set();
    if (sid) { const conv = findConversation(root); if (conv) for (const m of conv.members) members.add(m); }
    const mine = s => (s.sessionId && members.has(s.sessionId)) || (root && s.root === root) || (cwd && (norm(s.cwd) === norm(cwd) || norm(s.repo) === norm(cwd) || norm(cwd).startsWith(norm(s.repo) + '/')));
    const list = snapshotStore.list().filter(mine).sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    let match = null;
    if (before) match = list.find(s => s.kind === 'turn' && String(s.ts) <= before && ((s.sessionId && members.has(s.sessionId)) || (root && s.root === root)) && (new Date(before) - new Date(s.ts)) < 3 * 3600 * 1000) || null;
    const isGit = cwd && fs.existsSync(cwd) ? (await git(['rev-parse', '--is-inside-work-tree'], { cwd })).code === 0 : false;
    return json(res, 200, {
      snapshots: list.slice(0, 100),
      match,
      git: isGit,
      settings: sessions.settings,
      snapshotsOn: snapshotsOn()
    }); // the box shows what really happens before a turn
  }

  function sessionIds(sid) {
    const ids = new Set([sid]);
    for (const m of membersOf(rootOf(sid))) ids.add(m);
    return ids;
  }

  function files(req, res, url) {
    return json(res, 200, { records: turnFilesFor(sessionIds(url.searchParams.get('session') || '')) });
  }

  function stepCount(r) {
    // A child step is nested in its parent row and is not counted twice.
    return Array.isArray(r.steps) ? r.steps.filter(s => s && !s.parent).length : 0;
  }

  // The timeline sends only counts. Opening one page reads at most 100
  // compact steps and the input/output previews for just those tools.
  function stepPage(req, res, url, record) {
    const params = url.searchParams, all = record.steps || [];
    if (!params.has('offset') && !params.has('limit')) return json(res, 200, { steps: all });
    const offset = Number(params.get('offset') ?? 0), limit = Number(params.get('limit') ?? 100);
    const whole = params.get('whole') === '1';
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (whole && limit !== 1)) {
      return json(res, 400, { error: T('수행 단계 범위가 올바르지 않습니다.') });
    }
    const page = { offset, total: all.length, steps: all.slice(offset, offset + limit) };
    if (params.get('tools') === '1' && versions && workRemoteOk(req)) {
      try { page.entries = page.steps.some(s => s?.kind === 'tool') ? turnStepStore.toolPage(record, offset, limit, whole) : []; }
      catch { page.entries = null; } // Keep the basic list when the separate tool store cannot be read.
    }
    return json(res, 200, page);
  }

  function timelineRecord(record, live = false) {
    const { steps, ...summary } = record;
    if (steps?.length) {
      summary.stepTotal = steps.length;
      summary.stepRef = { session: record.session_id, ts: record.ts, job: record.jobId || '', ...(live ? { live: 1 } : {}) };
    }
    return summary;
  }

  function commandSummary(record) {
    if (record.worker) return { worker: record.worker, agent: record.agent };
    return record.command ? { command: record.command, agent: record.agent, model: record.model, effort: record.effort } : {};
  }

  function steps(req, res, url) {
    const sid = url.searchParams.get('session') || '';
    const ids = sessionIds(sid);
    const view = url.searchParams.get('view');
    // the whole view: the stopped and failed turns of every session it shows (sessions=a,b,…, finished at or after since), in one answer
    // instead of one request per conversation
    if (view === 'ended') {
      const since = String(url.searchParams.get('since') || '');
      const list = [...new Set(String(url.searchParams.get('sessions') || '').split(',').map(s => s.trim()).filter(Boolean))].slice(0, 300);
      const records = [];
      for (const id of list) for (const r of turnStepStore.read(id)) {
        if (r.ok !== false || !r.jobId || (since && String(r.ts || '') < since) || isDeleted(r.session_id, r.ts)) continue;
        records.push({
          session_id: r.session_id,
          ts: r.ts,
          jobId: r.jobId,
          tail: r.tail,
          ms: r.ms,
          stepCount: stepCount(r),
          ...commandSummary(r), ...endedFields(r)
        });
      }
      return json(res, 200, { records });
    }
    if (view === 'turn') {
      const ts = url.searchParams.get('ts');
      const job = url.searchParams.get('job') || '';
      let record;
      if (sid && ts && !isDeleted(sid, ts)) {
        if (url.searchParams.get('live') === '1' && job && versions && workRemoteOk(req)) {
          const j = jobs.get(job);
          if (j && j.status !== 'done' && (j.sessionId || jobRoot(j)) === sid && j.startedAt === ts) {
            record = { session_id: sid, agent: j.agent, jobId: j.id, started: ts, steps: j.steps, contextId: j.tc?.id };
          } else {
            // A turn may finish between opening the timeline and paging through it.
            record = turnStepStore.read(sid).find(r => r.session_id === sid && r.started === ts && r.jobId === job);
          }
        } else {
          record = turnStepStore.read(sid).find(r => r.session_id === sid && r.ts === ts && String(r.jobId || '') === job);
        }
      }
      return record ? stepPage(req, res, url, record) : json(res, 404, { error: T('작업 과정 기록을 찾을 수 없습니다.') });
    }
    if (sid && url.searchParams.get('history') === '1' && versions && workRemoteOk(req)) return history(res, ids, view === 'timeline');
    const stepRecs = currentVersionLinks(turnStepsFor(ids));
    if (sid && versions) attachVersions(stepRecs, sid, ids);
    if (view === 'summary') {
      return json(res, 200, { records: stepRecs.map(r => ({
        session_id: r.session_id, ts: r.ts, jobId: r.jobId, tail: r.tail, ms: r.ms,
        stepCount: stepCount(r), versions: r.versions, ...commandSummary(r),
        ...endedFields(r) // a turn that was stopped or failed: what its card shows after a reload
      })) });
    }
    return json(res, 200, { records: stepRecs });
  }

  // The step log is append-only. Resolve its cached pointer before merging
  // database records, so a withdrawn snapshot cannot reappear as a second diff.
  function currentVersionLinks(rows) {
    const detached = versions?.detachedVersions?.();
    if (!detached?.size) return rows;
    return rows.map(r => {
      if (!detached.has(r.version) && !r.versions?.some(v => detached.has(v.version))) return r;
      const next = { ...r };
      if (detached.has(r.version)) next.version = detached.get(r.version);
      if (r.versions) next.versions = r.versions.filter(v => !detached.has(v.version));
      return next;
    });
  }

  function attachVersions(stepRecs, sid, ids) {
    try {
      const byJob = new Map();
      const runs = versions.conversationRuns([...ids]);
      for (const r of runs) {
        if (!Array.isArray(r.changedFiles) || !r.changedFiles.length) continue;
        const k = r.jobId || r.version;
        const arr = byJob.get(k) || [];
        if (!arr.some(v => v.version === r.version)) arr.push({
          version: r.version,
          project: r.project,
          projectName: r.projectName || path.basename(r.folder || '') || r.project,
          folder: r.folder,
          changedFiles: r.changedFiles,
          ts: r.ts,
          session_id: r.session_id,
          agent: r.agent
        });
        byJob.set(k, arr);
      }
      const attached = new Set();
      for (const sr of stepRecs) {
        if (sr.jobId && byJob.has(sr.jobId)) { sr.versions = byJob.get(sr.jobId); attached.add(sr.jobId); }
      }
      for (const [k, arr] of byJob.entries()) {
        if (attached.has(k)) continue;
        stepRecs.push({
          jobId: k,
          agent: arr[0].agent,
          session_id: arr[0].session_id || sid,
          ts: arr[0].ts,
          steps: [],
          versions: arr
        });
      }
    } catch {}
  }

  function versionInfo(r) {
    return {
      version: r.version, project: r.project, projectName: r.projectName, folder: r.folder,
      registered: !!r.registered, captureMode: r.captureMode || 'full',
      changedFiles: r.changedFiles, completeDiff: r.completeDiff,
    };
  }

  // The conversation timeline merges stored usage, steps, project versions and active jobs, in that order.
  function history(res, ids, compact) {
    const belongs = r => ids.has(r.session_id || r.root);
    const records = new Map();
    for (const r of getUsageLog()) if (r.jobId && belongs(r)) records.set(r.jobId, {
      jobId: r.jobId,
      agent: r.agent,
      session_id: r.session_id || r.root,
      started: Number.isFinite(r.ms) && Number.isFinite(Date.parse(r.ts)) ? new Date(Date.parse(r.ts)-r.ms).toISOString() : null,
      ts: r.ts,
      finishedAt: r.ts,
      ok: r.ok,
      steps: []
    });
    for (const r of currentVersionLinks(turnStepsFor(ids).filter(belongs))) records.set(r.jobId || r, { ...(compact ? timelineRecord(r) : r), finishedAt: r.ts });
    for (const r of versions.conversationRuns([...ids])) {
      const key = r.jobId || r.version;
      const prev = records.get(key);
      const status = r.ok == null ? (versions.active.has(r.version) ? '실행 중' : '종료 기록 없음') : (r.ok ? '성공' : '실패·중단');
      const entry = versionInfo(r);
      const prevVersions = Array.isArray(prev?.versions) ? prev.versions :
        (prev?.version && prev.version !== r.version ? [versionInfo(prev)] : []);
      const nextVersions = prevVersions.some(v => v.version === r.version) ? prevVersions : [...prevVersions, entry];
      const mergedFiles = nextVersions.every(v => Array.isArray(v.changedFiles))
        ? [...new Set(nextVersions.flatMap(v => nextVersions.length > 1
          ? v.changedFiles.map(f => (v.projectName || v.project) + '/' + f) : v.changedFiles))]
        : r.changedFiles;
      records.set(key, {
        ...prev,
        ...r,
        status,
        versions: nextVersions,
        changedFiles: mergedFiles,
        completeDiff: nextVersions.every(v => v.completeDiff) ? 1 : 0
      });
    }
    for (const j of jobs.values()) if (j.status !== 'done' && (ids.has(j.sessionId || jobRoot(j)))) {
      const current = { ...records.get(j.id), jobId: j.id, agent: j.agent, promptSource: j.promptSource, ts: j.startedAt || j.createdAt, request: j.text,
        status: j.status === 'queued' ? '대기 중' : '실행 중', session_id: j.sessionId || jobRoot(j), started: j.startedAt, steps: j.steps || [], version: j.version, journal: j.fileJournal?.id };
      records.set(j.id, compact ? timelineRecord(current, true) : current);
    }
    return json(res, 200, { records: [...records.values()].filter(r => !isDeleted(r.session_id, r.ts)), fileEdits: fileJournal ? fileJournal.conversationEdits([...ids]) : [] });
  }

  async function diff(req, res, url) {
    const cwd = String(url.searchParams.get('cwd') || '');
    const file = String(url.searchParams.get('file') || '');
    const verId = String(url.searchParams.get('version') || '');
    const relParam = String(url.searchParams.get('rel') || '');
    const sidParam = String(url.searchParams.get('session') || '');
    const local = isLoopback && isLoopback(req);
    const remote = isLoopback && !local;
    const reveal = local && url.searchParams.get('reveal') === '1';
    const denied = () => json(res, 403, { error: T('제외된 경로의 파일입니다') });
    if (remote && [cwd, file, relParam].some(isUnc)) return denied();
    const blocked = p => (remote && isUnc(p)) || fileView?.isBlocked?.(p) || (!reveal && secretName(p));
    function checkedFile(base, name) {
      try {
        if (remote && (isUnc(base) || isUnc(name))) return null;
        const absFile = path.resolve(base, name);
        if (blocked(absFile)) return null;
        const realFile = canonicalPath(absFile);
        if (blocked(realFile)) return null;
        return { absFile, realFile };
      } catch { return null; }
    }
    const target = file && checkedFile(cwd, file);
    if (file && !target) return denied();
    if (versions && (verId || (file && sidParam))) {
      const forbidden = Symbol('blocked diff');
      const tryVersionDiff = async (runId, targetRel) => {
        const rec = versions.record(runId);
        let rel = targetRel;
        if (!rel && file && rec.folder) {
          const abs = path.resolve(cwd || rec.folder, file);
          const candidate = path.relative(rec.folder, abs).split(path.sep).join('/');
          if (candidate && !candidate.startsWith('..') && !path.isAbsolute(candidate)) rel = candidate;
          else rel = file.replace(/\\/g, '/');
        }
        if (!rel) return null;
        if (!checkedFile(rec.folder || cwd, rel)) throw forbidden;
        const d = await versions.compareFiles(runId, new URLSearchParams({ view: 'patch', path: rel }));
        const reg = versions.getRegisteredProject(rec.project);
        const projLabel = reg?.name || path.basename(rec.folder || '') || rec.project;
        if (d.reason === 'binary') return {
          error: T`바이너리 파일입니다 (${d.after?.bytes ?? d.before?.bytes ?? 0} B)`,
          note: T`자체 작업 버전 · ${projLabel}`,
          version: runId,
          file: rel
        };
        if (d.reason === 'large') return {
          error: T('128 KiB 이상 큰 파일은 작업 기록(/versions) 화면에서 확인하세요'),
          note: T`자체 작업 버전 · ${projLabel}`,
          version: runId,
          file: rel
        };
        if (d.reason === 'skipped') return {
          error: T('제외된 경로의 파일입니다'),
          note: T`자체 작업 버전 · ${projLabel}`,
          version: runId,
          file: rel
        };
        if (d.patch) return { diff: d.patch, note: T`자체 작업 버전 · ${projLabel}`, version: runId, file: rel };
        if (d.change === 'added') return { newFile: true, content: '', note: T`새 빈 파일 · ${projLabel}`, version: runId, file: rel };
        return { error: T('변경된 줄이 없습니다'), note: T`자체 작업 버전 · ${projLabel}`, version: runId, file: rel };
      };
      try {
        if (verId) {
          const out = await tryVersionDiff(verId, relParam);
          if (out) return json(res, 200, out);
        } else if (sidParam && file) {
          const ids = sessionIds(sidParam);
          const runs = versions.conversationRuns([...ids]).reverse();
          const abs = path.resolve(cwd || '', file);
          for (const r of runs) {
            if (!r.folder || !Array.isArray(r.changedFiles) || !r.changedFiles.length) continue;
            const rel = path.relative(r.folder, abs).split(path.sep).join('/');
            if (r.changedFiles.includes(rel)) {
              const out = await tryVersionDiff(r.version, rel);
              if (out) return json(res, 200, out);
            }
          }
        }
      } catch (e) {
        if (e === forbidden) return denied();
      }
    }
    if (!file) return json(res, 400, { error: 'cwd/file required' });
    // Git treats directories as recursive pathspecs, which would skip the per-file checks.
    const st = fs.statSync(target.realFile, { throwIfNoEntry: false });
    if (st && !st.isFile()) return denied();
    return json(res, 200, await gitDiff(cwd ? path.resolve(cwd) : path.dirname(target.absFile), target.absFile, target.realFile));
  }

  function exportMarkdown(req, res, url) {
    refresh();
    const root = rootOf(url.searchParams.get('session') || '');
    if (!root) { res.writeHead(400); return res.end('session required'); }
    const conv = findConversation(root); const members = membersOf(root);
    if (conv) for (const m of conv.members) members.add(m);
    const list = sessionEntries(members);
    const name = (conv && conv.name) || root;
    const lines = [`# ${name}`, '', `- 폴더: ${(conv && conv.cwd) || ''}`, `- 세션: ${[...members].join(', ')}`, `- 내보낸 시각: ${new Date().toISOString()}`, '', '---', ''];
    for (const e of list) {
      const who = e.role === 'user' ? `${require('./prompts').sourceLabel(e)} → ${NAME[e.agent] || e.agent}` : (NAME[e.agent] || e.agent);
      lines.push(`## ${who} · ${String(e.ts).replace('T', ' ').slice(0, 19)} UTC${e.host ? ' · ' + e.host : ''}`, '', String(e.summary || ''), '');
    }
    const fname = `${String(name).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)}.md`;
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fname)}` });
    return res.end(lines.join('\n'));
  }

  async function summarizeConversation(req, res) {
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    const root = rootOf(String(b.root || '')); if (!root) return json(res, 400, { error: 'root required' });
    refresh();
    return json(res, 200, await summarize(root));
  }

  return { match, matchRecords, matchExport };
}

module.exports = { createHistoryRoutes };
