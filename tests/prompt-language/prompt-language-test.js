'use strict';
// Token-free test of the language of what the window writes for the models (since 1.6.1). The window writes its notices for the models
// (the window tools notice, a delegated task, a note's head, the automatic review, the messages between running turns, the attached
// files list …) in its own language, because the user sees them in request cards, notes and "Context forwarded to the model"; and every
// place that reads such a mark back knows both languages, since a record keeps the language it was written in.
//   A. agent-messages.js and the attachment list reader on their own, in both languages
//   B. the page functions that read marks (chat.html sender, userText, sendKey; versions.html reqText) with records of both languages
//   C. a live-view.js instance on port 47897 with the fake CLIs of tests/shared-conversation, in English: the prompt a turn gets, the
//      automatic review's prompt and the default review prompt the page shows are English; after a switch to Korean a session that got
//      the English window tools notice gets the Korean one again
// No model is called and production is not touched.
// Usage: node tests/prompt-language/prompt-language-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), vm = require('node:vm');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.resolve(process.argv[2] || path.join(ROOT, 'src', 'server', 'live-view.js'));
const { startTestServer } = require(path.join(ROOT, 'tests', 'shared-conversation', 'instance.js'));
const PORT = 47897;
const END = '<<<HANDOFF_CONTEXT_END>>>';
const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/;

let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + String(detail).slice(0, 600)}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (pred, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const hit = await pred(); if (hit) return hit; await sleep(100); } return null; };

