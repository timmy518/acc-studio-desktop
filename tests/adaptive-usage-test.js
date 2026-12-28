'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUsage, kstDay } = require('../src/server/usage');
const { liveChildUsage } = require('../src/server/usage-log');
const { createAppIndex } = require('../src/server/app-sessions');
const { ChildSessions } = require('../src/server/codex-child-sessions');

test('reuse model lookups within a report and reprice aliases, edited rows and accounts immediately', () => {
  const stamp = '2025-12-31T15:00:00Z';
  const rows = Array.from({ length: 100 }, () => ({
    agent: 'claude', ts: stamp, account: 'a', model: 'alias', input: 1000000,
    sub: { n: 1, input: 500000, models: { helper: { n: 1, model: 'alias', input: 500000 } } },
  }));
  let calls = 0, alias = 'Opus 5.5';
  const usage = createUsage({
    getUsageLog: () => rows, getChildUsage: () => [], getLimitsReport: root => root, asAgent: a => a,
    getClaudeIds: () => ({ alias }), claudeModelName: name => { calls++; return name; },
  });
  const all = { period: 'all' };
  const first = usage.usageReport(all, 'a');
  assert.equal(first.totals.all.claude.cost, 400);
  assert.equal(first.totals.all.claude_sub.cost, 200);
  assert.equal(first.models.find(m => m.sub).cost, 200);
  assert.equal(calls, 2);
  alias = 'Sonnet 5.5';
  rows[0].input = 2000000;
  rows[0].account = 'b';
  rows[0].ts = '2025-12-31T14:59:59.999Z';
  const second = usage.usageReport(all, 'b');
  assert.equal(second.limits, 'b');
  assert.equal(second.totals.all.claude.cost, 202);
  assert.equal(second.days[0].claude.cost, 4);
  assert.equal(second.days[0].claude_sub.cost, 1);
  assert.equal(usage.accountUsage()['claude:b'].cost, 5);
  assert.equal(first.totals.all.claude.cost, 400);
});

test('out-of-order Seoul dates, old DST, explicit offsets and a changed timestamp', () => {
  const logs = Array.from({ length: 800 }, (_, i) => ({
    ts: new Date(Date.UTC(2024, 0, 1, 15) + (i * 73 % 400) * 86400000).toISOString(), agent: 'codex',
  }));
  logs.push({ ts: '1988-06-03T14:00:00Z', agent: 'codex' }, { ts: '2024-01-01T14:59:59-01:00', agent: 'codex' });
  const usage = createUsage({ getUsageLog: () => logs, getChildUsage: () => [], asAgent: a => a, getLimitsReport: () => null });
  for (const ts of ['2024-03-01T00:00:00+09:00', '2024-02-29T23:59:59+09:00']) {
    logs[1].ts = ts;
    const counts = new Map();
    for (const row of logs) {
      const day = kstDay(row.ts);
      counts.set(day, (counts.get(day) || 0) + 1);
    }
    assert.deepEqual(usage.usageReport({ period: 'all' }).days.map(d => [d.day, d.codex.turns]), [...counts].sort());
  }
});

test('child owners use the latest matching parent, honor missing accounts and stop at the last needed parent', () => {
  const children = new Map(['a', 'b', 'c'].map(id => [id, { id }]));
  let scans = 0;
  const rows = [{ get agent() { scans++; return 'codex'; }, session_id: 'p', account: 'old' },
    { agent: 'codex', session_id: 'p' }, { agent: 'codex', session_id: 'q', account: 'other' },
    { agent: 'claude', session_id: 'p', account: 'wrong' }];
  const opts = {
    getUsageLog: () => rows,
    codexChildren: { children, lineage: id => ({ ancestor: id === 'b' ? 'q' : 'p' }) },
    codexChildTotals: () => ({ input: 1 }),
  };
  const accounts = () => [...liveChildUsage(opts)].map(c => c.account);
  assert.deepEqual(accounts(), [undefined, 'other', undefined]);
  assert.equal(scans, 0);
  rows[1].account = 'changed';
  assert.deepEqual(accounts(), ['changed', 'other', 'changed']);
  rows.length = 1;
  assert.deepEqual(accounts(), ['old', 'old']);
  opts.getUsageLog = () => rows.values();
  assert.deepEqual(accounts(), ['old', 'old']);
});

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptive-usage-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'profile'), sessions = path.join(home, 'sessions'), projects = path.join(home, 'projects');
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(path.join(projects, 'project'), { recursive: true });
  const id = '12345678-1234-1234-1234-123456789abc';
  const state = { cliOwners: { [id]: 'profile/account' }, created: {} };
  const index = createAppIndex({
    getSessions: () => state, getRunning: () => ({}), AGENTS: [], profileFolders: () => [home],
    CLAUDE_PROJECTS: path.join(tmp, 'projects'), CODEX_SESSIONS: path.join(tmp, 'sessions'),
    CODEX_INDEX: path.join(tmp, 'index'), LOG: path.join(tmp, 'log'), HELPER_FALLBACK: 'helper',
    INTERNAL_DIR: /internal/, norm: s => s, codexChildren: new ChildSessions(),
  });
  return { index, id, state, codex: path.join(sessions, 'rollout-' + id + '.jsonl'), claude: path.join(projects, 'project', id + '.jsonl') };
}

