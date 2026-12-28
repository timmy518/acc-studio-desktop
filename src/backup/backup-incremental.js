'use strict';
// Incremental backups. Every backup location (this PC by default, a NAS share or another disk when added) holds
//   <folder>/agentchat-backup/store/   content packs: the work DB's content rows (objects, content_chunks), each row
//                                      written once. A row is keyed by its hash and never changes, so a pack never
//                                      has to be rewritten; a point only adds the rows the location does not have yet.
//   <folder>/agentchat-backup/points/  one small archive per backup point: the work DB with those bodies emptied
//                                      (every row and key stays), the catalog, Dolt, materials, jj, project-git and the
//                                      chat records. Restoring a point fills the bodies back from the packs.
//   <folder>/agentchat-backup/full/    a complete archive now and then (weekly by default) that needs no packs.
// Retention removes old points and fulls only; files outside agentchat-backup (older backups) are never touched.
// The archive format, encryption and checks are backup-state.js's; this file only arranges what goes where.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { T } = require('../server/i18n');
const crypto = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const { DatabaseSync } = require('node:sqlite');
const { normalizeRetention } = require('../auth/secret-vault');

const LAYOUT = 'agentchat-backup';
const CONTENT_TABLES = [['objects', 'o'], ['content_chunks', 'c']];
// Bound the metadata and loader closures too, even for tiny or empty rows.
const PACK_ROWS = 16384;
const PACK_LIMIT = 256 * 1024 * 1024; // raw bytes per pack
const SMALL_PACK = 64 * 1024 * 1024;  // packs below this are merged once MERGE_AT of them exist
const MERGE_AT = 24;
const TEMP_AGE = 60 * 60 * 1000;      // a .tmp- file this old is a write cut off by a restart
const POINT_RE = /^point-(\d{8}T\d{6}Z)-[A-Za-z0-9-]+\.agbackup$/;
const FULL_RE = /^full-(\d{8}T\d{6}Z)-[A-Za-z0-9-]+\.agbackup$/;
const PACK_RE = /^pack-(\d{8}T\d{6}Z)-[A-Za-z0-9-]+\.agpack$/;
const LEGACY_RE = /^agentchat-.+\.agbackup$/; // the first layout: one full archive per turn in the folder itself

const archive = () => require('./backup-state');

function layout(directory) {
  const root = path.join(path.resolve(directory), LAYOUT);
  return { root, store: path.join(root, 'store'), points: path.join(root, 'points'), full: path.join(root, 'full') };
}

// The local location when the user has not picked one: `backups` next to the program's data
// (<data>/handoff/state → <data>/backups; a state folder of another shape → its parent's backups).
function defaultLocalBackupDir(stateDir) {
  const parent = path.dirname(path.resolve(stateDir));
  const root = path.basename(parent).toLowerCase() === 'handoff' ? path.dirname(parent) : parent;
  return path.join(root, 'backups');
}

