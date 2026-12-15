'use strict';
// Token-free check of what a Claude turn may do without asking under each permission (안전 / 자동 / 권한 무시 / 읽기만 / 계획만).
//   node tests/permissions/claude-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
// Starts the given live-view.js as a second instance on port 47847 with fake CLIs (the wrapper and the fake CLI of
// tests/shared-conversation), with its own log, state and working folders in a temp folder. No model is called and the production
// server is not touched. It looks at two things: the arguments the Claude CLI is started with, and what the server answers when
// the CLI asks for permission (/api/approval/ask, the route approval-mcp.js calls with the turn's key).
// The modes since 2026-12-10 (the user's decision): 자동 = Claude Code's own auto mode, 권한 무시 = nothing is asked at all.
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { agentKeyWait } = require('../shared-conversation/agent-key');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const PORT = 47847;
const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-perm-'));
const base = { host: '127.0.0.1', port: PORT };
const server = spawn(process.execPath, [path.join(__dirname, '..', 'shared-conversation', 'instance.js'), FILE, String(PORT)], { env: { ...process.env, USERPROFILE: ST, HOME: ST, SHARED_TEST_DIR: ST }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let serverOut = ''; server.stdout.on('data', d => { serverOut += d; }); server.stderr.on('data', d => { serverOut += d; });
function finish(code) { try { server.kill(); } catch (e) { /* gone */ } setTimeout(() => { try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* still in use: left in the temp folder */ } process.exit(code); }, 800); }
const req = (m, p, b, extra) => new Promise((res, rej) => { const d = b ? JSON.stringify(b) : null; const r = http.request({ ...base, path: p, method: m, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...(extra || {}), ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) } }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { try { res(JSON.parse(s)); } catch (e) { res({ raw: s, status: x.statusCode }); } }); }); r.on('error', rej); if (d) r.write(d); r.end(); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };
const events = [];
const listen = () => http.get({ ...base, path: '/api/events' }, res => { let buf = ''; res.on('error', () => { /* the instance is stopped at the end */ }); res.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const part = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (part.match(/^event: (.*)$/m) || [])[1], data = (part.match(/^data: (.*)$/m) || [])[1]; if (ev && data) { try { events.push({ ev, d: JSON.parse(data) }); } catch (e) { /* skip */ } } } }); }).on('error', () => { /* the instance is stopped at the end */ });
const has = (ev, f) => events.find(x => x.ev === ev && f(x.d));
async function until(f, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await f(); if (v) return v; await sleep(100); } return null; }
const keys = {};
const safeSession = require('node:crypto').randomUUID();
const stopFake = turn => turn && keys[turn.id] ? req('POST', '/api/stop', { jobId: turn.id }) : null;
// one Claude turn under a permission, kept running long enough to be asked about
async function turn(mode) {
  const cwd = path.join(ST, 'work-' + mode); fs.mkdirSync(cwd, { recursive: true });
  // The fake CLI writes its first transcript only on completion. Start safe
  // mode in an existing chat so the visibility check can run during the turn.
  if (mode === 'safe') {
    const record = { ts: new Date().toISOString(), agent: 'claude', cwd, session_id: safeSession, role: 'user', summary: 'earlier request' };
    fs.appendFileSync(path.join(ST, 'handoff.jsonl'), JSON.stringify(record) + '\n');
  }
  const target = mode === 'safe' ? { sessionId: safeSession, direct: true } : { resume: false };
  const r = await req('POST', '/api/send', { agent: 'claude', text: mode + ' 권한 시험', cwd, mode, ...target });
  if (!r.jobId) { ok(false, 'send (' + mode + '): ' + JSON.stringify(r).slice(0, 200)); return null; }
  await until(() => has('job.start', d => d.jobId === r.jobId));
  const argsOf = () => { try { return fs.readFileSync(path.join(ST, 'fake-args.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).find(x => x.who === 'claude' && x.job === r.jobId); } catch (e) { return null; } };
  const rec = await until(argsOf);
  keys[r.jobId] = await agentKeyWait(ST, r.jobId);
  return { id: r.jobId, cwd, args: rec ? rec.args : [] };
}
const listAfter = (args, flag) => { const i = args.indexOf(flag); if (i < 0) return []; const out = []; for (let k = i + 1; k < args.length && !String(args[k]).startsWith('--'); k++) out.push(args[k]); return out; };
const modeOf = args => args[args.indexOf('--permission-mode') + 1];
const ask = (jobId, tool_name, input, key) => req('POST', '/api/approval/ask', { jobId, tool_name, input }, { 'X-Agent-Key': key === undefined ? (keys[jobId] || '') : key });
// an ask that must be answered at once: no answer within three seconds means a card is waiting for the user
const quick = (jobId, tool_name, input, key) => Promise.race([ask(jobId, tool_name, input, key), sleep(3000).then(() => ({ behavior: 'no answer (a card is waiting)' }))]);
// an ask that must wait for the user: it shows a card, and answers only once the card is decided
async function asked(jobId, tool, input, allow) {
  let answer = null; const p = ask(jobId, tool, input).then(v => { answer = v; });
  const card = await until(() => has('approval.ask', d => d.jobId === jobId && d.tool === tool));
  await sleep(300);
  const waited = answer === null;
  if (card) await req('POST', '/api/approval/decide', { id: card.d.id, allow });
  await Promise.race([p, sleep(5000)]);
  return { card: !!card, waited, answer };
}
(async () => {
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { up = await new Promise(r => http.get({ ...base, path: '/' }, x => { x.resume(); r(x.statusCode === 200); }).on('error', () => r(false))); if (!up) await sleep(250); }
  if (!up) { console.log('FAIL the test instance did not start:\n' + serverOut.slice(-1500)); return finish(2); }
  listen(); await sleep(400);
  fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ delay: { claude: 20000 }, args: true }));

  console.log('\n# 1. 권한 무시: nothing is asked');
  const by = await turn('bypass');
  if (by) {
    ok(modeOf(by.args) === 'bypassPermissions', 'the CLI runs with bypassPermissions: ' + modeOf(by.args));
    const t0 = Date.now();
    const [a1, a2, a3] = await Promise.all([quick(by.id, 'PowerShell', { command: 'Get-ChildItem' }), quick(by.id, 'Write', { file_path: 'C:/somewhere/else/out.md', content: 'x' }), quick(by.id, 'mcp__other__do_something', { query: 'q' })]);
    ok([a1, a2, a3].every(a => a.behavior === 'allow') && Date.now() - t0 < 3000, 'whatever the CLI still asks about is allowed at once (a command, a write outside the folder, another tool): ' + [a1, a2, a3].map(a => a.behavior).join(' / '));
    ok(a2.updatedInput && a2.updatedInput.file_path === 'C:/somewhere/else/out.md', 'the request goes back unchanged');
    ok(!has('approval.ask', d => d.jobId === by.id), 'no card was shown');
    ok(!!has('job.tool', d => d.jobId === by.id && /자동 허용/.test(d.detail || '')), 'the turn\'s card says what was let through');
  }

  // Keep auto and safe active together. Free a slot before starting another fake CLI.
  await stopFake(by);

  console.log('\n# 2. 자동: Claude Code\'s own auto mode; what it still asks about is a card');
  const auto = await turn('auto');
  if (auto) {
    const allowed = listAfter(auto.args, '--allowedTools');
    ok(modeOf(auto.args) === 'auto', 'the CLI runs in its auto mode: ' + modeOf(auto.args));
    ok(allowed.length === 1 && allowed[0] === 'mcp__agentchat', 'only the window tools are on its allowed list (they decide by mode themselves): ' + allowed.join(' '));
    const e = await quick(auto.id, 'Edit', { file_path: path.join(auto.cwd, 'a.txt') });
    ok(e.behavior === 'allow' && !has('approval.ask', d => d.jobId === auto.id), 'an edit it asks about passes as in safe (its fallback when auto mode is not offered)');
    const c = await asked(auto.id, 'PowerShell', { command: 'Remove-Item x' }, false);
    ok(c.card && c.waited && c.answer && c.answer.behavior === 'deny', 'a command it asks about is a card, not let through by the server');
  }

  console.log('\n# 3. 안전: edits pass, commands are asked');
  const safe = await turn('safe');
  if (safe) {
    ok(modeOf(safe.args) === 'manual' && !safe.args.includes('--allowedTools'), 'the CLI asks about everything');
    const e = await quick(safe.id, 'Edit', { file_path: path.join(safe.cwd, 'a.txt') });
    ok(e.behavior === 'allow' && !has('approval.ask', d => d.jobId === safe.id), 'an edit is allowed without a card');
    const c = await asked(safe.id, 'PowerShell', { command: 'Remove-Item x' }, true);
    ok(c.card && c.waited && c.answer && c.answer.behavior === 'allow', 'a command shows a card and waits for the answer (allowed here)');
    const d = await asked(safe.id, 'Bash', { command: 'rm x' }, false);
    ok(d.card && d.waited && d.answer && d.answer.behavior === 'deny', 'and a refusal goes back as a refusal');
  }

  console.log('\n# 4. 읽기만: no edits and no shell at all; such a request is refused at once');
  const ro = await turn('readonly');
  if (ro) {
    const off = listAfter(ro.args, '--disallowedTools');
    ok(modeOf(ro.args) === 'manual' && ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell'].every(t => off.includes(t)), 'edits and both shells are taken away from the CLI: ' + off.join(' '));
    const [w, s] = await Promise.all([quick(ro.id, 'Write', { file_path: path.join(ro.cwd, 'x.md') }), quick(ro.id, 'PowerShell', { command: 'Remove-Item x' })]);
    ok(w.behavior === 'deny' && s.behavior === 'deny' && !has('approval.ask', d => d.jobId === ro.id), 'an edit or a command that still reaches the server is refused at once, without a card: ' + w.behavior + ' / ' + s.behavior);
    const m = await asked(ro.id, 'mcp__other__do_something', { query: 'q' }, false);
    ok(m.card && m.waited && m.answer && m.answer.behavior === 'deny', 'another tool is still asked about, never let through by itself');
  }

  await stopFake(ro);

  console.log('\n# 5. 계획만');
  const plan = await turn('plan');
  if (plan) {
    ok(modeOf(plan.args) === 'plan' && !plan.args.includes('--allowedTools'), 'the CLI runs in its plan mode');
    const x = await quick(plan.id, 'ExitPlanMode', { plan: 'do it' });
    ok(x.behavior === 'deny' && /계획/.test(x.message || ''), 'leaving plan mode is refused at once (the plan is the answer)');
  }

  console.log('\n# 6. a request that is not a running turn\'s own is refused, never a card');
  const n1 = await quick('no-such-job', 'PowerShell', { command: 'whoami' }, '');
  ok(n1.behavior === 'deny', 'an unknown job id: refused at once');
  if (safe) {
    const n2 = await quick(safe.id, 'PowerShell', { command: 'whoami' }, 'wrong-key');
    ok(n2.behavior === 'deny', 'a real job id without its key: refused at once');
  }
  ok(!has('approval.ask', d => d.jobId === 'no-such-job'), 'no card for either');

  console.log('\n# 7. the model tool routes act only for a turn with its key, and only within its reach');
  if (safe && auto) {
    const tool = (jobId, op, body, key) => req('POST', '/api/agent/' + op, { jobId, ...body }, { 'X-Agent-Key': key === undefined ? (keys[jobId] || '') : key });
    const raw = (p, b, extra) => new Promise(res => { const d = JSON.stringify(b); const r = http.request({ ...base, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', 'Content-Length': Buffer.byteLength(d), ...(extra || {}) } }, x => { x.resume(); x.on('end', () => res(x.statusCode)); }); r.on('error', () => res(0)); r.end(d); });
    ok(await raw('/api/agent/conversations', { jobId: safe.id }) === 403, 'a call without the turn\'s key is refused (403)');
    ok(await raw('/api/agent/conversations', { jobId: safe.id }, { 'X-Agent-Key': keys[safe.id] }) === 200, '…and answered with it');
    const rootOf = async id => (await req('GET', '/api/job?id=' + encodeURIComponent(id))).root;
    const safeRoot = await until(() => rootOf(safe.id), 5000);
    const j = await tool(auto.id, 'job', { id: safe.id });
    ok(j.error === 'no such job', 'the job tool does not read another conversation\'s turn: ' + JSON.stringify(j).slice(0, 120));
    if (safeRoot) {
      const visible = await tool(auto.id, 'status', { conversation: safeRoot });
      ok(safeRoot === safeSession && visible.id === safeRoot && !visible.me && visible.busy, 'the other turn sees the active conversation before it is hidden');
      const flag = await req('POST', '/api/flag', { root: safeRoot, hidden: true });
      ok(flag.ok && flag.hidden, 'the test conversation is hidden');
      const st = await tool(auto.id, 'status', { conversation: safeRoot });
      ok(!!st.error && !st.id, 'a conversation the user hid is out of another turn\'s reach: ' + JSON.stringify(st).slice(0, 120));
      const own = await tool(safe.id, 'status', { conversation: safeRoot });
      ok(own.id === safeRoot && own.me && own.busy, 'but its own running turn still finds it');
      await req('POST', '/api/flag', { root: safeRoot, hidden: false });
      const restored = await tool(auto.id, 'status', { conversation: safeRoot });
      ok(restored.id === safeRoot && !restored.me, 'the other turn can find the conversation again after it is unhidden');
    } else ok(false, 'the safe turn\'s conversation root is known');
  }
  await Promise.all([auto, safe, plan].map(stopFake));
  const csp = await new Promise(res => http.get({ ...base, path: '/' }, x => { x.resume(); res(String(x.headers['content-security-policy'] || '')); }).on('error', () => res('')));
  ok(/object-src 'none'/.test(csp) && /frame-ancestors 'none'/.test(csp) && /base-uri 'none'/.test(csp), 'pages carry the harmless parts of a content security policy: ' + csp);

  console.log('\n' + (failed ? failed + ' check(s) FAILED' : 'all checks passed'));
  finish(failed ? 1 : 0);
})().catch(e => { console.error('test error: ' + e.stack); finish(2); });
