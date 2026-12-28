'use strict';
const fs = require('node:fs'), crypto = require('node:crypto'), zlib = require('node:zlib');
const { chunkMax, createScanner, nextJS } = require('./chunk-scan');
const hash = b => crypto.hash('sha256', b);
const small = 256 * 1024;
function initObjects(db) {
  db.exec('CREATE TABLE IF NOT EXISTS object_parts(hash TEXT PRIMARY KEY, size INTEGER NOT NULL, parts TEXT NOT NULL); CREATE TABLE IF NOT EXISTS content_chunks(hash TEXT PRIMARY KEY, size INTEGER NOT NULL, body BLOB NOT NULL);');
}

// A window contains the unfinished chunk and up to another 512 KiB. Defer
// incomplete candidates until the next read, so each byte is scanned at most once.
function identify(scanner, bytes, final, whole) {
  const parts = [];
  if (scanner.next && bytes.buffer !== scanner.buffer.buffer) scanner.buffer.set(bytes);
  for (let start = 0; start < bytes.length && (final || start + chunkMax <= bytes.length);) {
    const limit = Math.min(start + chunkMax, bytes.length);
    const end = scanner.next ? scanner.next(start, limit) : nextJS(bytes, start, limit);
    const id = whole && !start && end === bytes.length ? whole : hash(bytes.subarray(start, end));
    parts.push({ end, id });
    start = end;
  }
  return parts;
}

function readBlock(fd, buffer, offset) {
  let used = 0;
  while (used < chunkMax) {
    const n = fs.readSync(fd, buffer, offset + used, chunkMax - used, null);
    if (!n) break;
    used += n;
  }
  return used;
}

// Reuse only cut positions and hashes, never content or database presence.
// Fixed read boundaries plus the SHA-256 of the entire prefix identify both
// the pending tail and the new bytes, even after short reads or file edits.
const byDatabase = new WeakMap();
let spare;
function saveParts(db, input, fd) {
  const sum = crypto.createHash('sha256'), ids = [], seen = new Set();
  const write = db.prepare('INSERT OR IGNORE INTO content_chunks VALUES (?,?,?)');
  const known = db.prepare('SELECT 1 FROM content_chunks WHERE hash=?');
  let prefixes = byDatabase.get(db);
  if (!prefixes) byDatabase.set(db, prefixes = new Map());
  const scanner = spare || createScanner();
  spare = null; // A nested save must have its own window.
  let pending = 0, size = 0;
  try {
    for (;;) {
      const n = input ? Math.min(chunkMax, input.length - size) : readBlock(fd, scanner.buffer, pending);
      const bytes = input ? input.subarray(size - pending, size + n) : scanner.buffer.subarray(0, pending + n);
      sum.update(bytes.subarray(pending));
      size += n;
      const final = n < chunkMax;
      const key = final ? sum.digest('hex') : sum.copy().digest('hex');
      // EOF also flushes a short tail. It has a distinct cache entry when
      // the file ends exactly on a read boundary.
      const token = final ? key : '+' + key;
      const cached = prefixes.get(token);
      const parts = cached || identify(scanner, bytes, final, bytes.length === size && key);
      if (!cached) {
        if (prefixes.size >= 128) prefixes.delete(prefixes.keys().next().value);
        prefixes.set(token, parts);
      }
      let start = 0;
      for (const { end, id } of parts) {
        if (!seen.has(id)) {
          if (!known.get(id)) {
            const chunk = bytes.subarray(start, end);
            // A prefix hit can outlive a rollback or deletion. Reload the
            // missing chunk before inspecting the reused scanner window.
            if (input && cached && scanner.next) scanner.buffer.set(chunk, start);
            // Reserve space for DEFLATE framing to avoid joining output
            // buffers. Both levels still produce raw DEFLATE streams.
            const body = zlib.deflateRawSync(chunk, {
              level: scanner.incompressible(start, end, bytes) ? 0 : 1,
              chunkSize: chunk.length + 256
            });
            write.run(id, end - start, body);
          }
          seen.add(id);
        }
        ids.push(id);
        start = end;
      }
      if (final) {
        db.prepare('INSERT OR IGNORE INTO object_parts VALUES (?,?,?)').run(key, size, JSON.stringify(ids));
        return key;
      }
      pending = bytes.length - start;
      if (!input && pending) scanner.buffer.copyWithin(0, start, bytes.length);
    }
  } finally {
    spare = scanner;
  }
}

