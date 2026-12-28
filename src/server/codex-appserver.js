'use strict';
// Codex app-server runner for the unified chat (live-view.js).
//
// One `codex app-server` process per turn, JSON-RPC over stdio (one JSON object per line, no "jsonrpc" field).
// Unlike `codex exec`, this transport lets Codex ask its client things and wait for the answer:
//   item/commandExecution/requestApproval   a shell command that needs a yes (outside the sandbox, network, untrusted)
//   item/fileChange/requestApproval         a patch that needs a yes
//   item/permissions/requestApproval        extra file-system / network permissions
//   mcpServer/elicitation/request           an MCP server asking the user — e.g. computer use: "Allow Codex to use <app>?"
//   item/tool/requestUserInput              a multiple-choice question from the model
//   agentMessage.delivery === 'async'       a notice or optional questions while work continues (0.177.3)
// Questions go to the window's input UI. Permission requests go to deps.ask(job, card), which shows an approval card in the chat page and resolves with the
// key of the button the user pressed. Nothing is approved without that answer, except under 자동 (auto), where the approvals
// are given here at once and written on the turn's card (see policyFor).
//
// Verified against codex-cli 0.167.0 (schema from `codex app-server generate-json-schema` plus live probes).
const { spawn } = require('child_process');
const { treeKillOn } = require('./kill-tree');
const { cliCommand } = require('./cli-command');
const { addCodexCall } = require('./usage');
const { T } = require('./i18n');
const { byLang } = require('./prompts');
const { deniedAssignment } = require('./agent-command');
const path = require('path');

// How the chat's permission modes map to Codex: its own modes, as in the Codex app (the user's decision, 2026-12-10):
//   safe      workspace-write sandbox; Codex asks before stepping outside it, and MCP servers may ask (app control): each is a card
//   auto      Codex's automatic review: workspace-write sandbox, and what Codex would ask is judged by its own reviewer
//             (approvalsReviewer "auto_review") instead of a person. Its verdicts are written on the turn's card. Where the Codex
//             build does not take the reviewer, the turn goes on as safe. A request that still reaches this client is a card.
//   bypass    권한 무시: no sandbox and no approvals (danger-full-access, "never"); whatever Codex asks anyway is given here at once,
//             for that request only and without keeping anything — the old 자동 of 2026-11-12, moved here on 2026-12-10. What is
//             still shown is what a yes cannot answer: a question to the user and a link to open. A request that does not say what
//             it would run or change is still turned down.
//   readonly, plan   read-only sandbox and nothing is ever asked: Codex is told "never", and should a request reach this client
//             anyway it is turned down here too — no card, and no approval the user kept earlier is applied
// Approvals go to the user (approvalsReviewer "user") in every mode but auto, whatever reviewer the user's Codex config names.
function policyFor(mode) {
  if (mode === 'bypass') return { approvalPolicy: 'never', sandbox: 'danger-full-access', want: 'dangerFullAccess', reviewer: 'user', askNothing: false, autoApprove: true };
  if (mode === 'auto') return { approvalPolicy: 'on-request', sandbox: 'workspace-write', want: 'workspaceWrite', reviewer: 'auto_review', askNothing: false, autoApprove: false };
  if (mode === 'safe') return { approvalPolicy: 'on-request', sandbox: 'workspace-write', want: 'workspaceWrite', reviewer: 'user', askNothing: false, autoApprove: false };
  return { approvalPolicy: 'never', sandbox: 'read-only', want: 'readOnly', reviewer: 'user', askNothing: true, autoApprove: false };
}
// The sandbox the server says the thread really runs in must not be wider than the one asked for (a managed or user config could override it).
const SANDBOX_RANK = { readOnly: 0, workspaceWrite: 1, externalSandbox: 2, dangerFullAccess: 2 };
// Codex's own computer-use runtimes: the same app approval whichever of them asks.
const CUA_SERVERS = new Set(['node_repl', 'cua_repl', 'computer-use']);

// streaming deltas this client does not render (it shows whole messages and finished items)
// (a command's output, item/commandExecution/outputDelta, is wanted: deps.onExecOutput shows it live in the side pane's 「실행 출력」)
const QUIET = ['item/agentMessage/delta', 'item/reasoning/summaryTextDelta', 'item/reasoning/summaryPartAdded', 'item/reasoning/textDelta', 'item/fileChange/outputDelta', 'item/plan/delta', 'turn/diff/updated'];

const short = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s; };
// A card must never hide the end of what is being approved: over the limit, keep the head and the tail and say what was left out.
function clip(s, max) {
  s = String(s == null ? '' : s); if (s.length <= max) return s;
  const head = Math.floor(max * 0.7);
  return `${s.slice(0, head)}\n… ${T`(가운데 ${s.length - max}자 생략)`} …\n${s.slice(-(max - head))}`;
}
// One line for the note about something that was let through without a card: over the limit, the head and the tail, because
// the end of a command line is where the `&& rm -rf …` sits.
function brief(s, max) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); if (s.length <= max) return s;
  const head = Math.floor(max * 0.6);
  return `${s.slice(0, head)} … ${T`(가운데 ${s.length - max}자 생략)`} … ${s.slice(-(max - head))}`;
}
const AUTO_OK = '권한 무시라 묻지 않고 허용했습니다';
// The "no" each kind of server request understands.
function refusal(method) {
  if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
  if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null };
  if (method === 'item/tool/requestUserInput') return { answers: {} };
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') return { decision: { denied: { rejection: '사용자가 거부했습니다' } } }; // legacy ReviewDecision
  return { decision: 'decline' };
}

