'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAgyPolicy, createAgyAcp } = require('../src/server/agy-acp');

const options = ['allow_always', 'reject_always', 'allow_once', 'reject_once'].map(kind => ({ kind, optionId: kind }));
const permission = (kind, name = 'test', rawInput = {}) => ({
  toolCall: { kind, name, toolCallId: 'tool', rawInput, title: 'label' }, options,
});
const text = s => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: s } });

function fixture(overrides = {}) {
  const calls = [], events = [], log = name => (...args) => { events.push([name, ...args]); };
  const job = { id: 'turn', cwd: process.cwd(), text: 'original', mode: 'safe', status: 'running' };
  const child = new EventEmitter();
  let complete;
  const done = new Promise(resolve => { complete = resolve; });
  const receive = data => child.stdout.write(Buffer.from(JSON.stringify(data) + '\n'));
  const update = u => receive({ method: 'session/update', params: { update: u } });
  Object.assign(child, {
    exitCode: null, signalCode: null, stdin: new EventEmitter(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: log('kill'),
  });
  child.stdin.end = log('end');
  child.stdin.write = line => {
    const m = JSON.parse(line);
    calls.push(m);
    queueMicrotask(() => {
      const reply = result => receive({ id: m.id, result });
      const reject = message => receive({ id: m.id, error: { message } });
      if (overrides.onCall?.({ m, job, child, receive, update, reply, reject })) return;
      if (m.method === 'session/new') reply({ sessionId: 'fresh' });
      else if (m.method === 'session/prompt') { update(text('ok')); reply({ stopReason: 'end_turn' }); }
      else if (m.method && m.id) reply({});
    });
  };
  const client = createAgyAcp({
    launch: {
      AGY_BIN: 'fake', PORT: 9876, IMAGE_TYPES: /^image\//, cleanChildEnv: e => e,
      jobKey: j => j.id, projEnv: () => ({ PROJECT: 'demo' }),
      spawnModel: (...args) => { log('spawn')(...args); return child; },
    },
    session: {
      agyMcpServers: () => [{ name: 'agentchat' }], agyCreditsOn: () => false,
      agyLimitsRefresh: log('refresh'), noteAgySessionModels: log('models'), agyUsage: (j, u) => u, linkSession: log('link'),
    },
    turn: {
      broadcast: log('send'), finishJob: (j, result) => { log('finish')(result); complete(result); },
      turnTimeoutMs: () => 0, timeoutLabel: String, versionEvent: log('version'), versionToolResult: log('toolResult'),
    },
    approvals: {
      approvalsOf: () => [{ id: 'open' }], approvalDecide: log('decide'),
      askTool: overrides.ask || (async (...args) => { log('ask')(...args); return { behavior: 'allow' }; }),
      validAttachment: a => a.path === 'attached',
    },
    files: {
      captureTouchedBefore: log('capture'), rememberToolFile: log('remember'), finishToolFile: log('confirm'), addFile: log('file'),
    },
    steps: {
      stepThinkChunk: log('think'), stepText: log('text'), genericStepOf: name => ({ label: name }),
      stepTool: log('tool'), stepEnd: log('close'),
    },
  });
  const run = async () => { client.startAgyAcp(job, 'question'); return done; };
  return { ...client, run, calls, job, events, of: k => events.filter(e => e[0] === k) };
}

test('print fallback and paid credit settings are read anew before each turn', t => {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-policy-'));
  t.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
  const save = (dir, name, json) => {
    const root = path.join(HOME, '.gemini', dir);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, name), JSON.stringify(json));
  };
  const p = createAgyPolicy({ HOME, AGY_PRINT: false });
  assert.equal(p.agyCreditsOn(), false);
  assert.equal(p.agyPrintFor({ mode: 'readonly' }), false);
  save('antigravity-cli', 'settings.json', { permissions: { allow: ['test'] }, useG1Credits: true });
  assert.equal(p.agyPrintFor({ mode: 'readonly' }), true);
  assert.equal(p.agyPrintFor({ mode: 'safe' }), false);
  assert.equal(p.agyCreditsOn(), true);
  save('antigravity-cli', 'settings.json', { toolPermission: 'proceed-in-sandbox', useG1Credits: 'true' });
  assert.equal(p.agyPrintFor({ mode: 'plan' }), true);
  assert.equal(p.agyCreditsOn(), false);
  save('config', 'config.json', { userSettings: { useAiCredits: true } });
  assert.equal(p.agyCreditsOn(), true);
  assert.equal(createAgyPolicy({ HOME, AGY_PRINT: true }).agyPrintFor({ mode: 'auto' }), true);
});