const stamp = (date = new Date()) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
function stampTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s || '');
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}
const rand = () => crypto.randomBytes(4).toString('hex');
const safeId = v => String(v || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 12) || 'manual';
const listDir = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
function listStamped(dir, re) {
  return listDir(dir).map(name => { const m = re.exec(name); return m ? { name, time: stampTime(m[1]) } : null; })
    .filter(Boolean).sort((a, b) => (b.time - a.time) || (a.name < b.name ? 1 : -1));
}
function writeAtomicText(file, text) {
  const tmp = file + '.tmp-' + rand();
  try { fs.writeFileSync(tmp, text, { mode: 0o600 }); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}
function copyAtomic(src, dest) {
  const tmp = dest + '.tmp-' + rand();
  try { fs.copyFileSync(src, tmp); fs.renameSync(tmp, dest); }
  finally { fs.rmSync(tmp, { force: true }); }
}
// Pack entry names must pass the archive's path check; hashes are hex, anything else is hex-encoded.
const rowKey = (prefix, hash) => prefix + '/' + (/^[A-Za-z0-9]{8,128}$/.test(hash) ? hash : 'h' + Buffer.from(String(hash)).toString('hex'));

// Which content rows a location already has: the `.keys` list written next to each pack. With encryption on, the
// lists carry keyed hashes (HMAC with a key from the backup passphrase and the store's salt), so a list read on its
// own does not show which contents exist. A pack without a usable list counts as absent: its rows are written again.
function keyMode(storeDir, passphrase, encrypt) {
  if (!encrypt) return { header: '# agentchat-pack-keys v1 plain', name: k => k };
  const file = path.join(storeDir, 'store.json');
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new store */ }
  if (!meta || typeof meta.salt !== 'string' || !/^[a-f0-9]{32}$/.test(meta.salt)) {
    meta = { version: 1, salt: crypto.randomBytes(16).toString('hex') };
    writeAtomicText(file, JSON.stringify(meta) + '\n');
  }
  const key = crypto.scryptSync(passphrase, Buffer.from(meta.salt, 'hex'), 32, { N: 16384, r: 8, p: 1 });
  return { header: '# agentchat-pack-keys v1 hmac ' + meta.salt, name: k => crypto.createHmac('sha256', key).update(k).digest('hex') };
}
function readKeyIndex(storeDir, km) {
  const index = new Set();
  for (const name of listDir(storeDir)) {
    if (!PACK_RE.test(name)) continue;
    let lines;
    try { lines = fs.readFileSync(path.join(storeDir, name.replace(/\.agpack$/, '.keys')), 'utf8').split('\n'); } catch { continue; }
    if (lines[0] !== km.header) continue;
    for (let i = 1; i < lines.length; i++) if (lines[i]) index.add(lines[i]);
  }
  return index;
}

// Opens a pack end to end (whole-file checksum or authentication, then every entry's own checksum).
function checkPack(file, passphrase, keys) {
  const a = archive().openArchive(file, passphrase);
  try {
    const seen = new Set();
    for (const item of a.bundle.files) { a.readRow(item, false); seen.add(item.path); }
    a.finish();
    if (keys && (seen.size !== keys.length || keys.some(k => !seen.has(k)))) throw Error(T('조각 묶음 내용이 예상과 다릅니다: {0}', path.basename(file)));
  } finally { a.close(); }
}

function writePacks({ storeDir, items, passphrase, encrypt, km }) {
  const written = [];
  let batch = [], raw = 0;
  const flush = () => {
    if (!batch.length) return;
    const name = 'pack-' + stamp() + '-' + rand() + '.agpack';
    const file = path.join(storeDir, name);
    const entries = batch.map(it => ({ path: it.key, size: it.size, mode: 0o600, load: it.load }));
    archive().writeArchive(file, passphrase, entries, [], { version: 1, pack: true, directories: [] }, () => {}, { encrypt });
    checkPack(file, passphrase, batch.map(it => it.key));
    writeAtomicText(file.replace(/\.agpack$/, '.keys'), km.header + '\n' + batch.map(it => it.indexKey ?? km.name(it.key)).join('\n') + '\n');
    written.push({ file: name, entries: batch.length, raw, bytes: fs.statSync(file).size });
    batch = []; raw = 0;
  };
  for (const it of items) {
    if (batch.length >= PACK_ROWS || (raw && raw + it.size > PACK_LIMIT)) flush();
    batch.push(it); raw += it.size;
  }
  flush();
  return written;
}

