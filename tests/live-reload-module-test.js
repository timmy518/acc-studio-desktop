'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createLiveReload, readCandidate } = require('../src/server/live-reload');
const { PAGE_FILES } = require('../src/server/page-assets');
const i18n = require('../src/server/i18n');

test('only idle background windows can refresh after a web release', () => {
  const page = fs.readFileSync(path.join(__dirname, '../web/chat.html'), 'utf8');
  const script = page.match(/function staleQuiet\(\) \{[\s\S]*?\n\}/)[0];
  const state = { jobs: { a: { status: 'done' } } };
  let drawer = false;
  const box = { value: '' };
  const document = { hidden: true, body: { classList: { contains: () => drawer } } };
  const updates = { stale: true };
  const quiet = require('node:vm').runInNewContext(script + '\nstaleQuiet', { document, state, updates, $: () => box });
  assert.equal(quiet(), true);
  for (const [object, key, value] of [
    [document,'hidden',false], [updates,'stale',false], [box,'value','unsent'],
    [state,'sending',true], [state,'pendingFork',{}], [state,'applyingLive',true],
    [state,'restartRequested',true], [state,'uploads',[{}]], [state,'attachments',[{}]],
    [state.jobs.a,'status','running'],
  ]) {
    const saved = object[key];
    object[key] = value;
    assert.equal(quiet(), false, key);
    object[key] = saved;
  }
  drawer = true;
  assert.equal(quiet(), false);
  drawer = false;
  assert.equal(quiet(), true);
});

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-generation-'));
  t.after(() => {
    i18n.reload();
    fs.rmSync(dir, { force: true, recursive: true });
  });
  const put = (name, data) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  for (const name of PAGE_FILES) put('web/' + name, name.endsWith('.css') ? ':root{}' : '//original');
  put('web/chat.html', '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="1">{{CHAT_TITLE}} <script>void 0</script></body>');
  put('web/i18n/en.json', '{"초기":"initial"}');
  put('src/i18n/en.json', '{}');
  put('src/server/turn-end.js', fs.readFileSync(require.resolve('../src/server/turn-end')));
  put('src/server/session-state.js', '//state');
  put('package.json', '{"version":"1.0.0"}');
  put('package-lock.json', '{"version":"1.0.0","packages":{"":{"version":"1.0.0"}}}');
  let holds = 0;
  const make = () => createLiveReload({
    APP_ROOT: dir, isRestarting: () => false,
    holdWork() { holds++; return () => { holds--; }; },
    buildGeneration(load, assets) {
      const { turnEnd } = load('./turn-end');
      if (!turnEnd) throw new Error('bad exports');
      const name = () => turnEnd({}, true);
      return { assets, handleRequest: name, startJob: name, finishJob: name, handleLine: name };
    },
    ...overrides,
  });
  return {
    put, make, holds: () => holds, dir,
    update: () => put('src/server/turn-end.js', 'module.exports = { turnEnd: () => "new" };'),
  };
}

test('new requests and starts change together, old worker streams and completion use the starting generation', async t => {
  const f = fixture(t), live = f.make();
  const first = {}, next = {};
  const old = live.current;
  f.put('web/i18n/en.json', '{"초기":"unpublished"}');
  assert.equal(i18n.Tin('en', '초기'), 'initial');
  assert.equal(live.startJob(first), 'ok');
  assert.equal(live.handleRequest(), 'ok');
  f.update();
  f.put('web/chat.html', '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="1">{{CHAT_TITLE}} <script>const next = true</script></body>');
  f.put('web/i18n/en.json', '{"초기":"changed"}');
  f.put('package.json', '{"version":"1.1.0"}');
  f.put('package-lock.json', '{"version":"1.1.0","packages":{"":{"version":"1.1.0"}}}');
  const result = await live.apply();
  assert.equal(result.body.version, '1.1.0');
  assert.equal(result.body.generation, 2);
  assert.equal(result.body.pid, process.pid);
  assert.equal(live.startJob(next), 'new');
  assert.equal(live.handleLine(first), 'ok');
  assert.equal(live.handleLine(next), 'new');
  assert.equal(live.finishJob(first), 'ok');
  assert.equal(live.finishJob(next), 'new');
  assert.equal(live.handleRequest(), 'new');
  assert.equal(old.handleRequest(), 'ok');
  assert.notEqual(old.assets.pageBuild(), live.current.assets.pageBuild());
  assert.equal(i18n.Tin('en', '초기'), 'changed');
  assert.equal(require('../src/server/turn-end').turnEnd({}, true), 'ok');
  assert.equal((await live.apply()).body.changed, false);
  assert.equal(live.status().generation, 2);
  assert.equal(f.holds(), 0);
});

