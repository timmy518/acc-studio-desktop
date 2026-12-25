'use strict';
const AK = require('../shared-conversation/agent-key'); // the turn keys the fake CLI records, for the model tool routes
// Token-free test of messages between running turns (src/server/agent-messages.js, claude-inbox.js, the /api/agent/send · reply ·
// msg_wait · hook_inbox routes, the Antigravity hook, delegate's quota check and result push, and the user's limits).
//   A. the message queue on its own (order, waits, the end of a turn, Antigravity pickup)
//   B. the Claude inbox line format against a fake session inbox
//   C. a second live-view.js instance on port 47865 with the fake CLIs of tests/shared-conversation: fake Claude turns keep a session
//      inbox like Claude Code's and answer a [질문 #n] through the reply route; a fake Antigravity turn is asked through the real hook;
//      a user's instruction carried by another model and a note reach a running turn, and a note left while a turn ran is in its next
//      turn (2026-12-10: a carried instruction used to start a turn of its own, and was refused inside one's own conversation).
// No model is called and production is not touched.
// Usage: node tests/agent-messages/agent-messages-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn, spawnSync } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.resolve(process.argv[2] || path.join(ROOT, 'src', 'server', 'live-view.js'));
const WRAP = path.join(ROOT, 'tests', 'shared-conversation', 'instance.js');
const { createMessenger } = require(path.join(ROOT, 'src', 'server', 'agent-messages.js'));
const { createClaudeInbox } = require(path.join(ROOT, 'src', 'server', 'claude-inbox.js'));
const PORT = 47865;

let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 20000)) { const hit = await pred(); if (hit) return hit; await sleep(80); } return null; };