// Full-text search indexes (FTS5, trigram) are as large as the text they index and can be rebuilt from it: a point keeps
// each table's rows as a plain table and restore builds the index again. Tables that keep their text elsewhere
// (content=…) or that a trigger refers to are left as they are.
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const FTS_DDL = /^CREATE VIRTUAL TABLE\s+"?([A-Za-z_][A-Za-z0-9_]{0,63})"?\s+USING\s+fts5\s*\(([^;]*)\)\s*$/i;
const quoteId = name => '"' + name + '"';
function dropSearchIndexes(db) {
  const triggers = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger'").all().map(r => String(r.sql || ''));
  const out = [];
  for (const { name, sql } of db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%'").all()) {
    const m = FTS_DDL.exec(String(sql || '').trim());
    if (!m || m[1] !== name || !IDENT.test(name) || /\bcontent\s*=/i.test(m[2])) continue;
    if (triggers.some(t => t.includes(name))) continue;
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(r => r.name);
    const plain = name + '__fts_rows';
    if (!columns.length || !columns.every(c => IDENT.test(c) && c !== 'fts_rowid') || db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(plain)) continue;
    db.exec(`CREATE TABLE ${quoteId(plain)} AS SELECT rowid AS fts_rowid, ${columns.map(quoteId).join(', ')} FROM ${quoteId(name)}`);
    db.exec(`DROP TABLE ${quoteId(name)}`);
    out.push({ name, sql: String(sql).trim(), plain, columns });
  }
  return out;
}
function rebuildSearchIndexes(db, list) {
  if (!Array.isArray(list)) return 0;
  for (const f of list) {
    const m = f && FTS_DDL.exec(String(f.sql || ''));
    if (!m || m[1] !== f.name || !IDENT.test(f.name) || /\bcontent\s*=/i.test(m[2]) || f.plain !== f.name + '__fts_rows' || !Array.isArray(f.columns) ||
        !f.columns.length || !f.columns.every(c => IDENT.test(c) && c !== 'fts_rowid')) throw Error(T('검색 색인 정보가 올바르지 않습니다.'));
    const cols = f.columns.map(quoteId).join(', ');
    db.exec(String(f.sql));
    db.exec(`INSERT INTO ${quoteId(f.name)}(rowid, ${cols}) SELECT fts_rowid, ${cols} FROM ${quoteId(f.plain)}`);
    db.exec(`DROP TABLE ${quoteId(f.plain)}`);
  }
  return list.length;
}

function contentRows(db) {
  const present = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
  const counts = {};
  function* scan() {
    for (const [table, prefix] of CONTENT_TABLES) {
      if (!present.has(table)) continue;
      const columns = table === 'content_chunks' ? 'hash, size AS plainSize' : 'hash';
      counts[table] = 0;
      const list = db.prepare(`SELECT ${columns}, length(body) AS size FROM ${table}`).iterate();
      for (const r of list) {
        counts[table]++;
        yield { table, hash: r.hash, plainSize: r.plainSize, size: Number(r.size) || 0, key: rowKey(prefix, r.hash) };
      }
    }
  }
  return { rows: scan(), counts, present };
}

