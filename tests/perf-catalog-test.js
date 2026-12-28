'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { CatalogManager, sha256File } = require('../src/studio/vcs/studio-catalog');
const { inboxFiles } = require('../src/studio/vcs/catalog-inbox');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('catalog maintains order, version reuse, cross-device moves and pinned bytes', t => {
  const dir = fixture(t);
  const registry = path.join(dir, 'registry');
  const first = new CatalogManager(dir, registry);
  const second = new CatalogManager(dir, registry);
  first.linkProject('demo', { hostname: 'one', folder: dir });
  const publish = (mgr, hostname, assets) => mgr.publishCatalog('demo', { hostname, materialsDir: dir, assets });
  const a = { id: 'data', path: 'first.csv' };
  const b = { id: 'data', path: 'next.csv' };
  fs.writeFileSync(path.join(dir, a.path), 'a');
  fs.writeFileSync(path.join(dir, b.path), 'b');
  const r = publish(first, 'one', [a, b, a]);
  assert.deepEqual(r.catalog.assets.map(x => x.version), ['v1', 'v2', 'v1']);
  const hash = r.catalog.assets[0].sha256;
  const pinned = path.join(registry, 'material-objects', hash);
  assert.equal(sha256File(pinned), hash);
  const moved = { ...a, path: 'moved.csv' };
  fs.renameSync(path.join(dir, a.path), path.join(dir, moved.path));
  assert.equal(publish(second, 'two', [moved, b, moved]).reused, true);
  const location = first.getCatalog('demo').assets[0].registry;
  assert.equal(location.hostname, 'two');
  assert.equal(location.relPath, moved.path);
  fs.writeFileSync(path.join(dir, moved.path), 'c');
  assert.throws(() => publish(first, 'one', [{ ...moved, version: 'v1' }]), /v1/);
  assert.equal(publish(first, 'one', [moved]).catalog.assets[0].version, 'v3');
  assert.equal(fs.readFileSync(pinned, 'utf8'), 'a');
  fs.writeFileSync(pinned, 'x');
  fs.writeFileSync(path.join(dir, moved.path), 'a');
  assert.throws(() => publish(second, 'two', [moved]), /해시/);
  assert.equal(first.getCatalog('demo').project.catalogs.length, 2);
});

test('analyzer keeps duplicate and preview semantics across short and long reads', t => {
  const dir = fixture(t);
  const mgr = new CatalogManager(dir, path.join(dir, '.cache'));
  fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(262145, 1));
  fs.writeFileSync(path.join(dir, 'b.js'), 'x');
  fs.writeFileSync(path.join(dir, 'b-old.js'), 'x');
  const result = mgr.analyzeProject(dir);
  assert.equal(result.summary.totalFiles, 3);
  assert.equal(result.summary.exactDuplicateFiles, 1);
  assert.equal(result.summary.suspectedOldFiles, 1);
  assert.equal(result.codeGit[0].sha256, sha256File(path.join(dir, 'b.js')));
  assert.equal(mgr.analyzeProject(dir, { maxFiles: 1 }).truncated, true);
});

test('inbox batches binary and empty blobs, validates byte counts, paths, modes and limits', () => {
  const oid = 'a'.repeat(40), empty = 'b'.repeat(40);
  const row = '100644 blob ' + oid + '   3\t';
  const data = Buffer.from(oid + ' blob 3\n\0\nx\n');
  const requests = [];
  const listing = Array.from({ length: 513 }, (_, i) => row + 'file ' + i + '\0').join('')
    + '100644 blob ' + empty + ' 0\t빈 파일\0';
  const files = inboxFiles(listing, input => {
    const ids = input.trim().split('\n');
    requests.push(ids.length);
    return Buffer.concat(ids.map(id => id === oid ? data : Buffer.from(empty + ' blob 0\n\n')));
  }, bytes => bytes.toString('hex'));
  assert.deepEqual(requests, [512, 2]);
  assert.equal(files['file 512'], '000a78');
  assert.equal(files['빈 파일'], '');
  const reject = () => assert.fail('unexpected blob');
  for (const bad of [data.subarray(0, -1), Buffer.from(empty + ' blob 3\nabc\n'), Buffer.from(oid + ' blob 2\nab\n')]) {
    assert.throws(() => inboxFiles(row + 'x', () => bad, reject), /불완전/);
  }
  assert.throws(() => inboxFiles(row + '../x', reject, reject), /경로/);
  assert.throws(() => inboxFiles(row.replace('100644', '120000') + 'x', reject, reject), /링크/);
  assert.throws(() => inboxFiles(row.replace('   3', ' 50331649') + 'x', reject, reject), /한도/);
});
