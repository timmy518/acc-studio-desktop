'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const objects = require('../src/studio/core/studio-objects');
const { createScanner, nextJS } = require('../src/studio/core/chunk-scan');

const min = 65536, max = 524288;
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const gear = Uint32Array.from({ length: 256 }, (_, i) =>
  crypto.createHash('sha256').update('work-v1:' + i).digest().readUInt32LE(0));

// Reference the original byte-wise recurrence independently of both scanners.
function cuts(b) {
  let start = 0, roll = 0;
  const ends = [];
  for (let i = 0; i < b.length; i++) {
    roll = ((roll << 1) + gear[b[i]]) >>> 0;
    const size = i + 1 - start;
    if (size === max || (size >= min && !(roll & 0x1ffff))) {
      ends.push(start = i + 1);
      roll = 0;
    }
  }
  if (start < b.length) ends.push(b.length);
  return ends;
}
function binary(n) {
  let seed = 0x1d748ffa;
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    out[i] = seed;
  }
  return out;
}
function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE objects(hash TEXT PRIMARY KEY, body BLOB NOT NULL)');
  objects.initObjects(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunk-test-'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, src: path.join(dir, 'input'), dest: path.join(dir, 'output') };
}
function verify(db, key, bytes, split) {
  assert.equal(key, hash(bytes));
  assert.equal(objects.sizeOf(db, key), bytes.length);
  const row = db.prepare('SELECT parts FROM object_parts WHERE hash=?').get(key);
  if (split) {
    const ends = cuts(bytes);
    const ids = ends.map((end, i) => hash(bytes.subarray(ends[i - 1] || 0, end)));
    assert.equal(row.parts, JSON.stringify(ids));
  } else {
    assert.equal(row, undefined);
  }
  assert.deepEqual(objects.read(db, key), bytes);
}

test('first legal cut, final short chunks and exact 512 KiB windows match work-v1', t => {
  const { db } = setup(t);
  const s = createScanner(), bytes = binary(2 * max);
  if (typeof WebAssembly !== 'undefined' && WebAssembly.validate(Buffer.from(require('../src/studio/core/chunk-wasm'), 'base64'))) {
    assert.equal(typeof s.next, 'function');
  }
  const end = cuts(bytes)[0];
  assert.ok(end < max);
  const atMin = bytes.subarray(end - min, end - min + max);
  assert.equal(cuts(atMin)[0], min);
  for (const b of [atMin, Buffer.alloc(max, 65), bytes, bytes.subarray(12345)]) {
    s.buffer.set(b);
    let start = 0;
    for (const end of cuts(b)) {
      const limit = Math.min(b.length, start + max);
      assert.equal(nextJS(b, start, limit), end);
      if (s.next) assert.equal(s.next(start, limit), end);
      start = end;
    }
  }
  for (const n of [0, 1, min, max / 2, max / 2 + 1, max - 1, max, max + 1, 2 * max]) {
    const b = bytes.subarray(0, n);
    verify(db, objects.put(db, b), b, n > max / 2);
  }
});

test('streamed inputs keep the original manifest and restore with short reads and writes', t => {
  const { db, src, dest } = setup(t);
  const bytes = binary(5 * max + 3);
  fs.writeFileSync(src, bytes);
  const { readSync, writeSync } = fs;
  let consumed = 0;
  const read = t.mock.method(fs, 'readSync', (fd, buf, off, n, pos) => {
    assert.ok(n <= max);
    const got = readSync(fd, buf, off, Math.min(7193, n), pos);
    consumed += got;
    return got;
  });
  const key = objects.putFile(db, src, max);
  read.mock.restore();
  assert.equal(consumed, bytes.length);
  verify(db, key, bytes, true);
  const write = t.mock.method(fs, 'writeSync', (fd, buf, off, n, pos) =>
    writeSync(fd, buf, off, Math.min(8191, n), pos));
  objects.restore(db, key, dest);
  write.mock.restore();
  assert.deepEqual(fs.readFileSync(dest), bytes);
  assert.throws(() => objects.restore(db, key, dest), { code: 'EEXIST' });
  for (const data of [Buffer.alloc(0), Buffer.from('짧은 파일'), Buffer.alloc(max, '한글 and English')]) {
    fs.writeFileSync(src, data);
    verify(db, objects.putFile(db, src, max), data, true);
  }
});

