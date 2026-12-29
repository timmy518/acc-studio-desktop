'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const { createHostImage } = require('../src/server/host-image');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-pinned-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function put(file, value) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), value);
  }
  put('src/server/live-view.js', 'module.exports = () => require("../studio/delayed");');
  put('src/studio/delayed.js', 'module.exports = "original";');
  put('src/studio/worker.js', 'console.log("original worker");');
  put('node_modules/tiny/index.js', 'module.exports = 42;');
  put('web/chat.html', 'old');
  put('hooks/agentchat-mcp.js', 'console.log("original helper");');
  put('option-a.local.json', '{}');
  put('handoff/settings.json', '{}');
  put('package.json', '{"version":"1.0.0"}');
  return { root, put };
}

test('late imports, spawned workers and helpers use private boot files while dependencies stay shared', t => {
  const { root, put } = fixture(t);
  const first = createHostImage(root);
  t.after(first.close);
  const load = createRequire(path.join(first.root, 'src/server/live-view.js'));
  const delayed = load('./live-view');
  put('src/studio/delayed.js', 'module.exports = "replacement";');
  put('src/studio/worker.js', 'console.log("new worker");');
  put('hooks/agentchat-mcp.js', 'throw Error("incomplete update");');
  put('web/chat.html', 'new');
  assert.equal(delayed(), 'original');
  assert.equal(load('tiny'), 42);
  const run = name => execFileSync(process.execPath, [path.join(first.root, name)],
    { windowsHide: true, encoding: 'utf8' }).trim();
  assert.equal(run('src/studio/worker.js'), 'original worker');
  assert.equal(run('hooks/agentchat-mcp.js'), 'original helper');
  assert.equal(fs.readFileSync(path.join(first.root, 'web/chat.html'), 'utf8'), 'old');
  for (const name of ['node_modules', 'option-a.local.json', 'handoff']) {
    assert.equal(fs.existsSync(path.join(first.root, name)), false);
  }
  const second = createHostImage(root);
  t.after(second.close);
  assert.notEqual(second.root, first.root);
  first.close();
  first.close();
  assert.equal(fs.existsSync(first.root), false);
  assert.equal(fs.existsSync(second.root), true);
  assert.equal(require(path.join(second.root, 'src/server/live-view.js'))(), 'replacement');
  assert.equal(fs.readFileSync(path.join(root, 'web/chat.html'), 'utf8'), 'new');
});

test('an interrupted boot copy cannot leave a partial runtime or remove a previous one', t => {
  const { root } = fixture(t);
  fs.mkdirSync(path.join(root, '.acc-host-other'));
  const copy = fs.copyFileSync;
  t.mock.method(fs, 'copyFileSync', (src, ...args) => {
    if (src.endsWith('chat.html')) throw Error('no room');
    copy(src, ...args);
  });
  assert.throws(() => createHostImage(root), /no room/);
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('.acc-host-')), ['.acc-host-other']);
});

test('the bundled desktop slot remains byte-for-byte untouched', t => {
  const { root } = fixture(t);
  const env = { ...process.env, ACC_DESKTOP_UPDATES: '1', ACC_DESKTOP_LANG: 'ko' };
  const launch = 'const {bootRoot}=require(process.argv[1]);console.log(bootRoot(process.argv[2]));';
  const cwd = execFileSync(process.execPath, ['-e', launch, require.resolve('../src/server/host-image'), root],
    { windowsHide: true, encoding: 'utf8', env }).trim();
  assert.equal(cwd, root);
  assert.equal(fs.readdirSync(root).some(name => name.startsWith('.acc-host-')), false);
});

test('reclamation after abrupt exit keeps both live images and unexpectedly modified files', async t => {
  const { root } = fixture(t);
  const { reclaim } = require('../src/server/host-image');
  const active = createHostImage(root);
  t.after(active.close);
  const child = [
    'const { createHostImage } = require(process.argv[1]);',
    'const copy = () => createHostImage(process.argv[2]).root;',
    'console.log(JSON.stringify([process.pid, copy(), copy()]));',
  ].join('\n');
  const [pid, unchanged, edited] = JSON.parse(execFileSync(process.execPath, [
    '-e', child, require.resolve('../src/server/host-image'), root,
  ], { windowsHide: true, encoding: 'utf8' }));
  const page = path.join(edited, 'web/chat.html');
  fs.writeFileSync(page, 'preserve');

  // The OS can give the exited child's PID to a different process before
  // reclamation. Control only this PID and probe the real live owner as usual.
  const kill = process.kill;
  let status = 'reused';
  const probe = t.mock.method(process, 'kill', (id, signal) => {
    if (signal !== 0) throw Error('Expected an existence check');
    if (id !== pid) return kill.call(process, id, 0);
    if (status === 'reused') return true;
    throw Object.assign(Error(status), { code: status });
  });
  function check(keep) {
    assert.equal(fs.existsSync(unchanged), keep);
    assert.equal(fs.existsSync(active.root), true);
    assert.equal(fs.readFileSync(page, 'utf8'), 'preserve');
  }
  reclaim(root);
  check(true);
  status = 'EPERM';
  reclaim(root);
  check(true);

  status = 'ESRCH';
  const busy = t.mock.method(fs, 'rmSync', () => {
    throw Object.assign(Error('File in use'), { code: 'EBUSY' });
  });
  reclaim(root);
  busy.mock.restore();
  assert.deepEqual(busy.mock.calls.map(call => call.arguments[0]), [unchanged]);
  check(true);

  // A Windows scanner can briefly keep a handle open after the child exits.
  for (let i = 0; i < 10 && fs.existsSync(unchanged); i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, 50));
    reclaim(root);
  }
  check(false);
  assert.ok(probe.mock.calls.some(call => call.arguments[0] === pid));
  assert.ok(probe.mock.calls.every(call => call.arguments[1] === 0));
});

test('pinned code still discovers installed tools and the local project seed without copying them', t => {
  const { root, put } = fixture(t);
  for (const name of ['src/studio/ops/studio-bins.js', 'src/projects/local-seed.js']) {
    put(name, fs.readFileSync(path.resolve(__dirname, '..', name)));
  }
  const tool = 'backup-fixture' + (process.platform === 'win32' ? '.exe' : '');
  put('tools/bin/' + tool, 'placeholder');
  put('projects.local.json', JSON.stringify({ seed: [{ id: 'local', paths: [] }] }));
  const image = createHostImage(root);
  t.after(image.close);
  const { installDefaults } = require('../src/server/host-image');
  const overrides = { AGENTCHAT_TOOLS_DIR: 'custom', AGENTCHAT_PROJECTS_SEED: 'seed.json' };
  const env = { ...overrides };
  installDefaults(root, image.root, env);
  assert.deepEqual(env, overrides);
  const plain = {};
  installDefaults(root, root, plain);
  assert.deepEqual(plain, {});
  installDefaults(root, image.root, plain);
  const script = [
    "const {findBin} = require('./src/studio/ops/studio-bins');",
    "const {readLocalSeed} = require('./src/projects/local-seed');",
    "console.log(JSON.stringify([findBin('backup-fixture'), readLocalSeed().seed[0].id]));",
  ].join('\n');
  const result = execFileSync(process.execPath, ['-e', script], {
    cwd: image.root, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...plain },
  });
  assert.deepEqual(JSON.parse(result), [path.join(root, 'tools/bin', tool), 'local']);
  for (const input of ['tools', 'projects.local.json']) assert.ok(!fs.existsSync(path.join(image.root, input)));
});
