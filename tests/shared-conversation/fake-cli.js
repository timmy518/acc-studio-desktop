'use strict';
// Stands in for claude / codex / agy in a test instance of live-view.js: prints what the real CLI prints for one short turn and
// records the turn in the test log the way the hooks do (the request at its own time, written when the turn ends). No model is called.
//   node fake-cli.js <claude|codex|antigravity> <the arguments the server passes>
// fake.json beside the test log (optional): { "delay": { "claude": 900 }, "fail": ["claude"], "args": true }
//   fail = exit before a session exists; args = write the arguments of every call to fake-args.jsonl beside the log
//   env = [names]: write those environment variables of every call to fake-env.jsonl beside the log
//   "rateLimit": { …rate_limit_info… } = a Claude turn prints a rate_limit_event line with it before its result, as the real CLI does
//   "usage": { …utilization… } / "usageFail": true = what `claude -p /usage` does (see below)
//   "ctxTokens": n or { claude, codex } = the context each model call reports; "contextWindow" / "contextTokens" / "contextFail" =
//   what `claude -p /context` reports (see below); "codexWindow", "codexModel" = what `codex app-server` reports (see below)
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [who, ...args] = process.argv.slice(2);
const LOG = process.env.AGENTS_HANDOFF_LOG;
const END = '<<<HANDOFF_CONTEXT_END>>>';
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(path.dirname(LOG), 'fake.json'), 'utf8')); } catch (e) { /* defaults */ }
// Packaged servers probe the binary before recording the first turn. Like a
// real CLI, a version query must never create a session or append an answer.
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write((cfg.cliVersion || '9.9.9') + '\n');
  return;
}
const accountHome = who === 'codex' ? process.env.CODEX_HOME : who === 'claude' ? process.env.CLAUDE_CONFIG_DIR : '';
const mockLogin = path.join(accountHome || path.dirname(LOG), 'fake-login-' + who);
function signedIn() { return fs.existsSync(mockLogin) ? fs.readFileSync(mockLogin, 'utf8') === 'yes' : !accountHome; }
if (cfg.accounts && ['auth', 'login', 'logout'].includes(args[0])) {
  const identityFile = mockLogin + '-identity';
  if (args.includes('status') || args.includes('--status')) {
    if (who === 'claude') console.log(JSON.stringify({ loggedIn: signedIn(), subscriptionType: 'Max', privateData: 'NEVER-EMIT' }));
    else if (who === 'antigravity' && signedIn()) {
      const name = fs.existsSync(identityFile) ? fs.readFileSync(identityFile, 'utf8') : 'first';
      console.log('Signed in as ' + name + '@local.test (Google OAuth).');
    }
    else console.log(signedIn() ? 'Signed in' : 'Signed out');
    process.exitCode = signedIn() ? 0 : 1;
  } else {
    console.log('NEVER-EMIT');
    setTimeout(() => {
      if (who === 'antigravity' && args[0] === 'login') fs.writeFileSync(identityFile, cfg.agyLogin || 'second');
      fs.writeFileSync(mockLogin, args.includes('logout') ? 'no' : 'yes');
    }, cfg.signInDelay || 5);
  }
  return;
}
if (who === 'claude' && args.includes('--input-format') && args.includes('--strict-mcp-config') && args.includes('--no-session-persistence')) {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (input.type !== 'control_request' || input.request?.subtype !== 'initialize') throw Error('Unexpected model discovery request');
  const models = cfg.claudeCatalog || ['default', 'fable', 'opus', 'sonnet', 'haiku'].map(value => ({
    value, displayName: value[0].toUpperCase() + value.slice(1), supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  }));
  process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success',
    request_id: input.request_id, response: { models } } }) + '\n');
  return;
}
if (who === 'antigravity' && args[0] === 'models') {
  process.stdout.write(cfg.agyCatalog ?? 'gemini-test\tGemini Test\n');
  return;
}
if (who === 'antigravity' && args.includes('/usage')) {
  if (typeof cfg.agyQuotaText === 'string') process.stdout.write(cfg.agyQuotaText);
  return;
}
const delay = Number((cfg.delay || {})[who] || 500);
const usageCheck = who === 'claude' && args.includes('/usage');
const costCheck = who === 'claude' && args.includes('/cost'); // the server reading which model an alias stands for (see below)
const contextCheck = who === 'claude' && args.includes('/context'); // the server reading a Claude model's context window (see below)
const updateRun = who === 'claude' && args[0] === 'update'; // the server's daily `claude update` (see below)
// An app-server process may be a model/list probe. Record its arguments only once it opens a thread.
// Optional protocol evidence for lead/worker tests. Omit prompt contents and keys.
function recordChoice(method, params = {}) {
  if (!cfg.recordChoices) return;
  const role = params.mcpServers?.find(x => x.name === 'agentchat')?.env?.find(x => x.name === 'AGENT_CHAT_COMMAND')?.value;
  const choice = { job: process.env.AGENT_CHAT_JOB, method, role, model: params.model || params.modelId, effort: params.effort, threadId: params.threadId, sandbox: params.sandbox, approval: params.approvalPolicy };
  fs.appendFileSync(path.join(path.dirname(LOG), 'fake-choices.jsonl'), JSON.stringify(choice) + '\n');
}
function recordInvocation() {
  if (cfg.args && !usageCheck && !costCheck && !contextCheck && !updateRun) { try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-args.jsonl'), JSON.stringify({ who, job: process.env.AGENT_CHAT_JOB || '', args }) + '\n'); } catch (e) { /* the record is a convenience */ } }
  // every turn's key (AGENT_CHAT_KEY, what its MCP helpers send) goes to fake-keys.jsonl beside the log: tests call the model tool routes with it
  if (process.env.AGENT_CHAT_KEY && process.env.AGENT_CHAT_JOB && LOG) { try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-keys.jsonl'), JSON.stringify({ who, job: process.env.AGENT_CHAT_JOB, key: process.env.AGENT_CHAT_KEY }) + '\n'); } catch (e) { /* the record is a convenience */ } }
  if (Array.isArray(cfg.env) && !usageCheck && !costCheck && !contextCheck && !updateRun) { try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-env.jsonl'), JSON.stringify({ who, job: process.env.AGENT_CHAT_JOB || '', env: Object.fromEntries(cfg.env.map(k => [String(k), process.env[k] === undefined ? null : process.env[k]])) }) + '\n'); } catch (e) { /* the record is a convenience */ } }
}
if (who !== 'codex' || args[0] !== 'app-server') recordInvocation();
const ctxOf = a => (cfg.ctxTokens && typeof cfg.ctxTokens === 'object' ? Number(cfg.ctxTokens[a]) || 0 : Number(cfg.ctxTokens) || 0);
const after = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const resume = who === 'claude' ? after('--resume') : who === 'codex' ? after('resume') : after('--conversation');
const sid = resume && !args.includes('--fork-session') ? resume : crypto.randomUUID();
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
// `claude -p /usage` (the server's plan-usage check): like the real CLI no turn, no model and no tokens (num_turns 0), and nothing in
// the test log. Every such call is written to fake-usage.jsonl beside the log (not to fake-args.jsonl, so suites that count those
// are not disturbed by a check that starts on a timer). With fake.json "usage" it writes cachedUsageUtilization { fetchedAtMs: now,
// utilization: <usage> } into .claude.json, only when CLAUDE_CONFIG_DIR names a folder (never the real home folder); with
// "usageFail": true it exits with an error after the init line.
if (usageCheck) {
  try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-usage.jsonl'), JSON.stringify({ at: new Date().toISOString(), args }) + '\n'); } catch (e) { /* the record is a convenience */ }
  setTimeout(() => {
    out({ type: 'system', subtype: 'init', session_id: sid });
    if (cfg.usageFail) { process.stderr.write('fake /usage failure\n'); process.exit(2); }
    if (cfg.usage && process.env.CLAUDE_CONFIG_DIR) {
      const f = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
      let j = {}; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* a new file */ }
      j.cachedUsageUtilization = { fetchedAtMs: Date.now(), accountUuid: 'test', utilization: cfg.usage };
      fs.writeFileSync(f, JSON.stringify(j, null, 2));
    }
    // "usageTokens": true = a CLI that sends "/usage" to the model: one turn with tokens (and the rate_limit_event of fake.json
    // "rateLimit", if any), as a paid call would report it
    const paid = !!cfg.usageTokens;
    const zero = paid ? { input_tokens: 2, output_tokens: 13, cache_read_input_tokens: 2862, cache_creation_input_tokens: 2058 } : { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const pct = cfg.usage && cfg.usage.seven_day ? cfg.usage.seven_day.utilization : 0;
    if (paid && cfg.rateLimit) out({ type: 'rate_limit_event', rate_limit_info: cfg.rateLimit, uuid: crypto.randomUUID(), session_id: sid });
    out({ type: 'assistant', message: { model: paid ? 'claude-haiku' : '<synthetic>', content: [{ type: 'text', text: 'usage' }], usage: zero } });
    out({ type: 'result', subtype: 'success', is_error: false, num_turns: paid ? 1 : 0, session_id: sid, result: `Current week (all models): ${pct}% used`, usage: zero, total_cost_usd: paid ? 0.00045 : 0 });
    setTimeout(() => process.exit(0), 50);
  }, Number((cfg.delay || {}).usage || 300));
  return;
}
// `claude -p /cost --model <alias>` (claudeProbe): like the real CLI an init line that names the model the alias stands for, then a
// result with num_turns 0 and no tokens; nothing in the test log or fake-args.jsonl, every call in fake-probe.jsonl. fake.json "models":
// { "": …, "fable": "claude-fable-9-2", … } names them (unnamed aliases get "claude-<alias>-9-9"), "cliVersion" is the version it
// reports, "probeTokens": true makes it a paid run (one turn with tokens).
if (costCheck) {
  const alias = after('--model') || '';
  try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-probe.jsonl'), JSON.stringify({ at: new Date().toISOString(), alias, args }) + '\n'); } catch (e) { /* the record is a convenience */ }
  setTimeout(() => {
    const model = (cfg.models && cfg.models[alias]) || `claude-${alias || 'opus'}-9-9`;
    out({ type: 'system', subtype: 'init', session_id: sid, model, claude_code_version: cfg.cliVersion || '9.9.9' });
    const paid = !!cfg.probeTokens;
    const usage = paid ? { input_tokens: 3, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } : { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    out({ type: 'result', subtype: 'success', is_error: false, num_turns: paid ? 1 : 0, session_id: sid, result: 'cost', usage, total_cost_usd: 0 });
    setTimeout(() => process.exit(0), 50);
  }, Number((cfg.delay || {}).cost || 150));
  return;
}
// `claude -p /context --model <id>` (claudeCtxProbe, without a session): like the real CLI (2.1.340) an init line, one synthetic
// assistant line with context_usage { model, total_tokens, raw_max_tokens } and the report as text, then a result with num_turns 0,
// cost 0 and no tokens; nothing in the test log or fake-args.jsonl, every call in fake-context.jsonl. fake.json "contextWindow" is the
// window it reports (default 1000000), "contextTokens": true makes it a paid run (one turn with tokens), "contextFail": true reports nothing.
if (contextCheck) {
  const model = after('--model') || 'claude-opus-9-9';
  try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-context.jsonl'), JSON.stringify({ at: new Date().toISOString(), model, args }) + '\n'); } catch (e) { /* the record is a convenience */ }
  setTimeout(() => {
    out({ type: 'system', subtype: 'init', session_id: sid, model, claude_code_version: cfg.cliVersion || '9.9.9' });
    const win = Number(cfg.contextWindow) || 1000000, paid = !!cfg.contextTokens;
    const usage = paid ? { input_tokens: 3, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } : { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const text = `## Context Usage\n\n**Model:** ${model}  \n**Tokens:** 20.2k / ${win >= 1e6 ? win / 1e6 + 'm' : win / 1e3 + 'k'} (2%)\n`;
    if (!cfg.contextFail) out({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }], usage }, session_id: sid, context_usage: { model, total_tokens: 20234, raw_max_tokens: win, percentage: 2 } });
    out({ type: 'result', subtype: 'success', is_error: false, num_turns: paid ? 1 : 0, session_id: sid, result: cfg.contextFail ? '' : text, usage, total_cost_usd: paid ? 0.0004 : 0 });
    setTimeout(() => process.exit(0), 50);
  }, Number((cfg.delay || {}).context || 150));
  return;
}
// `codex app-server` (the instance's settings say codexRunner 'appserver'): the JSON-RPC as far as codex-appserver.js uses it for one
// turn — initialize, thread/start or thread/resume (fake.json "codexModel", default gpt-fake-1, in a read-only sandbox), turn/start —
// then, after the usual delay, one thread/tokenUsage/updated with last.totalTokens = ctxTokens for codex and modelContextWindow =
// fake.json "codexWindow" (default 258400), the answer, and turn/completed. The turn is written to the test log like the exec turn's.
if (who === 'codex' && args[0] === 'app-server') {
  let buf = '', thread = '', resumed = false, n = 0;
  const model = cfg.codexModel || 'gpt-fake-1';
  const reply = (id, result) => out({ id, result });
  const turn = m => {
    const p = m.params || {}, text = ((p.input || []).find(x => x && x.type === 'text') || {}).text || '';
    if (cfg.prompts) fs.appendFileSync(path.join(path.dirname(LOG), 'fake-prompts.jsonl'), JSON.stringify({ who, job: process.env.AGENT_CHAT_JOB || '', prompt: text }) + '\n');
    const cut = text.lastIndexOf(END), said = (cut >= 0 ? text.slice(cut + END.length) : text).trim();
    const tid = 'U' + (++n), started = new Date().toISOString();
    reply(m.id, { turn: { id: tid, status: 'inProgress', items: [] } });
    out({ method: 'turn/started', params: { threadId: thread, turn: { id: tid, status: 'inProgress', items: [] } } });
    for (const item of cfg.codexInteractions || []) {
      out({ method: 'item/completed', params: { threadId: thread, turnId: tid, item: { type:'agentMessage', ...item } } });
    }
    // fake.json "codexCommand" {command, chunks: [text…], exitCode, holdMs}: the turn first runs one command whose output comes in
    // pieces (item/commandExecution/outputDelta) and finishes holdMs later (the side pane's 「실행 출력」)
    const cc = cfg.codexCommand, cmdId = 'cmd' + n;
    if (cc) {
      const item = { type: 'commandExecution', id: cmdId, command: cc.command || 'echo hi', status: 'inProgress' };
      out({ method: 'item/started', params: { threadId: thread, turnId: tid, item } });
      for (const ch of cc.chunks || []) out({ method: 'item/commandExecution/outputDelta', params: { threadId: thread, turnId: tid, itemId: cmdId, delta: ch } });
      setTimeout(() => out({ method: 'item/completed', params: { threadId: thread, turnId: tid, item: { ...item, status: 'completed', exitCode: cc.exitCode || 0, aggregatedOutput: (cc.chunks || []).join('') } } }), Number(cc.holdMs) || 0);
    }
    setTimeout(() => {
      const c = ctxOf('codex');
      if (c) out({ method: 'thread/tokenUsage/updated', params: { threadId: thread, turnId: tid, tokenUsage: { total: {}, last: { inputTokens: c - 7, cachedInputTokens: Math.max(0, c - 20), cacheWriteInputTokens: 0, outputTokens: 7, reasoningOutputTokens: 0, totalTokens: c }, modelContextWindow: Number(cfg.codexWindow) || 258400 } } });
      const answer = `codex의 답 · ${resumed ? '이어서' : '새 세션'} · ${said.replace(/\s+/g, ' ').slice(0, 60)}`;
      const base = { agent: who, host: 'TEST', cwd: process.cwd(), project: path.basename(process.cwd()), session_id: thread };
      if (!cfg.accounts || !accountHome) fs.appendFileSync(LOG, JSON.stringify({ ts: started, ...base, role: 'user', summary: said }) + '\n' + JSON.stringify({ ts: new Date().toISOString(), ...base, role: 'assistant', summary: answer }) + '\n');
      out({ method: 'item/completed', params: { threadId: thread, turnId: tid, item: { type: 'agentMessage', id: 'm' + n, text: answer, phase: 'final_answer' } } });
      out({ method: 'turn/completed', params: { threadId: thread, turn: { id: tid, status: 'completed', error: null, items: [] } } });
    }, delay + (cc ? (Number(cc.holdMs) || 0) + 50 : 0));
  };
  process.stdin.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let m; try { m = JSON.parse(line); } catch (e) { continue; }
      if (m.id === undefined) continue; // initialized, and answers this fake never asked for
      if (m.method === 'initialize') reply(m.id, { userAgent: 'fake-codex' });
      else if (cfg.accounts && m.method === 'account/read') reply(m.id, {
        account: signedIn() ? { type: 'chatgpt', planType: 'Pro', token: 'NEVER-EMIT' } : null });
      else if (cfg.accounts && m.method === 'account/rateLimits/read') reply(m.id, {
        rateLimits: { primary: { windowDurationMins: 300, usedPercent: accountHome ? 24 : 61 } } });
      else if (m.method === 'model/list') reply(m.id, { data: cfg.codexCatalog || [], nextCursor: null });
      else if (m.method === 'thread/start' || m.method === 'thread/resume') {
        recordInvocation();
        recordChoice(m.method, m.params);
        resumed = m.method === 'thread/resume'; thread = resumed ? String((m.params || {}).threadId || '') : crypto.randomUUID();
        if (resumed && cfg.resumeError) {
          out({ id: m.id, error: { code: -32600, message: cfg.resumeError.replace('{id}', thread) } });
          continue;
        }
        reply(m.id, { thread: { id: thread, model }, model, sandbox: { type: 'readOnly' }, approvalPolicy: (m.params || {}).approvalPolicy || 'never', approvalsReviewer: 'user' });
      } else if (m.method === 'turn/steer' && cfg.recordChoices) {
        const text = m.params?.input?.find(x => x.type === 'text')?.text;
        fs.appendFileSync(path.join(path.dirname(LOG), 'fake-steers.jsonl'), JSON.stringify({
          job: process.env.AGENT_CHAT_JOB, text, thread: m.params?.threadId, turn: m.params?.expectedTurnId,
        }) + '\n');
        reply(m.id, {});
      } else if (m.method === 'turn/start') {
        recordChoice(m.method, m.params);
        if (cfg.turnError) out({ id: m.id, error: { code: -32600, message: cfg.turnError.replace('{id}', thread) } });
        else turn(m);
      }
      else reply(m.id, {});
    }
  }).on('end', () => setTimeout(() => process.exit(0), 20));
  return;
}
// `claude update` (claudeUpdate): prints what the real one prints after fake.json delay.update ms (default 300), every call in
// fake-update.jsonl. "updateFail": true = it fails; "touchBin": <path> = it rewrites that file (a new build of the executable).
if (updateRun) {
  try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-update.jsonl'), JSON.stringify({ at: new Date().toISOString(), args }) + '\n'); } catch (e) { /* the record is a convenience */ }
  setTimeout(() => {
    if (cfg.updateFail) { process.stderr.write('Error: fake update failure\n'); process.exit(1); }
    if (cfg.touchBin) fs.appendFileSync(cfg.touchBin, '\n// updated build\n');
    process.stdout.write('Current version: 9.9.8\nChecking for updates to latest version...\nUpdating to 9.9.9...\nSuccessfully updated from 9.9.8 to version 9.9.9\n');
    setTimeout(() => process.exit(0), 50);
  }, Number((cfg.delay || {}).update || 300));
  return;
}
// `agy acp` (the instance is started with FAKE_ACP=1): the Agent Client Protocol as far as the chat server uses it, one session
// and one prompt at a time. fake.json may carry "acpAsks": [{ "kind": "delete", "name": "delete_file", "rawInput": { "Path": "…" } }]:
// the permission requests the first prompt of a turn makes, one after another. The answer text names what came back for each
// ("delete:allow", "move:deny", "other:cancelled"). Unlike the real CLI it goes on after a refusal, so one turn can show them all.
// Like the real CLI a session/cancel ends the prompt under way at once with stopReason "cancelled" (nothing goes into the test log).
// "partial": { "antigravity": "text" } = that much of the answer comes at once; "fail": ["antigravity"] = the process exits in the middle
// of the prompt; "acpError": "message" = the prompt is answered with that JSON-RPC error.
if (who === 'antigravity' && args[0] === 'acp') {
  const waiting = new Map(); let seq = 1000, session = '', prompts = 0, buf = '', current = null;
  const ask = (method, params) => new Promise(res => { const id = ++seq; waiting.set(id, res); out({ jsonrpc: '2.0', id, method, params }); });
  const update = u => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: session, update: u } });
  const prompt = async m => {
    const text = (((m.params || {}).prompt || []).find(x => x && x.type === 'text') || {}).text || '';
    const cut = text.lastIndexOf(END); const said = (cut >= 0 ? text.slice(cut + END.length) : text).trim();
    const started = new Date().toISOString(); const got = [];
    const turn = current = { id: m.id, over: false, wake: null };
    if (cfg.partial && cfg.partial[who]) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: cfg.partial[who] } });
    if ((cfg.fail || []).includes(who)) { process.stderr.write('fake acp failure in the middle of a turn\n'); setTimeout(() => process.exit(2), 100); return; }
    if (cfg.acpError) { current = null; out({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: String(cfg.acpError) } }); return; }
    if (!prompts++) for (const [i, a] of (cfg.acpAsks || []).entries()) {
      const toolCall = { toolCallId: 't' + i, name: a.name || 'tool', kind: a.kind || 'other', title: a.title || '', rawInput: a.rawInput || {} };
      update({ sessionUpdate: 'tool_call', ...toolCall, status: 'pending' });
      const r = await ask('session/request_permission', { sessionId: session, toolCall, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
      const o = (r && r.outcome) || {};
      got.push(toolCall.kind + ':' + (o.outcome === 'selected' ? o.optionId : o.outcome || 'none'));
      update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, name: toolCall.name, kind: toolCall.kind, status: o.optionId === 'allow' ? 'completed' : 'failed' });
    }
    if (!turn.over) await new Promise(r => { turn.wake = r; setTimeout(r, delay); });
    if (turn.over) return; // cancelled: already answered
    current = null;
    const answer = `antigravity의 답 · ${got.join(' ') || '물은 것 없음'} · ${said.replace(/\s+/g, ' ').slice(0, 40)}`;
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } });
    const base = { agent: who, host: 'TEST', cwd: process.cwd(), project: path.basename(process.cwd()), session_id: session };
    if (!cfg.accounts || !accountHome) fs.appendFileSync(LOG, JSON.stringify({ ts: started, ...base, role: 'user', summary: said }) + '\n' + JSON.stringify({ ts: new Date().toISOString(), ...base, role: 'assistant', summary: answer }) + '\n');
    out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } } });
  };
  process.stdin.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let m; try { m = JSON.parse(line); } catch (e) { continue; }
      if (m.method === undefined) { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m.result || {}); } continue; } // an answer to a permission request
      if (['session/new', 'session/resume', 'session/set_model'].includes(m.method)) recordChoice(m.method, m.params);
      if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (m.method === 'session/new') { session = crypto.randomUUID(); out({ jsonrpc: '2.0', id: m.id, result: { sessionId: session, models: { availableModels: [{ modelId: 'fake-model', name: 'Fake' }], currentModelId: 'fake-model' } } }); }
      else if (m.method === 'session/resume' || m.method === 'session/load') { session = (m.params || {}).sessionId || crypto.randomUUID(); out({ jsonrpc: '2.0', id: m.id, result: {} }); }
      else if (m.method === 'session/prompt') prompt(m);
      else if (m.method === 'session/cancel') { const t = current; if (t && !t.over) { t.over = true; current = null; out({ jsonrpc: '2.0', id: t.id, result: { stopReason: 'cancelled' } }); if (t.wake) t.wake(); } }
      else if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, result: {} }); // session/set_model, session/set_mode
    }
  }).on('end', () => process.exit(0));
  return;
}
let input = '';
process.stdin.on('data', d => { input += d; }).on('end', () => {
  let prompt = input;
  if (who === 'antigravity') { try { prompt = JSON.parse(input.trim().split('\n')[0]).message.content; } catch (e) { /* as it came */ } }
  const cut = prompt.lastIndexOf(END);
  const said = (cut >= 0 ? prompt.slice(cut + END.length) : prompt).trim();
  // fake.json "prompts": true = every prompt a turn received (head and body) goes to fake-prompts.jsonl beside the log
  if (cfg.prompts) { try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-prompts.jsonl'), JSON.stringify({ who, job: process.env.AGENT_CHAT_JOB || '', prompt }) + '\n'); } catch (e) { /* a convenience */ } }
  const started = new Date().toISOString();
  // The version suite runs the fake tool only inside its isolated fixture.
  if (cfg.assertNoServerEnv && (process.env.WORK_VERSION_STATE_DIR || process.env.WORK_VERSION_AREA)) {
    process.stderr.write('leaked server-only WORK_VERSION env into child CLI\n');
    process.exitCode = 3;
    return;
  }
  if(process.env.SHARED_TEST_DIR && cfg.editReports){
    fs.writeFileSync(path.join(process.cwd(),'adapter.txt'),who);
    for(const event of cfg.editReports)out(event);
  }
  if (process.env.SHARED_TEST_DIR && Array.isArray(cfg.silentWrites)) {
    for (const ed of cfg.silentWrites) fs.writeFileSync(ed.path, ed.text);
  }
  // "cwdWrites": [{ who, file, text }] = that CLI (every CLI when who is empty) writes these files relative to the folder it runs in,
  // e.g. a work_branch branch turn writing into its copy
  if (process.env.SHARED_TEST_DIR && Array.isArray(cfg.cwdWrites)) {
    for (const ed of cfg.cwdWrites) if (!ed.who || ed.who === who) { const dest = path.join(process.cwd(), ed.file); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, ed.text); }
  }
  if (process.env.SHARED_TEST_DIR && Array.isArray(cfg.externalEdits)) {
    for (let i = 0; i < cfg.externalEdits.length; i++) {
      const ed = cfg.externalEdits[i];
      if (who === 'claude') out({type:'assistant', message:{content:[{type:'tool_use', id:'ext-'+i, name:'Write', input:{file_path:ed.path}}]}});
    }
    const deadline = Date.now() + 80;
    while (Date.now() < deadline) { /* let parent read tool_use before edit */ }
    for (let i = 0; i < cfg.externalEdits.length; i++) {
      const ed = cfg.externalEdits[i];
      fs.writeFileSync(ed.path, ed.text);
      if (who === 'claude') out({type:'user', message:{content:[{type:'tool_result',tool_use_id:'ext-'+i,is_error:false,content:'external saved'}]}});
    }
  }
  if (process.env.SHARED_TEST_DIR && cfg.versionFixture && who === 'claude') {
    const target = path.join(process.cwd(), 'example.txt');
    const fixture = cfg.versionFixture;
    out({type:'assistant', message:{content:[{type:'tool_use', id:'edit-fixture', name:'Write', input:{file_path:target}}]}});
    fs.writeFileSync(target, fixture.text);
    out({type:'user', message:{content:[{type:'tool_result',tool_use_id:'edit-fixture',is_error:false,content:'fixture saved'}]}});
    if (fixture.fail) {
      process.stderr.write('fixture failed after edit\n');
      process.exitCode = 2;
      return;
    }
  }
  if ((cfg.fail || []).includes(who)) { process.stderr.write('fake failure before a session existed\n'); process.exit(2); }
  if (who === 'claude') out({ type: 'system', subtype: 'init', session_id: sid, ...(cfg.models ? { model: cfg.models[after('--model') || ''] || `claude-${after('--model') || 'opus'}-9-9`, claude_code_version: cfg.cliVersion || '9.9.9' } : {}) });
  else if (who === 'codex') out({ type: 'thread.started', thread_id: sid });
  else out({ event: 'init', conversation_id: sid, init: { model: 'fake' } });
  // fake.json "inbox": { "claude": ms } = the Claude turn stays at work that long with a session inbox like Claude Code 2.1.339's (see
  // startInbox below); messages it gets go to fake-inbox.jsonl, and with "inboxReply": true a [질문 #n] is answered through the window's
  // reply route, the way the model would answer with the reply tool.
  // fake.json "partial": { "claude": "text" } = that CLI prints this much of its answer at once, before its delay (what a stopped turn had received)
  const partial = cfg.partial && cfg.partial[who];
  if (partial) {
    if (who === 'claude') out({ type: 'assistant', message: { model: 'fake', content: [{ type: 'text', text: partial }] } });
    else if (who === 'codex') out({ type: 'item.completed', item: { id: 'p1', type: 'agent_message', text: partial } });
    else out({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'RUNNING', text_delta: partial } });
  }
  const inboxMs = who === 'claude' && cfg.inbox && process.env.CLAUDE_SESSIONS_DIR ? Number(cfg.inbox.claude) || 0 : 0;
  if (inboxMs) startInbox(sid);
  setTimeout(() => {
    const answer = `${who}의 답 · ${resume ? '이어서' : '새 세션'} · ${said.replace(/\s+/g, ' ').slice(0, 60)}`;
    const base = { agent: who, host: 'TEST', cwd: process.cwd(), project: path.basename(process.cwd()), session_id: sid };
    if (!cfg.accounts || !accountHome) fs.appendFileSync(LOG, JSON.stringify({ ts: started, ...base, role: 'user', summary: said }) + '\n' + JSON.stringify({ ts: new Date().toISOString(), ...base, role: 'assistant', summary: answer }) + '\n');
    if (who === 'claude' && cfg.rateLimit) out({ type: 'rate_limit_event', rate_limit_info: cfg.rateLimit, uuid: crypto.randomUUID(), session_id: sid });
    // fake.json "tools": [{ name, input, output, error }] are reported as tool calls with their results before the answer;
    // "ctxTokens" is the context size each model call reports (what the window compares with its new-session threshold).
    const ctxUsage = ctxOf('claude') ? { input_tokens: 5, cache_read_input_tokens: ctxOf('claude') - 5, cache_creation_input_tokens: 0, output_tokens: 1 } : undefined;
    // "replyModel": true = the answer lines name the model the init line named (as the real CLI's do), not 'fake'
    const amodel = cfg.replyModel && cfg.models ? cfg.models[after('--model') || ''] || `claude-${after('--model') || 'opus'}-9-9` : 'fake';
    if (who === 'claude' && Array.isArray(cfg.tools)) for (const [i, tl] of cfg.tools.entries()) {
      out({ type: 'assistant', message: { model: amodel, content: [{ type: 'tool_use', id: 'tool-' + i, name: tl.name, input: tl.input || {} }], usage: ctxUsage } });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-' + i, is_error: !!tl.error, content: tl.output || '' }] } });
    }
    // fake.json "claudeLines": stream lines printed as they are before the answer (a real CLI's subagent events, tests/subagents);
    // "claudeResults": result lines that take the place of the one result (each merged over it; the text defaults to the answer)
    if (who === 'claude' && Array.isArray(cfg.claudeLines)) for (const l of cfg.claudeLines) out(l);
    if (who === 'claude') { out({ type: 'assistant', message: { model: amodel, content: [{ type: 'text', text: answer }], usage: ctxUsage } }); const rbase = { type: 'result', subtype: 'success', is_error: false, session_id: sid, result: answer, usage: { input_tokens: 1, output_tokens: 1 } }; for (const r of (Array.isArray(cfg.claudeResults) && cfg.claudeResults.length ? cfg.claudeResults : [{}])) out({ ...rbase, ...r, session_id: sid }); }
    else if (who === 'codex') { out({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: answer } }); out({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }); }
    else { out({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: answer } }); out({ event: 'result', result: { status: 'SUCCESS', response: answer, conversation_id: sid, usage: cfg.agyUsage || {} } }); } // fake.json "agyUsage": the token counts Antigravity reports
    setTimeout(() => process.exit(0), 50);
  }, Math.max(delay, inboxMs));
});
// The session inbox of a Claude turn as Claude Code keeps it: a registration <pid>.json (sessionId, messagingSocketPath) and a key file
// <pid>.<hash>.key ({ peerToken }) in CLAUDE_SESSIONS_DIR, and a pipe that takes {"type":"auth","token"} and then {"type":"user"} lines.
function startInbox(sid) {
  const net = require('net'), http = require('http'), os = require('os');
  const dir = process.env.CLAUDE_SESSIONS_DIR; fs.mkdirSync(dir, { recursive: true });
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\LOCAL\\fake-cc-${process.pid}-${Date.now().toString(36)}` : path.join(os.tmpdir(), `fake-cc-${process.pid}-${Date.now().toString(36)}.sock`);
  const token = crypto.randomBytes(16).toString('hex');
  const reply = (id, message) => {
    const data = JSON.stringify({ jobId: process.env.AGENT_CHAT_JOB || '', id, message });
    const req = http.request({ host: '127.0.0.1', port: Number(process.env.AGENT_CHAT_PORT), path: '/api/agent/reply', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'X-Agent-Chat': '1', 'X-Agent-Key': process.env.AGENT_CHAT_KEY || '' } }, res => res.resume());
    req.on('error', () => {}); req.end(data);
  };
  const server = net.createServer(sock => {
    let buf = '', authed = false;
    sock.on('error', () => {});
    sock.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch (e) { continue; }
        if (m.type === 'auth') { authed = m.token === token; continue; }
        const text = m.type === 'user' && m.message ? String(m.message.content || '') : '';
        try { fs.appendFileSync(path.join(path.dirname(LOG), 'fake-inbox.jsonl'), JSON.stringify({ job: process.env.AGENT_CHAT_JOB || '', sid, authed, role: m.message && m.message.role, text }) + '\n'); } catch (e) { /* a convenience */ }
        const q = authed && text.match(/^\[(?:질문|사용자 지시(?: 전달)?) #(\d+)/);
        if (q && cfg.inboxReply) setTimeout(() => reply(Number(q[1]), `가짜 Claude의 답 #${q[1]}`), Number(cfg.inboxReplyDelay) || 50);
      }
    });
  });
  server.listen(pipe);
  const reg = path.join(dir, `${process.pid}.json`), key = path.join(dir, `${process.pid}.fakehash.key`);
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: sid, messagingSocketPath: pipe, name: 'fake', status: 'busy' }));
  fs.writeFileSync(key, JSON.stringify({ peerToken: token }));
  process.on('exit', () => { for (const f of [reg, key]) { try { fs.unlinkSync(f); } catch (e) { /* gone */ } } });
}
