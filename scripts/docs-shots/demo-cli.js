'use strict';
// Scripted stand-in for claude / codex / agy, used only by the documentation screenshots (scripts/docs-shots/capture.js).
// No model is called. capture.js copies this file into the demo folder and points CLAUDE_BIN / CODEX_BIN / AGY_BIN at small
// wrappers that run it as:  node demo-cli.js <claude|codex|antigravity> <the arguments the server passes>
//
// What a turn does comes from scenarios.json beside the shared log (world.js, in the run's language): the first scenario whose `match` is found in the request
// (and whose `agent`, when set, is this CLI) is played. Steps:
//   { think }                          a thought (Claude thinking / Codex reasoning / Antigravity thought)
//   { say }                            something said on the way
//   { exec, out, code }                a shell command and what it printed (exit code, default 0)
//   { read, out }                      a file read (relative to the working folder)
//   { grep, path, out }                a search
//   { edit, old, new }                 an edit of a file in the working folder (the file really changes)
//   { write, text }                    a new file in the working folder
//   { ask: tool, input }               an approval card (POST /api/approval/ask, as hooks/approval-mcp.js does); waits for the answer
//   { settings: key, value }           a settings change through the window (POST /api/agent/settings); waits for the answer
//   { workers: tasks, guidance? }   run selected workers, optionally send a follow-up to worker 1
//   { agent: { type, description, prompt, model, ms, steps } }   (Claude) a subagent the way Claude Code 2.1.341 prints one: the Agent
//                                      call, task_started, the agent's own messages (parent_tool_use_id) with task_progress after each
//                                      of its tool calls ({ say } { grep } { read } { exec }), task_notification and the call's result;
//                                      its record goes to <home>\.claude\projects\<folder>\<session>\subagents\ as Claude Code keeps it
//   { note, conversation }             a note (POST /api/agent/note); conversation defaults to this turn's own (AGENT_CHAT_CONV)
//   { hold: name }                     stay at work until a file release-<name> appears beside the log
//   { terminal: op, command, message, timeout_sec }   the window's terminal tool (POST /api/agent/terminal, as the MCP helper
//                                      calls it): run opens a terminal tab in the side pane, ask_user asks the user to type in the
//                                      terminal the last run opened and waits for the answer (needs an 자동 or 안전 turn)
//   { wait: ms }
// A scenario may also set: answer, fail (an error text: the turn ends failed), model, usage { input, output, cache }.
// `claude -p /usage`, `claude -p /cost`, `claude -p /context`, `claude update`, `agy models` and `agy -p /usage` are answered without a turn.
// A turn stopped from the window (POST /api/stop) is simply killed: a scenario that says part of its answer and then waits
// ({ say }, { wait }) gives a real stopped turn with the part received.
// `codex app-server` (settings.codexRunner 'appserver') plays a scenario too, over JSON-RPC as src/server/codex-appserver.js reads it:
// { think }, { say }, { read }, { exec, out | stream, chunkMs, holdAt, code } and { hold }, { wait }. An exec's output comes in pieces
// (item/commandExecution/outputDelta), one per line of `out` or one per string of `stream`, chunkMs apart (the side pane's
// 「실행 출력」 shows them as they come); holdAt: name stays at work after the pieces until release-<name> appears, then prints
// `tail` and finishes the command.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), http = require('http'), os = require('os');
const [who, ...args] = process.argv.slice(2);
const LOG = process.env.AGENTS_HANDOFF_LOG;
const DIR = path.dirname(LOG);
const END = '<<<HANDOFF_CONTEXT_END>>>';
const HOST = 'DEMO-PC';
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const after = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };

