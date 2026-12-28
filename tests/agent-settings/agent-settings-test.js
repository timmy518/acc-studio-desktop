'use strict';
const AK = require('../shared-conversation/agent-key'); // the turn keys the fake CLI records, for the model tool routes
// Token-free test of the models' settings tool (agentchat `settings`, src/server/agent-settings.js) in a running window:
// live-view.js as a second instance on port 47865 with the fake CLIs of tests/shared-conversation. Fake Claude turns stay running
// while the test calls /api/agent/settings the way the turn's MCP tool does: list and get; a safe turn's change waits for the
// approval card (allowed once, refused once); an auto turn changes at once, except a key that asks even then; a read-only turn
// only reads; values the screen cannot show are refused; a conversation's settings; the tool goes only to turns the user sent;
// and the page's own settings routes, now sharing the same functions, still store what they did. No model is called.
// Usage: node tests/agent-settings/agent-settings-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const MCP = path.join(__dirname, '..', '..', 'hooks', 'agentchat-mcp.js');
const PORT = 47865;
const ST = AK.useDir(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-set-')));
const WORK = path.join(ST, 'work');
fs.mkdirSync(WORK, { recursive: true });
const codexCatalog = [
  { model: 'gpt-6.3-astra', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'persistent' }] },
  { model: 'gpt-6.2-sol', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] },
];
const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ ...cfg, codexCatalog }));

