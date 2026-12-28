'use strict';

// Synthetic clocks and local fixtures only. Never probe a share or run Git.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { hash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { setImmediate: turn } = require('node:timers/promises');
const budget = require('../src/server/resource-budget');
const { metadataWindow } = require('../src/versions/snapshot-io');
const { SnapshotTree } = require('../src/versions/snapshot-tree');
const { FileJournal } = require('../src/versions/file-journal');

function clock(delay, statDelay = 0) {
  let now = 0;
  return root => metadataWindow(root, () => now += delay, () => now += statDelay);
}

function fixture(t, Tree = SnapshotTree) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-local-scan-'));
  const root = path.join(dir, 'work'), state = path.join(dir, 'state');
  fs.mkdirSync(root);
  fs.mkdirSync(state);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE objects(hash TEXT PRIMARY KEY, body BLOB NOT NULL)');
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const tree = Object.assign(new Tree(), { state, area: dir, db, _snapCache: new Map() });
  const write = (rel, text) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  return { tree, root, state, write };
}

function track(t, method, after) {
  const original = fs.promises[method];
  const stats = { active: 0, peak: 0, names: [] };
  t.mock.method(fs.promises, method, async file => {
    const slot = stats.names.push(path.basename(file));
    stats.peak = Math.max(stats.peak, ++stats.active);
    try {
      const value = await original(file);
      if (slot % 2) await turn();
      return after ? await after(file, value) : value;
    } finally { stats.active--; }
  });
  return stats;
}

test('fast UNC and isolated stalls stay serial, slow mapped and UNC paths respect the CPU budget', t => {
  const unc = '\\\\example\\work', drive = 'Z:\\work';
  let level = 'normal';
  t.mock.method(budget, 'resourceBudget', () => ({ level }));
  const width = (root, samples) => {
    let now = 0;
    const io = metadataWindow(root, () => now);
    for (const ms of samples) io.measure(() => now += ms);
    return io.width;
  };
  assert.equal(width(unc, [0.01, 2, 0.01, 0.01, 8, 0.01]), 1);
  assert.equal(width(drive, Array(6).fill(0.01)), 1);
  assert.equal(width(unc, Array(6).fill(0.12)), 4);
  assert.equal(width(drive, Array(6).fill(0.12)), 1);
  assert.equal(width(drive, Array(6).fill(0.26)), 4);
  level = 'low';
  assert.equal(width(drive, Array(6).fill(0.26)), 2);
});

for (const [level, cap] of [['normal', 4], ['low', 2]]) {
  test('ordered snapshots, exclusions and size probes on ' + level, async t => {
    t.mock.method(budget, 'resourceBudget', () => ({ level }));
    const { tree, root, write } = fixture(t);
    for (let i = 0; i < 48; i++) write('src/item-' + i, String(i));
    write('src/__proto__', 'data');
    write('한글.txt', '한글');
    write('src/.env', 'omit');
    write('src/.aws/keep-out', 'omit');
    write('node_modules/hidden', 'omit');
    tree.autoExcludes = [write('src/other.txt', 'omit')];
    const expected = tree.snapshot(root), scale = tree.assessFolderScale(root);
    const paths = track(t, 'realpath', (file, actual) => {
      if (file.endsWith('item-9')) throw Error('retry through the native fallback');
      return actual;
    });
    const sizes = track(t, 'lstat');
    tree._metadataWindow = clock(0.01);
    assert.deepEqual(tree.snapshotIncremental(root), expected);
    assert.deepEqual(tree.assessFolderScale(root), scale);
    assert.equal(paths.peak + sizes.peak, 0);
    tree._metadataWindow = clock(0.3);
    const result = await tree.snapshotIncremental(root);
    assert.deepEqual(result, expected);
    assert.deepEqual(Object.keys(result.files), Object.keys(expected.files));
    assert.equal(Object.getPrototypeOf(result.files), null);
    assert.equal(result.files['src/__proto__'], hash('sha256', 'data'));
    assert.equal(Object.keys(result.files).length, 50);
    assert.equal(paths.peak, cap);
    assert.ok(!paths.names.some(n => ['.env', '.aws', 'keep-out', 'hidden'].includes(n)));
    assert.equal(sizes.peak, 0, 'no speculative file stats');
    assert.deepEqual(await tree.assessFolderScale(root), scale);
    assert.equal(sizes.peak, cap);
    assert.equal(paths.active + sizes.active, 0);
  });
}