test('slow reads do not prevent a new job, and overlapping attempts cannot publish twice', async t => {
  const { promise, resolve } = Promise.withResolvers();
  const f = fixture(t, { read: async dir => { await promise; return readCandidate(dir); } });
  const live = f.make(), job = {};
  f.update();
  const first = live.apply();
  assert.equal(live.status().applying, true);
  assert.equal(f.holds(), 1);
  assert.equal(live.startJob(job), 'ok');
  assert.equal((await live.apply()).body.code, 'busy');
  resolve();
  assert.equal((await first).body.generation, 2);
  assert.equal(live.finishJob(job), 'ok');
  assert.equal(f.holds(), 0);
});

test('desktop snapshots preserve active turns, commit once and never fall back to the installer on a poll', async t => {
  const source = fixture(t), f = fixture(t);
  f.put('src/server/session-state.js', '// installed on Windows\r\n');
  source.put('src/server/session-state.js', '// installed on Windows\n');
  const live = f.make(), original = {};
  assert.equal(live.startJob(original), 'ok');
  source.update();
  source.put('package.json', '{"version":"1.0.1"}');
  source.put('package-lock.json', '{"version":"1.0.1","packages":{"":{"version":"1.0.1"}}}');
  let commits = 0;
  const next = { version: '1.0.1', bytes: await readCandidate(source.dir), commit: () => commits++, rollback() {} };
  assert.equal((await live.apply(next)).body.changed, false); // ordinary HTTP apply ignores arguments
  assert.equal(commits, 0);
  assert.equal((await live.activateSnapshot(next)).body.changed, true);
  assert.equal(commits, 1);
  assert.equal(live.status().version, '1.0.1');
  assert.equal(live.finishJob(original), 'ok');
  assert.equal(live.startJob({}), 'new');
  assert.equal((await live.inspect()).pending, null);
  assert.equal((await live.inspect()).managed, true);
  assert.equal((await live.apply()).body.code, 'managed');
  assert.equal((await live.applyWindow()).body.code, 'managed');
  assert.equal(live.status().version, '1.0.1');
  assert.equal(f.holds(), 0);
});

test('desktop boot selection follows validation and survives an incompatible update without restarting', async t => {
  const source = fixture(t), f = fixture(t), live = f.make();
  source.put('src/server/session-state.js', '// needs a new host');
  source.put('package.json', '{"version":"2.0.0"}');
  source.put('package-lock.json', '{"version":"2.0.0","packages":{"":{"version":"2.0.0"}}}');
  let commits = 0;
  const run = async (commit = () => commits++) =>
    live.activateSnapshot({ bytes: await readCandidate(source.dir), version: '2.0.0', commit });
  source.put('web/chat.html', '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="1">{{CHAT_TITLE}} <script>!!!</script></body>');
  assert.equal((await run()).status, 422);
  assert.equal(commits, 0);
  source.put('web/chat.html', '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="1">{{CHAT_TITLE}} <script>void 0</script></body>');
  assert.equal((await run(() => { throw Error('storage full'); })).status, 422);
  assert.equal((await live.inspect()).pending, null);
  assert.equal((await run()).body.pending.action, 'restart');
  assert.equal(live.status().version, '1.0.0');
  assert.deepEqual((await live.inspect()).pending, { action: 'restart', version: '2.0.0' });
  assert.equal(commits, 1);
  assert.equal(f.holds(), 0);
});

