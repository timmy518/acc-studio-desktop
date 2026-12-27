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
  put('web/chat.html', '{{CHAT_TITLE}} <script>void 0</script>');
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
  f.put('web/chat.html', '{{CHAT_TITLE}} <script>const next = true</script>');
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
  const next = { version: '1.0.1', bytes: await readCandidate(source.dir), commit: () => commits++ };
  assert.equal((await live.apply(next)).body.changed, false); // ordinary HTTP apply ignores arguments
  assert.equal(commits, 0);
  assert.equal((await live.activateSnapshot(next)).body.changed, true);
  assert.equal(commits, 1);
  assert.equal(live.status().version, '1.0.1');
  assert.equal(live.finishJob(original), 'ok');
  assert.equal(live.startJob({}), 'new');
  assert.equal((await live.inspect()).pending, null);
  assert.equal((await live.apply()).body.code, 'managed');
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
  source.put('web/chat.html', '{{CHAT_TITLE}} <script>!!!</script>');
  assert.equal((await run()).status, 422);
  assert.equal(commits, 0);
  source.put('web/chat.html', '{{CHAT_TITLE}} <script>void 0</script>');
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
    ['web/chat.html', '{{CHAT_TITLE}}<script>INVALID(</script>'],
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
