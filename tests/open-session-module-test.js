'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { T } = require('../src/server/i18n');
const { createOpenSession } = require('../src/server/open-session');

const sessionId = 'abcd1234-5678-4abc-9def-123456789abc';
const claudeLink = 'claude://claude.ai/epitaxy/local_' + sessionId;

function write(file, text = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-open-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 0, 1) });
  const importHome = path.join(home, 'imports');
  const index = path.join(importHome, 'AppData', 'Local', 'Claude-Data', 'app', 'claude-code-sessions');
  const projects = path.join(importHome, 'projects');
  const sessions = path.join(importHome, 'sessions');
  const cli = path.join(home, 'bin', 'claude.exe');
  const cwd = path.join(home, 'work folder');
  fs.mkdirSync(cwd);
  const launches = [], probes = [];
  const busy = { running: [], queued: [] };
  const state = { registered: false, wt: '', failLaunch: false };
  const api = createOpenSession({
    importHome, HOME: home, CLAUDE_PROJECTS: projects, CODEX_SESSIONS: sessions,
    CLAUDE_BIN: cli, CODEX_BIN: path.join(home, 'bin', 'codex.exe'), AGY_BIN: 'agy',
    NAME: { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }, T,
    tmpdir: () => home,
    rootOf(id) { assert.equal(id, sessionId); return 'root'; },
    busyOf(root) { assert.equal(root, 'root'); return busy; },
    spawn(bin, args, options) {
      if (state.failLaunch) throw Error('simulated failure');
      launches.push({ bin, args, options });
      return { unref() {} };
    },
    spawnSync(bin, args) {
      probes.push({ bin, args });
      if (bin === 'reg.exe') return { status: state.registered ? 0 : 1 };
      if (bin === 'where.exe') return { stdout: state.wt };
      throw Error('Unexpected probe');
    },
  });
  function register(title = 'Session') {
    write(path.join(index, 'a', 'b', 'c', 'local_session.json'), JSON.stringify({
      cliSessionId: sessionId, sessionId: 'local_' + sessionId, title, isArchived: true,
    }));
  }
  function prepareClaude() {
    write(cli);
    write(path.join(projects, 'example', sessionId + '.jsonl'));
  }
  const open = (agent, target = 'app', dir = cwd) => api.openElsewhere({ agent, target, sessionId, cwd: dir });
  return { open, links: api.claudeAppLinks, register, prepareClaude, state, home, index, sessions, cli, busy, launches, probes, cwd };
}

test('the Claude index skips unreadable records and refreshes at one minute', t => {
  const f = fixture(t);
  write(path.join(f.index, 'local_broken.json'), '{');
  write(path.join(f.index, 'a', 'b', 'c', 'd', 'local_deep.json'), JSON.stringify({ cliSessionId: 'deep', sessionId: 'other' }));
  f.register();
  const links = f.links();
  assert.deepEqual(links, { [sessionId]: { link: claudeLink, title: 'Session', archived: true } });
  f.register('Changed');
  t.mock.timers.tick(59999);
  assert.equal(f.links(), links);
  t.mock.timers.tick(1);
  assert.equal(f.links()[sessionId].title, 'Changed');
});

test('a direct Claude link registered after a cache miss opens even during a turn', t => {
  const f = fixture(t);
  assert.deepEqual(f.links(), {});
  f.register();
  f.busy.running.push('turn');
  assert.deepEqual(f.open('claude'), { ok: true, how: T('Claude 앱'), link: claudeLink });
  assert.deepEqual(f.launches[0].args, ['/c', 'start', '', claudeLink]);
});

test('running or queued work blocks handover, and Antigravity has no app target', t => {
  const f = fixture(t);
  f.prepareClaude();
  for (const queue of [f.busy.running, f.busy.queued]) {
    queue.push('turn');
    for (const agent of ['claude', 'codex']) {
      assert.equal(f.open(agent).error, T('이 대화는 지금 창에서 실행 중이거나 대기 중입니다. 끝난 뒤에 넘기세요.'));
    }
    queue.pop();
  }
  assert.equal(f.open('antigravity').ok, false);
  assert.deepEqual(f.launches, []);
  assert.deepEqual(f.probes, []);
});

test('Claude handover needs a local CLI and transcript and reports launch failures', t => {
  const f = fixture(t);
  const missingCli = f.open('claude');
  assert.equal(missingCli.ok, false);
  write(f.cli);
  const missingRecord = f.open('claude');
  assert.equal(missingRecord.ok, false);
  assert.notEqual(missingRecord.error, missingCli.error);
  f.prepareClaude();
  f.state.failLaunch = true;
  assert.match(f.open('claude').error, /simulated failure/);
});

