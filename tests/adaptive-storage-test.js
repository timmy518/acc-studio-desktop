'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const objects = require('../src/studio/core/studio-objects');
const { createScanner, chunkMax } = require('../src/studio/core/chunk-scan');

const jitless = process.execArgv.includes('--jitless') || /(?:^|\s)--jitless(?:\s|$)/.test(process.env.NODE_OPTIONS || '');

function binary(n) {
  const bytes = Buffer.alloc(n);
  let x = 0x46b1ab39;
  for (let i = 0; i < n; i++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    bytes[i] = x;
  }
  return bytes;
}
function fallback() {
  if (typeof WebAssembly === 'undefined') return createScanner();
  const wasm = globalThis.WebAssembly;
  try {
    globalThis.WebAssembly = undefined;
    return createScanner();
  } finally { globalThis.WebAssembly = wasm; }
}
function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE objects(hash TEXT PRIMARY KEY, body BLOB NOT NULL)');
  objects.initObjects(db);
  return db;
}

test('both scanners inspect unaligned repeats, mixed regions and the short final histogram', () => {
  const scan = createScanner(), js = fallback();
  assert.equal(js.next, null);
  const random = binary(chunkMax);
  const reduced = Buffer.from(random);
  for (let i = 0; i < reduced.length; i++) {
    if (reduced[i] >= 252) reduced[i] = random[(i + 51) % random.length] % 252;
  }
  const mixed = Buffer.from(random);
  mixed.fill(random.subarray(0, 16001), 75001, 122003);
  // Complementary alphabets would look uniform if the last 2 KiB were
  // folded into the preceding block.
  const tail = binary(65536 + 2048);
  for (let i = 65536 - 2048; i < tail.length; i++) tail[i] = (tail[i] & 127) | (i < 65536 ? 0 : 128);
  for (const [data, expected] of [
    [random, !jitless], [random.subarray(0, 65535), false],
    [Buffer.alloc(chunkMax, random.subarray(0, 16001)), false],
    [Buffer.alloc(chunkMax, random.subarray(0, 32001)), false],
    [Buffer.alloc(chunkMax, 'const value = 123;\n'), false], [mixed, false], [tail, false], [reduced, false]
  ]) {
    for (const engine of [scan, js]) {
      // Exercise the exact end of the allocated window as well as odd offsets.
      for (const start of [7, engine.buffer.length - data.length]) {
        engine.buffer.set(data, start);
        assert.equal(!!engine.incompressible(start, start + data.length), expected);
      }
    }
  }
});

test('new bodies remain raw DEFLATE, legacy rows survive deduplication, damage fails validation', t => {
  const db = setup(t), data = binary(2 * chunkMax + 17);
  const key = objects.put(db, data);
  assert.equal(key, crypto.hash('sha256', data));
  const rows = db.prepare('SELECT hash, size, body FROM content_chunks').all();
  const replace = db.prepare('UPDATE content_chunks SET body=? WHERE hash=?');
  let saved = 0;
  const old = [];
  for (const row of rows) {
    const bytes = zlib.inflateRawSync(row.body, { maxOutputLength: chunkMax });
    assert.equal(bytes.length, row.size);
    assert.equal(crypto.hash('sha256', bytes), row.hash);
    const legacy = zlib.deflateRawSync(bytes, { level: 1 });
    assert.ok(row.body.length <= legacy.length);
    saved += legacy.length - row.body.length;
    old.push([legacy, row.hash]);
  }
  if (jitless) assert.equal(saved, 0);
  else assert.ok(saved > 0);
  assert.deepEqual(objects.read(db, key), data);
  const first = rows.find(r => r.size >= 65536);
  const damaged = Buffer.from(first.body);
  damaged[damaged.length >>> 1] ^= 1;
  replace.run(damaged, first.hash);
  assert.throws(() => objects.read(db, key));
  for (const row of old) replace.run(...row);
  assert.equal(objects.put(db, data), key);
  assert.deepEqual(objects.read(db, key), data);
  const get = db.prepare('SELECT body FROM content_chunks WHERE hash=?');
  for (const [body, hash] of old) assert.deepEqual(Buffer.from(get.get(hash).body), body);
});

test('a cached prefix after rollback cannot classify stale scanner bytes', t => {
  const db = setup(t), bytes = Buffer.alloc(chunkMax, binary(16001));
  const get = db.prepare('SELECT hash, body FROM content_chunks ORDER BY hash');
  db.exec('BEGIN');
  const key = objects.put(db, bytes), saved = get.all();
  db.exec('ROLLBACK');
  assert.ok(saved.reduce((n, r) => n + r.body.length, 0) < bytes.length / 2);
  db.exec('BEGIN');
  objects.put(db, binary(chunkMax));
  db.exec('ROLLBACK');
  assert.equal(objects.put(db, bytes), key);
  assert.deepEqual(get.all(), saved);
  assert.deepEqual(objects.read(db, key), bytes);
});