test('normal shutdown wins before reading any files', async t => {
  const f = fixture(t, { isRestarting: () => true, read: () => assert.fail() });
  const live = f.make();
  assert.equal((await live.apply()).body.code, 'busy');
  assert.equal(f.holds(), 0);
});

test('changed host files and dependencies prevent a partial update', async t => {
  const f = fixture(t), live = f.make(), old = live.current;
  f.update();
  for (const [name, body] of [
    ['src/server/session-state.js', '//other'],
    ['package.json', '{"version":"1.0.0","dependencies":{"pkg":"1.0.0"}}'],
    ['package-lock.json', '{"packages":{"":{},"node_modules/pkg":{}}}'],
    ['src/server/extra.js', '//unknown'],
  ]) {
    const file = path.join(f.dir, name);
    const prior = fs.existsSync(file) && fs.readFileSync(file);
    f.put(name, body);
    const response = await live.apply();
    assert.equal(response.status, 409);
    assert.equal(response.body.code, 'restart_required');
    assert.equal(old, live.current);
    if (prior) f.put(name, prior);
    else fs.unlinkSync(file);
  }
  assert.equal((await live.apply()).body.generation, 2);
});

test('the second read detects a copy still in progress and releases the restart hold', async t => {
  let reads = 0;
  const f = fixture(t, { read: dir => {
    if (++reads === 2) f.put('web/chat-ui.css', ':root{--new:red}');
    return readCandidate(dir);
  } });
  const live = f.make();
  f.update();
  assert.equal((await live.apply()).body.code, 'files_changed');
  assert.equal(live.handleRequest(), 'ok');
  assert.equal(f.holds(), 0);
  assert.equal((await live.apply()).body.generation, 2);
});

test('broken code, factory, page, missing asset and invalid translations preserve the previous generation', async t => {
  const f = fixture(t), live = f.make(), old = live.current;
  t.mock.method(console, 'error', () => {});
  for (const [name, value] of [
    ['src/server/turn-end.js', 'invalid('],
    ['src/server/turn-end.js', 'throw new Error("load")'],
    ['src/server/turn-end.js', 'module.exports = {}'],
    ['web/chat.html', '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="1">{{CHAT_TITLE}}<script>INVALID(</script></body>'],
    ['web/chat-ui.js', '/*'],
    ['web/side-pane.css', null],
    ['web/i18n/en.json', 'null'],
    ['src/i18n/en.json', '{'],
  ]) {
    const file = path.join(f.dir, name);
    const before = fs.readFileSync(file);
    if (value === null) fs.unlinkSync(file);
    else f.put(name, value);
    const response = await live.apply();
    assert.equal(response.status, 422, name);
    assert.equal(response.body.code, 'invalid_candidate');
    assert.equal(old, live.current);
    assert.equal(f.holds(), 0);
    f.put(name, before);
  }
  f.update();
  assert.equal((await live.apply()).body.generation, 2);
});

test('optional translation or metadata trouble at boot preserves the ordinary server but disables live updates', async t => {
  const f = fixture(t);
  t.mock.method(console, 'error', () => {});
  for (const name of ['package-lock.json', 'web/i18n/en.json', 'web/i18n.js']) {
    const file = path.join(f.dir, name);
    const data = fs.readFileSync(file);
    if (name.endsWith('.json')) f.put(name, '{');
    else fs.unlinkSync(file);
    const live = f.make();
    assert.equal(live.status().enabled, false);
    assert.equal(live.handleRequest(), 'ok');
    assert.equal((await live.apply()).body.code, 'restart_required');
    f.put(name, data);
  }
});

