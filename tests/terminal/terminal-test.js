'use strict';
const AK = require('../shared-conversation/agent-key'); // the turn keys the fake CLI records, for the model tool routes
// Token-free test of the side pane's terminals (src/server/terminals.js) on a running server: live-view.js on port 47923 with the fake
// CLIs of tests/shared-conversation and the fake pseudo-terminal of tests/terminal/fake-pty.js (AGENT_CHAT_TERMINAL_PROVIDER), a small
// output buffer (AGENT_CHAT_TERM_BUFFER=2000) and at most 3 terminals at once (AGENT_CHAT_TERM_MAX=3). It checks:
//   - /api/terms and /api/meta say the feature is on; a shell opens in the conversation's folder; typing goes in and the output comes
//     back on the event stream (term.open, term.out with seq, term.update) and is kept for a tab that opens later (GET /api/term);
//   - the shell's environment has no server variables (AGENT_CHAT_*, CLAUDECODE, AGENTCHAT_*) but keeps CLAUDE_CONFIG_DIR and others;
//   - resize, kill, exit codes, the buffer cap, the limit on terminals at once;
//   - who may type: no header or another site's request is refused; another signed-in device may read but not open, type, resize or
//     change the setting; with ⚙ sidePane.remoteTerminal on it may type; without signing in nothing is answered;
//   - the restart check counts a model's running command, not the user's idle shell;
//   - the models' tool: offered (AGENT_CHAT_TERMINAL) to turns the user sent, not to delegated ones; run, read, wait, write, kill,
//     ask_user (term.ask, the user's input, 「입력 끝」, still waiting), list; safe turns ask a card (「터미널 실행」), auto turns do not,
//     read-only turns only read; another device cannot call it; the base tool list is unchanged (token-opt);
//   - deleting a conversation ends its terminals.
// No model is called and the production server is not touched.
// Usage: node tests/terminal/terminal-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.resolve(process.argv[2] || path.join(ROOT, 'src', 'server', 'live-view.js'));
const WRAP = path.join(ROOT, 'tests', 'shared-conversation', 'instance.js');
const MCP = path.join(ROOT, 'hooks', 'agentchat-mcp.js');
const FAKE_PTY = path.join(__dirname, 'fake-pty.js');
const PORT = 47923, PASS = 'test-pass-7741';
let failed = 0, passed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (ok) passed++; else failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (method, pth, { body, headers = {}, timeout = 20000 } = {}) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const h = { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...AK.agentHeadersSync(pth, body), ...headers, ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) };
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: h, timeout }, x => {
    let s = ''; x.setEncoding('utf8'); x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j, text: s }); });
  });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 15000)) { const hit = await pred(); if (hit) return hit; await sleep(80); } return null; };
const ST = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-term-')));
const WORK = path.join(ST, 'work'), WORK2 = path.join(ST, 'work2');
for (const d of [WORK, WORK2]) fs.mkdirSync(d, { recursive: true });
const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(cfg));
const argsOf = jobId => { let lines = []; try { lines = fs.readFileSync(path.join(ST, 'fake-args.jsonl'), 'utf8').split('\n').filter(Boolean); } catch (e) { return null; } const x = lines.map(l => JSON.parse(l)).find(y => y.job === jobId); return x ? x.args.join(' ') : null; };

