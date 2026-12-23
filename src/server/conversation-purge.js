'use strict';

const fs = require('node:fs');
const path = require('node:path');
const convDelete = require('./conversation-delete');

// The conversation = its root and every session filed under it (all models of a shared conversation, fresh-session continuations,
// delegated and branch sessions). Forks are conversations of their own and stay. A tombstone comes first: sessions.deleted[id] = the
// time of the delete, and every log entry of that session at or before it is left out from then on (rebuild, allSessions); a turn on
// the same session after that time (say, continued in the CLI's own app) is a new conversation that holds only the new records.
// Then the stores are purged (purgeDeleted); sessions.deletePending keeps what is still to do, and the next start finishes it.
// Kept on purpose: the CLIs' own session files, the work versions (the projects' file history), snapshots, the usage ledger, digests,
// backups and the merge notes (merge-log.jsonl).
function createConversationPurge({
  accounts,
  sessions, jobs, debates, teamRuns, underWayRoot, cache, convNameCache, terminals, turnCtx, registry,
  rootOf, jobRoot, membersOf, pendingApprovals, conversationList, forgetCodexSessions, forgetBatches,
  saveSessions, rebuild, refresh, broadcast, holdWork, isDeleted, stepsFile, writeHookMapNow, T,
  LOG, LOG_DIR, LOG_BASE, TURN_FILES, UPLOAD_DIR,
}) {
  function convBusyReason(mine) {
    for (const j of jobs.values()) {
      if (j.status !== 'running' && j.status !== 'queued') continue;
      // A fork's resumeId identifies its parent, which is a separate conversation.
      if ([jobRoot(j), j.root, j.sessionId, j.kind === 'fork' ? '' : j.resumeId, j.teamMember].some(mine)) {
        return T('이 대화에서 진행 중이거나 기다리는 턴이 있습니다. 끝나거나 멈춘 뒤 삭제하세요');
      }
    }
    for (const a of pendingApprovals()) {
      const j = jobs.get(a.jobId);
      if (j && [jobRoot(j), j.sessionId].some(mine)) return T('이 대화에 답을 기다리는 승인 카드가 있습니다. 답한 뒤 삭제하세요');
    }
    for (const d of debates.values()) if (d.status !== 'done' && mine(d.root)) return T('이 대화에서 토론이 진행 중입니다. 끝나거나 중단한 뒤 삭제하세요');
    for (const r of teamRuns.values()) if (r.status !== 'done' && ((r.members || []).some(m => mine(m.root)) || mine(r.mergeRoot))) return T('이 대화가 맡은 팀 작업이 진행 중입니다. 끝나거나 중단한 뒤 삭제하세요');
    for (const r of underWayRoot.values()) if (mine(r)) return T('이 대화에서 진행 중인 작업(자동 검토 대기, 되돌리기, 요약 등)이 있습니다. 끝난 뒤 삭제하세요');
    return '';
  }

  // Schedules and teams that name the conversation: the user removes or changes those first (nothing else is changed behind their back).
  function convReferences(mine) {
    const out = [];
    for (const s of sessions.schedules) if (s && s.kind === 'prompt' && s.conv === 'same' && mine(s.root)) out.push(T('예약 「{0}」', s.name || s.id));
    for (const t of Object.values(sessions.teams || {})) if (t && ((t.members || []).some(m => mine(m.root)) || mine(t.mergeRoot))) out.push(T('팀 「{0}」', t.name || t.id));
    return out;
  }

  async function deleteConversation(root) {
    refresh();
    const conv = conversationList(true, Infinity).find(c => c.root === root) || null; // hidden ones too, and past the first 200
    if (!conv) {
      if (Object.prototype.hasOwnProperty.call(sessions.deleted, root)) return { ok: true, root, already: true };
      return { status: 404, error: T('그런 대화가 없습니다') };
    }
    const members = membersOf(root);
    for (const m of conv.members) members.add(m);
    const mine = id => !!id && (members.has(id) || rootOf(id) === root);
    const busy = convBusyReason(mine);
    if (busy) return { status: 409, error: busy };
    const refs = convReferences(mine);
    if (refs.length) return { status: 409, error: T('이 대화를 쓰는 {0}이(가) 있습니다. 먼저 지우거나 다른 대화로 바꾼 뒤 삭제하세요', refs.join(', ')), refs };
    const ids = markDeleted(root, members, conv);
    rebuild();
    broadcast('conv.deleted', { root, members: ids });
    terminals.dropConversation(ids);
    const r = await purgePending();
    return { ok: true, root, members: ids, complete: r.complete, removed: r.removed };
  }

  function markDeleted(root, members, conv) {
    const ids = [...members];
    const own = cache.entries.filter(e => members.has(e.session_id));
    let at = new Date().toISOString();
    for (const e of own) if (String(e.ts) > at) at = String(e.ts); // a record from a PC whose clock runs ahead is covered as well
    if (String(conv.last_ts || '') > at) at = String(conv.last_ts);
    const uploads = new Set(); // the files attached to its requests; removed later only when nothing else refers to them
    function collectUploads(text) {
      for (const p of convDelete.attachmentPaths(text)) uploads.add(p);
    }
    for (const e of own) if (e.role === 'user') collectUploads(e.summary);
    for (const j of jobs.values()) {
      if ([jobRoot(j), j.sessionId].some(id => id && members.has(id))) collectUploads(j.text);
    }
    for (const id of ids) {
      accounts?.drop(id);
      sessions.deleted[id] = at;
      for (const k of ['names', 'pins', 'hidden', 'autoNamed', 'summaries', 'review', 'roles', 'forks', 'created', 'toolsSeen', 'links', 'tcSessions', 'branchSessions', 'cliOwners']) if (sessions[k]) delete sessions[k][id];
    }
    for (const [k, v] of Object.entries(sessions.links)) if (members.has(v)) delete sessions.links[k];
    for (const [k, v] of Object.entries(sessions.byFolder)) if (v && members.has(v.session_id)) delete sessions.byFolder[k]; // a new message in that folder must not resume a deleted session
    forgetCodexSessions(members);
    for (const [k, j] of jobs) if (j.status === 'done' && [jobRoot(j), j.root, j.sessionId].some(id => id && members.has(id))) jobs.delete(k);
    forgetBatches(members);
    convNameCache.delete(root);
    sessions.deletePending.push({ root, ids, at, uploads: [...uploads] });
    saveSessions(); // the tombstones are on disk before any store is touched
    return ids;
  }

  // One purge at a time; a delete that comes meanwhile runs after it. Each item stays in sessions.deletePending until all of it is done.
  let purgeChain = Promise.resolve();
  function purgePending() {
    const p = purgeChain.then(runPurge, runPurge);
    purgeChain = p.catch(() => {});
    return p;
  }

  function emptyCounts() {
    return { log: 0, turnFiles: 0, steps: 0, turns: 0, uploads: 0 };
  }

  async function runPurge() {
    const release = holdWork(T('대화를 삭제하는 중입니다. 끝난 뒤 다시 시작하세요'));
    const removed = emptyCounts();
    let complete = true;
    try {
      for (const item of [...sessions.deletePending]) {
        let r;
        try { r = await purgeDeleted(item); } catch (e) {
          console.warn('대화 삭제: 정리하지 못했습니다(다음 시작 때 다시 합니다):', e.message);
          complete = false;
          continue;
        }
        for (const k of Object.keys(removed)) removed[k] += r.removed[k] || 0;
        if (r.complete) {
          sessions.deletePending = sessions.deletePending.filter(x => x !== item);
          saveSessions();
        } else complete = false;
      }
    } finally { release(); }
    return { complete, removed };
  }

  async function purgeDeleted(item) {
    const ids = new Set((item.ids || []).map(String));
    const gone = (id, ts) => !!id && ids.has(String(id)) && isDeleted(String(id), ts);
    const dropEntry = o => gone(o.session_id, o.ts);
    const removed = emptyCounts();
    let complete = true;
    function count(what, r) {
      if (r.ok) return r.removed;
      complete = false;
      console.warn(`대화 삭제: ${what}을(를) 다시 쓰지 못했습니다(기록은 이미 보이지 않고, 다음 시작 때 다시 합니다): ${r.error}`);
      return 0;
    }
    // The shared log (hooks append to it from other processes): once it is replaced this server reads it again from the start, so it
    // neither takes the old lines for new ones (page and notices go by time) nor misses what is appended later.
    removed.log += count(LOG, await convDelete.guardedRewrite(LOG, dropEntry, {
      onReplaced: () => { cache.cur = { size: 0, rest: '', entries: [] }; refresh(); },
    }));
    let archived = [];
    try { archived = fs.readdirSync(LOG_DIR).filter(f => f.startsWith(LOG_BASE + '-') && f.endsWith('.jsonl')); }
    catch (e) { complete = false; }
    let reread = false;
    for (const f of archived) {
      removed.log += count(f, await convDelete.guardedRewrite(path.join(LOG_DIR, f), dropEntry, {
        onReplaced: () => { cache.archives.delete(f); reread = true; },
      }));
    }
    if (reread) { cache.lastScan = 0; refresh(); }
    removed.turnFiles = count(TURN_FILES, await convDelete.guardedRewrite(TURN_FILES, o => (o.session_id ? gone(o.session_id, o.ts) : gone(o.root, o.ts))));
    for (const id of ids) {
      const f = stepsFile(id);
      removed.steps += count(f, await convDelete.guardedRewrite(f, o => gone(id, o.ts)));
      try { if (fs.statSync(f).size === 0) fs.unlinkSync(f); } catch (e) { /* none */ }
    }
    if (turnCtx) {
      try { removed.turns = turnCtx.deleteTurns([...ids].map(id => ({ id, until: sessions.deleted[id] }))); }
      catch (e) { complete = false; console.warn('대화 삭제: 턴 기록을 지우지 못했습니다:', e.message); }
    }
    if (registry) {
      try { for (const id of ids) registry.setConvProject(id, null); } catch (e) { complete = false; }
      writeHookMapNow();
    }
    for (const p of item.uploads || []) {
      if (!convDelete.insideDir(UPLOAD_DIR, p)) continue; // outside the uploads folder, or gone already
      if (cache.entries.some(e => String(e.summary || '').includes(p)) || [...jobs.values()].some(j => String(j.text || '').includes(p))) continue; // still used elsewhere
      try { fs.unlinkSync(p); removed.uploads++; } catch (e) { /* in use: it stays */ }
    }
    return { complete, removed };
  }

  return { deleteConversation, purgePending };
}

module.exports = { createConversationPurge };
