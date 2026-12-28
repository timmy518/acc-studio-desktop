'use strict';

// Run separately from the test suite. Only pass a trusted, local ACC source tree.
// node scripts/bench-acc.js --baseline ../original --long
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash, hash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');

const COUNT = 10000, MiB = 1024 * 1024;
const agents = ['claude', 'codex', 'antigravity'];
const epoch = Date.UTC(2025, 0, 1);
const round = n => +n.toFixed(4);

function options(args) {
  const { values: v } = parseArgs({ args, options: {
    baseline: { type: 'string' }, short: { type: 'boolean' }, long: { type: 'boolean' },
    runs: { type: 'string' }, warmup: { type: 'string' }, help: { type: 'boolean', short: 'h' }
  } });
  if (v.short && v.long) throw Error('Choose --short or --long');
  function count(key, min, fallback) {
    const val = v[key] ?? String(fallback);
    if (!/^\d+$/.test(val) || +val < min || +val > 10000) throw Error('--' + key + ' must be ' + min + '..10000');
    return +val;
  }
  if (v.baseline === '') throw Error('Missing baseline directory');
  return { help: v.help, baseline: v.baseline, runs: count('runs', 1, v.long ? 100 : 5),
    warmup: count('warmup', 0, v.long ? 5 : 1) };
}

function timings(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const percentile = p => round(sorted[Math.ceil(sorted.length * p) - 1]);
  return { p50Ms: percentile(.5), p95Ms: percentile(.95) };
}

// Populate the production schema in one transaction. Keep fixture paths relative
// and stable across processes. No transcript, repository or CLI is needed.
function populate(v) {
  const { db } = v;
  const entries = [], usage = [], roots = new Map();
  const run = db.prepare('INSERT INTO runs(id,folder,project,parent,started,initial,final) VALUES(?,?,?,NULL,?,?,?)');
  const turn = db.prepare(`INSERT INTO tc_turns(id,vcs_id,job_id,conv_root,session_id,agent,cwd,project,
    started_at,finished_at,ok,request,answer_head,entry_count,bytes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`);
  const entry = db.prepare("INSERT INTO tc_entries(turn_id,seq,kind,tool_kind,summary) VALUES(?,1,'tool','read',?)");
  const fts = db.prepare('INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES(?,?,?,?)');
  v.tx(() => {
    for (let i = 0; i < COUNT; i++) {
      const id = i.toString(16).padStart(8, '0'), job = 'job-' + i;
      const root = 'c-' + (i % 1000), session = i % 2000 < 1000 ? root : 'linked-' + (i % 1000);
      const modelIndex = (i % 2000) % agents.length, agent = agents[modelIndex], project = 'p-' + (i % 20), cwd = 'projects/' + project;
      const ts = new Date(epoch + i * 300000).toISOString(), ok = i % 37 !== 0;
      const request = '버전 확인 ' + i + (i % 23 ? '' : ' review');
      const answer = 'Result ' + i, detail = '파일 ' + i + ' topic-' + (i % 97) + ' 기록';
      const changes = i % 4 ? [{ file: 'src/item' + (i % 31) + '.js' }] : [];
      const initial = { agent, root, job, request, captureMode: 'full', prompt: 'context '.repeat(64), base: { skipped: [] } };
      const final = { session, answer, ok, changes, at: ts, after: { files: {}, skipped: [] } };
      run.run(id, cwd, project, ts, JSON.stringify(initial), JSON.stringify(final));
      turn.run(id, id, job, root, session, agent, cwd, project, ts, ts, +ok, request, answer,
        Buffer.byteLength(request + answer + detail));
      entry.run(id, detail);
      fts.run(id, 0, root, request + '\n' + answer);
      fts.run(id, 1, root, detail);
      roots.set(session, root);
      const row = { agent, ts, session_id: session, cwd, project };
      entries.push({ ...row, role: 'user', summary: request }, { ...row, role: 'assistant', summary: answer });
      usage.push({ ...row, model: ['Sonnet 4', 'gpt-6-sol', 'gemini-4-neon-high'][modelIndex],
        input: 200 + i, cached: i % 100, output: i % 300, ms: 100 + i });
    }
  });
  return { entries, usage, roots };
}

