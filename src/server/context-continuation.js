'use strict';

const { searchService } = require('./turn-search');

const CONTEXT_RESET_DEFAULT = 200000; // tokens: a session past this is not resumed; the next turn starts fresh with a pack (0 = off)
const CROSS_INDEX_MAX = 60;

function createContextContinuation({
  turnCtx, sessions, rootOf, membersOf, findConversation, preStartNote, T,
  transcriptOf, cache, byLang, NAME, hasAgentChatMcp, getHiddenConvs,
}) {
  const searcher = searchService(turnCtx) || turnCtx;
  // turn_context is offered to a turn only where it is needed (every tool's description is part of every turn's prompt): a turn that
  // starts a fresh session with a pack, and later turns of such a session.
  function tcToolOn(job) {
    return !!(turnCtx && (job.contextPack || job.crossTc || (job.resumeId && sessions.tcSessions && sessions.tcSessions[job.resumeId])));
  }

  function contextResetLimit() {
    const value = sessions.settings.contextResetTokens;
    return value == null ? CONTEXT_RESET_DEFAULT : Math.max(0, Number(value) || 0);
  }

  // A session whose latest model call already carried more context than the threshold is not resumed. The turn starts a new
  // session of the same model inside the same conversation, seeded with a compact pack (recent turns, the table of contents,
  // notes on the files involved, decisions so far); the model opens anything else with the turn_context tool.
  function maybeStartFresh(job) {
    if (!turnCtx || !job.resumeId || job.worker || job.studio || job.debateId || job.fork || job.forkFrom) return;
    const limit = contextResetLimit();
    if (!limit) return;
    const last = turnCtx.lastCtxTokens(job.agent, job.resumeId);
    if (!last || last < limit) return;
    const root = job.root || rootOf(job.resumeId);
    let pack;
    try {
      const visibility = getHiddenConvs ? { hiddenConvs: getHiddenConvs(root) } : {};
      pack = turnCtx.pack({ conv: root, ...visibility, cwd: job.cwd, project: job.project || null, request: job.text || '',
        mentions: require('../studio/ops/studio-context-index').extractFileMentions(job.text || '') });
    } catch (e) { return; }
    if (!pack || !pack.text) return;
    job.freshFrom = job.resumeId; job.root = root;
    if (!job.members) {
      const members = membersOf(root);
      const conversation = findConversation(root);
      if (conversation) for (const id of conversation.members) members.add(id);
      job.members = members;
    }
    job.resumeId = null; job.fork = false; job.interim = null; job.crossFrom = null; job.contextPack = pack.text;
    preStartNote(job, T`이어가던 세션의 컨텍스트가 약 ${Math.round(last / 1000)}K 토큰이라(기준 ${Math.round(limit / 1000)}K) 새 세션으로 이어갑니다 · 맞춤 묶음 약 ${(pack.tokens / 1000).toFixed(1)}K 토큰`);
  }

  // A model joining a conversation it has not spoken in gets the conversation so far (composeBody). When that is longer than the
  // budget, the older part used to be dropped with only "앞부분 N턴 생략"; now it comes as a table of contents (one line per record,
  // with the time read_conversation's `before` takes), plus the version record's table of contents, files and decisions, and the
  // tools to open any of it. A conversation that fits the budget is handed over in full, as before.
  function prepareCross(job) {
    if (!job.crossFrom || !job.members || job.contextPack || job.debateId || job.studio || job.forkFrom) return;
    const root = job.crossFrom;
    const visibility = getHiddenConvs ? { hiddenConvs: getHiddenConvs(job.root || root) } : {};
    // composeBody also reads job.members for the recent part of the handoff.
    if (visibility.hiddenConvs?.size) job.members = new Set([...job.members].filter(id => !visibility.hiddenConvs.has(id)));
    const tr = transcriptOf(job.members, null, null);
    if (!tr.dropped) return;
    const older = cache.entries.filter(e => job.members.has(e.session_id)).slice(0, tr.dropped);
    const shown = older.slice(-CROSS_INDEX_MAX);
    const who = e => e.role === 'user' ? `${require('./prompts').sourceLabel(e, byLang)} → ${NAME[e.agent] || e.agent}` : e.role === 'note' ? byLang('알림', 'Note') : (NAME[e.agent] || e.agent);
    const gone = older.length - shown.length;
    const parts = [byLang(`[앞부분 목차 · ${older.length}개${gone > 0 ? `, 가장 오래된 ${gone}개는 목차에서도 생략` : ''}]`, `[Table of contents of the earlier part · ${older.length}${gone > 0 ? `, the oldest ${gone} left out of it too` : ''}]`) + '\n' + shown.map(e => `${String(e.ts).slice(0, 16)} ${who(e)}: ${String(e.summary || '').replace(/\s+/g, ' ').trim().slice(0, 90)}`).join('\n')];
    if (turnCtx && hasAgentChatMcp()) { // job.agentTools is set later, by buildCommand
      try {
        if (turnCtx.toc({ conv: root, ...visibility, scope: 'conversation', limit: 1 }).lines.length) {
          const p = turnCtx.pack({ conv: root, ...visibility, cwd: job.cwd, project: job.project || null, request: job.text || '', mentions: require('../studio/ops/studio-context-index').extractFileMentions(job.text || ''), budget: 2500, intro: false, withRecent: false });
          if (p && p.text) { parts.push(p.text); job.crossTc = true; }
        }
      } catch (e) { /* the table of contents alone still goes */ }
    }
    job.crossIndex = parts.join('\n\n');
  }
  function turnQuery(p, ctx) {
    if (!turnCtx) throw Error(T('턴 기록 저장소를 쓸 수 없습니다'));
    const op = String(p.op || 'toc');
    const scope = ['conversation', 'project', 'folder', 'all'].includes(p.scope) ? p.scope : undefined;
    const visibility = ctx.hiddenConvs ? { hiddenConvs: ctx.hiddenConvs } : {};
    const base = { conv: ctx.conv || '', cwd: ctx.cwd || '', project: ctx.project, ...visibility }; // project undefined: turn-context takes the one the conversation's latest turn ran with
    if (op === 'toc') return turnCtx.toc({ ...base, scope: scope || 'conversation', limit: p.limit, before: p.before || null });
    if (op === 'version') {
      const ref = String(p.ref || '');
      return ctx.hiddenConvs ? turnCtx.version(ref, visibility) : turnCtx.version(ref);
    }
    if (op === 'file') return turnCtx.file({ ...base, file: p.file, symbol: p.symbol || '', scope: scope || 'all', limit: p.limit });
    if (op === 'search') return searcher.search({ ...base, query: p.query, scope: scope || 'conversation', kind: p.kind || '', limit: p.limit });
    if (op === 'open') return turnCtx.open({ ...visibility, ref: p.ref, part: p.part || '', lines: p.lines || '', grep: p.grep || '', context: p.context, head: p.head, tail: p.tail, max_tokens: p.max_tokens });
    if (op === 'pack') return turnCtx.pack({ ...base, request: String(p.request || ''), mentions: require('../studio/ops/studio-context-index').extractFileMentions(String(p.request || '')) });
    if (op === 'refs') return turnCtx.refs({ ...visibility, ref: String(p.ref || ''), limit: p.limit });
    if (op === 'stats') return turnCtx.stats();
    if (op === 'steps') return turnCtx.jobSteps({ job: p.job, seq: p.seq, clip: p.clip }); // the page's step list (작업 기록), not offered to the models
    throw Error(T('지원하지 않는 op: {0} (toc, version, file, search, open, pack, refs)', op));
  }

  return { tcToolOn, contextResetLimit, maybeStartFresh, prepareCross, turnQuery };
}

module.exports = { createContextContinuation };
