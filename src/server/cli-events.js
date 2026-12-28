'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('./i18n');
const { num } = require('./usage');

// The standalone Claude CLI keeps its own login; when that expires every Claude turn fails until the user signs in again.
const authHint = e => (/Failed to authenticate|OAuth session expired|not logged in|Please run \/login|Invalid API key/i.test(e) ? T`${e} → 이 PC의 Claude CLI 로그인이 만료됐습니다. 터미널에서 claude auth login 을 실행해 다시 로그인하면 됩니다.` : e);

function toolSummary(agent, item) {
  if (agent === 'claude') {
    const i = item.input || {};
    const d = i.command || i.file_path || i.pattern || i.query || i.url || i.description || '';
    return { name: item.name, detail: String(d).slice(0, 200) };
  }
  if (item.type === 'command_execution') return { name: 'command', detail: String(item.command || '').slice(0, 200) + (item.exit_code != null ? ` (exit ${item.exit_code})` : '') };
  if (item.type === 'file_change') return { name: 'file_change', detail: (item.changes || []).map(c => `${c.kind || ''} ${c.path || ''}`).join(', ').slice(0, 200) };
  if (item.type === 'mcp_tool_call') return { name: `mcp:${item.server || ''}/${item.tool || ''}`, detail: '' };
  if (item.type === 'web_search') return { name: 'web_search', detail: String(item.query || '').slice(0, 200) };
  return { name: item.type || 'item', detail: '' };
}

// File and step tracking also use these writers. They are ready before the stream parsers.
function createCliRecords({ versions, turnCtx }) {
  function versionEvent(job,type,body) {
    if (!job.version) return;
    try { versions.event(job.version,type,body); } catch(e) { job.versionError=e.message; }
  }

  const previewLimit = 4000;
  function toolText(content, studio) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    // One extra character distinguishes an exact fit from a truncated preview.
    const parts = [];
    let length = 0;
    for (const part of content) {
      const value = part?.type === 'text' ? part.text : part?.content?.type === 'text' ? part.content.text : '';
      if (!value) continue;
      const text = String(value);
      if (parts.length) length++;
      parts.push(studio ? text : text.slice(0, previewLimit + 1 - length));
      length += text.length;
      if (!studio && length > previewLimit) break;
    }
    return parts.join('\n');
  }

  function versionToolResult(job, toolId, state, content, exitCode) {
    // The turn index always receives the original output. Ordinary version records keep a preview.
    if (turnCtx && job.tc) turnCtx.toolResult(job, toolId == null ? '' : String(toolId), state, content, exitCode);
    if (!job.version) return;
    const text = toolText(content, job.studio);
    versionEvent(job, 'tool.result', {
      toolId, state, exitCode: exitCode ?? null, output: job.studio ? text : text.slice(0, previewLimit),
      truncated: !job.studio && text.length > previewLimit,
      ...(job.studio && content != null && typeof content !== 'string' ? { reported: content } : {}),
    });
    if (job.studio && versions.active.has(job.version)) {
      try {
        versions.tx(() => versions.studio.runtime.capture(job, job.version, versions.snapshotIncremental(job.cwd), 'tool'));
      } catch (e) { job.versionError = e.message; }
    }
  }

  function markCompaction(job, agent, reason) {
    if (!versions) return;
    try {
      const proj = job.studio?.p || versions.manifest(job.cwd)?.project_id
        || versions.db.prepare('SELECT project FROM spaces WHERE folder=?').get(fs.realpathSync(job.cwd))?.project || '__global__';
      const convKey = job.studio ? ('studio-task:' + job.studio.task) : (job.root || job.sessionId || job.cwd);
      versions.contextIndex.markCompaction({
        projectId: proj, convRoot: convKey, sessionId: job.sessionId || job.resumeId, agent, reason: agent + '_' + reason,
      });
    } catch {}
  }

  return { versionEvent, versionToolResult, markCompaction };
}

