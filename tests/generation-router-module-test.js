'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLiveReload } = require('../src/server/live-reload');
const { PAGE_FILES } = require('../src/server/page-assets');
const i18n = require('../src/server/i18n');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-generation-stress-'));
  t.after(() => {
    i18n.reload();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function put(name, value) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  for (const name of PAGE_FILES) put('web/' + name, name.endsWith('.css') ? ':root{}' : '// fixture');
  put('web/i18n/en.json', '{}');
  put('src/i18n/en.json', '{}');
  put('src/server/session-state.js', '// fixed host');

  function stage(n, mode) {
    const version = '1.0.' + n;
    put('package.json', JSON.stringify({ version }));
    put('package-lock.json', JSON.stringify({ version, packages: { '': { version } } }));
    put('web/chat.html', '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="1">{{CHAT_TITLE}}' +
      '<span>' + n + '</span><script src="/chat-ui.js"></script><script>void 0</script></body>');
    put('web/chat-ui.js', 'const revision = ' + n + ';');
    const request = mode === 'fault' ? '() => { throw Error("request fault"); }' : 'revision';
    put('src/server/turn-end.js', mode === 'invalid' ? 'invalid(' :
      'const revision = () => ' + n + '; module.exports = { turnEnd: revision, request: ' + request + ' };');
  }

  stage(0);
  let holds = 0;
  const live = createLiveReload({
    APP_ROOT: root, isRestarting: () => false,
    holdWork() { holds++; return () => { holds--; }; },
    buildGeneration(load, assets, _live, initial) {
      // Startup resolves the host module. Later generations load the staged bytes.
      const { turnEnd, request } = load('./turn-end');
      const revision = initial ? () => 0 : turnEnd;
      return { assets, handleRequest: initial ? revision : request, startJob: revision, handleLine: revision, finishJob: revision };
    },
  });
  return { live, stage, holds: () => holds };
}

test('long-running jobs and keyed windows survive 64 promotions, rejected candidates and rollbacks', async t => {
  const { live, stage, holds } = fixture(t);
  const jobs = [];
  const screens = new Map();
  let generation = 1;

  function remember(n) {
    const key = live.pageBuild();
    assert.equal(screens.has(key), false);
    screens.set(key, n);
  }

  function check(n) {
    const state = live.status();
    assert.equal(state.generation, generation);
    assert.equal(state.version, '1.0.' + n);
    assert.equal(state.applying, false);
    assert.equal(holds(), 0);
    assert.equal(live.handleRequest(), n);
    const fresh = {};
    assert.equal(live.startJob(fresh), n);
    assert.equal(live.finishJob(fresh), n);
    live.releaseJob(fresh);
    for (const entry of jobs) {
      assert.equal(live.ownerOf(entry.job), entry.owner);
      assert.equal(live.startJob(entry.job), entry.n);
      assert.equal(live.handleLine(entry.job), entry.n);
    }
    assert.equal(live.status().draining, jobs.filter(entry => entry.n !== n).length);
    assert.equal(screens.get(live.windowFor().build), n);
    // Eight distinct bundles are retained, including a failed publication.
    // Rollback reselects the immediately preceding bundle already in the cache.
    let remaining = screens.size;
    for (const [key, revision] of screens) {
      const screen = live.windowFor(key);
      if (remaining-- > 8) {
        assert.equal(screen, undefined, 'expired revision ' + revision);
        continue;
      }
      assert.equal(screen.build, key);
      assert.ok(screen.PAGE.includes('<span>' + revision + '</span>'));
      assert.ok(screen.PAGE.includes('/chat-ui.js?acc=' + key + '"'));
      assert.equal(screen.pageAssets.get('/chat-ui.js').body.toString(), 'const revision = ' + revision + ';');
    }
  }

  remember(0);
  check(0);
  for (let n = 1; n <= 64; n++) {
    if ([1, 17, 33].includes(n)) {
      for (let i = 0; i < 3; i++) {
        const job = {};
        assert.equal(live.startJob(job), n - 1);
        jobs.push({ job, owner: live.current, n: n - 1 });
      }
    }
    const previous = live.current;
    const key = live.pageBuild();
    if (n % 11 === 0) {
      stage(n, 'invalid');
      const rejected = await live.apply();
      assert.equal(rejected.status, 422);
      assert.equal(rejected.body.code, 'invalid_candidate');
      assert.equal(live.current, previous);
      assert.equal(live.pageBuild(), key);
      check(n - 1);
    }
    if (n % 16 === 1 && n > 1) {
      const fault = 1000 + n;
      stage(fault, 'fault');
      assert.equal((await live.apply()).body.generation, ++generation);
      remember(fault);
      const job = {};
      assert.equal(live.startJob(job), fault);
      jobs.push({ job, owner: live.current, n: fault });
      assert.throws(() => live.handleRequest(), /request fault/);
      await new Promise(resolve => setImmediate(resolve));
      generation++;
      assert.equal(live.status().rollback.recovery, false);
      assert.equal(live.current, previous);
      assert.equal(live.pageBuild(), key);
      // Reselecting a screen makes it the most recent of the eight.
      screens.delete(key);
      screens.set(key, n - 1);
      check(n - 1);
    }
    stage(n);
    const result = await live.apply();
    assert.equal(result.status, 200);
    assert.equal(result.body.changed, true);
    assert.equal(result.body.generation, ++generation);
    remember(n);
    check(n);
  }

  while (jobs.length) {
    const { job, n } = jobs.shift();
    assert.equal(live.finishJob(job), n);
    live.releaseJob(job);
    live.releaseJob(job);
    assert.equal(live.ownerOf(job), undefined);
    assert.equal(live.status().draining, jobs.length);
  }
  check(64);
});

test('a broken start and completion release exactly their own slot after the original child closes', async t => {
  const { createRouter, createRescue } = require('../src/server/generation-router');
  const { EventEmitter } = require('node:events');
  t.mock.method(console, 'error', () => {});
  const job = { id: 'bad', agent: 'codex', status: 'running', child: new EventEmitter() };
  const other = { id: 'other', agent: 'codex' };
  const running = { codex: new Set([job, other]) }, jobs = new Map([[job.id, job]]);
  const trace = [];
  Object.assign(job.child, { pid: 12345, exitCode: null, kill: () => trace.push('kill') });
  const active = { handlers: {
    startJob() { throw Error('start'); },
    async finishJob() { throw Error('completion'); },
    cancelPrompts() { trace.push('cancel'); },
  } };
  const fallback = { handlers: { finishJob() { assert.fail('must not replay finish'); } } };
  let current = active;
  const recover = createRescue({
    running, jobs, approvalsOf: () => [{ id: 1 }], approvalDecide: () => trace.push('deny'),
    broadcast: (event, record) => { assert.equal(record.ok, false); trace.push(event); },
    pump: () => trace.push('pump'), messenger: { jobEnded() { trace.push('ended'); } }, T: text => text,
  });
  const router = createRouter(() => current, owner => {
    if (owner === current) { current = fallback; trace.push('rollback'); }
  }, recover);
  const complete = router.dispatch.startJob(job);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(router.draining(), 1);
  assert.deepEqual(trace, ['rollback', 'kill']);
  assert.equal(running.codex.size, 2);
  job.child.emit('close');
  await complete;
  router.dispatch.finishJob(job, { ok: true });
  assert.equal(job.ok, false);
  assert.deepEqual(trace, ['rollback', 'kill', 'cancel', 'deny', 'job.done', 'ended', 'pump']);
  assert.deepEqual([...running.codex], [other]);
  assert.equal(router.draining(), 0);
});
