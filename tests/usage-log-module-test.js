'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUsageLog } = require('../src/server/usage-log');
const { num } = require('../src/server/usage');
const { readHead } = require('../src/server/conversations');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-usage-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const STATE_DIR = path.join(base, 'state'), USAGE_FILE = path.join(STATE_DIR, 'usage.jsonl');
  const CODEX_SESSIONS = path.join(base, 'sessions'), events = [];
  const load = options => createUsageLog({
    STATE_DIR, USAGE_FILE, CODEX_SESSIONS, num, readHead,
    broadcast: (...args) => events.push(args), ...options,
  });
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
  };
  const session = (name, data) => write(path.join(CODEX_SESSIONS, name), data);
  return { STATE_DIR, USAGE_FILE, events, load, write, session };
}

test('startup skips broken and undated rows without discarding later reports', t => {
  const f = fixture(t);
  assert.deepEqual(f.load().getUsageLog(), []);
  const text = '{"ts":"a"}\r\n{"ts":\nnull\n{}\n{"ts":""}\n \n{"ts":"b","output":2}';
  f.write(f.USAGE_FILE, text);
  assert.deepEqual(f.load().getUsageLog(), [{ ts: 'a' }, { ts: 'b', output: 2 }]);
  assert.equal(fs.readFileSync(f.USAGE_FILE, 'utf8'), text);
  assert.deepEqual(f.events, []);
});

test('a turn without usage does not create a directory, a row or an event', t => {
  const f = fixture(t), log = f.load();
  log.recordUsage({}, null);
  log.recordUsage({});
  assert.deepEqual(log.getUsageLog(), []);
  assert.equal(fs.existsSync(f.STATE_DIR), false);
  assert.deepEqual(f.events, []);
});

test('reports retain identifiers, elapsed time, cache tokens and subagent usage across a restart', t => {
  const f = fixture(t), log = f.load(), rows = log.getUsageLog();
  const job = {
    id: 'j1', agent: 'codex', cwd: '문서', root: 'r', sessionId: 's', model: 'requested',
    startedAt: '2026-02-01T00:00:00.000Z', finishedAt: '2026-02-01T00:00:02.003Z',
    effort: 'persistent', ok: false, debateId: 'd',
  };
  const sub = { output: 5 };
  log.recordUsage(job, {
    input: '32', cached: '7', cache_write: 20, cw5m: 0, output: 22, api_ms: 15,
    turns: '3', cost: '0.5', model: 'observed', sub,
  });
  const expected = {
    ts: job.finishedAt, agent: 'codex', model: 'observed', effort: 'persistent', kind: 'debate',
    jobId: 'j1', session_id: 's', root: 'r', cwd: '문서', ok: false, ms: 2003,
    api_ms: 15, turns: 3, input: 32, cached: 7, cache_write: 20, output: 22, cost: 0.5, cw5m: 0, sub,
  };
  assert.deepEqual(rows, [expected]);
  assert.equal(f.events[0][1], rows[0]);
  assert.deepEqual(f.events, [['usage.turn', expected]]);
  assert.equal(fs.readFileSync(f.USAGE_FILE, 'utf8'), JSON.stringify(expected) + '\n');
  assert.deepEqual(f.load().getUsageLog(), rows);
});

test('Codex long-context counts survive a restart without including any prompt or unrelated metadata', t => {
  const f = fixture(t);
  const long = { input: 100000, cached: 200000, cache_write: 15000, output: 1500 };
  f.load().recordUsage({ agent: 'codex', model: 'gpt-6.3-astra' }, {
    ...long, input: 101000, long_context: { ...long, prompt: 'omit' }
  });
  assert.deepEqual(f.load().getUsageLog()[0].long_context, long);
  assert.deepEqual(f.events[0][1].long_context, long);
});

