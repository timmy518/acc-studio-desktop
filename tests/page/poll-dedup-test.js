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
  for (let n = at; n < Math.min(lines.length, at + 60); n++) { const s = lines.slice(at, n + 1).join('\n'); try { new vm.Script('(' + s + ')'); return s; } catch (e) { /* not complete yet */ } }
  throw new Error('function ' + name + ' does not parse');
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
  for (const name of ['entryKey', 'mergeEntries', 'putCard', 'append', 'render', 'poll']) vm.runInContext(getFn(name), c);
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
  finished = true;
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(2); });
// a page function left waiting on a request nobody answers ends the run early: that is a failure too
process.on('exit', () => { if (!finished && !process.exitCode) { console.log('FAIL the run stopped before its last check'); process.exitCode = 1; } });
