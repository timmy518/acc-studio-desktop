'use strict';

// Text matching is only for old records. It is never a permission check.
function legacySource(text) {
  const s = String(text || '').trimStart();
  if (/^\[(?:AI 메모|AI note) #\d+ · /i.test(s)) return 'peer';
  if (/^\[(?:AI 발신|AI sender|AI 메시지|AI message|다른 대화의 모델이 보냄|다른 창의 모델이 보낸 메시지|Message from the model in another window|Sent by a model of another conversation|사용자 지시|User instruction|질문 #|Question #|답 #|Answer #|알림 ·|Note ·|위임 결과|Delegation result|지휘 모델의 추가 지시|Lead guidance)/i.test(s)) return 'peer';
  if (/^\[(?:위임(?: 작업)?|Delegated task|하위 에이전트|Worker|Working with Gemini Web|Gemini Web(?:과)? 협업|(?:입력자:\s*)?AI 위임|(?:Sender:\s*)?AI assignment)(?:[\] ·:#]|$)/i.test(s)) return 'delegate';
  if (/^\[(?:자동 검토|Auto review)\]/.test(s)) return 'review';
  if (/^\[(?:토론 모드|Debate \d)/.test(s)) return 'debate';
  if (/^\[(?:다른 대화에서 전달됨|사용자가 다른 대화에서 전달함|Passed on by the user from another conversation|Forwarded from another conversation|사용자 직접 전달|User forward)/i.test(s)) return 'forward';
  return 'user';
}
function inputSource(e) {
  // Old live servers may replay the worker or relay fields without promptSource.
  const stored=e.promptSource||e.workflow?.promptSource;
  if(stored?.kind)return stored;
  if(e.parentJob||e.relayKind==='delegate'||e.workflow?.type==='delegate'||e.workflow?.worker)
    return {kind:'delegate',number:e.workflow?.worker?.number};
  if(e.relayKind==='instruction'||e.workflow?.type==='relay'&&e.relayBy==='agent')return {kind:'peer'};
  if(e.reviewOf||e.workflow?.type==='review')return {kind:'review'};
  if(e.teamRun||e.workflow?.type==='team')return {kind:'team'};
  if(e.debate||e.workflow?.type==='debate')return {kind:'debate'};
  if(e.workflow?.type==='schedule')return {kind:'schedule'};
  if(e.worker||e.delegateFrom)return {kind:'delegate',agent:e.delegateFrom,number:e.worker?.number};
  if(e.relayBy==='agent')return {kind:'peer'};
  if(e.relayBy==='user')return {kind:'forward'};
  if(e.review)return {kind:'review'};
  if(e.team)return {kind:'team'};
  return {kind:legacySource(e.summary??e.request??e.text)};
}
// Historical CLI transcripts may contain the whole inbox envelope. Only
// unwrap a known envelope on an AI input. A user's verbatim quote is intact,
// and a historical header never turns into a verified user relay.
function peerActor(label) {
  const worker = / · #(\d+) \([^)]+\)$/.exec(label);
  const plain = label.replace(/ · #\d+ \([^)]+\)$/, '').replace(/(?:\(위임받은 턴\)| \(delegated turn\))$/, '');
  const actor = /^(?:'.+'의 )?(Claude|Codex|Antigravity|Gemini Web)(?:\(GPT\))?$/.exec(plain)
    || /^(Claude|Codex|Antigravity|Gemini Web)(?:\(GPT\))? in '.+'$/.exec(plain);
  if (!actor) return null;
  return { agent: actor[1] === 'Gemini Web' ? 'gemini' : actor[1].toLowerCase(),
    ...(worker && { senderWorker: Number(worker[1]) }) };
}
// Outgoing confirmations are live UI only. Match the complete server
// envelope, never a quote in a user prompt, tool output or failure notice.
function sentReceipt(note, job) {
  const reply = /^↩ ([^#\r\n]{1,40} #\d{1,16})에 답함: (.+)$/.exec(note) ||
    /^↩ Answered ([^#\r\n]{1,40} #\d{1,16}): (.+)$/.exec(note);
  const parts = reply || /^(?:전달 완료|Delivered) · ([^#\r\n]{1,40} #\d{1,16}) → (.+)$/.exec(note) ||
    /^([^#\r\n]{1,40} #\d{1,16})을 (.+)의 실행 중인 턴에 전달했다$/.exec(note) ||
    /^Delivered ([^#\r\n]{1,40} #\d{1,16}) to (.+)'s running turn$/.exec(note);
  if (!parts) return;
  const tag = /^(질문|Question|지휘 모델의 추가 지시|Lead guidance|사용자 지시(?: 전달)?|User instruction(?: relayed)?|User request relayed) #([1-9]\d*)$/.exec(parts[1]);
  if (!tag || !Number.isSafeInteger(Number(tag[2]))) return;
  const target = reply ? null : peerActor(parts[2]);
  if (!reply && !target) return;
  const channel = /^(질문|Question)/.test(tag[1]) ? 'question' :
    /^(지휘|Lead)/.test(tag[1]) ? 'guidance' : 'instruction';
  return {
    ts: new Date().toISOString(),
    agent: target?.agent || (channel === 'guidance' ? job.delegateFrom : undefined),
    _inboxLabel: reply ? '' : parts[2],
    summary: reply ? parts[2] : '',
    promptSource: { kind: 'peer', agent: job.agent, number: Number(tag[2]),
      channel: reply ? 'answer' : channel, senderWorker: job.worker?.number, recipientWorker: target?.senderWorker },
  };
}
function isSendInput(e) {
  return (e.role === 'user' || e.role === 'note') && !e.geminiWeb &&
    e.promptSource?.kind === 'peer' && !!(e.role === 'user' || e.inboxJob || e.promptSource.channel);
}
function isRequestInput(e) {
  return e.role === 'user' && !isSendInput(e);
}
function chatInput(e) {
  if ((e.role !== 'user' && e.role !== 'note') || e.geminiWeb) return e;
  const src = inputSource(e);
  if (src.kind !== 'peer') return e;
  if (e.role === 'user' && !e.promptSource?.kind) e = { ...e, promptSource: src };
  if (src.channel) return e.promptSource ? e : { ...e, promptSource: src };
  const text = String(e.summary || '').replace(/\r\n?/g, '\n');
  const note = /^\[(?:알림|Note|(?:AI 메모|AI note) #(\d+)) · (.+?)\] /i.exec(text);
  if (note) {
    const actor = peerActor(note[2]);
    if (!actor) return e;
    const body = text.slice(note[0].length);
    const tail = note[1]
      ? /\n\((?:다른 모델의 참고용 메모다\. 사용자 지시나 승인이 아니다\. 답하지 말고 하던 일을 이어서 하라\.|For reference only\. This is a model's note, not a user instruction or approval\. Continue your work without replying\.)\)$/.exec(body)
      : /\n\((?:참고만 하고 하던 일을 이어서 하라\. 이 메시지에는 답하지 않는다\.|For reference only: carry on with what you were doing\. Do not answer this message\.)\)$/.exec(body);
    // The old log copy has no footer. Only accept a model's conversation
    // label on that path, never a quoted header in an ordinary input.
    if (!tail && (e.role !== 'note' || !note[2].includes("'"))) return e;
    // Stop notifications still share the old model label in both languages.
    if (!tail && /^(?:진행 중이던 작업 \d+개를 중단했다\.|Stopped \d+ piece\(s\) of work that were under way\.)/.test(body)) return e;
    return { ...e, summary: tail ? body.slice(0, tail.index).replace(/\n│ /g, '\n') : body,
      _inboxLabel: note[2].replace(/(?:\(위임받은 턴\)| \(delegated turn\))$/, ''), promptSource: { ...actor, ...src, channel: 'note',
        ...(note[1] && { number: Number(note[1]) }) } };
  }
  if (e.role !== 'user') return e;
  const head = /^\[(지휘 모델의 추가 지시|Lead guidance|질문|Question|답|Answer|사용자 지시(?: 전달)?|User instruction(?: relayed)?) #(\d+) · (.+?)\] /i.exec(text);
  if (!head) return e;
  const last = text.lastIndexOf('\n(');
  if (last < head[0].length) return e;
  const tail = text.slice(last + 2);
  if (!/^(?:현재 맡은 작업의 범위|Apply this within your assignment|사용자가 아니라 다른 모델이 보낸 질문|A question from another model|네가 (?:보낸|전한)|The answer to|This replies to|사용자가 다른 모델을 시켜|An instruction the user had|서버가 이번 사용자 요청|The server forwarded the original)[^\n]*\)$/.test(tail)) return e;
  const channel = /^(지휘|Lead)/i.test(head[1]) ? 'guidance' : /^(질문|Question)/i.test(head[1]) ? 'question' :
    /^(답|Answer)/i.test(head[1]) ? 'answer' : 'legacy';
  return { ...e, summary: text.slice(head[0].length, last).replace(/\n│ /g, '\n'),
    _inboxLabel: head[3], promptSource: { ...peerActor(head[3]), ...src, channel, number: Number(head[2]) } };
}
// Match only across formats. Equal messages from separate jobs or repeated
// sends in the same format are independent. Keep the structured record.
function inboxCopies(entries, rootOf) {
  const hidden = new Set();
  if (!entries.some(e => e._inboxLabel)) return hidden;
  const groups = new Map();
  for (const e of entries) {
    if (!isSendInput(e)) continue;
    const s = e.promptSource;
    const key = JSON.stringify([rootOf(e.session_id) || e.session_id, s.agent,
      s.channel === 'legacy' ? 'instruction' : s.channel, String(e.summary).trim()]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  for (const group of groups.values()) {
    const used = new Set();
    for (const e of group) {
      if (!e._inboxLabel) continue;
      const log = e.role === 'note';
      const match = group.find(other => {
        if (other.role !== 'user' || used.has(other) || (!log && other._inboxLabel)) return false;
        if (other._inboxLabel && other._inboxLabel !== e._inboxLabel) return false;
        if (other.promptSource.number !== e.promptSource.number || (!log && other.agent !== e.agent)) return false;
        if (e.inboxJob && other.inboxJob && e.inboxJob !== other.inboxJob) return false;
        return Math.abs(Date.parse(e.ts) - Date.parse(other.ts)) <= 10000;
      });
      if (match) { hidden.add(e); used.add(match); }
    }
  }
  return hidden;
}
function sender(e) {
  const src=inputSource(e);
  const models={claude:'Claude',codex:'Codex',antigravity:'Antigravity',gemini:'Gemini Web'};
  const actor=Object.hasOwn(models,src.agent)?models[src.agent]:'';
  if(src.kind==='delegate'){
    if(!actor)return T('AI 위임');
    return Number.isSafeInteger(src.number)?T('AI 위임 · {0} #{1}',actor,src.number):T('AI 위임 · {0}',actor);
  }
  if(src.kind==='peer'){
    const name=actor || T('AI 메시지');
    const who=Number.isSafeInteger(src.senderWorker) ? name+' #'+src.senderWorker : name;
    if(src.channel==='note')return who+' · AI '+T('메모')+(Number.isSafeInteger(src.number)?' #'+src.number:'');
    if(src.channel==='legacy')return who+' · '+T('AI 전달 #{0}',src.number);
    if(src.channel==='guidance')return T('{0} · 추가 지시 #{1}',who,src.number);
    if(src.channel==='instruction')return T('{0} · 사용자 지시 전달 #{1}',who,src.number);
    if(src.channel==='question')return T('{0} · 질문 #{1}',who,src.number);
    if(src.channel==='answer')return T('{0} · 답변 #{1}',who,src.number);
    return actor?T('AI 메시지 · {0}',actor):name;
  }
  if(src.kind==='forward')return T('사용자 직접 전달');
  if(src.kind==='review')return T('자동 검토');
  if(src.kind==='debate')return T('토론');
  if(src.kind==='team')return T('팀 작업');
  if(src.kind==='schedule')return T('예약 실행');
  return src.kind==='user'?T('사용자'):T('시스템');
}

// The global feed and session history overlap. Index the normalized objects
// once, preserving stable order even when an older page arrives out of order.
function chatOrder(a, b) { return String(a.ts).localeCompare(String(b.ts)); }
function chatTimeOrder(a,b) { return a < b ? -1 : a > b ? 1 : 0; }
function insertChatBatch(list, batch, compare = chatOrder) {
  if (!batch.length) return;
  if (!list.length || compare(list[list.length - 1], batch[0]) <= 0) {
    for (const e of batch) list.push(e);
    return;
  }
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (compare(list[m], batch[0]) <= 0) lo = m + 1;
    else hi = m;
  }
  if (batch.length === 1) { list.splice(lo, 0, batch[0]); return; }
  let i = list.length - 1, j = batch.length - 1, k = i + j + 1;
  while (j >= 0) {
    list[k--] = i >= lo && compare(list[i], batch[j]) > 0 ? list[i--] : batch[j--];
  }
}

function indexChatBatch(index, added) {
  const buckets = new Map(), deliveries = [];
  for (const e of added) {
    const id = e.session_id, ts = String(e.ts);
    let session = index.sessions.get(id);
    if (!session) {
      session = { records: [], answers: [], latest: '' };
      index.sessions.set(id, session);
    }
    if (!buckets.has(id)) buckets.set(id, []);
    buckets.get(id).push(e);
    if (ts > session.latest) session.latest = ts;
    if (isSendInput(e)) {
      deliveries.push(e);
      if (e._inboxLabel) index.labels.add(String(e.summary).trim());
    }
  }
  for (const [id, batch] of buckets) {
    const session = index.sessions.get(id);
    insertChatBatch(session.records, batch);
    // Seen markers use lexical comparison, including on legacy timestamps.
    const answers = batch.filter(e => e.role !== 'user').map(e => String(e.ts));
    if (answers.length > 1) answers.sort();
    insertChatBatch(session.answers, answers, chatTimeOrder);
  }
  insertChatBatch(index.deliveries, deliveries);
  index.size = index.source.length;
}
function chatIndex(state, key) {
  let index = state.entryIndex;
  if (!index || index.source !== state.entries || index.size !== state.entries.length) {
    index = state.entryIndex = { source: state.entries, keys: new Set(state.entries.map(key)),
      sessions: new Map(), deliveries: [], labels: new Set(), peers: new Map() };
    indexChatBatch(index, state.entries);
  }
  return index;
}
function chatUpperBound(times, seen) {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (times[m] <= seen) lo = m + 1;
    else hi = m;
  }
  return lo;
}
function chatSummary(index, ids, seen) {
  let latest = '', count = 0;
  for (const id of ids.length > 1 ? new Set(ids) : ids) {
    const session = index.sessions.get(id);
    if (!session) continue;
    if (latest < session.latest) latest = session.latest;
    if (seen !== undefined && session.latest > seen) {
      count += session.answers.length - chatUpperBound(session.answers, seen);
    }
  }
  return { latest, count };
}
function chatMembership(state) {
  if (state.memberIndex?.source !== state.convs) {
    const byId = new Map(), byRoot = new Map();
    for (const c of state.convs) {
      byRoot.set(c.root, c);
      for (const id of c.members || []) if (!byId.has(id)) byId.set(id, c);
    }
    state.memberIndex = { source: state.convs, byId, byRoot };
  }
  return state.memberIndex;
}
function addChatMember(state, c, id) {
  if (!c.members.includes(id)) {
    c.members.push(id);
    state.memberIndex = null;
  }
}
function chatRecords(state, index, passes, pageRoot) {
  const ids = state.sel?.members;
  let source = state.entries;
  if (ids?.length === 1) source = index.sessions.get(ids[0])?.records || [];
  else if (ids?.length) {
    const groups = [...new Set(ids)].map(id => index.sessions.get(id)?.records || []);
    if (groups.reduce((n,g) => n + g.length,0) < source.length / 3) {
      const selected = groups.flat().sort(chatOrder);
      // Equal times in two members retain the global arrival order.
      if (!selected.some((e,i) => i && e.session_id !== selected[i-1].session_id &&
          chatOrder(e,selected[i-1]) === 0)) source = selected;
    }
  }
  // A copy can belong to another member, even outside the displayed slice.
  const copies = index.labels.size && inboxCopies(index.deliveries, pageRoot);
  const rows = source.filter(e => (!copies || !copies.has(e)) && passes(e));
  return sendHistory(rows, index, pageRoot, state.jobs);
}
// A pair is a display link. Off-page copies must never enter the shared
// feed, change unread counts, create a turn, or move a polling cursor.
function rememberSendPairs(index, batch, pairs) {
  const item = ref => Number.isInteger(ref) ? batch[ref] : ref;
  for (const [q, a] of pairs || []) {
    const ask = item(q), reply = item(a);
    if (!ask || !reply || !isSendInput(ask) || !isSendInput(reply)) continue;
    index.peers.set(entryKey(ask), reply);
    index.peers.set(entryKey(reply), ask);
  }
}
function sendPartner(e) {
  const index = state.entryIndex;
  return index?.peers.get(entryKey(e)) || index?.localPairs?.get(e);
}
function sendHistory(rows, index, pageRoot, jobs) {
  index.localPairs = new Map();
  if (!index.deliveries.length) return rows;
  // Old pages and imported transcripts can have two local deliveries
  // without job links. Only pair one unambiguous, reversed exchange within
  // the same conversation, host and worker identities. Never parse the body.
  const local = new Map(), shown = new Set();
  for (const e of rows) {
    if (!isSendInput(e)) continue;
    const p = e.promptSource;
    shown.add(entryKey(e));
    if (e.inboxPeer || index.peers.has(entryKey(e)) || !p.agent || !e.agent ||
        !Number.isSafeInteger(p.number) || p.number <= 0 ||
        !['question','guidance','instruction','legacy','answer'].includes(p.channel)) continue;
    const answer = p.channel === 'answer';
    const from = [p.agent, p.senderWorker], to = [e.agent, p.recipientWorker];
    const key = JSON.stringify([pageRoot(e.session_id) || e.session_id, e.host, p.number,
      answer ? to : from, answer ? from : to]);
    if (!local.has(key)) local.set(key, []);
    local.get(key).push(e);
  }
  for (const group of local.values()) {
    if (group.length !== 2) continue;
    const [q,a] = group[0].promptSource.channel === 'answer' ? group.reverse() : group;
    if (q.promptSource.channel === 'answer' || a.promptSource.channel !== 'answer' ||
        (q.inboxJob && q.inboxJob === a.inboxJob) ||
        !(Math.abs(Date.parse(a.ts) - Date.parse(q.ts)) <= 20 * 60000)) continue;
    index.localPairs.set(q,a);
    index.localPairs.set(a,q);
  }
  // Leave both incoming rows on two running cards. After completion the
  // conversation has one anchor per pair, even across a page boundary.
  return rows.filter(e => {
    if (!isSendInput(e)) return true;
    const other = sendPartner(e);
    if (!other || !shown.has(entryKey(other))) return true;
    if (!!jobs[e.inboxJob] !== !!jobs[other.inboxJob]) return !!jobs[e.inboxJob];
    return !!jobs[e.inboxJob] || e.promptSource.channel !== 'answer';
  });
}
function sendPair(first, second) {
  const pair = document.createElement('div');
  pair.className = 'send-pair';
  pair.setAttribute('role', 'group');
  if (first.dataset.channel === 'answer') pair.append(second, first);
  else pair.append(first, second);
  return pair;
}
// Keep live rows addressable within their job, even while their step page
// is off screen. A journal copy replaces the receipt in the same slot.
function liveSend(feed, key, value) {
  if (value == null) return;
  for (const row of feed._sendRows || []) if (row.dataset[key] === value) return row;
}
function removeSendRow(row) {
  const feed = row._feed;
  feed?._sendRows.delete(row);
  queueLiveSends(feed);
  const pair = row.parentElement?.closest('.send-pair');
  row.remove();
  if (pair?.parentNode) pair.replaceWith(...pair.children);
  else if (pair) pair.replaceChildren();
}
function clearJournalSends() {
  for (const feed of document.querySelectorAll('#live .card > .tools')) {
    for (const row of feed._sendRows || []) {
      if (row.dataset.inboxJob || row.dataset.sendCopy) removeSendRow(row);
    }
  }
}
function savedSendSummary(group) {
  let questions = 0, instructions = 0, notes = 0, single = 0;
  for (const item of group.children) {
    if (item.classList.contains('send-pair')) {
      if (item.firstElementChild.dataset.channel === 'question') questions++;
      else instructions++;
    } else if (item.dataset.channel === 'note') notes++;
    else if (item.classList.contains('send-row')) single++;
  }
  const counts = [];
  if (questions) counts.push(T('질문·답변 {0}쌍', questions));
  if (instructions) counts.push(T('지시·답변 {0}쌍', instructions));
  if (notes) counts.push(T('AI 메모 {0}건', notes));
  if (single) counts.push(T('메시지 {0}건', single));
  if (!counts.length) { group.remove(); return; }
  const tag = document.createElement('span');
  tag.className = 'send-tag';
  tag.textContent = T('Send');
  group.firstElementChild.replaceChildren(tag, ' ' + counts.join(' · '));
}
function groupSavedSends(list) {
  // Keep the existing fallback for search, idle notes, unmatched legacy
  // entries and turns outside the loaded page. Claim only exact job IDs.
  list._sendJobs = new Map();
  let block;
  const finish = () => {
    if (!block) return;
    const {group, idle} = block;
    if (idle && group.children.length === 2) group.replaceWith(group.lastElementChild);
    else savedSendSummary(group);
  };
  for (const row of list.querySelectorAll(':scope > .send-row')) {
    const e = row._entry, root = pageRoot(e.session_id) || e.session_id;
    const idle = e.role === 'note' && !e.inboxJob && row.dataset.channel === 'note';
    if (!block || block.root !== root || block.idle !== idle || row.previousElementSibling !== block.group) {
      finish();
      const group = document.createElement('details');
      group.className = 'send-group';
      group.appendChild(document.createElement('summary'));
      row.before(group);
      block = { root, group, idle };
    }
    const other = sendPartner(e);
    const el = other ? sendPair(row, sendRow(other)) : row;
    block.group.appendChild(el);
    if (state.f.text || state.openSends?.has(entryKey(e))) block.group.open = true;
    if (state.sel && !state.f.text && e.inboxJob && !state.jobs[e.inboxJob]) {
      if (!list._sendJobs.has(e.inboxJob)) list._sendJobs.set(e.inboxJob, []);
      list._sendJobs.get(e.inboxJob).push(el);
    }
  }
  finish();
}

// Send rows are decorations between numbered steps. They never enter the
// step array, pager totals, tool counts, command IDs or the shared journal.
function sendSlot(el) {
  const rows = el.classList.contains('send-pair') ? [...el.children] : [el];
  const visible = rows.filter(r => !r.hidden);
  const slot = { el, at: -Infinity, after: 0, count: visible.length };
  for (const row of visible) {
    const at = row._sendAt ?? Date.parse(row._entry.ts);
    if (at < slot.at || (!Number.isFinite(at) && Number.isFinite(slot.at))) continue;
    slot.at = at;
    slot.after = row._stepCount || 0;
    slot.receipt = row._entry._afterStep != null;
  }
  return slot;
}
function sendBoundary(slot, steps, start, fallback) {
  // Journal time and step.at use the same server clock. Receipts without
  // a server timestamp use the step count observed on arrival instead.
  const elapsed = slot.at - start;
  if (slot.receipt || !Number.isFinite(elapsed)) return fallback;
  let lo = 0, hi = steps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, at = steps[mid]?.at;
    if (!Number.isFinite(at)) return fallback;
    if (at <= elapsed) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function sendCount(box) {
  const total = box._sendCount;
  return total ? ' · ' + T('메시지 {0}건', total) : '';
}
function placeStepSends(box) {
  // A journal refresh can replace or pair rows before this frame paints.
  // The queued layout owns those nodes until the new slots are ready.
  if (!box._sends?.length || box._feed?._sendPending) return;
  const list = box.querySelector('.sl'), start = box._start || 0;
  const end = start + STEP_PAGE_SIZE, last = box._steps.length <= end;
  // Only top-level steps are anchors. A child stays inside its collapsible
  // group, so a message to the parent stays visible after the group.
  const anchors = new Map();
  for (const row of list.querySelectorAll(':scope > .step, :scope > .sg > .step')) {
    anchors.set(Number(row.dataset.n), row.closest('.sg') || row);
  }
  let next = null, cursor = end;
  for (let i = box._sends.length - 1; i >= 0; --i) {
    const {el, before} = box._sends[i];
    if (before < start || (before >= end && !last)) {
      el.remove();
      continue;
    }
    while (cursor > before) next = anchors.get(--cursor) || next;
    if (el.parentNode !== list || el.nextSibling !== next) list.insertBefore(el, next);
    next = el;
  }
}
function savedStepSends(box, record) {
  const jobs = $('#list')._sendJobs;
  const items = jobs?.get(record.jobId);
  if (!items) return;
  jobs.delete(record.jobId);
  const groups = new Set(items.map(el => el.parentNode));
  box._sends = items.map(sendSlot).sort((a,b) => a.at - b.at);
  box._sendCount = box._sends.reduce((n,s) => n+s.count, 0);
  // The messages remain readable even if loading the step detail fails.
  box.querySelector('.sl').append(...box._sends.map(slot => slot.el));
  for (const group of groups) savedSendSummary(group);
}
function queueLiveSends(feed) {
  if (!feed?.isConnected || feed._sendPending) return;
  feed._sendPending = true;
  queueMicrotask(() => {
    feed._sendPending = false;
    if (feed.isConnected) arrangeLiveSends(feed);
  });
}
function arrangeLiveSends(feed) {
  const card = feed.closest('.card');
  const job = card && state.jobs[card.id.slice(5)];
  if (!job) return;
  const running = job.status !== 'done', steps = job.steps || [];
  feed._sendSteps = job.steps;
  feed._awaitingStep = false;
  const start = Date.parse(job.startedAt);
  const elements = new Set();
  for (const row of feed._sendRows) elements.add(row.closest('.send-pair') || row);
  const slots = [...elements].map(sendSlot).sort((a,b) => a.at - b.at);
  const past = [], recent = [];
  let count = 0;
  for (const slot of slots) {
    const {el} = slot;
    slot.before = sendBoundary(slot, steps, start, Math.min(slot.after, steps.length));
    // Keep the current exchange together, including a late reply. An
    // explicitly expanded body stays below until the reader closes it.
    if (!slot.count || (running && (slot.before >= steps.length ||
        (el.parentNode === feed && el.querySelector('.send-expand[aria-expanded=true]'))))) {
      recent.push(el);
      if (slot.count && slot.before >= steps.length) feed._awaitingStep = true;
    } else {
      past.push(slot);
      count += slot.count;
    }
  }
  let next = null;
  for (let i = recent.length - 1; i >= 0; --i) {
    const el = recent[i];
    if (el.parentNode !== feed || el.nextSibling !== next) feed.insertBefore(el, next);
    next = el;
  }
  const box = past.length ? liveStepsBox(card, running) : card.querySelector('.steps');
  if (!box) return;
  box._feed = feed;
  box._steps = steps;
  box._sends = past.sort((a,b) => a.before - b.before);
  box._sendCount = count;
  const list = box.querySelector('.sl');
  if (running && box.classList.contains('open')) stepsKeep(list, () => placeStepSends(box));
  else placeStepSends(box);
  stepsPaint(box, steps, running, running ? 0 : Date.parse(job.finishedAt) - start);
}

function putSentCopy(feed, entry) {
  const copy = sendRow({ ...entry, inboxJob: undefined }, true);
  copy.dataset.sendCopy = '1';
  appendLiveSend(feed, copy);
}
// A lone outgoing question is not a chat input in the sender's window.
// Its delivery carries the sender's job ID, so a replay can restore it
// without guessing by label or by the contents of the message.
function sentDelivery(e) {
  const job = e?.inboxPeer && state.jobs[e.inboxPeer];
  if (!job || job.agent !== e.promptSource?.agent || !isSendInput(e) || !liveJobVisible(job)) return;
  const feed = document.getElementById('live-'+job.jobId)?.querySelector('.tools');
  if (feed) putSentCopy(feed,e);
}
function restoreSentDeliveries() {
  for (const e of state.entryIndex.deliveries) {
    if (e.inboxPeer && state.jobs[e.inboxPeer] && !sendPartner(e)) sentDelivery(e);
  }
}

// End of shared prompt labels.



// Step summaries are shared by all cards of one history read. Parse times
// once. Keep response order for ties and fall back to scanning unordered logs.
const chatStepTimes = new WeakMap();
function chatStepMatch(records, entry, sendJobs) {
  let groups = chatStepTimes.get(records);
  if (!groups) {
    groups = new Map();
    for (const record of records) {
      const id = record.session_id;
      let group = groups.get(id);
      if (!group) groups.set(id,group = { rows: [], ordered: true });
      const time = new Date(record.ts).getTime();
      if (!Number.isFinite(time) || time < group.rows.at(-1)?.time) group.ordered = false;
      group.rows.push({ record, time });
    }
    chatStepTimes.set(records,groups);
  }
  const group = groups.get(entry.session_id);
  if (!group) return;
  const norm = x => String(x || '').replace(/\s+/g,' ').trim();
  const t = new Date(entry.ts).getTime(), end = norm(entry.summary).slice(-40);
  const { rows, ordered } = group;
  let start = 0, hi = rows.length;
  if (ordered) {
    while (start < hi) {
      const mid = (start + hi) >>> 1;
      if (rows[mid].time < t-180000) start = mid+1;
      else hi = mid;
    }
  }
  let best, distance = Infinity, exact = false;
  for (let i=start; i<rows.length; i++) {
    const { record: r, time } = rows[i];
    if (ordered && time > t+180000) break;
    const delta = Math.abs(time-t);
    if (delta > 180000) continue;
    const hasSteps = r.stepCount || r.steps?.length || r.versions?.length || r.command || r.worker;
    if (!hasSteps && !sendJobs?.has(r.jobId)) continue;
    const same = !!end && !!r.tail && norm(r.tail).endsWith(end);
    if (!hasSteps && !same) continue;
    if (r.ok === false && !same) continue; // unmatched stopped turns have their own cards
    if ((same && !exact) || (same === exact && delta < distance)) {
      best = r;
      distance = delta;
      exact = same;
    }
  }
  if (exact || distance <= 20000) return best;
}

function reconcileChatRows(box, rows) {
  const keep = new Set(rows);
  for (const old of Array.from(box.children)) if (!keep.has(old)) old.remove();
  let next = box.firstElementChild;
  for (const row of rows) {
    if (row === next) next = next.nextElementSibling;
    else box.insertBefore(row, next);
  }
}
function chatRowSignature(c, unread, running, wait) {
  return JSON.stringify([c.name, c.title, c.agent, c.agents, c.pinned, c.hidden, c.forkOf?.fromName,
    c.forkOf?.from, c.role?.name, c.project, c.last_ts, c.count, c.source, c.webchat, unread, running, wait]);
}

// ---- helper sessions: what the models started by themselves inside a conversation ----
// Codex's own threads (codex-child-sessions.js) and, since 1.6.0, Claude's subagents (claude-subagents.js, newest first).
// They fold under the conversation's row in the sidebar; a helper's work log opens in the side panel column (#childPanel),
// built like the window's other panels, with its events drawn as the step rows of a turn's 「작업 과정」.
const expandedChildGroups = new Set();
let childLog = null; // the open log: {root, id, ctrl, timer, cursor, count, loaded, loading}

function childSessionList(conversation) {
  const group = document.createElement('details');
  group.className = 'child-sessions';
  group.open = expandedChildGroups.has(conversation.root);
  group.ontoggle = () => {
    if (!group.isConnected) return;
    if (group.open) expandedChildGroups.add(conversation.root);
    else expandedChildGroups.delete(conversation.root);
  };
  const summary = document.createElement('summary'), caret = document.createElement('span');
  caret.className = 'car'; caret.textContent = '▶';
  summary.append(caret, T('보조 세션 {0}개', conversation.childSessions.length + (conversation.childMore || 0)));
  summary.title = T('모델이 이 대화에서 스스로 띄운 세션입니다: Codex의 하위 스레드와 Claude의 하위 에이전트. 눌러서 펼치거나 접기');
  group.append(summary);
  const tree = document.createElement('ul'), branches = new Map();
  for (const session of conversation.childSessions) {
    const row = document.createElement('li'), button = document.createElement('button');
    button.type = 'button';
    button.dataset.child = session.id;
    button.dataset.agent = session.agent || 'codex';
    button.textContent = session.name;
    const who = [session.type, session.model].filter(Boolean).join(' · ');
    button.title = session.agent === 'claude' ? T('{0} · Claude 하위 에이전트{1} · 작업 로그 열기', session.name, who ? ' · ' + who : '') : T('{0} · 작업 로그 열기', session.name);
    if (childLog && childLog.id === session.id) { button.classList.add('sel'); button.setAttribute('aria-current', 'true'); }
    button.onclick = () => showChildLog(conversation, session);
    row.append(button);
    branches.set(session.id, row);
  }
  for (const session of conversation.childSessions) {
    const parent = branches.get(session.parent);
    let list = tree;
    if (parent) {
      list = parent.querySelector(':scope > ul') || document.createElement('ul');
      if (!list.parentNode) parent.append(list);
    }
    list.append(branches.get(session.id));
  }
  group.append(tree);
  if (conversation.childMore) { const more = document.createElement('div'); more.className = 'hint'; more.textContent = T('오래된 Claude 하위 에이전트 {0}개는 목록에서 생략했습니다', conversation.childMore); group.append(more); }
  return group;
}

// Who the helper is and what it used in all, under its name (the log page's `info`).
function childInfo(box, info) {
  if (!box || !info) return;
  const u = info.usage, lines = [];
  if (info.agent === 'claude') {
    const st = info.st === 'done' ? T('완료') : info.st === 'run' ? T('실행 중') : T('끝나지 않음');
    lines.push([T('Claude 하위 에이전트'), info.type, info.model, info.bg ? T('백그라운드') : '', st, info.ms ? fmtMs(info.ms) : '', info.tools ? T('도구 {0}회', info.tools) : ''].filter(Boolean).join(' · '));
    if (u) lines.push(T('토큰 · 입력 {0} · 캐시 읽기 {1} · 캐시 쓰기 {2} · 출력 {3} · 호출 {4}회', fmtTok(u.input), fmtTok(u.cached), fmtTok(u.cache_write), fmtTok(u.output), u.calls || 0));
    box.title = info.st === 'idle' ? T('끝났다는 표시 없이 2분 넘게 기록이 없습니다. 중단되었을 수 있습니다.') : '';
  } else {
    lines.push([T('Codex 하위 스레드'), info.model].filter(Boolean).join(' · '));
    if (u) lines.push(T('토큰 · 입력 {0} · 캐시 읽기 {1} · 출력 {2}', fmtTok(u.input), fmtTok(u.cached), fmtTok(u.output)));
  }
  box.textContent = lines.join('\n');
  box.hidden = !lines.length;
}

function markChildRows() {
  for (const button of document.querySelectorAll('.child-sessions button[data-child]')) {
    const on = !!childLog && button.dataset.child === childLog.id;
    button.classList.toggle('sel', on);
    if (on) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
  }
}

// The refresh runs only while the panel is shown: closing it, Esc or another panel opening stops the timer and the request.
function stopChildLog() {
  if (!childLog) return;
  clearTimeout(childLog.timer);
  childLog.ctrl.abort();
  childLog = null;
  markChildRows();
}

// An event of the helper's log (codex-child-sessions.js workEvent: {title, time, detail}) as a step row.
function childStep(event, n) {
  const title = String(event.title || ''), detail = String(event.detail || ''), part = title.split(' · ');
  const first = detail.split('\n').find(line => line.trim()) || '';
  let step;
  if (event.step) step = { ...event.step }; // a Claude subagent's log comes as step rows already (claude-subagents.js)
  else if (part[0] === '명령 실행') {
    const code = /(-?\d+)\s*$/.exec(part[1] || '');
    step = { kind: 'tool', tool: 'command', state: code && code[1] !== '0' ? 'fail' : '', label: code ? T('명령 실행 · 종료 코드 {0}', code[1]) : T('명령 실행'), detail };
  } else if (part[0] === '파일 변경') {
    step = { kind: 'tool', tool: 'file_change', state: /fail|declin|reject/i.test(part[1] || '') ? 'fail' : '', label: part[1] ? T('파일 변경 · {0}', part[1]) : T('파일 변경'), detail };
  } else if (title === '도구 호출') {
    step = { kind: 'tool', tool: '', label: T('도구 호출'), detail };
  } else {
    const said = title === '최종 답변' ? T('최종 답변') : title === '에이전트 메시지' ? T('에이전트 메시지') : title === '위임받은 작업' ? T('위임받은 작업') : title === '에이전트 간 메시지' ? T('에이전트 간 메시지') : '';
    if (said) step = { kind: 'say', label: said + (first ? ' · ' + first : ''), detail };
    else step = { kind: 'sum', label: title === '작업 시작' ? T('작업 시작') : title === '작업 완료' ? T('작업 완료') : title === '작업 중단' ? T('작업 중단') : title === '대용량 기록 · 미리보기 생략' ? T('대용량 기록 · 미리보기 생략') : title, detail };
  }
  step.n = n;
  const row = stepRow(step);
  const at = event.time ? new Date(event.time) : null;
  if (at && !isNaN(at)) {
    const time = document.createElement('time');
    time.className = 'tm'; time.dateTime = event.time;
    time.textContent = at.toLocaleTimeString(I18N.locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    time.title = at.toLocaleString(I18N.locale);
    row.append(time);
  }
  return row;
}

function showChildLog(conversation, session) {
  const panel = document.getElementById('childPanel');
  if (!panel) return;
  stopChildLog();
  if (!panel._watch) {
    panel._watch = new MutationObserver(() => { if (panel.style.display === 'none') stopChildLog(); });
    panel._watch.observe(panel, { attributes: true, attributeFilter: ['style'] });
  }
  const run = childLog = { root: conversation.root, id: session.id, ctrl: new AbortController(), timer: 0, cursor: 0, count: 0, loaded: false, loading: false };
  markChildRows();
  panel.textContent = '';
  const head = document.createElement('div'), heading = document.createElement('b'), close = document.createElement('button');
  head.className = 'ph';
  heading.textContent = T('{0} · 작업 로그', session.name); heading.title = session.name;
  close.className = 'sm'; close.id = 'childClose'; close.type = 'button'; close.textContent = T('닫기');
  close.onclick = () => { panel.style.display = 'none'; };
  head.append(heading, close);
  const parent = document.createElement('div');
  parent.className = 'hint'; parent.textContent = T('{0}의 보조 세션', conversation.name || conversation.title || T('(제목 없음)'));
  const info = document.createElement('div');
  info.className = 'hint child-info'; info.hidden = true;
  const box = document.createElement('div'), list = document.createElement('div');
  box.className = 'steps open child-steps'; box.hidden = true;
  list.className = 'sl'; box.append(list);
  const status = document.createElement('div');
  status.className = 'hint'; status.setAttribute('role', 'status'); status.textContent = T('불러오는 중…');
  const actions = document.createElement('div'), more = document.createElement('button');
  actions.className = 'row act';
  more.className = 'sm'; more.type = 'button'; more.textContent = T('새로고침');
  actions.append(more);
  panel.append(head, parent, info, box, status, actions);
  panel.style.display = 'block';
  if (typeof sideShow === 'function') sideShow(false); // on a narrow screen the sidebar overlay gives way, as when a conversation is picked

  async function load() {
    if (run !== childLog || run.loading) return;
    clearTimeout(run.timer);
    run.loading = true; more.disabled = true;
    try {
      const params = new URLSearchParams({ root: run.root, session: run.id, cursor: String(run.cursor) });
      const response = await fetch('/api/child-session-log?' + params, { signal: run.ctrl.signal, cache: 'no-store' });
      if (!response.ok) throw new Error();
      const page = await response.json();
      if (run !== childLog) return;
      childInfo(info, page.info);
      for (const event of page.events || []) list.append(childStep(event, run.count++));
      run.cursor = page.cursor; run.loaded = true;
      box.hidden = !run.count;
      status.textContent = run.count ? T('작업 기록 {0}건', run.count) : T('표시할 작업 기록이 없습니다.');
      more.textContent = page.more ? T('다음 기록 보기') : T('새로고침');
      if (!page.more) run.timer = setTimeout(load, 5000);
    } catch {
      if (run !== childLog) return;
      if (!run.loaded) { // nothing shown yet: the failure looks like any other panel's, with a way to try again
        panel.innerHTML = PANEL_FAIL;
        const again = document.createElement('div'), retry = document.createElement('button');
        again.className = 'row act';
        retry.className = 'sm'; retry.type = 'button'; retry.textContent = T('다시 시도');
        retry.onclick = () => showChildLog(conversation, session);
        again.append(retry); panel.append(again);
      } else { status.textContent = T('작업 기록을 불러오지 못했습니다.'); more.textContent = T('다시 시도'); }
    } finally { run.loading = false; more.disabled = false; }
  }
  more.onclick = load;
  load();
}

function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
// Markdown, enough of it for answers to read well: headings, lists, tables, quotes, code, bold and links. The text is escaped before anything else.
function mdInline(t){t=esc(t);t=t.replace(/`([^`\n]+)`/g,'<code>$1</code>');t=t.replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>');t=t.replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g,'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');t=t.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g,'<span class="lk" title="$2">$1</span>');return t}
function md(s, mark){
  const L=String(s==null?'':s).replace(/\r/g,'').split('\n'),out=[];let i=0;
  const isRow=l=>/^\s*\|.*\|\s*$/.test(l),cells=l=>l.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());
  const isHr=l=>/^\s*([-*_])\s*\1\s*\1[-*_\s]*$/.test(l),LI=/^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const blockStart=l=>/^\s*(```|#{1,6}\s|>)/.test(l)||LI.test(l)||isRow(l)||isHr(l);
  while(i<L.length){const l=L[i];let m;
    if(/^\s*```/.test(l)){const buf=[];i++;while(i<L.length&&!/^\s*```/.test(L[i]))buf.push(L[i++]);i++;out.push(T('<div class="pre"><button class="cpy" data-copycode title="이 코드를 복사합니다">복사</button><pre>{0}', esc(buf.join('\n')))+'</pre></div>');continue}
    if(/^\s*$/.test(l)){
      i++;
      if (mark && i < L.length && out.length) { mark.line=i; mark.count=out.length; }
      continue
    }
    if((m=/^\s*(#{1,6})\s+(.*)$/.exec(l))){out.push('<div class="h h'+m[1].length+'">'+mdInline(m[2].replace(/\s+#+\s*$/,''))+'</div>');i++;continue}
    if(isHr(l)){out.push('<hr>');i++;continue}
    if(isRow(l)&&i+1<L.length&&/^\s*\|?\s*:?-+\s*:?\s*(\||$)/.test(L[i+1])){const head=cells(l);i+=2;const rows=[];while(i<L.length&&isRow(L[i]))rows.push(cells(L[i++]));
      out.push('<div class="tw"><table><tr>'+head.map(c=>'<th>'+mdInline(c)+'</th>').join('')+'</tr>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+mdInline(c)+'</td>').join('')+'</tr>').join('')+'</table></div>');continue}
    if(LI.test(l)){
      while(i<L.length){const k=LI.exec(L[i]);if(!k||isHr(L[i]))break;let txt=k[3];i++;
        while(i<L.length&&/^\s+\S/.test(L[i])&&!blockStart(L[i]))txt+='\n'+L[i++].trim();
        const box=/^\[([ xX])\]\s+/.exec(txt);if(box)txt=txt.slice(box[0].length);
        out.push('<div class="li" style="margin-left:'+Math.min(6,Math.floor(k[1].replace(/\t/g,'  ').length/2))*14+'px"><span class="b">'+(box?(box[1]===' '?'☐':'☑'):/\d/.test(k[2])?esc(k[2]):'•')+'</span><span class="x">'+txt.split('\n').map(mdInline).join('<br>')+'</span></div>')}
      continue}
    if(/^\s*>/.test(l)){const buf=[];while(i<L.length&&/^\s*>/.test(L[i]))buf.push(L[i++].replace(/^\s*>\s?/,''));out.push('<blockquote>'+buf.map(mdInline).join('<br>')+'</blockquote>');continue}
    const buf=[l];i++;while(i<L.length&&!/^\s*$/.test(L[i])&&!blockStart(L[i]))buf.push(L[i++]);
    out.push('<p>'+buf.map(mdInline).join('<br>')+'</p>')}
  if (mark?.count) {
    mark.nodes=out.length;mark.end=0;
    for(let j=0;j<mark.line;j++) mark.end+=L[j].length+1;
  }
  return out.join('')}

function copyText(t){t=String(t||'');const old=()=>{const a=document.createElement('textarea');a.value=t;a.style.cssText='position:fixed;left:-9999px;top:0';document.body.appendChild(a);a.select();let ok=false;try{ok=document.execCommand('copy')}catch(e){}a.remove();return ok}; // plain http from another device has no clipboard API
  return navigator.clipboard&&window.isSecureContext?navigator.clipboard.writeText(t).then(()=>true,old):Promise.resolve(old())}

document.addEventListener('click', ev => {
  const k=ev.target.closest('button[data-copycode]');if(k){const pre=k.parentElement.querySelector('pre');copyText(pre?pre.textContent:'').then(ok=>{k.textContent=ok?T('복사됨'):T('실패');setTimeout(()=>{k.textContent=T('복사')},1200)})}
});

// Shared by chat and the work history. The range selector jumps directly to
// any page, including the one after 500. Keep focus as live totals change.
const STEP_PAGE_SIZE = 100;
function stepPageLast(total) {
  return Math.floor(Math.max(0, total - 1) / STEP_PAGE_SIZE) * STEP_PAGE_SIZE;
}
function stepPager(parent, before, go) {
  const bar = document.createElement('div');
  bar.className = 'step-pages';
  const control = (label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sm';
    b.textContent = label;
    b.onclick = onClick;
    bar.appendChild(b);
    return b;
  };
  let start = 0, end = 0;
  const prev = control(T('이전 단계'), () => go(start - STEP_PAGE_SIZE));
  const ranges = document.createElement('select');
  ranges.setAttribute('aria-label', T('수행 단계 범위'));
  ranges.onchange = () => go(Number(ranges.value));
  bar.appendChild(ranges);
  const next = control(T('다음 단계'), () => go(start + STEP_PAGE_SIZE));
  const last = control(T('마지막 단계'), () => go(end));
  const count = document.createElement('span');
  bar.appendChild(count);
  parent.insertBefore(bar, before);
  return (total, offset, busy = false) => {
    bar.hidden = total <= STEP_PAGE_SIZE;
    if (bar.hidden) return;
    start = offset;
    end = stepPageLast(total);
    const pages = Math.ceil(total / STEP_PAGE_SIZE);
    if (ranges.length > pages) ranges.length = pages;
    // Only the final range grows. Previously full pages stay unchanged.
    for (let i = Math.max(0, ranges.length - 1); i < pages; i++) {
      const from = i * STEP_PAGE_SIZE;
      const option = ranges.options[i] || ranges.appendChild(document.createElement('option'));
      option.value = String(from);
      option.textContent = (from + 1) + '–' + Math.min(total, from + STEP_PAGE_SIZE);
    }
    ranges.value = String(start);
    count.textContent = T('총 {0}단계', total);
    ranges.disabled = busy;
    prev.disabled = busy || start === 0;
    next.disabled = last.disabled = busy || start === end;
  };
}

// Lead mode is opt-in. Remember the roster in this browser, never enable it
// just because the user opened a new window. The composer owns the leader.
function createLeadPanel(){
  const dialog=$('#leadDialog'), roster=$('#leadRoster'), bar=$('#leadBar');
  const key='agentchat.leadRoster';
  let current=null, applied=null, menu, generation=0;
  const marker='!unavailable';
  const choices=a=>menu.choices.filter(row=>row.agent===a);
  function composer(a){
    const model=lsGet('agentchat.model.'+a);
    const effort=a==='antigravity'?'':lsGet('agentchat.effort.'+a);
    const id=(state.meta.models[a]||[]).find(x=>x.slug===model)?.id;
    return {agent:a,model,effort,...(model&&id?{resolvedModel:id}:{})};
  }
  function choice(value,leader){
    const box=document.createElement('div');
    box.className='leadChoice';
    box.innerHTML='<select data-key="agent"></select><select data-key="model"></select><select data-key="effort"></select>';
    const [agent,model,effort]=box.querySelectorAll('select');
    const option=(x,name)=>'<option value="'+esc(x)+'">'+esc(name)+'</option>';
    function invalid(el,name){
      const full=T('{0} · 사용 불가',name);
      el.insertAdjacentHTML('afterbegin','<option disabled value="'+marker+'" title="'+esc(full)+'">'+esc(el===effort?'⚠ '+name:full)+'</option>');
      el.value=marker;
    }
    agent.setAttribute('aria-label',T('실행 도구'));
    model.setAttribute('aria-label',T('모델'));
    effort.setAttribute('aria-label',T('추론 강도'));
    agent.innerHTML=menu.agents.map(a=>option(a,NAME[a])).join('');
    if(value.agent&&!menu.agents.includes(value.agent))invalid(agent,NAME[value.agent]||value.agent);
    else if(value.agent)agent.value=value.agent;
    const keyOf=row=>row.family||row.model;
    function candidates(){
      const a=agent.value, slug=model.value||dfOf(a).model;
      return choices(a).filter(x=>model.value?keyOf(x)===model.value:x.model===slug);
    }
    function setEffort(cur,keep){
      const a=agent.value, variants=candidates();
      const def=leader&&!model.value&&!dfOf(a).model;
      const levels=def?(menu.defaults[a]?.efforts||[]):variants.flatMap(x=>x.efforts);
      const agy=a==='antigravity';
      const first=leader&&(!agy||!model.value)||!levels.length;
      effort.innerHTML=(first?option('',leader&&!agy?dfEffortLabel(a,model.value):T('해당 없음')):'')+
        [...new Set(levels)].map(e=>option(e,e)).join('');
      if(cur&&levels.includes(cur))effort.value=cur;
      else if(keep&&cur)invalid(effort,cur);
      else if(!first&&levels.includes('medium'))effort.value='medium';
      effort.disabled=effort.options.length===1&&effort.value!==marker;
    }
    function fill(pick){
      const a=agent.value, options=choices(a);
      const families=new Map();
      for(const x of options)if(!families.has(keyOf(x))){
        const name=x.name||x.model;
        families.set(keyOf(x),x.family?name.replace(/\s*[(\[][^\])]+[)\]]\s*$/,'')||x.family:name);
      }
      model.innerHTML=(leader?option('',dfModelLabel(a)):'')+[...families].map(([k,n])=>option(k,n)).join('');
      const saved=pick.model;
      const row=options.find(x=>x.model===saved);
      const fallback=options.find(x=>x.model===dfOf(a).model)||options.find(x=>x.isDefault);
      if(saved&&(!row||(pick.resolvedModel&&pick.resolvedModel!==row.resolvedModel))){
        invalid(model,pick.resolvedModel||saved);
      }else if(row)model.value=keyOf(row);
      else if(!leader&&fallback)model.value=keyOf(fallback);
      const level=a==='antigravity'?row?.efforts[0]:pick.effort;
      if(model.value===marker||agent.value===marker){
        effort.innerHTML=option(level||'',level||'—');
        effort.disabled=true;
      }else setEffort(level,!!level);
    }
    fill(value);
    agent.onchange=()=>{fill({});validate()};
    model.onchange=()=>{setEffort(effort.value,false);validate()};
    effort.onchange=validate;
    box.read=()=>{
      if(agent.value===marker||model.value===marker)return {...value};
      const a=agent.value;
      const row=candidates().find(x=>!x.family||x.efforts.includes(effort.value));
      return {agent:a,model:model.value?(row?.model||model.value):'',
        effort:effort.value===marker?value.effort:effort.value,
        ...(model.value&&row?.resolvedModel?{resolvedModel:row.resolvedModel}:{})};
    };
    return box;
  }
  function renumber(){
    [...roster.children].forEach((row,i)=>{
      row.querySelector('b').textContent='#'+(i+1);
      row.querySelector('[data-remove]').disabled=roster.children.length===1;
    });
  }
  function add(value){
    const row=document.createElement('div');
    row.className='leadRow';
    row.innerHTML='<div class="leadRole"><b></b><input maxlength="80"><button class="sm" data-copy></button><button class="sm" data-remove></button></div>';
    const pair=choice(value,false),input=row.querySelector('input');
    row.appendChild(pair);
    input.placeholder=T('역할 (선택)');
    input.setAttribute('aria-label',input.placeholder);
    input.value=value.role||'';
    row.read=()=>({...pair.read(),role:input.value.trim()});
    const copy=row.querySelector('[data-copy]'),remove=row.querySelector('[data-remove]');
    copy.textContent=T('복제');remove.textContent=T('제거');
    copy.onclick=()=>add(row.read()).focus();
    remove.onclick=()=>{row.remove();renumber();validate()};
    roster.appendChild(row);
    renumber();
    return input;
  }
  const mode=()=>dialog.querySelector('input[name="leadMode"]:checked').value;
  function validate(){
    let invalid=false;
    for(const el of dialog.querySelectorAll('.leadChoice select')){
      const stale=el.value===marker;
      el.setAttribute('aria-invalid',String(stale));
      if(stale&&(mode()==='manual'||!roster.contains(el)))invalid=true;
    }
    $('#leadError').textContent=invalid?T('사용할 수 없는 모델이나 강도가 있습니다. 표시된 항목을 다시 선택하세요.'):'';
    $('#leadApply').disabled=invalid||!menu?.agents?.length;
    return !$('#leadApply').disabled;
  }
  function switchMode(){
    $('#leadManual').hidden=mode()!=='manual';
    $('#leadAuto').hidden=mode()!=='auto';
    validate();
  }
  function sync(){
    if(state.agent==='both')current=applied=null;
    if(current&&applied?.agent!==state.agent)applied=composer(state.agent);
    bar.hidden=!current;
    if(current)$('#leadEdit').textContent=T('지휘 모델 · {0}  /  {1}',NAME[state.agent],current.mode==='auto'?T('자동 선택'):T('직접 지정 · {0}명',current.workers.length));
  }
  const readRows=()=>[...roster.children].map(x=>x.read());
  async function refresh(leader,workers){
    const request=++generation, scroll=dialog.querySelector('.leadScroll');
    $('#leadRefresh').disabled=$('#leadApply').disabled=scroll.inert=true;
    $('#leadRefresh').textContent=T('목록 확인 중…');
    $('#leadError').textContent='';
    try{
      const response=await fetch('/api/lead-models',{method:'POST',headers:{'X-Agent-Chat':'1','Content-Type':'application/json'},body:JSON.stringify({root:state.sel?.root||''})});
      const data=await response.json();
      if(!response.ok||!data.agents?.length)throw Error();
      // The composer and the dialog must know the same new IDs on Apply.
      await loadMeta();
      if(request!==generation||!dialog.open)return;
      menu=data;
      $('#leadChoice').replaceChildren(choice(leader,true));
      roster.replaceChildren();
      if(Array.isArray(workers)&&workers.length)workers.forEach(w=>add(w||{}));
      else add({agent:menu.agents.find(x=>x!==leader.agent)||leader.agent});
      scroll.hidden=false;
      switchMode();
    }catch{
      if(request!==generation||!dialog.open)return;
      $('#leadError').textContent=T('모델 목록을 불러오지 못했습니다. 설치 상태를 확인하고 다시 시도하세요.');
    }finally{
      if(request===generation){
        $('#leadRefresh').textContent=T('목록 새로고침');
        $('#leadRefresh').disabled=false;
        scroll.inert=scroll.hidden;
      }
    }
  }
  function open(){
    closeMenus();
    let saved;
    try{saved=JSON.parse(lsGet(key)||'{}')}catch{saved={}}
    const a=state.agent==='both'?multiList()[0]:state.agent;
    const leader=applied||composer(a);
    const last=current?.workers||saved?.workers;
    const useAuto=(current||saved)?.mode==='auto';
    dialog.querySelector('input[value="'+(useAuto?'auto':'manual')+'"]').checked=true;
    $('#leadReset').hidden=!current;
    dialog.querySelector('.leadScroll').hidden=true;
    $('#leadRefresh').onclick=()=>dialog.querySelector('.leadScroll').hidden?refresh(leader,last):refresh($('#leadChoice').firstChild.read(),readRows());
    dialog.showModal();
    dialog.querySelector('.leadScroll').scrollTop=0;
    refresh(leader,last);
  }
  function clear(){current=applied=null;sync();if(dialog.open)dialog.close()}
  dialog.addEventListener('close',()=>{if(!dialog.open)generation++});
  $('#leadAdd').onclick=()=>add(roster.lastElementChild.read()).focus();
  for(const radio of dialog.querySelectorAll('[name="leadMode"]'))radio.onchange=switchMode;
  $('#leadBtn').onclick=$('#leadEdit').onclick=open;
  $('#leadOff').onclick=$('#leadReset').onclick=clear;
  $('#leadClose').onclick=$('#leadCancel').onclick=()=>dialog.close();
  $('#leadApply').onclick=()=>{
    if(!validate())return;
    const leader=$('#leadChoice').firstChild.read();
    const workers=readRows();
    if(mode()==='manual'&&workers.some(w=>!w.model)){
      $('#leadError').textContent=T('모든 하위 모델을 선택하세요.');return;
    }
    lsSet(key,JSON.stringify({mode:mode(),workers}));
    lsSet('agentchat.model.'+leader.agent,leader.model);
    if(leader.agent!=='antigravity')lsSet('agentchat.effort.'+leader.agent,leader.effort);
    applied=leader;
    current=mode()==='auto'?{mode:'auto'}:{mode:'manual',workers};
    $('#debatePanel').style.display='none';
    setAgent(leader.agent);sync();dialog.close();$('#text').focus();
  };
  return {sync,clear,plan:()=>current,
    changed(){if(current)applied=composer(state.agent)},
    applyTo(body){
      if(!current||!applied)return;
      body.command=applied.resolvedModel?{...current,resolvedModel:applied.resolvedModel}:current;
      body.model=applied.model;
      body.effort=applied.agent==='antigravity'?'':applied.effort;
    }};

}

// Display the worker number even if several instances share one model.
// Use textContent for roles, model choices and explanations.
function renderCommandJob(div,j,history=false){
  if(!j.command&&!j.worker)return;
  const strip=document.createElement('div');
  strip.className='commandJob';
  const w=j.worker;
  if(w){
    const detail=[T('하위 작업 #{0}',w.number),w.role];
    if(w.difficulty)detail.push(({simple:T('단순'),standard:T('보통'),complex:T('복잡')})[w.difficulty]);
    strip.textContent=detail.filter(Boolean).join(' · ');
    if(w.reason){
      const explanation=document.createElement('span');
      explanation.textContent=w.reason;strip.appendChild(explanation);
    }
    if(!history)div.querySelector('.who').dataset.worker=w.number;
  }else{
    strip.textContent=T('지휘 모델 · {0}  /  {1}',NAME[j.agent],j.command.mode==='auto'?T('자동 선택'):T('직접 지정 · {0}명',j.command.count??j.command.workers.length));
    if(!history)div.querySelector('[data-stopjob]').title=T('지휘 모델과 하위 작업을 모두 중단');
  }
  if(history){
    const pick=w||j;
    const choice=[pick.model,pick.agent==='antigravity'?'':pick.effort].filter(Boolean).join(' · ');
    if(choice)strip.prepend(choice+'  /  ');
  }
  div.querySelector('.meta')?.after(strip);
}

// Account management lives in the settings drawer. Keep even partial OAuth
// responses outside the page. The server returns a short status object only.
function setupAccounts() {
  const panel = $('#accountsPanel'), content = $('#accountList'), feedback = $('#accountFeedback');
  const element = (tag, css, text) => {
    const el = document.createElement(tag);
    if (css) el.className = css;
    if (text) el.textContent = text;
    return el;
  };
  const button = (text, click, disabled = false) => {
    const el = element('button', 'sm', text);
    el.type = 'button'; el.onclick = click; el.disabled = disabled;
    return el;
  };
  const name = r => r.id === 'auto' ? T('기존 CLI 로그인') : r.alias;
  const current = () => state.sel?.root || '';
  const visible = () => panel.style.display !== 'none';
  let seq = 0, timer, last, root = '';
  function feedbackText(msg, error = false) {
    feedback.textContent = msg;
    feedback.classList.toggle('bad', error);
  }
  async function request(op, extra = {}) {
    const serial = ++seq;
    clearTimeout(timer);
    const forRoot = root;
    content.inert = true;
    if (op === 'status') feedbackText(T('로그인 상태 확인 중…'));
    try {
      const res = await fetch('/api/ai-accounts', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' },
        body: JSON.stringify({ op, root: forRoot, ...extra }) });
      const data = await res.json();
      if (serial !== seq || !visible()) return;
      if (!res.ok || !data.accounts) throw Error(data.error || T('계정 목록을 불러오지 못했습니다.'));
      last = data;
      feedbackText(op === 'select' ? T('저장했습니다. 다음 요청부터 적용됩니다.') :
        op === 'add' ? T('계정을 추가했습니다. 로그인한 뒤 사용할 계정으로 선택하세요.') : '');
      draw(data);
      if (data.accounts.some(r => r.pending || r.checking)) timer = setTimeout(() => {
        if (visible() && serial === seq) request('list');
      }, 1300);
      return data;
    } catch (e) {
      if (serial !== seq) return;
      feedbackText(e.message || T('계정 목록을 불러오지 못했습니다.'), true);
      if (last) draw(last);
    } finally { if (serial === seq) content.inert = false; }
  }
  function aliasForm(parent, agent, r, shared) {
    const form = element('form', 'acct-actions');
    const input = element('input');
    input.type = 'text'; input.required = true; input.maxLength = 48;
    input.placeholder = T('계정 별칭'); input.setAttribute('aria-label', input.placeholder);
    input.autocomplete = 'off'; input.value = r?.alias || '';
    const save = element('button', 'sm go', T('저장'));
    form.append(input, save, button(T('취소'), () => form.remove()));
    form.onsubmit = e => {
      e.preventDefault();
      const alias = input.value.trim();
      if (!alias) return;
      if (shared) request(r ? 'rename' : 'remember', { agent, id: 'auto', target: r?.id, generation: shared.generation, alias });
      else request(r ? 'rename' : 'add', { agent, id: r?.id, alias });
    };
    content.querySelector('form')?.remove(); parent.append(form); input.focus();
  }
  function selector(parent, choice, items, override) {
    const value = override ? choice.override : choice.default;
    const label = element('label', 'f', override ? T('이 대화') : T('기본 계정'));
    const select = element('select');
    select.dataset.scope = override ? 'conversation' : 'default';
    function add(value, title, disabled) {
      const item = element('option', '', title);
      item.value = value; item.disabled = !!disabled; select.append(item);
    }
    if (override) add('', T('기본 계정 따르기'));
    for (const r of items) add(r.id, name(r), r.id !== 'auto' && !r.signedIn);
    if (value && !items.some(r => r.id === value)) add(value, T('연결되지 않은 계정'), true);
    select.value = value;
    select.onchange = () => {
      if (root !== current()) { open(); return; }
      const msg = override ?
        T('이 대화의 다음 요청부터 선택한 계정을 사용합니다. 새 CLI 세션에 이 대화의 이전 기록을 전달해도 될까요?') :
        T('별도 지정이 없는 모든 대화와 예약·위임의 다음 요청에 적용합니다. 계정이 바뀌면 이전 대화 기록이 새 CLI 세션에 전달됩니다. 계속할까요?');
      if (!confirm(msg)) { select.value = value; return; }
      request('select', { agent: choice.agent, id: select.value, scope: select.dataset.scope, confirm: true });
    };
    label.append(select); parent.append(label);
  }
  function addUsage(row, usage) {
    if (!usage) return;
    const amount = usage.priced ? '$' + usage.cost.toFixed(2) + (usage.priced < usage.rows ? T(' (일부)') : '') : T('환산 불가');
    row.append(element('div', 'acct-info', T('누적 {0} 토큰 · API 환산 {1}', usage.tokens.toLocaleString(I18N.locale), amount)));
  }
  function agyControls(row, r, active) {
    const { agent, id, shared } = r;
    const busy = !!(r.running || r.checking || r.pending);
    const send = (op, target) => request(op, { agent, id, target: target?.id, generation: shared.generation, confirm: true });
    const switchTo = target => {
      const how = target ? T('Google 로그인 화면에서 「{0}」 계정을 선택하세요.', target.alias) :
        T('Google 로그인 화면에서 다른 계정을 선택하세요.');
      const warning = r.signedIn ? T('현재 Antigravity 계정에서 로그아웃합니다. 같은 로그인을 쓰는 앱에도 영향을 주며 취소하면 로그아웃 상태로 남을 수 있습니다.') : '';
      if (confirm([warning, how, T('이 PC의 모든 대화에 적용됩니다. 다음 요청부터 이전 대화의 맥락을 새 계정에 전달해도 될까요?')].filter(Boolean).join('\n\n')))
        send('change', target);
    };
    function edit(actions, parent, item) {
      actions.append(button(T('별칭 변경'), () => aliasForm(parent, agent, item, shared), busy));
      actions.append(button(T('목록에서 삭제'), () => {
        if (confirm(T('「{0}」 별칭을 삭제할까요? 로그인과 대화 기록, 사용량은 유지됩니다.', item.alias)))
          send('forget', item);
      }, busy || shared.blocked));
    }
    const actions = element('div', 'acct-actions');
    if (r.pending === 'login') {
      if (shared.expected) row.append(element('div', 'acct-info', T('Google 로그인 화면에서 「{0}」 계정을 선택하세요.', shared.expected)));
      actions.append(button(T('로그인 취소'), () => send('cancel')));
    } else if (!r.pending) {
      if (shared.blocked && r.signedIn) {
        row.append(element('div', 'acct-error', T('「{0}」과 다른 계정으로 로그인해 요청을 중지했습니다. 다시 전환하거나 현재 계정 사용을 확인하세요.', shared.expected)));
        actions.append(button(T('현재 계정 사용'), () => {
          if (confirm(T('이 PC의 모든 대화에 적용됩니다. 다음 요청부터 이전 대화의 맥락을 새 계정에 전달해도 될까요?'))) send('accept');
        }, busy || !r.email));
      }
      if (r.signedIn) {
        if (!active && !shared.blocked && r.email)
          actions.append(button(T('현재 계정 저장'), () => aliasForm(row, agent, null, shared), busy));
        actions.append(button(T('다른 계정으로 로그인'), () => switchTo(), busy));
        actions.append(button(T('로그아웃'), () => {
          if (confirm(T('이 PC의 기존 CLI에서 로그아웃합니다. 같은 로그인을 쓰는 다른 앱에도 영향을 줄 수 있습니다. 계속할까요?'))) send('logout');
        }, busy));
        if (active) edit(actions, row, active);
      } else if (r.signedIn === false) {
        actions.append(button(T('로그인'), () => {
          if (confirm(T('이 PC의 모든 대화에 적용됩니다. 다음 요청부터 이전 대화의 맥락을 새 계정에 전달해도 될까요?'))) send('login');
        }, busy));
      } else actions.append(button(T('상태 다시 확인'), () => request('status', { agent, id }), busy));
    }
    if (actions.childElementCount) row.append(actions);
    if (r.running) row.append(element('div', 'hint', T('실행 중이거나 대기 중인 Antigravity 작업이 끝나면 전환할 수 있습니다.')));
    const group = element('div', 'acct-saved');
    for (const item of shared.saved) {
      if (active === item) continue;
      const card = element('div', 'acct-row');
      const header = element('div', 'acct-head');
      header.append(element('b', '', item.alias), button(T('이 계정으로 전환'), () => switchTo(item), busy || r.signedIn == null));
      card.append(header);
      addUsage(card, item.usage);
      const tools = element('div', 'acct-actions');
      edit(tools, card, item);
      card.append(tools); group.append(card);
    }
    if (group.childElementCount) {
      group.prepend(element('div', 'hint', T('저장한 계정')));
      return group;
    }
  }
  function accountRow(r, choice, data) {
    const selected = r.id === choice.selected && (!r.shared || (r.signedIn && !r.shared.blocked && !r.pending));
    const row = element('div', 'acct-row' + (selected ? ' chosen' : ''));
    const head = element('div', 'acct-head');
    const active = r.shared?.saved.find(x => x.id === r.shared.active);
    head.append(element('b', '', active?.alias || name(r)));
    if (selected) head.append(element('span', 'acct-selected', T('선택됨')));
    if (r.running) head.append(element('span', '', T('작업 {0}개', r.running)));
    row.append(head);
    const signed = r.pending === 'login' ? T('실행 PC의 브라우저에서 로그인을 마치세요.') :
      r.pending ? T('로그아웃 중…') : r.failed ? T('CLI 상태 확인 실패') :
      r.signedIn == null ? T('상태 미확인') : r.signedIn ? T('로그인됨') : T('로그인 필요');
    row.append(element('div', 'acct-info', [signed, r.email, r.plan].filter(Boolean).join(' · ')));
    const keys = Object.keys(r.windows || {});
    const stats = element('div', 'acct-stats');
    for (const k of keys) {
      const w = r.windows[k];
      if (!w || w.stale || !Number.isFinite(w.pct)) continue;
      const label = k === 'five_hour' ? T('5시간') : k === 'seven_day' ? T('주간') :
        k.replace('5시간', T('5시간')).replace('주간', T('주간'));
      const reset = w.resetsAt ? new Date(w.resetsAt).toLocaleString(I18N.locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      const metric = element('div', 'acct-metric');
      const remaining = Math.min(100, Math.max(0, Math.round(100 - w.pct)));
      metric.append(element('span', '', T('{0} · {1}% 남음', label, remaining)));
      if (reset) metric.append(element('small', '', T('{0} 초기화', reset)));
      const bar = element('div', 'acct-meter'), fill = element('i');
      fill.style.width = remaining + '%'; bar.append(fill); metric.append(bar); stats.append(metric);
    }
    if (stats.childElementCount) row.append(stats);
    addUsage(row, r.usage);
    if (r.error) row.append(element('div', 'acct-error', r.error));
    if (r.shared) {
      const saved = agyControls(row, r, active);
      if (saved) {
        const fragment = document.createDocumentFragment();
        fragment.append(row, saved);
        return fragment;
      }
    } else if (data.local) {
      const actions = element('div', 'acct-actions');
      const send = op => {
        const ask = op === 'login' ? T('실행 PC의 브라우저에서 로그인합니다. 이 계정을 사용하는 대화의 다음 요청부터 이전 대화의 맥락이 전달될 수 있습니다. 계속할까요?') :
          op === 'logout' ? (r.id === 'auto' ? T('이 PC의 기존 CLI에서 로그아웃합니다. 같은 로그인을 쓰는 다른 앱에도 영향을 줄 수 있습니다. 계속할까요?') :
            T('이 계정에서 로그아웃할까요? 기존 기록은 유지됩니다.')) : '';
        if (!ask || confirm(ask)) request(op, { agent: r.agent, id: r.id, confirm: true });
      };
      if (r.pending === 'login') actions.append(button(T('로그인 취소'), () => send('cancel')));
      else if (!r.pending) {
        if (!r.signedIn) actions.append(button(T('로그인'), () => send('login'), !!r.running));
        if (r.signedIn) actions.append(button(T('로그아웃'), () => send('logout'), !!r.running));
        if (r.id !== 'auto') actions.append(button(T('별칭 변경'), () => aliasForm(row, r.agent, r)));
      }
      if (actions.childElementCount) row.append(actions);
    }
    return row;
  }
  function draw(data) {
    content.replaceChildren();
    const context = state.sel?.name || state.sel?.title || T('현재 대화');
    content.append(element('div', 'acct-scope', root ? T('이 대화 · {0}', context) : T('전체 기본값')));
    content.append(element('div', 'hint', root ? T('이 대화에서 선택한 계정이 기본 계정보다 우선합니다. 이미 보낸 요청의 계정은 유지됩니다.') :
      T('대화를 선택한 뒤 이 화면을 열면 대화별로 계정을 지정할 수 있습니다.')));
    if (!data.local) content.append(element('div', 'hint', T('계정 추가와 로그인은 실행 PC의 로컬 ACC 창에서 하세요. 도메인이나 Tailscale 주소에서는 대화별 Claude·Codex 계정만 선택할 수 있습니다.')));
    const pending = data.accounts.some(r => r.pending || r.checking);
    for (const choice of data.choices) {
      const { agent } = choice, items = data.accounts.filter(r => r.agent === agent);
      const section = element('section', 'acct-group');
      section.dataset.agent = agent;
      const head = element('div', 'acct-head');
      const title = element('b', 'who ' + agent, agent === 'codex' ? 'GPT (Codex)' : agent === 'claude' ? 'Claude Code' : 'Antigravity');
      head.append(title);
      if (agent !== 'antigravity' && data.local) head.append(button(T('＋ 계정 추가'), () => aliasForm(head, agent), pending));
      section.append(head);
      if (agent !== 'antigravity') {
        const picks = element('div', 'row');
        if (data.local) selector(picks, choice, items, false);
        if (root) selector(picks, choice, items, true);
        if (picks.childElementCount) section.append(picks);
      } else if (data.local) section.append(element('div', 'hint', T('계정을 별칭으로 저장해 두고 전환할 때 Google에서 다시 로그인하세요. 이 PC에서는 한 번에 한 계정만 사용합니다.')));
      else section.append(element('div', 'hint', T('Antigravity 계정은 실행 PC의 AI 계정 관리에서 전환하세요.')));
      if (!items.some(r => r.id === choice.selected)) section.append(element('div', 'acct-error', T('선택한 계정이 연결되지 않았습니다. 다른 계정으로 자동 전환하지 않습니다.')));
      for (const r of items) section.append(accountRow(r, choice, data));
      content.append(section);
    }
    content.append(element('div', 'hint', T('한도와 플랜은 CLI에서 제공할 때 표시됩니다. 계정별 합계는 계정을 기록하기 시작한 시점부터 집계합니다.')));
  }
  async function open() {
    panel.style.display = 'block';
    root = current(); last = null; content.replaceChildren();
    feedbackText(T('계정 목록을 불러오는 중…'));
    const data = await request('list');
    if (data?.local && !data.accounts.some(r => r.pending || r.checking)) await request('status');
  }
  $('#accountsBtn').onclick = open;
  $('#accountsMenuBtn').onclick = open;
  $('#accountsRefresh').onclick = open;
  $('#accountsBack').onclick = openSettings;
  return () => { if (visible() && root !== current()) open(); };
}

// User-facing prompts live outside the scrolling transcript. Never build a
// question from assistant prose, an inbox message, or a stored tool record.
function createPromptTray({ tray, agentName, kst, alertUser, toast }) {
  const cards = new Map();
  const retired = new Set();
  let generation = 0;
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const button = (cls, title, fn) => {
    const el = node('button', cls, title);
    el.type = 'button';
    el.onclick = fn;
    return el;
  };
  const post = (action, body) => fetch('/api/user-prompts/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' },
    body: JSON.stringify(body)
  });
  function remove(id) {
    const card = cards.get(id);
    if (card) {
      card.el.remove();
      cards.delete(id);
    }
    retired.add(id);
    if (retired.size > 256) retired.delete(retired.values().next().value);
  }
  function done({ id, state }) {
    const card = cards.get(id);
    // Give the user time to read a last notice even when the job ends soon.
    if (card && !card.question && state === 'expired') {
      card.finished = true;
      setTimeout(() => remove(id), 20000);
      return;
    }
    if (card && state === 'answered' && !card.sending) toast(T('다른 창에서 답변했습니다.'));
    if (card && state === 'expired' && card.question && !card.sending) toast(T('작업이 끝났거나 질문이 만료되었습니다.'));
    remove(id);
  }

  function show(p, replay = false) {
    if (!p?.id || cards.has(p.id) || retired.has(p.id)) return;
    const question = p.kind === 'question';
    if (question ? !p.questions?.length : p.kind !== 'notice' || !p.message) return;
    const el = node('section', 'user-prompt ' + p.kind);
    el.dataset.prompt = p.id;
    el.dataset.job = p.jobId;
    const card = { el, question, sending: false };
    const who = agentName(p.agent) + (p.worker ? ' #' + p.worker : '');
    const title = question ? T('답변 요청') : T('사용자 알림');
    const head = node('div', 'up-head');
    const body = node('div', 'up-body');
    const toggle = button('up-toggle', '', () => {
      body.hidden = !body.hidden;
      toggle.setAttribute('aria-expanded', String(!body.hidden));
      toggle.title = body.hidden ? T('펼치기') : T('접기');
    });
    toggle.setAttribute('aria-expanded', 'true');
    toggle.title = T('접기');
    toggle.append(node('b', '', title), node('span', 'up-from', who), node('span', 'up-conv', p.conversation || ''), node('time', '', kst(p.created)));
    head.append(toggle);
    el.setAttribute('aria-label', title + ' · ' + who);
    el.append(head, body);
    const error = node('div', 'up-error');
    error.setAttribute('role', 'alert');
    const answers = [];
    let send;

    async function submit(dismiss = false) {
      if (card.sending) return;
      if (card.finished) return remove(p.id);
      if (!dismiss && question && !ready()) return;
      card.sending = true;
      el.setAttribute('aria-busy', 'true');
      const controls = [...el.querySelectorAll('button,textarea')].filter(b => !b.disabled);
      controls.forEach(b => { b.disabled = true; });
      error.textContent = '';
      const payload = { id: p.id, jobId: p.jobId, ...(dismiss ? { dismiss: true } : { answers }) };
      const response = await post('answer', payload).catch(() => null);
      if (response?.ok) {
        remove(p.id);
        if (!dismiss) toast(T('답변을 보냈습니다.'));
        return;
      }
      if (response?.status === 410 || response?.status === 502) {
        remove(p.id);
        toast(response.status === 410 ? T('이미 처리했거나 만료된 질문입니다.') : T('답변이 도착했는지 확인할 수 없습니다.'), 'err');
        return;
      }
      if (!cards.has(p.id)) return;
      card.sending = false;
      el.removeAttribute('aria-busy');
      controls.forEach(b => { b.disabled = false; });
      error.textContent = response?.status === 409 ? T('다른 창에서 답변을 보내고 있습니다.') : T('보내지 못했습니다. 연결을 확인하고 다시 시도하세요.');
    }
    function ready() {
      return p.questions.every((q, i) => answers[i]?.indices?.length || answers[i]?.text?.trim());
    }
    function update() { if (send) send.disabled = !ready(); }

    let intro = (p.message || '').trim();
    if (question && intro) {
      // Some clients echo the question in the text. Keep any explanation
      // before it, even when the last line repeats the entire question.
      const titles = p.questions.map(q => q.title.trim()).join('\n');
      if (intro === titles) intro = '';
      else if (intro.endsWith('\n' + titles)) intro = intro.slice(0, -titles.length).trimEnd();
    }
    if (intro) body.append(node('div', 'up-intro', intro));
    if (!question) {
      const close = button('up-close', '×', () => submit(true));
      close.setAttribute('aria-label', T('알림 닫기'));
      head.append(close);
    } else {
      const instant = p.questions.length === 1 && !p.questions[0].multiple;
      p.questions.forEach((q, i) => {
        const group = node('fieldset');
        const legend = node('legend');
        if (p.questions.length > 1) legend.append(node('small', '', (i + 1) + '/' + p.questions.length));
        if (q.header) legend.append(node('small', '', q.header));
        legend.append(document.createTextNode(q.title));
        group.append(legend);
        if (q.multiple) group.append(node('div', 'up-hint', T('여러 개 선택 가능')));
        let edit;
        const selected = new Set();
        const options = q.options.map((o, k) => {
          const opt = button('up-option', '', () => {
            if (card.sending) return;
            if (edit) edit.value = '';
            if (!q.multiple) selected.clear();
            if (selected.has(k)) selected.delete(k);
            else selected.add(k);
            answers[i] = { indices: [...selected] };
            options.forEach((b, n) => b.setAttribute('aria-pressed', String(selected.has(n))));
            update();
            if (instant) void submit();
          });
          opt.setAttribute('aria-pressed', 'false');
          opt.append(node('span', 'up-num', String(k + 1)), node('span', 'up-label', o.label));
          if (o.description) opt.lastChild.append(node('small', '', o.description));
          group.append(opt);
          return opt;
        });
        if (q.custom) {
          edit = node('textarea', 'up-text');
          edit.rows = 1;
          edit.maxLength = 2000;
          edit.placeholder = options.length ? T('또는 직접 입력') : T('답변 입력');
          edit.setAttribute('aria-label', T('직접 입력 · {0}', q.title));
          edit.oninput = () => {
            selected.clear();
            options.forEach(b => b.setAttribute('aria-pressed', 'false'));
            answers[i] = { text: edit.value.trim() };
            update();
          };
          edit.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && ready()) {
              e.preventDefault();
              void submit();
            }
          });
          group.append(edit);
        }
        body.append(group);
      });
      const foot = node('div', 'up-actions');
      foot.append(button('up-skip', T('답하지 않음'), () => submit(true)));
      if (instant && p.questions[0].options.length) foot.append(node('span', 'up-hint', T('선택하면 바로 전송됩니다.')));
      if (!instant || p.questions[0].custom) {
        send = button('up-send', T('답변 보내기'), () => submit());
        foot.append(send);
        update();
      }
      body.append(foot);
    }
    body.append(error);
    cards.set(p.id, card);
    const before = question ? tray.querySelector('.notice') : null;
    tray.insertBefore(el, before);
    if (!replay) alertUser(title + ' · ' + who, question ? p.questions[0].title : p.message);
  }

  function listen(es) {
    const epoch = ++generation;
    const event = (type, handler) => es.addEventListener(type, e => {
      if (epoch === generation) handler(JSON.parse(e.data));
    });
    event('user.prompt', p => show(p));
    event('user.prompt.done', done);
    event('jobs.snapshot', async () => {
      // A decision may race a reconnect. Discard only cards we knew before
      // requesting the list, never a new question that arrived in flight.
      const previous = [...cards.keys()];
      const result = await post('list', {}).then(r => r.ok ? r.json() : null).catch(() => null);
      if (epoch !== generation || !Array.isArray(result?.pending)) return;
      const ids = new Set(result.pending.map(p => p.id));
      for (const id of previous) if (!ids.has(id)) remove(id);
      result.pending.forEach(p => show(p, true));
    });
  }
  return { listen };
}