// One backup point, written to every location in `destinations` ([{key, directory, create}]). A location that cannot
// be reached (a share that is not mounted, a disk that is unplugged) is reported and skipped; `create` lets the
// local location make its folder, an added location must already exist.
function createPoint({ stateDir, areaDir, libraryDir, catalogDir, records = null, destinations = [], passphrase = '', encryptArchive = true, trigger = null }) {
  const encrypt = encryptArchive !== false;
  if (encrypt && String(passphrase || '').length < 8) throw Error(T('백업 암호(passphrase)는 8자 이상이어야 합니다.'));
  const results = [], ready = [];
  for (const d of destinations) {
    try {
      if (!d || !d.directory || !path.isAbsolute(d.directory)) throw Error(T('백업 폴더 경로는 절대 경로여야 합니다.'));
      if (!fs.existsSync(d.directory)) {
        if (!d.create) throw Error(T('백업 폴더가 열리지 않습니다: {0}', d.directory));
        fs.mkdirSync(d.directory, { recursive: true });
      }
      if (!fs.statSync(d.directory).isDirectory()) throw Error(T('백업 폴더가 아닙니다: {0}', d.directory));
      const L = layout(d.directory);
      fs.mkdirSync(L.store, { recursive: true });
      fs.mkdirSync(L.points, { recursive: true });
      ready.push({ ...d, L });
    } catch (e) { results.push({ key: d && d.key, directory: d && d.directory, ok: false, error: e.message }); }
  }
  if (!ready.length) return { ok: false, results, trigger };
  const { stageBackup, writeArchive, openArchive } = archive();
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-point-'));
  try {
    const staged = stageBackup({ stateDir, stageDir, outputFiles: ready.map(d => d.L.root), catalogDir, libraryDir, areaDir, records, deferDb: true });
    const db = new DatabaseSync(staged.dbFile);
    let counts, fts = [], rawChunkHashes;
    try {
      // Only the private VACUUM INTO copy is open here. Keep one read snapshot for
      // the indexed body lookups, then clear bodies in this same transaction.
      db.exec('BEGIN');
      const content = contentRows(db);
      counts = content.counts;
      const getters = new Map();
      const loader = row => () => {
        let get = getters.get(row.table);
        if (!get) getters.set(row.table, get = db.prepare(`SELECT body FROM ${row.table} WHERE hash=?`));
        const found = get.get(row.hash);
        if (!found) throw Error(T('작업 기록의 조각을 찾을 수 없습니다: {0}', row.key));
        return found.body;
      };
      // Standalone chunk tables without Studio's object_parts can contain raw
      // bytes under opaque IDs. Bind those bytes to the point independently of the pack.
      const standalone = content.present.has('content_chunks') && !content.present.has('object_parts');
      // Only retain a list when it will be traversed again. In the single-store
      // Studio case the iterator feeds the pack writer directly, including counts.
      const rows = ready.length > 1 || standalone ? [...content.rows] : content.rows;
      if (counts.content_chunks && standalone) {
        rawChunkHashes = {};
        for (const row of rows) {
          if (row.table !== 'content_chunks' || row.size !== row.plainSize) continue;
          const digest = sha256(loader(row)());
          if (digest !== row.hash) rawChunkHashes[row.key] = digest;
        }
      }
      for (const d of ready) {
        try {
          const km = keyMode(d.L.store, passphrase, encrypt);
          const index = readKeyIndex(d.L.store, km);
          let newRows = 0, newBytes = 0;
          function* missing() {
            for (const row of rows) {
              // A keyed name belongs only to this destination's salt and passphrase.
              const indexKey = km.name(row.key);
              if (index.has(indexKey)) continue;
              newRows++;
              newBytes += row.size;
              yield { key: row.key, indexKey, size: row.size, load: loader(row) };
            }
          }
          d.packs = writePacks({ storeDir: d.L.store, items: missing(), passphrase, encrypt, km });
          d.newRows = newRows;
          d.newBytes = newBytes;
        } catch (e) {
          d.error = e.message;
          // A failed destination may have stopped the scan early. Preserve
          // complete result counts and propagate any source read error.
          if (rows === content.rows) {
            const retry = contentRows(db);
            for (const row of retry.rows) { /* count only */ }
            counts = retry.counts;
          }
        }
      }
      // The point keeps every row with its key; the bodies are in the packs.
      for (const [table] of CONTENT_TABLES) if (content.present.has(table)) db.exec(`UPDATE ${table} SET body = x''`);
      db.exec('COMMIT');
      fts = dropSearchIndexes(db);
      db.exec('VACUUM');
    } finally { db.close(); }
    staged.inv.addFile('work-versions.sqlite', staged.dbFile);
    const scope = { ...staged.scope, trigger, incremental: { version: 1, tables: counts, keys: encrypt ? 'hmac' : 'plain', fts, rawChunkHashes } };
    const local = path.join(stageDir, 'point.agbackup');
    const created = writeArchive(local, passphrase, staged.inv.entries, staged.doltRepos, scope, staged.inv.validateSources, { encrypt });
    const name = 'point-' + stamp() + '-' + safeId(trigger && trigger.runId) + '-' + rand() + '.agbackup';
    for (const d of ready) {
      if (d.error) { results.push({ key: d.key, directory: d.directory, ok: false, error: d.error }); continue; }
      try {
        const file = path.join(d.L.points, name);
        copyAtomic(local, file);
        openArchive(file, passphrase).close(); // the published copy passes its whole-file check
        results.push({ key: d.key, directory: d.directory, ok: true, pointFile: file, pointBytes: fs.statSync(file).size,
          packs: d.packs, newRows: d.newRows, newBytes: d.newBytes });
      } catch (e) { results.push({ key: d.key, directory: d.directory, ok: false, error: e.message }); }
    }
    return { ok: results.some(r => r.ok), format: encrypt ? 2 : 3, encrypted: encrypt, counts, fileCount: created.fileCount,
      records: staged.scope.records || null, results, trigger };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 80 });
  }
}