// ---- calls that are not turns ----
if (who === 'claude' && args[0] === 'auth' && args[1] === 'status') {
  out({ loggedIn: true, subscriptionType: process.env.CLAUDE_CONFIG_DIR ? 'Team' : 'Max' });
  return;
}
if (who === 'antigravity' && args.includes('--status')) { process.stdout.write('Signed in as demo@example.com (Google OAuth).'); return; }
if (args[0] === '--version') { process.stdout.write(who === 'claude' ? '9.9.9 (Claude Code)\n' : who === 'codex' ? 'codex-cli 9.9.9\n' : 'agy 9.9.9\n'); process.exit(0); }
if (who === 'claude' && args.includes('--input-format') && args.includes('--strict-mcp-config') && args.includes('--no-session-persistence')) {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (input.type !== 'control_request' || input.request?.subtype !== 'initialize') throw Error('Unexpected model discovery request');
  const models = ['default', 'fable', 'opus', 'sonnet', 'haiku'].map(value => ({
    value, displayName: value[0].toUpperCase() + value.slice(1), supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  }));
  process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success',
    request_id: input.request_id, response: { models } } }) + '\n');
  return;
}
if (who === 'antigravity' && args[0] === 'models') { process.stdout.write('gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n'); process.exit(0); }
if (who === 'antigravity' && args.includes('/usage')) { process.exit(0); }
if (who === 'claude' && args[0] === 'update') { process.stdout.write('Current version: 9.9.9\nClaude Code is up to date (9.9.9)\n'); process.exit(0); }
if (who === 'claude' && (args.includes('/usage') || args.includes('/cost'))) {
  const sid = crypto.randomUUID(), alias = after('--model') || '';
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  out({ type: 'system', subtype: 'init', session_id: sid, model: alias ? `claude-${alias}-5-5` : 'claude-opus-5-5', claude_code_version: '9.9.9' });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, session_id: sid, result: '', usage: zero, total_cost_usd: 0 });
  setTimeout(() => process.exit(0), 50);
  return;
}
// `claude -p /context --model <id>`: the window reads a Claude model's context window this way (src/server/context-usage.js), with
// no session and no model call. Answered as the real CLI does: a line with context_usage { model, raw_max_tokens } and a result
// with no turn and no tokens. Nothing goes into the shared log.
if (who === 'claude' && args.includes('/context')) {
  const sid = crypto.randomUUID(), model = after('--model') || 'claude-opus-5-5', win = 1000000;
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const text = `## Context Usage\n\n**Model:** ${model}  \n**Tokens:** 18.4k / 1m (2%)\n`;
  out({ type: 'system', subtype: 'init', session_id: sid, model, claude_code_version: '9.9.9' });
  out({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }], usage: zero }, session_id: sid, context_usage: { model, total_tokens: 18400, raw_max_tokens: win, percentage: 2 } });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, session_id: sid, result: text, usage: zero, total_cost_usd: 0 });
  setTimeout(() => process.exit(0), 50);
  return;
}

// ---- the scenario for a request (scenarios.json: { list: [scenario], fallback: { claude, codex, antigravity } }) ----
function pickScenario(said) {
  let file = {}; try { file = JSON.parse(fs.readFileSync(path.join(DIR, 'scenarios.json'), 'utf8')); } catch (e) { /* none */ }
  const list = Array.isArray(file) ? file : (file.list || []);
  const fallback = (!Array.isArray(file) && file.fallback && file.fallback[who]) || `${who === 'claude' ? 'Claude' : who === 'codex' ? 'Codex' : 'Antigravity'}가 요청을 확인했습니다.`;
  return list.find(s => (!s.agent || s.agent === who) && said.includes(s.match)) || { steps: [], answer: fallback };
}
const whatWasSaid = prompt => { const cut = prompt.lastIndexOf(END); return (cut >= 0 ? prompt.slice(cut + END.length) : prompt).trim(); };