test('Codex reads a bounded prefix, follows replacements and rechecks profile ownership', t => {
  const { index, id, codex, state } = fixture(t);
  const meta = JSON.stringify({ type: 'session_meta', payload: { id, cwd: 'folder' } }) + '\n';
  const event = text => JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: text } }) + '\n';
  assert.deepEqual(index.codexAppSessions(), []);
  const write = text => fs.writeFileSync(codex, meta + event(text) + 'x'.repeat(400000));
  write('first');
  const original = fs.readSync;
  let bytes = 0;
  t.mock.method(fs, 'readSync', (...args) => { const n = original(...args); bytes += n; return n; });
  assert.equal(index.codexAppSessions()[0].title, 'first');
  assert.ok(bytes < 100 * 1024);
  state.cliOwners[id] = 'elsewhere/account';
  assert.deepEqual(index.codexAppSessions(), []);
  state.cliOwners[id] = 'profile/account';
  const before = fs.statSync(codex);
  fs.renameSync(codex, codex + '.old');
  write('other');
  fs.utimesSync(codex, before.atime, before.mtime);
  assert.equal(index.codexAppSessions()[0].title, 'other');
  const title = '\uD55C\uAE00', partial = event(title);
  const pad = 16384 - meta.length - partial.indexOf(title) - 2;
  fs.writeFileSync(codex, meta + 'x'.repeat(pad) + '\n' + partial.trimEnd());
  assert.equal(index.codexAppSessions()[0].title, title);
  fs.writeFileSync(codex, meta + '\n' + 'x'.repeat(300 * 1024) + '\n' + event('late'));
  assert.equal(index.codexAppSessions()[0].title, '(\uC81C\uBAA9 \uC5C6\uC74C)');
  fs.unlinkSync(codex);
  assert.deepEqual(index.codexAppSessions(), []);
});

test('Claude still finds late SDK markers and the last custom title after the first prompt', t => {
  const { index, id, claude, state } = fixture(t);
  fs.writeFileSync(claude, [
    { cwd: 'folder', type: 'user', message: { content: 'initial' } },
    { entrypoint: 'sdk-cli' }, { type: 'custom-title', customTitle: 'first' },
    { type: 'custom-title', customTitle: 'last' },
  ].map(r => JSON.stringify(r)).join('\n'));
  assert.deepEqual(index.claudeAppSessions(), []);
  state.created[id] = true;
  assert.equal(index.claudeAppSessions()[0].appTitle, 'last');
});

test('Claude shares overlapping byte ranges without scanning the middle of large files', t => {
  const { index, claude } = fixture(t);
  const user = JSON.stringify({ cwd: 'folder', type: 'user', entrypoint: 'app', message: { content: 'prompt' } }) + '\n';
  const rename = name => JSON.stringify({ type: 'custom-title', customTitle: name });
  const original = fs.readSync;
  let bytes = 0;
  t.mock.method(fs, 'readSync', (...args) => { const n = original(...args); bytes += n; return n; });
  for (const size of [220, 320, 456, 512]) {
    const start = user + rename('head') + '\n';
    const end = '\n' + rename('tail');
    const body = start + 'x'.repeat(size * 1024 - start.length - end.length) + end;
    fs.writeFileSync(claude, body);
    bytes = 0;
    assert.equal(index.claudeAppSessions()[0].appTitle, 'tail');
    assert.equal(bytes, Math.min(size, 456) * 1024);
  }
  fs.writeFileSync(claude, user + rename('head') + '\n' + 'x'.repeat(205 * 1024) +
    '\n' + rename('middle') + '\n' + 'x'.repeat(260 * 1024));
  assert.equal(index.claudeAppSessions()[0].appTitle, 'head');
});