test('when stat is equally costly only a warm scan with sufficient overlap batches paths', async t => {
  const { tree, root, write } = fixture(t);
  let level = 'normal';
  t.mock.method(budget, 'resourceBudget', () => ({ level }));
  const old = new Date(Date.now() - 86400000);
  for (let i = 0; i < 18; i++) fs.utimesSync(write('item' + i, 'old'), old, old);
  const paths = track(t, 'realpath');
  tree._metadataWindow = clock(0.25, 0.25);
  const first = await tree.snapshotIncremental(root);
  assert.equal(paths.peak, 0);
  level = 'low';
  assert.deepEqual(await tree.snapshotIncremental(root), first);
  assert.equal(paths.peak, 0);
  level = 'normal';
  assert.deepEqual(await tree.snapshotIncremental(root), first);
  if (fs.lstatSync(path.join(root, 'item0'), { bigint: true }).ino) assert.equal(paths.peak, 4);
});

test('a backdated replacement during the batch cannot inherit a cached key', async t => {
  const { tree, root, write } = fixture(t);
  const old = new Date(Date.now() - 86400000);
  for (let i = 0; i < 16; i++) fs.utimesSync(write('f' + i, 'old'), old, old);
  const before = tree.snapshotIncremental(root);
  const target = fs.readdirSync(root)[7];
  let replaced = false;
  track(t, 'realpath', (file, actual) => {
    if (path.basename(file) === target) {
      fs.renameSync(file, path.join(tree.state, 'previous'));
      fs.utimesSync(write(target, 'new'), old, old);
      replaced = true;
    }
    return actual;
  });
  tree._metadataWindow = clock(1);
  const after = await tree.snapshotIncremental(root);
  assert.ok(replaced);
  assert.notEqual(after.files[target], before.files[target]);
  assert.equal(after.files[target], hash('sha256', 'new'));
});

test('a parent swapped for a junction during lookup cannot feed the object writer', async t => {
  const { tree, root, state, write } = fixture(t);
  for (let i = 0; i < 14; i++) {
    write('src/f' + i, 'inside');
    fs.writeFileSync(path.join(state, 'f' + i), 'outside');
  }
  const saved = tree.snapshotIncremental(root);
  const previousIndex = [...tree._snapCache.values()][0];
  let moved = false;
  track(t, 'realpath', (file, actual) => {
    if (!moved) {
      const parent = path.dirname(file);
      fs.renameSync(parent, path.join(state, 'before'));
      fs.symlinkSync(state, parent, 'junction');
      moved = true;
    }
    return actual;
  });
  tree._metadataWindow = clock(1);
  await assert.rejects(tree.snapshotIncremental(root), /Folder changed/);
  assert.ok(moved);
  assert.equal([...tree._snapCache.values()][0], previousIndex);
  const existing = tree.db.prepare('SELECT body FROM objects WHERE hash=?').get(saved.files['src/f0']);
  assert.equal(Buffer.from(existing.body).toString(), 'inside');
  assert.equal(fs.readFileSync(path.join(state, 'before/f0'), 'utf8'), 'inside');
  assert.equal(fs.readFileSync(path.join(state, 'f0'), 'utf8'), 'outside');
  assert.equal(tree.db.prepare('SELECT 1 FROM objects WHERE hash=?').get(hash('sha256', 'outside')), undefined);
});

// Re-load just this module to exercise its environment limits and a supplied
// ls-files result. No repository, shell command or user configuration needed.
function isolatedTree(t, limits, list) {
  const id = require.resolve('../src/versions/snapshot-tree');
  const module = require.cache[id];
  if (list) t.mock.method(require('../src/versions/version-git'), 'versionGit',
    () => ({ status: 0, stdout: Buffer.from(list.join('\0') + '\0') }));
  const original = process.env;
  try {
    process.env = { ...original, ...limits };
    delete require.cache[id];
    return require(id).SnapshotTree;
  } finally {
    process.env = original;
    require.cache[id] = module;
  }
}

