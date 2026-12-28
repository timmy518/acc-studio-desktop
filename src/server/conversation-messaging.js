'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMessenger } = require('./agent-messages');

// One messenger per server. Look up usage and the queue at delivery time, including when a
// running recipient exits and an undelivered question must expire.
function createConversationMessaging({
  sessions, jobs, cache, LOG, getUsageLog, broadcast, refresh,
  membersOf, rootOf, findConversation, conversationList, asAgent, stripContext, fmtTurn,
  byLang, T, NAME, claudeInbox,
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
    for (let i = cache.entries.length - 1; i >= 0 && (!u || !a); i--) { const e = cache.entries[i]; if (!m.has(e.session_id) || sessions.branchSessions?.[e.session_id]) continue; if (e.role === 'user') { if (!u && ['user','forward'].includes(e.promptSource?.kind || require('./prompts').legacySource(e.summary))) u = stripContext(String(e.summary || '')).slice(0, 140); } else if (e.role !== 'note' && !a) a = String(e.summary || '').slice(0, 140); }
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
  const OWN_CONV_MSG = byLang('같은 대화에서는 작업 중인 다른 모델을 agent로 지정하세요.', 'Choose a different running agent in this conversation.');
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
  function turnsOf(conv, n, before) { const m = new Set(conv.members); return cache.entries.filter(e => m.has(e.session_id) && (!before || String(e.ts) < String(before))).slice(-Math.min(Math.max(Number(n) || 6, 1), 30)).map(e => ({ ts: e.ts, agent: e.agent, role: e.role, ...((e.role === 'user' || e.promptSource?.kind === 'peer') && { promptSource: e.promptSource || { kind: require('./prompts').legacySource(e.summary) } }), text: String(e.summary || '').slice(0, 1500) })); }
  function peerSource(from, channel, number) {
    const source = { kind: 'peer', agent: from.agent, channel };
    if (number) source.number = number;
    const worker = jobs.get(from.jobId)?.worker?.number;
    if (worker) source.senderWorker = worker;
    return source;
  }

  // A string label is a window event (such as stopping a job). A model
  // provides a server-built party, so its note stays attributed on resume.
  function noteEntry(targetConv, from, message, answerTo, recipient) {
    const peer = !!from?.agent;
    const e = { ts: new Date().toISOString(), agent: asAgent((targetConv.agents || [])[0]), role: 'note', session_id: targetConv.root, cwd: targetConv.cwd || '', project: targetConv.project || '', host: os.hostname(),
      ...(peer ? { promptSource: peerSource(from, answerTo ? 'answer' : 'note', answerTo), summary: message.slice(0, 20000) }
        : { summary: `${byLang('[알림 · ', '[Note · ')}${from}] ${message}`.slice(0, 4000) }) };
    // A late reply is still a note. Retain both original parties for
    // display without starting or steering a replacement turn.
    if (peer && answerTo && recipient?.jobId) {
      e.agent = recipient.agent;
      e.inboxJob = recipient.jobId;
      e.inboxPeer = from.jobId;
      const worker = jobs.get(recipient.jobId)?.worker?.number;
      if (worker) e.promptSource.recipientWorker = worker;
    }
    try { fs.appendFileSync(LOG, JSON.stringify(e) + '\n'); refresh(); } catch (err) { return { error: '기록 파일에 쓰지 못했다: ' + err.message }; }
    broadcast(peer ? 'conv.message' : 'conv.note', { root: targetConv.root, ts: e.ts });
    return { ok: true, ts: e.ts };
  }

  // Limits on models handing work to each other: none unless the user sets them in ⚙ settings (settings.agentLimits, 0 = none).
  //   depth    maximum depth of a user-authorized Lead assignment
  //   perTurn  how many messages, sends and delegations one turn may make
  //   reserve5h / reserveWeek   % of a 5-hour / weekly subscription window to keep: the lead excludes a model with no more left than that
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
  // Store only actual inbox deliveries. The CLI input role is separate
  // from the sender, and the model-only reply instructions stay out of chat.
  function recordInbox(m) {
    if (m.chatRecorded || m.meta?.noted || !['question', 'instruction', 'answer', 'notice'].includes(m.kind)) return;
    const job = jobs.get(m.to.jobId);
    const session = job?.sessionId || jobRoot(job);
    if (!session) return;
    const channel = m.kind === 'notice' ? 'note' : m.meta?.guidance ? 'guidance' : m.kind;
    const promptSource = peerSource(m.from, channel, m.kind === 'answer' ? m.replyTo : m.id);
    if (job.worker?.number) promptSource.recipientWorker = job.worker.number;
    const entry = { ts: m.deliveredAt || m.answeredAt || new Date().toISOString(), role: 'user', promptSource,
      agent: job.agent, session_id: session, conv: jobRoot(job), cwd: job.cwd || '', host: os.hostname(),
      project: path.basename(job.cwd || ''), summary: m.text, inboxJob: job.id,
      ...(['question', 'guidance', 'instruction', 'answer'].includes(channel) && { inboxPeer: m.from.jobId }) };
    try { fs.appendFileSync(LOG, JSON.stringify(entry) + '\n'); }
    catch (err) {
      // The messenger isolates display errors. Report a failed note write
      // to the original tool call while its receipt is still pending.
      if (m.meta?.batch) m.meta.batch.receipt = { error: '기록 파일에 쓰지 못했다: ' + err.message };
      return;
    }
    m.chatRecorded = true;
    if (m.meta?.batch) m.meta.batch.receipt ||= { ok: true, ts: entry.ts };
    refresh();
    // The short job.note is for older clients. Let the sending card
    // show the actual delivered text even before a reply or the next poll.
    const outbox = entry.inboxPeer && { inboxPeer: entry.inboxPeer, ts: entry.ts, agent: entry.agent,
      role: entry.role, promptSource, summary: entry.summary };
    broadcast('conv.message', { root: entry.conv, ts: entry.ts,
      ...(outbox && { outbox }) });
  }
  const messenger = createMessenger({
    jobById: id => jobs.get(id) || null,
    isRunning: j => !!j && j.status === 'running' && !j.stopped && !j.timedOut,
    deliver: async (j, text) => {
      if (j.agent === 'claude') {
        // A turn can be visible just before its process registers the inbox.
        // Retry only that pre-write state, never a socket or session error.
        const pid = j.child?.pid;
        if (!pid) return { ok: false, error: 'Claude 턴의 프로세스를 찾지 못했다' };
        for (let i = 0; ; i++) {
          const r = await claudeInbox.post(pid, j.sessionId || '', text, j.accountEnv?.CLAUDE_CONFIG_DIR);
          if (!r?.registering || i >= 15) return r;
          await new Promise(resolve => setTimeout(resolve, 100));
          if (j.status !== 'running' || j.stopped || j.child?.pid !== pid) return r;
        }
      }
      if (j.agent === 'codex') return j.child && typeof j.child.steer === 'function' ? j.child.steer(text) : { ok: false, error: '이 Codex 턴은 실행 중에 메시지를 받을 수 없다(exec 방식)' };
      if (j.agent === 'antigravity') return { ok: true, pickup: true, via: 'hook' }; // its PreInvocation hook takes it before the next model call
      return { ok: false, error: '알 수 없는 모델' };
    },
    // Delivery never starts a turn. Only informational notices can become notes.
    onUndeliverable: (m, reason) => {
      // An inbox delivery is bound to one job even for older senders
      // without exactJob. Ending a turn never authorizes a replacement.
      if (m.meta?.exactJob || m.kind === 'question' || m.kind === 'instruction') return { relayed: false, error: reason };
      if (m.meta?.noted) return { noted: true }; // legacy senders already wrote a note
      const batch = m.meta?.batch;
      if (batch && ++batch.failed < batch.size) return { noted: false };
      const conv = batch?.target || (m.to.root && findConversation(m.to.root));
      if (!conv) return { noted: false };
      const receipt = noteEntry(conv, m.from, m.text, m.kind === 'answer' ? m.replyTo : undefined, m.to);
      if (batch) batch.receipt = receipt;
      return { noted: !!receipt.ok, error: receipt.error };
    },
    note: (m, ev, detail) => {
      const short = s => String(s || '').replace(/\s+/g, ' ').slice(0, 90);
      if (ev === 'delivered' || ev === 'answered') recordInbox(m);
      // A waiting tool receives the answer directly. No second steer or
      // delivery callback will occur in that case.
      if (ev === 'answered' && detail?.waiting) recordInbox({
        kind: 'answer', from: m.to, to: m.from, replyTo: m.id, text: m.answer, deliveredAt: m.answeredAt,
      });
      const kindName = m.meta?.guidance ? T('지휘 모델의 추가 지시 #{0}', m.id) : m.kind === 'question' ? T`질문 #${m.id}` : m.kind === 'instruction' ? T('사용자 지시 전달 #{0}', m.id) : m.kind === 'answer' ? T`답 #${m.replyTo}` : m.kind === 'result' ? T('위임 결과') : T('알림');
      if (ev === 'delivered') {
        if (!m.chatRecorded && m.kind !== 'notice') broadcast('job.note', { jobId: m.to.jobId, note: T`${kindName} 받음 · ${m.from.label}: ${short(m.text)}` });
        if (m.kind === 'question' || m.kind === 'instruction') broadcast('job.note', { jobId: m.from.jobId, note: T('전달 완료 · {0} → {1}', kindName, m.to.label) });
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

  return {
    jobRoot, busyOf, lastAgentOf, lastChoiceFor, attachToConversation, agentLimitsOf, overTurnLimit,
    messenger, msgParty, convSummary, refersTo, OWN_CONV_MSG, resolveConversation, turnsOf, noteEntry, quoteRecent,
  };
}

module.exports = { createConversationMessaging };
