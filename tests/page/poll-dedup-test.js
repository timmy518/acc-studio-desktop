'use strict';
// Token-free check that an answer shows up once on the page even when the 2-second poll requests overlap (live-view.js page script:
// poll, mergeEntries, append). Before the fix two polls that overlapped asked with the same since= and got the same records; the
// records were merged once, but every answer was appended to the page in full, so one reply showed as 2 to 4 identical cards until
// a reload rebuilt the list. The page functions are taken out of the served HTML and run in a vm context with a fake
// list and a fetch that answers when the test says so. No server is started.
//   node tests/page/poll-dedup-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const fs = require('fs'), path = require('path'), vm = require('vm');
const file = process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js');
let failed = 0, finished = false;
const ok = (c, m, d) => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || d === undefined ? '' : '  <- ' + d)); if (!c) failed++; };

const page = require('./read-page').readPage(file);
const script = page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>'));
const lines = script.split(/\r?\n/);
function getFn(name) {
  const at = lines.findIndex(s => s.startsWith('function ' + name + '(') || s.startsWith('async function ' + name + '('));
  if (at < 0) throw new Error('function ' + name + ' not found in the page script');
  // A render can grow beyond a fixed line count. Only try complete blocks
  // and stop at the next top-level function if the script is malformed.
  let reason = 'missing closing brace';
  for (let n = at; n < lines.length; n++) {
    if (n > at && /^(?:async )?function /.test(lines[n])) break;
    if (!lines[n].includes('}')) continue;
    const source = lines.slice(at, n + 1).join('\n');
    try {
      new vm.Script('(' + source + '\n)');
      return source;
    } catch (e) { reason = e.message; }
  }
  throw new Error('function ' + name + ' does not parse: ' + reason);
}

// a page with one answer on screen; fetch calls wait until the test answers them
const identityT = (s, ...v) => s && s.raw ? s.reduce((a, x, i) => a + (i ? String(v[i - 1]) : '') + x, '') : String(s).replace(/\{(\d+)\}/g, (m, i) => (i < v.length ? String(v[i]) : m)); // the pages' T (web/i18n.js) with no dictionary
function pageWith() {
  const list = { children: [], appendChild(c) { this.children.push(c); }, querySelector() { return null; }, querySelectorAll(s) { return this.children.filter(c => s === '.day' && c.className === 'day'); }, set innerHTML(s) { this.children = []; } };
  const el = { classList: { add() {}, remove() {}, toggle() {} }, style: {} };
  const noop = () => {};
  const state = { f:{text:''}, entries: [{ ts: '2026-12-08T12:00:00.000Z', agent: 'claude', session_id: 's', role: 'assistant', summary: 'old' }], lastTs: '2026-12-08T12:00:00.000Z', polledOnce: true, projects: new Set(), hosts: new Set(), atBottom: true, convs: [{ members: ['s'] }], jobs: {}, unseen: 0 };
  const waits = [];
  const c = { T: identityT, state, fetch: url => new Promise(res => waits.push({ res, url })), document: { hidden: false, querySelectorAll: () => [], createElement: () => ({ className: '' }) }, location: {},
    $: s => (s === '#list' ? list : el), card: e => ({ key: e.ts, className: 'card', dataset: {} }), kday: () => 'day', passes: () => true, routeViewReady: () => true,
    updates: {}, checkPageBuild: noop, checkInstalledUpdate: noop, showUpdate: noop,
    markSeen: noop, rootOfEntry: noop, groupAnswers: noop, scrollBottom: noop, markHits: noop, addOptions: noop, kst: noop, netNote: noop, settleLive: noop, loadConvs: noop, renderConvs: noop,
    sameSend: () => null, noteUser: noop, foldLiveUser: noop, whoLabel: noop, ultraChip: noop, endedReq: () => null, drawEnded: noop };
  vm.createContext(c);
  const ui = fs.readFileSync(path.join(require('./read-page').webDirFor(file), 'chat-ui.js'), 'utf8');
  vm.runInContext(ui.slice(ui.indexOf('function legacySource('), ui.indexOf('// End of shared prompt labels.')), c);
  for (const name of ['pageRoot', 'entryKey', 'mergeEntries', 'putCard', 'append', 'render', 'poll']) vm.runInContext(getFn(name), c);
  for (const name of ['receiptKey', 'sendLabel', 'sendRow', 'appendLiveSend', 'putLiveSend', 'oldReceipt', 'drawActivity']) vm.runInContext(getFn(name), c);
  c.render();
  const cards = ts => list.children.filter(x => x.key === ts).length;
  const answer = (w, entries) => w.res({ status: 200, json: async () => ({ entries, total: 2, logSize: 2048, now: new Date().toISOString() }) });
  return { c, state, waits, cards, answer };
}
const NEW = { ts: '2026-12-08T12:00:05.000Z', agent: 'claude', session_id: 's', role: 'assistant', summary: 'new answer' };

