'use strict';
const fs = require('node:fs');

const { byLang } = require('./prompts');

// Reject requests from stale tool lists before a stored approval, an automatic
// approval or a permission dialog can act on them. The MCP and HTTP handlers
// also enforce the policy independently when the CLI asks for no permission.
const leadOnly = () => byLang('작업 위임은 사용자가 시작한 지휘 모드에서만 가능합니다. 지휘 모델은 command_workers만 사용할 수 있습니다.',
  'Only a user-started Lead turn can assign tasks, through command_workers.');
const userOnly = () => byLang('AI는 사용자로 지시를 보낼 수 없습니다. 사용자 지시는 대화창에서 직접 보내세요.',
  'An AI cannot send instructions as the user. Send user instructions directly from the window.');
// as_user_instruction requests transport of this window submission, never a
// change of identity. A quoted fragment may locate the request but cannot
// remove a qualification (e.g. "do NOT publish") or add any model prose.
function carriedInstruction(job, args) {
  if (args?.as_user_instruction !== true || job?.promptSource?.kind !== 'user' ||
      job.kind || job.worker || job.delegateFrom || job.branchOf || job.relayFrom || job.relayBy ||
      job.studioWorkflow || job.debateId || job.teamRun || job.review || job.noRelay ||
      job.stopped || job.timedOut || ['readonly', 'plan'].includes(job.mode)) return '';
  const original = typeof job.userText === 'string' ? job.userText.trim() : '';
  const quote = typeof args.message === 'string' ? args.message.trim() : '';
  const spaces = s => s.replace(/\s+/gu, ' ');
  if (!original || original.length > 20000 || !quote || !spaces(original).includes(spaces(quote))) return '';
  return original;
}
const relayError = () => byLang(
  '사용자가 이번 턴에 직접 쓴 요청만 전달할 수 있습니다. message에 요청 원문을 그대로 넣으세요. 메모나 질문으로 바꾸지 마세요.',
  'Only the current direct user request can be relayed. Copy the original into message. Do not substitute a note or question.');