function put(db, buffer) {
  if (buffer.length > small) return saveParts(db, buffer);
  const key = hash(buffer);
  db.prepare('INSERT OR IGNORE INTO objects VALUES (?,?)').run(key, buffer);
  return key;
}
function putFile(db, file, size) {
  if (size <= small) return put(db, fs.readFileSync(file));
  const fd = fs.openSync(file, 'r');
  try { return saveParts(db, null, fd); } finally { fs.closeSync(fd); }
}
// The scan worker has its own connection. Queue only small, immutable
// objects and take a writer lock for a bounded number of inserts, never
// while walking a folder, reading a file, hashing or compressing it.
function snapshotWriter(db) {
  const pending = new Map();
  let bytes = 0, insert, failed;
  function flush() {
    if (failed) throw failed;
    if (!pending.size) return;
    if (db.isTransaction) throw Error('Expected a dedicated snapshot connection');
    try {
      insert ??= db.prepare('INSERT OR IGNORE INTO objects VALUES (?,?)');
      db.exec('BEGIN IMMEDIATE');
      for (const [key, buffer] of pending) insert.run(key, buffer);
      db.exec('COMMIT');
    } catch (error) {
      // A Git walk can skip an unreadable file. A failed write batch
      // must invalidate every pending reference, including earlier files.
      failed = error;
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
    pending.clear();
    bytes = 0;
  }
  function write(file, size) {
    if (failed) throw failed;
    if (size > small) return putFile(db, file, size);
    const buffer = fs.readFileSync(file);
    if (buffer.length > small) return put(db, buffer);
    const key = hash(buffer);
    if (!pending.has(key)) {
      if (pending.size >= 64 || bytes + buffer.length > 512 * 1024) flush();
      pending.set(key, buffer);
      bytes += buffer.length;
    }
    return key;
  }
  return { write, flush };
}
function sizeOf(db, key) {
  const r = db.prepare('SELECT size FROM object_parts WHERE hash=? UNION ALL SELECT length(body) FROM objects WHERE hash=? LIMIT 1').get(key, key);
  if (!r) throw Error('저장 객체를 찾을 수 없습니다.');
  return r.size;
}
function* blocks(db, key) {
  const rec = db.prepare('SELECT size,parts FROM object_parts WHERE hash=?').get(key);
  if (!rec) {
    const row = db.prepare('SELECT body FROM objects WHERE hash=?').get(key);
    if (!row || hash(row.body) !== key) throw Error('파일 무결성 검사 실패');
    // node:sqlite owns a fresh Uint8Array for each BLOB.
    const b = row.body;
    yield b instanceof Uint8Array ? Buffer.from(b.buffer, b.byteOffset, b.byteLength) : Buffer.from(b);
    return;
  }
  const q = db.prepare('SELECT size,body FROM content_chunks WHERE hash=?');
  const sum = crypto.createHash('sha256');
  let size = 0;
  for (const id of JSON.parse(rec.parts)) {
    const row = q.get(id);
    if (!row) throw Error('누락된 파일 조각');
    // One extra byte lets zlib finish without a second output buffer.
    if (!Number.isInteger(row.size) || row.size < 0 || row.size > chunkMax)
      throw Error('파일 조각 무결성 검사 실패');
    const bytes = zlib.inflateRawSync(row.body, {
      chunkSize: Math.max(16384, row.size + 1), maxOutputLength: chunkMax
    });
    if (bytes.length !== row.size || hash(bytes) !== id) throw Error('파일 조각 무결성 검사 실패');
    sum.update(bytes);
    size += bytes.length;
    yield bytes;
  }
  if (size !== rec.size || sum.digest('hex') !== key) throw Error('파일 무결성 검사 실패');
}
function read(db, key) {
  const all = [...blocks(db, key)];
  return all.length === 1 ? all[0] : Buffer.concat(all);
}
function restore(db, key, dest) {
  const fd = fs.openSync(dest, 'wx');
  try {
    for (const bytes of blocks(db, key)) {
      let n = 0;
      while (n < bytes.length) {
        const written = fs.writeSync(fd, bytes, n, bytes.length - n, null);
        if (!written) throw Object.assign(Error('EIO: write'), { code: 'EIO' });
        n += written;
      }
    }
  } finally { fs.closeSync(fd); }
}
module.exports = { initObjects, put, putFile, snapshotWriter, sizeOf, blocks, read, restore };
