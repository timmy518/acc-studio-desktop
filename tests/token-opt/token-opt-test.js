'use strict';
// Verifies the two zero-behavioral-change token optimizations kept under Option B:
//   1. agentchat-mcp.js keeps the exact 8 tool names, schemas, enums, required fields and annotations while trimming prose.
//   2. live-view.js sends streamlined TOOLS_HEAD once per session (new, external-resume, cross-agent, 20-turn refresh, failed-turn retry) instead of repeating it on every turn, while leaving claude-mcp and handoff hooks untouched (no AGENT_CHAT_HANDED, no mcp_servers.claude.enabled=false).
// No real model is ever called (port 47855, isolated temp dirs).
const cp = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const PORT = 47855;
let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { console.log('ok  ', msg); pass++; }
  else { console.error('FAIL', msg); fail++; }
}

function req(method, p, body, port) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ host: '127.0.0.1', port: port || PORT, path: p, method, headers: { 'X-Agent-Chat': '1', ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      let s = ''; res.on('data', d => s += d);
      res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) {} resolve({ status: res.statusCode, json: j, raw: s }); });
    });
    r.on('error', reject);
    r.setTimeout(15000, () => r.destroy(new Error('timeout')));
    if (data) r.end(data); else r.end();
  });
}

const byNameOf = tools => Object.fromEntries(tools.map(t => [t.name, t]));
// the optional tools the server turns on for turns the user sent (settings) and on PCs that have them (terminal, browser), and others
const OPTIONAL_ENV = ['AGENT_CHAT_SETTINGS', 'AGENT_CHAT_TERMINAL', 'AGENT_CHAT_BROWSER', 'WORK_BRANCH_KEY', 'AGENT_CHAT_TURN_CONTEXT', 'WORK_CAP', 'WORK_CONTEXT_INDEX'];
async function mcpTools(extra) {
  const env = { ...process.env }; for (const k of OPTIONAL_ENV) delete env[k]; Object.assign(env, extra || {});
  const child = cp.spawn(process.execPath, [path.join(ROOT, 'hooks', 'agentchat-mcp.js')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
  const lines = [];
  let buf = '';
  const got = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('mcp timeout')), 5000);
    child.stdout.on('data', d => {
      buf += d.toString('utf8'); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        lines.push(JSON.parse(line));
        if (lines.length >= 2) { clearTimeout(t); resolve(lines); }
      }
    });
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  const res = await got;
  child.kill();
  return res[1].result.tools;
}
async function testMcpSchema() {
  const tools = await mcpTools();
  const names = tools.map(t => t.name);
  // reply (2026-12-09): answering a [질문 #n] that another model put into this running turn (agent-messages.js)
  const expectedNames = ['list_conversations', 'conversation_status', 'read_conversation', 'send_to_conversation', 'leave_note', 'stop_conversation', 'delegate', 'delegate_status', 'reply'];
  ok(JSON.stringify(names) === JSON.stringify(expectedNames), 'agentchat-mcp exposes exact 9 tool names in exact order');
  ok(JSON.stringify(byNameOf(tools).reply.inputSchema.required) === JSON.stringify(['id', 'message']), 'reply requires id and message');
  const byName = Object.fromEntries(tools.map(t => [t.name, t]));
  const propKeys = n => Object.keys((byName[n].inputSchema || {}).properties || {});
  ok(JSON.stringify(propKeys('list_conversations')) === JSON.stringify(['query', 'limit']), 'list_conversations schema keys preserved');
  ok(JSON.stringify(propKeys('send_to_conversation')) === JSON.stringify(['conversation', 'message', 'as_user_instruction', 'include_recent_turns', 'wait', 'timeout_sec', 'agent']), 'send_to_conversation schema keys preserved');
  ok(JSON.stringify(propKeys('delegate')) === JSON.stringify(['agent', 'instruction', 'skill', 'permission', 'files', 'model', 'effort', 'wait', 'timeout_sec']), 'delegate schema keys preserved');
  const files = byName.delegate.inputSchema.properties.files;
  ok(files.type === 'array' && !('maxItems' in files) && files.description.includes('개수 제한 없음'), 'delegate offers the full attachment list without a file count cap');
  ok(JSON.stringify(byName.delegate.inputSchema.properties.permission.enum) === JSON.stringify(['readonly', 'safe', 'auto']), 'delegate permission enum preserved');
  ok(JSON.stringify(byName.delegate.inputSchema.properties.agent.enum) === JSON.stringify(['claude', 'codex', 'antigravity']), 'delegate agent enum preserved');
  ok(JSON.stringify(byName.delegate.inputSchema.required) === JSON.stringify(['agent', 'instruction']), 'delegate required fields preserved');
  ok(byName.list_conversations.annotations.readOnlyHint === true && byName.read_conversation.annotations.readOnlyHint === true && byName.conversation_status.annotations.readOnlyHint === true && byName.delegate_status.annotations.readOnlyHint === true, 'readOnlyHint annotations preserved on all 4 read tools');
  const raw = JSON.stringify(tools);
  ok(raw.length < 3600, `agentchat-mcp schema trimmed (${raw.length} chars < 3600)`);
  ok(/cua/.test(byName.delegate.description) && /web__run/.test(byName.delegate.description) && /safe/.test(byName.delegate.description) && /1500/.test(byName.delegate.description), 'delegate description retains CUA, browser, safe permission and 1500s cap');
  // with the settings, terminal and browser tools on, they come after the 9 and leave the 9 (and their cap) as they were
  const on = await mcpTools({ AGENT_CHAT_SETTINGS: '1', AGENT_CHAT_TERMINAL: '1', AGENT_CHAT_BROWSER: '1' });
  const extra = on.slice(tools.length);
  ok(JSON.stringify(on.slice(0, tools.length)) === raw && JSON.stringify(extra.map(t => t.name)) === JSON.stringify(['settings', 'terminal', 'browser']), 'settings, terminal and browser come after the 9 tools, which stay the same (' + on.map(t => t.name).join(',') + ')');
  ok(extra.every(t => JSON.stringify(t).length < 700), `each of them stays small (${extra.map(t => t.name + ' ' + JSON.stringify(t).length).join(', ')} chars < 700)`);
}

