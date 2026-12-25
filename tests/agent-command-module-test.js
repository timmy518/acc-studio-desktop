'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentCommand } = require('../src/server/agent-command');

// Hook paths are only checked for existence. No process is launched.
const missing = __filename + '.missing';
function commands(overrides = {}) {
  return createAgentCommand({
    CLAUDE_BIN: 'fake-claude', AGY_BIN: 'fake-agy', CODEX_BIN: 'fake-codex',
    APPROVAL_MCP: missing, AGENTCHAT_MCP: missing, PORT: 12345, IMAGE_TYPES: /^image\/png$/i,
    jobKey: j => 'key-' + j.id, projEnv: j => ({ AGENT_CHAT_PROJECT: j.project }),
    shouldVersion: cwd => cwd === 'tracked', tcToolOn: j => j.context,
    settingsToolOn: j => j.settings, termToolOn: j => j.terminal, browserToolOn: j => j.browser,
    agyPrintFor: j => !!j.print, ...overrides,
  });
}
function option(args, flag) {
  const index = args.indexOf(flag);
  assert.notEqual(index, -1, flag);
  return args[index + 1];
}

test('Claude permissions, including Windows read-only restrictions, need no hook', () => {
  const { buildCommand } = commands();
  const modes = {
    safe: ['manual'], auto: ['auto', '--allowedTools', 'mcp__agentchat'],
    bypass: ['bypassPermissions'],
    plan: ['plan', '--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'],
    readonly: ['manual', '--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'],
  };
  for (const [mode, flags] of Object.entries(modes)) {
    const job = { agent: 'claude', mode, fork: true };
    assert.deepEqual(buildCommand(job), {
      bin: 'fake-claude', args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', ...flags],
    });
    assert.equal(job.agentTools, undefined);
  }
});

test('Claude approval and conversation hooks are independent', () => {
  const job = { agent: 'claude', id: 'one', resumeId: 'old', fork: true, model: 'm', effort: 'high' };
  const { args } = commands({ APPROVAL_MCP: __filename }).buildCommand(job);
  assert.deepEqual(args.slice(6, 12), ['--model', 'm', '--effort', 'high', '--resume', 'old']);
  assert.equal(args[12], '--fork-session');
  assert.equal(option(args, '--permission-prompt-tool'), 'mcp__approvals__ask');
  assert.deepEqual(JSON.parse(option(args, '--mcp-config')).mcpServers,
    { approvals: { command: process.execPath, args: [__filename] } });
  assert.ok(!args.includes('--settings'));
  assert.equal(job.agentTools, undefined);
});

test('Claude uses project data and current tool choices without an explicit job key', () => {
  let enabled = true;
  const { buildCommand } = commands({ AGENTCHAT_MCP: __filename, termToolOn: () => enabled, jobKey: assert.fail });
  const job = { agent: 'claude', id: 'two', cwd: 'tracked', project: 'p', context: true };
  const { args } = buildCommand(job);
  assert.equal(job.agentTools, true);
  assert.ok(!args.includes('--permission-prompt-tool'));
  assert.deepEqual(JSON.parse(option(args, '--settings')), { crossSessionInbound: 'accept' });
  const env = a => JSON.parse(option(a, '--mcp-config')).mcpServers.agentchat.env;
  assert.deepEqual(env(args), {
    AGENT_CHAT_PORT: '12345', AGENT_CHAT_JOB: 'two', AGENT_CHAT_PROJECT: 'p',
    WORK_CONTEXT_INDEX: '1', AGENT_CHAT_TURN_CONTEXT: '1', AGENT_CHAT_TERMINAL: '1',
  });
  enabled = false;
  assert.equal(env(buildCommand({ ...job }).args).AGENT_CHAT_TERMINAL, undefined);
});

test('Codex exec uses the selected review mode and falls back to read-only', () => {
  const { buildCommand, codexToolArgs } = commands();
  for (const [mode, flags] of Object.entries({
    safe: ['--sandbox', 'workspace-write'], auto: ['--approve-for-me', '--sandbox', 'workspace-write'],
    bypass: ['--dangerously-bypass-approvals-and-sandbox'], readonly: ['--sandbox', 'read-only'],
    plan: ['--sandbox', 'read-only'], unknown: ['--sandbox', 'read-only'],
  })) {
    const job = { agent: 'codex', mode, cwd: 'dir' };
    assert.deepEqual(codexToolArgs(job), []);
    assert.deepEqual(buildCommand(job), {
      bin: 'fake-codex', args: ['exec', '--json', '--skip-git-repo-check', ...flags, '-C', 'dir', '-'],
    });
    assert.equal(job.agentTools, undefined);
  }
});

test('Codex exec attaches images only to new threads and keeps persistent on resume', () => {
  const { buildCommand } = commands();
  const job = { agent: 'codex', cwd: 'a b', model: 'm', effort: 'persistent', attachments: [
    { type: 'image/PNG', path: 'a b.png' }, { type: 'text/plain', path: 'skip.txt' },
    { type: 'image/png', path: 'second.png' },
  ] };
  const opts = ['-m', 'm', '-c', 'model_reasoning_effort="persistent"'];
  assert.deepEqual(buildCommand(job).args.slice(5), [...opts, '-i', 'a b.png', '-i', 'second.png', '-C', 'a b', '-']);
  assert.deepEqual(buildCommand({ ...job, resumeId: 'old' }).args.slice(5), [...opts, 'resume', 'old', '-']);
});