// the event stream, as the page reads it
const events = [];
function listen() {
  return new Promise(resolve => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, res => {
      res.setEncoding('utf8'); let buf = '';
      res.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.+)$/m.exec(block), data = /^data: (.*)$/m.exec(block); if (ev && data && ev[1].startsWith('term.')) { try { events.push({ type: ev[1], data: JSON.parse(data[1]) }); } catch (e) { /* skip */ } } } });
      resolve(r);
    });
    r.on('error', () => resolve(null));
  });
}
const outOf = id => events.filter(e => e.type === 'term.out' && e.data.id === id).map(e => e.data);
const streamed = id => outOf(id).map(e => e.data).join('');
function mcpTools(env) {
  return new Promise(resolve => {
    const c = spawn(process.execPath, [MCP], { env: { ...process.env, AGENT_CHAT_TURN_CONTEXT: '', WORK_BRANCH_KEY: '', WORK_CAP: '', WORK_CONTEXT_INDEX: '', AGENT_CHAT_SETTINGS: '', AGENT_CHAT_TERMINAL: '', ...env }, windowsHide: true });
    let buf = ''; c.stdout.on('data', dd => { buf += dd; for (const l of buf.split('\n')) { try { const o = JSON.parse(l); if (o.id === 2) { c.kill(); resolve(o.result.tools); } } catch (e) { /* partial */ } } });
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    setTimeout(() => { try { c.kill(); } catch (e) { /* gone */ } resolve([]); }, 8000);
  });
}
const tool = (jobId, body, timeout) => call('POST', '/api/agent/terminal', { body: { jobId, ...body }, timeout: timeout || 30000 }).then(r => r.json || { error: 'HTTP ' + r.status });
const cardFor = jobId => call('GET', '/api/approval/list').then(r => ((r.json && r.json.pending) || []).find(a => a.jobId === jobId && a.tool === '터미널 실행'));

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  // ---- the module alone: Codex's own commands (「실행 출력」) and the plain text a model reads ----
  {
    const { createTerminals, plainText } = require(path.join(path.dirname(FILE), 'terminals.js'));
    const evs = [];
    const tm = createTerminals({ provider: null, broadcast: (t, d) => evs.push({ t, d }), isLocal: () => true, remoteInput: () => false, holdWork: () => () => {}, defaultCwd: () => os.tmpdir(), approve: async () => ({ behavior: 'deny' }), jobRoot: j => j.root, note: () => {} });
    const job = { id: 'j9', agent: 'codex', cwd: WORK, root: 'conv9' };
    tm.execStart(job, 'c1', 'npm test'); tm.execOutput(job, 'c1', 'a\n'); tm.execOutput(job, 'c1', 'b\n');
    await sleep(80);
    const op = evs.find(e => e.t === 'term.open');
    check('a Codex command becomes a read-only output (term.open kind exec, its item id, the turn\'s conversation)', !!op && op.d.kind === 'exec' && op.d.item === 'c1' && op.d.conv === 'conv9' && op.d.input === false && op.d.title === 'npm test', JSON.stringify(op && op.d));
    check('its output pieces are sent as they come, with terminal line ends', evs.filter(e => e.t === 'term.out').map(e => e.d.data).join('') === 'a\r\nb\r\n', JSON.stringify(evs.filter(e => e.t === 'term.out')));
    tm.execEnd(job, 'c1', 0, 'a\nb\n');
    const t1 = tm.get(op.d.id);
    check('when it finishes it keeps what came live (the final output is not added twice) and says how it ended', t1.status === 'exited' && t1.exitCode === 0 && t1.buf === 'a\r\nb\r\n' && evs.some(e => e.t === 'term.update' && e.d.id === op.d.id && e.d.status === 'exited'), JSON.stringify([t1.status, t1.exitCode, t1.buf]));
    tm.execStart(job, 'c2', 'old'); tm.execEnd(job, 'c2', 1, 'only\n');
    const t2 = tm.list().find(m => m.item === 'c2');
    check('a command whose output did not come live shows its final output', t2 && t2.exitCode === 1 && tm.get(t2.id).buf === 'only\r\n', JSON.stringify(t2));
    tm.execStart(job, 'c3', 'cut off'); tm.jobEnded(job);
    check('a turn that ends closes its commands that never said they finished', tm.list().find(m => m.item === 'c3').status === 'exited', '');
    check('tm.on is false without a provider, and the tool says so', tm.on === false && /꺼져/.test((await tm.tool({ id: 'x', status: 'running', mode: 'auto' }, { op: 'list' })).error || ''), '');
    check('plain text for a model: colours and titles go, a carriage return writes over the line', plainText('\x1b]0;title\x07\x1b[31mred\x1b[0m\r\nab\rcd\r\n') === 'red\ncd\n', JSON.stringify(plainText('\x1b]0;title\x07\x1b[31mred\x1b[0m\r\nab\rcd\r\n')));
  }
  // ---- the MCP side ----
  const base = await mcpTools({}), withTerm = await mcpTools({ AGENT_CHAT_TERMINAL: '1' });
  check('without AGENT_CHAT_TERMINAL the base tool list is unchanged (7 tools, no terminal)', base.length === 7 && !base.some(t => t.name === 'terminal'), base.map(t => t.name).join(','));
  const tt = withTerm.find(t => t.name === 'terminal');
  check('with AGENT_CHAT_TERMINAL the terminal tool is offered, small, op required', !!tt && JSON.stringify(tt).length < 900 && JSON.stringify(tt.inputSchema.required) === '["op"]' && tt.inputSchema.properties.op.enum.join(',') === 'run,read,wait,write,kill,ask_user,list', tt ? String(JSON.stringify(tt).length) : 'none');

  fake({ args: true, delay: { claude: 200 } });
  const env = { ...process.env, SHARED_TEST_DIR: ST, AGENTCHAT_LANG: 'ko', LIVE_VIEW_TOKEN: PASS, AGENT_CHAT_TERMINAL_PROVIDER: FAKE_PTY, AGENT_CHAT_TERM_BUFFER: '2000', AGENT_CHAT_TERM_MAX: '3',
    AGENT_CHAT_MARK: 'server-only', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: path.join(ST, 'claude-config'), TERM_TEST_KEEP: 'yes' };
  for (const k of ['AGENTCHAT_TRUSTED_PROXIES', 'AGENTCHAT_CLIENT_IP_HEADER', 'LIVE_VIEW_AUTH_MODE', 'LIVE_VIEW_PROXY', 'AGENTCHAT_TUNNEL_PORT']) delete env[k];
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', c => { log += c; }); server.stderr.on('data', c => { log += c; });
  const up = await until(async () => (await call('GET', '/api/meta')).status === 200, 20000);
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-800)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  const sse = await listen();
  try {
    // ---- a conversation (one short turn) ----
    const t0 = await call('POST', '/api/send', { body: { agent: 'claude', cwd: WORK, mode: 'safe', text: '대화 만들기', resume: false } });
    const t0id = t0.json && t0.json.jobId;
    await until(async () => { const j = await call('GET', '/api/job?id=' + encodeURIComponent(t0id)); return j.json && j.json.status === 'done'; }, 20000);
    const conv = await until(async () => { const c = await call('GET', '/api/sessions'); return ((c.json && c.json.sessions) || []).map(s => ({ ...s, id: s.root })).find(x => String(x.cwd || '').toLowerCase() === WORK.toLowerCase()); }, 20000);
    const root = conv && conv.id;
    check('a conversation to work in', !!root, JSON.stringify(conv).slice(0, 120));

    // ---- on, and a shell ----
    let r = await call('GET', '/api/terms');
    check('/api/terms: on, the fake provider, this PC may type, remote typing off', r.status === 200 && r.json.on === true && r.json.provider === 'fake' && r.json.canInput === true && r.json.remoteInput === false, r.text.slice(0, 200));
    r = await call('GET', '/api/meta');
    check('/api/meta carries the same', r.json && r.json.terminal && r.json.terminal.on === true && r.json.terminal.canInput === true, JSON.stringify(r.json && r.json.terminal));
    r = await call('POST', '/api/term/open', { body: { conv: root, cwd: WORK, cols: 90, rows: 25, client: 'test' } });
    const sh = r.json || {};
    check('a shell opens in the folder asked for', r.status === 200 && sh.ok && sh.kind === 'shell' && sh.by === 'user' && sh.status === 'running' && sh.cwd === WORK && sh.conv === root && sh.cols === 90, r.text.slice(0, 200));
    check('term.open is sent', !!(await until(() => events.find(e => e.type === 'term.open' && e.data.id === sh.id))), JSON.stringify(events.slice(-3)));
    await until(() => streamed(sh.id).includes('fake$ '));
    await call('POST', '/api/term/input', { body: { id: sh.id, data: 'echo hello there\r' } });
    check('typed text goes in and the output comes on the event stream', !!(await until(() => /hello there\r\n/.test(streamed(sh.id)))), JSON.stringify(streamed(sh.id)));
    const outs = outOf(sh.id);
    check('term.out carries seq: the characters written up to the end of its data', outs.every((e, i) => e.seq === outs.slice(0, i + 1).reduce((n, x) => n + x.data.length, 0)), JSON.stringify(outs.map(e => [e.seq, e.data.length])));
    r = await call('GET', '/api/term?id=' + sh.id);
    check('a tab opened later gets the kept output and its seq', r.status === 200 && r.json.text === streamed(sh.id) && r.json.seq === outs[outs.length - 1].seq, `${r.status} ${JSON.stringify(r.json && r.json.text)} vs ${JSON.stringify(streamed(sh.id))}`);
    const envOf = async name => { const before = streamed(sh.id).length; await call('POST', '/api/term/input', { body: { id: sh.id, data: `env ${name}\r` } }); await until(() => /\r\nfake\$ $/.test(streamed(sh.id).slice(before))); const m = /env \S+\r\n([^\r]*)\r\n/.exec(streamed(sh.id).slice(before)); return m ? m[1] : null; };
    check('the shell does not get the server\'s own variables (AGENT_CHAT_*)', (await envOf('AGENT_CHAT_MARK')) === '<unset>', '');
    check('nor CLAUDECODE or AGENTS_STATE_DIR', (await envOf('CLAUDECODE')) === '<unset>' && (await envOf('AGENTS_STATE_DIR')) === '<unset>', '');
    check('but keeps CLAUDE_CONFIG_DIR and the rest', (await envOf('CLAUDE_CONFIG_DIR')) === path.join(ST, 'claude-config') && (await envOf('TERM_TEST_KEEP')) === 'yes', '');
    r = await call('POST', '/api/term/resize', { body: { id: sh.id, cols: 77, rows: 22 } });
    const b2 = streamed(sh.id).length; await call('POST', '/api/term/input', { body: { id: sh.id, data: 'size\r' } });
    check('resize reaches the terminal', r.status === 200 && !!(await until(() => streamed(sh.id).slice(b2).includes('77x22'))), r.text);
    check('and the new size is sent as term.update', !!events.find(e => e.type === 'term.update' && e.data.id === sh.id && e.data.cols === 77 && e.data.rows === 22), '');

    // ---- who may type ----
    r = await call('POST', '/api/term/input', { body: { id: sh.id, data: 'echo x\r' }, headers: { 'X-Agent-Chat': null } });
    check('a POST without the X-Agent-Chat header is refused', r.status === 403, `${r.status} ${r.text.slice(0, 100)}`);
    r = await call('GET', '/api/terms', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    check('another site\'s request is refused', r.status === 403, `${r.status}`);
    r = await call('GET', '/api/terms', { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    check('another device without signing in gets nothing', r.status === 401 && !r.text.includes('hello'), `${r.status}`);
    const login = await new Promise(res => { const d = JSON.stringify({ token: PASS }); const q = http.request({ host: '127.0.0.1', port: PORT, path: '/api/login', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d), 'X-Agent-Chat': '1', 'X-Forwarded-For': '198.51.100.20' } }, x => { x.resume(); x.on('end', () => res(String((x.headers['set-cookie'] || [])[0] || '').split(';')[0])); }); q.end(d); });
    const remote = { 'X-Forwarded-For': '198.51.100.20', Cookie: login };
    r = await call('GET', '/api/terms', { headers: remote });
    check('a signed-in other device sees the terminals but may not type', r.status === 200 && r.json.canInput === false && r.json.terms.some(t => t.id === sh.id), r.text.slice(0, 160));
    r = await call('GET', '/api/term?id=' + sh.id, { headers: remote });
    check('it reads the output', r.status === 200 && r.json.text.includes('hello there'), `${r.status}`);
    r = await call('POST', '/api/term/input', { body: { id: sh.id, data: 'echo from-phone\r' }, headers: remote });
    check('typing from it is refused (local-only)', r.status === 403 && r.json && r.json.code === 'local-only', `${r.status} ${r.text.slice(0, 120)}`);
    check('opening, resizing and ending too', (await call('POST', '/api/term/open', { body: { conv: root }, headers: remote })).status === 403 && (await call('POST', '/api/term/resize', { body: { id: sh.id, cols: 50, rows: 10 }, headers: remote })).status === 403 && (await call('POST', '/api/term/kill', { body: { id: sh.id }, headers: remote })).status === 403, '');
    r = await call('POST', '/api/setting', { body: { sidePane: { remoteTerminal: true } }, headers: remote });
    check('it cannot switch remote typing on for itself', r.status === 403 && !((await call('GET', '/api/meta')).json.settings.sidePane || {}).remoteTerminal, `${r.status} ${r.text.slice(0, 120)}`);
    r = await call('POST', '/api/setting', { body: { sidePane: { remoteTerminal: true } } });
    check('this PC switches it on (⚙ 옆 패널)', r.status === 200 && r.json.settings.sidePane && r.json.settings.sidePane.remoteTerminal === true, r.text.slice(0, 160));
    r = await call('POST', '/api/term/input', { body: { id: sh.id, data: 'echo from-phone\r' }, headers: remote });
    check('then the other device may type', r.status === 200 && !!(await until(() => streamed(sh.id).includes('from-phone\r\n'))), `${r.status} ${r.text.slice(0, 120)}`);
    check('and is told so', (await call('GET', '/api/terms', { headers: remote })).json.canInput === true, '');
    await call('POST', '/api/setting', { body: { sidePane: { remoteTerminal: false } } });
    check('switched off again, it is refused again', (await call('POST', '/api/term/input', { body: { id: sh.id, data: 'x' }, headers: remote })).status === 403 && !(await call('GET', '/api/meta')).json.settings.sidePane, '');

    // ---- the buffer, the limit, the end ----
    await call('POST', '/api/term/input', { body: { id: sh.id, data: 'flood 5000\r' } });
    await until(() => streamed(sh.id).includes('x'.repeat(5000)));
    r = await call('GET', '/api/term?id=' + sh.id);
    check('only the last part of the output is kept (buffer cap 2000)', r.json.text.length <= 2000 && r.json.seq > 5000 && r.json.text.endsWith('fake$ '), `${r.json.text.length} ${r.json.seq}`);
    r = await call('GET', '/api/meta');
    check('an idle shell of the user does not hold a restart', r.json.busy === '', JSON.stringify(r.json.busy));
    const s2 = (await call('POST', '/api/term/open', { body: { conv: root, cwd: WORK } })).json;
    const s3 = (await call('POST', '/api/term/open', { body: { conv: root, cwd: path.join(ST, 'nope') } })).json;
    check('a folder that does not exist falls back to the default folder', s3 && s3.ok && s3.cwd === WORK, JSON.stringify(s3).slice(0, 160));
    r = await call('POST', '/api/term/open', { body: { conv: root } });
    check('no more than 3 at once', r.status === 409 && /3개/.test(r.json.error || ''), `${r.status} ${r.text.slice(0, 120)}`);
    await call('POST', '/api/term/input', { body: { id: s2.id, data: 'exit 3\r' } });
    check('exit ends it with its code (term.update)', !!(await until(() => events.find(e => e.type === 'term.update' && e.data.id === s2.id && e.data.status === 'exited' && e.data.exitCode === 3))), '');
    await call('POST', '/api/term/kill', { body: { id: s3.id } });
    check('kill ends it', !!(await until(() => events.find(e => e.type === 'term.update' && e.data.id === s3.id && e.data.status === 'exited'))), '');
    r = await call('POST', '/api/term/input', { body: { id: s2.id, data: 'echo x\r' } });
    check('an ended terminal takes no input', r.status === 409, `${r.status}`);
    r = await call('POST', '/api/term/close', { body: { id: s2.id } });
    check('close takes it out of the list (term.close)', r.status === 200 && (await call('GET', '/api/term?id=' + s2.id)).status === 404 && !!events.find(e => e.type === 'term.close' && e.data.id === s2.id), '');

    // ---- the models' tool ----
    fake({ args: true, delay: { claude: 60000 } });
    async function turn(mode, text, sessionId) {
      const x = await call('POST', '/api/send', { body: { agent: 'claude', cwd: WORK, mode, text, resume: !!sessionId, ...(sessionId ? { sessionId } : {}) } });
      const id = x.json && x.json.jobId;
      await until(async () => { const y = await tool(id, { op: 'list' }); return !y.error; }, 15000);
      await until(() => argsOf(id), 15000);
      return id;
    }
    const sj = await turn('safe', '터미널 시험(안전)', root);
    check('a turn the user sent gets the terminal tool', /"AGENT_CHAT_TERMINAL":"1"/.test(argsOf(sj) || ''), (argsOf(sj) || '').slice(0, 200));
    // Claude's CLI first asks about the tool call itself (approval-mcp.js → /api/approval/ask); the tool asks for itself, so that goes through
    const cardsOf = async jobId => ((await call('GET', '/api/approval/list')).json?.pending || []).filter(c => c.jobId === jobId);
    const cliAsk = async (jobId, input) => {
      const p = call('POST', '/api/approval/ask', { body: { jobId, tool_name: 'mcp__agentchat__terminal', input }, timeout: 60000 });
      const quick = await Promise.race([p, sleep(3000).then(() => null)]);
      if (quick) return { card: false, behavior: quick.json && quick.json.behavior };
      const c = (await cardsOf(jobId)).find(x => x.tool === 'mcp__agentchat__terminal');
      if (c) await call('POST', '/api/approval/decide', { body: { id: c.id, allow: true } });
      return { card: !!c, behavior: ((await p).json || {}).behavior };
    };
    let cli = await cliAsk(sj, { op: 'run', command: 'echo safe-run' });
    check('in a safe turn the CLI\'s own question about the terminal tool call shows no card', !cli.card && cli.behavior === 'allow', JSON.stringify(cli));
    let pending = tool(sj, { op: 'run', command: 'echo safe-run' }, 60000);
    let card = await until(() => cardFor(sj), 15000);
    check('under safe permission run asks a card 「터미널 실행」 naming the command and folder', !!card && /echo safe-run/.test(card.summary) && card.summary.includes(WORK), JSON.stringify(card || null).slice(0, 200));
    const shown = (cli.card ? 1 : 0) + (await cardsOf(sj)).length;
    check('one run, one card in all (the tool\'s own)', shown === 1, shown + ' cards');
    if (card) await call('POST', '/api/approval/decide', { body: { id: card.id, allow: true } });
    let a = await pending;
    check('allowed, it runs; the answer has the exit code and the output', a.status === 'exited' && a.exit_code === 0 && /safe-run/.test(a.output) && /^t\d+-/.test(a.id), JSON.stringify(a).slice(0, 200));
    const runOpen = events.find(e => e.type === 'term.open' && e.data.id === a.id);
    check('the command is a terminal of this conversation, run by the model (term.open)', !!runOpen && runOpen.data.kind === 'run' && runOpen.data.by === 'model' && runOpen.data.conv === root && runOpen.data.agent === 'claude', JSON.stringify(runOpen && runOpen.data).slice(0, 200));
    pending = tool(sj, { op: 'run', command: 'echo refused' }, 60000);
    card = await until(() => cardFor(sj), 15000);
    if (card) await call('POST', '/api/approval/decide', { body: { id: card.id, allow: false } });
    a = await pending;
    check('refused, nothing runs', a.ok === false && /허용하지 않았다/.test(a.error || '') && !events.some(e => e.type === 'term.open' && e.data.command === 'echo refused'), JSON.stringify(a));

    const stopTurn = async j => { await call('POST', '/api/stop', { body: { jobId: j } }); await until(async () => { const x = await call('GET', '/api/job?id=' + encodeURIComponent(j)); return x.json && x.json.status === 'done'; }, 15000); };
    await stopTurn(sj); // the turns of one conversation run one after another
    // 자동 asks as well: a command here runs outside every program's sandbox and reviewer (the user's decision, 2026-12-10)
    const au = await turn('auto', '터미널 시험(자동)', root);
    const pAuto = tool(au, { op: 'run', command: 'echo auto-asks' });
    const cAuto = await until(() => cardFor(au), 15000);
    check('under auto permission run asks a card too', !!cAuto, JSON.stringify(cAuto));
    if (cAuto) await call('POST', '/api/approval/decide', { body: { id: cAuto.id, allow: false } });
    await pAuto;
    await stopTurn(au);
    const aj = await turn('bypass', '터미널 시험(권한 무시)', root);
    a = await tool(aj, { op: 'run', command: 'echo auto-run' });
    check('under 권한 무시 run goes at once', a.status === 'exited' && /auto-run/.test(a.output) && !(await cardFor(aj)), JSON.stringify(a).slice(0, 200));
    a = await tool(aj, { op: 'run', command: 'sleep 1500 && echo late', timeout_sec: 1 });
    check('a command still running comes back as running after the wait', a.status === 'running' && /wait/.test(a.note || ''), JSON.stringify(a).slice(0, 200));
    const late = await tool(aj, { op: 'wait', id: a.id, timeout_sec: 10 });
    check('wait returns when it ends, with the new output', late.status === 'exited' && /late/.test(late.output), JSON.stringify(late).slice(0, 200));
    const asked = await tool(aj, { op: 'run', command: 'ask Password:', timeout_sec: 1 });
    check('a command waiting for input is running', asked.status === 'running' && /Password:/.test(asked.output), JSON.stringify(asked).slice(0, 200));
    pending = tool(aj, { op: 'ask_user', id: asked.id, message: 'GitHub 비밀번호를 입력해 주세요' }, 60000);
    const askEv = await until(() => events.find(e => e.type === 'term.ask' && e.data.id === asked.id));
    check('ask_user tells the page (term.ask with the message)', !!askEv && askEv.data.message === 'GitHub 비밀번호를 입력해 주세요' && askEv.data.conv === root, JSON.stringify(askEv && askEv.data));
    check('the terminal carries the request until it is answered', ((await call('GET', '/api/terms')).json.terms.find(t => t.id === asked.id) || {}).ask?.message === 'GitHub 비밀번호를 입력해 주세요', '');
    await call('POST', '/api/term/input', { body: { id: asked.id, data: 'hunter2\r' } });
    a = await pending;
    check('the user types; ask_user returns with what happened and the output', /got hunter2/.test(a.output) && !!a.user, JSON.stringify(a).slice(0, 240));
    const q2 = await tool(aj, { op: 'run', command: 'ask Name:', timeout_sec: 1 });
    a = await tool(aj, { op: 'ask_user', id: q2.id, message: '이름', timeout_sec: 1 });
    check('ask_user with nobody typing comes back as still waiting', a.waiting === true && a.status === 'running', JSON.stringify(a).slice(0, 200));
    pending = tool(aj, { op: 'ask_user', id: q2.id, message: '이름', timeout_sec: 30 }, 60000);
    await sleep(300);
    await call('POST', '/api/term/done', { body: { id: q2.id } });
    a = await pending;
    check('「입력 끝」 ends the wait', /입력을 마쳤다/.test(a.user || ''), JSON.stringify(a).slice(0, 200));
    a = await tool(aj, { op: 'write', id: q2.id, text: 'Kim\n' });
    check('write sends text (\\n as Enter) and returns the new output', /got Kim/.test(a.output) || /got Kim/.test((await tool(aj, { op: 'wait', id: q2.id, timeout_sec: 3 })).output || ''), JSON.stringify(a).slice(0, 200));
    const q3 = await tool(aj, { op: 'run', command: 'ask Forever:', timeout_sec: 1 });
    a = await tool(aj, { op: 'kill', id: q3.id });
    check('kill ends a command', a.status === 'exited', JSON.stringify(a).slice(0, 160));
    a = await tool(aj, { op: 'read', id: sh.id });
    check('read gives a terminal\'s output as plain text (the user\'s shell of this conversation too)', a.status === 'running' && !/\x1b/.test(a.output) && a.output.length > 0, JSON.stringify(a).slice(0, 160));
    const l = await tool(aj, { op: 'list' });
    check('list names this conversation\'s terminals', Array.isArray(l.terminals) && l.terminals.some(t => t.id === sh.id) && l.terminals.every(t => t.id), JSON.stringify(l).slice(0, 200));
    check('an unknown id is refused', /터미널 id가 아니다/.test((await tool(aj, { op: 'read', id: 'nope' })).error || ''), '');

    const dl = await call('POST', '/api/agent/delegate', { body: { jobId: aj, agent: 'codex', instruction: '시험: 한 줄로 답하라', permission: 'readonly', wait: false } });
    const child = dl.json && dl.json.childJobId;
    check('a model may not create a child from this turn', !child && !!dl.json?.error, JSON.stringify(dl.json).slice(0,200));
    r = await call('POST', '/api/agent/terminal', { body: { jobId: aj, op: 'run', command: 'echo remote' }, headers: remote });
    check('another device cannot call the tool route', r.status === 403 && !events.some(e => e.type === 'term.open' && e.data.command === 'echo remote'), `${r.status} ${r.text.slice(0, 100)}`);
    const bg = await tool(aj, { op: 'run', command: 'sleep 5000 && echo bg', timeout_sec: 1 });
    if (child) await stopTurn(child);
    await stopTurn(aj);
    const busy = (await call('GET', '/api/meta')).json.busy;
    check('a model\'s command still running after its turn holds a restart (busy names it)', bg.status === 'running' && /터미널/.test(busy) && /sleep 5000/.test(busy), JSON.stringify(busy));
    await until(() => events.find(e => e.type === 'term.update' && e.data.id === bg.id && e.data.status === 'exited'), 10000);
    check('once it ends the restart is free again', (await call('GET', '/api/meta')).json.busy === '', JSON.stringify((await call('GET', '/api/meta')).json.busy));
    const ro = await turn('readonly', '터미널 시험(읽기)', root);
    cli = await cliAsk(ro, { op: 'run', command: 'echo no' });
    check('in a read-only turn the CLI lets the tool call through without a card (the tool refuses for itself)', !cli.card && cli.behavior === 'allow', JSON.stringify(cli));
    check('a read-only turn cannot run', /읽기 전용/.test((await tool(ro, { op: 'run', command: 'echo no' })).error || ''), '');
    check('a read-only turn\'s refusal shows no card', (await cardsOf(ro)).length === 0, '');
    check('nor ask the user or write', /읽기 전용/.test((await tool(ro, { op: 'write', id: sh.id, text: 'x' })).error || '') && /읽기 전용/.test((await tool(ro, { op: 'ask_user', id: sh.id, message: 'x' })).error || ''), '');
    check('but reads', (await tool(ro, { op: 'read', id: sh.id })).status === 'running', '');
    check('a call without a running turn is refused', /실행 중인 턴/.test((await tool('j0-none', { op: 'list' })).error || ''), '');
    await stopTurn(ro);

    // ---- deleting a conversation ends its terminals ----
    fake({ args: true, delay: { claude: 100 } });
    const d0 = await call('POST', '/api/send', { body: { agent: 'claude', cwd: WORK2, mode: 'safe', text: '지울 대화', resume: false } });
    await until(async () => { const j = await call('GET', '/api/job?id=' + encodeURIComponent(d0.json && d0.json.jobId)); return j.json && j.json.status === 'done'; }, 20000);
    const conv2 = await until(async () => { const c = await call('GET', '/api/sessions'); return ((c.json && c.json.sessions) || []).map(s => ({ ...s, id: s.root })).find(x => String(x.cwd || '').toLowerCase() === WORK2.toLowerCase()); }, 20000);
    const killShell = (await call('GET', '/api/terms')).json.terms.filter(t => t.status === 'running' && t.id !== sh.id);
    for (const t of killShell) await call('POST', '/api/term/close', { body: { id: t.id } });
    const doomed = (await call('POST', '/api/term/open', { body: { conv: conv2 && conv2.id, cwd: WORK2 } })).json;
    r = await call('POST', '/api/delete', { body: { root: conv2 && conv2.id } });
    check('deleting a conversation ends and removes its terminals', r.status === 200 && (await call('GET', '/api/term?id=' + (doomed && doomed.id))).status === 404 && !!(await until(() => events.find(e => e.type === 'term.close' && e.data.id === doomed.id), 5000)), `${r.status} ${r.text.slice(0, 160)}`);
    check('the other conversation\'s shell lives on', ((await call('GET', '/api/term?id=' + sh.id)).json || {}).status === 'running', '');
  } finally {
    try { sse && sse.destroy(); } catch (e) { /* closed */ }
    try { server.kill(); } catch (e) { /* gone */ }
    await sleep(400);
    try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* in use */ }
  }
  console.log(failed ? `${failed} check(s) failed` : `all ${passed} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
