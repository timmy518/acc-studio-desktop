'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('./i18n');
const { deniedAssignment } = require('./agent-command');
const { CONTEXT_END, byLang } = require('./prompts');
const { num } = require('./usage');
const { treeKillOn } = require('./kill-tree');

// ---------- Antigravity through the Agent Client Protocol (`agy acp`) ----------
// Print mode cannot ask anyone: a command or an out-of-folder file access is refused there and the turn ends without a word.
// The ACP server asks first (session/request_permission), so the page shows the same approval card Claude gets, and it takes
// the conversation tools (agentchat) per session.
//   safe      accept-edits: edits inside the folder run; whatever else needs permission is asked in the page
//   auto      the CLI's auto mode, falling back to accept-edits if unavailable
//   bypass    accept-edits, and this server answers "allow" to permission requests
//   plan      plan mode;   readonly   default mode — in both, edits and commands are refused, other requests are asked
// A refusal makes the CLI end the turn in silence, so the turn is carried on (twice at most) with a note saying what was refused.
const AGY_ACP_MODE = { safe: 'accept-edits', auto: 'auto', bypass: 'accept-edits', plan: 'plan', readonly: 'default' };
const AGY_NUDGES = 2;
const AGENTCHAT_READ = /^mcp_agentchat_(list_conversations|conversation_status|read_conversation|delegate_status)$/;
const AGENTCHAT_TOOL = /^mcp_agentchat_(list_conversations|conversation_status|read_conversation|delegate_status|send_to_conversation|leave_note|stop_conversation)$/; // exact names: a server merely named agentchat… does not count
// the window's tools that ask for themselves (each change, command or new site) and refuse those in read-only and plan turns, as for Claude
const AGENTCHAT_SELF = /^mcp_agentchat_(settings|terminal|browser|notify_user|ask_user)$/;
const AGY_CREDITS_MSG = 'Antigravity 설정에 「AI 크레딧 사용(Use AI Credits)」이 켜져 있어 실행하지 않았습니다. 이 창은 구독 한도만 쓰도록 되어 있습니다. agy의 /config 또는 Antigravity 앱 설정에서 끈 뒤 다시 보내 주세요.';

// Command selection needs the print policy before the ACP client can receive the MCP server list.
// Re-read settings on each turn. Missing and empty files have no settings.
// If we cannot verify existing settings, enforce the safer policy.
function settingsMatch(file, test) {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!raw) return false;
    const settings = JSON.parse(raw);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return true;
    return test(settings);
  } catch (e) { return e.code !== 'ENOENT'; }
}

function createAgyPolicy({ HOME, AGY_PRINT }) {
  // Read-only and plan turns over ACP rest on the CLI asking before it edits or runs anything. What the user has pre-approved in agy's own
  // settings (permissions.allow, or a tool policy that proceeds without asking) is not asked about, and an ACP session takes no per-run
  // rules; print mode does, and there a deny rule beats an allow rule. So while such pre-approvals exist, those turns run in print mode.
  const cliSettings = path.join(HOME, '.gemini', 'antigravity-cli', 'settings.json');
  function agyPreApproved(cwd) {
    const approved = s => (Array.isArray(s.permissions?.allow) && s.permissions.allow.length > 0)
      || /^(always-proceed|proceed-in-sandbox)$/.test(String(s.toolPermission || ''));
    return settingsMatch(cliSettings, approved)
      || (!!cwd && settingsMatch(path.join(cwd, '.gemini', 'settings.json'), approved));
  }
  function agyPrintFor(job, cwd = job.cwd) {
    const mode = typeof job === 'string' ? job : job.mode;
    return AGY_PRINT || ((mode === 'readonly' || mode === 'plan') && agyPreApproved(cwd));
  }

  // Subscription quota only. The CLI spends paid AI credits only while "Use AI Credits" is on: useG1Credits in its own settings.json, or
  // userSettings.useAiCredits in the config it shares with the Antigravity apps (copied in at start-up). Both are off unless the user
  // turns them on; while either is on, this page does not run Antigravity (AGY_ALLOW_CREDITS=1 lifts that).
  function agyCreditsOn() {
    return settingsMatch(cliSettings, j => j.useG1Credits === true)
      || settingsMatch(path.join(HOME, '.gemini', 'config', 'config.json'), j => j.userSettings?.useAiCredits === true);
  }
  return { agyPrintFor, agyCreditsOn };
}