// Author and delivery class belong to the server. Reserved lines are refused
// before delivery, including inside a multiline question, answer or stored note.
// Neither the absence of a marker nor the message body ever grants a capability.
function deniedMessage(args, workers = false) {
  if (!args) return '';
  if (['promptSource','from','sender','role','kind','relayBy','relayKind','delegateFrom','delegateFromAgent','worker','parentJob','userText']
    .some(key => Object.hasOwn(args, key))) return userOnly();
  // Only a lead's assignment may itself start with an assignment marker.
  const assigning = workers && (args.op === 'run' || args.op === 'followup');
  const texts = [args.message, args.question];
  if (workers) {
    texts.push(args.instruction);
    if (Array.isArray(args.tasks)) for (const task of args.tasks) texts.push(task?.instruction);
  }
  for (const text of texts) {
    if (text == null) continue;
    const normalized = String(text).normalize('NFKC').replace(/\p{Cf}/gu, '');
    for (const raw of normalized.split(/[\r\n\u2028\u2029]/)) {
      const line = raw.replace(/^[\s>*_\x60#~-]+/u, '').replace(/\s+/gu, ' ');
      // Current and older window forwards are both reserved for the user.
      if (/^\[\s*(?:다른 대화에서 전달됨|사용자가 다른 대화에서 전달함|Forwarded from another conversation|Passed on by the user from another conversation)(?:[\] ·:#]|$)/i.test(line))
        return userOnly();
      if (/^<<<HANDOFF_CONTEXT_END>>>|^\[\s*(?:(?:사용자|user)(?:\s*(?:지시|instruction|직접 전달|forward))?(?:\s|[:\]#·→])|(?:입력자|sender)\s*:)/i.test(line))
        return userOnly();
      if (!assigning && /^\[\s*(?:위임(?: 작업)?|Delegated task|AI 위임|AI assignment|하위 에이전트|Worker|지휘 모델의 추가 지시|Lead guidance|Working with Gemini Web|Gemini Web(?:과)? 협업)(?:[\] ·:#]|$)/i.test(line))
        return leadOnly();
    }
  }
  return '';
}

function deniedAssignment(job, tool, args) {
  if (/^(?:mcp__claude__|mcp_claude_)claude_(?:ask|resume)$/.test(tool)) return leadOnly();
  const name = /^(?:mcp__agentchat__|mcp_agentchat_)([a-z_]+)$/.exec(tool)?.[1];
  if (!name) return '';
  if (args?.as_user_instruction != null && args.as_user_instruction !== false &&
      (name !== 'send_to_conversation' || !carriedInstruction(job, args))) return relayError();
  if (['send_to_conversation','leave_note','reply','ask_gemini_web','command_workers','notify_user','ask_user'].includes(name)) {
    const denied = deniedMessage(args, name === 'command_workers');
    if (denied) return denied;
  }
  if (name === 'delegate' || (name === 'work_branch' && String(args?.op) === 'run')) return leadOnly();
  if (name === 'command_workers' &&
      ((!job.command && !job.worker) || job.noRelay || (job.worker && args?.op !== 'ask'))) return leadOnly();
  return '';
}

// Compose per-turn arguments only. The server launches the CLI and drives the
// app-server and ACP sessions. Check the hooks and tool settings at each call.
function createAgentCommand({
  CLAUDE_BIN, AGY_BIN, CODEX_BIN, APPROVAL_MCP, AGENTCHAT_MCP, PORT, IMAGE_TYPES,
  jobKey, projEnv, shouldVersion, tcToolOn, settingsToolOn, termToolOn, browserToolOn, agyPrintFor,
}) {
  function toolEnv(job, agent) {
    const env = { AGENT_CHAT_PORT: String(PORT), AGENT_CHAT_JOB: job.id };
    // Claude inherits its job key and also needs the project variables here.
    if (agent === 'claude') Object.assign(env, projEnv(job));
    else env.AGENT_CHAT_KEY = jobKey(job);
    if (agent === 'antigravity') env.AGENT_CHAT_MAX_WAIT = '150';
    if (job.command || job.worker) env.AGENT_CHAT_COMMAND = job.worker ? 'worker' : 'lead';
    if (job.studio) env.WORK_CAP = job.studio.cap;
    else if (shouldVersion(job.cwd)) env.WORK_CONTEXT_INDEX = '1';
    if (job.branchKey) env.WORK_BRANCH_KEY = job.branchKey;
    if (tcToolOn(job)) env.AGENT_CHAT_TURN_CONTEXT = '1';
    if (settingsToolOn(job)) {
      env.AGENT_CHAT_SETTINGS = '1';
      if (job.root && !job.worker && !['plan','readonly'].includes(job.mode)) env.AGENT_CHAT_GEMINI = '1';
    }
    if (termToolOn(job)) env.AGENT_CHAT_TERMINAL = '1';
    if (browserToolOn(job)) env.AGENT_CHAT_BROWSER = '1';
    return env;
  }

  // ACP gives up after three minutes. Ask the tools to return "still running" sooner.
  function agyMcpServers(job) {
    if (!job.agentTools) return [];
    const env = Object.entries(toolEnv(job, 'antigravity')).map(([name, value]) => ({ name, value }));
    return [{ name: 'agentchat', command: process.execPath, args: [AGENTCHAT_MCP], env }];
  }

  // Both Codex runners take TOML overrides. The chat server checks each tool's permissions.
  // Codex can launch user-configured MCP servers without inheriting our job
  // environment. Disable this app's standalone Claude launcher for this process
  // only. Do not create an incomplete TOML section or edit the user's config.
  function bridgeArgs(job) {
    const home = job.sandboxEnv?.CODEX_HOME || job.accountEnv?.CODEX_HOME || process.env.CODEX_HOME ||
      require('node:path').join(require('node:os').homedir(), '.codex');
    try {
      const cfg = fs.readFileSync(require('node:path').join(home, 'config.toml'), 'utf8');
      const section = cfg.match(/^[ \t]*\[mcp_servers\.["']?claude["']?\][^\n]*\n([\s\S]*?)(?=^[ \t]*\[|$(?![\s\S]))/m);
      if (section && /(?:^|[\\/"'])claude-mcp\.js["']/m.test(section[1])) return ['-c', 'mcp_servers.claude.enabled=false'];
    } catch { /* no file-backed bridge */ }
    return [];
  }

  function codexToolArgs(job) {
    if (!fs.existsSync(AGENTCHAT_MCP)) return bridgeArgs(job);
    const quote = s => JSON.stringify(String(s).replace(/\\/g, '/'));
    job.agentTools = true;
    const env = Object.entries(toolEnv(job, 'codex')).map(([key, value]) => key + '=' + quote(value)).join(',');
    return [
      ...bridgeArgs(job),
      '-c', 'mcp_servers.agentchat.command=' + quote(process.execPath),
      '-c', 'mcp_servers.agentchat.args=[' + quote(AGENTCHAT_MCP) + ']',
      '-c', 'mcp_servers.agentchat.env={' + env + '}',
      '-c', 'mcp_servers.agentchat.tool_timeout_sec=1560',
      '-c', 'mcp_servers.agentchat.default_tools_approval_mode="approve"',
    ];
  }

  function buildCommand(job) {
    if (job.agent === 'claude') return claudeCommand(job);
    if (job.agent === 'antigravity') return agyCommand(job);
    return codexCommand(job);
  }

  function claudeCommand(job) {
    const { mode, resumeId, fork, model, effort } = job;
    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    // The modes are Claude Code's own (the user's decision, 2026-12-10: as the stock programs, plus one mode that asks nothing):
    // safe: edits are approved automatically by this server, everything else (shell commands, web, MCP) is asked in the page;
    // auto: Claude Code's auto mode, where its own reviewer lets safe steps run and stops risky ones; what it still asks about is a card.
    //   Where auto mode is not offered (plan, model, fast mode) the CLI falls back to its default permissions and the page asks as in safe;
    // bypass (권한 무시): bypassPermissions, nothing is asked, and whatever is asked anyway is allowed here without a card (/api/approval/ask);
    // readonly: no edits or shell at all; plan: planning only. The window's own tools (mcp__agentchat) decide for themselves by mode.
    // The shell is two tools: on Windows Claude Code runs commands with PowerShell, not Bash, so both are named in each list.
    if (mode === 'plan' || mode === 'readonly') {
      args.push('--permission-mode', mode === 'plan' ? 'plan' : 'manual',
        '--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell');
    } else if (mode === 'auto') args.push('--permission-mode', 'auto', '--allowedTools', 'mcp__agentchat');
    else if (mode === 'bypass') args.push('--permission-mode', 'bypassPermissions');
    else args.push('--permission-mode', 'manual');
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (resumeId) { args.push('--resume', resumeId); if (fork) args.push('--fork-session'); }
    const servers = {};
    if (fs.existsSync(APPROVAL_MCP)) { servers.approvals = { command: process.execPath, args: [APPROVAL_MCP] }; args.push('--permission-prompt-tool', 'mcp__approvals__ask'); }
    if (fs.existsSync(AGENTCHAT_MCP)) {
      servers.agentchat = { command: process.execPath, args: [AGENTCHAT_MCP], env: toolEnv(job, 'claude') };
      job.agentTools = true;
    }
    if (Object.keys(servers).length) args.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
    // Messages from the other models' turns reach this one through its session inbox (agent-messages.js); a -p session takes them
    // without a person to approve them only with this setting.
    if (job.agentTools) args.push('--settings', JSON.stringify({ crossSessionInbound: 'accept' }));
    return { bin: CLAUDE_BIN, args }; // prompt goes in on stdin
  }

  function agyCommand(job) {
    const { mode, model, effort, resumeId } = job;
    job.agyPrint = agyPrintFor(job, job.cwd);
    if (!job.agyPrint) { if (fs.existsSync(AGENTCHAT_MCP)) job.agentTools = true; return { bin: AGY_BIN, args: ['acp'] }; } // the turn runs over ACP: see startAgyAcp
    // Print-mode fallback (AGY_PRINT=1). One turn per process: the prompt goes in as a stream-json user event on stdin; events come back as NDJSON.
    // Print mode cannot ask: a command or an out-of-folder file access is refused and the turn ends there. `--mode plan` does nothing while
    // slash commands are off and `--mode auto` is not offered to every account, so read-only and plan turns are held back by deny rules.
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--mode', 'accept-edits'];
    const only = {}; // settings for this run only (never saved)
    if (process.env.AGY_ALLOW_CREDITS !== '1') only.useG1Credits = false; // subscription quota only
    if (mode === 'plan' || mode === 'readonly') only.permissions = { deny: [
      'write_file(*)', 'command(*)', 'edit_file(*)', 'write_to_file(*)', 'replace_file_content(*)',
      'multi_replace_file_content(*)', 'run_command(*)', 'delete_file(*)', 'move_file(*)',
    ] };
    if (Object.keys(only).length) args.push('--settings', JSON.stringify(only));
    if (model) args.push('--model', model);
    if (effort && !/-(low|medium|high|max)$/.test(model || '')) args.push('--effort', effort);
    if (resumeId) args.push('--conversation', resumeId);
    return { bin: AGY_BIN, args, stdinJson: true };
  }

  function codexCommand(job) {
    const { mode, model, effort, resumeId, cwd } = job;
    const args = ['exec', '--json', '--skip-git-repo-check'];
    // codex exec cannot ask: safe stays in the workspace-write sandbox and Codex turns down what would leave it; auto is Codex's own
    // automatic review (--approve-for-me); bypass (권한 무시) runs with no sandbox and no approvals at all
    if (mode === 'safe') args.push('--sandbox', 'workspace-write');
    else if (mode === 'auto') args.push('--approve-for-me', '--sandbox', 'workspace-write');
    else if (mode === 'bypass') args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push('--sandbox', 'read-only');
    if (model) args.push('-m', model);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    args.push(...codexToolArgs(job));
    if (!resumeId) {
      // Paths for every image also travel on stdin. Leave room for Windows
      // quoting and the CLI launcher so optional -i arguments cannot prevent startup.
      let room = 30000 - [CODEX_BIN, ...args, '-C', cwd, '-'].reduce((n, a) => n + String(a).length + 3, 0);
      for (const a of job.attachments || []) {
        if (!IMAGE_TYPES.test(a.type)) continue;
        const cost = a.path.length + 6;
        if (cost > room) continue;
        args.push('-i', a.path);
        room -= cost;
      }
    }
    if (resumeId) args.push('resume', resumeId, '-');
    else args.push('-C', cwd, '-');
    return { bin: CODEX_BIN, args }; // '-' = prompt from stdin
  }

  return { buildCommand, codexToolArgs, agyMcpServers };
}

module.exports = { createAgentCommand, deniedAssignment, deniedMessage, leadOnly, userOnly, carriedInstruction, relayError };
