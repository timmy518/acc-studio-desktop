'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const crypto = require('node:crypto');
const { runtimeFiles } = require('../../desktop/runtime-files');
const { newer, github, manifest, fileName, download } = require('../../desktop/web-release');
const { engineCache, writeJson, readJson } = require('../../desktop/engine-cache');
const { updates } = require('../../desktop/engine-updates');
const { createLiveReload } = require('../../src/server/live-reload');
const bundled = path.resolve(__dirname, '../..');
const sha = '2'.repeat(40), other = '1'.repeat(40);
const offer = { id: 42, version: '2.0.0', sha };
const files = runtimeFiles(bundled);
const originals = new Map(files.map(key => [key, fs.readFileSync(path.join(bundled, key))]));
test('local release and installer share a single list of runtime modules', () => {
  assert.equal(new Set(files).size,files.length);
  for (const name of require('../../scripts/shared-engine.json').filter(key => key.startsWith('src/')))
    assert.ok(originals.has(name), name);
  assert.ok(originals.has('src/versions/version-git.js'));
  assert.ok(!files.some(name => name.startsWith('desktop/') || name.startsWith('tests/')));
});
function target(v = offer.version) {
  const result = new Map(originals);
  for (const name of ['package.json', 'package-lock.json']) {
    const pkg = JSON.parse(result.get(name));
    pkg.version = v;
    if (pkg.packages) pkg.packages[''].version = v;
    result.set(name, Buffer.from(JSON.stringify(pkg)));
  }
  result.set('web/chat.html', Buffer.concat([originals.get('web/chat.html'), Buffer.from('<!-- new window -->')]));
  return result;
}
function tree(map) {
  return { sha, truncated: false, tree: [...map].map(([name, b]) =>
    ({ type: 'blob', mode: '100644', path: name, size: b.length,
      sha: crypto.createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex') })) };
}
function mock(data = target()) {
  return { latest: async () => offer, tree: async () => tree(data), file: async (id, name) => data.get(name) };
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'acc-server-cache-'));
  const cache = engineCache(root, bundled);
  t.after(() => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith('acc-server-cache-') && !fs.lstatSync(root).isSymbolicLink());
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const live = createLiveReload({ APP_ROOT: bundled, holdWork: () => () => {}, isRestarting: () => false,
    buildGeneration: (_, assets) => ({ assets }) });
  const data = target(), source = mock(data);
  const instance = { root, cache, running: cache.select(), live, source };
  return { ...instance, data, controller: updates(instance),
    prefs: automatic => writeJson(path.join(root, 'engine-preferences.json'), { automatic }),
    command: (action, seen) => writeJson(path.join(root, 'engine-request.json'),
      { ...seen, pid: process.pid, at: Date.now(), nonce: crypto.randomUUID(), action }) };
}
test('only newer three-part releases, not labels, previews, drafts or same-named branches', async () => {
  assert.ok(newer('1.10.1','1.9.99'));
  for (const s of ['1.9.18','0.9.19','v2.0.0','2.0.0-alpha','1.010.1','2.0.1+meta','2.0.0\n'])
    assert.equal(newer(s,'1.9.18'),false);
  const release = { tag_name: 'v2.0.0', id: offer.id, draft: false, prerelease: false };
  const mockRelease = r => github(async (url, init) => {
    assert.equal(init.redirect, 'error');
    assert.match(url,/^https:\/\/api\.github\.com\/repos\/timmy518\/acc-studio\//);
    if (url.endsWith('latest')) return Response.json(r);
    if (url.endsWith('/git/ref/tags/v2.0.0')) return Response.json({ ref: 'refs/tags/v2.0.0', object: { type:'tag',sha:other } });
    assert.ok(url.endsWith('/git/tags/' + other));
    return Response.json({ object:{ type:'commit',sha } });
  }).latest('1.9.18');
  assert.deepEqual(await mockRelease(release), offer);
  for (const bad of [{ prerelease:true }, { draft:true }, { tag_name:'v2.0.1-beta' }, { tag_name:'refs/heads/bad' }])
    assert.equal(await mockRelease({ ...release, ...bad }), null);
  assert.equal(await github(async () => new Response('',{ status:404 })).latest('1.9.18'), null);
  await assert.rejects(github(async () => new Response('',{ status:429 })).latest('1.9.18'),
    e => e.retryAfter > Date.now());
});
test('the allowlist excludes installer, data, links, unsafe names and truncated or ambiguous Git trees', () => {
  const data = tree(target());
  data.tree.push({ path: 'desktop/engine.js', type:'blob',mode:'100644',sha,size:21 });
  assert.equal(manifest(data).size, originals.size);
  for (const key of ['../src/bad', 'web/../server', 'web/aux.txt', 'src/a:b', 'web/file.', 'bin/lpt1',
    'hooks/Test.ps1','src/.git/config','src/node_modules/x','src/a.local.js','/bin/x','src/a\\b'])
    assert.throws(() => fileName(key),key);
  for (const row of [{ mode:'120000' },{type:'commit'}, {path:'web/CHAT.HTML'}, {size:-1}, {sha:'no'}]) {
    assert.throws(() => manifest({ ...data, tree:[...data.tree,{path:'web/new',mode:'100644',type:'blob',size:1,sha,...row}] }));
  }
  assert.throws(() => manifest({ ...data, truncated:true }));
});
test('an automatic update publishes one verified snapshot without replacing installer files or the running host', async t => {
  const f = fixture(t);
  let n = 0;
  f.source.latest = async () => { ++n; return offer; };
  const [result, same] = await Promise.all([f.controller.tick(), f.controller.tick()]);
  assert.equal(result.state, 'applied');
  assert.deepEqual(same,result);
  assert.equal(n,2);
  assert.equal(f.live.status().version, offer.version);
  assert.equal((await f.live.inspect()).pending, null);
  const boot = f.cache.select();
  assert.equal(boot.version,offer.version);
  assert.notEqual(boot.dir,bundled);
  assert.equal(f.cache.state().trial,true);
  f.cache.healthy(boot.ref);
  assert.equal(f.cache.state().trial,false);
  assert.deepEqual(fs.readFileSync(path.join(bundled, 'web/chat.html')), originals.get('web/chat.html'));
  assert.ok(!fs.existsSync(path.join(boot.dir,'desktop')));
  assert.equal((await f.controller.tick()).state,'applied');
  assert.equal(n,2);
});
test('launcher and hook changes wait for restart, and the last proven cold boot survives two hot releases', async t => {
  const f = fixture(t);
  f.data.set('hooks/agentchat-mcp.js',Buffer.from('// changed'));
  assert.equal((await f.controller.tick()).state,'restart');
  assert.equal(f.live.status().version, f.cache.base.version);
  assert.equal((await f.live.inspect()).pending.action,'restart');
  const a = f.cache.select();
  f.cache.healthy(a.ref);
  for (const version of ['2.1.0','2.2.0']) {
    const stage = await f.cache.stage(target(version),{sha:other, version},a);
    stage.commit(); stage.close();
  }
  const b = f.cache.select();
  assert.equal(b.version, '2.2.0');
  f.cache.reject(b.ref);
  assert.equal(f.cache.select().version,'2.0.0');
  assert.equal(f.cache.state().failed,other);
  fs.appendFileSync(path.join(a.dir,'web/chat.html'),'changed');
  assert.equal(f.cache.select().dir,bundled);
  assert.ok(fs.existsSync(path.join(a.dir,'web/chat.html')));
});
test('a live failure restores the proven cold boot once and blocks the failed SHA on a fresh check', async t => {
  const f = fixture(t);
  const cold = await f.cache.stage(f.data, offer, f.running);
  cold.commit();
  cold.close();
  const running = f.cache.select();
  f.cache.healthy(running.ref);
  const next = { id: 43, version: '2.0.1', sha: other };
  const source = mock(target(next.version));
  source.latest = async () => next;
  let undo;
  const live = {
    status: () => ({ version: running.version }),
    activateSnapshot({ commit, rollback }) {
      commit();
      undo = rollback;
      return { body: { ok: true, changed: true } };
    },
  };
  const instance = { ...f, running, source, live };
  const controller = updates(instance);
  const applied = await controller.tick();
  assert.equal(applied.state, 'applied');
  assert.equal(f.cache.select().version, next.version);
  const reject = t.mock.method(f.cache, 'reject');
  await Promise.all([undo(), undo()]);
  assert.equal(reject.mock.callCount(), 1);
  assert.deepEqual(f.cache.select(), running);
  assert.equal(f.cache.state().failed, next.sha);
  const report = await controller.tick();
  assert.deepEqual(report, { ...applied, state: 'rollback', checked: report.checked });
  assert.deepEqual(readJson(path.join(f.root, 'engine-update.json')), report);
  const downloadTree = t.mock.method(source, 'tree');
  assert.equal((await updates(instance).tick()).state, 'rollback');
  assert.equal(downloadTree.mock.callCount(), 0);
});
test('an immediate rollback cannot be overwritten by the activation result', async t => {
  const f = fixture(t);
  f.live.activateSnapshot = async ({ commit, rollback }) => {
    commit();
    await rollback();
    return { body: { ok: true, changed: true } };
  };
  const result = await f.controller.tick();
  assert.equal(result.state, 'rollback');
  assert.deepEqual(readJson(path.join(f.root, 'engine-update.json')), result);
  assert.equal(f.cache.select().dir, bundled);
  assert.equal(f.cache.state().failed, sha);
});
test('a rollback during an applied status retry is the last status on disk', async t => {
  const f = fixture(t);
  const status = path.join(f.root, 'engine-update.json');
  let undo, reverted;
  f.live.activateSnapshot = ({ commit, rollback }) => {
    commit();
    undo = rollback;
    return { body: { ok: true, changed: true } };
  };
  const rename = fs.promises.rename;
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === status && readJson(from).state === 'applied' && !reverted) {
      reverted = undo();
      throw Object.assign(Error('locked'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  await f.controller.tick();
  await reverted;
  assert.equal(readJson(status).state, 'rollback');
  assert.equal(f.cache.select().dir, bundled);
});
test('manual mode checks only on request and binds confirmation to the displayed tag and commit', async t => {
  const f = fixture(t);
  f.prefs(false);
  assert.equal((await f.controller.tick()).state,'manual');
  f.command('check');
  const seen = await f.controller.tick();
  assert.equal(seen.state,'available');
  assert.equal(f.cache.select().dir,bundled);
  f.command('install',{ ...seen, sha:other });
  assert.equal((await f.controller.tick()).state,'available');
  f.command('install',seen);
  assert.equal((await f.controller.tick()).state,'applied');
  assert.equal(f.cache.select().version, offer.version);
});
test('a moved tag, user opt-out mid-flight, bad syntax, new packages or mismatched blobs leave the boot pointer unchanged', async t => {
  for (const why of ['moved','disabled','syntax','packages','hash']) {
    const f = fixture(t);
    if (why === 'moved') {
      let first = true;
      f.source.latest = async () => { if (first) { first = false; return offer; } return { ...offer, sha: other }; };
    }
    if (why === 'disabled') f.source.tree = async () => { f.prefs(false); return tree(f.data); };
    if (why === 'syntax') f.data.set('src/server/live-view.js', Buffer.from('function bad('));
    if (why === 'packages') {
      const pkg = JSON.parse(f.data.get('package.json'));
      pkg.dependencies.added = '1';
      f.data.set('package.json',Buffer.from(JSON.stringify(pkg)));
    }
    if (why === 'hash') f.source.file = async () => Buffer.from('wrong');
    assert.equal((await f.controller.tick()).state,
      why === 'disabled' ? 'available' : why === 'packages' ? 'dependencies' : 'error',why);
    assert.equal(f.cache.select().dir,bundled);
    assert.equal(f.live.status().version,f.cache.base.version);
    assert.equal(readJson(path.join(f.root,'engine-choice.json')),null);
  }
});
test('no boot outside the cache and no symlinked cache root', async t => {
  const f = fixture(t);
  writeJson(path.join(f.root,'engine-choice.json'),{ selected: { id:'../other', digest:sha } });
  assert.equal(f.cache.select().dir,bundled);
  const external = path.join(f.root,'keep');
  fs.mkdirSync(external);
  fs.symlinkSync(external, path.join(f.root, 'engines'), 'junction');
  await assert.rejects(f.cache.stage(f.data, offer, f.running));
  assert.deepEqual(fs.readdirSync(external),[]);
  fs.unlinkSync(path.join(f.root,'engines'));
});
test('two hourly releases apply live without reopening a window, losing the next boot or polling every tick', async t => {
  const f = fixture(t);
  let clock = 100000, calls = 0, latest = offer;
  const source = { latest: async () => { calls++; return latest; },
    tree: async () => tree(target(latest.version)), file: async (commit,key) => target(latest.version).get(key) };
  const controller = updates({ ...f, source, now: () => clock });
  const before = f.live.status();
  const activate = f.live.activateSnapshot;
  let firstUndo;
  f.live.activateSnapshot = snapshot => {
    firstUndo ||= snapshot.rollback;
    return activate(snapshot);
  };
  assert.equal((await controller.tick()).state,'applied');
  const first = f.cache.select();
  assert.equal(calls,2);
  clock += 3599999;
  latest = { id:50,version:'2.0.1',sha:other };
  await controller.tick();
  assert.equal(calls,2);
  clock++;
  assert.equal((await controller.tick()).state,'applied');
  assert.equal(calls,4);
  assert.equal(f.live.status().generation,before.generation+2);
  assert.equal(f.live.status().version,'2.0.1');
  assert.equal(f.cache.select().version,'2.0.1');
  assert.ok(!fs.existsSync(first.dir));
  assert.equal(f.cache.state().previous,null);
  const choice = f.cache.state(), report = await controller.tick();
  const reject = t.mock.method(f.cache, 'reject');
  await firstUndo();
  assert.equal(reject.mock.callCount(), 0);
  assert.deepEqual(f.cache.state(), choice);
  assert.deepEqual(await controller.tick(), report);
  assert.deepEqual(readJson(path.join(f.root, 'engine-update.json')), report);
});
test('unreadable settings never re-enable automatic code downloads', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'engine-preferences.json'), '{');
  f.source.latest = () => assert.fail('unexpected network check');
  assert.equal((await f.controller.tick()).state, 'manual');
  assert.equal(f.cache.select().dir, bundled);
});
test('network interruption and GitHub retry limits leave work available, then recover without a restart', async t => {
  const f = fixture(t);
  let clock = 100000, calls = 0;
  f.source.latest = async () => {
    if (++calls === 1) throw Object.assign(Error('network'), { retryAfter:clock+900000 });
    return offer;
  };
  const controller = updates({ ...f, now: () => clock });
  assert.equal((await controller.tick()).state,'error');
  clock += 600000;
  assert.equal((await controller.tick()).state,'error');
  assert.equal(calls,1);
  assert.equal(f.cache.select().dir,bundled);
  clock += 300000;
  assert.equal((await controller.tick()).state,'applied');
  assert.equal(calls,3);
});
test('the updater will not download a dependency change beyond its two manifests', async t => {
  const f = fixture(t);
  const lock = JSON.parse(f.data.get('package-lock.json'));
  lock.packages['node_modules/something'] = { version: '3.0.0' };
  f.data.set('package-lock.json', Buffer.from(JSON.stringify(lock)));
  const names = [];
  f.source.file = async (id, name) => { names.push(name); return f.data.get(name); };
  await assert.rejects(download(f.source,offer,bundled,f.cache.base), {code:'dependencies'});
  assert.deepEqual(names.sort(),['package-lock.json','package.json']);
});

test('the previous status stays intact during a sharing violation, without a second activation', async t => {
  const f = fixture(t);
  f.data.set('hooks/agentchat-mcp.js', Buffer.from('// restart'));
  const status = path.join(f.root, 'engine-update.json');
  const rename = fs.promises.rename;
  const attempts = [], errors = ['EPERM','EACCES','EBUSY'];
  let checks = 0, turns = 0;
  f.source.latest = async () => { checks++; return offer; };
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === status && readJson(from)?.state === 'restart') {
      attempts.push(from);
      assert.equal(readJson(to).state, 'downloading');
      if (errors.length) {
        setImmediate(() => { turns++; });
        throw Object.assign(Error('temporary sharing violation'), { code: errors.shift() });
      }
    }
    return rename(from, to);
  });
  const [a, b] = await Promise.all([f.controller.tick(), f.controller.tick()]);
  assert.equal(a.state, 'restart');
  assert.deepEqual(a, b);
  assert.deepEqual(readJson(status), a);
  assert.equal(attempts.length, 4);
  assert.equal(new Set(attempts).size, 1);
  assert.equal(turns, 3);
  assert.equal(checks, 2);
  assert.equal(f.cache.select().version, offer.version);
  assert.equal(fs.existsSync(attempts[0]), false);
});
test('a long status lock defers only publication and preserves an already activated version', async t => {
  const f = fixture(t);
  const status = path.join(f.root, 'engine-update.json');
  let clock = 100000, attempts = 0, checks = 0, locked = true;
  const controller = updates({ ...f, now: () => clock });
  const rename = fs.promises.rename;
  const previous = f.live.status().generation;
  f.source.latest = async () => { checks++; return offer; };
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === status && readJson(from)?.state === 'applied') {
      attempts++;
      if (locked) throw Object.assign(Error('locked'), { code: 'EPERM' });
    }
    return rename(from, to);
  });
  const applied = await controller.tick();
  assert.equal(applied.state, 'applied');
  assert.equal(attempts, 7);
  assert.equal(readJson(status).state, 'downloading');
  assert.deepEqual(fs.readdirSync(f.root).filter(n => n.startsWith('engine-update.json.')), []);
  const id = f.cache.state().selected.id;
  await controller.tick();
  assert.equal(attempts, 7);
  locked = false;
  clock += 2000;
  await Promise.all([controller.tick(),controller.tick()]);
  assert.equal(attempts, 8);
  assert.deepEqual(readJson(status), applied);
  assert.equal(f.live.status().generation, previous + 1);
  assert.equal(f.cache.state().selected.id, id);
  assert.equal(checks, 2);
});
test('a storage error before a download stops the check and leaves the engine alone', async t => {
  const f = fixture(t);
  const status = path.join(f.root, 'engine-update.json');
  const rename = fs.promises.rename;
  let attempts = 0, downloads = 0;
  f.source.tree = async () => { downloads++; return tree(f.data); };
  t.mock.method(fs.promises, 'rename', async (from,to) => {
    if (to === status && readJson(from)?.state === 'downloading') {
      attempts++;
      throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
    }
    return rename(from,to);
  });
  assert.equal((await f.controller.tick()).state, 'error');
  assert.equal(readJson(status).state,'error');
  assert.equal(attempts, 1);
  assert.equal(downloads, 0);
  assert.equal(f.cache.state().selected, undefined);
  assert.deepEqual(fs.readdirSync(f.root).filter(n => n.startsWith('engine-update.json.')), []);
});