test('Antigravity declines cached assignments before checking the bypass mode or prior approval', async () => {
  const f = fixture();
  for (const mode of ['safe', 'auto', 'bypass', 'readonly', 'plan']) {
    for (const [name, input] of [
      ['mcp_agentchat_delegate', {}], ['mcp_agentchat_work_branch', { op: 'run' }],
      ['mcp_agentchat_command_workers', { op: 'run' }],
      ['mcp_agentchat_send_to_conversation', { as_user_instruction: true }],
      ['mcp_claude_claude_ask', {}], ['mcp_claude_claude_resume', {}],
    ]) {
      const job = { ...f.job, agentTools: true, mode, allowTools: new Set([name]) };
      assert.equal(await f.agyPermission(job, permission('other', name, input)), 'reject_once');
      assert.match(job.agyWhy, /지휘|사용자|Lead|user/);
    }
  }
  assert.equal(f.of('ask').length, 0);
});

test('one-time options, card contents and the exact names of window tools', async () => {
  const f = fixture(), j = f.job;
  j.agentTools = true;
  assert.equal(await f.agyPermission(j, permission('read', 'open', { Path: 'attached' })), 'allow_once');
  assert.equal(await f.agyPermission(j, permission('other', 'mcp_agentchat_settings')), 'allow_once');
  assert.equal(await f.agyPermission(j, permission('other', 'mcp_agentchat_list_conversations')), 'allow_once');
  assert.equal(f.of('ask').length, 0);
  await f.agyPermission(j, permission('other', 'mcp_agentchat_settings_other'));
  await f.agyPermission(j, permission('execute', 'example', { CommandLine: 'example' }));
  assert.equal(f.of('ask').length, 2);
  assert.equal(f.of('ask')[1][3].command, 'example');
  assert.equal(f.of('ask')[1][3].description, 'label');
});

test('plan and read-only deny writes and mode switches even with a prior tool allowance', async () => {
  const f = fixture();
  for (const mode of ['readonly', 'plan']) {
    for (const kind of ['edit', 'delete', 'move', 'execute', 'switch_mode']) {
      const j = { ...f.job, mode, allowTools: new Set(['test']) };
      assert.equal(await f.agyPermission(j, permission(kind)), 'reject_once');
      assert.equal(j.agyRefused, 'tool');
    }
  }
  assert.equal(f.of('ask').length, 0);
});

test('a late permission decision cannot restart a stopped job', async () => {
  const f = fixture({ ask: async j => { j.stopped = true; return { behavior: 'allow' }; } });
  assert.equal(await f.agyPermission(f.job, permission('execute')), null);
  assert.equal(f.job.agyDenied, undefined);
  assert.equal(await f.agyPermission(f.job, permission('execute')), null);
});

test('resuming through load suppresses replay and preserves the selected model and tools', async () => {
  const f = fixture({ onCall({ m, reject, update }) {
    if (m.method === 'session/resume') { reject('unsupported'); return true; }
    if (m.method === 'session/load') update(text('older message'));
  } });
  Object.assign(f.job, { resumeId: 'previous', model: 'model-a' });
  const r = await f.run();
  assert.equal(r.finalText, 'ok');
  assert.equal(f.job.sessionId, 'previous');
  assert.deepEqual(f.calls.map(m => m.method), ['initialize', 'session/resume', 'session/load', 'session/set_model', 'session/set_mode', 'session/prompt']);
  assert.deepEqual(f.calls[2].params.mcpServers, [{ name: 'agentchat' }]);
  assert.equal(f.calls[3].params.modelId, 'model-a');
  assert.equal(f.of('spawn')[0][3].env.PROJECT, 'demo');
  assert.equal(f.of('link').length, 1);
});

test('auto falls back on a missing or rejected mode and still asks for commands', async () => {
  for (const offered of [true, false]) {
    let finishPrompt;
    const f = fixture({ onCall({ m, reject, reply, receive }) {
      if (m.method === 'session/new') {
        reply({ sessionId: 'new', modes: { availableModes: [{ id: offered ? 'auto' : 'accept-edits' }] } }); return true;
      }
      if (m.method === 'session/prompt') {
        finishPrompt = reply; receive({ id: 91, method: 'session/request_permission', params: permission('execute') }); return true;
      }
      if (m.id === 91) {
        assert.equal(m.result.outcome.optionId, 'allow_once');
        finishPrompt({ stopReason: 'end_turn' }); return true;
      }
      if (m.params?.modeId === 'auto') { reject('unsupported'); return true; }
    } });
    f.job.mode = 'auto';
    assert.equal((await f.run()).ok, true);
    const modes = f.calls.filter(m => m.method === 'session/set_mode').map(m => m.params.modeId);
    assert.deepEqual(modes, offered ? ['auto', 'accept-edits'] : ['accept-edits']);
    assert.equal(f.job.autoFallback, 'accept-edits');
    assert.equal(f.of('ask').length, 1);
  }
});

test('rejecting plan stops the turn before the prompt', async () => {
  const f = fixture({ onCall({ m, reject }) {
    if (m.method === 'session/set_mode') { reject('not available'); return true; }
  } });
  f.job.mode = 'plan';
  assert.equal((await f.run()).ok, false);
  assert.ok(!f.calls.some(m => m.method === 'session/prompt'));
  assert.equal(f.of('refresh').length, 1);
});