test('repeated handover requests share one launch and resolve after app registration', async t => {
  const f = fixture(t);
  f.prepareClaude();
  const pending = f.open('claude');
  assert.equal(f.open('claude'), pending);
  assert.equal(f.launches.length, 1);
  const launch = f.launches[0];
  assert.equal(launch.bin, 'cmd.exe');
  assert.ok(launch.args[1].includes('"' + f.cwd + '"'));
  assert.ok(launch.args[1].endsWith('--desktop --resume ' + sessionId));
  assert.equal(Object.keys(launch.options.env).some(key => /^(claude|anthropic)/i.test(key)), false);
  t.mock.timers.tick(700);
  f.register();
  t.mock.timers.tick(700);
  assert.deepEqual(await pending, { ok: true, how: T('Claude 앱으로 넘김'), link: claudeLink, handedOff: true });
});

test('a timed-out handover can be retried', async t => {
  const f = fixture(t);
  f.prepareClaude();
  const pending = f.open('claude');
  t.mock.timers.tick(20000);
  assert.equal(f.open('claude'), pending);
  t.mock.timers.tick(700);
  assert.equal((await pending).ok, false);
  const retry = f.open('claude');
  assert.equal(f.launches.length, 2);
  f.register();
  t.mock.timers.tick(700);
  assert.equal((await retry).handedOff, true);
});

test('Codex retries failed registration checks and requires a local rollout before launch', t => {
  const f = fixture(t);
  assert.equal(f.open('codex').ok, false);
  f.state.registered = true;
  write(path.join(f.sessions, 'a', 'b', 'c', 'd', 'e', sessionId + '.jsonl'));
  assert.equal(f.open('codex').ok, false);
  assert.equal(f.launches.length, 0);
  write(path.join(f.sessions, 'a', 'b', 'c', 'd', 'rollout-' + sessionId + '.jsonl'));
  assert.deepEqual(f.open('codex'), { ok: true, how: T('Codex 앱') });
  assert.deepEqual(f.launches[0].args, ['/c', 'start', '', 'codex://threads/' + sessionId]);
  f.state.failLaunch = true;
  assert.match(f.open('codex').error, /simulated failure/);
  assert.deepEqual(f.probes.map(probe => probe.bin), ['reg.exe', 'reg.exe']);
});

function launchedScript(f) {
  const match = /cmd \/k "([^"]+)"$/.exec(f.launches.at(-1).args[1]);
  assert.ok(match);
  assert.equal(path.dirname(match[1]), f.home);
  assert.match(path.basename(match[1]), /^agentchat-open-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.cmd$/i);
  return fs.readFileSync(match[1], 'utf8');
}

test('terminal launches use the matching CLI, resume verb and cached Windows Terminal path', t => {
  const f = fixture(t);
  const wt = path.join(f.home, 'bin', 'wt.exe');
  f.state.wt = '\r\n' + wt + '\r\nother.exe';
  for (const [agent, command] of [['claude', 'claude.exe --resume'], ['codex', 'codex.exe resume'], ['antigravity', 'agy --conversation']]) {
    assert.deepEqual(f.open(agent, 'terminal'), { ok: true, how: 'Windows Terminal', cmd: command + ' ' + sessionId });
    const line = f.launches.at(-1).args[1];
    assert.ok(line.startsWith('start "" "' + wt + '" -d "' + f.cwd + '" cmd /k '));
    const script = launchedScript(f);
    assert.ok(script.includes('cd /d "' + f.cwd + '"\r\n'));
    assert.ok(script.endsWith(command.split(' ')[1] + ' ' + sessionId + '\r\n'));
  }
  assert.deepEqual(f.probes, [{ bin: 'where.exe', args: ['wt.exe'] }]);
});

test('terminal fallback uses the home directory, remembers missing wt and reports launch failures', t => {
  const f = fixture(t);
  assert.equal(f.open('codex', 'terminal', path.join(f.home, 'missing')).how, T('명령 프롬프트'));
  const script = launchedScript(f);
  assert.ok(script.includes('cd /d "' + f.home + '"\r\n'));
  f.state.failLaunch = true;
  assert.match(f.open('codex', 'terminal').error, /simulated failure/);
  assert.equal(f.probes.length, 1);
});