async function runLiveViewTests(port) {
  const st = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-lvopt-'));
  const work = path.join(st, 'work');
  const codexHome = path.join(st, 'codex-home');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(path.join(st, 'state'), { recursive: true });
  fs.mkdirSync(path.join(st, 'token'), { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'config.toml'), '[mcp_servers.claude]\ncommand = "node"\nargs = ["claude-mcp.js"]\n');

  const captureLog = path.join(st, 'capture.jsonl');
  const fakeScript = path.join(st, 'cap-cli.js');
  fs.writeFileSync(fakeScript, `
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [who, ...args] = process.argv.slice(2);
if (args.includes('/usage') || args.includes('/cost') || args[0] === 'update' || args[0] === 'models') { process.exit(0); }
// Catalog discovery does not start a turn or consume the next scripted failure.
if (who === 'codex' && args[0] === 'app-server') {
  const lines = require('node:readline').createInterface({ input: process.stdin });
  lines.on('line', line => {
    const m = JSON.parse(line);
    if (m.id === undefined) return;
    if (m.method === 'initialize') console.log(JSON.stringify({ id: m.id, result: {} }));
    else if (m.method === 'model/list') console.log(JSON.stringify({ id: m.id, result: { data: [], nextCursor: null } }));
    else throw Error('Unexpected app-server method in token-opt fixture: ' + m.method);
  });
  return;
}
const LOG = process.env.AGENTS_HANDOFF_LOG;
const CAP = process.env.CAP_LOG;
const END = '<<<HANDOFF_CONTEXT_END>>>';
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(path.dirname(LOG), 'fake.json'), 'utf8')); } catch (e) {}
const after = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const resume = who === 'claude' ? after('--resume') : who === 'codex' ? after('resume') : after('--conversation');
const sid = resume && !args.includes('--fork-session') ? resume : crypto.randomUUID();
let input = '';
process.stdin.on('data', d => input += d).on('end', () => {
  let prompt = input;
  if (who === 'antigravity') { try { prompt = JSON.parse(input.trim().split('\\n')[0]).message.content; } catch (e) {} }
  fs.appendFileSync(CAP, JSON.stringify({ who, sid, resume, args, prompt, handed: process.env.AGENT_CHAT_HANDED || '', job: process.env.AGENT_CHAT_JOB || '' }) + '\\n');
  if (cfg.failNext) {
    delete cfg.failNext; fs.writeFileSync(path.join(path.dirname(LOG), 'fake.json'), JSON.stringify(cfg));
    process.stderr.write('simulated failure\\n'); process.exit(2);
  }
  const cut = prompt.lastIndexOf(END);
  const said = (cut >= 0 ? prompt.slice(cut + END.length) : prompt).trim();
  const out = o => process.stdout.write(JSON.stringify(o) + '\\n');
  if (who === 'claude') out({ type: 'system', subtype: 'init', session_id: sid });
  else if (who === 'codex') out({ type: 'thread.started', thread_id: sid });
  else out({ event: 'init', conversation_id: sid, init: { model: 'fake' } });
  const ans = who + ' ok: ' + said.slice(0, 30);
  const base = { agent: who, host: 'T', cwd: process.cwd(), project: path.basename(process.cwd()), session_id: sid };
  fs.appendFileSync(LOG, JSON.stringify({ ts: new Date(Date.now() - 50).toISOString(), ...base, role: 'user', summary: said }) + '\\n' + JSON.stringify({ ts: new Date().toISOString(), ...base, role: 'assistant', summary: ans }) + '\\n');
  if (who === 'claude') { out({ type: 'assistant', message: { model: 'fake', content: [{ type: 'text', text: ans }] } }); out({ type: 'result', subtype: 'success', is_error: false, session_id: sid, result: ans, usage: { input_tokens: 1, output_tokens: 1 } }); }
  else if (who === 'codex') { out({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: ans } }); out({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }); }
  else { out({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: ans } }); out({ event: 'result', result: { status: 'SUCCESS', response: ans, conversation_id: sid, usage: {} } }); }
  setTimeout(() => process.exit(0), 20);
});
`);

  const wrap = path.join(st, 'wrap.js');
  fs.writeFileSync(wrap, `
const path = require('path'), fs = require('fs'), cp = require('child_process');
const ST = process.env.SHARED_TEST_DIR;
if (!fs.existsSync(path.join(ST, 'handoff.jsonl'))) fs.writeFileSync(path.join(ST, 'handoff.jsonl'), '');
if (!fs.existsSync(path.join(ST, 'state', 'webchat-sessions.json'))) fs.writeFileSync(path.join(ST, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec' } }));
Object.assign(process.env, { AGENTS_HANDOFF_LOG: path.join(ST, 'handoff.jsonl'), AGENTS_STATE_DIR: path.join(ST, 'state'), LIVE_VIEW_TOKEN_DIR: path.join(ST, 'token'), AGY_PRINT: '1', AGENTS_DEFAULT_CWD: path.join(ST, 'work') });
delete process.env.AGENT_CHAT_LOOP_PID;
const real = cp.spawn;
cp.spawn = function(bin, args, opts) {
  const b = path.basename(String(bin)).toLowerCase();
  const who = /^claude/.test(b) ? 'claude' : /^codex/.test(b) ? 'codex' : /^agy/.test(b) ? 'antigravity' : null;
  if (!who) return real.apply(this, arguments);
  return real.call(this, process.execPath, [process.env.FAKE_CLI, who, ...(args || [])], opts);
};
process.argv = [process.argv[0], process.env.LV_FILE, String(process.env.LV_PORT)];
require(process.env.LV_FILE);
`);

  const startServer = async () => {
    const srv = cp.spawn(process.execPath, [wrap], {
      env: { ...process.env, SHARED_TEST_DIR: st, FAKE_CLI: fakeScript, CAP_LOG: captureLog, LV_FILE: path.join(ROOT, 'src', 'server', 'live-view.js'), LV_PORT: String(port), CODEX_HOME: codexHome },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    for (let i = 0; i < 40; i++) {
      try { const r = await req('GET', '/api/meta', null, port); if (r.status === 200) return srv; } catch (e) {}
      await new Promise(r => setTimeout(r, 150));
    }
    srv.kill();
    throw new Error('server did not start on ' + port);
  };

  const readCaps = () => fs.existsSync(captureLog) ? fs.readFileSync(captureLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const waitJob = async (jobId) => {
    for (let i = 0; i < 60; i++) {
      const r = await req('GET', '/api/job?id=' + encodeURIComponent(jobId), null, port);
      if (r.json && r.json.status === 'done') return r.json;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('job did not finish: ' + jobId);
  };

  let srv = await startServer();
  try {
    // 1) Claude Turn 1 (new session) -> includes streamlined TOOLS_HEAD
    let r1 = await req('POST', '/api/send', { agent: 'claude', text: 'turn 1 claude', cwd: work, mode: 'safe', resume: false }, port);
    await waitJob(r1.json.jobId);
    let caps = readCaps();
    const sid1 = caps[0].sid;
    ok(caps[0].prompt.includes('[창 도구]') && !caps[0].prompt.includes('컴퓨터 조작(창 목록'), 'Turn 1 includes streamlined TOOLS_HEAD without duplicated 8-tool descriptions');

    // 2) Claude Turn 2 (resume same session) -> omits TOOLS_HEAD!
    let r2 = await req('POST', '/api/send', { agent: 'claude', text: 'turn 2 claude', cwd: work, mode: 'safe', resume: true, sessionId: sid1 }, port);
    await waitJob(r2.json.jobId);
    caps = readCaps();
    ok(!caps[1].prompt.includes('[창 도구]') && caps[1].prompt === 'turn 2 claude', 'Turn 2 on resumed session omits repeated TOOLS_HEAD completely: ' + JSON.stringify(caps[1].prompt));

    // 3) Cross-agent handoff (Codex joins sid1) -> receives TOOLS_HEAD, keeps claude-mcp enabled, does NOT emit AGENT_CHAT_HANDED
    let r3 = await req('POST', '/api/send', { agent: 'codex', text: 'codex join', cwd: work, mode: 'safe', resume: true, sessionId: sid1 }, port);
    await waitJob(r3.json.jobId);
    caps = readCaps();
    const codexCap1 = caps[2];
    ok(codexCap1.prompt.includes('[창 도구]'), 'Cross-agent Codex Turn 1 receives TOOLS_HEAD');
    ok(!codexCap1.args.includes('mcp_servers.claude.enabled=false'), 'codexToolArgs keeps mcp_servers.claude enabled');
    ok(codexCap1.handed === '', 'Cross-agent turn leaves handoff hooks untouched (no AGENT_CHAT_HANDED)');

    // 4) Codex Turn 2 -> omits TOOLS_HEAD
    let r4 = await req('POST', '/api/send', { agent: 'codex', text: 'codex follow-up', cwd: work, mode: 'safe', resume: true, sessionId: sid1 }, port);
    await waitJob(r4.json.jobId);
    caps = readCaps();
    ok(!caps[3].prompt.includes('[창 도구]'), 'Codex Turn 2 omits TOOLS_HEAD');

    // 5) Claude interim turn after Codex spoke -> omits TOOLS_HEAD, keeps interim transcript, no AGENT_CHAT_HANDED
    let r5 = await req('POST', '/api/send', { agent: 'claude', text: 'claude after codex', cwd: work, mode: 'safe', resume: true, sessionId: sid1 }, port);
    await waitJob(r5.json.jobId);
    caps = readCaps();
    ok(!caps[4].prompt.includes('[창 도구]') && caps[4].prompt.includes('[그 사이 이 대화에서 오간 내용]'), 'Claude interim turn omits TOOLS_HEAD while including interim transcript');
    ok(caps[4].handed === '', 'Claude interim turn does not set AGENT_CHAT_HANDED');

    // 6) Failed Turn 1 -> retry MUST still include TOOLS_HEAD
    fs.writeFileSync(path.join(st, 'fake.json'), JSON.stringify({ failNext: true }));
    let rf1 = await req('POST', '/api/send', { agent: 'claude', text: 'will fail', cwd: work, mode: 'safe', resume: false }, port);
    await waitJob(rf1.json.jobId);
    let rf2 = await req('POST', '/api/send', { agent: 'claude', text: 'retry after fail', cwd: work, mode: 'safe', resume: false }, port);
    await waitJob(rf2.json.jobId);
    caps = readCaps();
    ok(caps[caps.length - 1].prompt.includes('[창 도구]'), 'Retry after a failed Turn 1 still receives TOOLS_HEAD');

    // 7) External session resumed for the first time in unified chat -> MUST include TOOLS_HEAD
    const extId = 'ext-app-session-1111';
    fs.appendFileSync(path.join(st, 'handoff.jsonl'),
      JSON.stringify({ ts: new Date(Date.now() - 2000).toISOString(), agent: 'claude', host: 'T', cwd: work, project: 'work', session_id: extId, role: 'user', summary: 'external hi' }) + '\n' +
      JSON.stringify({ ts: new Date(Date.now() - 1000).toISOString(), agent: 'claude', host: 'T', cwd: work, project: 'work', session_id: extId, role: 'assistant', summary: 'external reply' }) + '\n');
    let re1 = await req('POST', '/api/send', { agent: 'claude', text: 'continue external', cwd: work, mode: 'safe', resume: true, sessionId: extId }, port);
    await waitJob(re1.json.jobId);
    caps = readCaps();
    ok(caps[caps.length - 1].prompt.includes('[창 도구]'), 'External session resumed for the first time in unified chat still receives TOOLS_HEAD');

    // 8) 20-turn compaction safety-net refresh across server restart
    srv.kill();
    await new Promise(r => setTimeout(r, 400));
    const sf = path.join(st, 'state', 'webchat-sessions.json');
    const saved = JSON.parse(fs.readFileSync(sf, 'utf8'));
    ok(saved.toolsSeen && saved.toolsSeen[sid1] && saved.toolsSeen[sid1].v && saved.toolsSeen[sid1].n >= 2, 'toolsSeen persisted in webchat-sessions.json');
    saved.toolsSeen[sid1].n = 20;
    fs.writeFileSync(sf, JSON.stringify(saved, null, 1));
    srv = await startServer();
    let r20 = await req('POST', '/api/send', { agent: 'claude', text: 'turn 21 refresh', cwd: work, mode: 'safe', resume: true, sessionId: sid1 }, port);
    await waitJob(r20.json.jobId);
    caps = readCaps();
    ok(caps[caps.length - 1].prompt.includes('[창 도구]'), 'Turn 21 re-injects TOOLS_HEAD as compaction safety net');
    let r22 = await req('POST', '/api/send', { agent: 'claude', text: 'turn 22 quiet again', cwd: work, mode: 'safe', resume: true, sessionId: sid1 }, port);
    await waitJob(r22.json.jobId);
    caps = readCaps();
    ok(!caps[caps.length - 1].prompt.includes('[창 도구]'), 'Turn 22 after refresh omits TOOLS_HEAD again');
  } finally {
    try { srv.kill(); } catch (e) {}
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(st, { recursive: true, force: true });
  }
}

(async () => {
  try {
    await testMcpSchema();
    await runLiveViewTests(PORT);
  } catch (e) {
    console.error('UNCAUGHT:', e);
    fail++;
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
