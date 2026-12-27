'use strict';
const AK = require('../shared-conversation/agent-key'); // the turn keys the fake CLI records, for the model tool routes
// Token-free check that one message sent to several models is one conversation.
//   node tests/shared-conversation/shared-test.js [path to a live-view.js]
// Starts the given live-view.js as a second instance on port 47843 with fake CLIs (instance.js, fake-cli.js). The instance has its own
// log, state, password folder and working folder under the system temp folder: no model is called, and the real log and state are not touched.
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { startTestServer } = require('./instance');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const PORT = 47843;
const ST = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-shared-')));
const CWD = path.join(ST, 'work'); fs.mkdirSync(CWD);
const base = { host: '127.0.0.1', port: PORT };
const server = startTestServer(FILE, PORT, { env: { ...process.env, SHARED_TEST_DIR: ST }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let serverOut = ''; server.stdout.on('data', d => { serverOut += d; }); server.stderr.on('data', d => { serverOut += d; });
function finish(code) { try { server.kill(); } catch (e) { /* gone */ } setTimeout(() => { try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* still in use: left in the temp folder */ } process.exit(code); }, 800); }
const normp = p => String(p || '').split('\\').join('/').replace(/[/]+$/, '').toLowerCase();
const req = (m, p, b) => new Promise((res, rej) => { const d = b ? JSON.stringify(b) : null; const r = http.request({ ...base, path: p, method: m, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...AK.agentHeadersSync(p, b), ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) } }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { try { res(JSON.parse(s)); } catch (e) { res({ raw: s, status: x.statusCode }); } }); }); r.on('error', rej); if (d) r.write(d); r.end(); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };
const events = []; // every job event the server sends
const listen = () => http.get({ ...base, path: '/api/events' }, res => { let buf = ''; res.on('error', () => { /* the instance is stopped at the end */ }); res.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const part = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (part.match(/^event: (.*)$/m) || [])[1], data = (part.match(/^data: (.*)$/m) || [])[1]; if (ev && data) { try { events.push({ ev, d: JSON.parse(data) }); } catch (e) { /* skip */ } } } }); }).on('error', () => { /* the instance is stopped at the end */ });
const doneOf = id => events.find(x => x.ev === 'job.done' && x.d.jobId === id);
async function waitDone(ids, ms = 20000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (ids.every(doneOf)) return true; await sleep(150); } return false; }
const AG = ['claude', 'codex', 'antigravity'];
async function batch(text, opt = {}) {
  const group = opt.noGroup ? undefined : 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const ids = [];
  for (const a of opt.agents || AG) { const r = await req('POST', '/api/send', { agent: a, text, cwd: CWD, mode: opt.mode || 'readonly', resume: opt.resume !== false, ultracode: a === 'claude' && !!opt.ultra, group, groupAgents: group ? (opt.agents || AG) : undefined, sessionId: opt.sessionId }); if (!r.jobId) { ok(false, 'send ' + a + ': ' + JSON.stringify(r).slice(0, 200)); continue; } ids.push(r.jobId); }
  await waitDone(ids); await sleep(700); // the log is read again a moment later
  return { group, ids };
}
const convs = async () => ((await req('GET', '/api/sessions')).sessions || []).filter(c => normp(c.cwd) === normp(CWD)); // only this run's conversations (the list also holds the apps' own sessions on this PC)
const sorted = a => [...a].sort().join('+');
const fake = o => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(o));
(async () => {
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { up = await new Promise(r => http.get({ ...base, path: '/' }, x => { x.resume(); r(x.statusCode === 200); }).on('error', () => r(false))); if (!up) await sleep(250); }
  if (!up) { console.log('FAIL the test instance did not start:\n' + serverOut.slice(-1500)); return finish(2); }
  const testMeta = await req('GET', '/api/meta');
  if (!testMeta.bins || path.resolve(testMeta.bins.claude) !== path.join(ST, 'bin', 'claude.cjs')) {
    console.log('FAIL port is not serving this test instance'); return finish(2);
  }
  listen(); await sleep(400);
  fake({ delay: { claude: 900, codex: 400, antigravity: 650 } });

  console.log('\n# 1. a batch with nothing to go on with starts one conversation');
  const b1 = await batch('세 모델에 함께 보내는 첫 요청입니다', { ultra: true });
  let list = await convs();
  ok(list.length === 1, 'one conversation in the list (got ' + list.length + ')');
  const c1 = list[0] || { agents: [], members: [], latest: {} };
  ok(sorted(c1.agents) === 'antigravity+claude+codex', 'it holds all three models: ' + sorted(c1.agents));
  ok(c1.members.length === 3 && c1.count === 6, '3 sessions, 6 records: ' + c1.members.length + ' / ' + c1.count);
  ok(!/ultracode/.test(c1.title + ' ' + c1.name), 'title and name are the request itself: ' + JSON.stringify(c1.title) + ' / ' + JSON.stringify(c1.name));
  ok(c1.webchat === true, 'marked as made in this window');
  const starts = events.filter(x => x.ev === 'job.start' && b1.ids.includes(x.d.jobId));
  ok(starts.length === 3 && starts.every(x => x.d.group === b1.group), 'job.start carries the batch token');
  const sess = events.filter(x => x.ev === 'job.session' && b1.ids.includes(x.d.jobId));
  ok(sess.length === 3 && sess.every(x => x.d.root === c1.root), 'job.session tells the page the shared root: ' + sess.map(x => String(x.d.root).slice(0, 8)).join(','));
  ok(b1.ids.every(id => (doneOf(id) || { d: {} }).d.root === c1.root), 'job.done carries the same root');

  console.log('\n# 2. the next batch in the same folder goes on with that conversation');
  const b2 = await batch('두 번째 요청입니다, 이어서');
  list = await convs();
  ok(list.length === 1, 'still one conversation (got ' + list.length + ')');
  const c2 = list[0] || { members: [], latest: {} };
  ok(c2.root === c1.root && c2.members.length === 3 && c2.count === 12, 'same root, same 3 sessions, 12 records: ' + c2.members.length + ' / ' + c2.count);
  ok(b2.ids.every(id => { const s = events.find(x => x.ev === 'job.start' && x.d.jobId === id); return s && s.d.resumeId && s.d.root === c1.root; }), 'each model resumed its own session in it');

  console.log('\n# 3. with "이어서" off a batch starts another conversation');
  await batch('이어서를 끄고 보낸 새 주제입니다', { resume: false });
  list = await convs();
  ok(list.length === 2 && list.every(c => c.agents.length === 3 && c.members.length === 3), 'two conversations, each with three models: ' + list.map(c => c.agents.length + '/' + c.members.length).join(' '));
  const c3 = list.find(c => c.root !== c1.root) || {};

  console.log('\n# 4. a model that fails before it has a session does not break the group');
  fake({ delay: { claude: 300, codex: 400, antigravity: 650 }, fail: ['claude'] });
  const b4 = await batch('한 모델이 바로 실패하는 요청입니다', { resume: false });
  fake({ delay: { claude: 900, codex: 400, antigravity: 650 } });
  list = await convs();
  const c4 = list.find(c => c.root !== c1.root && c.root !== c3.root) || { agents: [], members: [] };
  ok(list.length === 3 && sorted(c4.agents) === 'antigravity+codex' && c4.members.length === 2, 'the other two share one conversation: ' + sorted(c4.agents) + ' / ' + c4.members.length);
  ok((doneOf(b4.ids[0]) || { d: {} }).d.ok === false, 'the failed turn is reported as failed');

  console.log('\n# 5. a note left in a conversation is not a session of the model named on it');
  const noteTo = c1.root; const ownerAgent = (c1.agents.find(a => c1.latest[a] === c1.root)) || 'claude'; const other = AG.find(a => a !== ownerAgent);
  fs.appendFileSync(path.join(ST, 'handoff.jsonl'), JSON.stringify({ ts: new Date().toISOString(), agent: other, role: 'note', session_id: noteTo, cwd: CWD, project: path.basename(CWD), host: 'TEST', summary: '[알림 · 다른 대화의 모델] 시험용 알림' }) + '\n');
  await sleep(900);
  list = await convs();
  const c5 = list.find(c => c.root === c1.root) || { members: [], latest: {} };
  ok(c5.members.length === 3 && new Set(c5.members).size === 3, 'still 3 sessions, none listed twice: ' + c5.members.map(m => m.slice(0, 8)).join(','));
  ok(c5.latest[other] && c5.latest[other] !== noteTo, 'the latest ' + other + ' session is its own, not the note target');
  ok(c5.title !== '(제목 없음)' && c5.count === 13, 'title kept, the note is counted with the conversation: ' + JSON.stringify(c5.title) + ' / ' + c5.count);

  console.log('\n# 6. three separate sends of one request (the old way) are found and put together');
  const b6 = await batch('예전 방식으로 따로 보낸 같은 요청입니다', { noGroup: true, resume: false, ultra: true });
  list = await convs();
  ok(list.length === 6, 'they are three conversations at first (total ' + list.length + ')');
  const found = (await req('GET', '/api/split-sends')).batches || [];
  ok(found.length === 1 && found[0].sessions.length === 3 && found[0].from.length === 2, 'found as one batch of three: ' + JSON.stringify(found.map(f => ({ n: f.sessions.length, text: f.text }))));
  const healed = await req('POST', '/api/split-sends', {});
  list = await convs();
  ok(healed.merged === 2 && list.length === 4, 'merged into one (total ' + list.length + ', merged ' + healed.merged + ')');
  const c6 = list.find(c => found[0] && c.root === found[0].into) || { agents: [], members: [] };
  ok(sorted(c6.agents) === 'antigravity+claude+codex' && c6.members.length === 3 && !/ultracode/.test(c6.title), 'one conversation with three models and a clean title: ' + JSON.stringify(c6.title));
  ok(((await req('GET', '/api/split-sends')).batches || []).length === 0, 'nothing left to put together');

  console.log('\n# 7. taking a session back out, and putting it in again');
  const moved = c6.members.find(m => m !== c6.root);
  let r = await req('POST', '/api/link', { session: moved });
  list = await convs();
  ok(r.changed === true && list.length === 5, 'taken out: ' + list.length + ' conversations');
  r = await req('POST', '/api/link', { session: moved, into: c6.root });
  list = await convs();
  ok(r.changed === true && list.length === 4, 'put back: ' + list.length + ' conversations');
  r = await req('POST', '/api/link', { session: 'no-such-session-id', into: c6.root });
  ok(r.error && list.length === 4, 'an unknown session is refused: ' + JSON.stringify(r).slice(0, 80));

  console.log('\n# 8. "새 대화" forgets the folder\'s last session of every model in a batch');
  let meta = await req('GET', '/api/meta');
  const keys = () => Object.keys(meta.sessions || {}).filter(k => k.endsWith('|' + normp(CWD)));
  ok(keys().length === 3, 'three last sessions remembered for the folder: ' + keys().length);
  await req('POST', '/api/reset', { agent: 'both', agents: ['claude', 'codex'], cwd: CWD });
  meta = await req('GET', '/api/meta');
  ok(keys().length === 1 && /^antigravity\|/.test(keys()[0]), 'two forgotten, one kept: ' + keys().join(' '));
  await batch('잊은 뒤에 보낸 요청입니다');
  list = await convs();
  ok(list.length === 5, 'so the next batch starts a conversation of its own (total ' + list.length + ')');

  console.log('\n# 9. a batch into a selected conversation stays in it');
  await batch('선택한 대화에 함께 보낸 요청입니다', { sessionId: c3.root });
  list = await convs();
  const c9 = list.find(c => c.root === c3.root) || { members: [] };
  ok(list.length === 5 && c9.members.length === 3 && c9.count === 12, 'same conversation, 3 sessions, 12 records: ' + c9.members.length + ' / ' + c9.count);

  console.log('\n# 10. a single send is as before');
  const r10 = await req('POST', '/api/send', { agent: 'codex', text: '한 모델에게만 보낸 요청입니다', cwd: CWD, mode: 'readonly', resume: false });
  await waitDone([r10.jobId]); await sleep(700);
  list = await convs();
  ok(list.length === 6 && list.some(c => c.agents.length === 1 && c.agents[0] === 'codex' && c.members.length === 1), 'one more conversation with one model (total ' + list.length + ')');

  console.log('\n# 11. models that share a conversation can leave each other notes in it');
  const agent = (op, body) => req('POST', '/api/agent/' + op, body);
  // A completed turn's helper key is no longer an agent session.
  const expired = await agent('read', { jobId: b1.ids[1], conversation: c1.root });
  ok(/실행 중인 턴/.test(expired.error), 'the finished Codex turn cannot read with its old key');
  fake({ delay: { codex: 3500 } });
  async function caller(sessionId, mode) {
    const { jobId } = await req('POST', '/api/send', { agent: 'codex', text: '메모 확인', cwd: CWD, mode, sessionId, resume: true });
    if (!jobId || !await AK.agentKeyWait(ST, jobId)) throw Error('missing live helper key');
    return jobId;
  }
  const mine = await caller(c1.root, 'readonly');
  let a = await agent('note', { jobId: mine, conversation: c1.root, message: '같은 대화의 다른 모델에게 남기는 알림' });
  ok(a.ok === true && a.same_conversation === true && a.toId === c1.root, 'a note in its own shared conversation is taken: ' + JSON.stringify(a).slice(0, 120));
  a = await agent('note', { jobId: mine, conversation: c1.members.find(m => m !== c1.root).slice(0, 8), message: '세션 id 앞자리로도 남김' });
  ok(a.ok === true && a.toId === c1.root, 'also when it names a session of the conversation by its first characters');
  await sleep(600);
  a = await agent('read', { jobId: mine, conversation: c1.root, turns: 4 });
  ok(a.me === true && (a.turns || []).some(t => t.role === 'note' && /같은 대화의 다른 모델에게/.test(t.text)), 'the others can read it there');
  a = await agent('send', { jobId: mine, conversation: c1.root, message: '이 대화로 보내기', agent: 'claude' });
  ok(a.error && /읽기 전용/.test(a.error) && !a.jobId, 'a read-only turn may not send at all (as before)');
  a = await agent('note', { jobId: mine, conversation: c3.root, message: '다른 대화에 남기는 알림' });
  ok(a.ok === true && a.toId === c3.root && !a.same_conversation, 'a note to another conversation is as before');
  const safe = await caller(c3.root, 'safe');
  a = await agent('send', { jobId: safe, conversation: c3.root, message: '이 대화로 보내기' });
  ok(a.error && /agent/.test(a.error) && !a.jobId, 'a same-conversation send requires a target model');
  a = await agent('send', { jobId: safe, conversation: c3.root, message: '이 대화로 보내기', agent: 'codex' });
  ok(/자기 자신/.test(a.error) && !a.jobId, 'a turn cannot send to itself');
  const solo = doneOf(r10.jobId).d.sessionId;
  const alone = await caller(solo, 'readonly');
  a = await agent('note', { jobId: alone, conversation: solo, message: '혼자 쓰는 대화에 남기려는 알림' });
  ok(/같은 대화에서는 작업 중인 다른 모델/.test(a.error) && !a.ok && !a.toId, 'a conversation with one model takes no note from itself');
  a = await agent('read', { jobId: alone, conversation: solo, turns: 4 });
  ok(a.me === true && !a.turns.some(t => t.role === 'note' && /혼자 쓰는 대화/.test(t.text)), 'the refused note was not recorded');
  ok(await waitDone([mine, safe, alone]), 'all live helper turns finished');
  list = await convs();
  const c11 = list.find(c => c.root === c1.root) || { members: [], latest: {} };
  ok(c11.members.length === 3 && new Set(c11.members).size === 3 && AG.every(x => c11.latest[x] && c1.members.includes(c11.latest[x])), 'and the notes leave the conversation\'s sessions as they were');

  console.log('\n# 12. the page\'s version is told with the records, so an open page can say when a newer page is being served');
  const e1 = await req('GET', '/api/entries?limit=1'), e2 = await req('GET', '/api/entries?limit=1');
  ok(/^[0-9a-f]{10}$/.test(String(e1.build)) && e1.build === e2.build, 'a ten-character id that stays the same while the page does: ' + e1.build);

  console.log('\n' + (failed ? failed + ' check(s) FAILED' : 'all checks passed'));
  finish(failed ? 1 : 0);
})().catch(e => { console.error('test error: ' + e.stack); finish(2); });