test('installed release checks share a read, never publish it and invalidate on apply', async t => {
  let reads = 0;
  const f = fixture(t, { read: dir => { reads++; return readCandidate(dir); } });
  const live = f.make(), first = live.pageBuild();
  f.put('package.json', '{"version":"1.1.0"}');
  f.put('package-lock.json', '{"version":"1.1.0","packages":{"":{"version":"1.1.0"}}}');
  for (const result of await Promise.all([live.inspect(), live.inspect()])) {
    assert.equal(result.generation, 1);
    assert.equal(result.version, '1.0.0');
    assert.deepEqual(result.pending, { action: 'apply', version: '1.1.0' });
  }
  assert.equal(reads, 1);
  assert.equal(f.holds(), 0);
  assert.equal(live.pageBuild(), first);
  assert.equal((await live.apply()).body.changed, true);
  assert.notEqual(live.pageBuild(), first);
  assert.equal((await live.inspect()).pending, null);
  assert.equal(reads, 3); // check, then both independent apply reads
});

test('a rejected same-version change stays actionable without disturbing current requests', async t => {
  const f = fixture(t), live = f.make(), first = live.pageBuild();
  assert.equal((await live.inspect()).pending, null);
  f.put('src/server/session-state.js', '//new host');
  assert.equal((await live.apply()).body.code, 'restart_required');
  assert.deepEqual((await live.inspect()).pending, { action: 'restart', version: '1.0.0' });
  f.put('src/server/session-state.js', '//state');
  f.put('src/server/turn-end.js', 'broken(');
  assert.equal((await live.apply()).body.code, 'invalid_candidate');
  assert.equal((await live.inspect()).pending.action, 'retry');
  assert.equal(live.pageBuild(), first);
  f.update();
  assert.equal((await live.apply()).body.changed, true);
  assert.equal((await live.inspect()).pending, null);
  assert.equal(f.holds(), 0);
});

function windowFixture(t, overrides = {}) {
  const f = fixture(t, overrides);
  const html = (value, api = 1) => '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="' + api +
    '">{{CHAT_TITLE}}<script src="/chat-ui.js"></script><script>void 0</script>' + value + '</body>';
  f.put('web/chat.html', html('first'));
  return { ...f, html, live: f.make() };
}

test('the window can move through several builds without reading the server tree or changing a turn owner', async t => {
  const f = windowFixture(t, { read: () => assert.fail('should not scan the server') });
  const { live } = f;
  const job = {}, start = live.status(), key = live.pageBuild();
  assert.equal(live.startJob(job), 'ok');
  f.put('src/i18n/en.json', '{');
  f.put('package-lock.json', 'incomplete');
  f.put('src/server/turn-end.js', 'syntax error');
  f.put('web/chat.html', f.html('second'));
  f.put('web/chat-ui.js', 'const second = true;');
  f.put('web/i18n/en.json', '{"초기":"window only"}');
  const r = await live.applyWindow();
  assert.equal(r.status, 200);
  assert.equal(r.body.changed, true);
  assert.equal(live.status().generation, start.generation);
  assert.equal(live.status().windowGeneration, 2);
  assert.equal(live.status().build, start.build);
  assert.notEqual(live.pageBuild(), key);
  assert.match(live.windowFor().PAGE, /second/);
  assert.match(live.windowFor(key).PAGE, /first/);
  assert.match(live.windowFor(key).pageAssets.get('/chat-ui.js').body.toString(), /original/);
  assert.equal(i18n.Tin('en', '초기'), 'initial');
  assert.equal((await live.applyWindow()).body.changed, false);
  assert.equal(live.status().windowGeneration, 2);
  for (let n = 3; n <= 11; n++) {
    f.put('web/chat.html', f.html('entry ' + n));
    assert.equal((await live.applyWindow()).body.windowGeneration, n);
    assert.equal(live.finishJob(job), 'ok');
  }
  assert.equal(live.windowFor(key), undefined);
  assert.equal(live.status().generation, 1);
  assert.equal(f.holds(), 0);
});