test('defaults apply only to missing fields and invalid token numbers', t => {
  const { recordUsage, getUsageLog } = fixture(t).load();
  recordUsage({ agent: 'claude', model: 'm', startedAt: '2026-02-02', finishedAt: '2026-02-01' },
    { input: Infinity, output: 'bad', cached: null, turns: 0, cw5m: null });
  assert.deepEqual(getUsageLog()[0], {
    ts: '2026-02-01', agent: 'claude', model: 'm', effort: '', kind: 'chat',
    jobId: null, session_id: null, root: null, cwd: '', ok: true, ms: 0, api_ms: 0, turns: 1,
    input: 0, cached: 0, cache_write: 0, output: 0, cost: 0,
  });
  recordUsage({ agent: 'antigravity', kind: 'delegate', debateId: 'a' }, {});
  assert.equal(getUsageLog()[1].kind, 'delegate');
  assert.equal(new Date(getUsageLog()[1].ts).toISOString(), getUsageLog()[1].ts);
});

test('a failed write still publishes the in-memory row without touching an existing file', t => {
  const f = fixture(t);
  f.write(f.STATE_DIR, 'occupied');
  const log = f.load();
  log.recordUsage({ agent: 'claude' }, { input: 1 });
  assert.equal(log.getUsageLog().length, 1);
  assert.equal(f.events[0][1].input, 1);
  assert.equal(fs.readFileSync(f.STATE_DIR, 'utf8'), 'occupied');
  assert.deepEqual(f.load().getUsageLog(), []);
});

test('the Codex lookup skips unrelated files and reads up to 128 KiB from a matching rollout', t => {
  const f = fixture(t), reads = [];
  f.session('year/month/day/rollout-abc.json', '{"model":"wrong"}');
  f.session('year/month/day/rollout-xyz.jsonl', '{"model":"wrong"}');
  const file = f.session('year/month/day/rollout-abc.jsonl', '{"model":"first"}\n{"model":"second"}');
  const log = f.load({ readHead: (p, bytes) => { reads.push([p, bytes]); return readHead(p, bytes); } });
  assert.equal(log.codexModelOf(''), '');
  assert.equal(log.codexModelOf('missing'), '');
  assert.equal(log.codexModelOf('abc'), 'first');
  assert.deepEqual(reads, [[file, 128 * 1024]]);
});

test('rollout lookup includes depth four and ignores deeper folders and late model fields', t => {
  const f = fixture(t), { codexModelOf } = f.load();
  assert.equal(codexModelOf('test'), '');
  f.session('a/b/c/d/test4.jsonl', '{"model":"four"}');
  f.session('a/b/c/d/e/test5.jsonl', '{"model":"five"}');
  f.session('late.jsonl', 'x'.repeat(128 * 1024) + '{"model":"late"}');
  assert.equal(codexModelOf('test4'), 'four');
  assert.equal(codexModelOf('test5'), '');
  assert.equal(codexModelOf('late'), '');
});

test('the first matching rollout ends the search even if unreadable', t => {
  const f = fixture(t);
  f.session('a-key.jsonl', '{"model":"m"}');
  f.session('b-key.jsonl', '{"model":"m"}');
  let count = 0;
  const log = f.load({ readHead() { count++; throw new Error('missing'); } });
  assert.equal(log.codexModelOf('key'), '');
  assert.equal(count, 1);
});

test('years of history survive a partial last line, large files and a later restart', t => {
  const f = fixture(t), rows = Array.from({ length: 3200 }, (_, i) => ({
    ts: '2001-01-01T00:00:00Z', model: '역사-' + i, input: i, output: 3, agent: 'codex',
  }));
  const original = rows.map(r => JSON.stringify(r) + '\n').join('') + '{"ts":"partial';
  f.write(f.USAGE_FILE, original);
  const live = f.load();
  live.recordUsage({ agent: 'codex' }, { model: 'gpt-6.3-astra', input: 1, output: 2 });
  assert(fs.readFileSync(f.USAGE_FILE, 'utf8').startsWith(original + '\n'));
  const restored = f.load().getUsageLog();
  assert.deepEqual(restored.slice(0, -1), rows);
  assert.equal(restored.at(-1).model, 'gpt-6.3-astra');
});

test('retry buffered usage on the next write without dropping a turn or rebroadcasting it', t => {
  const f = fixture(t);
  f.write(f.STATE_DIR, 'occupied');
  const live = f.load();
  live.recordUsage({ agent: 'claude' }, { model: 'm', input: 21 });
  fs.unlinkSync(f.STATE_DIR);
  live.recordUsage({ agent: 'codex' }, { model: 'm2', input: 42 });
  assert.deepEqual(f.load().getUsageLog().map(r => r.input), [21, 42]);
  assert.equal(f.events.length, 2);
});

