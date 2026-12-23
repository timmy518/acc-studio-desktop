'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { createMessenger } = require('./agent-messages');

// One messenger per server. Look up usage and the queue at delivery time, including when a
// running recipient exits and a message has to become a separate turn or a note.
function createConversationMessaging({
  sessions, jobs, cache, LOG, getUsageLog, nextJobId, defaultCwd, enqueue, broadcast, refresh,
  membersOf, rootOf, findConversation, conversationList, asAgent, stripContext, fmtTurn,
  byLang, T, NAME, CONTEXT_END, claudeInbox,
}) {
  function jobRoot(j) {
    if (!j) return '';
    // A native fork reads the parent's resumeId but runs in its own new session.
    return rootOf(j.root || j.group?.root || j.sessionId || (j.kind === 'fork' ? '' : j.resumeId) || '');
  }

  // Make a job continue the given conversation: resume this model's own session in it (forking one the desktop app owns),
  // or start a new session seeded with the whole conversation when this model has not spoken in it yet.
  function attachToConversation(job, root, direct) {
    const conv = findConversation(root);
    const members = membersOf(root);
    if (conv) for (const m of conv.members) members.add(m);
    job.root = root; job.members = members;
    const mine = conv && conv.latest ? conv.latest[job.agent] : null;
    if (mine) {
      job.resumeId = mine;
      if (job.agent === 'claude' && !sessions.created[mine] && direct !== true) job.fork = true;
      // what did the other side say since this model's last turn in the conversation?
      refresh();
      let lastMine = '';
      for (const e of cache.entries) if (members.has(e.session_id) && !sessions.branchSessions?.[e.session_id] && e.agent === job.agent && e.role !== 'user' && e.role !== 'note' && String(e.ts) > lastMine) lastMine = String(e.ts);
      job.interim = lastMine || '1970-01-01';
      // what came in while that last turn ran (another model's answer, a note) was never shown to it: go back to the turn's start
      const t0 = sessions.turnStart && sessions.turnStart[mine];
      if (t0 && lastMine && String(t0) < lastMine) job.interimFrom = String(t0);
    } else job.crossFrom = root; // new session for this model, seeded with the conversation so far
  }

  // The model that spoke last in a conversation (used when a relay or team step does not name one).
  function lastAgentOf(root, conv) {
    const m = membersOf(root); if (conv) for (const x of conv.members) m.add(x);
    for (let i = cache.entries.length - 1; i >= 0; i--) { const e = cache.entries[i]; if (m.has(e.session_id) && !sessions.branchSessions?.[e.session_id]) return asAgent(e.agent); }
    return (conv && conv.agents && conv.agents[0]) || 'claude';
  }

  // The model/effort the user last used in a conversation (from the usage records): relays, team steps and reviews reuse it instead of the default model.
  function lastChoiceFor(root, agent) {
    const m = membersOf(root); const conv = findConversation(root); if (conv) for (const x of conv.members) m.add(x);
    const usageLog = getUsageLog();
    for (let i = usageLog.length - 1; i >= 0; i--) { const r = usageLog[i]; if (r.agent === agent && r.kind !== 'helper' && !sessions.branchSessions?.[r.session_id] && (m.has(r.session_id) || r.root === root)) return { model: r.model || '', effort: r.effort || '' }; }
    return { model: '', effort: '' };
  }
  function lastHeads(c) {
    const m = new Set(c.members); let u = '', a = '';
    for (let i = cache.entries.length - 1; i >= 0 && (!u || !a); i--) { const e = cache.entries[i]; if (!m.has(e.session_id) || sessions.branchSessions?.[e.session_id]) continue; if (e.role === 'user') { if (!u) u = stripContext(String(e.summary || '')).slice(0, 140); } else if (e.role !== 'note' && !a) a = String(e.summary || '').slice(0, 140); }
    return { last_user: u, last_answer: a };
  }

  function busyOf(root) {
    const running = [], queued = [];
    for (const j of jobs.values()) { if (j.status !== 'running' && j.status !== 'queued') continue; if (jobRoot(j) !== root) continue; (j.status === 'running' ? running : queued).push({ jobId: j.id, agent: j.agent, since: j.startedAt || j.createdAt, text: stripContext(String(j.text || '')).slice(0, 160) }); }
    return { running, queued };
  }
  function convSummary(c) { const b = busyOf(c.root); return { id: c.root, name: c.name, role: c.role ? c.role.name : '', folder: c.project, cwd: c.cwd, agents: c.agents, last_ts: c.last_ts, turns: c.count, busy: b.running.length > 0, running: b.running, queued: b.queued.length, ...lastHeads(c) }; }
  // Does an id a model gave point at this conversation (its root or one of its sessions, in full or by its first characters)?
  function refersTo(ref, conv, root) {
    const s = String(ref || '').trim(); if (!s || !root) return false;
    const ids = [root].concat(conv ? conv.members : []);
    return ids.includes(s) || (s.length >= 6 && ids.some(id => String(id).startsWith(s)));
  }
  const OWN_CONV_MSG = '그 대화는 지금 네가 있는 이 대화다. send_to_conversation은 이 대화를 함께 쓰는 다른 모델에게 보낼 때만 agent에 그 모델을 정해 쓸 수 있다(사용자 지시를 옮기는 것이면 as_user_instruction=true). 참고만 할 것은 leave_note에 이 대화의 id를 넣어 남기고(여러 모델이 함께 쓰는 대화일 때), 맡길 일은 delegate로 맡겨라.';
  // mine: the asking turn's conversation. Conversations the user hid are out of the models' reach unless they are the asker's own (the list
  // tool leaves them out too).
  function resolveConversation(ref, exclude, mine) {
    const s = String(ref || '').trim(); if (!s) return { error: '대화 이름이나 id가 필요합니다' };
    const all = conversationList(true).filter(c => !c.hidden || (mine && c.root === mine) || (exclude && c.root === exclude));
    if (exclude && refersTo(s, all.find(c => c.root === exclude), exclude)) return { error: OWN_CONV_MSG, own: true };
    const list = all.filter(c => c.root !== exclude);
    const byId = list.find(x => x.root === s) || (s.length >= 6 && list.find(x => x.root.startsWith(s))) || list.find(x => x.members.includes(s));
    if (byId) return { conv: byId };
    const q = s.toLowerCase();
    const exact = list.filter(x => (x.name || '').toLowerCase() === q || (x.role && (x.role.name || '').toLowerCase() === q));
    if (exact.length === 1) return { conv: exact[0] };
    const part = list.filter(x => ((x.name || '') + ' ' + (x.title || '') + ' ' + ((x.role && x.role.name) || '') + ' ' + (x.project || '')).toLowerCase().includes(q));
    if (!exact.length && part.length === 1) return { conv: part[0] };
    if (!exact.length && !part.length) return { error: `'${s}'에 맞는 대화가 없다. list_conversations로 이름을 확인하라.` };
    return { error: `'${s}'에 맞는 대화가 여러 개다: ` + (exact.length ? exact : part).slice(0, 6).map(x => `${x.name} (id ${x.root.slice(0, 8)}${x.role && x.role.name ? ', 역할 ' + x.role.name : ''}, ${x.project || ''})`).join(' / ') + '. id로 지정하라.' };
  }
  function turnsOf(conv, n, before) { const m = new Set(conv.members); return cache.entries.filter(e => m.has(e.session_id) && (!before || String(e.ts) < String(before))).slice(-Math.min(Math.max(Number(n) || 6, 1), 30)).map(e => ({ ts: e.ts, agent: e.agent, role: e.role, text: String(e.summary || '').slice(0, 1500) })); }
  // A note is written straight into the shared log for the target conversation: no model turn, but it shows in the page and rides along as context next time.
  function noteEntry(targetConv, fromLabel, message) {
    const e = { ts: new Date().toISOString(), agent: asAgent((targetConv.agents || [])[0]), role: 'note', session_id: targetConv.root, cwd: targetConv.cwd || '', project: targetConv.project || '', host: os.hostname(), summary: `${byLang('[알림 · ', '[Note · ')}${fromLabel}] ${message}`.slice(0, 4000) };
    try { fs.appendFileSync(LOG, JSON.stringify(e) + '\n'); refresh(); } catch (err) { return { error: '기록 파일에 쓰지 못했다: ' + err.message }; }
    broadcast('conv.note', { root: targetConv.root, ts: e.ts });
    return { ok: true, ts: e.ts };
  }

  // Limits on models handing work to each other: none unless the user sets them in ⚙ settings (settings.agentLimits, 0 = none).
  //   depth    how many turns deep a chain of turns started by models may go (A→B→C is 2)
  //   perTurn  how many messages, sends and delegations one turn may make
  //   reserve5h / reserveWeek   % of a 5-hour / weekly subscription window to keep: delegate refuses a model with no more left than that
  function agentLimitsOf() {
    const a = (sessions.settings && sessions.settings.agentLimits) || {};
    const n = v => Math.max(0, Math.round(Number(v) || 0));
    return { depth: n(a.depth), perTurn: n(a.perTurn), reserve5h: Math.min(n(a.reserve5h), 100), reserveWeek: Math.min(n(a.reserveWeek), 100) };
  }
  // One more message, send or delegation by this turn: an error text when it goes over the user's per-turn limit.
  function overTurnLimit(me) {
    if (!me) return '';
    me.agentOut = (me.agentOut || 0) + 1;
    const max = agentLimitsOf().perTurn;
    return max && me.agentOut > max ? `한 턴에 다른 모델에게 보내거나 맡기는 일은 사용자가 정한 ${max}번까지다. 사용자에게 알려라.` : '';
  }

  // ---------- messages into running turns (agent-messages.js) ----------
  const jobLabel = j => { const c = jobRoot(j) ? findConversation(jobRoot(j)) : null; return byLang(`'${(c && c.name) || NAME[j.agent] + ' 대화'}'의 ${NAME[j.agent]}${j.kind === 'delegate' ? '(위임받은 턴)' : ''}`, `${NAME[j.agent]} in '${(c && c.name) || NAME[j.agent] + ' conversation'}'${j.kind === 'delegate' ? ' (delegated turn)' : ''}`); };
  const msgParty = j => ({ jobId: j.id, agent: j.agent, label: jobLabel(j), root: jobRoot(j) || '' });
  const messenger = createMessenger({
    jobById: id => jobs.get(id) || null,
    isRunning: j => !!j && j.status === 'running',
    deliver: async (j, text) => {
      if (j.child?.remote && j.agent !== 'antigravity') return j.child.steer(text);
      if (j.agent === 'claude') return j.child && j.child.pid ? claudeInbox.post(j.child.pid, j.sessionId || '', text, j.accountEnv?.CLAUDE_CONFIG_DIR) : { ok: false, error: 'Claude 턴의 프로세스를 찾지 못했다' };
      if (j.agent === 'codex') return j.child && typeof j.child.steer === 'function' ? j.child.steer(text) : { ok: false, error: '이 Codex 턴은 실행 중에 메시지를 받을 수 없다(exec 방식)' };
      if (j.agent === 'antigravity') return { ok: true, pickup: true, via: 'hook' }; // its PreInvocation hook takes it before the next model call
      return { ok: false, error: '알 수 없는 모델' };
    },
    // Not handed over (the turn ended or cannot take messages): a question becomes a new turn of that model, as before; anything else
    // becomes a note in the receiver's conversation, so the next turn there sees it.
    onUndeliverable: (m, reason) => {
      if (m.meta?.exactJob) return { relayed: false, error: reason };
      const conv = m.to.root ? findConversation(m.to.root) : null;
      if (m.kind === 'question' || m.kind === 'instruction') { // a carried user instruction becomes a turn of its own the same way
        const ins = m.kind === 'instruction';
        const asker = jobs.get(m.from.jobId) || null, maxDepth = agentLimitsOf().depth;
        if (!conv || (maxDepth && asker && (asker.relayDepth || 0) >= maxDepth)) { // nowhere to start a turn, or the user's chain limit forbids one
          broadcast('job.note', { jobId: m.from.jobId, note: ins ? T`사용자 지시 #${m.id}을 전달하지 못했다(${reason})` : T`질문 #${m.id}을 전달하지 못했다(${reason})` });
          return { relayed: false, error: maxDepth && asker && (asker.relayDepth || 0) >= maxDepth ? `${reason}. 사용자가 정한 전달 사슬 ${maxDepth}단계에 닿아 새 턴으로도 보내지 않았다` : reason };
        }
        const j = relayTurn(asker, conv, m.to.agent, m.text, ins, 0);
        broadcast('job.note', { jobId: m.from.jobId, note: ins ? T`사용자 지시 #${m.id}을 실행 중인 턴에 넣지 못해(${reason}) ${NAME[m.to.agent]}의 새 턴으로 보냈다` : T`질문 #${m.id}을 실행 중인 턴에 넣지 못해(${reason}) ${NAME[m.to.agent]}의 새 턴으로 보냈다` });
        return { relayed: true, jobId: j.id, queued: j.status === 'queued' };
      }
      if (conv && !(m.meta && m.meta.noted)) noteEntry(conv, m.from.label, messenger.format(m).split('\n')[0]); // a leave_note notice is in the log already
      return { noted: !!conv };
    },
    note: (m, ev) => {
      const short = s => String(s || '').replace(/\s+/g, ' ').slice(0, 90);
      const kindName = m.kind === 'question' ? T`질문 #${m.id}` : m.kind === 'instruction' ? T`사용자 지시 #${m.id}` : m.kind === 'answer' ? T`답 #${m.replyTo}` : m.kind === 'result' ? T('위임 결과') : T('알림');
      if (ev === 'delivered') {
        broadcast('job.note', { jobId: m.to.jobId, note: T`${kindName} 받음 · ${m.from.label}: ${short(m.text)}` });
        if (m.kind === 'question' || m.kind === 'instruction') broadcast('job.note', { jobId: m.from.jobId, note: T`${kindName}을 ${m.to.label}의 실행 중인 턴에 전달했다` });
      } else if (ev === 'answered') broadcast('job.note', { jobId: m.to.jobId, note: T`↩ ${kindName}에 답함: ${short(m.answer)}` });
      else if (ev === 'expired') broadcast('job.note', { jobId: m.from.jobId, note: `${kindName}: ${m.error}` });
    },
  });

  // Both the window and a model can include recent records. Select the sending sessions
  // before applying the record limit so unrelated conversations never enter the quotation.
  function quoteRecent(members, count) {
    const n = Math.min(Math.trunc(Number(count)), 10);
    if (!(n > 0)) return '';
    return cache.entries.filter(e => members.has(e.session_id)).slice(-n).map(fmtTurn).join('\n\n').slice(0, 8000);
  }

  // A new turn of `agent` in conversation `c` carrying a model's message: send_to_conversation to a model that is not working, or a
  // question that could not go into a running turn (agent-messages.js onUndeliverable).
  function relayTurn(me, c, agent, msg, asUser, includeTurns) {
    const myRoot = me ? jobRoot(me) : '', myConv = myRoot ? findConversation(myRoot) : null;
    const myLabel = me ? jobLabel(me) : byLang('다른 대화의 모델', 'a model of another conversation');
    const quote = myConv ? quoteRecent(new Set(myConv.members), includeTurns) : '';
    const head = quote ? `${byLang('--- 보낸 대화의 최근 내용 ---', '--- Latest exchanges of the sending conversation ---')}\n${quote}\n${byLang('--- 끝 ---', '--- End ---')}\n${CONTEXT_END}\n` : '';
    const same = me && me.agent === agent; const lc = lastChoiceFor(c.root, agent);
    const label = asUser ? byLang(`[사용자 지시 전달 · ${myLabel}가 옮김] ${msg}`, `[User instruction passed on · carried by ${myLabel}] ${msg}`) : byLang(`[다른 대화의 모델이 보냄: ${myLabel}] ${msg}`, `[Sent by a model of another conversation: ${myLabel}] ${msg}`);
    const job = { id: nextJobId(), agent, text: `${head}${label}`, cwd: c.cwd && fs.existsSync(c.cwd) ? c.cwd : defaultCwd(), mode: me ? me.mode : 'safe', model: (same && me.model) || lc.model || '', effort: (same && me.effort) || lc.effort || '', attachments: [], resumeId: null, fork: false, status: 'new', createdAt: new Date().toISOString(), relayFrom: myRoot || 'agent', relayBy: 'agent', relayKind: asUser ? 'instruction' : 'peer', relayDepth: ((me && me.relayDepth) || 0) + 1, kind: 'relay' };
    attachToConversation(job, c.root, false); enqueue(job);
    return job;
  }

  return {
    jobRoot, busyOf, lastAgentOf, lastChoiceFor, attachToConversation, agentLimitsOf, overTurnLimit,
    messenger, msgParty, convSummary, refersTo, OWN_CONV_MSG, resolveConversation, turnsOf, noteEntry, relayTurn, quoteRecent,
  };
}

module.exports = { createConversationMessaging };
