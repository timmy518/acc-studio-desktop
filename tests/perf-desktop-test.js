'use strict';
// Exercise the real supervisor and worker with inert entry points and no listener.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { engineCache } = require('../desktop/engine-cache');
const { forEachLimit } = require('../desktop/web-release');

test('stop scheduling on error and drain outstanding writes before cleanup', async () => {
  const seen = [];
  await assert.rejects(forEachLimit([1, 2, 3, 4], 2, async n => {
    seen.push(n);
    if (n === 2) throw Error('failed');
    await new Promise(resolve => setImmediate(resolve));
    seen.push('done');
  }), /failed/);
  assert.deepEqual(seen, [1, 2, 'done']);
});

test('one worker verification, failed trial rollback and fallback isolation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-perf-desktop-'));
  t.after(() => {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('acc-perf-desktop-') && !fs.lstatSync(dir).isSymbolicLink());
    fs.rmSync(dir, { recursive: true, maxRetries: 5 });
  });
  const root = path.join(dir, 'profile'), app = path.join(dir, 'app');
  function entry() {
    const fs = require('node:fs'), path = require('node:path');
    const root = path.dirname(process.env.AGENTS_HANDOFF_DIR);
    fs.writeFileSync(path.join(root, 'boot.json'), JSON.stringify({ cwd: process.cwd(), pid: process.pid }));
    require('node:diagnostics_channel').channel('acc-studio.server.ready').publish({});
    fs.writeFileSync(path.join(root, 'stop.json'), JSON.stringify({
      pid: process.ppid, serverPid: process.pid, expires: Date.now() + 60000
    }));
  }
  function files(version, code = '(' + entry + ')()') {
    const pkg = { name: 'acc-studio', version, engines: { node: '>=24' } };
    return new Map(Object.entries({
      'package.json': JSON.stringify(pkg),
      'package-lock.json': JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { '': pkg } }),
      'bin/server.js': code, 'src/server/live-view.js': '', 'web/read-probe.dat': version,
    }).map(([k, v]) => [k, Buffer.from(v)]));
  }
  fs.mkdirSync(root);
  for (const [name, bytes] of files('1.0.0')) {
    fs.mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
    fs.writeFileSync(path.join(app, name), bytes);
  }
  for (const file of ['desktop/engine.js', 'desktop/engine-cache.js', 'desktop/engine-updates.js',
    'desktop/web-release.js', 'src/server/launch-guard.js']) {
    const dest = path.join(app, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', file), dest);
  }
  const check = path.join(dir, 'probe.cjs'), trace = path.join(dir, 'reads');
  function probe() {
    const fs = require('node:fs'), read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (String(file).endsWith('read-probe.dat'))
        fs.appendFileSync(require('node:path').join(__dirname, 'reads'), process.pid + '\n');
      return read.call(this, file, ...args);
    };
    globalThis.fetch = () => { throw Error('unexpected request'); };
  }
  fs.writeFileSync(check, '(' + probe + ')()');
  const cache = engineCache(root, app);
  const install = async (version, code) => {
    const staged = await cache.stage(files(version, code), { version, sha: version[0].repeat(40) }, cache.select());
    staged.commit();
    staged.close();
    return staged;
  };
  const boot = () => {
    fs.writeFileSync(trace, '');
    execFileSync(process.execPath, ['--require', check, path.join(app, 'desktop/engine.js'), '4321', '0', 'ko'], {
      cwd: app, windowsHide: true, timeout: 30000,
      env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', ACC_DESKTOP_ROOT: root, ACC_DESKTOP_UPDATES: '0' },
    });
    assert.ok(!fs.existsSync(path.join(root, 'runtime.json')));
    return JSON.parse(fs.readFileSync(path.join(root, 'boot.json')));
  };
  assert.equal(boot().cwd, app);
  const pointer = path.join(root, 'engine-choice.json');
  fs.writeFileSync(pointer, JSON.stringify({ selected: { id: null }, trial: true }));
  assert.equal(boot().cwd, app);
  assert.equal(cache.state().trial, true);
  fs.unlinkSync(pointer);
  const first = await install('2.0.0');
  const run = boot();
  assert.equal(run.cwd, first.dir);
  assert.equal(fs.readFileSync(trace, 'utf8').trim(), String(run.pid));
  assert.equal(cache.state().trial, false);
  for (const [version, code] of [['3.0.0', 'throw Error("broken");'], ['4.0.0', '// silent exit']]) {
    const failed = await install(version, code);
    assert.equal(boot().cwd, first.dir);
    assert.equal(cache.state().failed, failed.ref.sha);
    assert.equal(cache.state().selected.id, first.ref.id);
  }
  const altered = await install('5.0.0');
  fs.appendFileSync(path.join(altered.dir, 'web/read-probe.dat'), '!');
  assert.equal(boot().cwd, first.dir);
  assert.equal(cache.state().trial, true);
  assert.equal(cache.state().selected.id, altered.ref.id);
});