test('partial publication never erases a pending restart or publishes torn files', async t => {
  const { readWindow } = require('../src/server/window-generations');
  let tear = false;
  const f = windowFixture(t, { readPage: async root => {
    const result = await readWindow(root);
    if (tear) { tear = false; f.put('web/chat-ui.js', '// changed after first read'); }
    return result;
  } });
  const { live } = f;
  const old = live.pageBuild();
  f.put('src/server/session-state.js', '// incompatible host');
  f.put('web/chat.html', f.html('second', 2));
  assert.equal((await live.applyWindow()).body.code, 'window_incompatible');
  assert.equal((await live.apply()).body.pending.action, 'restart');
  assert.equal(live.pageBuild(), old);
  f.put('web/chat.html', f.html('second'));
  assert.equal((await live.apply()).body.pending.action, 'window');
  tear = true;
  assert.equal((await live.applyWindow()).body.code, 'files_changed');
  assert.equal(live.pageBuild(), old);
  assert.equal((await live.applyWindow()).body.pending.action, 'restart');
  assert.equal((await live.inspect()).pending.action, 'restart');
  const second = live.pageBuild();
  assert.notEqual(second, old);
  t.mock.method(console, 'error', () => {});
  f.put('web/chat-ui.js', '(');
  assert.equal((await live.applyWindow()).body.code, 'invalid_candidate');
  assert.equal(live.pageBuild(), second);
  assert.equal(f.holds(), 0);
});

test('once the only changed layer is live, the same version is not offered again', async t => {
  const f = windowFixture(t);
  f.put('web/chat.html', f.html('only window'));
  await f.live.applyWindow();
  assert.equal((await f.live.inspect()).pending, null);
});

test('one turn stays on its owner through re-entry and successive promotions, including a rollback', async t => {
  const f = windowFixture(t), { live } = f;
  const a = {}, b = {};
  assert.equal(live.startJob(a), 'ok');
  const first = live.ownerOf(a);
  f.update();
  const r = await live.apply();
  assert.equal(r.body.draining, 1);
  assert.equal(live.startJob(b), 'new');
  assert.equal(live.startJob(a), 'ok');
  assert.equal(live.ownerOf(a), first);
  assert.equal(live.status().draining, 1);
  const prior = live.pageBuild();
  f.put('src/server/turn-end.js', 'module.exports = { turnEnd: () => { throw Error("fault"); } };');
  f.put('web/i18n/en.json', '{"초기":"bad build"}');
  assert.equal((await live.apply()).body.generation, 3);
  assert.equal(live.status().draining, 2);
  const bad = live.current;
  assert.throws(() => live.handleRequest(), /fault/);
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(live.current, bad);
  assert.equal(live.status().generation, 4);
  assert.equal(live.status().draining, 1);
  assert.equal(live.status().rollback.recovery, false);
  assert.equal(live.startJob({}), 'new');
  assert.equal(live.finishJob(a), 'ok');
  assert.equal(live.finishJob(b), 'new');
  assert.equal(live.pageBuild(), prior);
  assert.equal(i18n.Tin('en', '초기'), 'initial');
  assert.equal((await live.inspect()).pending.action, 'retry');
  live.releaseJob(a);
  live.releaseJob(a);
  assert.equal(live.ownerOf(a), undefined);
  assert.equal(live.status().draining, 0);
  assert.equal(f.holds(), 0);
});