// A one-line description of a thread item for the progress list.
function summaryOf(item) {
  const flag = st => (st === 'declined' ? ` (${T('거부됨')})` : st === 'failed' ? ` (${T('실패')})` : '');
  switch (item.type) {
    case 'commandExecution': {
      const pretty = (Array.isArray(item.commandActions) && item.commandActions[0] && item.commandActions[0].command) || item.command || '';
      return { name: 'command', detail: short(pretty, 200) + (item.exitCode != null ? ` (exit ${item.exitCode})` : '') + (item.status === 'declined' ? ` (${T('거부됨')})` : '') };
    }
    case 'fileChange': return { name: 'file_change', detail: short((item.changes || []).map(c => `${(c.kind && c.kind.type) || ''} ${c.path || ''}`).join(', '), 200) + flag(item.status) };
    case 'mcpToolCall': return { name: `mcp:${item.server || ''}/${item.tool || ''}`, detail: short((item.arguments && (item.arguments.title || item.arguments.completion_summary)) || '', 160) + flag(item.status) };
    case 'webSearch': return { name: 'web_search', detail: short(item.query || (item.action && item.action.query) || '', 200) };
    case 'imageView': return { name: 'view_image', detail: short(item.path || '', 200) };
    case 'imageGeneration': return { name: 'image_gen', detail: short(item.revisedPrompt || item.prompt || '', 160) };
    case 'dynamicToolCall': return { name: `tool:${item.tool || ''}`, detail: '' };
    case 'collabAgentToolCall': return { name: `agent:${item.tool || ''}`, detail: short(item.prompt || '', 160) };
    default: return null; // userMessage, agentMessage, reasoning, plan, hookPrompt, contextCompaction … are not tools
  }
}

