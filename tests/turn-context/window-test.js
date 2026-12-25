'use strict';
const AK = require('../shared-conversation/agent-key'); // the turn keys the fake CLI records, for the model tool routes
// Token-free test of the version-based context in a running window (live-view.js as a second instance on port 47857 with the
// fake CLIs of tests/shared-conversation): each turn becomes a version with its tool calls as entries, the read API answers
// (table of contents, entries, opening part of an output, the code map), and a session past the threshold is not resumed: the
// next turn starts a new session in the same conversation, seeded with the pack; after an instance restart that fresh session still
// gets turn_context (sessions.tcSessions is stored and read back). No model is called; production is not touched.
// Usage: node tests/turn-context/window-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const PORT = 47857;
const ST = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-tc-')));
const WORK = path.join(ST, 'work');
fs.mkdirSync(WORK, { recursive: true }); fs.mkdirSync(path.join(ST, 'state'), { recursive: true });
fs.writeFileSync(path.join(WORK, 'a.js'), "function alpha() {\n  return 1;\n}\n");
fs.writeFileSync(path.join(ST, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec', contextResetTokens: 1000 } }));
const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(cfg));

let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (method, pth, body) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...AK.agentHeadersSync(pth, body), ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout: 15000 }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const turns = q => call('GET', '/api/turns?' + new URLSearchParams(q).toString()).then(r => r.json || {});
const events = [];
function listen() {
  http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, res => {
    let buf = '';
    res.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (chunk.match(/^event: (.*)$/m) || [])[1]; const data = (chunk.match(/^data: (.*)$/m) || [])[1]; if (!ev) continue; try { events.push({ ev, d: JSON.parse(data) }); } catch (e) { /* skip */ } } });
    res.on('error', () => {});
  }).on('error', () => {});
}
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 30000)) { const hit = pred(); if (hit) return hit; await sleep(50); } return null; };
const argsOf = (jobId, who = 'claude') => fs.readFileSync(path.join(ST, 'fake-args.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(x => x.job === jobId && x.who === who).map(x => x.args).pop() || [];
async function send(body, whileRunning) {
  const from = events.length;
  const r = await call('POST', '/api/send', { agent: 'claude', cwd: WORK, mode: 'readonly', ...body });
  const id = r.json && r.json.jobId;
  if (whileRunning) {
    if (!id || !await AK.agentKeyWait(ST, id)) throw Error('missing live helper key');
    await whileRunning(id);
  }
  const done = await until(() => events.slice(from).find(e => e.ev === 'job.done' && e.d.jobId === id), 30000);
  await sleep(300);
  return { id, done: done && done.d, notes: events.slice(from).filter(e => e.ev === 'job.note' && e.d.jobId === id).map(e => String(e.d.note)), evs: events.slice(from).filter(e => e.d.jobId === id) };
}

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  let server = null, log = '';
  const startServer = () => {
    log = ''; server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
    return until(() => /:47857/.test(log), 20000);
  };
  const up = await startServer();
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-800)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  listen(); await sleep(300);

  // ---- a turn becomes a version with its tool calls as entries ----
  fake({ args: true, ctxTokens: 50000, tools: [
    { name: 'Read', input: { file_path: path.join(WORK, 'a.js'), offset: 1, limit: 3 }, output: "function alpha() {\n  return 1;\n}" },
    { name: 'Bash', input: { command: 'npm test' }, output: 'running\nall good\n3 passed' }
  ] });
  const t1 = await send({ text: '첫 요청: a.js의 alpha를 확인해 줘', resume: false });
  const s1 = t1.done && t1.done.sessionId;
  check('first turn finished with a session', !!s1, JSON.stringify(t1));
  const toc = await turns({ op: 'toc', conv: s1 });
  check('the conversation table of contents lists the turn', toc.lines && toc.lines.length === 1 && /"첫 요청: a\.js의 alpha를 확인해 줘"/.test(toc.lines[0]) && /항목 2/.test(toc.lines[0]), JSON.stringify(toc));
  const ref = toc.lines && (toc.lines[0].match(/^v([0-9a-f]{8})/) || [])[0];
  const ver = await turns({ op: 'version', ref });
  check('the version lists each tool call as a numbered entry', ver.lines && /#1  파일 읽기  a\.js 1~3줄/.test(ver.lines[1]) && /#2  명령 실행  npm test · 3 passed/.test(ver.lines[2]), JSON.stringify(ver.lines));
  check('the context size of the turn is recorded', ver.context_tokens === 50000, String(ver.context_tokens));
  const opened = await turns({ op: 'open', ref: ref + '#2', tail: 1 });
  check('one entry opens partly (the last line of the output)', opened.text === '3: 3 passed\n', JSON.stringify(opened));
  const fm = await turns({ op: 'file', file: 'a.js', symbol: 'alpha' });
  check('the code map ties the function to the entry that read it', fm.lines && fm.lines.some(l => l.startsWith(ref + '#1  읽음 1~3줄')), JSON.stringify(fm));
  const sr = await turns({ op: 'search', query: 'all good', conv: s1 });
  check('search finds the tool output', sr.lines && sr.lines.some(l => l.startsWith(ref + '#2')), JSON.stringify(sr));

  // ---- past the threshold the next turn starts a new session in the same conversation, with the pack ----
  fake({ args: true, ctxTokens: 600 });
  const t2 = await send({ text: '둘째 요청: 이어서 해 줘', sessionId: s1 });
  const a2 = argsOf(t2.id), s2 = t2.done && t2.done.sessionId;
  check('the second turn did not resume the long session', !!t2.done && !a2.includes('--resume'), JSON.stringify(a2));
  check('the fresh session is offered turn_context; the first turn was not', a2.join(' ').includes('AGENT_CHAT_TURN_CONTEXT') && !argsOf(t1.id).join(' ').includes('AGENT_CHAT_TURN_CONTEXT'), JSON.stringify(a2).slice(0, 400));
  check('the window said why', t2.notes.some(n => /새 세션으로 이어갑니다/.test(n)), JSON.stringify(t2.notes));
  const iStart = t2.evs.findIndex(e => e.ev === 'job.start'), iWhy = t2.evs.findIndex(e => e.ev === 'job.note' && /새 세션으로 이어갑니다/.test(e.d.note));
  check('that note comes after job.start, so the page knows the model and the request before drawing the cards', iStart >= 0 && iWhy > iStart, t2.evs.map(e => e.ev).join(','));
  const toc2 = await turns({ op: 'toc', conv: s1 });
  const ref2 = toc2.lines && toc2.lines.length === 2 && (toc2.lines[1].match(/^v([0-9a-f]{8})/) || [])[0];
  check('the new session stays in the same conversation', !!ref2 && /새 세션/.test(toc2.lines[1]) && s2 && s2 !== s1, JSON.stringify(toc2));
  const prompt = ref2 ? await turns({ op: 'open', ref: ref2, part: 'prompt', max_tokens: 20000 }) : {};
  check('the new session got the pack (recent turns, table of contents, file notes, tool hint)', /\[이어받은 맥락 묶음\]/.test(prompt.text || '') && /turn_context/.test(prompt.text) && /\[버전 목차/.test(prompt.text) && /a\.js/.test(prompt.text) && /둘째 요청: 이어서 해 줘/.test(prompt.text), String(prompt.text || '').slice(0, 600));
  const sess = await call('GET', '/api/sessions');
  const conv = ((sess.json && sess.json.sessions) || []).find(c => c.members && c.members.includes(s1));
  check('the conversation list shows both sessions as one conversation', !!conv && conv.members.includes(s2), JSON.stringify(conv && conv.members));

  // ---- below the threshold (or with it off) the session is resumed as before ----
  const t3 = await send({ text: '셋째 요청', sessionId: s1 });
  check('a small session is resumed as before', argsOf(t3.id).includes('--resume') && argsOf(t3.id).includes(s2), JSON.stringify(argsOf(t3.id)));
  check('later turns of the fresh session keep turn_context', argsOf(t3.id).join(' ').includes('AGENT_CHAT_TURN_CONTEXT'), JSON.stringify(argsOf(t3.id)).slice(0, 400));
  await call('POST', '/api/setting', { contextResetTokens: 0 });
  fake({ args: true, ctxTokens: 900000 });
  const t4 = await send({ text: '넷째 요청', sessionId: s1 });
  const t5 = await send({ text: '다섯째 요청', sessionId: s1 });
  check('with the threshold off a large session is still resumed', argsOf(t5.id).includes('--resume'), JSON.stringify(argsOf(t5.id)));
  const meta = await call('GET', '/api/meta');
  check('the setting is stored', meta.json && meta.json.settings && meta.json.settings.contextResetTokens === 0, JSON.stringify(meta.json && meta.json.settings && meta.json.settings.contextResetTokens));

  // ---- the mark survives a restart: the fresh session is still offered turn_context ----
  const closed = new Promise(r => server.on('close', r));
  try { server.kill(); } catch (e) { /* gone */ }
  await Promise.race([closed, sleep(5000)]); await sleep(300);
  check('the instance starts again on the same state', !!(await startServer()), log.slice(-400));
  listen(); await sleep(300);
  fake({ args: true, ctxTokens: 600 });
  const t7 = await send({ text: '일곱째 요청: 다시 띄운 뒤', sessionId: s1 });
  check('after a restart the fresh session is resumed and still offered turn_context', argsOf(t7.id).includes('--resume') && argsOf(t7.id).includes(s2) && argsOf(t7.id).join(' ').includes('AGENT_CHAT_TURN_CONTEXT'), JSON.stringify(argsOf(t7.id)).slice(0, 400));

  // ---- another model joining a conversation longer than the hand-over budget gets the older part as a table of contents ----
  const t0 = Date.now(), base = { agent: 'claude', host: 'TEST', cwd: WORK, project: 'work', session_id: s1 };
  const long = Array.from({ length: 6 }, (_, i) => ({ ts: new Date(t0 + i * 1000).toISOString(), ...base, role: i % 2 ? 'assistant' : 'user', summary: `긴 기록 ${i} ` + '가나다라마바사 '.repeat(400) }));
  fs.appendFileSync(path.join(ST, 'handoff.jsonl'), long.map(e => JSON.stringify(e)).join('\n') + '\n');
  await call('GET', '/api/sessions'); await sleep(300);
  fake({ args: true, delay: { codex: 1500 } });
  const readEarlier = jobId => call('POST', '/api/agent/read', { jobId, conversation: s1, turns: 30, before: long[3].ts });
  let rd;
  const t6 = await send({ agent: 'codex', text: '여섯째: 코덱스가 이어받아 줘', sessionId: s1 }, async id => {
    rd = await readEarlier(id);
  });
  const toc6 = await turns({ op: 'toc', conv: s1, limit: 50 });
  const ref6 = toc6.lines && ((toc6.lines.filter(l => /Codex/.test(l)).pop() || '').match(/^v([0-9a-f]{8})/) || [])[0];
  const p6 = ref6 ? await turns({ op: 'open', ref: ref6, part: 'prompt', max_tokens: 30000 }) : {};
  const txt6 = String(p6.text || '');
  check('the joining model gets the older part as a table of contents with the way to open it', !!t6.done && /\[교차 대화 맥락\]/.test(txt6) && /\[앞부분 목차 · \d+개/.test(txt6) && /첫 요청: a\.js의 alpha를 확인해 줘/.test(txt6) && /read_conversation/.test(txt6) && /before/.test(txt6) && /--- 최근 대화 기록 시작 ---/.test(txt6), txt6.slice(0, 900));
  check('and the version record (table of contents) with turn_context switched on for it', /\[버전 목차/.test(txt6) && /turn_context/.test(txt6) && argsOf(t6.id, 'codex').join(' ').includes('AGENT_CHAT_TURN_CONTEXT'), JSON.stringify(argsOf(t6.id, 'codex')).slice(0, 400));
  check('read_conversation refuses the same key after the turn ends', (await readEarlier(t6.id)).status === 403);
  const rt = (rd.json && rd.json.turns) || [];
  check('read_conversation with before reads only what came earlier', rt.length > 0 && rt.every(x => String(x.ts) < long[3].ts) && rt.some(x => /긴 기록 2/.test(x.text)), JSON.stringify(rt.map(x => x.ts)).slice(0, 300));

  try { server.kill(); } catch (e) { /* gone */ }
  await sleep(500);
  try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* leave it to the temp folder */ }
  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} FAILED of ${out.length}` : `\nall ${out.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('harness error', e); process.exit(2); });
