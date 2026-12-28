'use strict';
// No ports or model calls. The app-server is a pair of in-memory streams.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createJobQueue } = require('../src/server/job-queue');
const { createSchedules } = require('../src/server/schedules');
const { createModelCatalog } = require('../src/server/model-catalog');

test('queue bounds root lookups after lowering parallelism, then sees relinked roots', () => {
  const active = Array.from({ length: 40 }, (_, i) => ({ root: String(i) }));
  let reads = 0, parallel = 2;
  const q = createJobQueue({
    running: { codex: new Set(active) }, getSettings: () => ({ parallel }),
    jobRoot: job => { reads++; return job.root; },
  });
  const job = { agent: 'codex', root: '0' };
  assert.equal(q.blockedBy(job), 'limit');
  assert.equal(reads, 4);
  parallel = 'unlimited';
  assert.equal(q.blockedBy(job), 'lane');
  active[0].root = '1';
  assert.equal(q.blockedBy(job), null);
  for (const r of active.slice(1)) r.root = '0';
  parallel = 2;
  assert.equal(q.blockedBy(job), 'lane');
  parallel = 1;
  assert.equal(q.blockedBy(job), 'limit');
});

test('weekly due calculation follows the timestamp, including a mutated Date and public parts', () => {
  const api = createSchedules({ LOG: __filename });
  const now = new Date('2024-12-29T15:00:00Z');
  const weekly = { time: '00:00', days: [1] };
  assert.equal(api.lastDue(weekly, now), +now);
  api.kstParts(now).d = 15;
  assert.equal(api.nextDue(weekly, now), Date.parse('2025-01-05T15:00:00Z'));
  now.setTime(+now - 1);
  assert.equal(api.nextDue(weekly, now), +now + 1);
  assert.throws(() => api.lastDue(weekly, new Date(NaN)), RangeError);
});

test('digest preserves first membership, shared names and fallback order', async () => {
  let prompt;
  const api = createSchedules({
    LOG: __filename, kstDay: () => '2024-12-30', refresh() {}, saveSessions() {},
    getCache: () => ({ entries: ['s1', 'unlisted-session', 's2'].map(session_id => ({
      ts: new Date().toISOString(), session_id, agent: 'fake', summary: session_id,
    })) }),
    conversationList: () => [
      { members: ['s1'], name: 'first' }, { members: ['s1'], name: 'second' },
      { members: ['s2'], name: 'first' },
    ],
    T: text => text, byLang: (_, en) => en, AGENTS: ['fake'], NAME: { fake: 'Fake' },
    holdWork: () => () => {}, askHaiku: async text => { prompt = text; return ''; },
  });
  await api.runDigest({}, 'test');
  assert.match(prompt, /## first [^\n]*\n.*s1\n.*s2\n\n## unlisted /);
  assert.doesNotMatch(prompt, /## second /);
});

test('parallel local catalog reads share one probe, still prune workers and honor role changes', async t => {
  const role = process.env.CLUSTER_ROLE;
  delete process.env.CLUSTER_ROLE;
  t.after(() => {
    if (role === undefined) delete process.env.CLUSTER_ROLE;
    else process.env.CLUSTER_ROLE = role;
  });
  let probes = 0, prunes = 0, merges = 0;
  const cluster = {
    pruneStale() { prunes++; },
    mergedModels() { this.pruneStale(); merges++; return { codex: [{ slug: 'worker' }] }; },
  };
  const api = createModelCatalog({
    STATE_DIR: __filename, AGY_BIN: __filename, CODEX_BIN: __filename, cluster,
    broadcast() {}, agyModels: () => [{ slug: 'agy' }],
    queryCodexModels: async () => { probes++; return [{ slug: 'local', levels: ['high'] }]; },
  });
  await Promise.all(Array.from({ length: 20 }, () => api.refreshCodexModels()));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes, 1);
  assert.equal(api.effectiveCodexModels()[0].slug, 'local');
  assert.deepEqual(api.codexLevelUnion(), ['high']);
  assert.equal(api.effectiveAgyModels()[0].slug, 'agy');
  assert.equal(merges, 0);
  assert.equal(prunes, 3);
  process.env.CLUSTER_ROLE = 'nas-coordinator';
  assert.equal(api.effectiveCodexModels()[0].slug, 'worker');
  assert.equal(merges, 1);
});

test('app-server handles split UTF-8, late replies, concurrent stops, retry and timer cleanup', async t => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const sent = [], texts = [], results = [];
  child.stdin.on('data', chunk => sent.push(JSON.parse(String(chunk))));
  t.mock.method(require('node:child_process'), 'spawn', () => child);
  const file = require.resolve('../src/server/codex-appserver');
  const cached = require.cache[file];
  delete require.cache[file];
  t.after(() => { if (cached) require.cache[file] = cached; else delete require.cache[file]; });
  const { createCodexAppServer } = require(file);
  const alarms = new Map();
  t.mock.method(global, 'setTimeout', (fn, ms) => { alarms.set(fn, ms); return fn; });
  t.mock.method(global, 'clearTimeout', id => alarms.delete(id));
  const job = { mode: 'safe', cwd: __dirname };
  const runner = createCodexAppServer({
    bin: 'fake', spawnForJob: () => child, timeoutMs: 0,
    onSession() {}, onText: (_, text) => texts.push(text), finish: (_, result) => results.push(result),
  });
  const send = msg => child.stdout.write(JSON.stringify(msg) + '\n');
  async function reply(method, result) {
    assert.equal(sent.at(-1).method, method);
    send({ id: sent.at(-1).id, result });
    await Promise.resolve();
  }
  runner.run(job, 'test');
  await reply('initialize', {});
  await reply('thread/start', { thread: { id: 'thread' } });
  await reply('turn/start', { turn: { id: 'turn' } });
  const line = JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: '한글' } } });
  const data = Buffer.from(line + '\r\n\n' + line + '\n');
  const cut = data.indexOf('한') + 1;
  child.stdout.write(data.subarray(0, cut));
  child.stdout.write(data.subarray(cut));
  assert.deepEqual(texts, ['한글', '한글']);
  const late = job.child.steer('late');
  const expiredId = sent.at(-1).id;
  const [expire] = [...alarms.keys()];
  assert.equal(alarms.get(expire), 10000);
  expire();
  assert.equal((await late).ok, false);
  const next = job.child.steer('next');
  assert.notEqual(sent.at(-1).id, expiredId);
  send({ id: expiredId, error: { message: 'expired' } });
  await reply('turn/steer', {});
  assert.deepEqual(await next, { ok: true, via: 'steer' });
  assert.equal(alarms.size, 0);
  job.child.kill();
  job.child.kill();
  const count = () => sent.filter(m => m.method === 'turn/interrupt').length;
  assert.equal(count(), 1);
  send({ id: sent.at(-1).id, error: { message: 'retry' } });
  await Promise.resolve();
  job.child.kill();
  assert.equal(count(), 2);
  assert.deepEqual([...alarms.values()], [4000]);
  send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'interrupted' } } });
  assert.equal(results.length, 0);
  child.emit('close', 0);
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.equal(job.child, null);
  assert.equal(alarms.size, 0);
});