function createCodexAppServer(deps) {
  // deps:
  //   bin                      path of codex(.exe)
  //   clientInfo               { name, title, version }
  //   spawnArgs(job)           extra CLI args after `app-server` (e.g. -c overrides that add the chat's MCP server)
  //   spawnEnv(job)            extra environment variables
  //   timeoutMs                hard limit for one turn (0 = no limit)
  //   onSession(job, threadId, thread)   the thread this turn runs in is known
  //   onText(job, text, phase)           an assistant message finished
  //   onTool(job, {name, detail, started})
  //   onAsync(job, item, submit)         no pending server request, answer using the active turn only
  //   requestInput(job, questions, opts) -> Promise<string[][] | null>  one RPC response for all questions
  //   onNote(job, text)
  //   onExecOutput(job, itemId, text)    a piece of the output of a command Codex runs (item/commandExecution/outputDelta), as it comes (optional)
  //   onFile(job, absolutePath, kind)    a file change was applied
  //   onLimits(rateLimitSnapshot)        account/rateLimits/updated
  //   onContext(job, { used, window })   after each model call of this turn's own thread: the context it carried (last.totalTokens)
  //                                      and the model's context window (modelContextWindow), as the Codex app reads them (optional)
  //   imagesOf(job) -> [absolute path]   images to attach to this turn (optional)
  //   ask(job, card) -> Promise<string>  show an approval card; resolves with the chosen key ('decline' on timeout or when the job ended).
  //                                      card = { requestId, kind, tool, summary, input, choices: [{ key, label, style }], timeoutMs? }
  //   cancelAsk(job, requestId)          Codex withdrew a request (turn interrupted, answered elsewhere): take its card down
  //   recall(job, key) -> 'session' | 'always' | null    an app / tool approval the user asked to keep (optional)
  //   remember(job, key, scope, label)                   keep one ('session' = this conversation, 'always')
  //   finish(job, { ok, error, finalText, usage })   called exactly once
  function run(job, prompt) {
    const st = { nextId: 1, pending: new Map(), threadId: null, turnId: null, turnRequested: false, done: false, parts: [], stderr: '', model: '', calls: 0, lastError: '',
      usage: { input: 0, cached: 0, cache_write: 0, output: 0 }, items: new Map(), killTimer: null };
    const pol = policyFor(job.mode);
    const asyncIds = new Set(), inputRequests = new Set();
    const isCurrentGen = () => job.child === killer && !job.stopped && !job.timedOut;
    let child;
    try {
      const env = { ...process.env, ...(deps.spawnEnv ? deps.spawnEnv(job) : {}) };
      for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
      child = treeKillOn(spawn(...cliCommand(deps.bin, ['app-server', ...(deps.spawnArgs ? deps.spawnArgs(job) : [])]), { cwd: job.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env })); // a stop ends the commands Codex started too
    } catch (e) { return deps.finish(job, { ok: false, error: T`실행 실패: ${e.message}` }); }

    const send = obj => { try { if (child.stdin.writable) child.stdin.write(JSON.stringify(obj) + '\n'); } catch (e) { /* the process is gone */ } };
    const request = (method, params, id = st.nextId++) => new Promise((resolve, reject) => {
      st.pending.set(id, { resolve, reject });
      send({ method, id, params });
    });
    const respond = (id, result) => send({ id, result });
    const respondError = (id, message) => send({ id, error: { code: -32601, message } });
    const hardKill = () => { try { child.kill(); } catch (e) { /* ignore */ } };

    function finish(ok, error) {
      if (st.done) return; st.done = true;
      clearTimeout(timer); clearTimeout(st.deadTimer); clearTimeout(st.interruptTimer);
      const usage = st.calls ? { ...st.usage, cost: 0, api_ms: 0, turns: st.calls, ctx: st.lastCtx || 0, model: job.model || st.model || '' } : null;
      const result = { ok, error: ok ? null : (error || T('오류')), finalText: job.text_out || '', usage };
      // The job is reported finished once the process is gone, so the next turn of the same conversation never resumes the thread
      // while this process is still writing it (and Codex's stop hook has logged the turn). Closing stdin makes Codex shut down by
      // itself, usually within half a second; a slow shutdown does not hold the answer for more than 3 s, and after 5 s it is killed.
      st.report = () => { if (st.reported) return; st.reported = true; clearTimeout(st.graceTimer); deps.finish(job, result); };
      if (st.closed) return st.report();
      try { child.stdin.end(); } catch (e) { /* ignore */ }
      st.killTimer = setTimeout(hardKill, 5000);
      st.graceTimer = setTimeout(st.report, 3000);
    }

    // /api/stop and friends call job.child.kill(): interrupt the turn first so Codex can wind down (hooks, rollout), then kill.
    const killer = {
      kill() {
        if (st.done) return hardKill();
        if (!st.threadId || !st.turnId) return hardKill();
        // Stop, preemption and the deadline can coincide. Share only an
        // outstanding interrupt for this turn, never extend the first grace period.
        const turnId = st.turnId;
        if (st.interrupting === turnId) return;
        st.interrupting = turnId;
        const settled = () => { if (st.interrupting === turnId) st.interrupting = null; };
        st.interruptTimer ??= setTimeout(() => {
          st.interruptTimer = null;
          st.interrupting = null;
          if (!st.done) hardKill();
        }, 4000);
        request('turn/interrupt', { threadId: st.threadId, turnId }).then(settled, settled);
      },
      // A message from another model into the running turn (agent-messages.js): turn/steer adds it as input to the active turn, which
      // Codex reads at its next step. expectedTurnId makes Codex refuse it once that turn is over instead of starting another.
      steer(text) {
        if (st.done || !st.threadId || !st.turnId) return Promise.resolve({ ok: false, error: '진행 중인 Codex 턴이 없다' });
        let timeout;
        const t = new Promise(r => { timeout = setTimeout(() => r({ ok: false, error: 'Codex가 메시지를 받았는지 확인하지 못했다(10초)' }), 10000); });
        const id = st.nextId++;
        const p = request('turn/steer', { threadId: st.threadId, input: [{ type: 'text', text: String(text), text_elements: [] }], expectedTurnId: st.turnId }, id)
          .then(() => ({ ok: true, via: 'steer' }), e => ({ ok: false, error: 'Codex가 메시지를 받지 않았다: ' + String((e && e.message) || e).slice(0, 200) }));
        return Promise.race([p, t]).finally(() => {
          clearTimeout(timeout);
          st.pending.delete(id); // A late steer response can't change the timeout result.
        });
      },
    };
    job.child = killer;
    const limitMs = typeof deps.timeoutMs === 'function' ? Number(deps.timeoutMs(job)) || 0 : deps.timeoutMs === undefined ? 30 * 60 * 1000 : Number(deps.timeoutMs);
    const timer = limitMs > 0 ? setTimeout(() => { job.timedOut = true; killer.kill(); }, limitMs) : null;

    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); // decode as a stream: a multi-byte character may be split across two chunks
    child.stderr.on('data', d => { st.stderr += d; if (st.stderr.length > 20000) st.stderr = st.stderr.slice(-20000); });
    // split into lines without re-scanning what is already buffered: one item can be megabytes long (a screenshot in a tool result)
    child.stdout.on('data', d => {
      let from = 0, i;
      while ((i = d.indexOf('\n', from)) >= 0) {
        let line = d.slice(from, i);
        if (st.parts.length) {
          st.parts.push(line);
          line = st.parts.join('');
          st.parts.length = 0;
        }
        from = i + 1;
        line = line.trim();
        if (line) onLine(line);
      }
      if (from < d.length) st.parts.push(d.slice(from));
    });
    child.on('error', e => finish(false, T`실행 실패: ${e.message}`));
    child.on('close', code => {
      st.closed = true;
      clearTimeout(st.killTimer);
      st.parts = []; st.items.clear(); if (job.child === killer) job.child = null; // nothing left to stop; let the finished job hold no more than its own fields
      for (const p of st.pending.values()) p.reject(new Error('app-server exited'));
      st.pending.clear();
      if (!st.done) {
        const tail = st.stderr.replace(/\u001b\[[0-9;]*m/g, '').trim().split('\n').slice(-3).join(' ').slice(0, 400);
        finish(false, job.timedOut ? T('시간 초과로 중단') : job.preempted ? T('새 요청으로 전환되어 중단') : job.stopped ? T('사용자가 중단') : T`Codex app-server가 끝났습니다(종료 코드 ${code}). ${tail}`);
      } else if (st.report) st.report();
    });

    function onLine(line) {
      let m; try { m = JSON.parse(line); } catch (e) { return; }
      if (m.id !== undefined && !m.method) { // a response to one of our requests
        const p = st.pending.get(m.id); if (!p) return; st.pending.delete(m.id);
        if (m.error) p.reject(new Error((m.error && m.error.message) || JSON.stringify(m.error))); else p.resolve(m.result);
        return;
      }
      if (m.id !== undefined && m.method) { onServerRequest(m).catch(e => { respondError(m.id, String(e && e.message || e)); }); return; }
      if (m.method) onNotification(m.method, m.params || {});
    }

    function onNotification(method, p) {
      if (st.done) return; // the turn is over; whatever still trickles in while the process shuts down is not shown
      if (method === 'item/started' || method === 'item/completed') {
        const it = p.item; if (!it || !it.type) return;
        if (it.id && it.type === 'fileChange') st.items.set(it.id, it); // kept for the patch approval card, which names the item only by id
        const sub = !!(p.threadId && st.threadId && p.threadId !== st.threadId); // a sub-agent's thread: its tools are shown, its messages are not this turn's answer
        if (sub && it.type === 'agentMessage') return;
        if (it.type === 'agentMessage' && deps.onAsync && (it.delivery === 'async' || (Array.isArray(it.questions) && it.questions.length))) {
          // Completed structured items only. Never treat tool output, quoted text,
          // ordinary commentary or messages from a different turn as a prompt.
          if (method !== 'item/completed' || !st.turnRequested || !st.threadId || p.threadId !== st.threadId ||
              !p.turnId || (st.turnId && p.turnId !== st.turnId) || !it.id || asyncIds.has(it.id) || it.moderation?.moderated) return;
          asyncIds.add(it.id);
          const turn = p.turnId, number = asyncIds.size;
          deps.onAsync(job, it, (answers, selected) => {
            if (st.done || !isCurrentGen() || st.turnId !== turn)
              return Promise.resolve({ ok: false });
            // Keep model-proposed labels quoted and distinct from typed replies.
            const items = answers.map((values, i) => ({ question: i + 1, title: it.questions[i].title,
              ...(selected?.[i]?.indices && { options: selected[i].indices.map(k => k + 1) }), answers: values }));
            const prefix = byLang('[선택 응답 #' + number + ' · 진행 중인 질문]', '[Choice reply #' + number + ' · pending question]');
            return killer.steer(prefix + ' ' + JSON.stringify(items));
          });
          return;
        }
        if (it.type === 'agentMessage') {
          if (method === 'item/completed' && it.text) { job.text_out = (job.text_out ? job.text_out + '\n\n' : '') + it.text; deps.onText(job, it.text, it.phase || null); }
          return;
        }
        if (it.type === 'reasoning') { // the summary of a finished thought, for the step list (it is not part of the answer)
          if (method === 'item/completed' && deps.onThink && !sub) {
            const part = x => (typeof x === 'string' ? x : (x && x.text) || '');
            const t = (Array.isArray(it.summary) ? it.summary : []).map(part).filter(Boolean).join('\n\n').trim();
            if (t) deps.onThink(job, t);
          }
          return;
        }
        const s = summaryOf(it); if (!s) return;
        // id and failed let the step list close the row a "started" event opened, and mark what went wrong
        const failed = it.status === 'failed' || it.status === 'declined' || (it.exitCode != null && it.exitCode !== 0);
        if (method === 'item/started' && it.type === 'fileChange' && deps.onFileStart) {
          for (const change of it.changes || []) if(change.path)deps.onFileStart(job,change.path);
        }
        if (method === 'item/started') return deps.onTool(job, { ...s, started: true, id: it.id || '', input: it });
        if (it.type === 'fileChange' && it.status === 'completed') for (const c of it.changes || []) deps.onFile(job, path.isAbsolute(String(c.path || '')) ? c.path : path.join(job.cwd, String(c.path || '')), (c.kind && c.kind.type) || 'update');
        return deps.onTool(job, { ...s, id: it.id || '', failed, exitCode:it.exitCode, output:it.aggregatedOutput || it.result?.content, input: it });
      }
      if (method === 'item/commandExecution/outputDelta') { if (deps.onExecOutput && p.itemId) { try { deps.onExecOutput(job, p.itemId, String(p.delta || '')); } catch (e) { /* display only */ } } return; }
      if (method === 'serverRequest/resolved') { inputRequests.delete(p.requestId); if (deps.cancelAsk && p.requestId !== undefined) deps.cancelAsk(job, p.requestId); return; }
      if (method === 'thread/tokenUsage/updated') {
        // one update per model call; `last` is that call. On resume the previous turn's last update is replayed: not this turn's usage.
        if (p.threadId === st.threadId ? !(st.turnId && p.turnId === st.turnId) : !st.turnRequested) return;
        const u = p.tokenUsage && p.tokenUsage.last; if (!u) return;
        const inTok = Number(u.inputTokens) || 0, outTok = Number(u.outputTokens) || 0;
        if (!inTok && !outTok) return; // a snapshot with no model call behind it (Codex writes those too)
        st.calls++;
        addCodexCall(st.usage, job.model || st.model, u);
        // lastCtx: how much context the latest model call of this thread carried, counted as the Codex app does (totalTokens: input with
        // its cached part, and output); a sub-agent's call runs in a context of its own and is left out
        if (p.threadId === st.threadId) {
          st.lastCtx = Number(u.totalTokens) || inTok + outTok;
          if (deps.onContext) { try { deps.onContext(job, { used: st.lastCtx, window: Number(p.tokenUsage.modelContextWindow) || 0 }); } catch (e) { /* display only */ } }
        }
        return;
      }
      if (method === 'account/rateLimits/updated') { if (p.rateLimits && deps.onLimits) deps.onLimits(p.rateLimits, job); return; }
      if (method === 'turn/started') { if (p.threadId === st.threadId && p.turn && p.turn.id) st.turnId = p.turn.id; return; }
      if (method === 'turn/completed') {
        if (p.threadId !== st.threadId) return; // a sub-agent's turn; ours is still running
        const t = p.turn || {};
        if (st.turnId && t.id && t.id !== st.turnId) return; // another turn of this thread, not the one this job started
        if (t.status === 'completed') return finish(true, null);
        const msg = (t.error && t.error.message ? String(t.error.message) + (t.error.additionalDetails ? ` (${t.error.additionalDetails})` : '') : '') || st.lastError || '';
        if (t.status === 'interrupted') return finish(false, job.timedOut ? T('시간 초과로 중단') : job.preempted ? T('새 요청으로 전환되어 중단') : job.stopped ? T('사용자가 중단') : (msg || T('중단됨')));
        return finish(false, short(msg || T('Codex 턴이 실패했습니다'), 400));
      }
      if (method === 'error') {
        const e = p.error || {}; if (!e.message) return;
        if (!p.willRetry) st.lastError = short(String(e.message) + (e.additionalDetails ? ` (${e.additionalDetails})` : ''), 400); // a failed turn may carry no text of its own
        deps.onNote(job, (p.willRetry ? T('재시도 중: {0}', short(e.message, 300)) : T('오류: {0}', short(e.message, 300)))); return;
      }
      // The thread died under the turn (closed, or a system error): give turn/completed a moment to say why, then stop waiting for it.
      if ((method === 'thread/closed' || (method === 'thread/status/changed' && p.status && p.status.type === 'systemError')) && p.threadId === st.threadId && st.turnRequested) {
        const why = method === 'thread/closed' ? T('Codex가 스레드를 닫아 턴이 끝나지 못했습니다') : T('Codex 스레드에 시스템 오류가 나 턴이 끝나지 못했습니다');
        if (!st.deadTimer) st.deadTimer = setTimeout(() => finish(false, st.lastError || why), 3000);
        return;
      }
      if (method === 'thread/compacted' || method === 'context_compacted' || /compacted/i.test(method)) {
        if (deps.onCompaction) deps.onCompaction(job, method);
        deps.onNote(job, T('Codex 대화 컨텍스트가 압축되었습니다(다음 턴에서 복구 인덱스를 자동 주입합니다)'));
        return;
      }
      if (method === 'model/rerouted' && p.toModel) { st.model = p.toModel; deps.onNote(job, T`모델이 ${p.toModel}(으)로 바뀌었습니다`); return; }
      // 자동: Codex's own reviewer answered a request in place of a person; the card says what it let through or stopped
      if (method === 'item/autoApprovalReview/completed') {
        const r = p.review || {}, a = p.action || {};
        const what = brief(Array.isArray(a.command) ? a.command.join(' ') : a.command || a.path || a.host || a.type || '', 200);
        const verdict = r.status === 'approved' ? T('허용') : r.status === 'denied' ? T('거부') : r.status === 'timedOut' ? T('시간 초과') : T('중단');
        deps.onNote(job, T`Codex 자동 검토 ${verdict}${r.riskLevel ? ` (${T('위험도')} ${r.riskLevel})` : ''}: ${what}${r.rationale ? ' — ' + short(r.rationale, 200) : ''}`);
        return;
      }
      if (method === 'warning' && p.message && !/SessionEnd hook timeout/i.test(p.message)) { deps.onNote(job, short(p.message, 300)); return; }
      // everything else (thread/status/changed, hook/*, mcpServer/startupStatus/updated, deltas, serverRequest/resolved …) needs no action
    }

    // ---- things Codex asks us: each becomes an approval card, or under 자동 is allowed at once with a note ----
    async function onServerRequest(m) {
      const p = m.params || {};
      const ask = card => (st.done ? Promise.resolve('decline') : deps.ask(job, { ...card, requestId: m.id }));
      // item/tool/call, account/chatgptAuthTokens/refresh, attestation/generate …: this client does not provide them
      if (!/^(item\/(commandExecution|fileChange|permissions)\/requestApproval|mcpServer\/elicitation\/request|item\/tool\/requestUserInput|execCommandApproval|applyPatchApproval)$/.test(m.method)) return respondError(m.id, `not supported by this client: ${m.method}`);
      if (m.method === 'item/tool/requestUserInput' && deps.requestInput) {
        // A preference is not a grant. Only the exact active turn may ask.
        if (st.done || !st.turnRequested || !isCurrentGen() || (p.threadId && p.threadId !== st.threadId) ||
            (st.turnId && p.turnId && p.turnId !== st.turnId) || !Array.isArray(p.questions) ||
            p.questions.length > 12 || p.questions.some(q => typeof q?.id !== 'string' || !q.id) ||
            new Set(p.questions.map(q => q.id)).size !== p.questions.length) return respond(m.id, { answers: {} });
        if (inputRequests.has(m.id)) return;
        const visible = p.questions.filter(q => !q.isSecret);
        inputRequests.add(m.id);
        const values = visible.length ? await deps.requestInput(job, visible, { requestId: m.id }) : null;
        if (!inputRequests.delete(m.id) || st.done || !isCurrentGen()) return;
        let i = 0;
        const answers = Object.fromEntries(p.questions.map(q => [q.id, { answers: q.isSecret ? [] : values?.[i++] || [] }]));
        return respond(m.id, { answers });
      }
      if (pol.askNothing) { // read-only / plan turn: nothing is asked, and nothing the user kept earlier is applied
        deps.onNote(job, T('Codex가 승인을 요청했지만 읽기만·계획만 턴이라 묻지 않고 거부했습니다'));
        return respond(m.id, refusal(m.method));
      }
      if (m.method === 'item/commandExecution/requestApproval') {
        // The card shows the whole command line as Codex will run it. The parsed actions are a reading aid under it, never a
        // replacement: the first action of `ls && rm -rf …` is `ls`.
        const net = p.networkApprovalContext || null; // then the question is "may this host be reached"
        const actions = (Array.isArray(p.commandActions) ? p.commandActions : []).map(a => a && a.command).filter(Boolean);
        if (!p.command && !net) { deps.onNote(job, T('Codex가 실행 승인을 요청했지만 무엇을 실행하는지 받지 못해 거부했습니다')); return respond(m.id, refusal(m.method)); }
        const lines = [p.command ? clip(p.command, 6000) : `${net.protocol || ''} ${net.host || ''}`.trim()];
        if (p.command && net) lines.push(T`네트워크: ${net.protocol || ''} ${net.host || ''}`.trim());
        if (actions.length && !(actions.length === 1 && actions[0] === p.command)) lines.push(T('해석된 동작:') + '\n' + actions.map(a => '  ' + clip(a, 1500)).join('\n'));
        if (p.cwd) lines.push(T`실행 폴더: ${p.cwd}`);
        if (p.reason) lines.push(T`사유: ${short(p.reason, 500)}`);
        const avail = Array.isArray(p.availableDecisions) ? p.availableDecisions : ['accept', 'acceptForSession', 'decline'];
        if (pol.autoApprove) { // 자동: allowed at once, this request only (never "for the session"); the note says what ran outside the sandbox
          deps.onNote(job, `${p.command ? T('샌드박스 밖 실행') : T('네트워크 접근')}: ${brief(p.command || lines[0], 300)}${p.command && net ? ` · ${T`네트워크 ${net.host || ''}`}` : ''} — ${T(AUTO_OK)}`);
          return respond(m.id, { decision: 'accept' });
        }
        // "for the session" lasts as long as the app-server process, which here is this one turn
        const choices = [{ key: 'accept', label: T('허용'), style: 'allow' }];
        if (avail.includes('acceptForSession')) choices.push({ key: 'acceptForSession', label: T('이번 턴 동안 같은 요청 계속 허용') });
        choices.push({ key: 'decline', label: T('거부'), style: 'deny' });
        const pick = await ask({ kind: 'command', tool: p.command ? T('명령 실행') : T('네트워크 접근'), summary: lines.join('\n'), input: { command: p.command || null, cwd: p.cwd || null, reason: p.reason || null, network: net }, choices });
        return respond(m.id, { decision: pick === 'accept' || (pick === 'acceptForSession' && avail.includes('acceptForSession')) ? pick : 'decline' });
      }
      if (m.method === 'item/fileChange/requestApproval') {
        // the request names the patch only by item id; the files come from the fileChange item announced just before it
        const it = st.items.get(p.itemId);
        const changes = (it && Array.isArray(it.changes) ? it.changes : []).map(c => ({ path: c.path, kind: (c.kind && c.kind.type) || '', move: (c.kind && c.kind.move_path) || null, diff: short(c.diff || '', 3000) }));
        if (!changes.length) { deps.onNote(job, T('Codex가 파일 변경 승인을 요청했지만 변경 목록을 받지 못해 거부했습니다')); return respond(m.id, refusal(m.method)); }
        const lines = [];
        if (p.grantRoot) lines.push(T`이 폴더 아래 쓰기를 허용해 달라는 요청: ${p.grantRoot}`);
        if (p.reason) lines.push(T`사유: ${short(p.reason, 500)}`);
        const listed = changes.map(c => `${c.kind} ${c.path}${c.move ? ' → ' + c.move : ''}`);
        lines.push(clip(listed.join('\n'), 8000));
        if (pol.autoApprove) { // 자동: this patch only ("accept", never "for the session")
          deps.onNote(job, T`샌드박스 밖 파일 변경 ${listed.length}건: ${brief(listed.join(', '), 300)} — ${T(AUTO_OK)}`);
          return respond(m.id, { decision: 'accept' });
        }
        const pick = await ask({ kind: 'fileChange', tool: T('파일 변경'), summary: lines.join('\n'), input: { changes: changes.slice(0, 60), reason: p.reason || null, grantRoot: p.grantRoot || null },
          choices: [{ key: 'accept', label: T('허용'), style: 'allow' }, { key: 'acceptForSession', label: T('이번 턴 동안 계속 허용') }, { key: 'decline', label: T('거부'), style: 'deny' }] });
        return respond(m.id, { decision: pick === 'accept' || pick === 'acceptForSession' ? pick : 'decline' });
      }
      if (m.method === 'item/permissions/requestApproval') {
        const want = p.permissions || {};
        const lines = []; // one line per thing asked for, so a broad path cannot hide at the end of a long list
        if (want.network) lines.push(T('네트워크: {0}', JSON.stringify(want.network)));
        for (const [k, v] of Object.entries(want.fileSystem || {})) { if (Array.isArray(v)) for (const x of v) lines.push(T`파일 ${k}: ${typeof x === 'string' ? x : JSON.stringify(x)}`); else if (v != null) lines.push(T`파일 ${k}: ${JSON.stringify(v)}`); }
        if (!lines.length) { deps.onNote(job, T('Codex가 추가 권한을 요청했지만 내용을 받지 못해 거부했습니다')); return respond(m.id, refusal(m.method)); }
        const granted = {}; if (want.network) granted.network = want.network; if (want.fileSystem) granted.fileSystem = want.fileSystem; // only what the lines above name
        if (pol.autoApprove) { // 자동: what was asked for, for this turn only
          deps.onNote(job, T`추가 권한(이번 턴 동안): ${brief(lines.join(', '), 300)} — ${T(AUTO_OK)}`);
          return respond(m.id, { permissions: granted, scope: 'turn' });
        }
        const pick = await ask({ kind: 'permissions', tool: T('추가 권한'), summary: (p.reason ? T`사유: ${short(p.reason, 500)}` + '\n' : '') + clip(lines.join('\n'), 8000), input: { permissions: want, cwd: p.cwd || null, reason: p.reason || null },
          choices: [{ key: 'turn', label: T('이번 턴 동안 허용'), style: 'allow' }, { key: 'decline', label: T('거부'), style: 'deny' }] }); // a "session" grant would end with this turn's process anyway
        if (pick !== 'turn') return respond(m.id, refusal(m.method));
        return respond(m.id, { permissions: granted, scope: 'turn' });
      }
      if (m.method === 'mcpServer/elicitation/request') {
        const meta = p._meta && typeof p._meta === 'object' ? p._meta : {};
        if ((p.serverName === 'agentchat' || p.serverName === 'claude') && typeof meta.tool_name === 'string') {
          const prefix = 'mcp__' + p.serverName + '__';
          const tool = meta.tool_name.startsWith(prefix) ? meta.tool_name : prefix + meta.tool_name;
          const denied = deniedAssignment(job, tool, meta.tool_params);
          if (denied) {
            deps.onNote(job, denied);
            return respond(m.id, { action: 'decline', content: null, _meta: null });
          }
        }
        // the server name comes from Codex itself; the connector name is whatever the asking server says, so it never stands alone
        const who = (meta.connector_name ? `${short(meta.connector_name, 60)} · ` : '') + T`MCP 서버 ${p.serverName || ''}`;
        if (p.mode === 'url') {
          const pick = await ask({ kind: 'elicitation', tool: who, summary: `${p.message || ''}\n${p.url || ''}`.trim(), input: { server: p.serverName, url: p.url || null },
            choices: [{ key: 'once', label: T('확인'), style: 'allow' }, { key: 'decline', label: T('거부'), style: 'deny' }] });
          return respond(m.id, { action: pick === 'once' ? 'accept' : 'decline', content: null, _meta: null });
        }
        const fields = p.requestedSchema && p.requestedSchema.properties && typeof p.requestedSchema.properties === 'object' ? Object.keys(p.requestedSchema.properties) : [];
        const required = p.requestedSchema && Array.isArray(p.requestedSchema.required) ? p.requestedSchema.required : [];
        if (required.length) { // a form we cannot fill in from a button: say so instead of guessing values
          deps.onNote(job, T`${who}가 입력 양식(${required.join(', ')})을 요청했지만 이 창에서는 채울 수 없어 거부했습니다`);
          return respond(m.id, { action: 'decline', content: null, _meta: null });
        }
        const persist = Array.isArray(meta.persist) ? meta.persist : typeof meta.persist === 'string' ? [meta.persist] : []; // both offered: an array; one: a plain string
        const shownList = Array.isArray(meta.tool_params_display) ? meta.tool_params_display.map(d => `${d.display_name || d.name}: ${typeof d.value === 'string' ? d.value : JSON.stringify(d.value)}`) : [];
        const shown = shownList.join(', ');
        // "For this conversation" / "always" are kept by this client (deps.recall / deps.remember), in the chat's own settings where
        // the user can see and withdraw them. Codex is never told "always": that would be written into Codex's own files
        // (~/.codex/computer-use/config.toml, or an approval rule in config.toml), out of this window's reach. It is told
        // "session" at most, which it keeps for the thread only.
        // What a kept approval covers: for computer use, the app (the same approval whichever of Codex's computer-use runtimes
        // asks). For anything else, only the very same request again — same server, tool, question and arguments — because the
        // arguments are what the approval was about (which web origin, which upload target, which permission mode).
        const app = meta.tool_params && typeof meta.tool_params.app === 'string' ? meta.tool_params.app : '';
        const isApp = meta.connector_id === 'computer-use' && CUA_SERVERS.has(p.serverName) && !!app;
        const memoKey = meta.codex_approval_kind !== 'mcp_tool_call' || !p.message ? null
          : isApp ? `computer-use|${app}`
          : ['mcp', p.serverName || '', meta.connector_id || '', meta.tool_name || '', p.message, JSON.stringify(meta.tool_params === undefined ? null : meta.tool_params)].join('|');
        const accepted = { action: 'accept', content: {}, _meta: persist.includes('session') ? { persist: 'session' } : null };
        if (pol.autoApprove && meta.codex_approval_kind === 'mcp_tool_call') { // 자동: the approval is given at once, for this request only; nothing is kept here or in Codex
          deps.onNote(job, `${who}: ${short(shown || p.message, 200)} — ${T(AUTO_OK)}`);
          return respond(m.id, { action: 'accept', content: {}, _meta: null });
        }
        const memo = memoKey && deps.recall ? deps.recall(job, memoKey) : null;
        if ((memo === 'session' || memo === 'always') && persist.includes(memo)) {
          deps.onNote(job, T`${who}: ${short(shown || p.message, 200)} — ${memo === 'always' ? T('항상 허용') : T('이 대화 동안 허용')}해 둔 대로 진행합니다`);
          return respond(m.id, accepted);
        }
        const choices = [{ key: 'once', label: T('이번만 허용'), style: 'allow' }];
        if (persist.includes('session')) choices.push({ key: 'session', label: isApp ? T('이 대화 동안 허용') : T('이 대화 동안 같은 요청 허용') });
        if (persist.includes('always')) choices.push({ key: 'always', label: isApp ? T('항상 허용') : T('같은 요청 항상 허용') });
        choices.push({ key: 'decline', label: T('거부'), style: 'deny' });
        // computer use waits five minutes for this answer on its side (the desktop bridge's own timer); the card must not outlive it
        const timeoutMs = meta.connector_id === 'computer-use' ? 270000 : undefined;
        const pick = await ask({ kind: 'elicitation', tool: who, timeoutMs, summary: clip(p.message || T('확인 요청'), 2000) + (shownList.length ? '\n' + clip(shownList.join('\n'), 6000) : '') + (meta.riskLevel === 'high' ? '\n' + T('위험도: 높음') : '') + (fields.length ? '\n' + T`(선택 입력: ${fields.join(', ')})` : ''), input: { server: p.serverName || null, message: p.message || null, params: meta.tool_params || null, risk: meta.riskLevel || null }, choices });
        if (pick !== 'once' && !(pick === 'session' && persist.includes('session')) && !(pick === 'always' && persist.includes('always'))) return respond(m.id, { action: 'decline', content: null, _meta: null });
        if (pick === 'once') return respond(m.id, { action: 'accept', content: {}, _meta: null });
        if (memoKey && deps.remember) deps.remember(job, memoKey, pick, isApp ? `Computer Use · ${shown || app}` : `${who} · ${p.message}${shown ? ' · ' + shown : ''}`);
        return respond(m.id, accepted);
      }
      if (m.method === 'item/tool/requestUserInput') {
        const answers = {};
        for (const q of p.questions || []) {
          if (q.isSecret || !Array.isArray(q.options) || !q.options.length) { answers[q.id] = { answers: [] }; continue; } // free text / secrets are not asked through a button
          const choices = q.options.slice(0, 6).map((o, i) => ({ key: `opt${i}`, label: short(o.label || String(i + 1), 40), style: i === 0 ? 'allow' : undefined }));
          choices.push({ key: 'decline', label: T('답하지 않음'), style: 'deny' });
          const pick = await ask({ kind: 'question', tool: T('Codex의 질문'), summary: `${q.header ? q.header + ': ' : ''}${q.question || ''}\n` + q.options.slice(0, 6).map((o, i) => `${i + 1}. ${o.label}${o.description ? ' — ' + o.description : ''}`).join('\n'), input: { question: q.question, options: q.options }, choices });
          const k = /^opt(\d+)$/.exec(String(pick)); answers[q.id] = { answers: k ? [q.options[Number(k[1])].label] : [] };
        }
        return respond(m.id, { answers });
      }
      if (m.method === 'execCommandApproval' || m.method === 'applyPatchApproval') { // legacy (v1) requests
        const summary = m.method === 'execCommandApproval' ? (Array.isArray(p.command) ? p.command.join(' ') : String(p.command || '')) : Object.keys(p.fileChanges || {}).join('\n');
        if (pol.autoApprove) { // 자동: the same for the legacy requests; one that names nothing is turned down
          if (!summary.trim()) { deps.onNote(job, T('Codex가 승인을 요청했지만 무엇을 하려는지 받지 못해 거부했습니다')); return respond(m.id, refusal(m.method)); }
          deps.onNote(job, `${m.method === 'execCommandApproval' ? T('샌드박스 밖 실행') : T('샌드박스 밖 파일 변경')}: ${brief(summary, 300)} — ${T(AUTO_OK)}`);
          return respond(m.id, { decision: 'approved' });
        }
        const pick = await ask({ kind: 'legacy', tool: m.method === 'execCommandApproval' ? T('명령 실행') : T('파일 변경'), summary: short(summary, 600) + (p.reason ? '\n' + T`사유: ${short(p.reason, 300)}` : ''), input: p,
          choices: [{ key: 'accept', label: T('허용'), style: 'allow' }, { key: 'decline', label: T('거부'), style: 'deny' }] });
        return respond(m.id, pick === 'accept' ? { decision: 'approved' } : refusal(m.method));
      }
    }

    // A writer lock belongs to another process. notLoaded describes THIS
    // connection only, so also inspect the latest persisted turn. Never load
    // all items (which may include large images) just to decide if it ended.
    async function writerState(threadId) {
      const status = await request('thread/read', { threadId, includeTurns: false });
      if (status?.thread?.id !== threadId) return 'unknown';
      const type = status.thread.status?.type;
      if (type === 'active') return 'busy';
      if (!['idle', 'notLoaded'].includes(type) || cancelled()) return 'unknown';
      const result = await request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' });
      const last = result?.data?.[0];
      if (last?.status === 'inProgress') return 'busy';
      return last?.id && last.status === 'completed' ? 'complete' : 'unknown';
    }
    async function checkWriter(id) {
      let alarm;
      try {
        const deadline = new Promise(resolve => { alarm = setTimeout(() => resolve('unknown'), 3000); });
        return await Promise.race([writerState(id), deadline]);
      } catch { return 'unknown'; }
      finally { clearTimeout(alarm); }
    }
    const cancelled = () => st.closed || st.done || job.stopped || job.timedOut;

    // ---- the turn itself ----
    (async () => {
      await request('initialize', { clientInfo: deps.clientInfo || { name: 'agent_chat', title: 'Agent Chat', version: '1.0.0' }, capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: QUIET } });
      send({ method: 'initialized' });
      const base = { cwd: job.cwd, approvalPolicy: pol.approvalPolicy, approvalsReviewer: pol.reviewer, sandbox: pol.sandbox };
      if (job.model) base.model = job.model;
      // A thread may be locked or missing from disk. Only the failed resume can be replaced. Never
      // replay turn/start or retry a stopped request, even on an identical error.
      let res, recovered = false, waited = false, busy = false;
      for (;;) {
        if (cancelled()) return;
        const id = job.resumeId;
        try {
          res = (await (id ? request('thread/resume', { threadId: id, excludeTurns: true, ...base }) : request('thread/start', base))) || {};
          break;
        } catch (e) {
          if (cancelled()) throw e;
          const locked = id && e.message === 'thread ' + id + ' already has an active writer';
          if (locked && !recovered) {
            // Give a closing writer one chance to release the original thread.
            // If it is working, wait once more. Never branch from an active
            // turn: its answer may not yet be in the saved ACC transcript.
            if (!waited) {
              waited = true;
              await new Promise(resolve => setTimeout(resolve, 400));
              continue;
            }
            if (busy) throw Error(T('다른 창에서 이 대화를 작업 중입니다. 작업이 끝난 뒤 다시 보내세요. 새 요청은 실행하지 않았습니다.'));
            const state = await checkWriter(id);
            if (cancelled() || job.resumeId !== id) throw e;
            if (state === 'busy') {
              busy = true;
              deps.onNote(job, T('다른 창의 작업이 끝나기를 잠시 기다립니다.'));
              await new Promise(resolve => setTimeout(resolve, 2000));
              continue;
            }
            if (state !== 'complete') throw Error(T('다른 창의 작업이 끝났는지 확인할 수 없어 새 요청을 실행하지 않았습니다. 원래 창을 확인하세요.'));
          }
          if (id && !recovered && (locked || e.message === 'no rollout found for thread id ' + id)) {
            const fresh = !busy && deps.onMissingRollout?.(job, prompt);
            if (!fresh || job.resumeId) {
              if (locked) throw Error(T('기존 세션이 잠겨 있고 저장된 대화로 안전하게 이어갈 수 없습니다. 원래 창에서 계속하세요.'));
              throw e;
            }
            prompt = fresh;
            recovered = true;
            deps.onNote(job, locked
              ? T('이전 세션은 다른 창이 열어 두었습니다. 원본을 그대로 두고 이 대화의 저장 기록으로 새 Codex 세션을 시작합니다.')
              : T('이전 Codex 세션을 찾을 수 없어 이 대화에 저장된 기록으로 새 세션을 시작합니다.'));
            continue;
          }
          if (waited || /already has an active writer/.test(e.message)) throw e;
          // Older builds may require the user reviewer. This never changes thread identity.
          if (base.approvalsReviewer !== 'auto_review' || /^no rollout found for thread id /.test(e.message)) throw e;
          deps.onNote(job, T('이 Codex는 자동 검토를 받지 않아, 안전처럼 승인 카드로 묻습니다.'));
          base.approvalsReviewer = 'user';
        }
      }
      if (cancelled()) return;
      const thread = res.thread || {};
      if (!thread.id) throw new Error(T('thread id를 받지 못했습니다'));
      // the reply states what the thread really runs with: never start a turn in a wider sandbox than this mode asked for
      const got = res.sandbox?.type;
      const network = pol.want === 'readOnly' && res.sandbox?.networkAccess === true;
      if (network || (got && !(SANDBOX_RANK[got] <= SANDBOX_RANK[pol.want]))) return finish(false, T`Codex가 요청한 샌드박스(${pol.sandbox})보다 넓은 권한(${network ? 'networkAccess' : got})으로 스레드를 열어 턴을 시작하지 않았습니다. Codex 설정(config.toml이나 관리 정책)을 확인하세요.`);
      if (res.approvalsReviewer && res.approvalsReviewer !== 'user' && pol.reviewer === 'user' && !pol.askNothing) deps.onNote(job, T`Codex 설정이 승인 검토를 ${res.approvalsReviewer}에 맡기고 있어 승인 카드가 뜨지 않을 수 있습니다`);
      st.threadId = thread.id; st.model = res.model || thread.model || st.model;
      deps.onSession(job, thread.id, thread,{model:st.model,sandbox:res.sandbox?.type,approvalPolicy:res.approvalPolicy,approvalsReviewer:res.approvalsReviewer});
      const input = [{ type: 'text', text: String(prompt || ''), text_elements: [] }];
      const images = deps.imagesOf ? deps.imagesOf(job) : (job.attachments || []).filter(a => a && a.path && /^image\//i.test(String(a.type || ''))).map(a => a.path);
      for (const p of images) input.push({ type: 'localImage', path: p });
      const turn = { threadId: thread.id, input };
      if (job.effort) turn.effort = job.effort;
      st.turnRequested = true;
      const tr = await request('turn/start', turn);
      if (tr && tr.turn && tr.turn.id && !st.turnId) st.turnId = tr.turn.id;
      if (job.stopped) job.child.kill();
    })().catch(e => { if (!st.done) { finish(false, short(T`Codex app-server 요청 실패: ${e && e.message || e}`, 400)); } });
  }
  return { run };
}

module.exports = { createCodexAppServer, policyFor, summaryOf };
