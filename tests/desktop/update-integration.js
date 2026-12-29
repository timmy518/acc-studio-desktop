'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { profile } = require('./fixtures');
const { writeJson } = require('../../desktop/engine-cache');
const root = path.resolve(__dirname, '../..');

async function until(fn) {
  let result;
  for (let i = 0; i < 200; i++) {
    try { result = await fn(); if (result) return result; } catch {}
    await delay(150);
  }
  throw Error('Timed out waiting for the desktop release worker');
}

test('isolated worker installs official-format web releases while the desktop binary stays put', { timeout: 220000 }, async t => {
  const f = await profile();
  const feed = path.join(f.profile, 'release-files');
  const { runtimeFiles } = require('../../desktop/runtime-files');
  const files = runtimeFiles(root);
  for (const name of files) {
    const to = path.join(feed, name);
    fs.mkdirSync(path.dirname(to),{recursive:true});
    // Match the canonical text GitHub serves even on a CRLF checkout.
    const bytes = fs.readFileSync(path.join(root,name));
    fs.writeFileSync(to, name.startsWith('web/vendor/') || bytes.includes(0)
      ? bytes : bytes.toString('utf8').replaceAll('\r\n','\n'));
  }
  // This override belongs only to the fixture. Nothing in the app accepts
  // another feed, a URL, local code, or a development configuration.
  function publish(version, mode) {
    for (const name of ['package.json','package-lock.json']) {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, name)));
      pkg.version = version;
      if (pkg.packages) pkg.packages[''].version = version;
      fs.writeFileSync(path.join(feed, name), JSON.stringify(pkg));
    }
    if (mode === 'hot') fs.appendFileSync(path.join(feed, 'web/chat.html'), '\n<!-- desktop-release-test -->');
    if (mode === 'restart') fs.appendFileSync(path.join(feed, 'src/server/live-view.js'), '\n// new server host\n');
    if (mode === 'broken') fs.writeFileSync(path.join(feed, 'bin/server.js'), "throw Error('simulated launch failure');");
    if (mode === 'silent') fs.writeFileSync(path.join(feed, 'bin/server.js'), "// exited without listening");
    writeJson(path.join(f.root, 'test-release.json'), { version, sha:crypto.randomBytes(20).toString('hex'), files });
  }
  const host = process.env.ACC_UPDATE_TEST_SERVER || root;
  const exe = process.env.ACC_UPDATE_TEST_SERVER ? path.join(host, 'node.exe') : process.execPath;
  const env = { ...f.env, ACC_DESKTOP_UPDATES:'1' };
  delete env.AGENTCHAT_RELEASE_CHECK;
  const start = () => spawn(exe, ['--require', require.resolve('./release-fixture.cjs'),
    path.join(host,'desktop/engine.js'), String(f.port), '0', 'en'],
    { cwd:host,env,windowsHide:true,stdio:['ignore','ignore','inherit'] });
  let child = start();
  async function stop() {
    await f.stop();
    if (child.exitCode == null) await new Promise(resolve => child.once('exit',resolve));
    assert.equal(child.exitCode,0);
  }
  t.after(async () => {
    if (child.exitCode == null) await stop();
    f.clean();
  });
  const initial = await f.ready();
  const waitFor = async (worker, expected) => {
    let observed = 'no status';
    try {
      return await until(() => {
        const r = f.read('engine-update');
        if (r.pid !== worker.pid) { observed = 'previous worker'; return false; }
        observed = r.state;
        return r.state === expected && r;
      });
    } catch (error) {
      error.message += ' (expected ' + expected + ', observed ' + observed + ')';
      throw error;
    }
  };
  const checkNow = worker => writeJson(path.join(f.root,'engine-request.json'),{
    action:'check', at:Date.now(), nonce:crypto.randomUUID(), pid:worker.pid,
  });
  await waitFor(initial,'current');
  fs.writeFileSync(path.join(f.root,'projects/default/kept.txt'),'user project');
  publish('2.0.1','hot');
  checkNow(initial);
  await waitFor(initial,'applied');
  const hot = await f.ready();
  assert.equal(hot.version,'2.0.1');
  assert.equal(hot.pid,initial.pid);
  const response = await fetch('http://127.0.0.1:' + f.port + '/');
  assert.match(await response.text(),/desktop-release-test/);
  assert.equal((await (await f.request('reload?check=1')).json()).pending,null);
  publish('2.0.2','restart');
  checkNow(initial);
  await waitFor(initial,'restart');
  assert.equal((await f.ready()).version,'2.0.1');
  assert.equal((await (await f.request('reload?check=1')).json()).pending.version,'2.0.2');
  assert.equal((await f.request('restart', {}, 90000)).status,200);
  const next = await f.ready(initial.pid);
  assert.equal(next.version, '2.0.2');
  await waitFor(next,'current');
  assert.equal(f.read('engine-choice').trial,false);
  assert.equal((await (await f.request('meta')).json()).defaultCwd, path.join(f.root,'projects/default'));
  // Fail after the candidate was staged, health checked, selected and
  // exposed to real requests. Recovery must restore the running engine,
  // the next boot and the updater's status without replaying the request.
  const handler = path.join(feed, 'src/server/window-status.js');
  const healthy = fs.readFileSync(handler, 'utf8');
  const faulty = healthy.replace('function approvals(req, res) {', '$& throw new TypeError("test approval fault");');
  assert.notEqual(faulty, healthy);
  fs.writeFileSync(handler, faulty);
  publish('2.0.3','live-fault');
  checkNow(next);
  await waitFor(next,'applied');
  assert.equal((await f.ready()).version, '2.0.3');
  assert.equal(f.read('engine-choice').selected.version, '2.0.3');
  assert.equal((await f.request('approval/list')).status, 500);
  await waitFor(next,'rollback');
  const restored = await f.ready();
  assert.equal(restored.pid, next.pid);
  assert.equal(restored.version, '2.0.2');
  assert.equal(restored.rollback.recovery, false);
  assert.equal(restored.managed, true);
  assert.equal((await f.request('approval/list')).status, 200);
  assert.equal(f.read('engine-choice').selected.version,'2.0.2');
  assert.equal(f.read('engine-choice').failed,f.read('test-release').sha);
  assert.equal((await f.request('reload/window',{})).status,409);
  fs.writeFileSync(handler, healthy);
  publish('2.0.4','broken');
  checkNow(next);
  await waitFor(next,'restart');
  await stop();
  child = start();
  const recovered = await f.ready();
  assert.equal(recovered.version,'2.0.2');
  await waitFor(recovered,'rollback');
  assert.equal(f.read('engine-choice').failed,f.read('test-release').sha);
  publish('2.0.5','silent');
  checkNow(recovered);
  await waitFor(recovered,'restart');
  await stop();
  child = start();
  const silent = await f.ready();
  assert.equal(silent.version,'2.0.2');
  await waitFor(silent,'rollback');
  assert.equal(f.read('engine-choice').failed,f.read('test-release').sha);
  assert.equal(fs.readFileSync(path.join(f.root,'projects/default/kept.txt'),'utf8'),'user project');
  assert.equal(require(path.join(host,'package.json')).version, initial.version);
  await stop();
});
