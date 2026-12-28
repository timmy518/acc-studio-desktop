'use strict';
// Offline fixtures only. No Git process, remote repository or running Studio is needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const inc = require('../src/backup/backup-incremental');
const { verifyAndRestoreBackup } = require('../src/backup/backup-state');
const { CatalogRegistry } = require('../src/studio/vcs/catalog-registry');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptive-backups-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }));
  return root;
}
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

test('tiny rows span packs in database order, deduplicate, reject corruption and restore completely', t => {
  const root = fixture(t), stateDir = path.join(root, 'state'), directory = path.join(root, 'points');
  fs.mkdirSync(stateDir);
  const file = path.join(stateDir, 'work-versions.sqlite');
  const n = 16385;
  const body = i => i === 0 ? Buffer.alloc(0) : Buffer.from('자료-' + i);
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE objects(hash TEXT PRIMARY KEY, body BLOB NOT NULL);' +
      'CREATE TABLE content_chunks(hash TEXT PRIMARY KEY, size INTEGER, body BLOB);' +
      'CREATE TABLE object_parts(hash TEXT); BEGIN');
    const put = db.prepare('INSERT INTO objects VALUES(?,?)');
    for (let i = 0; i < n; i++) {
      const b = body(i);
      put.run(hash(b), b);
    }
    db.exec('COMMIT');
  } finally { db.close(); }
  const before = hash(fs.readFileSync(file));
  const create = () => inc.createPoint({ stateDir, destinations: [{ key: 'local', directory, create: true }], encryptArchive: false });
  // A write failure midway through the SQLite iterator must report full counts.
  const archive = require('../src/backup/backup-state');
  const write = archive.writeArchive;
  const injected = t.mock.method(archive, 'writeArchive', (...args) => {
    if (args[4].pack) throw Error('fixture write failed');
    return write(...args);
  });
  const failed = create();
  injected.mock.restore();
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.counts, { objects: n, content_chunks: 0 });
  assert.match(failed.results[0].error, /fixture write failed/);
  assert.deepEqual(fs.readdirSync(inc.layout(directory).points), []);
  const first = create();
  const { packs, newRows } = first.results[0];
  assert.equal(first.ok, true, first.results[0].error);
  assert.deepEqual(first.counts, { objects: n, content_chunks: 0 });
  assert.equal(newRows, n);
  assert.deepEqual(packs.map(p => p.entries), [16384, 1]);
  const { store } = inc.layout(directory);
  let seq = 0;
  for (const pack of packs) {
    const keys = fs.readFileSync(path.join(store, pack.file.replace(/\.agpack$/, '.keys')), 'utf8').trimEnd().split('\n');
    assert.equal(keys.shift(), '# agentchat-pack-keys v1 plain');
    for (const key of keys) assert.equal(key, 'o/' + hash(body(seq++)));
  }
  assert.equal(seq, n);
  const again = create();
  assert.equal(again.results[0].newRows, 0);
  assert.deepEqual(again.counts, first.counts);
  assert.equal(hash(fs.readFileSync(file)), before);

  const restoreDir = path.join(root, 'recovered');
  const restore = () => verifyAndRestoreBackup({ backupFile: again.results[0].pointFile, dryRun: false, restoreDir });
  const last = path.join(store, packs.at(-1).file);
  const good = fs.readFileSync(last), bad = Buffer.from(good);
  bad[bad.length - 1] ^= 1;
  fs.writeFileSync(last, bad);
  assert.throws(restore);
  assert.equal(fs.existsSync(restoreDir), false);
  fs.writeFileSync(last, good);
  const result = restore();
  assert.equal(result.incremental.filled, n);
  assert.equal(result.sqliteCheck.integrity, 'ok');
  const restored = new DatabaseSync(path.join(restoreDir, 'work-versions.sqlite'), { readOnly: true });
  try {
    let count = 0;
    for (const row of restored.prepare('SELECT hash, body FROM objects ORDER BY rowid').iterate()) {
      const expected = body(count++);
      assert.equal(row.hash, hash(expected));
      assert.ok(expected.equals(row.body));
    }
    assert.equal(count, n);
  } finally { restored.close(); }
  assert.equal(hash(fs.readFileSync(file)), before);

  // 23 small packs plus the full one must not trigger an endless repack.
  const clone = i => {
    const copy = path.join(store, 'pack-20260101T000000Z-copy-' + i + '.agpack');
    fs.copyFileSync(last, copy);
    fs.copyFileSync(last.replace(/\.agpack$/, '.keys'), copy.replace(/\.agpack$/, '.keys'));
  };
  for (let i = 0; i < 22; i++) clone(i);
  const merge = () => inc.mergeSmallPacks({ storeDir: store, encrypt: false });
  assert.equal(merge(), null);
  clone(22);
  assert.deepEqual(merge(), { from: 24, into: 1, entries: 1 });
  assert.equal(fs.existsSync(path.join(store, packs[0].file)), true);
  assert.equal(verifyAndRestoreBackup({ backupFile: again.results[0].pointFile }).incremental.filled, n);
});