// ---------------- A. the queue on its own ----------------
async function partA() {
  const jobs = new Map(); const sent = []; const undeliv = [];
  const job = (id, agent) => { const j = { id, agent, status: 'running' }; jobs.set(id, j); return j; };
  const party = j => ({ jobId: j.id, agent: j.agent, label: j.id, root: 'r-' + j.id });
  let failNext = false;
  const m = createMessenger({
    jobById: id => jobs.get(id) || null, isRunning: j => !!j && j.status === 'running', answerTimeoutMs: 60000,
    deliver: async (j, text, msg) => { if (failNext) { failNext = false; return { ok: false, error: 'boom' }; } sent.push({ to: j.id, text, id: msg.id, kind: msg.kind }); return j.agent === 'antigravity' ? { ok: true, pickup: true, via: 'hook' } : { ok: true, via: 'test' }; },
    onUndeliverable: (msg, reason) => { undeliv.push({ id: msg.id, kind: msg.kind, reason }); return msg.kind === 'question' ? { relayed: true, jobId: 'relay-' + msg.id } : { noted: true }; },
  });
  const a = job('A', 'claude'), b = job('B', 'codex'), g = job('G', 'antigravity');
  const q1 = m.post({ kind: 'question', from: party(a), to: party(b), text: '첫 질문' });
  const q2 = m.post({ kind: 'question', from: party(a), to: party(b), text: '둘째 질문' });
  await sleep(20);
  check('A1 the first question is handed over', sent.length === 1 && sent[0].id === q1.id && /^\[질문 #\d+ · A\] 첫 질문/.test(sent[0].text) && /reply 도구\(id=/.test(sent[0].text), JSON.stringify(sent));
  check('A2 a second question to the same turn waits for the first answer', m.get(q2.id).state === 'queued', m.get(q2.id).state);
  const n1 = m.post({ kind: 'notice', from: party(a), to: party(b), text: '알림 하나' });
  await sleep(20);
  check('A3 a notice goes out while a question is open', m.get(n1.id).state === 'done' && sent.some(s => s.id === n1.id), m.get(n1.id).state);
  const w = m.wait(q1.id, 5000, a.id);
  const r1 = m.reply(b, q1.id, '첫 답');
  const w1 = await w;
  check('A4 the answer reaches the waiting asker', r1.ok && w1.state === 'answered' && w1.answer === '첫 답', JSON.stringify({ r1, w1 }));
  check('A5 nothing extra is sent to an asker that waited', !sent.some(s => s.to === 'A'), JSON.stringify(sent.filter(s => s.to === 'A')));
  await sleep(20);
  check('A6 the next question goes out after the answer', m.get(q2.id).state === 'delivered', m.get(q2.id).state);
  check('A7 reply refuses a question meant for another turn', !!m.reply(a, q2.id, 'x').error, '');
  m.reply(b, q2.id, '둘째 답');
  await sleep(20);
  const ans = sent.find(s => s.to === 'A' && s.kind === 'answer');
  check('A8 with nobody waiting the answer goes into the asker\'s turn', !!ans && /^\[답 #\d+ · B\] 둘째 답/.test(ans.text), JSON.stringify(sent.filter(s => s.to === 'A')));
  // two turns asking each other: the wait comes back as soon as a question reaches the waiting turn
  const q3 = m.post({ kind: 'question', from: party(a), to: party(b), text: 'A가 B에게' });
  const wA = m.wait(q3.id, 5000, a.id);
  await sleep(20);
  m.post({ kind: 'question', from: party(b), to: party(a), text: 'B가 A에게' });
  const wa = await Promise.race([wA, sleep(1500).then(() => ({ state: 'stuck' }))]);
  check('A9 a question to a waiting turn ends its wait (no deadlock)', wa.state === 'incoming' && wa.incoming.length === 1 && wa.incoming[0].text === 'B가 A에게', JSON.stringify(wa));
  // the receiver's turn ends: an open question gets the end of what it said, a queued one becomes a new turn
  const q4 = m.post({ kind: 'question', from: party(a), to: party(b), text: '끝나기 전 질문' }); // queued behind q3
  await sleep(20);
  const w3 = m.wait(q3.id, 5000, 'nobody');
  b.status = 'done'; m.jobEnded(b, '마지막으로 한 말');
  const r3 = await w3;
  check('A10 an open question gets the turn\'s last words when it ends', r3.state === 'ended' && r3.last_answer === '마지막으로 한 말', JSON.stringify(r3));
  check('A11 a question never handed over becomes a new turn', m.get(q4.id).state === 'undeliverable' && undeliv.some(u => u.id === q4.id && u.kind === 'question'), JSON.stringify(undeliv));
  const late = m.post({ kind: 'answer', from: party(a), to: party(b), text: '늦은 답', replyTo: 1 });
  await sleep(20);
  check('A12 a message to a turn that is over becomes a note', m.get(late.id).state === 'undeliverable' && undeliv.some(u => u.id === late.id), JSON.stringify(undeliv));
  // Antigravity: held for its hook, given again until answered
  const qg = m.post({ kind: 'question', from: party(a), to: party(g), text: '제미나이에게' });
  await sleep(20);
  check('A13 a question to Antigravity waits for its hook', m.get(qg.id).state === 'pickup', m.get(qg.id).state);
  const p1 = m.hookPickup(g);
  check('A14 the hook gets the question', /^\[질문 #\d+ · A\] 제미나이에게/.test(p1) && m.get(qg.id).state === 'delivered', p1);
  const p2 = m.hookPickup(g);
  check('A15 an unanswered question is given again at the next call', /아직 reply로 답하지 않은 질문/.test(p2), p2);
  m.reply(g, qg.id, '답했다');
  check('A16 an answered question is not given again', m.hookPickup(g) === '', '');
  // a delivery that fails
  await sleep(30); // let the answer above go out first: it would take the failure meant for the next delivery
  const c = job('C', 'claude'), d = job('D', 'claude'); failNext = true; // D: an asker with no open question of its own
  const qf = m.post({ kind: 'question', from: party(d), to: party(c), text: '실패할 질문' });
  const wf = await m.wait(qf.id, 2000, d.id);
  check('A17 a failed delivery becomes a new turn and the waiting asker is told', wf.state === 'undeliverable' && wf.jobId === 'relay-' + qf.id, JSON.stringify(wf));
  // a user's instruction another model carries: framed as the user's own, and it waits for a reply the way a question does
  await sleep(30);
  const e = job('E', 'claude'), f = job('F', 'codex');
  const in1 = m.post({ kind: 'instruction', from: party(f), to: party(e), text: '앞으로 그림에 번호를 그리지 마' });
  const q5 = m.post({ kind: 'question', from: party(f), to: party(e), text: '다음 질문' });
  await sleep(20);
  const sIn = sent.find(s => s.id === in1.id);
  check('A18 a carried user instruction goes out as [사용자 지시 #n], to be followed as the user\'s', !!sIn && /^\[사용자 지시 #\d+ · F\] 앞으로 그림에 번호를 그리지 마/.test(sIn.text) && /사용자의 지시로 따르라/.test(sIn.text) && /reply 도구\(id=/.test(sIn.text), JSON.stringify(sIn));
  check('A19 a question behind an open instruction waits for its reply', m.get(q5.id).state === 'queued', m.get(q5.id).state);
  const wi = m.wait(in1.id, 5000, f.id);
  const ri = m.reply(e, in1.id, '받았습니다');
  const wr = await wi;
  check('A20 reply answers an instruction and the waiting sender gets it', ri.ok && wr.state === 'answered' && wr.answer === '받았습니다', JSON.stringify({ ri, wr }));
  await sleep(20);
  check('A21 the next question goes out once the instruction was answered', m.get(q5.id).state === 'delivered', m.get(q5.id).state);
  const in2 = m.post({ kind: 'instruction', from: party(f), to: party(e), text: '두 번째 지시' });
  m.reply(e, q5.id, '질문 답');
  await sleep(20);
  m.reply(e, in2.id, '두 번째도 받았습니다');
  await sleep(20);
  const ansIn = sent.find(s => s.to === 'F' && s.kind === 'answer' && s.text.includes('두 번째도 받았습니다'));
  check('A22 with nobody waiting the reply reaches the sender\'s turn as the answer to that instruction', !!ansIn && /전한 사용자 지시 #\d+에 대한 답이다/.test(ansIn.text), JSON.stringify(ansIn));
}

// ---------------- B. the Claude inbox line format ----------------
async function partB() {
  const dir = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-inbox-')));
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\LOCAL\\agentchat-test-${process.pid}` : path.join(dir, 's.sock');
  const lines = [];
  const srv = net.createServer(s => { let buf = ''; s.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); } }); s.on('error', () => {}); });
  await new Promise(r => srv.listen(pipe, r));
  fs.writeFileSync(path.join(dir, '4242.json'), JSON.stringify({ pid: 4242, sessionId: 'sess-1', messagingSocketPath: pipe }));
  fs.writeFileSync(path.join(dir, '4242.abc.key'), JSON.stringify({ peerToken: 'tok-1' }));
  const inbox = createClaudeInbox({ sessionsDir: dir });
  const r = await inbox.post(4242, 'sess-1', '[질문 #1 · 시험] 안녕?');
  await sleep(100);
  let a = null, u = null; try { a = JSON.parse(lines[0]); u = JSON.parse(lines[1]); } catch (e) { /* checked below */ }
  check('B1 the inbox gets the auth line first, with the peer token', r.ok && a && a.type === 'auth' && a.token === 'tok-1', JSON.stringify({ r, lines }));
  check('B2 then one user message line', u && u.type === 'user' && u.message && u.message.role === 'user' && u.message.content === '[질문 #1 · 시험] 안녕?', JSON.stringify(lines));
  const wrong = await inbox.post(4242, 'sess-OTHER', 'x');
  check('B3 a registration of another session is not written to', !wrong.ok && /다르다/.test(wrong.error), JSON.stringify(wrong));
  const none = await inbox.post(999999, '', 'x');
  check('B4 no registration, no write', !none.ok, JSON.stringify(none));
  srv.close();
}

// ---------------- C. a window instance ----------------
const ST = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-msg-')));
const SESS = path.join(ST, 'sessions');
const W = name => { const d = path.join(ST, name); fs.mkdirSync(d, { recursive: true }); return d; };
const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(cfg));
const call = (method, pth, body, timeout = 20000) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...AK.agentHeadersSync(pth, body), ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j, text: s }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const agent = (op, body, timeout) => call('POST', '/api/agent/' + op, body, timeout).then(r => r.json || {});
const inboxLines = () => { try { return fs.readFileSync(path.join(ST, 'fake-inbox.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
const logLines = () => { try { return fs.readFileSync(path.join(ST, 'handoff.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
const promptLines = () => { try { return fs.readFileSync(path.join(ST, 'fake-prompts.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
const jobState = id => call('GET', '/api/job?id=' + encodeURIComponent(id)).then(r => (r.json || {}).status);
async function firstTurn(who, cwd) { // a short turn that puts the conversation into the log, so the models can name it
  const r = await call('POST', '/api/send', { agent: who, cwd, mode: 'safe', text: `${who} 첫 턴`, resume: false });
  const id = r.json && r.json.jobId;
  await until(async () => (await jobState(id)) === 'done', 20000);
  const e = await until(() => logLines().reverse().find(x => x.cwd === cwd && x.agent === who), 10000);
  return e ? e.session_id : null;
}
async function longTurn(who, cwd, sid, mode) {
  const r = await call('POST', '/api/send', { agent: who, cwd, mode: mode || 'safe', text: `${who} 긴 작업`, sessionId: sid });
  const id = r.json && r.json.jobId;
  await until(async () => (await jobState(id)) === 'running', 15000);
  return id;
}

async function partC() {
  if ((await call('GET', '/api/meta')).status !== 0) { check('C0 port is free', false, `port ${PORT} is in use`); return; }
  const future = new Date(Date.now() + 3 * 864e5).toISOString();
  fs.mkdirSync(path.join(ST, 'state'), { recursive: true });
  fs.writeFileSync(path.join(ST, 'state', 'usage-limits.json'), JSON.stringify({
    claude: { at: new Date().toISOString(), windows: { seven_day: { pct: 60, resetsAt: future }, five_hour: { pct: 10, resetsAt: future } } },
    codex: { at: new Date().toISOString(), windows: { seven_day: { pct: 100, resetsAt: future } } },
  }));
  fake({ args: true });
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST, CLAUDE_SESSIONS_DIR: SESS }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  const up = await until(() => new RegExp(':' + PORT).test(log), 20000);
  if (!up) { check('C0 the test instance starts', false, log.slice(-600)); try { server.kill(); } catch (e) { /* gone */ } return; }
  try {
    const dA = W('a'), dB = W('b'), dG = W('g');
    const sidA = await firstTurn('claude', dA), sidB = await firstTurn('claude', dB);
    fake({ args: true, delay: { antigravity: 300 } });
    const sidG = await firstTurn('antigravity', dG);
    check('C1 three conversations exist', !!(sidA && sidB && sidG), JSON.stringify({ sidA, sidB, sidG }));
    const argsOf = id => { try { return fs.readFileSync(path.join(ST, 'fake-args.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(x => x.job === id).map(x => x.args).pop() || []; } catch (e) { return []; } };

    // ---- a question into a running Claude turn, answered through reply ----
    fake({ args: true, inbox: { claude: 9000 }, inboxReply: true, delay: { antigravity: 9000 } });
    const A = await longTurn('claude', dA, sidA), B = await longTurn('claude', dB, sidB);
    await until(() => fs.existsSync(SESS) && fs.readdirSync(SESS).filter(f => f.endsWith('.json')).length >= 2, 10000);
    const aArgs = argsOf(A);
    check('C2 a window Claude turn accepts messages without a person to approve them', aArgs.includes('--settings') && /crossSessionInbound/.test(aArgs[aArgs.indexOf('--settings') + 1] || ''), JSON.stringify(aArgs).slice(0, 300));
    const s1 = await agent('send', { jobId: B, conversation: sidA, message: '지금 어디까지 했어?' });
    check('C3 send to a working model goes into its running turn', s1.ok && s1.into_running_turn === true && s1.messageId > 0 && s1.agent === 'claude', JSON.stringify(s1));
    const w1 = await agent('msg_wait', { jobId: B, id: s1.messageId, timeout_sec: 10 }, 15000);
    check('C4 the answer comes back through reply to the waiting call', w1.state === 'answered' && w1.answer === `가짜 Claude의 답 #${s1.messageId}`, JSON.stringify(w1));
    const got = inboxLines().find(x => x.job === A && /^\[질문 #/.test(x.text));
    check('C5 the receiving turn got the question in its session inbox (authed, as a user line)', !!got && got.authed && got.role === 'user' && /reply 도구/.test(got.text), JSON.stringify(inboxLines()).slice(0, 400));
    // without waiting: the answer goes into the asker's own running turn
    const s2 = await agent('send', { jobId: B, conversation: sidA, message: '하나 더' });
    const back = await until(() => inboxLines().find(x => x.job === B && x.text.startsWith(`[답 #${s2.messageId} ·`)), 8000);
    check('C6 with nobody waiting the answer arrives in the asker\'s running turn', !!back, JSON.stringify(inboxLines().filter(x => x.job === B)));
    // one question at a time
    fake({ args: true, inbox: { claude: 9000 }, inboxReply: true, inboxReplyDelay: 1200, delay: { antigravity: 9000 } });
    // Both initial inbox turns expire together. Ask with a live key in the next exchange.
    const A2 = await longTurn('claude', dA, sidA), B2 = await longTurn('claude', dB, sidB);
    await sleep(300);
    const q3 = await agent('send', { jobId: B2, conversation: sidA, agent: 'claude', message: '셋째' });
    const q4 = await agent('send', { jobId: B2, conversation: sidA, agent: 'claude', message: '넷째' });
    const both = await until(() => { const l = inboxLines(); const x = l.findIndex(e => e.text.startsWith(`[질문 #${q3.messageId} `)), y = l.findIndex(e => e.text.startsWith(`[질문 #${q4.messageId} `)); return x >= 0 && y >= 0 ? { x, y } : null; }, 12000);
    const answered3 = await agent('msg_wait', { jobId: B2, id: q3.messageId, timeout_sec: 1 }, 5000);
    check('C7 questions to one turn go one at a time, in order', !!A2 && !!both && both.x < both.y, JSON.stringify({ both, q3, q4 }));
    check('C8 the second question went out only after the first was answered', !!both && answered3.state === 'answered', JSON.stringify(answered3));

    // ---- the models list shows who is working and what is left ----
    const lc = await agent('conversations', { jobId: B2 });
    const mc = (lc.models || []).find(x => x.agent === 'claude'), mx = (lc.models || []).find(x => x.agent === 'codex');
    check('C9 list_conversations shows the models: working turns and the 5-hour and weekly windows', !!mc && mc.working >= 1 && mc.left.seven_day === '40%' && mc.left.five_hour === '90%', JSON.stringify(lc.models));
    check('C10 a model with no weekly quota left shows as not available', !!mx && mx.available === false, JSON.stringify(mx));

    // ---- delegate: quota check, result into the running turn ----
    const d1 = await agent('delegate', { jobId: A2, agent: 'codex', instruction: '아무 일', wait: false });
    check('C11 delegate refuses a model whose weekly window is used up', !!d1.error && /구독 한도가 남지 않았다/.test(d1.error) && /seven_day/.test(d1.error), JSON.stringify(d1));
    fake({ args: true, inbox: { claude: 9000 }, inboxReply: true, delay: { antigravity: 300 } });
    const d2 = await agent('delegate', { jobId: A2, agent: 'antigravity', instruction: '짧은 일', wait: false });
    check('C12 delegate with wait=false comes back at once', d2.ok && !!d2.childJobId, JSON.stringify(d2));
    const res = await until(() => inboxLines().find(x => x.job === A2 && x.text.startsWith('[위임 결과 ·')), 10000);
    check('C13 the delegated result arrives in the delegating turn when it is done', !!res && /delegate_status\(child_job_id=/.test(res.text), JSON.stringify(inboxLines().filter(x => x.job === A2)).slice(0, 400));

    // ---- Antigravity: asked through its PreInvocation hook ----
    fake({ args: true, inbox: { claude: 12000 }, inboxReply: true, delay: { antigravity: 12000 } });
    const G = await longTurn('antigravity', dG, sidG);
    const B3 = await longTurn('claude', dB, sidB); // an asker whose turn outlasts this part
    const qg = await agent('send', { jobId: B3, conversation: sidG, message: '제미나이, 확인해 줘' });
    check('C14 send to a working Antigravity turn is held for its hook', qg.ok && qg.into_running_turn && qg.agent === 'antigravity', JSON.stringify(qg));
    const hook = n => { const r = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'handoff-agy.js'), 'pre-invocation'], { input: JSON.stringify({ invocationNum: n, conversationId: sidG }), env: { ...process.env, AGENT_CHAT_PORT: String(PORT), AGENT_CHAT_JOB: G, AGENT_CHAT_KEY: AK.agentKeySync(G), AGENTS_HANDOFF_DIR: path.join(ST, 'agy-hook-log') }, encoding: 'utf8', timeout: 10000, windowsHide: true }); try { return JSON.parse(r.stdout || '{}'); } catch (e) { return { raw: r.stdout, err: r.stderr }; } };
    const h1 = hook(2);
    const t1 = h1.injectSteps && h1.injectSteps[0] && h1.injectSteps[0].ephemeralMessage || '';
    check('C15 the hook hands the question to the model before its next call', t1.startsWith(`[질문 #${qg.messageId} ·`), JSON.stringify(h1));
    const h2 = hook(3), t2 = h2.injectSteps && h2.injectSteps[0] && h2.injectSteps[0].ephemeralMessage || '';
    check('C16 until answered it is given again at each call', /아직 reply로 답하지 않은 질문/.test(t2), JSON.stringify(h2));
    const rg = await agent('reply', { jobId: G, id: qg.messageId, message: '제미나이의 답' });
    check('C17 reply from the Antigravity turn is taken', rg.ok === true, JSON.stringify(rg));
    const backG = await until(() => inboxLines().find(x => x.job === B3 && x.text.startsWith(`[답 #${qg.messageId} ·`) && /제미나이의 답/.test(x.text)), 8000);
    check('C18 its answer arrives in the asker\'s running turn', !!backG, JSON.stringify(inboxLines().filter(x => x.job === B3)).slice(0, 400));
    const h3 = hook(4);
    check('C19 an answered question is not given again', !h3.injectSteps, JSON.stringify(h3));
    const h0 = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'handoff-agy.js'), 'pre-invocation'], { input: JSON.stringify({ invocationNum: 5, conversationId: 'x' }), env: { ...process.env, AGENT_CHAT_PORT: '', AGENT_CHAT_JOB: '', AGENTS_HANDOFF_DIR: path.join(ST, 'agy-hook-log') }, encoding: 'utf8', timeout: 10000, windowsHide: true });
    check('C20 outside the window the hook stays silent past the first call', (h0.stdout || '').trim() === '{}', h0.stdout);

    // ---- the user's limits: none by default, set and cleared in settings ----
    const m0 = await call('GET', '/api/meta');
    check('C21 no limits are set by default', !(m0.json && m0.json.settings && m0.json.settings.agentLimits), JSON.stringify(m0.json && m0.json.settings && m0.json.settings.agentLimits));
    await call('POST', '/api/setting', { agentLimits: { perTurn: 1, reserveWeek: 50 } });
    const fresh = await longTurn('antigravity', dG, sidG);
    const p1 = await agent('send', { jobId: fresh, conversation: sidA, message: '한 번' });
    const p2 = await agent('send', { jobId: fresh, conversation: sidA, message: '두 번' });
    check('C22 the per-turn limit the user set is kept', !p1.error && !!p2.error && /사용자가 정한 1번/.test(p2.error), JSON.stringify({ p1, p2 }));
    await call('POST', '/api/setting', { agentLimits: { perTurn: '' } });
    const d3 = await agent('delegate', { jobId: fresh, agent: 'claude', instruction: '아무 일', wait: false });
    check('C23 delegate keeps the weekly share the user keeps back (40% left, 50% kept)', !!d3.error && /남겨 두라고 한/.test(d3.error), JSON.stringify(d3));
    await call('POST', '/api/setting', { agentLimits: { reserveWeek: '' } });
    const m1 = await call('GET', '/api/meta');
    check('C24 clearing every box leaves no limits', !(m1.json && m1.json.settings && m1.json.settings.agentLimits), JSON.stringify(m1.json && m1.json.settings && m1.json.settings.agentLimits));
    await call('POST', '/api/setting', { agentLimits: { depth: 3 } });
    const m2 = await call('GET', '/api/meta');
    check('C25 a chain limit can be set', m2.json && m2.json.settings && m2.json.settings.agentLimits && m2.json.settings.agentLimits.depth === 3, JSON.stringify(m2.json && m2.json.settings));
    const own = await agent('send', { jobId: fresh, conversation: sidG, agent: 'codex', message: 'x' });
    check('C26 asking a model of one\'s own conversation that is not working says what to use instead', !!own.error && /작업 중이 아니다/.test(own.error), JSON.stringify(own));

    // ---- the user's instruction carried to a working model, and notes (2026-12-10) ----
    await call('POST', '/api/setting', { agentLimits: { depth: '' } });
    const lk = await call('POST', '/api/link', { session: sidG, into: sidA }); // conversation A now has Claude and Antigravity
    check('C27 two models can share conversation A', lk.json && lk.json.ok === true, JSON.stringify(lk.json));
    fake({ args: true, prompts: true, inbox: { claude: 7000 }, inboxReply: true, delay: { antigravity: 30000 } });
    const G5 = await longTurn('antigravity', dG, sidG);
    const A5 = await longTurn('claude', dA, sidA);
    const B5 = await longTurn('claude', dB, sidB);
    await sleep(400);
    const u1 = await agent('send', { jobId: B5, conversation: sidA, agent: 'claude', as_user_instruction: true, message: '앞으로 그림에 번호를 그리지 마' });
    check('C28 a user\'s instruction for a working model goes into its running turn (no new turn)', u1.ok && u1.into_running_turn === true && u1.as_user_instruction === true && !u1.jobId, JSON.stringify(u1));
    const gotU = await until(() => inboxLines().find(x => x.job === A5 && x.text.startsWith(`[사용자 지시 #${u1.messageId} ·`)), 8000);
    check('C29 the working turn gets it as [사용자 지시 #n], told to follow it as the user\'s', !!gotU && /사용자의 지시로 따르라/.test(gotU.text), JSON.stringify(inboxLines().filter(x => x.job === A5)).slice(0, 400));
    const wu = await agent('msg_wait', { jobId: B5, id: u1.messageId, timeout_sec: 10 }, 15000);
    check('C30 its reply comes back to the sender', wu.state === 'answered' && wu.answer === `가짜 Claude의 답 #${u1.messageId}`, JSON.stringify(wu));
    const u2 = await agent('send', { jobId: G5, conversation: sidA, agent: 'claude', as_user_instruction: true, message: '같은 대화의 Claude에게 전할 지시' });
    check('C31 the same for another model of one\'s own conversation (it used to say "not working" while that model worked)', u2.ok && u2.into_running_turn === true && u2.agent === 'claude', JSON.stringify(u2));
    const n1 = await agent('note', { jobId: G5, conversation: sidA, message: '이 파일은 건드리지 마' });
    const gotN = await until(() => inboxLines().find(x => x.job === A5 && x.text.startsWith('[알림 ·') && x.text.includes('이 파일은 건드리지 마')), 8000);
    check('C32 a note reaches a model working in that conversation at once as [알림]', n1.ok && JSON.stringify(n1.delivered_live) === '["Claude"]' && !!gotN, JSON.stringify({ n1, gotN: !!gotN }));
    await until(async () => (await jobState(A5)) === 'done', 15000);
    const u3 = await agent('send', { jobId: G5, conversation: sidA, agent: 'claude', as_user_instruction: true, message: '쉬고 있는 Claude에게 전할 지시' });
    check('C33 a user\'s instruction for an idle model of one\'s own conversation starts that model\'s turn', u3.ok && !!u3.jobId && u3.agent === 'claude', JSON.stringify(u3));
    const pr = await until(() => promptLines().find(x => x.job === u3.jobId), 10000);
    check('C34 that turn is told to follow it as the user\'s instruction', !!pr && pr.prompt.includes('[사용자 지시 전달]') && pr.prompt.includes('쉬고 있는 Claude에게 전할 지시'), (pr && pr.prompt || '').slice(0, 400));
    check('C35 and is shown the note left while its last turn ran', !!pr && pr.prompt.includes('[그 사이 이 대화에서 오간 내용]') && pr.prompt.includes('이 파일은 건드리지 마') && pr.prompt.includes('지난 턴이 시작된 뒤'), (pr && pr.prompt || '').slice(0, 900));
    const self = await agent('send', { jobId: G5, conversation: sidA, agent: 'antigravity', message: 'x' });
    check('C36 sending to oneself inside one\'s own conversation is refused', !!self.error && /자기 자신/.test(self.error), JSON.stringify(self));

    // Exercise both HTTP paths with a real prompt formatter, not just a stub passed to the module.
    fake({ prompts: true, delay: { codex: 100 } });
    const target = await firstTurn('codex', W('quote-target'));
    const mark = 'quote-from-linked-session';
    const source = await agent('note', { jobId: G5, conversation: sidA, message: mark });
    check('C37 a source record and a separate target are ready', !!source.ok && !!target && target !== sidA);
    const quoted = await agent('send', { jobId: G5, conversation: target, message: 'agent-quote', include_recent_turns: 3 });
    const toolPrompt = quoted.jobId && await until(() => promptLines().find(x => x.job === quoted.jobId), 10000);
    check('C38 a send to an idle model quotes recent records from the linked conversation', !!toolPrompt && toolPrompt.prompt.includes(mark) && toolPrompt.prompt.includes('agent-quote'), JSON.stringify(quoted));
    if (quoted.jobId) await until(async () => (await jobState(quoted.jobId)) === 'done', 10000);
    const forwarded = await call('POST', '/api/relay', { fromRoot: sidA, toRoot: target, text: 'window-quote', quoteTurns: 3 });
    const sentId = forwarded.json?.jobId;
    const windowPrompt = sentId && await until(() => promptLines().find(x => x.job === sentId), 10000);
    check('C39 forwarding recent records from the window reaches the recipient prompt', !!windowPrompt && windowPrompt.prompt.includes(mark) && windowPrompt.prompt.includes('window-quote'), String(forwarded.status));
    if (sentId) await until(async () => (await jobState(sentId)) === 'done', 10000);
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
  }
}

(async () => {
  try { await partA(); } catch (e) { check('A threw', false, e.stack); }
  try { await partB(); } catch (e) { check('B threw', false, e.stack); }
  try { await partC(); } catch (e) { check('C threw', false, e.stack); }
  console.log(out.join('\n'));
  console.log(failed ? `${failed} FAILED` : `all ${out.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 200);
})();