// ---------------- A. modules ----------------
function partA() {
  const i18n = require(path.join(ROOT, 'src', 'server', 'i18n.js'));
  const { createMessenger } = require(path.join(ROOT, 'src', 'server', 'agent-messages.js'));
  const { attachmentPaths } = require(path.join(ROOT, 'src', 'server', 'conversation-delete.js'));
  const m = createMessenger({ jobById: () => null, isRunning: () => false, deliver: async () => ({ ok: true }) });
  const msg = kind => ({ kind, id: 7, replyTo: 3, from: { label: 'Claude in \'Cart\'' }, text: 'hello', meta: { childJobId: 'j9' } });
  const keep = i18n.chosen();
  try {
    i18n.setLang('en');
    const en = Object.fromEntries(['question', 'instruction', 'answer', 'result', 'notice'].map(k => [k, m.format(msg(k))]));
    check('A1 English messages between turns', /^\[Question #7 · Claude in 'Cart'\] hello\n\(A question from another model/.test(en.question) && /^\[User instruction relayed #7 · Claude in 'Cart'\] hello/.test(en.instruction) && /^\[Answer #3 · /.test(en.answer) && /^\[Delegation result · .*delegate_status\(child_job_id=j9\)/s.test(en.result) && /^\[AI note #7 · Claude in 'Cart'\] hello\n\(For reference only\./.test(en.notice), JSON.stringify(en));
    check('A2 no Korean in them', !Object.values(en).some(t => HANGUL.test(t)), JSON.stringify(en));
    i18n.setLang('ko');
    const ko = m.format(msg('question'));
    check('A2b numbered AI notes in Korean use a separate heading', /^\[AI 메모 #7 · Claude in 'Cart'\] hello\n\(다른 모델의 참고용 메모다\./.test(m.format(msg('notice'))), m.format(msg('notice')));
    check('A3 a Korean window keeps the Korean messages', /^\[질문 #7 · Claude in 'Cart'\] hello\n\(사용자가 아니라 다른 모델이 보낸 질문이다/.test(ko), ko);
  } finally { i18n.setLang(keep); }
  const both = attachmentPaths('요청\n\n[첨부 파일]\n- C:\\a\\one.png (image/png)\n(위 파일을 읽어 참고하라.)\n\n[Attached files]\n- C:\\a\\two.csv (text/csv)\n- C:\\a\\three.txt\n(Read the files above for reference.)');
  check('A4 the attachment list is read in both languages', JSON.stringify(both) === JSON.stringify(['C:\\a\\one.png', 'C:\\a\\two.csv', 'C:\\a\\three.txt']), JSON.stringify(both));
}

// ---------------- B. the page functions ----------------
function grab(src, name) { // a one-line function of a page script: `function name(...){...}` up to the end of its line
  const i = src.indexOf(`function ${name}(`); if (i < 0) throw Error('no function ' + name);
  return src.slice(i, src.indexOf('\n', i));
}
function partB() {
  const T = (s, ...v) => String(s).replace(/\{(\d+)\}/g, (x, i) => (v[i] !== undefined ? v[i] : x));
  const chat = fs.readFileSync(path.join(ROOT, 'web', 'chat.html'), 'utf8').replace(/\r\n/g, '\n');
  const sharedUI = fs.readFileSync(path.join(ROOT, 'web', 'chat-ui.js'), 'utf8');
  const cx = vm.createContext({ T });
  vm.runInContext([grab(chat, 'userText'), grab(chat, 'sendKey'), sharedUI.slice(sharedUI.indexOf('function legacySource('),sharedUI.indexOf('// End of shared prompt labels.')), chat.slice(chat.indexOf('function inputKey('),chat.indexOf('// several notes in a row'))].join('\n'), cx);
  const sender = s => vm.runInContext(`sender({summary:${JSON.stringify(s)}})`, cx), sendKey = s => vm.runInContext(`sendKey(${JSON.stringify(s)})`, cx);
  check('B1 who sent a request: both languages', sender('[위임] a') === 'AI 위임' && sender('[Delegated task] a') === 'AI 위임'
    && sender('[Sent by a model of another conversation: x] y') === 'AI 메시지' && sender('[다른 대화의 모델이 보냄: x] y') === 'AI 메시지'
    && sender('[Auto review] x') === '자동 검토' && sender('[자동 검토] x') === '자동 검토' && sender('[Debate 1/4] Topic: x') === '토론' && sender('[토론 모드 1/4] 주제: x') === '토론'
    && sender('Please fix it') === '사용자', [sender('[Delegated task] a'), sender('[Auto review] x'), sender('[Debate 1/4] Topic: x')].join(' | '));
  check('B1a both forms from the incident are AI assignments', sender('[위임 작업 · Codex가 맡김] ...') === 'AI 위임' &&
    sender('[Delegated task · Codex] ...') === 'AI 위임' && sender('[사용자 지시 전달 · test]') === 'AI 메시지');
  const {legacySource} = require(path.join(ROOT,'src','server','prompts.js'));
  check('B1a2 previously delivered AI results are messages, never direct instructions or new assignments',
    ['[위임 결과 · Codex] ok','[Delegation result · Codex] ok','[사용자 지시 #3 · Claude] ok','[User instruction #3 · Claude] ok']
      .every(text => sender(text) === 'AI 메시지' && legacySource(text) === 'peer'));
  const direct = {summary:'[위임] hello',promptSource:{kind:'user'}};
  const delegated = {summary:direct.summary,promptSource:{kind:'delegate',agent:'codex',number:4}};
  check('B1b stored identity wins and prevents false grouping', cx.sender(direct) === '사용자' &&
    cx.sender(delegated) === 'AI 위임 · Codex #4' && cx.inputKey(direct) !== cx.inputKey(delegated));
  check('B1c version details use the stored sender or a legacy parent job', cx.sender({workflow:{promptSource:delegated.promptSource}}) === 'AI 위임 · Codex #4' &&
    cx.sender({parentJob:'lead',request:'user'}) === 'AI 위임' && cx.sender({workflow:{promptSource:direct.promptSource},request:'[위임] hi'}) === '사용자');
  const ul = 'ultracode — this request may use multi-agent workflows (the Workflow tool) (a setting the user turned on).\nFix it';
  check('B2 the ultracode line and the attached-files note leave the request key in both languages',
    sendKey(ul) === 'Fix it' && sendKey('ultracode — 이 요청에는 다중 에이전트 워크플로(Workflow 도구) 사용을 허용한다(사용자가 켠 설정).\n고쳐 줘') === '고쳐 줘'
    && sendKey('Look\n\n[Attached files]\n- C:\\a.png\n(Read the files above for reference. Images show when you open them with the Read tool.)') === sendKey('Look\n\n[Attached files]\n- C:\\a.png'), sendKey(ul));
  const ver = fs.readFileSync(path.join(ROOT, 'web', 'versions.html'), 'utf8').replace(/\r\n/g, '\n');
  const i = ver.indexOf('const HANDOFF_END='), j = ver.indexOf('\n}\n', ver.indexOf('function reqText(', i));
  const vx = vm.createContext({ T });
  vm.runInContext(ver.slice(i, j + 2), vx);
  const reqText = s => vm.runInContext(`reqText(${JSON.stringify(s)})`, vx);
  const en = reqText(`[Delegated task · from Claude in 'Fix the cart'] Below is a sub-task …\n${END}\n[Delegated task] Review src/cart.js\n\nIf you must check something …`);
  const ko = reqText(`[위임 작업 · '장바구니'의 Claude가 맡김] 아래는 …\n${END}\n[위임] src/cart.js를 검토해\n\n일하다 꼭 …`);
  check('B3 the work record names who handed a task over, for records of both languages', en === 'Claude가 맡긴 일 · Review src/cart.js' && ko === 'Claude가 맡긴 일 · src/cart.js를 검토해', `${en} | ${ko}`);
}

// ---------------- C. the server in English ----------------
function req(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { 'X-Agent-Chat': '1', ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      let s = ''; res.on('data', d => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject); r.setTimeout(15000, () => r.destroy(new Error('timeout')));
    r.end(data || undefined);
  });
}
async function partC() {
  const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-promptlang-'));
  fs.mkdirSync(path.join(ST, 'work'), { recursive: true });
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ prompts: true, delay: { claude: 300, codex: 300 } }));
  const server = startTestServer(FILE, PORT, { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST, AGENTCHAT_LANG: 'en' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; server.stdout.on('data', c => { log += c; }); server.stderr.on('data', c => { log += c; });
  const prompts = () => { try { return fs.readFileSync(path.join(ST, 'fake-prompts.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
  const promptOf = id => until(() => prompts().find(p => p.job === id), 15000);
  const done = id => until(async () => { const r = await req('GET', '/api/job?id=' + encodeURIComponent(id)); return r.json && r.json.status === 'done' ? r.json : null; }, 20000);
  const send = async (agent, text, extra = {}) => { const r = await req('POST', '/api/send', { agent, text, cwd: path.join(ST, 'work'), mode: 'safe', ...extra }); if (!r.json || !r.json.jobId) throw Error('send failed: ' + JSON.stringify(r.json)); return r.json.jobId; };
  try {
    const up = await until(async () => { try { const r = await req('GET', '/api/meta'); return r.status === 200 ? r.json : null; } catch (e) { return null; } }, 20000);
    if (!up) { check('C0 the English test instance starts', false, log.slice(-800)); return; }
    check('C1 the default review prompt the review panel shows is English', /^Review the answer below that \{who\} just gave\..*Answer in English\.$/.test(up.reviewDefault || '') && !HANGUL.test(up.reviewDefault), up.reviewDefault);
    // a new Claude session: the window's head and the window tools notice in English
    const a = await send('claude', 'Say hello', { resume: false });
    const pa = await promptOf(a); const ja = await done(a);
    const headA = pa ? pa.prompt.slice(0, Math.max(0, pa.prompt.lastIndexOf(END))) : '';
    check('C2 a new session\'s prompt starts with the English window notes and window tools notice', /^\[Notes from this window and standing instructions\]\n/.test(headA) && headA.includes('[Window tools] Find conversations'), headA.slice(0, 300));
    check('C3 nothing Korean in what the window put before the request', !!headA && !HANGUL.test(headA), (headA.match(/.{0,40}[\uAC00-\uD7AF].{0,40}/) || [''])[0]);
    // an automatic review of a Codex answer: the review turn's prompt in English
    const c1 = await send('codex', 'Write a test plan', { resume: false });
    const jc1 = await done(c1);
    await req('POST', '/api/review', { root: jc1 && jc1.root, mode: 'claude', perm: 'readonly' });
    const before = prompts().length;
    const c2 = await send('codex', 'Add an edge case', { sessionId: jc1 && jc1.root });
    await done(c2);
    const rv = await until(() => prompts().slice(before).find(p => p.who === 'claude' && p.prompt.includes('Auto review')), 20000);
    const tail = rv ? rv.prompt.slice(rv.prompt.lastIndexOf(END) + END.length).trim() : '';
    check('C4 the automatic review asks in English', /^\[Auto review\] Review the answer below that Codex\(GPT\) just gave\./.test(tail) && !HANGUL.test(tail) && !!rv && rv.prompt.includes('--- Codex(GPT)\'s answer ---'), tail.slice(0, 200));
    // the window switches to Korean: the session that got the English notice gets the Korean one again (another version)
    await req('POST', '/api/setting', { lang: 'ko' });
    const b = await send('claude', '다시 인사해', { sessionId: ja && ja.root });
    const pb = await promptOf(b); await done(b);
    const headB = pb ? pb.prompt.slice(0, Math.max(0, pb.prompt.lastIndexOf(END))) : '';
    check('C5 after the switch to Korean the same session gets the Korean notice again', /^\[이 창의 안내와 고정 지시문\]\n/.test(headB) && headB.includes('[창 도구]'), headB.slice(0, 200));
    const meta = (await req('GET', '/api/meta')).json || {};
    check('C6 and the review panel shows the Korean default again', /^방금 \{who\}가 한 아래 답변을 검토하라/.test(meta.reviewDefault || ''), meta.reviewDefault);
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
    await sleep(500);
    try { fs.rmSync(ST, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { /* left in temp */ }
  }
}

(async () => {
  partA();
  partB();
  await partC();
  console.log(out.join('\n'));
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log(out.join('\n')); console.error(e); process.exit(1); });