test('catalog preview limits retain complete totals, first duplicate and late extension suggestions', t => {
  const root = fixture(t);
  const catalog = new CatalogRegistry(root, path.join(root, '.cache'));
  for (let i = 0; i < 502; i++) fs.writeFileSync(path.join(root, i + '.csv'), 'x');
  fs.writeFileSync(path.join(root, 'more.pdf'), 'x');
  const result = catalog.analyzeProject(root);
  assert.equal(result.summary.materialsFiles, 503);
  assert.equal(result.summary.materialsBytes, 503);
  assert.equal(result.summary.exactDuplicateFiles, 502);
  assert.equal(result.summary.duplicateBytes, 502);
  assert.equal(result.materials.length, 500);
  assert.equal(result.duplicates.length, 500);
  assert.ok(result.duplicates.every(d => d.duplicateOf === result.materials[0].path));
  assert.deepEqual(result.suggestedLayout.gitignoreAdditions.sort(), ['*.csv', '*.pdf']);
});

test('Git history windows preserve UTF-16 overlap on short reads and count all message records', t => {
  const root = fixture(t);
  const child = require('node:child_process');
  const bins = require('../src/studio/ops/studio-bins');
  const oid = 'a'.repeat(40);
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 2, 32);
  const boundary = 262143;
  const marker = Buffer.from('\nPASSWORD=' + 'x'.repeat(16) + '\n', 'utf16le');
  marker.copy(bytes, boundary - 15);
  t.mock.method(bins, 'findBin', () => 'fixture-git');
  t.mock.method(child, 'execFileSync', (_, args, opts) => {
    if (args.includes('rev-parse')) return args.includes('--is-shallow-repository') ? 'false' : oid;
    if (args.includes('rev-list')) return oid + ' sample';
    if (args.includes('blob')) return fs.writeFileSync(opts.stdio[1], bytes);
    assert.ok(args.some(a => a.startsWith('--batch-check=')));
    return oid + ' blob ' + bytes.length;
  });
  const terms = Array.from({ length: 75 }, (_, i) => 'fixture-' + i + '-end');
  const messages = terms.map((term, i) => '\0' + i + '\x01' + term).join('');
  t.mock.method(child, 'spawnSync', (_, args) => {
    if (args.includes('rev-parse')) return { status: 1 };
    assert.ok(args.includes('log'));
    return { status: 0, stdout: args.includes('-p') ? '' : messages + '\0 \n' };
  });
  const mod = require.resolve('../src/studio/vcs/studio-catalog');
  const saved = require.cache[mod];
  delete require.cache[mod];
  t.after(() => { if (saved) require.cache[mod] = saved; else delete require.cache[mod]; });
  const { CatalogManager } = require(mod);
  const catalog = new CatalogManager(root, root);
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', (fd, buf, off, len, pos) => read(fd, buf, off, Math.min(len, boundary), pos));
  const history = catalog.scanGitHistorySecrets(root);
  assert.equal(history.scannedBlobs, 1);
  assert.deepEqual(history.findings, [{ oid, path: 'sample', type: 'Env Secret Assignment' }]);
  assert.equal(catalog.scanPublicPush(root, oid, 'main', ['fixture-']).findings.length, 1);
  const scan = catalog.scanPublicPush(root, oid, 'main', terms);
  assert.equal(scan.commits, 75);
  assert.equal(scan.findings.length, 50);
  assert.equal(scan.findings[0].commit, '0');
  assert.equal(scan.findings[49].commit, '49');
});