test('child usage survives source cleanup, backup, year changes and duplicate cumulative counters', t => {
  const f = fixture(t), log = f.load();
  const { createChildUsageLog } = require('../src/server/usage-log');
  const { createUsage, kstDay } = require('../src/server/usage');
  const archived = path.join(f.STATE_DIR, 'usage-codex-children.jsonl');
  const at = '2001-12-31T14:59:59.000Z', next = '2001-12-31T15:00:00.000Z';
  log.recordUsage({ agent: 'codex', sessionId: 'own', finishedAt: at }, { model: 'gpt-6.3-astra', input: 11 });
  const children = new Map(), totals = new Map(), codexChildren = {
    children, lineage: id => id === 'orphan' ? null : { ancestor: id === 'unrelated' ? 'outside' : 'own' },
  };
  for (const id of ['child-a', 'child-b', 'unrelated', 'orphan']) {
    children.set(id, { id, parent: 'sensitive-parent', file: 'private-path' });
    totals.set(id, { at, model: 'gpt-6.3-astra', input: 100, cached: 25, cache_write: 3, output: 10, message: 'private-text' });
  }
  const open = () => createChildUsageLog({
    STATE_DIR: f.STATE_DIR, kstDay, getUsageLog: log.getUsageLog, codexChildren, codexChildTotals: c => totals.get(c.id),
  });
  const report = (ledger, q) => createUsage({
    getUsageLog: log.getUsageLog, asAgent: a => a, getChildUsage: ledger.getChildUsage, getLimitsReport: () => ({}),
  }).usageReport(q);
  const all = { period: 'all' }, day = date => ({ from: date, to: date });
  const ledger = open();
  ledger.capture(); // No report open.
  const saved = fs.readFileSync(archived, 'utf8');
  assert.equal(saved.trim().split('\n').length, 2);
  assert.doesNotMatch(saved, /child-a|child-b|sensitive-parent|private-path|private-text|unrelated|orphan/);
  const [a, b] = saved.trim().split('\n').map(line => JSON.parse(line));
  assert.match(a.thread, /^[0-9a-f]{64}$/);
  assert.notEqual(a.thread, b.thread);
  assert.equal(report(ledger, all).totals.all.codex_sub.input, 200);
  assert.equal(fs.readFileSync(archived, 'utf8'), saved);
  const old = totals.get('child-a');
  totals.set('child-a', { ...old, at: next, model: 'gpt-6.2-sol', input: 160, cached: 28, cache_write: 4, output: 12 });
  const both = report(ledger, all);
  assert.equal(both.totals.selected.codex_sub.agents, 2);
  assert.equal(both.totals.selected.codex_sub.input, 260);
  assert.equal(both.models.find(r => r.sub && r.model === old.model).input, 200);
  const change = both.models.find(r => r.sub && r.model === 'gpt-6.2-sol');
  assert.deepEqual([change.input, change.cached, change.cache_write, change.output], [60, 3, 1, 2]);
  assert.equal(report(ledger, day('2001-12-31')).totals.selected.codex_sub.input, 200);
  assert.equal(report(ledger, day('2002-01-01')).totals.selected.codex_sub.input, 60);
  totals.set('child-a', old);
  assert.equal(report(ledger, all).totals.selected.codex_sub.input, 260);
  children.clear();
  const newer = fs.readFileSync(archived, 'utf8');
  assert.equal(newer.trim().split('\n').length, 3);
  fs.appendFileSync(archived, saved + 'invalid\n' + newer); // A duplicate replay cannot inflate the numbers.
  const restored = report(open(), all);
  assert.deepEqual(restored.totals.selected, both.totals.selected);
  assert.deepEqual(restored.models, both.models);
  const files = new Map();
  const snapshot = require('../src/backup/backup-records').captureRecords({
    records: { stateDir: f.STATE_DIR }, stageDir: path.dirname(f.STATE_DIR), safeParts() {},
    addFile: (name, src) => files.set(name, fs.readFileSync(src, 'utf8')),
  });
  assert.deepEqual(snapshot.unstable, []);
  for (const file of [f.USAGE_FILE, archived])
    assert.equal(files.get('records/state/' + path.basename(file)), fs.readFileSync(file, 'utf8'));
});