function createCliEvents({
  userPrompts, broadcast, finishJob, linkSession, timeoutLabel, ctxLive, claudeSubs, claudeNoteModel, agyUpdate,
  records: { versionEvent, versionToolResult, markCompaction },
  steps: { stepFirst, stepAdd, stepText, stepThink, stepThinkChunk, stepTool, stepEnd,
    subStep, subStepSync, claudeStepOf, genericStepOf, codexStepDone },
  files: { captureTouchedBefore, rememberToolFile, finishToolFile, addFile }, fileJournal,
  usage: { claudeUsage, agyUsage, codexUsage },
  limits: { agyLimitsRefresh, noteCodexLive, noteLimits, normalizeClaudeLimits, limitLine },
  approvals: { approvalsOf, approvalDecide },
}) {
  // A turn whose first result waited for a background agent ends when the CLI does (every result read), or CLAUDE_HOLD_MS after it.
  const CLAUDE_HOLD_MS = 10 * 60 * 1000;
  function claudeHold(job) {
    if (job.claudeHeld) return;
    job.claudeHeld = true;
    job.claudeHoldTimer = setTimeout(() => { if (job.status !== 'done') finishJob(job, claudeFinal(job)); }, CLAUDE_HOLD_MS);
  }
  // What a Claude turn ends with, from every result line it printed (claude-subagents.js noteResult). A turn already stopped, replaced or
  // timed out stays so even when a result line slips out while its process tree is being ended (taskkill takes a moment).
  function claudeFinal(job) {
    const a = job.resAcc || { n: 0, texts: [] }, last = a.last || {}, bad = a.lastError;
    const cut = job.timedOut ? T`시간 초과(${timeoutLabel(job.limitMs)})로 중단` : job.preempted ? T('새 요청으로 전환되어 중단') : job.stopped ? T('사용자가 중단') : null;
    const finalText = a.n > 1 ? (a.texts.join('\n\n') || job.text_out) : (typeof last.result === 'string' ? last.result : job.text_out);
    return { ok: !a.error && !cut, error: cut || (a.error ? authHint(String((bad && (bad.result || bad.error)) || T('오류')).slice(0, 400)) : null), finalText, usage: claudeUsage(job, last) };
  }

  // Codex app-server sends callbacks locally and serialized events from a worker.
  function codexTool(job, t) {
    const state = t.failed ? 'fail' : 'done';
    if (!t.started) versionToolResult(job, t.id, state, t.output, t.exitCode);
    broadcast('job.tool', { jobId: job.id, name: t.name, detail: t.detail, started: !!t.started });
    if (t.started) stepTool(job, { id: t.id, tool: t.name, ...genericStepOf(t.name, t.detail), input: t.input });
    else if (!stepEnd(job, t.id, state)) stepTool(job, { id: t.id, tool: t.name, ...genericStepOf(t.name, t.detail), state, input: t.input });
  }

  function claudeLine(job, o, defer, finishOrDefer) {
    if (o.type === 'system' && o.subtype === 'init' && job.mode === 'auto' && o.permissionMode && o.permissionMode !== 'auto' && !job.autoFallback) { job.autoFallback = o.permissionMode; broadcast('job.note', { jobId: job.id, note: T('이 모델이나 요금제에서는 Claude 자동 모드를 쓸 수 없어, 안전처럼 명령마다 물어봅니다.') }); }
    if (o.type === 'system' && o.subtype === 'init' && o.session_id) {
      if (job.claudeInit) return; // a background agent can start the main loop again
      job.claudeInit = true;
      versionEvent(job, 'agent.ready', { model: o.model, tools: o.tools, skills: o.skills, agents: o.agents, permissionMode: o.permissionMode });
      if (!defer) {
        claudeNoteModel(job, o.model, o.claude_code_version);
        job.sessionId = o.session_id;
        linkSession(job);
        broadcast('job.session', { jobId: job.id, sessionId: job.sessionId });
      }
    }
    else if (o.type === 'system' && /^task_/.test(String(o.subtype || ''))) { // a subagent started, went on or ended (claude-subagents.js)
      const id = claudeSubs.subEvent(job, o), s = id && job.subs.get(id);
      if (s) { if (s.bg && s.st !== 'run') stepEnd(job, id, s.st); subStepSync(job, id); }
    }
    else if (o.type === 'system' && (o.subtype === 'compact_boundary' || /compact/i.test(String(o.subtype || '')))) {
      markCompaction(job, 'claude', o.subtype || 'compact');
      broadcast('job.note', { jobId: job.id, note: T('Claude 대화 컨텍스트가 압축되었습니다(다음 턴에서 복구 인덱스를 자동 주입합니다)') });
    }
    else if (o.type === 'assistant' && o.message && Array.isArray(o.message.content) && o.parent_tool_use_id) { // a subagent's own message: its steps go under its Agent call and its text is not the answer
      const par = String(o.parent_tool_use_id);
      claudeSubs.subMessage(job, par, o);
      for (const c of o.message.content) {
        if (!c) continue;
        if (c.type === 'text' && String(c.text || '').trim()) subStep(job, par, { kind: 'say', label: c.text.trim().split('\n', 1)[0], detail: c.text.trim() });
        else if (c.type === 'thinking' && c.thinking) subStep(job, par, { kind: 'think', label: stepFirst(c.thinking.trim()), detail: c.thinking.trim() });
        else if (c.type === 'tool_use') {
          if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.name) && c.input && c.id) { const file = c.input.file_path || c.input.notebook_path; addFile(job, file, c.name === 'Write' ? 'write' : 'edit'); rememberToolFile(job, c.id, file); }
          subStep(job, par, { kind: 'tool', tool: c.name, ...claudeStepOf(c), id: c.id, input: c.input });
        }
      }
      subStepSync(job, par);
    }
    else if (o.type === 'assistant' && o.message && Array.isArray(o.message.content)) {
      if (o.message.model && !job.modelSeen) { job.modelSeen = o.message.model; broadcast('job.note', { jobId: job.id, note: T`모델: ${o.message.model}` }); }
      if (o.message.usage) {
        const mu = o.message.usage;
        const c = num(mu.input_tokens) + num(mu.cache_read_input_tokens) + num(mu.cache_creation_input_tokens);
        if (c) { job.ctxTokens = c; ctxLive(job, c, 0); }
      }
      for (const c of o.message.content) {
        if (c.type === 'text' && c.text) { job.text_out = (job.text_out || '') + (job.text_out ? '\n\n' : '') + c.text; broadcast('job.text', { jobId: job.id, text: c.text }); stepText(job, c.text); }
        else if (c.type === 'thinking' && c.thinking) stepThink(job, c.thinking); // the thought (or its summary) when the model sends one
        else if (c.type === 'tool_use') {
          if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.name) && c.input && c.id) {
            const file=c.input.file_path || c.input.notebook_path;
            addFile(job,file,c.name === 'Write' ? 'write' : 'edit');
            rememberToolFile(job,c.id,file);
          }
          broadcast('job.tool', { jobId: job.id, ...toolSummary('claude', c) });
          const agentCall = claudeSubs.isAgentTool(c.name) && c.id && claudeSubs.subStart(job, c); // a subagent starts: its events and messages are taken from here on
          stepTool(job, { id: c.id, tool: c.name, ...claudeStepOf(c), input: c.input });
          if (agentCall) subStepSync(job, String(c.id));
        }
      }
    } else if (o.type === 'user' && o.message && Array.isArray(o.message.content)) { // tool results: how each call ended
      for (const c of o.message.content) if (c && c.type === 'tool_result' && c.tool_use_id) {
        const id = String(c.tool_use_id), sub = !o.parent_tool_use_id && job.subs && job.subs.get(id);
        finishToolFile(job,c.tool_use_id,!c.is_error);
        if (sub) { claudeSubs.subResult(job, id, o.tool_use_result, !!c.is_error); if (!(sub.bg && sub.st === 'run')) stepEnd(job, id, sub.st === 'run' ? 'done' : sub.st); subStepSync(job, id); } // a background agent's call returns at once: its step ends with its notice
        else stepEnd(job, c.tool_use_id, c.is_error ? 'fail' : 'done');
        versionToolResult(job,c.tool_use_id,c.is_error?'fail':'done',c.content);
      }
    } else if (o.type === 'tool_use_summary' && o.summary) { // only when CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES is set (it costs a small model call per batch)
      stepAdd(job, { kind: 'sum', label: o.summary });
    } else if (o.type === 'rate_limit_event' && o.rate_limit_info) {
      const account = job.account?.id;
      const lim = account ? noteLimits('claude', normalizeClaudeLimits(o.rate_limit_info, account), false, account)
        : noteLimits('claude', normalizeClaudeLimits(o.rate_limit_info));
      broadcast('job.note', { jobId: job.id, note: T('한도: {0}', limitLine(lim)) });
    } else if (o.type === 'result') {
      if (!defer && o.session_id) { job.sessionId = o.session_id; linkSession(job); }
      claudeSubs.noteResult(job, o);
      // A turn that ran a background agent prints more than one result: the first waits for the agent and for the main loop's answer to
      // its notice, the next follows at once. It ends when the CLI does, with every result's text and usage.
      if (!defer && !job.timedOut && !job.preempted && !job.stopped && claudeSubs.subBackground(job, o)) { claudeHold(job); return; }
      finishOrDefer(claudeFinal(job)); // the user's stop, a replacement or the time limit is what a cut turn ends with (claudeFinal)
    }
  }

  function agyPrintLine(job, o, defer, finishOrDefer) {
    if (o.event === 'init' && o.conversation_id) {
      if (!defer) { job.sessionId = o.conversation_id; linkSession(job); broadcast('job.session', { jobId: job.id, sessionId: job.sessionId }); }
      if (o.init && o.init.model) { job.modelSeen = o.init.model; broadcast('job.note', { jobId: job.id, note: T`모델: ${o.init.model}` }); }
    } else if (o.event === 'step_update' && o.step_update) {
      const s = o.step_update;
      // result.usage is the conversation's running total; this turn's tokens are the sum of its own model calls
      if (s.usage && s.state === 'DONE') {
        const a = job.agyTok || (job.agyTok = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0 });
        for (const k of Object.keys(a)) a[k] += num(s.usage[k]);
        const c = num(s.usage.input_tokens) + num(s.usage.cache_read_tokens);
        if (c) { job.ctxTokens = c; ctxLive(job, c, 0); }
      }
      if (s.step_type === 'agent_response' && s.text_delta) { job.text_out = (job.text_out || '') + s.text_delta; broadcast('job.text', { jobId: job.id, text: s.text_delta, delta: true }); stepText(job, s.text_delta, true); }
      else if ((s.step_type === 'thought' || s.step_type === 'thinking') && (s.thought_delta || s.text_delta || s.thought || s.text)) {
        if (s.thought_delta || s.text_delta) stepThinkChunk(job, s.thought_delta || s.text_delta);
        else stepThink(job, s.thought || s.text);
      }
      else if (s.step_type === 'tool' && (s.state === 'DONE' || s.state === 'ERROR')) { // ERROR: failed, or refused because print mode cannot ask
        const ti = s.tool_info || {}; const name = s.tool_name || ti.name || 'tool'; const p = ti.parameters || {};
        const target = p.Path || p.TargetFile || p.AbsolutePath || '';
        versionToolResult(job,s.tool_call_id||name,s.state,ti.output || ti.error);
        if (s.state === 'DONE' && !ti.error && !ti.is_error && /^(write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content)$/.test(name) && target) addFile(job, path.isAbsolute(String(target)) ? String(target) : path.join(job.cwd, String(target)), /^write/.test(name) ? 'write' : 'edit', true);
        broadcast('job.tool', { jobId: job.id, name, detail: String(p.CommandLine || target || p.Query || p.Url || p.SearchDirectory || '').slice(0, 200) + (s.state === 'ERROR' || ti.error ? T(' (거부 또는 오류)') : '') });
        stepTool(job, { tool: name, ...genericStepOf(name, String(p.CommandLine || target || p.Query || p.Url || p.SearchDirectory || '')), state: s.state === 'ERROR' || ti.error ? 'fail' : 'done', input: p });
      }
    } else if (o.event === 'result' && o.result) {
      const r = o.result; if (!defer && r.conversation_id) { job.sessionId = r.conversation_id; linkSession(job); }
      const denied = Array.isArray(r.denied_actions) && r.denied_actions.length ? r.denied_actions.map(d => d.display_name || d.action).join(', ') : '';
      const answer = typeof r.response === 'string' && r.response.trim() ? r.response.trim() : (job.text_out || '');
      const blocked = r.status === 'SUCCESS' && !!denied && !answer.trim(); // refused and nothing said: not an answer, so a debate, a team or a delegating model must not take it for one
      const ok = r.status === 'SUCCESS' && !blocked;
      finishOrDefer({ ok, error: ok ? null : blocked ? T`답변 없이 끝났습니다. 화면 없는 실행이라 권한 요청(${denied})이 자동으로 거부되었습니다.` : String(r.error || r.status || T('오류')).slice(0, 400), finalText: answer, usage: agyUsage(job, job.agyTok || r.usage) });
      if (!defer) agyLimitsRefresh();
    }
  }

  function codexExecLine(job, o, defer, finishOrDefer) {
    if (o.type === 'thread.started' && o.thread_id) { if (!defer) { job.sessionId = o.thread_id; linkSession(job); broadcast('job.session', { jobId: job.id, sessionId: job.sessionId }); } }
    else if (o.type === 'item.started' && o.item) {
      if (o.item.type === 'file_change') {
        for (const change of o.item.changes || []) {
          captureTouchedBefore(job, change.path);
          fileJournal?.capture(job.fileJournal, change.path, 'before');
        }
      }
      if (o.item.type !== 'agent_message' && o.item.type !== 'reasoning') {
        const g = toolSummary('codex', o.item);
        broadcast('job.tool', { jobId: job.id, ...g, started: true });
        stepTool(job, { id: o.item.id, tool: g.name, ...genericStepOf(g.name, g.detail), input: o.item });
      }
    }
    else if (o.type === 'item.completed' && o.item) {
      const it = o.item;
      if (it.type === 'agent_message' && it.delivery === 'async' && userPrompts) {
        // The print-only transport has no steer channel. Still surface the notice.
        userPrompts.asynchronous(job, it);
      }
      else if (it.type === 'agent_message' && it.text) { job.text_out = (job.text_out || '') + (job.text_out ? '\n\n' : '') + it.text; broadcast('job.text', { jobId: job.id, text: it.text }); stepText(job, it.text); }
      else if (it.type === 'error') { job.lastError = String(it.message || '').slice(0, 400); if (!/SessionEnd hook timeout/i.test(job.lastError)) broadcast('job.note', { jobId: job.id, note: job.lastError }); }
      else if (it.type === 'reasoning') stepThink(job, it.text || ''); // the reasoning summary, when Codex sends one
      else {
        if (it.type === 'file_change' && it.status === 'completed' && !it.is_error) {
          for (const ch of it.changes || []) {
            if (!ch.path || ch.is_error) continue;
            const file = String(ch.path);
            addFile(job, path.isAbsolute(file) ? file : path.join(job.cwd, file), ch.kind || 'edit', true);
          }
        }
        broadcast('job.tool', { jobId: job.id, ...toolSummary('codex', it) });
        codexStepDone(job, it);
      }
    } else if (o.type === 'turn.completed') finishOrDefer({ ok: true, error: null, finalText: job.text_out, usage: codexUsage(job, o.usage) });
    else if (o.type === 'turn.failed' || o.type === 'error') finishOrDefer({ ok: false, error: String((o.error && o.error.message) || o.message || T('오류')).slice(0, 400) });
  }

  function codexAppEvent(job, o, finishOrDefer) {
    if (o._cx === 'session') {
      if (o.model) { job.modelSeen = o.model; broadcast('job.note', { jobId: job.id, note: T`모델: ${o.model}` }); }
    } else if (o._cx === 'text' && o.text) {
      job.text_out = (job.text_out ? job.text_out + '\n\n' : '') + o.text;
      broadcast('job.text', { jobId: job.id, text: o.text });
      stepText(job, o.text);
    } else if (o._cx === 'think' && o.text) {
      stepThink(job, o.text);
    } else if (o._cx === 'tool' && o.t) {
      codexTool(job, o.t);
    } else if (o._cx === 'notice' && o.text) {
      userPrompts?.notice(job, o.text);
    } else if (o._cx === 'note' && o.note) {
      broadcast('job.note', { jobId: job.id, note: o.note });
    } else if (o._cx === 'file' && o.file && !o.is_error && !o.failed) {
      addFile(job, o.file, o.kind || 'update', true);
    } else if (o._cx === 'limits' && o.lim) {
      try { job.account ? noteCodexLive(o.lim, job.account.id) : noteCodexLive(o.lim); } catch {}
    } else if (o._cx === 'cancelAsk' && o.requestId !== undefined) {
      userPrompts?.cancel(job, o.requestId);
      for (const a of approvalsOf(job.id)) if (a.requestId === o.requestId) approvalDecide(a.id, false, false, T('Codex가 요청을 거두었습니다'));
    } else if (o._cx === 'result') {
      finishOrDefer({ ok: !!o.ok, error: o.error || null, finalText: typeof o.finalText === 'string' ? o.finalText : job.text_out, usage: o.usage || null });
    }
  }

  function handleLine(job, line, opts = {}) {
    let o; try { o = JSON.parse(line); } catch (e) { return; }
    const defer = !!(opts && opts.deferFinish);
    // Workers still have to deliver the outcome and any changed files after their last output line.
    const finishOrDefer = payload => {
      if (defer) { job.remoteTerminal = payload; return; }
      return finishJob(job, payload);
    };
    if (o._acp === 'init') {
      if (o.model) { job.modelSeen = o.model; broadcast('job.note', { jobId: job.id, note: T`모델: ${o.model}` }); }
      return;
    }
    if (o._acp === 'update' && o.update) {
      agyUpdate(job, o.update);
      return;
    }
    if (o._acp === 'result') {
      finishOrDefer({ ok: !!o.ok, error: o.error || null, finalText: typeof o.finalText === 'string' ? o.finalText : job.text_out, usage: agyUsage(job, o.usage) });
      return;
    }
    if (o._cx) return codexAppEvent(job, o, finishOrDefer);
    if (job.agent === 'claude') return claudeLine(job, o, defer, finishOrDefer);
    if (job.agent === 'antigravity') return agyPrintLine(job, o, defer, finishOrDefer);
    return codexExecLine(job, o, defer, finishOrDefer);
  }

  return { handleLine, codexTool, claudeFinal };
}

module.exports = { createCliRecords, createCliEvents, toolSummary };