function createAgyAcp({
  launch: { AGY_BIN, PORT, IMAGE_TYPES, spawnModel, cleanChildEnv, jobKey, projEnv },
  session: { agyMcpServers, agyCreditsOn, agyLimitsRefresh, noteAgySessionModels, agyUsage, linkSession },
  turn: { broadcast, finishJob, turnTimeoutMs, timeoutLabel, versionEvent, versionToolResult },
  approvals: { approvalsOf, approvalDecide, askTool, validAttachment },
  files: { captureTouchedBefore, rememberToolFile, finishToolFile, addFile },
  steps: { stepThinkChunk, stepText, genericStepOf, stepTool, stepEnd },
}) {
  function startAgyAcp(job, prompt) {
    let child;
    try {
      child = treeKillOn(spawnModel(AGY_BIN, ['acp'], {
        cwd: job.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        env: cleanChildEnv({ AGENT_CHAT_PORT: String(PORT), AGENT_CHAT_JOB: job.id, AGENT_CHAT_KEY: jobKey(job), ...projEnv(job) }),
      }));
    }
    catch (e) { return finishJob(job, { ok: false, error: T`실행 실패: ${e.message}` }); }
    let buf = '', stderr = '', seq = 0, live = false, ended = false, dead = false;
    const waiting = new Map();
    const send = o => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch (e) { /* the process is gone */ } };
    const gone = () => dead || child.exitCode !== null || child.signalCode !== null; // a process that has ended answers nothing: a request to it would wait for ever
    const call = (method, params) => new Promise((resolve, reject) => {
      if (gone()) return reject(new Error(T('Antigravity가 이미 끝났습니다')));
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      send({ jsonrpc: '2.0', id, method, params });
    });
    const close = () => { if (ended) return; ended = true; try { child.stdin.end(); } catch (e) { /* ignore */ } setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } }, 5000).unref(); };
    // Every stop path calls job.child.kill(): withdraw open approval cards and cancel the turn first, so the CLI can still save the conversation.
    job.child = {
      kill: () => {
        for (const a of approvalsOf(job.id)) approvalDecide(a.id, false, false, T('작업을 중단했습니다'));
        if (live && job.sessionId) send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: job.sessionId } });
        setTimeout(close, 1500).unref();
      },
    };
    job.limitMs = turnTimeoutMs();
    const timer = job.limitMs > 0 ? setTimeout(() => { job.timedOut = true; job.child.kill(); }, job.limitMs) : null;
    const done = (ok, error, usage, finalText) => { clearTimeout(timer); close(); finishJob(job, { ok, error, finalText, usage }); agyLimitsRefresh(); };
    const why = e => (job.timedOut ? T`시간 초과(${timeoutLabel(job.limitMs)})로 중단` : job.preempted ? T('새 요청으로 전환되어 중단') : job.stopped ? T('사용자가 중단') : String((e && e.message) || e || T('오류')).slice(0, 400));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { stderr = (stderr + text).slice(-20000); });
    child.stdout.on('data', text => {
      buf += text; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        let m; try { m = JSON.parse(line); } catch (e) { continue; }
        if (m.method && m.id !== undefined) { // the CLI asks this client
          if (m.method === 'session/request_permission') {
            agyPermission(job, m.params || {}).catch(() => null).then(optionId => {
              const outcome = optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' };
              send({ jsonrpc: '2.0', id: m.id, result: { outcome } });
            });
          }
          else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported by this client' } });
        } else if (m.method) { if (m.method === 'session/update' && live) agyUpdate(job, (m.params && m.params.update) || {}); }
        else {
          const w = waiting.get(m.id);
          if (!w) continue;
          waiting.delete(m.id);
          if (m.error) w.reject(new Error(String(m.error.message || T('ACP 오류'))));
          else w.resolve(m.result || {});
        }
      }
    });
    child.on('error', e => { dead = true; for (const w of waiting.values()) w.reject(new Error(T`실행 실패: ${e.message}`)); waiting.clear(); });
    child.on('close', code => { dead = true; for (const w of waiting.values()) w.reject(new Error(T`Antigravity가 끝났습니다(종료 코드 ${code}). ${stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`)); waiting.clear(); });
    (async () => {
      await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'agent-chat', version: '1' } });
      const mcpServers = agyMcpServers(job);
      let s;
      if (job.resumeId) {
        // resume keeps the earlier turns out of the stream; load (older builds) replays them, which `live` keeps off the page
        s = await call('session/resume', { sessionId: job.resumeId, cwd: job.cwd, mcpServers }).catch(e => {
          if (gone()) throw e;
          return call('session/load', { sessionId: job.resumeId, cwd: job.cwd, mcpServers });
        });
        job.sessionId = job.resumeId;
      } else { s = await call('session/new', { cwd: job.cwd, mcpServers }); job.sessionId = s.sessionId; }
      if (!job.sessionId) throw new Error(T('Antigravity 세션을 만들지 못했습니다'));
      noteAgySessionModels(s);
      linkSession(job); broadcast('job.session', { jobId: job.id, sessionId: job.sessionId });
      if (job.model) await call('session/set_model', { sessionId: job.sessionId, modelId: job.model });
      // 자동 is Antigravity's own auto mode where the account offers it; elsewhere accept-edits, and this window then asks as in safe.
      // Any other failure ends the turn: it must not run in a looser mode than asked.
      let modeId = AGY_ACP_MODE[job.mode] || 'accept-edits';
      const offeredModes = s.modes && Array.isArray(s.modes.availableModes) ? s.modes.availableModes.map(m => String((m && (m.id || m.modeId)) || '')) : null;
      const agyNoAuto = () => { modeId = 'accept-edits'; job.autoFallback = 'accept-edits'; broadcast('job.note', { jobId: job.id, note: T('이 계정의 Antigravity에는 자동 모드가 없어, 안전처럼 명령마다 물어봅니다.') }); };
      if (modeId === 'auto' && offeredModes && offeredModes.length && !offeredModes.includes('auto')) agyNoAuto();
      try { await call('session/set_mode', { sessionId: job.sessionId, modeId }); }
      catch (e) { if (modeId !== 'auto' || gone()) throw e; agyNoAuto(); await call('session/set_mode', { sessionId: job.sessionId, modeId }); }
      job.modelSeen = job.model || (s.models && s.models.currentModelId) || '';
      if (job.modelSeen) broadcast('job.note', { jobId: job.id, note: T`모델: ${job.modelSeen}` });
      if (agyCreditsOn()) broadcast('job.note', { jobId: job.id, note: T('주의: 「AI 크레딧 사용」이 켜진 채로 실행합니다(AGY_ALLOW_CREDITS=1). 구독 한도를 넘기면 유료 크레딧이 쓰일 수 있습니다.') });
      // Keep the former worst-case inline payload bounded. All files, including
      // images that do not fit in the ACP message, are still in the prompt by path.
      const images = [];
      let inlineBytes = 80e6;
      for (const a of job.attachments || []) {
        if (!IMAGE_TYPES.test(a.type || '')) continue;
        try {
          const limit = Math.min(8e6, inlineBytes);
          if (fs.statSync(a.path).size > limit) continue;
          const b = fs.readFileSync(a.path);
          if (b.length > limit) continue;
          inlineBytes -= b.length;
          images.push({ type: 'image', mimeType: a.type, data: b.toString('base64') });
        } catch (e) { /* unreadable: the model can still open the path */ }
      }
      if (job.stopped || job.timedOut) throw new Error(T('보내기 전에 중단됨')); // stopped while the session was being set up: the turn must not be submitted
      live = true;
      const used = { input_tokens: 0, cache_read_tokens: 0, output_tokens: 0 };
      let text = prompt, stop = 'end_turn';
      for (let round = 0; ; round++) {
        job.agyDenied = '';
        const before = (job.text_out || '').length;
        if (round) versionEvent(job, 'context.followup', { round, text });
        const r = await call('session/prompt', { sessionId: job.sessionId, prompt: round ? [{ type: 'text', text }] : [{ type: 'text', text }, ...images] });
        const u = r.usage || {};
        used.input_tokens += num(u.inputTokens);
        used.cache_read_tokens += num(u.cachedReadTokens);
        used.output_tokens += num(u.outputTokens);
        stop = r.stopReason || 'end_turn';
        if (stop !== 'end_turn' || !job.agyDenied || job.stopped || job.timedOut || round >= AGY_NUDGES) break;
        // The model never heard why its turn ended: tell it, and let it go on. What follows the marker is what the hook records as
        // the user's words: the request itself when nothing was said yet (that round left no record), a short note otherwise.
        const silent = (job.text_out || '').length === before;
        broadcast('job.note', { jobId: job.id, note: T`거부된 요청을 빼고 이어서 진행합니다: ${job.agyDenied.slice(0, 120)}` });
        if (!silent) { job.text_out += '\n\n'; broadcast('job.text', { jobId: job.id, text: '\n\n', delta: true }); }
        text = byLang(`[자동 안내] ${job.agyWhy || '방금 요청은 거부되었다'}: ${job.agyDenied}\n그 작업은 다시 시도하지 말고, 허용된 범위 안에서 사용자의 요청을 이어서 처리하라. 할 수 없으면 무엇이 막혔는지 설명하라.`,
          `[Automatic notice] ${job.agyWhy || 'the request just made was refused'}: ${job.agyDenied}\nDo not try that again: carry on with the user's request within what is allowed. If you cannot, explain what was blocked.`) + `\n${CONTEXT_END}\n${silent ? job.text : byLang('(자동 안내) 방금 거부된 요청은 빼고 계속 진행해 주세요.', '(Automatic notice) Please carry on, leaving out the request that was just refused.')}`;
      }
      const blocked = !(job.text_out || '').trim() && !!job.agyDenied; // refused to the end and nothing said: not an answer, so a debate, a team or a delegating model must not take it for one
      const ok = stop !== 'cancelled' && stop !== 'refusal' && !job.stopped && !job.timedOut && !blocked;
      done(ok, ok ? null : (job.timedOut || job.stopped) ? why() : stop === 'cancelled' ? T('턴이 취소되었습니다') : blocked ? T`답변 없이 끝났습니다. 거부된 요청: ${job.agyDenied}` : T`Antigravity가 답변을 거부했습니다(${stop})`, agyUsage(job, used), (job.text_out || '').trim());
    })().catch(e => { const msg = why(e); done(false, /auth|log ?in|sign ?in|credential/i.test(msg) ? T`${msg} → 터미널에서 agy 를 실행해 다시 로그인해 주세요.` : msg); });
  }

  // A permission request from the CLI: settle it by the turn's permission mode, or ask in the page. Resolves to the option to pick.
  async function agyPermission(job, p) {
    const over = () => job.stopped || job.timedOut || job.status === 'done'; // being stopped or already finished: decide nothing, the caller answers "cancelled"
    if (over()) return null;
    const tc = p.toolCall || {}; const args = tc.rawInput || tc.args || {};
    const opt = re => { const o = (p.options || []).find(x => re.test(String(x.kind || ''))); return o ? o.optionId : null; };
    const yes = () => opt(/^allow_once$/) || opt(/^allow/), no = () => opt(/^reject_once$/) || opt(/^reject/);
    const name = String(tc.name || tc.kind || 'tool'), kind = String(tc.kind || '');
    const file = String(args.Path || args.AbsolutePath || args.TargetFile || ((tc.locations || [])[0] || {}).path || '');
    const target = String(args.CommandLine || file || args.Url || args.Query || tc.title || '').slice(0, 300);
    const refuse = (reason, tag) => { job.agyDenied = `${name} ${target}`.trim(); job.agyWhy = reason; job.agyRefused = tc.toolCallId || ''; broadcast('job.tool', { jobId: job.id, name, detail: `${target.slice(0, 180)} (${tag})` }); stepEnd(job, tc.toolCallId, 'fail', `(${tag})`); return no(); };
    const denied = deniedAssignment(job, name, args);
    if (denied) return refuse(denied, T('거부'));
    // the chat server applies its own rules to the conversation tools (a read-only turn cannot send or stop); only a safe turn asks, as Claude's does
    if (job.agentTools && AGENTCHAT_TOOL.test(name) && (AGENTCHAT_READ.test(name) || job.mode !== 'safe')) return yes();
    if (job.agentTools && AGENTCHAT_SELF.test(name)) return yes(); // the tool asks or refuses for itself: a card here would only ask twice
    if (kind === 'read' && file && validAttachment({ path: file })) return yes(); // a file the user attached through this page
    const writes = /^(edit|delete|move|execute|switch_mode)$/.test(kind); // switch_mode: leaving plan or read-only on the model's own initiative
    if (/^(edit|delete|move)$/.test(kind) && file && !/[\\/]\.gemini[\\/]antigravity-cli[\\/]/i.test(file)) captureTouchedBefore(job, file);
    if (job.mode === 'readonly' && writes) return refuse(byLang('이 턴은 읽기 전용이라 방금 요청은 실행할 수 없다', 'this turn is read-only, so the request just made cannot run'), T('읽기 전용이라 거부'));
    if (job.mode === 'plan' && writes) return refuse(byLang('이 턴은 계획만 세우는 턴이라 방금 요청은 실행할 수 없다', 'this turn only makes a plan, so the request just made cannot run'), T('계획 모드라 거부'));
    if (job.mode === 'bypass') { broadcast('job.tool', { jobId: job.id, name, detail: T`${target.slice(0, 180)} (자동 허용)` }); return yes(); } /* 권한 무시: every request is allowed, deleting and moving included; nothing is asked (the user's choice of 2026-11-12 for 자동, moved to 권한 무시 on 2026-12-10). 자동 asks what Antigravity's own auto mode still asks about */
    if (job.allowTools && job.allowTools.has(name)) return yes();
    if (job.debateTools === 'read' && /^(read|search|fetch)$/.test(kind)) { broadcast('job.tool', { jobId: job.id, name, detail: T`${target.slice(0, 180)} (토론: 조회 자동 허용)` }); return yes(); } /* a read-level debate turn: looking things up needs no question, as for Claude */
    const input = { ...args }; if (!AGENTCHAT_TOOL.test(name)) input.description = tc.title || ''; // the conversation tools are summarised from their own arguments
    if (args.CommandLine) input.command = args.CommandLine; if (file) input.file_path = file; if (args.Url) input.url = args.Url;
    const r = await askTool(job, name, input);
    if (over()) return null; // the card was withdrawn (stop, time limit, turn over), not refused by the user
    if (r && r.behavior === 'allow') return yes();
    const late = /대기 시간/.test(String(r && r.message));
    return refuse(late ? byLang('승인 대기 시간이 지나 방금 요청은 거부되었다', 'the wait for approval ran out, so the request just made was refused') : byLang('사용자가 방금 요청을 거부했다', 'the user refused the request just made'), late ? T('대기 시간이 지나 거부') : T('사용자가 거부'));
  }

  // session/update notifications of the running turn: answer text and tool calls.
  function agyUpdate(job, u) {
    const k = u.sessionUpdate;
    if (k === 'agent_thought_chunk') { stepThinkChunk(job, u.content && u.content.type === 'text' ? String(u.content.text || '') : ''); return; } // the model's thought: shown in the step list only
    if (k === 'agent_message_chunk') {
      const t = u.content && u.content.type === 'text' ? String(u.content.text || '') : '';
      if (t) {
        job.text_out = (job.text_out || '') + t;
        broadcast('job.text', { jobId: job.id, text: t, delta: true });
        stepText(job, t, true);
      }
      return;
    }
    if (k !== 'tool_call' && k !== 'tool_call_update') return;
    const args = u.rawInput || u.args || {}; const name = String(u.name || u.kind || 'tool');
    const file = String(args.Path || args.AbsolutePath || args.TargetFile || ((u.locations || [])[0] || {}).path || '').replace(/^\/(?=[A-Za-z]:)/, ''); // finished calls report /C:/…
    const detail = String(args.CommandLine || file || args.Query || args.Url || args.SearchDirectory || u.title || '').slice(0, 200);
    const what = String(args.CommandLine || file || args.Query || args.Url || args.SearchDirectory || '');
    const lab = genericStepOf(name, what); if (u.title && !/^mcp_/.test(name)) lab.label = String(u.title); // the CLI's own one-line title of the call
    if(u.status!=='completed' && u.status!=='failed' && u.kind==='edit' && file && !/[\\/]\.gemini[\\/]antigravity-cli[\\/]/i.test(file))rememberToolFile(job,u.toolCallId,file);
    if(u.status==='completed' || u.status==='failed')finishToolFile(job,u.toolCallId,u.status==='completed' && !u.rawOutput?.isError);
    if (k === 'tool_call') { broadcast('job.tool', { jobId: job.id, name, detail, started: true }); stepTool(job, { id: u.toolCallId, tool: name, label: lab.label, detail: what, input: args }); return; }
    if (u.status !== 'completed' && u.status !== 'failed') return;
    versionToolResult(job,u.toolCallId,u.status,u.content || u.rawOutput?.output,u.rawOutput?.exitCode);
    if (!stepEnd(job, u.toolCallId, u.status === 'failed' ? 'fail' : 'done')) stepTool(job, { id: u.toolCallId, tool: name, label: lab.label, detail: what, state: u.status === 'failed' ? 'fail' : 'done', input: args });
    if (u.status === 'failed' && u.toolCallId && u.toolCallId === job.agyRefused) return; // the refusal line already said why
    // plan files and other artifacts the CLI keeps under its own folder are not changes to the user's files
    if (u.status === 'completed' && !u.rawOutput?.isError && u.kind === 'edit' && file && !/[\\/]\.gemini[\\/]antigravity-cli[\\/]/i.test(file)) addFile(job, path.isAbsolute(file) ? file : path.join(job.cwd, file), /^write/.test(name) ? 'write' : 'edit',true);
    broadcast('job.tool', { jobId: job.id, name, detail: detail + (u.status === 'failed' ? T(' (실패 또는 거부)') : '') });
  }

  // Cluster workers also send updates through the same step and file handlers.
  return { startAgyAcp, agyPermission, agyUpdate };
}

module.exports = { createAgyPolicy, createAgyAcp, AGY_CREDITS_MSG };
