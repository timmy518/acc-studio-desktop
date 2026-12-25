'use strict';
// Token-free test of how the window shows Claude subagents (version 1.6.0, src/server/claude-subagents.js):
// - a subagent's steps sit under its Agent call, which carries the figures Claude Code reports (status, tool uses, tokens, time);
// - its text is not taken for the answer, and a turn with a background agent (two result lines) ends with both;
// - the usage ledger keeps what a turn used outside its main loop per model, and the usage panel counts it on rows of its own;
// - the 「보조 세션」 list and log show Claude subagents read from their files (with what each used in all).
// The fake Claude CLI of tests/shared-conversation replays the stream lines a real Claude Code 2.1.341 printed (stream-foreground.json
// and stream-background.json, recorded with small Haiku runs on 2026-12-11). No model is called. Port 47879, or SUBAGENTS_TEST_PORT on a shared PC.
// Usage: node tests/subagents/subagents-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const PORT = Number(process.env.SUBAGENTS_TEST_PORT || 47879);
const FG = require('./stream-foreground.json'), BG = require('./stream-background.json');
let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 10000)) { const hit = await pred(); if (hit) return hit; await sleep(100); } return null; };
const call = (method, pth, body) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout: 8000 }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const near = (a, b, tol) => Math.abs(a - b) <= (tol || 0.002);
const events = [];
const listen = () => http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, res => {
  let buf = '';
  res.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (chunk.match(/^event: (.*)$/m) || [])[1]; const data = (chunk.match(/^data: (.*)$/m) || [])[1]; if (!ev) continue; try { events.push({ ev, d: JSON.parse(data) }); } catch (e) { /* skip */ } } });
  res.on('error', () => {});
}).on('error', () => {});
const of = (jobId, ev) => events.filter(e => e.ev === ev && e.d && e.d.jobId === jobId).map(e => e.d);
const lastSteps = jobId => { const m = new Map(); for (const d of of(jobId, 'job.step')) m.set(d.step.n, d.step); return [...m.values()].sort((a, b) => a.n - b.n); };

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-subagents-'));
  for (const d of ['state', 'work', 'cfg', 'profile']) fs.mkdirSync(path.join(ST, d), { recursive: true });
  fs.writeFileSync(path.join(ST, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec' } }));
  const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify({ delay: { claude: 100 }, ...cfg }));
  fake({ claudeLines: FG.lines, claudeResults: FG.results });
  const env = { ...process.env }; for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC)/i.test(k)) delete env[k];
  const profile = path.join(ST, 'profile'); // the subagent files below live in this home folder, not the real one
  Object.assign(env, { SHARED_TEST_DIR: ST, CLAUDE_CONFIG_DIR: path.join(ST, 'cfg'), CLAUDE_AUTO_UPDATE: '0', CLAUDE_PROBE_START_MS: '600000', USERPROFILE: profile, HOME: profile });
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  if (!await until(() => new RegExp(':' + PORT).test(log), 15000)) { console.error('the test instance did not start:\n' + log.slice(-600)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  listen(); await sleep(300);
  const ledger = jobId => { try { return fs.readFileSync(path.join(ST, 'state', 'usage.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).find(r => r.jobId === jobId) || null; } catch (e) { return null; } };
  const turn = async text => {
    const sent = (await call('POST', '/api/send', { agent: 'claude', model: 'haiku', text, cwd: path.join(ST, 'work'), mode: 'safe', resume: false })).json || {};
    const done = await until(() => of(sent.jobId, 'job.done')[0], 20000);
    await until(() => ledger(sent.jobId), 5000);
    return { id: sent.jobId, done, session: (of(sent.jobId, 'job.session')[0] || {}).sessionId };
  };
  try {
    // ---- a foreground subagent ----
    const fg = await turn('하위 에이전트 시험 · 전경');
    check('foreground: the turn finished', fg.done && fg.done.ok === true, JSON.stringify(fg.done && { ok: fg.done.ok, error: fg.done.error }));
    let steps = lastSteps(fg.id);
    const agent = steps.find(s => s.tool === 'Agent' && !s.parent);
    check('foreground: the Agent call is one step of the turn', !!agent, JSON.stringify(steps.map(s => [s.tool, s.parent])));
    const sub = (agent && agent.sub) || {};
    check('foreground: its step carries the figures Claude Code reported (done, 1 tool use, 24,187 tokens, 3.4 s)', sub.st === 'done' && sub.tools === 1 && sub.tok === 24187 && sub.ms === 3407, JSON.stringify(sub));
    check('foreground: … and who ran it (general-purpose on Opus 5.5, its agent id)', sub.type === 'general-purpose' && sub.model === 'Opus 5.5' && sub.agent === 'af0673098350daec9', JSON.stringify(sub));
    check('foreground: the Agent step itself ended done', agent && agent.state === 'done', agent && agent.state);
    const glob = steps.find(s => s.tool === 'Glob');
    check('foreground: the subagent\'s own tool call sits under the Agent call', glob && agent && glob.parent === agent.id && glob.state === 'done', JSON.stringify(glob));
    check('foreground: the answer is the result\'s text', fg.done && fg.done.finalText === '2', JSON.stringify(fg.done && fg.done.finalText));
    const r1 = ledger(fg.id) || {};
    check('foreground: the ledger keeps the main loop\'s own usage as before', r1.input === 4 && r1.cached === 48526 && r1.cache_write === 13419 && r1.output === 275 && r1.model === 'claude-haiku-5-5', JSON.stringify({ i: r1.input, c: r1.cached, w: r1.cache_write, o: r1.output, m: r1.model }));
    const o1 = ((r1.sub || {}).models || {})['claude-opus-5-5'] || {};
    check('foreground: … and what the turn used outside it, per model (the subagent\'s Opus calls)', r1.sub && r1.sub.n === 1 && o1.n === 1 && o1.input === 4 && o1.cached === 22758 && o1.cache_write === 24182 && o1.output === 55 && o1.cw5m === 24182, JSON.stringify(r1.sub));
    check('foreground: the main model has nothing left outside the main loop', r1.sub && !r1.sub.models['claude-haiku-5-5'], JSON.stringify(r1.sub && r1.sub.models));
    const stepFile = path.join(ST, 'state', 'steps', String(fg.session).replace(/[^\w.-]+/g, '_') + '.jsonl');
    const kept = (() => { try { return JSON.parse(fs.readFileSync(stepFile, 'utf8').trim().split('\n').pop()); } catch (e) { return null; } })();
    const keptAgent = kept && kept.steps.find(s => s.tool === 'Agent');
    check('foreground: the recorded steps keep the grouping and the figures (for the card after a reload)', keptAgent && keptAgent.sub && keptAgent.sub.tok === 24187 && kept.steps.some(s => s.tool === 'Glob' && s.parent === keptAgent.id), JSON.stringify(kept && kept.steps.map(s => [s.tool, s.parent, !!s.sub])));
    const summary = ((await call('GET', '/api/steps?view=summary&session=' + encodeURIComponent(fg.session))).json || {}).records || [];
    const own = kept ? kept.steps.filter(s => !s.parent).length : -1;
    check('foreground: the folded card counts the turn\'s own steps ("Steps · n steps"), not the subagent\'s', summary.length && summary[summary.length - 1].stepCount === own && own < kept.steps.length, JSON.stringify({ stepCount: summary.length && summary[summary.length - 1].stepCount, own, all: kept && kept.steps.length }));

    // Claude transcripts that are not conversations of this window (the list reads them like the desktop app's sessions): a check run
    // by hand (`claude -p /cost` without --no-session-persistence leaves a transcript with no conversation; it was listed as an empty
    // "(제목 없음)"), a `claude -p` conversation a script ran (entrypoint sdk-cli), a desktop app session (listed) and one whose first
    // message is a command (its title comes from its first answer).
    const tdir = path.join(profile, '.claude', 'projects', 'C--fake-elsewhere'); fs.mkdirSync(tdir, { recursive: true });
    const tline = (o, i) => JSON.stringify({ parentUuid: null, isSidechain: false, cwd: 'C:\\fake\\elsewhere', sessionId: 'x', version: '2.1.341', timestamp: new Date(Date.now() - 60000 + i * 1000).toISOString(), ...o });
    const transcript = (id, rows) => fs.writeFileSync(path.join(tdir, id + '.jsonl'), rows.map(tline).join('\n') + '\n');
    const T_COST = '11111111-1111-4111-8111-111111111111', T_SDK = '22222222-2222-4222-8222-222222222222', T_APP = '33333333-3333-4333-8333-333333333333', T_CMD = '44444444-4444-4444-8444-444444444444';
    transcript(T_COST, [{ type: 'queue-operation', operation: 'enqueue', content: '/cost' }, { type: 'user', entrypoint: 'sdk-cli', isMeta: true, message: { role: 'user', content: '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>' } }, { type: 'user', entrypoint: 'sdk-cli', message: { role: 'user', content: '<command-name>/usage</command-name>\n<command-message>usage</command-message>\n<command-args></command-args>' } }, { type: 'system', subtype: 'local_command', entrypoint: 'sdk-cli', content: '<local-command-stdout>You are currently using your subscription.</local-command-stdout>' }]);
    transcript(T_SDK, [{ type: 'user', entrypoint: 'sdk-cli', message: { role: 'user', content: 'Use the Agent tool exactly once and reply with the number only.' } }, { type: 'assistant', entrypoint: 'sdk-cli', message: { id: 'm1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: '2' }] } }]);
    transcript(T_APP, [{ type: 'user', entrypoint: 'claude-desktop', message: { role: 'user', content: '데스크톱 앱에서 시작한 대화' } }, { type: 'assistant', entrypoint: 'claude-desktop', message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: '네, 이어서 하겠습니다.' }] } }]);
    transcript(T_CMD, [{ type: 'user', entrypoint: 'claude-desktop', message: { role: 'user', content: '<command-name>/review</command-name>' } }, { type: 'assistant', entrypoint: 'claude-desktop', message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: '검토 결과부터 말씀드리면 문제는 두 곳입니다.' }] } }]);
    const listed = (((await call('GET', '/api/sessions')).json || {}).sessions || []);
    const rowOf = id => listed.find(c => (c.members || []).includes(id));
    check('list: a slash-command run with no conversation in it is not a conversation (no more empty "(제목 없음)")', !rowOf(T_COST), JSON.stringify(rowOf(T_COST)));
    check('list: a `claude -p` conversation this window did not run is not listed (a test or script on this PC)', !rowOf(T_SDK), JSON.stringify(rowOf(T_SDK)));
    check('list: a desktop app session is still listed, with its first message as its title', rowOf(T_APP) && rowOf(T_APP).title === '데스크톱 앱에서 시작한 대화', JSON.stringify(rowOf(T_APP)));
    check('list: a session that began with a command takes its first answer as its title', rowOf(T_CMD) && rowOf(T_CMD).title === '검토 결과부터 말씀드리면 문제는 두 곳입니다.', JSON.stringify(rowOf(T_CMD) && rowOf(T_CMD).title));
    check('list: this window\'s own Claude turns are listed as before', !!rowOf(fg.session), 'the foreground turn\'s conversation is missing');

    // subagent files for the 「보조 세션」 list: written now, found after the next turn's end makes the list look again
    const sdir = path.join(profile, '.claude', 'projects', 'C--fake-project', fg.session, 'subagents');
    fs.mkdirSync(sdir, { recursive: true });
    const at = s => new Date(Date.parse('2026-12-11T00:00:00Z') + s * 1000).toISOString();
    const rows = [
      { type: 'user', message: { role: 'user', content: 'Count the txt files here.\nReply with the number only.' }, timestamp: at(0) },
      { type: 'assistant', message: { id: 'msg_1', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_g', name: 'Glob', input: { pattern: '*.txt' } }], usage: { input_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 22758, output_tokens: 16 } }, timestamp: at(1) },
      { type: 'assistant', message: { id: 'msg_1', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'ls', description: 'List files' } }], usage: { input_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 22758, output_tokens: 52 } }, timestamp: at(1) },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_g', content: 'a.txt\nb.txt' }, { type: 'tool_result', tool_use_id: 'toolu_b', is_error: true, content: 'not found' }] }, timestamp: at(2) },
      { type: 'assistant', message: { id: 'msg_2', model: 'claude-opus-5-5', content: [{ type: 'text', text: '2' }], usage: { input_tokens: 2, cache_read_input_tokens: 22758, cache_creation_input_tokens: 1424, output_tokens: 3 } }, timestamp: at(4) },
    ];
    fs.writeFileSync(path.join(sdir, 'agent-a1111111111111111.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(sdir, 'agent-a1111111111111111.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'count txt files', toolUseId: 'toolu_x', spawnDepth: 1, requestShape: 'foreground', model: 'claude-opus-5-5', finished: true }));

    // ---- a background subagent: two result lines ----
    fake({ claudeLines: BG.lines, claudeResults: BG.results });
    const bg = await turn('하위 에이전트 시험 · 백그라운드');
    check('background: the turn finished', bg.done && bg.done.ok === true, JSON.stringify(bg.done && { ok: bg.done.ok, error: bg.done.error }));
    check('background: the answer has both results\' text (the first waits for the agent, the second answers its notice)', bg.done && bg.done.finalText === 'started\n\n2', JSON.stringify(bg.done && bg.done.finalText));
    check('background: the second init line does not announce the session again', of(bg.id, 'job.session').length === 1, String(of(bg.id, 'job.session').length));
    steps = lastSteps(bg.id);
    const ag = steps.find(s => s.tool === 'Agent' && !s.parent), bsub = (ag && ag.sub) || {};
    check('background: the Agent step ends with the agent\'s notice, not when its call returned', ag && ag.state === 'done' && bsub.st === 'done' && bsub.bg === true, JSON.stringify({ state: ag && ag.state, sub: bsub }));
    check('background: the notice\'s figures (1 tool use, 22,597 tokens, 3.0 s)', bsub.tools === 1 && bsub.tok === 22597 && bsub.ms === 2962, JSON.stringify(bsub));
    const said = steps.find(s => s.kind === 'say' && s.parent && ag && s.parent === ag.id);
    check('background: the subagent\'s own words are a step under its call', !!said && said.label === '2', JSON.stringify(steps.filter(s => s.parent).map(s => [s.kind, s.label])));
    check('background: … and not part of the live answer text (only the main loop\'s "2")', of(bg.id, 'job.text').filter(d => d.text === '2').length === 1, JSON.stringify(of(bg.id, 'job.text').map(d => d.text)));
    const r2 = ledger(bg.id) || {};
    check('background: the main loop\'s usage is the sum of both results', r2.input === 8 && r2.cached === 82740 && r2.cache_write === 11310 && r2.output === 284 && r2.turns === 3, JSON.stringify({ i: r2.input, c: r2.cached, w: r2.cache_write, o: r2.output, t: r2.turns }));
    const o2 = ((r2.sub || {}).models || {})['claude-opus-5-5'] || {};
    check('background: the subagent\'s calls are outside it (since_last_result of the first result covered both turns)', r2.sub && r2.sub.n === 1 && o2.input === 4 && o2.cached === 21168 && o2.cache_write === 22592 && o2.output === 55 && !r2.sub.models['claude-haiku-5-5'], JSON.stringify(r2.sub));

    // ---- the usage panel ----
    const u = (await call('GET', '/api/usage?days=7')).json || {};
    const cs = ((u.totals || {}).today || {}).claude_sub || {}, cm = ((u.totals || {}).today || {}).claude || {};
    check('usage: subagents are counted on a row of their own (2 agents, their tokens)', cs.agents === 2 && cs.turns === 2 && cs.cached === 22758 + 21168 && cs.output === 110, JSON.stringify(cs));
    check('usage: the Claude row keeps the main loop only', cm.turns === 2 && cm.cached === 48526 + 82740, JSON.stringify(cm));
    check('usage: the two rows share the CLI\'s cost of the turns (it covers the subagents)', near(cm.cost + cs.cost, 0.12988456 + 0.1215418, 0.003) && cs.cost > cm.cost, JSON.stringify({ main: cm.cost, sub: cs.cost }));
    const mrow = (u.models || []).find(m => m.sub && m.agent === 'claude' && m.model === 'claude-opus-5-5');
    check('usage: the per-model table has a subagent row for Opus with its agents', mrow && mrow.agents === 2 && mrow.cached === 22758 + 21168, JSON.stringify(mrow));
    const dayRow = (u.days || []).slice(-1)[0] || {};
    check('usage: the day\'s row counts the subagents too', dayRow.claude_sub && dayRow.claude_sub.agents === 2, JSON.stringify(dayRow.claude_sub));

    // ---- the 「보조 세션」 list and log ----
    const list = (await call('GET', '/api/sessions')).json || {};
    const conv = (list.sessions || []).find(c => (c.members || []).includes(fg.session));
    const kid = conv && (conv.childSessions || []).find(c => c.agent === 'claude');
    check('helpers: the conversation lists the Claude subagent found on disk', kid && kid.id === 'a1111111111111111' && kid.name === 'count txt files' && kid.type === 'general-purpose' && kid.model === 'Opus 5.5', JSON.stringify(conv && conv.childSessions));
    const page = conv ? (await call('GET', `/api/child-session-log?root=${encodeURIComponent(conv.root)}&session=a1111111111111111&cursor=0`)).json || {} : {};
    const evs = (page.events || []).map(e => e.step || {});
    check('helpers: the log starts with the task it was given', evs[0] && evs[0].kind === 'say' && /Count the txt files here\./.test(evs[0].label) && !/Reply/.test(evs[0].label), JSON.stringify(evs[0]));
    check('helpers: its tool calls are rows, a failed one marked failed', evs.some(s => s.tool === 'Glob' && s.state === 'done') && evs.some(s => s.tool === 'Bash' && s.state === 'fail' && s.label === 'List files'), JSON.stringify(evs));
    check('helpers: its last words are a row', evs.some(s => s.kind === 'say' && s.label === '2'), JSON.stringify(evs.map(s => s.label)));
    const iu = (page.info || {}).usage || {};
    check('helpers: what it used in all, one call per message id with the largest figures (2 calls, 55 output)', iu.calls === 2 && iu.input === 4 && iu.cached === 22758 && iu.cache_write === 24182 && iu.output === 55, JSON.stringify(iu));
    check('helpers: who it is and how it ended', page.info && page.info.st === 'done' && page.info.model === 'Opus 5.5' && page.info.type === 'general-purpose' && page.info.tools === 2 && page.info.ms === 4000, JSON.stringify(page.info));
    const wrong = await call('GET', `/api/child-session-log?root=not-this-one&session=a1111111111111111&cursor=0`);
    check('helpers: another conversation cannot read it', wrong.status === 404, String(wrong.status));
    const bad = await call('GET', `/api/child-session-log?root=${encodeURIComponent(conv ? conv.root : '')}&session=${encodeURIComponent('..\\..\\x')}&cursor=0`);
    check('helpers: an id the list did not give is refused', bad.status === 404, String(bad.status));
    // a new conversation's first turn, still running: nothing in the log or in `created` yet, only its transcript (sdk-cli) lists it
    fake({ delay: { claude: 4000 } });
    const slow = (await call('POST', '/api/send', { agent: 'claude', text: '아직 도는 새 대화', cwd: path.join(ST, 'work'), mode: 'safe', resume: false })).json || {};
    const slowSid = (await until(() => of(slow.jobId, 'job.session')[0], 8000) || {}).sessionId;
    if (slowSid) transcript(slowSid, [{ type: 'user', entrypoint: 'sdk-cli', message: { role: 'user', content: '아직 도는 새 대화' } }]);
    const during = (((await call('GET', '/api/sessions')).json || {}).sessions || []).find(c => (c.members || []).includes(slowSid));
    check('list: a new conversation whose first turn is still running is listed (its `claude -p` session is this window\'s)', !!slowSid && !!during && !of(slow.jobId, 'job.done').length, JSON.stringify({ slowSid, during: !!during, done: of(slow.jobId, 'job.done').length }));
    await until(() => of(slow.jobId, 'job.done')[0], 15000);
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
    await sleep(300);
    try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* a file still held */ }
  }
  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} check(s) failed` : `\nall ${out.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