// ---- `codex app-server`: one process per turn, JSON-RPC lines on stdin and stdout ----
if (who === 'codex' && args[0] === 'app-server') {
  let buf = '', thread = '', n = 0, guidanceReply = '';
  const reply = (id, result) => out({ id, result });
  const turnOf = async m => {
    const p = m.params || {}, said = whatWasSaid(((p.input || []).find(x => x && x.type === 'text') || {}).text || '');
    const sc = pickScenario(said), tid = 'turn-' + (++n), started = new Date().toISOString(), cwd = process.cwd();
    const model = sc.model || 'gpt-6.2-sol';
    let k = 0; const iid = () => 'item-' + n + '-' + (++k);
    const note = (method, item) => out({ method, params: { threadId: thread, turnId: tid, item } });
    reply(m.id, { turn: { id: tid, status: 'inProgress', items: [] } });
    out({ method: 'turn/started', params: { threadId: thread, turn: { id: tid, status: 'inProgress', items: [] } } });
    guidanceReply = sc.guidanceReply || '';
    if (guidanceReply) fs.writeFileSync(path.join(DIR, 'guidance-ready'), process.env.AGENT_CHAT_JOB);
    const command = async (cmd, s) => {
      const item = { type: 'commandExecution', id: iid(), command: `powershell.exe -Command '${cmd}'`, commandActions: [{ type: 'unknown', command: cmd }], cwd, status: 'inProgress' };
      note('item/started', item);
      const pieces = s.stream || String(s.out || '').split('\n').map((l, i, a) => l + (i < a.length - 1 ? '\n' : '')).filter(Boolean);
      let all = '';
      for (const piece of pieces) { await sleep(s.chunkMs || 60); all += piece; out({ method: 'item/commandExecution/outputDelta', params: { threadId: thread, turnId: tid, itemId: item.id, delta: piece } }); }
      if (s.holdAt) { const flag = path.join(DIR, 'release-' + s.holdAt); while (!fs.existsSync(flag)) await sleep(250); }
      if (s.tail) { all += s.tail; out({ method: 'item/commandExecution/outputDelta', params: { threadId: thread, turnId: tid, itemId: item.id, delta: s.tail } }); }
      await sleep(s.ms || 120);
      note('item/completed', { ...item, status: s.code ? 'failed' : 'completed', exitCode: s.code || 0, aggregatedOutput: all });
    };
    for (const s of sc.steps || []) {
      await sleep(s.pause || 180);
      if (s.think) note('item/completed', { type: 'reasoning', id: iid(), summary: [s.think], content: [] });
      else if (s.notice || s.questions) note('item/completed', { type: 'agentMessage', id: iid(), delivery: 'async',
        text: s.notice || '', questions: s.questions || null, phase: 'commentary' });
      else if (s.say) note('item/completed', { type: 'agentMessage', id: iid(), text: s.say, phase: 'commentary' });
      else if (s.exec) await command(s.exec, s);
      else if (s.read) await command(`Get-Content ${s.read}`, { out: s.out != null ? s.out : (() => { try { return fs.readFileSync(path.join(cwd, s.read), 'utf8'); } catch (e) { return ''; } })() });
      else if (s.hold) { const flag = path.join(DIR, 'release-' + s.hold); while (!fs.existsSync(flag)) await sleep(250); }
      else if (s.wait) await sleep(s.wait);
    }
    await sleep(sc.delay || 250);
    const u = sc.usage || {}, input = (u.input || 1800) + (u.cache || 42000), output = u.output || 950;
    out({ method: 'thread/tokenUsage/updated', params: { threadId: thread, turnId: tid, tokenUsage: { total: {}, last: { inputTokens: input, cachedInputTokens: u.cache || 42000, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0, totalTokens: input + output }, modelContextWindow: 258400 } } });
    const base = { agent: who, host: HOST, cwd, project: path.basename(cwd), session_id: thread };
    fs.appendFileSync(LOG, JSON.stringify({ ts: started, ...base, role: 'user', promptSource: JSON.parse(process.env.AGENT_CHAT_PROMPT_SOURCE || 'null'), summary: said }) + '\n' + JSON.stringify({ ts: new Date().toISOString(), ...base, role: 'assistant', summary: sc.answer || '' }) + '\n');
    note('item/completed', { type: 'agentMessage', id: iid(), text: sc.answer || '', phase: 'final_answer' });
    out({ method: 'turn/completed', params: { threadId: thread, turn: { id: tid, status: 'completed', error: null, items: [] } } });
    void model;
  };
  process.stdin.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let m; try { m = JSON.parse(line); } catch (e) { continue; }
      if (m.id === undefined || !m.method) continue; // notifications (initialized) and answers this stand-in never asked for
      if (m.method === 'initialize') reply(m.id, { userAgent: 'codex-cli 9.9.9' });
      else if (m.method === 'account/read') reply(m.id, { account: { type: 'chatgpt', planType: 'Pro' } });
      else if (m.method === 'account/rateLimits/read') reply(m.id, { rateLimits: {
        primary: { windowDurationMins: 300, usedPercent: 24, resetsAt: Math.floor(Date.now() / 1000) + 7800 },
        secondary: { windowDurationMins: 10080, usedPercent: 46, resetsAt: Math.floor(Date.now() / 1000) + 205000 },
      } });
      else if (m.method === 'model/list') {
        const catalog = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'models_cache.json'), 'utf8'));
        reply(m.id, { data: catalog.models.map(model => ({
          id: model.slug, model: model.slug, displayName: model.display_name,
          hidden: false, isDefault: model === catalog.models[0], defaultReasoningEffort: model.default_reasoning_level,
          supportedReasoningEfforts: model.supported_reasoning_levels.map(level => ({ reasoningEffort: level.effort })),
        })), nextCursor: null });
      }
      else if (m.method === 'thread/start' || m.method === 'thread/resume') {
        thread = m.method === 'thread/resume' ? String((m.params || {}).threadId || '') || crypto.randomUUID() : crypto.randomUUID();
        reply(m.id, { thread: { id: thread, model: 'gpt-6.2-sol' }, model: 'gpt-6.2-sol', sandbox: { type: m.params?.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite' }, approvalPolicy: (m.params || {}).approvalPolicy || 'never', approvalsReviewer: 'user' });
      } else if (m.method === 'turn/start') turnOf(m).catch(e => { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(3); });
      else if (m.method === 'turn/steer' && guidanceReply) {
        reply(m.id, { turnId: m.params.expectedTurnId });
        const tag = /^\[(?:지휘 모델의 추가 지시|Lead guidance) #(\d+) · /.exec(m.params.input[0]?.text);
        if (tag) sleep(350).then(() => post('/api/agent/reply', { id: Number(tag[1]), message: guidanceReply }))
          .then(r => { if (!r.ok) throw Error(r.error || 'No reply'); });
      } else reply(m.id, {});
    }
  }).on('end', () => setTimeout(() => process.exit(0), 20));
  return;
}

