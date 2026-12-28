'use strict';
// No ports, external CLIs or live state. Exercise block boundaries, integrity and publication.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { openArchive, writeArchive, safeParts } = require('../src/backup/backup-state');
const inventory = require('../src/backup/backup-inventory');
const inc = require('../src/backup/backup-incremental');
const phrase = 'archive test phrase';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const entry = (name, bytes) => ({ path: name, size: bytes.length, mode: 0o600, load: () => bytes });
const scope = { version: 1, pack: true, directories: [] };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pack-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }));
  return root;
}

for (const encrypt of [false, true]) {
  test('short I/O, empty rows and block boundaries, encryption ' + encrypt, t => {
    const root = fixture(t);
    const file = path.join(root, 'test.agpack');
    const data = [0, 1, 63, 64, 1024, 262138, 262144, 1048576, 1048601].map(n => crypto.randomBytes(n));
    const entries = data.map((body, i) => entry('o/' + i, body));
    const originalWrite = fs.writeSync, originalRead = fs.readSync;
    let writes = 0, reads = 0;
    try {
      fs.writeSync = (fd, bytes, off, n, pos) => {
        writes++;
        return originalWrite(fd, bytes, off, Math.min(n, 32749), pos);
      };
      writeArchive(file, phrase, entries, [], scope, () => {}, { encrypt });
      fs.writeSync = originalWrite;
      fs.readSync = (fd, bytes, off, n, pos) => {
        reads++;
        return originalRead(fd, bytes, off, Math.min(n, 16381), pos);
      };
      const a = openArchive(file, phrase);
      try {
        for (const [i, item] of a.bundle.files.entries()) assert.deepEqual(a.extractBuffer(item), data[i]);
        a.finish();
      } finally { a.close(); }
    } finally {
      fs.writeSync = originalWrite;
      fs.readSync = originalRead;
    }
    assert.ok(writes > 60 && reads > 120);
  });

  test('a file shortened after read-ahead fails verification, encryption ' + encrypt, t => {
    const file = path.join(fixture(t), 'test.agpack');
    const b = Buffer.from('one');
    writeArchive(file, phrase, [entry('o/1', b), entry('o/2', b)], [], scope, () => {}, { encrypt });
    const a = openArchive(file, phrase);
    try {
      assert.deepEqual(a.extractBuffer(a.bundle.files[0]), b);
      fs.truncateSync(file, 8);
      assert.throws(() => {
        a.extractBuffer(a.bundle.files[1]);
        a.finish();
      });
    } finally { a.close(); }
  });
}

test('verified pack hashes bind objects and the original bytes of compressed Studio chunks', t => {
  const root = fixture(t);
  const dbFile = path.join(root, 'work-versions.sqlite');
  const pack = path.join(root, 'pack-20260101T000000Z-demo.agpack');
  const body = Buffer.from('data'), raw = Buffer.alloc(150000, 31);
  const compressed = zlib.deflateRawSync(raw);
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('CREATE TABLE objects(hash TEXT PRIMARY KEY,body BLOB);' +
      'CREATE TABLE content_chunks(hash TEXT PRIMARY KEY,size INTEGER,body BLOB);CREATE TABLE object_parts(hash TEXT)');
    db.prepare("INSERT INTO objects VALUES(?,x'')").run(hash(body));
    db.prepare("INSERT INTO content_chunks VALUES(?,?,x'')").run(hash(raw), raw.length);
  } finally { db.close(); }
  const fill = () => inc.fillIncremental({ dbFile, storeDir: root,
    incremental: { version: 1, tables: { objects: 1, content_chunks: 1 } } });
  const write = (obj, chunk) => writeArchive(pack, '', [
    entry('o/other', Buffer.alloc(400)),
    entry('o/' + hash(body), obj), entry('c/' + hash(raw), chunk)
  ], [], scope, () => {}, { encrypt: false });
  write(Buffer.from('fake'), compressed);
  assert.throws(fill);
  fs.unlinkSync(pack);
  write(body, zlib.deflateRawSync(Buffer.alloc(raw.length, 32)));
  assert.throws(fill);
  fs.unlinkSync(pack);
  write(body, compressed);
  // Break the unused row digest while keeping the outer checksum valid.
  const good = fs.readFileSync(pack), bad = Buffer.from(good);
  const block = 12 + bad.readUInt32LE(8);
  bad[block + 4 + bad.readUInt32LE(block)] ^= 1;
  crypto.createHash('sha256').update(bad.subarray(8, -32)).digest().copy(bad, bad.length - 32);
  fs.writeFileSync(pack, bad);
  assert.throws(fill);
  fs.writeFileSync(pack, good);
  assert.equal(fill().filled, 2);
  const result = new DatabaseSync(dbFile, { readOnly: true });
  try {
    assert.deepEqual(Buffer.from(result.prepare('SELECT body FROM objects').get().body), body);
    assert.deepEqual(Buffer.from(result.prepare('SELECT body FROM content_chunks').get().body), compressed);
  } finally { result.close(); }
});

test('changed or deleted live files prevent publication of the staged copy', t => {
  const root = fixture(t);
  for (const remove of [false, true]) {
    const src = path.join(root, 'live'), out = path.join(root, 'backup.agbackup');
    const stage = fs.mkdtempSync(path.join(root, 'stage-'));
    fs.writeFileSync(src, 'initial');
    const inv = inventory(stage, out, safeParts);
    inv.addFile('records/file', src);
    if (remove) fs.unlinkSync(src);
    else fs.appendFileSync(src, ' changed');
    assert.throws(() => writeArchive(out, '', inv.entries, [], scope, inv.validateSources, { encrypt: false }));
    assert.equal(fs.existsSync(out), false);
    assert.equal(fs.readdirSync(root).some(name => name.includes('.tmp-')), false);
  }
});