function views(load, { entries, usage, roots }) {
  for (const dir of ['claude', 'codex', 'brain']) fs.mkdirSync(dir);
  fs.writeFileSync('index.jsonl', [...roots.keys()].map(id => JSON.stringify({ id, thread_name: '기록 ' + id })).join('\n'));
  const sessions = { byFolder: {}, names: { 'c-1': '테스트' }, pins: { 'c-1': true }, created: {},
    hidden: { 'c-2': true }, review: {}, forks: {}, roles: {} };
  const running = Object.fromEntries(agents.map(a => [a, []]));
  const getUsageLog = () => usage;
  const { conversationList } = load('server/conversations').createConversations({
    getEntries: () => entries, getSessions: () => sessions, getRunning: () => running, getUsageLog,
    AGENTS: agents, CLAUDE_PROJECTS: 'claude', CODEX_SESSIONS: 'codex', CODEX_INDEX: 'index.jsonl',
    AGY_BRAIN: 'brain', LOG: 'log/history', HELPER_FALLBACK: 'helper', INTERNAL_DIR: /^helper/,
    norm: path.normalize, refresh() {}, isDeleted: () => false, rootOf: id => roots.get(id) || id,
    claudeAppLinks: () => ({}), claudeSubFiles: { children: () => [] }, convNameCache: new Map(),
    codexChildren: { children: new Map(), guardians: new Set(), refresh: () => new Set(), byConversation: () => new Map() }
  });
  const { usageReport } = load('server/usage').createUsage({
    getUsageLog, asAgent: a => a, claudeModelName: m => m, getClaudeIds: () => ({}),
    getChildUsage: () => [], getLimitsReport: () => null
  });
  return { conversationList, usageReport };
}

// Deterministic incompressible bytes. Vary every block between pairs so a
// repeated trial cannot hit either a previously stored object or its chunks.
function payload(seed) {
  const bytes = Buffer.allocUnsafe(8 * MiB);
  let x = seed;
  for (let i = 0; i < bytes.length; i += 4) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    bytes.writeUInt32LE(x >>> 0, i);
  }
  return bytes;
}

function putPair(v, sample, seed) {
  const bytes = payload(seed), key = hash('sha256', bytes);
  const parts = v.db.prepare('SELECT size,parts FROM object_parts WHERE hash=?');
  const stored = id => [id, parts.get(id)];
  const chunks = v.db.prepare('SELECT count(*) n FROM content_chunks');
  // Bound disk usage in long runs. Compare storage work within a transaction,
  // excluding input generation, durability, readback and rollback.
  v.db.exec('BEGIN IMMEDIATE');
  try {
    assert.equal(chunks.get().n, 0);
    assert.equal(sample('put.new8MiB', () => v.put(bytes), stored), key);
    const n = chunks.get().n;
    assert.ok(n > 0);
    assert.equal(sample('put.duplicate8MiB', () => v.put(bytes), stored), key);
    assert.equal(chunks.get().n, n);
    assert.ok(bytes.equals(v.object(key)), '8 MiB round trip failed');
  } finally {
    v.db.exec('ROLLBACK');
  }
}

function measure(load, v, runs, warmup) {
  const { TurnContext } = load('studio/ops/turn-context');
  const tc = new TurnContext({ db: v.db, objects: load('studio/core/studio-objects') });
  const { conversationList, usageReport } = views(load, populate(v));
  const reader = load('studio/ops/turn-search').openReader(v.db.location());
  const series = new Map();
  const memory = () => {
    const { rss, heapUsed, external } = process.memoryUsage();
    return { rssMiB: round(rss / MiB), heapMiB: round(heapUsed / MiB), externalMiB: round(external / MiB) };
  };
  const start = memory();
  let recording = false;
  function sample(name, fn, snapshot) {
    const t = performance.now();
    const result = fn();
    const ms = performance.now() - t;
    if (recording) {
      if (!series.has(name)) series.set(name, { times: [], digest: createHash('sha256') });
      const s = series.get(name);
      s.times.push(ms);
      s.digest.update(JSON.stringify(snapshot ? snapshot(result) : result)).update('\n');
    }
    return result;
  }
  try {
    for (let i = 0; i < warmup + runs; i++) {
      recording = i >= warmup;
      assert.equal(sample('versions.list', () => v.list()).length, 200);
      assert.ok(sample('versions.filtered', () => v.list('review', 0, 'codex', true)).length > 0);
      assert.equal(sample('versions.conversationRuns', () => v.conversationRuns(['c-1', 'linked-1'])).length, 10);
      assert.equal(sample('versions.historySummary', () => v.historySummary()).projects.length, 15);
      assert.equal(sample('conversationList', () => conversationList(false)).length, 200);
      const now = Date.now;
      try {
        Date.now = () => epoch + COUNT * 300000;
        assert.equal(sample('usageReport', () => usageReport({ period: 'all' })).records, COUNT);
      } finally { Date.now = now; }
      assert.equal(sample('turns.stats', () => tc.stats()).turns, COUNT);
      const query = { scope: 'all', query: 'topic-' + (i % 97), kind: 'read', hiddenConvs: ['c-2'] };
      const hits = sample('search.trigram', () => reader.read(query));
      assert.ok(hits.length && hits.every(h => h.root !== 'c-2'));
      assert.deepEqual(sample('search.repeat', () => reader.read(query)), hits);
      const conv = 'c-' + (i % 1000);
      const scoped = sample('search.short', () => reader.read({ scope: 'conversation', conv, query: '파일' }));
      assert.equal(scoped.length, 10);
      assert.ok(scoped.every(h => h.root === conv));
      putPair(v, sample, i + 1);
    }
    const metrics = {};
    for (const [key, s] of series) metrics[key] = { ...timings(s.times), sha256: s.digest.digest('hex') };
    return { metrics, memory: { start, end: memory(), peakRssMiB: round(process.resourceUsage().maxRSS / 1024) } };
  } finally { reader.close(); }
}