test('Codex app-server and exec receive identical TOML, with studio taking precedence over tracking', () => {
  const { buildCommand, codexToolArgs } = commands({ AGENTCHAT_MCP: __filename, shouldVersion: assert.fail });
  const job = { agent: 'codex', id: 'j', cwd: 'tracked', studio: { cap: 'a"b' }, branchKey: 'branch', settings: true, browser: true };
  const tools = codexToolArgs(job);
  assert.equal(job.agentTools, true);
  const quoted = s => JSON.stringify(s.replaceAll('\\', '/'));
  assert.deepEqual(tools, [
    '-c', 'mcp_servers.agentchat.command=' + quoted(process.execPath),
    '-c', 'mcp_servers.agentchat.args=[' + quoted(__filename) + ']',
    '-c', 'mcp_servers.agentchat.env={AGENT_CHAT_PORT="12345",AGENT_CHAT_JOB="j",AGENT_CHAT_KEY="key-j",WORK_CAP="a\\"b",WORK_BRANCH_KEY="branch",AGENT_CHAT_SETTINGS="1",AGENT_CHAT_BROWSER="1"}',
    '-c', 'mcp_servers.agentchat.tool_timeout_sec=1560', '-c', 'mcp_servers.agentchat.default_tools_approval_mode="approve"',
  ]);
  assert.deepEqual(buildCommand(job).args.slice(5, -3), tools);
});

test('Antigravity ACP constructs its tool list at session start and keeps the shorter wait', () => {
  const job = { id: 'j', agent: 'antigravity', cwd: 'tracked' };
  const { buildCommand, agyMcpServers } = commands({ AGENTCHAT_MCP: __filename });
  commands().buildCommand(job);
  assert.deepEqual(agyMcpServers(job), []);
  assert.deepEqual(buildCommand(job), { bin: 'fake-agy', args: ['acp'] });
  assert.equal(job.agyPrint, false);
  job.terminal = true;
  assert.deepEqual(agyMcpServers(job), [{
    name: 'agentchat', command: process.execPath, args: [__filename], env: [
      { name: 'AGENT_CHAT_PORT', value: '12345' }, { name: 'AGENT_CHAT_JOB', value: 'j' },
      { name: 'AGENT_CHAT_KEY', value: 'key-j' }, { name: 'AGENT_CHAT_MAX_WAIT', value: '150' },
      { name: 'WORK_CONTEXT_INDEX', value: '1' }, { name: 'AGENT_CHAT_TERMINAL', value: '1' },
    ],
  }]);
});

test('Antigravity print preserves per-run credit and write restrictions, resume and effort', () => {
  const { buildCommand } = commands({ AGENTCHAT_MCP: __filename });
  const before = process.env.AGY_ALLOW_CREDITS;
  try {
    delete process.env.AGY_ALLOW_CREDITS;
    for (const mode of ['plan', 'readonly']) {
      const job = { agent: 'antigravity', print: true, mode, model: 'm-high', effort: 'high', resumeId: 'old' };
      const { args, stdinJson } = buildCommand(job);
      assert.equal(stdinJson, true);
      assert.equal(job.agyPrint, true);
      assert.equal(job.agentTools, undefined);
      assert.deepEqual(JSON.parse(option(args, '--settings')),
        { useG1Credits: false, permissions: { deny: [
          'write_file(*)', 'command(*)', 'edit_file(*)', 'write_to_file(*)', 'replace_file_content(*)',
          'multi_replace_file_content(*)', 'run_command(*)', 'delete_file(*)', 'move_file(*)',
        ] } });
      assert.deepEqual(args.slice(-4), ['--model', 'm-high', '--conversation', 'old']);
      assert.ok(!args.includes('--effort'));
    }
    process.env.AGY_ALLOW_CREDITS = '1';
    const { args } = buildCommand({ agent: 'antigravity', print: true, mode: 'safe', model: 'm', effort: 'low' });
    assert.equal(option(args, '--effort'), 'low');
    assert.ok(!args.includes('--settings'));
  } finally {
    if (before === undefined) delete process.env.AGY_ALLOW_CREDITS;
    else process.env.AGY_ALLOW_CREDITS = before;
  }
});

test('a very long image list leaves room for the Codex launcher and keeps every path for stdin', () => {
  const { buildCommand } = commands();
  const attachments = Array.from({ length: 420 }, (_, i) => ({ type: 'image/png', path: 'folder with spaces/' + 'a'.repeat(80) + i + '.png' }));
  const job = { agent: 'codex', cwd: 'work', attachments, text: attachments.map(a => a.path).join('\n') };
  const { args } = buildCommand(job);
  assert(args.includes(attachments[12].path));
  assert(args.join(' ').length < 30000);
  assert.equal(job.attachments.length, 420);
  assert(job.text.endsWith(attachments.at(-1).path));
  assert.deepEqual(args.slice(-3), ['-C', 'work', '-']);
});