test('silence after a refusal allows only two follow-ups and counts every round', async () => {
  let respond;
  const f = fixture({ onCall({ m, receive, reply }) {
    if (m.method === 'session/prompt') {
      respond = reply; receive({ id: 99, method: 'session/request_permission', params: permission('execute') }); return true;
    }
    if (m.id === 99) {
      assert.equal(m.result.outcome.optionId, 'reject_once');
      respond({ stopReason: 'end_turn', usage: { inputTokens: 9, cachedReadTokens: 3, outputTokens: 1 } }); return true;
    }
  } });
  f.job.mode = 'readonly';
  const r = await f.run();
  assert.equal(r.ok, false);
  assert.deepEqual(r.usage, { input_tokens: 27, cache_read_tokens: 9, output_tokens: 3 });
  const prompts = f.calls.filter(m => m.method === 'session/prompt');
  assert.equal(prompts.length, 3);
  assert.ok(prompts[1].params.prompt[0].text.endsWith('original'));
  assert.equal(f.of('version').length, 2);
});

test('cancelling a running turn withdraws approvals and sends session/cancel', async () => {
  const f = fixture({ onCall({ m, job, reply }) {
    if (m.method === 'session/prompt') {
      job.stopped = true; job.child.kill(); reply({ stopReason: 'cancelled' }); return true;
    }
  } });
  assert.equal((await f.run()).ok, false);
  assert.equal(f.of('decide')[0][1], 'open');
  assert.equal(f.calls.at(-1).method, 'session/cancel');
  assert.equal(f.calls.at(-1).params.sessionId, 'fresh');
  assert.equal(f.of('finish').length, 1);
});

test('updates keep streamed text separate from thoughts and record only successful user edits', () => {
  const f = fixture();
  f.agyUpdate(f.job, { ...text('partial'), sessionUpdate: 'agent_thought_chunk' });
  f.agyUpdate(f.job, text('hello'));
  f.agyUpdate(f.job, text('!'));
  assert.equal(f.job.text_out, 'hello!');
  assert.equal(f.of('think').length, 1);
  for (const [file, isError] of [['a.txt', false], ['failed.txt', true], ['/tmp/.gemini/antigravity-cli/plan', false]]) {
    const u = { sessionUpdate: 'tool_call', name: 'write_file', kind: 'edit', toolCallId: file, rawInput: { Path: file } };
    f.agyUpdate(f.job, u);
    f.agyUpdate(f.job, { ...u, sessionUpdate: 'tool_call_update', status: 'completed', rawOutput: { isError } });
  }
  assert.equal(f.of('file').length, 1);
  assert.equal(f.of('file')[0][2], path.join(f.job.cwd, 'a.txt'));
  assert.equal(f.of('remember').length, 2);
  assert.equal(f.of('confirm').length, 3);
  assert.equal(f.of('toolResult').length, 3);
});

test('ACP decodes JSON updates and process errors even when each byte arrives separately', async () => {
  const value = '답장 café 🔍';
  for (const fail of [false, true]) {
    const f = fixture({ onCall({ m, child, reply }) {
      if (m.method !== 'session/prompt') return;
      if (fail) {
        for (const byte of Buffer.from(value)) child.stderr.write(Buffer.of(byte));
        child.emit('close', 2);
      } else {
        const line = JSON.stringify({ method: 'session/update', params: { update: text(value) } }) + '\n';
        for (const byte of Buffer.from(line)) child.stdout.write(Buffer.of(byte));
        reply({ stopReason: 'end_turn' });
      }
      return true;
    } });
    const result = await f.run();
    assert.equal(result.ok, !fail);
    if (fail) assert.ok(result.error.endsWith(value));
    else assert.equal(result.finalText, value);
  }
});

test('large or numerous images use their prompt paths without reading unbounded inline data', async t => {
  const f = fixture();
  const names = Array.from({ length: 14 }, (_, i) => 'image-' + i);
  f.job.attachments = names.map(path => ({ type: 'image/png', path }));
  const reads = [];
  const stat = fs.statSync, read = fs.readFileSync;
  t.mock.method(fs, 'statSync', (p, ...args) => names.includes(p)
    ? { size: p === names[0] ? 8e9 : 8e6 } : stat(p, ...args));
  t.mock.method(fs, 'readFileSync', (p, ...args) => {
    if (!names.includes(p)) return read(p, ...args);
    reads.push(p);
    return { length: 8e6, toString: () => 'YQ==' };
  });
  await f.run();
  assert.deepEqual(reads, names.slice(1, 11));
  const prompt = f.calls.find(m => m.method === 'session/prompt').params.prompt;
  assert.equal(prompt.filter(item => item.type === 'image').length, reads.length);
  assert.equal(f.job.attachments.length, names.length);
});