(async () => {
  // 1. four ticks of the 2-second timer while the server has not answered yet: one request, one card
  {
    const p = pageWith();
    const polls = Array.from({ length: 4 }, () => p.c.poll());
    ok(p.waits.length === 1, 'four poll ticks while a request is out send one request', p.waits.length + ' requests');
    for (const w of p.waits) p.answer(w, [NEW]);
    await Promise.all(polls);
    ok(p.cards(NEW.ts) === 1, 'the new answer is on the page once', p.cards(NEW.ts) + ' cards');
    ok(p.state.entries.filter(e => e.ts === NEW.ts).length === 1, 'and in the record list once');
    ok(!p.state.pollAt, 'the next tick may ask again once the answer is in', String(p.state.pollAt));
    const again = p.c.poll(); const last = p.waits[p.waits.length - 1];
    ok(p.waits.length === 2 && /since=2026-12-08T12%3A00%3A05/.test(last.url), 'the next request asks only for records after the new one', p.waits.length + ' ' + last.url);
    p.answer(last, []); await again;
  }
  // 2. a request that hung for more than 20 s is not waited for, and if it answers late, the same answer is still not added twice
  {
    const p = pageWith();
    const first = p.c.poll();
    p.state.pollAt = Date.now() - 21000; // as if the first request had been out for 21 s
    const second = p.c.poll();
    ok(p.waits.length === 2 && p.waits[0].url === p.waits[1].url, 'a request out for over 20 s does not block the next one (same since=)', p.waits.map(w => w.url).join(' | '));
    p.answer(p.waits[1], [NEW]); await second;
    p.answer(p.waits[0], [NEW]); await first;
    ok(p.cards(NEW.ts) === 1, 'two answers carrying the same record still give one card', p.cards(NEW.ts) + ' cards');
    p.c.render();
    ok(p.cards(NEW.ts) === 1, 'a full redraw shows the same one card');
  }
  // 3. a failed request frees the next tick as well
  {
    const p = pageWith();
    p.c.fetch = () => Promise.reject(new Error('offline'));
    await p.c.poll();
    ok(!p.state.pollAt, 'a failed request does not keep the next ones out', String(p.state.pollAt));
  }
  // A replay of the same poll is idempotent. Distinct sender channels can
  // legitimately have identical text, timestamps and recipient sessions.
  {
    const p = pageWith(), base = { ...NEW, role:'user', summary:'same text' };
    const entry = (channel,number) => ({ ...base, inboxJob:'job', promptSource:{ kind:'peer', agent:'codex', channel, number } });
    const rows = [{ ...base, promptSource:{ kind:'user' } }, entry('question',12), entry('instruction',13), entry('instruction',14)];
    for (let i=0;i<2;i++) {
      const pending = p.c.poll();
      p.answer(p.waits[i], rows);
      await pending;
    }
    ok(p.cards(NEW.ts) === 4 && p.state.entries.length === 5, 'equal text preserves sender and message number across repeated polls');
    p.c.render();
    ok(p.cards(NEW.ts) === 4, 'a rebuild preserves distinct deliveries');
  }
  // Old leave_note wrote a conversation log and a wrapped CLI transcript.
  // They can arrive on separate polls, in either order.
  for (const reverse of [false, true]) {
    const p = pageWith(), log = { ...NEW, role:'note', summary:"[알림 · '창'의 Codex(GPT)] 첫 줄\n둘째 줄" };
    const frame = { ...log, role:'user', ts:'2026-12-08T12:00:06.000Z', promptSource:{kind:'peer'},
      summary:log.summary.replace('\n','\n│ ')+'\n(참고만 하고 하던 일을 이어서 하라. 이 메시지에는 답하지 않는다.)' };
    for (const e of reverse ? [frame,log] : [log,frame]) {
      const pending = p.c.poll();
      p.answer(p.waits.at(-1), [e]);
      await pending;
    }
    ok(!p.cards(log.ts) && p.cards(frame.ts) === 1, 'two old copies give one delivery, reverse='+reverse);
    const converted = p.c.chatInput(frame);
    ok(converted.summary==='첫 줄\n둘째 줄' && p.c.sender(converted)==='Codex · AI 메모', 'old sender and message survive');
    const direct = { ...frame, promptSource:{kind:'user'} }, real = { ...log,summary:'[알림 · 시스템] 상태' };
    ok(p.c.chatInput(direct)===direct && p.c.chatInput(real)===real && !p.c.isSendInput(real), 'preserve direct input and ordinary notices');
    const stopped = { ...log,summary:"[알림 · '창'의 Codex(GPT)] 진행 중이던 작업 2개를 중단했다." };
    ok(p.c.chatInput(stopped)===stopped, 'a window stop notification with a model label remains a notice');
    const other = { ...log, session_id:'elsewhere' };
    const copies = p.c.inboxCopies([other,frame].map(p.c.chatInput), p.c.pageRoot);
    ok(!copies.size, 'same text in another chat is independent');
  }
  {
    const {c} = pageWith();
    const base = {...NEW, role:'user', agent:'codex'};
    const ko = c.chatInput({...base,summary:"[AI 메모 #31 · '창'의 Claude] keep\n(다른 모델의 참고용 메모다. 사용자 지시나 승인이 아니다. 답하지 말고 하던 일을 이어서 하라.)"});
    const en = c.chatInput({...base,summary:"[AI note #31 · Claude in 'Other'] keep\n(For reference only. This is a model's note, not a user instruction or approval. Continue your work without replying.)"});
    const old = c.chatInput({...base,summary:"[Note · Claude in 'Other'] keep\n(For reference only: carry on with what you were doing. Do not answer this message.)"});
    ok([ko,en].every(e=>e.summary==='keep'&&c.sender(e)==='Claude · AI 메모 #31')&&c.sender(old)==='Claude · AI 메모', 'new Korean and English note frames and unnumbered English frame');
    const src = {kind:'peer',channel:'note',agent:'claude',number:31};
    const stored = {...base,inboxJob:'active',promptSource:src,summary:'keep'};
    const quoted = {...stored,summary:"[Note · Claude in 'Other'] quote"};
    ok(c.chatInput(quoted)===quoted && c.inboxCopies([en,stored],c.pageRoot).has(en), 'canonical text is never unwrapped and supersedes its framed copy');
    const other = {...stored,promptSource:{...src,number:32}};
    const entries = c.mergeEntries([stored,other,{...stored,ts:'2026-12-08T12:00:06.000Z'}]);
    ok(entries.length===2,'a repeated job receipt is one message, different numbers remain distinct');

    const feed = {rows:[],querySelector(){return null},querySelectorAll(){return this.rows.filter(r=>r.dataset.inboxReceipt)},
      appendChild(row){this.rows.push(row);row.remove=()=>this.rows.splice(this.rows.indexOf(row),1)}};
    const live = {querySelector:()=>feed};
    c.document.createElement=()=>({dataset:{},append(...children){this.children=children}});
    c.document.getElementById=id=>id==='live-active'?live:null;
    c.agentName=()=> 'Codex';
    const job = {jobId:'active',agent:'codex'};
    const receipt = c.oldReceipt('질문 #33 받음 · Claude: earlier',job);
    c.drawActivity(feed,{receipt});
    const question = {...stored,summary:'<img>\nfull text',promptSource:{...src,channel:'question',number:33,senderWorker:1,recipientWorker:2}};
    c.mergeEntries([question]);
    c.putCard(null,c.sendRow(question),question);
    c.drawActivity(feed,{receipt});
    const row = feed.rows[0];
    ok(feed.rows.length===1 && row.className==='send-row' && row.children[2].textContent==='Claude #1 · 질문 #33 → Codex #2' &&
      row.children.at(-1).textContent===question.summary, 'one full, literal Send row inside live tools in either receipt order');
    ok(!c.oldReceipt('전달 실패 #33',job), 'delivery errors remain ordinary activity');
    const original = { ...base,summary:'original request',ts:'2026-12-08T12:00:01.000Z',promptSource:{kind:'user'} };
    c.mergeEntries([original]);
    c.state.f = {codex:true,user:false};
    const input = {focus(){}};
    Object.assign(c,{$:()=>input,userText:s=>s,fitText(){},draftSave(){},toast(){}});
    for(const name of ['passes','reuseText'])vm.runInContext(getFn(name),c);
    ok(c.passes(stored)&&!c.passes(original), 'hiding user requests keeps Send messages visible');
    c.reuseText({...NEW,agent:'codex'});
    ok(input.value===original.summary, 'reusing the original request skips every mid-turn delivery');
  }
  finished = true;
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(2); });
// a page function left waiting on a request nobody answers ends the run early: that is a failure too
process.on('exit', () => { if (!finished && !process.exitCode) { console.log('FAIL the run stopped before its last check'); process.exitCode = 1; } });