// ---- a turn ----
let input = '';
process.stdin.on('data', d => { input += d; }).on('end', () => { turn().catch(e => { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(3); }); });

function post(op, body, timeoutMs = 15 * 60 * 1000) {
  return new Promise(resolve => {
    const data = JSON.stringify({ jobId: process.env.AGENT_CHAT_JOB || '', ...body });
    const req = http.request({ host: '127.0.0.1', port: Number(process.env.AGENT_CHAT_PORT), path: op, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'X-Agent-Chat': '1', 'X-Agent-Key': process.env.AGENT_CHAT_KEY || '' } }, res => {
      let s = ''; res.on('data', c => s += c); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { resolve({ raw: s }); } });
    });
    req.on('error', e => resolve({ error: e.message }));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.end(data);
  });
}

async function turn() {
  let prompt = input;
  if (who === 'antigravity') { try { prompt = JSON.parse(input.trim().split('\n')[0]).message.content; } catch (e) { /* as it came */ } }
  const said = whatWasSaid(prompt);
  const sc = pickScenario(said);
  const resume = who === 'claude' ? after('--resume') : who === 'codex' ? after('resume') : after('--conversation');
  const sid = resume && !args.includes('--fork-session') ? resume : crypto.randomUUID();
  const started = new Date().toISOString();
  const cwd = process.cwd();
  const model = sc.model || (who === 'claude' ? 'claude-opus-5-5' : who === 'codex' ? 'gpt-6.2-sol' : 'gemini-4-neon-high');
  const u = sc.usage || {};
  const usage = { input_tokens: u.input || 1800, output_tokens: u.output || 950, cache_read_input_tokens: u.cache || 42000, cache_creation_input_tokens: 1200 };

  if (who === 'claude') out({ type: 'system', subtype: 'init', session_id: sid, model, claude_code_version: '9.9.9', tools: ['Bash', 'Read', 'Edit', 'Write', 'Grep'], permissionMode: 'default' });
  else if (who === 'codex') { out({ type: 'thread.started', thread_id: sid }); out({ type: 'turn.started' }); }
  else out({ event: 'init', conversation_id: sid, init: { model } });

  let n = 0, termId = '';
  const id = () => (who === 'codex' ? 'item_' : 'toolu_demo') + (++n);
  const assistant = content => out({ type: 'assistant', message: { model, content, usage } });
  const subTok = {}; // what the turn's subagents used, per model (the result's model_usage_since_last_result carries it beside the main loop)
  const subagent = async a => {
    const tid = id(), agentId = 'a' + crypto.randomBytes(8).toString('hex'), smodel = a.model || model, type = a.type || 'general-purpose', t0 = Date.now();
    const span = a.ms || 60000, stamp = i => new Date(Date.now() - span + Math.min(span, i * span / 8)).toISOString();
    assistant([{ type: 'tool_use', id: tid, name: 'Agent', input: { description: a.description, subagent_type: type, prompt: a.prompt } }]);
    out({ type: 'system', subtype: 'task_started', task_id: agentId, tool_use_id: tid, description: a.description, subagent_type: type, is_backgrounded: false, spawn_depth: 1, task_type: 'local_agent', session_id: sid });
    const rows = [{ type: 'user', message: { role: 'user', content: a.prompt }, timestamp: stamp(0) }];
    let tools = 0, k = 0, ctx = 16800;
    const t = subTok[smodel] || (subTok[smodel] = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, cacheCreationEphemeral5mInputTokens: 0 });
    const said = content => {
      const m = { id: 'msg_demo_' + agentId + '_' + (++k), model: smodel, content, usage: { input_tokens: 2, output_tokens: 70, cache_read_input_tokens: ctx, cache_creation_input_tokens: 1300 } };
      out({ type: 'assistant', message: m, parent_tool_use_id: tid, agent_id: agentId, subagent_type: type, session_id: sid });
      rows.push({ type: 'assistant', message: m, timestamp: stamp(rows.length) });
      t.inputTokens += 2; t.outputTokens += 70; t.cacheReadInputTokens += ctx; t.cacheCreationInputTokens += 1300; t.cacheCreationEphemeral5mInputTokens += 1300; ctx += 1300;
    };
    for (const x of a.steps || []) {
      await sleep(x.pause || 220);
      if (x.say) { said([{ type: 'text', text: x.say }]); continue; }
      if (!(x.grep || x.read || x.exec)) continue;
      const useId = id(), name = x.grep ? 'Grep' : x.read ? 'Read' : 'Bash';
      said([{ type: 'tool_use', id: useId, name, input: x.grep ? { pattern: x.grep, path: path.join(cwd, x.path || '.') } : x.read ? { file_path: path.join(cwd, x.read) } : { command: x.exec, description: x.desc || '' } }]);
      await sleep(150);
      const text = x.out != null ? x.out : x.read ? (() => { try { return fs.readFileSync(path.join(cwd, x.read), 'utf8'); } catch (e) { return ''; } })() : '';
      const m = { role: 'user', content: [{ type: 'tool_result', tool_use_id: useId, is_error: !!x.code, content: text }] };
      out({ type: 'user', message: m, parent_tool_use_id: tid, agent_id: agentId, session_id: sid });
      rows.push({ type: 'user', message: m, timestamp: stamp(rows.length) });
      tools++;
      out({ type: 'system', subtype: 'task_progress', task_id: agentId, tool_use_id: tid, description: a.description, subagent_type: type, usage: { total_tokens: ctx, tool_uses: tools, duration_ms: Date.now() - t0 }, last_tool_name: name, session_id: sid });
    }
    try {
      const dir = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), sid, 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'agent-' + agentId + '.jsonl'), rows.map(r => JSON.stringify({ ...r, isSidechain: true, agentId, sessionId: sid, cwd })).join('\n') + '\n');
      fs.writeFileSync(path.join(dir, 'agent-' + agentId + '.meta.json'), JSON.stringify({ agentType: type, description: a.description, toolUseId: tid, spawnDepth: 1, requestShape: 'foreground', model: smodel, finished: true }));
    } catch (e) { process.stderr.write('subagent record: ' + e.message + '\n'); }
    const total = ctx + 70;
    out({ type: 'system', subtype: 'task_notification', task_id: agentId, tool_use_id: tid, status: 'completed', summary: '', usage: { total_tokens: total, tool_uses: tools, duration_ms: span }, session_id: sid });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: [{ type: 'text', text: a.summary || '' }] }] }, tool_use_result: { status: 'completed', agentId, agentType: type, resolvedModel: smodel, totalDurationMs: span, totalTokens: total, totalToolUseCount: tools }, session_id: sid });
  };
  const toolCall = async (name, input, act, cmdLike) => {
    const tid = id();
    if (who === 'claude') {
      assistant([{ type: 'tool_use', id: tid, name, input }]);
      if (!sc.fast) await sleep(120);
      const r = await act();
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tid, is_error: !!r.error, content: r.out || '' }] } });
    } else if (who === 'codex') {
      if (cmdLike === 'file') {
        const item = { id: tid, type: 'file_change', changes: [{ path: path.join(cwd, input.file_path), kind: input.kind || 'update' }], status: 'in_progress' };
        out({ type: 'item.started', item });
        await sleep(120); await act();
        out({ type: 'item.completed', item: { ...item, status: 'completed' } });
      } else {
        const command = cmdLike || input.command || name;
        const item = { id: tid, type: 'command_execution', command: `powershell.exe -Command '${command}'`, commandActions: [{ type: 'unknown', command }], aggregated_output: '', status: 'in_progress' };
        out({ type: 'item.started', item });
        await sleep(120); const r = await act();
        out({ type: 'item.completed', item: { ...item, aggregated_output: r.out || '', exit_code: r.code || 0, status: r.code ? 'failed' : 'completed' } });
      }
    } else {
      await sleep(120); const r = await act();
      const tname = cmdLike === 'file' ? (input.kind === 'add' ? 'write_to_file' : 'replace_file_content') : name === 'Read' ? 'view_file' : name === 'Grep' ? 'grep_search' : 'run_command';
      const parameters = cmdLike === 'file' ? { TargetFile: path.join(cwd, input.file_path) } : name === 'Read' ? { AbsolutePath: path.join(cwd, input.file_path) } : name === 'Grep' ? { Query: input.pattern, SearchDirectory: cwd } : { CommandLine: input.command, Cwd: cwd };
      out({ event: 'step_update', step_update: { step_type: 'tool', state: r.code ? 'ERROR' : 'DONE', tool_name: tname, tool_call_id: tid, tool_info: { name: tname, parameters, output: r.out || '' } } });
    }
  };

  for (const s of sc.steps || []) {
    if (!sc.fast) await sleep(s.pause || 180);
    if (s.think) {
      if (who === 'claude') assistant([{ type: 'thinking', thinking: s.think }]);
      else if (who === 'codex') out({ type: 'item.completed', item: { id: id(), type: 'reasoning', text: s.think } });
      else out({ event: 'step_update', step_update: { step_type: 'thought', state: 'DONE', thought: s.think } });
    } else if (s.say) {
      if (who === 'claude') assistant([{ type: 'text', text: s.say }]);
      else if (who === 'codex') out({ type: 'item.completed', item: { id: id(), type: 'agent_message', text: s.say } });
      else out({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: s.say + '\n\n' } });
    } else if (s.exec) {
      await toolCall('Bash', { command: s.exec, description: s.desc || '' }, async () => { await sleep(s.ms || 300); return { out: s.out || '', code: s.code || 0, error: !!s.code }; }, s.exec);
    } else if (s.read) {
      const text = s.out != null ? s.out : (() => { try { return fs.readFileSync(path.join(cwd, s.read), 'utf8'); } catch (e) { return ''; } })();
      await toolCall('Read', { file_path: who === 'claude' ? path.join(cwd, s.read) : s.read }, async () => ({ out: text }), who === 'codex' ? `Get-Content ${s.read}` : undefined);
    } else if (s.grep) {
      await toolCall('Grep', { pattern: s.grep, path: who === 'claude' ? path.join(cwd, s.path || '.') : (s.path || '.') }, async () => ({ out: s.out || '' }), who === 'codex' ? `rg -n "${s.grep}" ${s.path || '.'}` : undefined);
    } else if (s.edit || s.write) {
      const rel = s.edit || s.write, abs = path.join(cwd, rel);
      const act = async () => {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        if (s.write) fs.writeFileSync(abs, s.text);
        else { const cur = fs.readFileSync(abs, 'utf8'); fs.writeFileSync(abs, cur.split(s.old).join(s.new)); }
        return { out: `The file ${abs} has been updated successfully.` };
      };
      if (who === 'claude') await toolCall(s.write ? 'Write' : 'Edit', s.write ? { file_path: abs, content: s.text } : { file_path: abs, old_string: s.old, new_string: s.new }, act);
      else await toolCall('edit', { file_path: rel, kind: s.write ? 'add' : 'update' }, act, 'file');
    } else if (s.ask) {
      const r = await post('/api/approval/ask', { tool_name: s.ask, input: s.input || {} });
      if (s.then && r.behavior === 'allow') await toolCall('Bash', { command: s.input.command }, async () => ({ out: s.then }), s.input.command);
    } else if (s.settings) {
      await post('/api/agent/settings', { op: 'set', key: s.settings, value: s.value });
    } else if (s.agent && who === 'claude') {
      await subagent(s.agent);
    } else if (s.workers) {
      const lead = '/api/agent/command_workers';
      const reply = await post(lead, { op: 'run', tasks: s.workers, wait: !s.guidance });
      if (!reply.ok) throw Error(reply.error || 'Workers failed');
      if (s.guidance) {
        // Let the real server deliver to this demo worker and relay its
        // answer. Neither side draws rows or injects text into the page.
        const id = reply.workers[0].id, ready = path.join(DIR, 'guidance-ready');
        for (let n = 0; n < 120 && (!fs.existsSync(ready) || fs.readFileSync(ready, 'utf8') !== id); n++) await sleep(100);
        const sent = await post(lead, { op: 'message', id, message: s.guidance });
        if (!sent.ok) throw Error(sent.error || 'Guidance failed');
        const answer = await post('/api/agent/msg_wait', { id: sent.messageId, timeout_sec: 12 });
        if (answer.state !== 'answered') throw Error(answer.error || 'Missing acknowledgement');
        const done = await post(lead, { op: 'wait' });
        if (!done.ok) throw Error(done.error || 'Workers failed');
      }
    } else if (s.note) {
      const r = await post('/api/agent/note', { conversation: s.conversation || process.env.AGENT_CHAT_CONV || sid, message: s.note });
      if (r.error) process.stderr.write('note: ' + r.error + '\n');
    } else if (s.terminal) {
      const body = { op: s.terminal, ...(s.command ? { command: s.command } : {}), ...(s.message ? { message: s.message } : {}), ...(s.timeout_sec ? { timeout_sec: s.timeout_sec } : {}), ...(s.terminal !== 'run' && termId ? { id: termId } : {}) };
      const act = async () => { const r = await post('/api/agent/terminal', body); if (s.terminal === 'run' && r.id) termId = r.id; if (r.error) process.stderr.write('terminal: ' + r.error + '\n'); return { out: JSON.stringify(r).slice(0, 2000), error: !!r.error }; };
      if (who === 'claude') await toolCall('mcp__agentchat__terminal', body, act); else await act();
    } else if (s.hold) {
      const flag = path.join(DIR, 'release-' + s.hold);
      while (!fs.existsSync(flag)) await sleep(250);
    } else if (s.wait) await sleep(s.wait);
  }
  await sleep(sc.delay || 250);

  const answer = sc.answer || '';
  const base = { agent: who, host: HOST, cwd, project: path.basename(cwd), session_id: sid };
  const rec = [JSON.stringify({ ts: started, ...base, role: 'user', promptSource: JSON.parse(process.env.AGENT_CHAT_PROMPT_SOURCE || 'null'), summary: said })];
  if (!sc.fail) rec.push(JSON.stringify({ ts: new Date().toISOString(), ...base, role: 'assistant', summary: answer }));
  fs.appendFileSync(LOG, rec.join('\n') + '\n');
  if (sc.rateLimit && who === 'claude') out({ type: 'rate_limit_event', rate_limit_info: sc.rateLimit, uuid: crypto.randomUUID(), session_id: sid });

  if (sc.fail) {
    if (who === 'claude') out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sid, result: sc.fail, usage });
    else if (who === 'codex') out({ type: 'turn.failed', error: { message: sc.fail } });
    else out({ event: 'result', result: { status: 'ERROR', error: sc.fail, conversation_id: sid, usage: {} } });
    setTimeout(() => process.exit(1), 50);
    return;
  }
  // per model since the last result, as Claude Code 2.1.341 reports it: the main loop's model (its own usage) and the subagents' models
  const since = Object.keys(subTok).length ? { ...subTok } : null;
  if (since) { const own = since[model] || { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, cacheCreationEphemeral5mInputTokens: 0 }; since[model] = { ...own, inputTokens: own.inputTokens + usage.input_tokens, outputTokens: own.outputTokens + usage.output_tokens, cacheReadInputTokens: own.cacheReadInputTokens + usage.cache_read_input_tokens, cacheCreationInputTokens: own.cacheCreationInputTokens + usage.cache_creation_input_tokens }; }
  if (who === 'claude') { assistant([{ type: 'text', text: answer }]); out({ type: 'result', subtype: 'success', is_error: false, session_id: sid, result: answer, usage, total_cost_usd: 0, ...(since ? { model_usage_since_last_result: since } : {}) }); }
  else if (who === 'codex') { out({ type: 'item.completed', item: { id: id(), type: 'agent_message', text: answer } }); out({ type: 'turn.completed', usage: { input_tokens: usage.input_tokens + usage.cache_read_input_tokens, cached_input_tokens: usage.cache_read_input_tokens, output_tokens: usage.output_tokens } }); }
  else { out({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: answer, usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, cache_read_tokens: usage.cache_read_input_tokens } } }); out({ event: 'result', result: { status: 'SUCCESS', response: answer, conversation_id: sid, usage: {} } }); }
  setTimeout(() => process.exit(0), 50);
}