// A complete archive (no packs needed to restore it), copied to every location and restored there as a rehearsal.
// The newest point of the location is restored too, which reads every pack the point needs.
function createFullCopies({ stateDir, areaDir, libraryDir, catalogDir, records = null, destinations = [], passphrase = '', encryptArchive = true, trigger = null, rehearsePoint = true }) {
  const { createEncryptedBackup, verifyAndRestoreBackup } = archive();
  const results = [];
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-full-'));
  try {
    const local = path.join(stageDir, 'full.agbackup');
    const created = createEncryptedBackup({ stateDir, outputFile: local, passphrase, encryptArchive, catalogDir, libraryDir, areaDir, trigger, records });
    const name = 'full-' + stamp() + '-' + rand() + '.agbackup';
    for (const d of destinations) {
      const L = layout(d.directory);
      try {
        if (!fs.existsSync(d.directory)) throw Error(T('백업 폴더가 열리지 않습니다: {0}', d.directory));
        fs.mkdirSync(L.full, { recursive: true });
        const file = path.join(L.full, name);
        copyAtomic(local, file);
        const verified = verifyAndRestoreBackup({ backupFile: file, passphrase, dryRun: true });
        let rehearsal = null;
        const newest = rehearsePoint ? listStamped(L.points, POINT_RE)[0] : null;
        if (newest) {
          try {
            const r = verifyAndRestoreBackup({ backupFile: path.join(L.points, newest.name), passphrase, dryRun: true });
            rehearsal = { ok: !!r.ok, point: newest.name, filled: r.incremental ? r.incremental.filled : 0 };
          } catch (e) { rehearsal = { ok: false, point: newest.name, error: e.message }; }
        }
        results.push({ key: d.key, directory: d.directory, ok: !!verified.ok, fullFile: file, bytes: fs.statSync(file).size, rehearsal });
      } catch (e) { results.push({ key: d.key, directory: d.directory, ok: false, error: e.message }); }
    }
    return { ok: results.some(r => r.ok), format: created.format, results, trigger };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 80 });
  }
}

const localDay = t => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
const localDayStart = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

// Retention per location: the newest `recent` points, plus the newest point of each of the last `dailyDays` days
// (device time zone), and the newest `fullKeep` fulls. Then leftovers of cut-off writes go, and small packs are merged.
function pruneDestinations({ destinations = [], retention, passphrase = '', encryptArchive = true, now = Date.now() }) {
  const r = normalizeRetention(retention);
  const out = [];
  for (const d of destinations) {
    const L = layout(d.directory);
    const res = { key: d.key, directory: d.directory, deletedPoints: 0, deletedFulls: 0, removedTemp: 0, merged: null, error: null };
    try {
      if (!fs.existsSync(L.root)) { out.push(res); continue; }
      const points = listStamped(L.points, POINT_RE);
      const keep = new Set(points.slice(0, r.recent).map(p => p.name));
      if (r.dailyDays > 0) {
        const days = new Set(), first = localDayStart(now) - (r.dailyDays - 1) * 86400000;
        for (const p of points) {
          if (p.time < first) continue;
          const day = localDay(p.time);
          if (!days.has(day)) { days.add(day); keep.add(p.name); }
        }
      }
      for (const p of points) if (!keep.has(p.name)) { fs.rmSync(path.join(L.points, p.name), { force: true }); res.deletedPoints++; }
      for (const f of listStamped(L.full, FULL_RE).slice(r.fullKeep)) { fs.rmSync(path.join(L.full, f.name), { force: true }); res.deletedFulls++; }
      for (const dir of [L.points, L.full, L.store]) for (const name of listDir(dir)) {
        if (!/\.tmp-[A-Za-z0-9-]+$/.test(name)) continue;
        try {
          const file = path.join(dir, name);
          if (now - fs.statSync(file).mtimeMs > TEMP_AGE) { fs.rmSync(file, { force: true }); res.removedTemp++; }
        } catch { /* gone already */ }
      }
      res.merged = mergeSmallPacks({ storeDir: L.store, passphrase, encrypt: encryptArchive !== false });
    } catch (e) { res.error = e.message; }
    out.push(res);
  }
  return out;
}