test('a failed standby leaves desktop boot selection alone and a late probe restores it once', async t => {
  t.mock.method(console, 'error', () => {});
  let pass = false, commits = 0, undos = 0;
  const { promise, resolve } = Promise.withResolvers();
  const f = windowFixture(t, { probe: async () => { if (!pass) throw Error('bad response'); } });
  const { live } = f;
  f.update();
  const snapshot = {
    bytes: await readCandidate(f.dir), version: '1.0.0',
    commit() { commits++; },
    rollback() { undos++; resolve(); },
  };
  assert.equal((await live.activateSnapshot(snapshot)).body.code, 'invalid_candidate');
  assert.equal(commits, 0);
  assert.equal(undos, 0);
  assert.equal(live.handleRequest(), 'ok');
  pass = true;
  assert.equal((await live.activateSnapshot(snapshot)).body.changed, true);
  assert.equal(commits, 1);
  assert.equal(live.handleRequest(), 'new');
  pass = false;
  let timer;
  try {
    await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(reject, 5000, Error('no recovery')); })]);
  } finally { clearTimeout(timer); }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.handleRequest(), 'ok');
  assert.equal(undos, 1);
  assert.equal(live.status().applying, false);
  assert.equal(f.holds(), 0);
});

test('desktop boot selection can return to the active snapshot after a deferred host change', async t => {
  const f = fixture(t), live = f.make();
  const bytes = await readCandidate(f.dir);
  let selected = 'original';
  f.put('src/server/session-state.js', '// needs a restart');
  const pending = await live.activateSnapshot({ bytes: await readCandidate(f.dir), version: '1.0.0',
    commit: () => { selected = 'pending'; } });
  assert.equal(pending.body.pending.action, 'restart');
  assert.equal(selected, 'pending');
  const original = await live.activateSnapshot({ bytes, version: '1.0.0', commit: () => { selected = 'original'; } });
  assert.equal(original.body.changed, false);
  assert.equal((await live.inspect()).pending, null);
  assert.equal(selected, 'original');
});

test('an incomplete standby cannot remove a service or a method used by host callbacks', async t => {
  t.mock.method(console, 'error', () => {});
  let missing;
  const f = windowFixture(t, {
    buildGeneration(load, assets) {
      const { turnEnd } = load('./turn-end');
      const act = () => turnEnd({}, true);
      const services = { queue: { pump: act }, settings: { defaultCwd: act }, prompts: { fmtTurn: act },
        reports: { claudeUsage: act }, agentRoutes: { match: act }, clusterRoutes: { matchWorker: act } };
      if (missing === 'pump') delete services.queue.pump;
      else if (missing) delete services[missing];
      return { assets, handleRequest: act, startJob: act, finishJob: act, handleLine: act, ...services };
    },
  });
  f.update();
  for (missing of ['queue', 'settings', 'prompts', 'reports', 'agentRoutes', 'clusterRoutes', 'pump']) {
    assert.equal((await f.live.apply()).status, 422, missing);
    assert.equal(f.live.current.queue.pump(), 'ok');
  }
  missing = null;
  assert.equal((await f.live.apply()).body.changed, true);
  assert.equal(f.live.current.queue.pump(), 'new');
});

test('server activation cannot bypass the window contract and declared asset set', async t => {
  const f = windowFixture(t);
  f.update();
  for (const html of [f.html('too new', 2), f.html('missing').replace('chat-ui.js', 'another-bundle.js')]) {
    f.put('web/chat.html', html);
    assert.equal((await f.live.apply()).body.code, 'window_incompatible');
    assert.equal((await f.live.applyWindow()).body.code, 'window_incompatible');
    assert.equal(f.live.handleRequest(), 'ok');
    assert.equal(f.live.status().generation, 1);
  }
});

test('a failure during a window read aborts publication and releases both holds', async t => {
  const { readWindow } = require('../src/server/window-generations');
  const f = windowFixture(t, { readPage: async dir => {
    assert.throws(() => f.live.handleRequest(), /fail/);
    return readWindow(dir);
  } });
  f.put('src/server/turn-end.js', 'module.exports = { turnEnd: () => { throw Error("fail"); } };');
  assert.equal((await f.live.apply()).body.changed, true);
  f.put('web/chat.html', f.html('unpublished'));
  const result = await f.live.applyWindow();
  assert.equal(result.body.code, 'busy');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.live.handleRequest(), 'ok');
  assert.match(f.live.windowFor().PAGE, /first/);
  assert.equal(f.holds(), 0);
});