let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (method, pth, body, timeout = 20000) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...AK.agentHeadersSync(pth, body), ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j, text: s }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 30000)) { const hit = await pred(); if (hit) return hit; await sleep(100); } return null; };
const argsOf = jobId => { let lines = []; try { lines = fs.readFileSync(path.join(ST, 'fake-args.jsonl'), 'utf8').split('\n').filter(Boolean); } catch (e) { return null; } const x = lines.map(l => JSON.parse(l)).find(y => y.job === jobId); return x ? x.args.join(' ') : null; };
const tool = (jobId, body, timeout) => call('POST', '/api/agent/settings', { jobId, ...body }, timeout).then(r => r.json || {});
async function turn(mode, text, sessionId) { // a fake Claude turn that stays running long enough to be driven
  const r = await call('POST', '/api/send', { agent: 'claude', cwd: WORK, mode, text, resume: false, ...(sessionId ? { sessionId } : {}) });
  const id = r.json && r.json.jobId;
  await until(async () => { const x = await tool(id, { op: 'get', key: 'parallel' }); return !x.error; }, 15000);
  await until(() => argsOf(id), 15000); // the fake writes its arguments once it has started
  return id;
}
const cardFor = jobId => call('GET', '/api/approval/list').then(r => ((r.json && r.json.pending) || []).find(a => a.jobId === jobId && a.tool === '설정 변경'));
async function setWithCard(jobId, body, allow) {
  const pending = tool(jobId, { op: 'set', ...body }, 60000);
  const card = await until(() => cardFor(jobId), 15000);
  if (card) await call('POST', '/api/approval/decide', { id: card.id, allow });
  return { card, r: await pending };
}
const meta = () => call('GET', '/api/meta').then(r => (r.json && r.json.settings) || {});
function mcpTools(env) { // the tool list agentchat-mcp.js offers with the given environment
  return new Promise(resolve => {
    const c = spawn(process.execPath, [MCP], { env: { ...process.env, AGENT_CHAT_TURN_CONTEXT: '', WORK_BRANCH_KEY: '', WORK_CAP: '', WORK_CONTEXT_INDEX: '', AGENT_CHAT_SETTINGS: '', ...env }, windowsHide: true });
    let buf = ''; c.stdout.on('data', dd => { buf += dd; for (const l of buf.split('\n')) { try { const o = JSON.parse(l); if (o.id === 2) { c.kill(); resolve(o.result.tools); } } catch (e) { /* partial */ } } });
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    setTimeout(() => { try { c.kill(); } catch (e) { /* gone */ } resolve([]); }, 8000);
  });
}

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  // ---- the MCP side: the tool appears only when the server says so ----
  const base = await mcpTools({}), withSet = await mcpTools({ AGENT_CHAT_SETTINGS: '1' });
  check('without AGENT_CHAT_SETTINGS the tool list is unchanged', base.length === 7 && !base.some(t => t.name === 'settings'), base.map(t => t.name).join(','));
  const st = withSet.find(t => t.name === 'settings');
  check('direct turns have settings and the two user prompt tools', !!st && withSet.length === 10 &&
    ['notify_user','ask_user'].every(n => withSet.filter(t => t.name === n).length === 1), withSet.map(t => t.name).join(','));
  const child = await mcpTools({ AGENT_CHAT_SETTINGS: '1', AGENT_CHAT_COMMAND:'worker' });
  check('worker sessions have no direct user messaging tools', !child.some(t => ['notify_user','ask_user'].includes(t.name)), child.map(t => t.name).join(','));
  check('its schema is small and asks only for op', st && JSON.stringify(st).length < 700 && JSON.stringify(st.inputSchema.required) === '["op"]' && JSON.stringify(st.inputSchema.properties.op.enum) === '["list","get","set"]', st ? JSON.stringify(st).length + '' : 'none');

  fake({ args: true, delay: { claude: 300 } });
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', dd => { log += dd; }); server.stderr.on('data', dd => { log += dd; });
  const up = await until(() => new RegExp(':' + PORT).test(log), 20000);
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-800)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  try {
    // ---- a conversation to work on: one short turn, then the long turns of the tests ----
    const t0 = await call('POST', '/api/send', { agent: 'claude', cwd: WORK, mode: 'safe', text: '대화 만들기', resume: false });
    const t0id = t0.json && t0.json.jobId;
    await until(async () => { const j = await call('GET', '/api/job?id=' + encodeURIComponent(t0id)); return j.json && j.json.status === 'done'; }, 20000);
    const conv = await until(async () => { const c = await call('GET', '/api/sessions'); return ((c.json && c.json.sessions) || []).map(s => ({ ...s, id: s.root })).find(x => String(x.cwd || '').toLowerCase() === WORK.toLowerCase()); }, 20000);
    const root = conv && conv.id;
    check('the first short turn made a conversation', !!root, JSON.stringify(conv).slice(0, 160));
    fake({ args: true, delay: { claude: 60000 } });

    // ---- a safe turn ----
    const s = await turn('safe', '설정 시험(안전)');
    check('a turn the user sent gets the settings tool', /"AGENT_CHAT_SETTINGS":"1"/.test(argsOf(s) || ''), (argsOf(s) || '').slice(0, 200));
    const l = await tool(s, { op: 'list' });
    const keys = (l.window || []).map(x => x.key);
    check('list gives the window settings with values and allowed values', ['defaults.codex.model', 'defaults.mode', 'parallel', 'contextResetTokens', 'agentLimits.depth', 'instructions.global'].every(k => keys.includes(k)) && (l.window || []).every(x => 'value' in x && x.allowed), keys.join(','));
    const lc = await tool(s, { op: 'list', conversation: root });
    check('list gives a named conversation\'s settings', lc.conversation && lc.conversation.id === root && lc.conversation.settings.some(x => x.key === 'conversation.name'), JSON.stringify(lc.conversation).slice(0, 200));
    check('list names what stays on the screen', Array.isArray(l.not_covered) && l.not_covered.some(x => /예약/.test(x)), '');
    check('list can be narrowed with query', (await tool(s, { op: 'list', query: '동시 실행' })).window.length === 1, '');
    const g = await tool(s, { op: 'get', key: 'parallel' });
    check('get reads one setting (default parallel 3)', g.value === 3 && /1 \| 2 \| 3 \| 4/.test(g.allowed), JSON.stringify(g));
    check('an unknown key is refused', /없는 설정/.test((await tool(s, { op: 'get', key: 'nope' })).error || ''), '');
    check('defaults.mode is marked as asking even under auto', (l.window || []).find(x => x.key === 'defaults.mode').ask === true, '');

    const a1 = await setWithCard(s, { key: 'parallel', value: '2' }, true);
    check('under safe permission a change asks the user first', !!a1.card && /모델별 동시 실행/.test(a1.card.summary) && /3 → 2/.test(a1.card.summary), JSON.stringify(a1.card || null).slice(0, 200));
    check('allowed, it is stored the way the page stores it', a1.r.ok === true && a1.r.approved_by === 'user' && (await meta()).parallel === 2, JSON.stringify(a1.r));
    const a2 = await setWithCard(s, { key: 'defaults.agent', value: 'codex' }, false);
    check('refused, nothing changes', !!a2.card && a2.r.ok === false && /허용하지 않았다/.test(a2.r.error || '') && !((await meta()).defaults || {}).agent, JSON.stringify(a2.r));
    check('a value the screen cannot show is refused (parallel 9)', /쓸 수 있는 값/.test((await tool(s, { op: 'set', key: 'parallel', value: '9' })).error || ''), '');
    check('a value the screen cannot show is refused (new-session size 300000)', /쓸 수 있는 값/.test((await tool(s, { op: 'set', key: 'contextResetTokens', value: '300000' })).error || ''), '');
    check('a missing folder is refused', /폴더가 없다/.test((await tool(s, { op: 'set', key: 'defaults.cwd', value: path.join(ST, 'nope') })).error || ''), '');
    check('a limit out of range is refused', /0~20/.test((await tool(s, { op: 'set', key: 'agentLimits.depth', value: '50' })).error || ''), '');
    check('setting the value it already has asks nothing', (await tool(s, { op: 'set', key: 'parallel', value: '2' })).unchanged === true && !(await cardFor(s)), '');

    // ---- an auto turn, in the conversation made above ----
    const a = await turn('auto', '설정 시험(자동)', root);
    const r1 = await tool(a, { op: 'set', key: 'parallel', value: '4' });
    check('under auto permission a plain key changes at once', r1.ok === true && r1.approved_by === 'auto' && (await meta()).parallel === 4 && !(await cardFor(a)), JSON.stringify(r1));
    const unlimited = await tool(a, { op: 'set', key: 'parallel', value: 'unlimited' });
    const parallel = await tool(a, { op: 'get', key: 'parallel' });
    check('unlimited survives the settings tool round trip', unlimited.ok && parallel.value === 'unlimited' &&
      parallel.allowed.includes('unlimited') && (await meta()).parallel === 'unlimited', JSON.stringify(parallel));
    await tool(a, { op: 'set', key: 'parallel', value: '4' });
    const r2 = await tool(a, { op: 'set', key: 'contextResetTokens', value: '400000' });
    check('choices given by the screen are accepted (new-session size 40만)', r2.ok === true && (await meta()).contextResetTokens === 400000, JSON.stringify(r2));
    const r3 = await setWithCard(a, { key: 'instructions.global', value: '모든 답은 한국어로.' }, true);
    check('a key that changes later prompts asks even under auto', !!r3.card && /바꿀 내용: 모든 답은 한국어로/.test(r3.card.summary) && r3.r.ok === true && ((await meta()).instructions || {}).global.text === '모든 답은 한국어로.', JSON.stringify(r3.r));
    const r4 = await setWithCard(a, { key: 'agentLimits.depth', value: '3' }, true);
    check('the delegation limits ask even under auto', !!r4.card && r4.r.ok === true && ((await meta()).agentLimits || {}).depth === 3, JSON.stringify(r4.r));
    check('0 lifts a limit again (no limit is the default)', (await setWithCard(a, { key: 'agentLimits.depth', value: '0' }, true)).r.ok === true && !((await meta()).agentLimits || {}).depth, '');
    const r5 = await tool(a, { op: 'set', key: 'defaults.agent', value: '여러 모델' });
    check('an enum value can be given by its screen label', r5.ok === true && ((await meta()).defaults || {}).agent === 'both', JSON.stringify(r5));
    const r6 = await tool(a, { op: 'set', key: 'conversation.name', value: '설정 시험 대화' });
    check('a conversation setting changes this conversation by default', r6.ok === true && (await tool(a, { op: 'get', key: 'conversation.name' })).value === '설정 시험 대화', JSON.stringify(r6));
    const r7 = await tool(a, { op: 'set', key: 'conversation.review', value: 'codex' });
    check('models cannot enable automatic review to launch work', !!r7.error && (await tool(a, { op: 'get', key: 'conversation.review' })).value !== 'codex', JSON.stringify(r7));
    check('another conversation is reached by name', (await tool(s, { op: 'get', key: 'conversation.pinned', conversation: '설정 시험 대화' })).conversation !== undefined, '');

    // ---- a read-only turn ----
    const ro = await turn('readonly', '설정 시험(읽기)');
    check('a read-only turn can read', (await tool(ro, { op: 'get', key: 'parallel' })).value === 4, '');
    check('a read-only turn cannot change', /읽기 전용/.test((await tool(ro, { op: 'set', key: 'parallel', value: '1' })).error || '') && (await meta()).parallel === 4, '');
    check('a call without a running turn is refused', /실행 중인 턴/.test((await tool('j0-none', { op: 'list' })).error || ''), '');

    // ---- the tool goes only to turns the user sent ----
    const dl = await call('POST', '/api/agent/delegate', { jobId: a, agent: 'codex', instruction: '시험: 한 줄로 답하라', permission: 'readonly', wait: false });
    const child = dl.json && dl.json.childJobId;
    check('a model may not create a child from this turn', !child && !!dl.json?.error, JSON.stringify(dl.json).slice(0,200));

    // Resolve the window default before checking model-specific reasoning levels.
    const setCodex = cfg => call('POST', '/api/setting', { defaults: { codex: cfg } });
    const codexTurn = cfg => call('POST', '/api/send', { agent: 'codex', cwd: WORK, text: 'effort', resume: false, ...cfg });
    const def = await setCodex({ model: 'gpt-6.3-astra', effort: 'persistent' });
    check('the window saves persistent for a model that advertises it', def.status === 200 && (await meta()).defaults.codex.effort === 'persistent', def.text);
    const useDefault = await codexTurn({});
    const usedArgs = useDefault.json?.jobId && await until(() => argsOf(useDefault.json.jobId), 15000);
    check('the default Codex exec receives the configured model and persistent effort', usedArgs?.includes('gpt-6.3-astra') && usedArgs.includes('model_reasoning_effort="persistent"'), usedArgs);
    const unsupported = await codexTurn({ model: 'gpt-6.2-sol', effort: 'persistent' });
    check('a model without persistent rejects an explicit request', unsupported.status === 400 && /persistent/.test(unsupported.json?.error || ''), unsupported.text);
    const incompatible = await setCodex({ model: 'gpt-6.2-sol', effort: 'persistent' });
    check('an unsupported default is refused', incompatible.status === 400, incompatible.text);
    await setCodex({ model: 'gpt-6.2-sol' });
    check('changing to an incompatible default clears persistent', (await meta()).defaults.codex.effort === '', '');
    // ---- the page's routes, now sharing the same functions ----
    check('POST /api/setting still stores (parallel 3)', (await call('POST', '/api/setting', { parallel: 3 })).status === 200 && (await meta()).parallel === 3, '');
    check('POST /api/setting still refuses a missing default folder', (await call('POST', '/api/setting', { defaults: { cwd: path.join(ST, 'nope') } })).status === 400, '');
    const nm = await call('POST', '/api/name', { root, name: '이름 경로' });
    check('POST /api/name still stores', nm.status === 200 && nm.json.name === '이름 경로', nm.text.slice(0, 120));
    const fl = await call('POST', '/api/flag', { root, pinned: true });
    check('POST /api/flag still stores', fl.status === 200 && fl.json.pinned === true && fl.json.hidden === false, fl.text.slice(0, 120));
    const rl = await call('POST', '/api/role', { root, name: '검토자', prompt: '꼼꼼히' });
    check('POST /api/role still stores', rl.status === 200 && rl.json.role && rl.json.role.name === '검토자', rl.text.slice(0, 120));
    const rv = await call('POST', '/api/review', { root, mode: 'claude', perm: 'safe' });
    check('POST /api/review still stores', rv.status === 200 && rv.json.review && rv.json.review.mode === 'claude' && rv.json.review.perm === 'safe', rv.text.slice(0, 120));
    check('POST /api/instructions still stores', (await call('POST', '/api/instructions', { scope: 'folder', cwd: WORK, text: '폴더 지시' })).status === 200 && (((await meta()).instructions || {}).folders || {})[WORK.replace(/\\/g, '/').toLowerCase()].text === '폴더 지시', '');
    check('POST /api/instructions still refuses a folder entry without cwd', (await call('POST', '/api/instructions', { scope: 'folder', text: 'x' })).status === 400, '');
    check('the folder instruction shows in the tool too', (await tool(a, { op: 'get', key: 'conversation.instructions' })).value === '폴더 지시', '');
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
  }
  await sleep(500);
  try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* busy */ }
  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} check(s) failed` : `\nall ${out.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