// Each point adds one small pack; once MERGE_AT small packs exist they become one (or a few, PACK_LIMIT each), so a
// location keeps tens of packs, not one per turn. A pack that cannot be opened with the current passphrase stays.
function mergeSmallPacks({ storeDir, passphrase = '', encrypt = true }) {
  const names = listDir(storeDir).filter(n => PACK_RE.test(n));
  if (names.length < MERGE_AT) return null;
  const candidates = names.filter(n => {
    try { return fs.statSync(path.join(storeDir, n)).size < SMALL_PACK; }
    catch { return false; }
  });
  if (candidates.length < MERGE_AT) return null;
  const km = keyMode(storeDir, passphrase, encrypt);
  const small = candidates.filter(n => {
    try {
      const keys = fs.readFileSync(path.join(storeDir, n.replace(/\.agpack$/, '.keys')), 'utf8');
      if (!keys.startsWith(km.header + '\n')) return keys === km.header;
      // A pack full of tiny rows may be well below SMALL_PACK. Repacking it
      // would produce another full pack on every maintenance run.
      let start = km.header.length + 1;
      for (let i = 0; i < PACK_ROWS; i++) {
        if (start >= keys.length) return true;
        const end = keys.indexOf('\n', start);
        if (end < 0) return i + 1 < PACK_ROWS;
        start = end + 1;
      }
      return false;
    } catch { return false; }
  }).sort();
  if (small.length < MERGE_AT) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-merge-'));
  const mdb = new DatabaseSync(path.join(tmp, 'merge.sqlite'));
  try {
    mdb.exec('CREATE TABLE e(key TEXT PRIMARY KEY, body BLOB NOT NULL)');
    const put = mdb.prepare('INSERT OR IGNORE INTO e VALUES(?, ?)');
    const merged = [];
    for (const name of small) {
      let a;
      try { a = archive().openArchive(path.join(storeDir, name), passphrase); } catch { continue; }
      try {
        mdb.exec('BEGIN');
        for (const item of a.bundle.files) put.run(item.path, a.extractBuffer(item));
        a.finish();
        mdb.exec('COMMIT');
        merged.push(name);
      } catch { try { mdb.exec('ROLLBACK'); } catch { /* not in a transaction */ } }
      finally { a.close(); }
    }
    if (merged.length < 2) return null;
    // Read all merged rows under one lock on the private temporary database.
    mdb.exec('BEGIN');
    const get = mdb.prepare('SELECT body FROM e WHERE key=?');
    let entries = 0;
    function* items() {
      for (const row of mdb.prepare('SELECT key, length(body) AS size FROM e ORDER BY key').iterate()) {
        entries++;
        yield { key: row.key, size: Number(row.size) || 0, load: () => get.get(row.key).body };
      }
    }
    const written = writePacks({ storeDir, items: items(), passphrase, encrypt, km });
    mdb.exec('COMMIT');
    for (const name of merged) {
      fs.rmSync(path.join(storeDir, name.replace(/\.agpack$/, '.keys')), { force: true });
      fs.rmSync(path.join(storeDir, name), { force: true });
    }
    return { from: merged.length, into: written.length, entries };
  } finally {
    mdb.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 12, retryDelay: 80 });
  }
}