test('a desktop supervisor can undo boot selection after a job reports a program defect', async t => {
  const f = windowFixture(t);
  const first = {};
  f.live.startJob(first);
  f.update();
  let selected = 'old', undos = 0;
  const result = await f.live.activateSnapshot({
    bytes: await readCandidate(f.dir), version: '1.0.0', commit() { selected = 'new'; },
    rollback() { selected = 'old'; undos++; },
  });
  const second = {};
  assert.equal(result.body.changed, true);
  assert.equal(f.live.startJob(second), 'new');
  f.live.onJobFault(first, Error('stale'));
  assert.equal(selected, 'new');
  f.live.onJobFault(second, Error('runner'));
  f.live.onJobFault(second, Error('duplicate'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(selected, 'old');
  assert.equal(undos, 1);
  assert.equal(f.live.status().rollback.recovery, false);
  assert.deepEqual((await f.live.inspect()).pending, { action: 'retry', version: '1.0.0' });
  assert.equal(f.live.handleRequest(), 'ok');
  assert.equal(f.live.finishJob(second), 'new');
  assert.equal(f.live.finishJob(first), 'ok');
});

test('a supervised update can publish a verified compatible page while postponing the host', async t => {
  const f = windowFixture(t);
  const key = f.live.pageBuild();
  f.put('web/chat.html', f.html('desktop'));
  f.put('src/server/session-state.js', '/* boot only */');
  const res = await f.live.activateSnapshot({
    bytes: await readCandidate(f.dir), version: '1.0.0', commit() {}, rollback() {},
  });
  assert.equal(res.body.changed, false);
  assert.equal(res.body.pending.action, 'restart');
  assert.match(f.live.windowFor().PAGE, /desktop/);
  assert.match(f.live.windowFor(key).PAGE, /first/);
  assert.equal(f.live.status().generation, 1);
});

test('a late failure cannot undo a newer desktop boot selection awaiting restart', async t => {
  const { live, dir, update, put } = windowFixture(t);
  let selected = 'original', undos = 0;
  update();
  const first = await live.activateSnapshot({
    bytes: await readCandidate(dir), version: '1.0.0',
    commit() { selected = 'first'; }, rollback() { selected = 'original'; undos++; },
  });
  assert.equal(first.body.changed, true);
  assert.equal(selected, 'first');
  const job = {};
  assert.equal(live.startJob(job), 'new');
  put('src/server/session-state.js', '// next host');
  put('package.json', '{"version":"1.1.0"}');
  put('package-lock.json', '{"version":"1.1.0","packages":{"":{"version":"1.1.0"}}}');
  const next = await live.activateSnapshot({
    bytes: await readCandidate(dir), version: '1.1.0',
    commit() { selected = 'next'; }, rollback() { undos++; },
  });
  const pending = { action: 'restart', version: '1.1.0' };
  assert.deepEqual(next.body.pending, pending);
  assert.deepEqual((await live.inspect()).pending, pending);
  live.onJobFault(job);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(undos, 0);
  assert.equal(selected, 'next');
  assert.deepEqual((await live.inspect()).pending, pending);
  assert.equal(live.handleRequest(), 'ok');
  assert.equal(live.finishJob(job), 'new');
});

test('boot assets, non-chat pages and helpers never silently become part of the active release', async t => {
  for (const name of ['web/versions.html', 'hooks/approval-mcp.js', 'chrome-extension/panel.css',
    'chrome-extension/panel.html', 'chrome-extension/icon16.png', 'bin/server.js']) {
    const f = windowFixture(t);
    f.put(name, 'changed');
    const result = await f.live.apply();
    assert.equal(result.status, 409, name);
    assert.equal(result.body.pending.action, 'restart', name);
    assert.equal((await f.live.inspect()).pending.action, 'restart', name);
    assert.equal(f.live.status().generation, 1);
  }
});

test('reordered downloads describe one build and cannot hide mismatched package versions', async t => {
  const f = windowFixture(t);
  const reversed = new Map([...(await readCandidate(f.dir))].reverse());
  const apply = () => f.live.activateSnapshot({
    bytes: reversed, version: '1.0.0', commit() { assert.fail('not a new version'); },
  });
  assert.equal((await apply()).body.changed, false);
  t.mock.method(console, 'error', () => {});
  reversed.set('package-lock.json', Buffer.from('{"version":"wrong"}'));
  assert.equal((await apply()).body.code, 'invalid_candidate');
  assert.equal(f.live.status().generation, 1);
});

test('a late UI failure rolls back just the page and cannot revert its application server', async t => {
  const { promise, resolve } = Promise.withResolvers();
  let broken = false, probes = 0;
  const f = windowFixture(t, { probe: async () => {
    probes++;
    if (broken) { resolve(); throw Error('window failure'); }
  } });
  const live = f.live;
  f.update();
  assert.equal((await live.apply()).body.changed, true);
  const initial = live.pageBuild(), job = {};
  assert.equal(live.startJob(job), 'new');
  f.put('web/chat.html', f.html('bad only after publication'));
  assert.equal((await live.applyWindow()).body.changed, true);
  assert.notEqual(live.pageBuild(), initial);
  broken = true;
  let timeout;
  try {
    await Promise.race([promise, new Promise((_, reject) => { timeout = setTimeout(reject, 5000, Error('missing UI probe')); })]);
  } finally { clearTimeout(timeout); }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes, 3);
  assert.equal(live.pageBuild(), initial);
  assert.equal(live.status().generation, 2);
  assert.equal(live.status().rollback.window, true);
  assert.equal(live.finishJob(job), 'new');
  assert.equal(live.handleRequest(), 'new');
});

test('a linked program directory cannot change what the full update reads', async t => {
  const f = windowFixture(t);
  const temp = path.join(f.dir, 'elsewhere');
  const linked = path.join(f.dir, 'web');
  fs.renameSync(linked, temp);
  fs.symlinkSync(temp, linked, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await assert.rejects(() => readCandidate(f.dir), /Invalid program directory/);
    assert.equal(f.live.status().generation, 1);
  } finally { fs.unlinkSync(linked); }
});

test('a legacy supervisor without rollback only schedules the next boot, even for a hot change', async t => {
  const f = windowFixture(t);
  const job = {}, before = f.live.pageBuild();
  assert.equal(f.live.startJob(job), 'ok');
  f.update();
  f.put('web/chat.html', f.html('legacy change'));
  let commits = 0;
  const res = await f.live.activateSnapshot({
    bytes: await readCandidate(f.dir), version: '1.0.0', commit() { commits++; },
  });
  assert.equal(commits, 1);
  assert.equal(res.body.changed, false);
  assert.equal(res.body.pending.action, 'restart');
  assert.equal(f.live.status().generation, 1);
  assert.equal(f.live.pageBuild(), before);
  assert.equal(f.live.handleRequest(), 'ok');
  assert.equal(f.live.finishJob(job), 'ok');
});

test('unsupported window features stay out of the running server until a compatible boot', async t => {
  const f = windowFixture(t);
  const before = f.live.pageBuild();
  f.put('web/chat.html', f.html('later').replace('<body ', '<body data-acc-requires="isolation" '));
  assert.equal((await f.live.applyWindow()).body.code, 'window_incompatible');
  assert.equal((await f.live.apply()).body.code, 'window_incompatible');
  f.put('src/server/session-state.js', '/* newer host */');
  let commits = 0;
  const res = await f.live.activateSnapshot({
    bytes: await readCandidate(f.dir), version: '1.0.0', commit() { commits++; }, rollback() {},
  });
  assert.equal(commits, 1);
  assert.equal(res.body.pending.action, 'restart');
  assert.equal(f.live.pageBuild(), before);
  assert.match(f.live.windowFor().PAGE, /first/);
});