function child(source, runs, warmup) {
  if (!process.permission?.has('fs.write', process.cwd()) || fs.readdirSync('.').length) throw Error('Expected an empty benchmark directory');
  fs.mkdirSync('projects');
  const load = file => require(path.join(source, 'src', file));
  const { WorkVersions } = load('versions/work-versions');
  const v = new WorkVersions(path.resolve('state'), path.resolve('projects'));
  try { return measure(load, v, runs, warmup); }
  finally { v.db.close(); }
}

function execute(source, opts) {
  if (/^[\\/]{2}/.test(source)) throw Error('Use a local source directory');
  const root = path.resolve(source);
  if (!fs.existsSync(path.join(root, 'src/versions/work-versions.js'))) throw Error('Expected an ACC project directory');
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'acc-bench-'));
  try {
    const cwd = temp.path;
    // Read-only baseline snapshots may omit node_modules. Prefer their own
    // dependencies and fall back to those installed beside this script.
    const modules = path.resolve(__dirname, '../node_modules');
    const env = { NODE_PATH: modules, HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TEMP: cwd, TMP: cwd,
      TMPDIR: cwd, AGENTCHAT_LANG: 'ko', AGENTCHAT_DISABLE_AUTO_PUSH: '1', WORK_ISOLATE_IMPORTS: '1' };
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    const result = spawnSync(process.execPath, [
      '--permission', '--allow-fs-read=' + __filename, '--allow-fs-read=' + root,
      '--allow-fs-read=' + modules, '--allow-fs-read=' + cwd, '--allow-fs-write=' + cwd,
      __filename, '--child', root, String(opts.runs), String(opts.warmup)
    ], { cwd, encoding: 'utf8', windowsHide: true, env });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(result.stderr || 'Benchmark failed');
    return JSON.parse(result.stdout);
  } finally { temp.remove(); }
}

function compare(before, after) {
  const mismatches = [], changePct = {};
  for (const key of new Set([...Object.keys(before.metrics), ...Object.keys(after.metrics)])) {
    const a = before.metrics[key], b = after.metrics[key];
    if (!a || !b || a.sha256 !== b.sha256) { mismatches.push(key); continue; }
    const delta = field => a[field] ? round(100 * (b[field] / a[field] - 1)) : null;
    changePct[key] = { p50: delta('p50Ms'), p95: delta('p95Ms') };
  }
  return { equivalent: !mismatches.length, mismatches, changePct };
}

function main(args) {
  if (args[0] === '--child') {
    const opts = options(['--runs', args[2], '--warmup', args[3]]);
    console.log(JSON.stringify(child(path.resolve(args[1]), opts.runs, opts.warmup)));
    return;
  }
  const opts = options(args);
  if (opts.help) {
    console.log(`node scripts/bench-acc.js [--baseline <trusted local project>] [--short | --long] [--runs N] [--warmup N]
Node 24.4+. Synthetic offline data only. Short (default) = 1 warmup + 5 samples, long = 5 + 100.
Use long for p95. Negative changePct means faster. JSON results include per-method digests,
process memory before/after sampling and lifetime peak RSS. Exit 1 on unequal results.
8 MiB puts run inside a rolled-back transaction. Fixture setup and verification are untimed.`);
    return;
  }
  const report = { node: process.version, sqlite: process.versions.sqlite, platform: process.platform,
    arch: process.arch, versions: COUNT, warmup: opts.warmup, runs: opts.runs };
  if (opts.baseline) report.baseline = execute(opts.baseline, opts);
  report.current = execute(path.resolve(__dirname, '..'), opts);
  if (report.baseline) {
    report.comparison = compare(report.baseline, report.current);
    if (!report.comparison.equivalent) process.exitCode = 1;
  }
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { options, timings, compare };