// Restore side: fills the emptied bodies of a restored point's work DB from the location's packs.
function fillIncremental({ dbFile, storeDir, passphrase = '', incremental }) {
  if (!incremental || incremental.version !== 1) throw Error(T('지원하지 않는 증분 백업 형식입니다.'));
  if (!storeDir || !fs.existsSync(storeDir)) throw Error(T('증분 백업의 조각 보관소를 찾을 수 없습니다: {0}', storeDir));
  const db = new DatabaseSync(dbFile);
  try {
    const { rows, counts, present } = contentRows(db);
    const need = new Map();
    for (const row of rows) need.set(row.key, row);
    for (const [table] of CONTENT_TABLES) {
      if ((counts[table] || 0) !== Number((incremental.tables || {})[table] || 0)) throw Error(T('증분 백업의 행 수가 기록과 다릅니다: {0}', table));
    }
    const update = new Map(CONTENT_TABLES.filter(([t]) => present.has(t)).map(([t]) => [t, db.prepare(`UPDATE ${t} SET body=? WHERE hash=?`)]));
    let filled = 0, used = 0;
    const unreadable = [];
    for (const name of listDir(storeDir).filter(n => PACK_RE.test(n)).sort()) {
      if (!need.size) break;
      let a;
      try { a = archive().openArchive(path.join(storeDir, name), passphrase); }
      catch (e) { unreadable.push(name + ': ' + e.message); continue; }
      let hits = 0;
      try {
        db.exec('BEGIN');
        for (const item of a.bundle.files) {
          const want = need.get(item.path);
          const { body, sha256: storedHash } = a.readRow(item, !!want);
          if (!want) continue;
          // Raw objects and standalone chunks are hashed over exactly the bytes readRow verified.
          let bytes = body, actual = storedHash, expected = want.hash;
          if (want.table === 'content_chunks') {
            if (!present.has('object_parts') && body.length === want.plainSize) {
              expected = incremental.rawChunkHashes?.[want.key] ?? want.hash;
            } else {
              // Studio hashes the original bytes before raw DEFLATE (studio-objects.js).
              try { bytes = inflateRawSync(body, { maxOutputLength: 512 * 1024 }); }
              catch { throw Error(T('조각 해시가 맞지 않습니다: {0}', item.path)); }
              actual = sha256(bytes);
            }
            if (bytes.length !== want.plainSize) throw Error(T('조각 해시가 맞지 않습니다: {0}', item.path));
          }
          if (actual !== expected) throw Error(T('조각 해시가 맞지 않습니다: {0}', item.path));
          update.get(want.table).run(body, want.hash);
          need.delete(item.path); filled++; hits++;
        }
        a.finish();
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch { /* not in a transaction */ } throw e; }
      finally { a.close(); }
      if (hits) used++;
    }
    if (need.size) {
      throw Error(T('증분 백업 조각 {0}개가 보관소에 없습니다{1}.', need.size, unreadable.length ? ' (' + T('열지 못한 조각 묶음 {0}개: {1}', unreadable.length, unreadable[0]) + ')' : ''));
    }
    db.exec('BEGIN');
    let indexes = 0;
    try { indexes = rebuildSearchIndexes(db, incremental.fts); db.exec('COMMIT'); }
    catch (e) { try { db.exec('ROLLBACK'); } catch { /* not in a transaction */ } throw e; }
    return { filled, packs: used, unreadable: unreadable.length, searchIndexes: indexes };
  } finally { db.close(); }
}

// For the status page: what a location holds (counts, bytes, newest point and full, older-layout archives).
function summarizeDestination(directory, scheduleOnly = false) {
  const out = { exists: false, points: 0, fulls: 0, packs: 0, bytes: 0, lastPoint: null, lastFull: null, legacy: { count: 0, bytes: 0 } };
  if (!directory) return out;
  try { out.exists = fs.statSync(directory).isDirectory(); } catch { return out; }
  if (!out.exists) return out;
  const L = layout(directory);
  const scan = (dir, re, fn) => {
    for (const name of listDir(dir)) {
      const m = re.exec(name);
      if (!m) continue;
      try { fn(name, fs.statSync(path.join(dir, name)), m); } catch { /* removed meanwhile */ }
    }
  };
  scan(L.points, POINT_RE, (n, st, m) => { out.points++; out.bytes += st.size; const t = stampTime(m[1]); if (!(out.lastPoint >= t)) out.lastPoint = t; });
  scan(L.full, FULL_RE, (n, st, m) => { out.fulls++; out.bytes += st.size; const t = stampTime(m[1]); if (!(out.lastFull >= t)) out.lastFull = t; });
  // The automatic full-backup schedule only needs the points and fulls. Avoid walking
  // every pack, key list and legacy archive on the server thread, especially on a NAS.
  if (scheduleOnly === true) return out;
  scan(L.store, /^pack-.+\.(?:agpack|keys)$/, (n, st) => { if (n.endsWith('.agpack')) out.packs++; out.bytes += st.size; });
  scan(directory, LEGACY_RE, (n, st) => { out.legacy.count++; out.legacy.bytes += st.size; });
  return out;
}

module.exports = {
  LAYOUT, layout, defaultLocalBackupDir, createPoint, createFullCopies, pruneDestinations, mergeSmallPacks,
  fillIncremental, summarizeDestination, listStamped, POINT_RE, FULL_RE
};