test('warm prefixes recheck storage after rollback, deletion, and same-size edits', t => {
  const { db, src } = setup(t);
  const bytes = Buffer.alloc(16 * max, 65);
  const deflate = t.mock.method(zlib, 'deflateRawSync');
  fs.writeFileSync(src, bytes);
  db.exec('BEGIN');
  const key = objects.putFile(db, src, bytes.length);
  db.exec('ROLLBACK');
  assert.equal(deflate.mock.callCount(), 1);
  assert.equal(objects.put(db, bytes), key);
  assert.equal(objects.putFile(db, src, bytes.length), key);
  assert.equal(deflate.mock.callCount(), 2);
  db.exec('DELETE FROM content_chunks');
  assert.throws(() => objects.read(db, key), /누락/);
  assert.equal(objects.putFile(db, src, bytes.length), key);
  assert.equal(deflate.mock.callCount(), 3);
  assert.deepEqual(objects.read(db, key), bytes);
  bytes[bytes.length - 3] ^= 1;
  fs.writeFileSync(src, bytes);
  const changed = objects.putFile(db, src, bytes.length);
  assert.notEqual(changed, key);
  verify(db, changed, bytes, true);
  assert.equal(deflate.mock.callCount(), 4);
});

test('read errors close the file, publish no object, and permit a retry', t => {
  const { db, src } = setup(t);
  const bytes = binary(3 * max);
  fs.writeFileSync(src, bytes);
  const readSync = fs.readSync;
  let descriptor, count = 0;
  const read = t.mock.method(fs, 'readSync', (fd, ...args) => {
    descriptor = fd;
    if (++count === 2) throw Error('injected read error');
    return readSync(fd, ...args);
  });
  assert.throws(() => objects.putFile(db, src, bytes.length), /injected read/);
  read.mock.restore();
  assert.throws(() => fs.fstatSync(descriptor), { code: 'EBADF' });
  assert.equal(db.prepare('SELECT count(*) n FROM object_parts').get().n, 0);
  verify(db, objects.putFile(db, src, bytes.length), bytes, true);
});

test('a stalled restore fails and closes its output descriptor', t => {
  const { db, dest } = setup(t);
  const key = objects.put(db, Buffer.from('data'));
  let descriptor;
  const write = t.mock.method(fs, 'writeSync', fd => { descriptor = fd; return 0; });
  assert.throws(() => objects.restore(db, key, dest), { code: 'EIO' });
  write.mock.restore();
  assert.throws(() => fs.fstatSync(descriptor), { code: 'EBADF' });
});

test('corrupt rows, manifests and oversized DEFLATE output never pass integrity checks', t => {
  const { db, dest } = setup(t);
  const small = Buffer.from('immutable');
  const key = objects.put(db, small);
  objects.read(db, key).fill(0);
  assert.deepEqual(objects.read(db, key), small);
  db.exec("UPDATE objects SET body=x'01'");
  assert.throws(() => objects.read(db, key), /무결성/);
  const data = binary(2 * max);
  const id = objects.put(db, data);
  const parts = JSON.parse(db.prepare('SELECT parts FROM object_parts').get().parts);
  for (const [sql, arg] of [
    ['UPDATE object_parts SET size=?', 1],
    ['UPDATE object_parts SET parts=?', JSON.stringify(parts.toReversed())],
    ['UPDATE object_parts SET parts=?', '['],
    ['UPDATE content_chunks SET size=?', 0],
    ['UPDATE content_chunks SET body=?', zlib.deflateRawSync(Buffer.alloc(max + 1))],
    ['UPDATE content_chunks SET body=?', Buffer.from([255])]
  ]) {
    db.exec('BEGIN');
    db.prepare(sql).run(arg);
    assert.equal(objects.put(db, data), id);
    assert.throws(() => objects.read(db, id));
    db.exec('ROLLBACK');
  }
  db.exec('UPDATE object_parts SET size=size+1');
  assert.throws(() => objects.restore(db, id, dest), /무결성/);
});