test('Git order, sorted directories, missing files, unsafe parents and quota skips match the serial walk', async t => {
  const list = ['z/b', 'a/c', 'gone', 'z/a', 'n', 'w', 'g', 'u', 'z/d', 'huge', 'x', 'y',
    'link/b', '../state/b', 'src/.env', 'node_modules/ignore'];
  const Tree = isolatedTree(t, { WORK_MAX_FILE_BYTES: '4', WORK_MAX_TOTAL_BYTES: '9' }, list);
  const { tree, root, state, write } = fixture(t, Tree);
  fs.mkdirSync(path.join(root, '.git'));
  for (const name of list.slice(0, 12)) if (name !== 'gone') write(name, name === 'huge' ? 'large' : '1');
  fs.writeFileSync(path.join(state, 'b'), '2');
  fs.symlinkSync(state, path.join(root, 'link'), 'junction');
  const expected = tree.snapshotProject(root);
  tree._metadataWindow = clock(1);
  const paths = track(t, 'realpath');
  const result = await tree.snapshotProject(root);
  assert.deepEqual(result, expected);
  assert.deepEqual(result.dirs, ['a', 'z']);
  assert.deepEqual(Object.keys(result.files), ['z/b', 'a/c', 'z/a', 'n', 'w', 'g', 'u', 'z/d', 'x']);
  assert.deepEqual(result.skipped, ['huge', 'y', 'link/b', '../state/b', 'src/.env']);
  assert.ok(paths.peak >= 2);
  assert.ok(!paths.names.includes('b'));
  assert.equal(tree.db.prepare('SELECT 1 FROM objects WHERE hash=?').get(hash('sha256', '2')), undefined);
});

test('entry cap fails without publishing a partial cache and scale stops at the first over-limit file', async t => {
  const { tree, root, write } = fixture(t, isolatedTree(t, { WORK_MAX_ENTRIES: '11' }));
  for (let i = 0; i < 14; i++) write('f' + i, '1');
  assert.throws(() => tree.snapshot(root));
  tree._metadataWindow = clock(1);
  await assert.rejects(async () => tree.snapshotIncremental(root));
  assert.equal(tree._snapCache.size, 0);
  const list = fs.readdirSync(root);
  track(t, 'lstat', (file, st) => path.basename(file) === list[7] ? { size: 100 * 1024 * 1024 } : st);
  assert.deepEqual(await tree.assessFolderScale(root), {
    trackMode: 'touched', isGit: false, files: 8, bytes: 100 * 1024 * 1024 + 7,
  });
});

test('the journal never reopens an unchecked suffix after observing a missing parent', t => {
  const { tree, root } = fixture(t);
  const journal = new FileJournal(tree);
  const s = journal.start({ agent: 'test', cwd: root }, 'test', false);
  const original = fs.lstatSync;
  let suffix = 0;
  t.mock.method(fs, 'lstatSync', (file, ...args) => {
    if (path.basename(file) === 'leaf') suffix++;
    return original(file, ...args);
  });
  journal.capture(s, 'missing/leaf', 'watch');
  journal.stop(s);
  assert.equal(suffix, 0);
  assert.equal(journal.list().length, 0);
});

test('memory pressure only evicts reusable file metadata, never project records', t => {
  const { tree, root, write } = fixture(t);
  let readLanes = 2;
  t.mock.method(budget, 'resourceBudget', () => ({ level: 'low', readLanes }));
  for (let i = 0; i < 7; i++) write('folder-' + i + '/data.txt', 'data ' + i);
  for (let i = 0; i < 7; i++) tree.snapshotIncremental(path.join(root, 'folder-' + i));
  assert.equal(tree._snapCache.size, 6);
  const full = tree.snapshot(root);
  readLanes = 1;
  assert.deepEqual(tree.snapshotIncremental(root), full);
  assert.equal(tree._snapCache.size, 2);
  write('folder-2/data.txt', 'changed');
  const now = tree.snapshotIncremental(root);
  assert.equal(Object.keys(now.files).length, 7);
  assert.equal(now.files['folder-2/data.txt'], hash('sha256', 'changed'));
});
