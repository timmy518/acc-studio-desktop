'use strict';

const fs = require('fs');
const { randomUUID } = require('node:crypto');
const path = require('path');

// Only arrays published here have the append-or-replace guarantee. Other
// callers can supply ordinary, mutable arrays to the conversation factories.
const selectors = new WeakMap();
const selectorFor = entries => selectors.get(entries);

function createSharedLog({ LOG, T, getDeleted }) {
  // ---------- shared log: current file (incremental) + rotated archives (handoff-*.jsonl) ----------
  const LOG_DIR = path.dirname(LOG);
  const LOG_BASE = path.basename(LOG, '.jsonl');
  const ROTATE_BYTES = 30 * 1024 * 1024;
  const cache = { entries: [], error: null, archives: new Map(), cur: { size: 0, rest: '', entries: [] }, lastScan: 0 };
  function parseLines(text) {
    const out = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (!e?.ts) continue;
        if (Object.hasOwn(e, 'agent') && (typeof e.agent !== 'string' || !/^[a-z0-9_.-]{1,40}$/i.test(e.agent))) e.agent = 'unknown';
        out.push(e);
      } catch { /* skip malformed records */ }
    }
    return out;
  }
  // A rebuild replaces the visible array. Normal appends extend the sorted
  // suffix only. Positions are local to this reader, never persisted to the NAS.
  const compare = (a, b) => String(a.ts).localeCompare(String(b.ts));
  let positions, lexical, deletedState;
  function index(i) {
    const id = cache.entries[i].session_id;
    let rows = positions.get(id);
    if (!rows) positions.set(id, rows = []);
    rows.push(i);
  }
  function publish(e) {
    if (isDeleted(e.session_id, e.ts)) return;
    const list = cache.entries;
    if (lexical && list.length && String(list.at(-1).ts) > String(e.ts)) lexical = false;
    list.push(e);
    if (positions) index(list.length - 1);
  }
  // Opaque cursors point into the current append-only file, not the sorted
  // view. A writer on a different clock can append an older or equal timestamp.
  // No log data is kept here. Replacement, rotation or deletion discards all
  // offsets and callers can resume using the original timestamp protocol.
  const offsets = new Map();
  let latest;
  cache.feed = function feed(cursor) {
    const entries = cache.cur.entries;
    const from = offsets.get(cursor);
    if (offsets.get(latest) !== entries.length) {
      if (offsets.size >= 512) offsets.delete(offsets.keys().next().value);
      latest = randomUUID();
      offsets.set(latest, entries.length);
    }
    if (from == null || from > entries.length) return { cursor: latest };
    const added = [];
    for (let i = from; i < entries.length; i++) {
      const e = entries[i];
      if (!isDeleted(e.session_id, e.ts)) added.push(e);
    }
    if (added.length > 1) added.sort(compare);
    return { cursor: latest, added };
  };
  function rebuild() {
    offsets.clear();
    reorder();
  }
  function reorder() {
    const all = [];
    for (const k of [...cache.archives.keys()].sort()) for (const e of cache.archives.get(k)) all.push(e);
    for (const e of cache.cur.entries) all.push(e);
    all.sort(compare);
    positions = null;
    lexical = true;
    deletedState = JSON.stringify(getDeleted());
    selectors.delete(cache.entries);
    cache.entries = [];
    selectors.set(cache.entries, cache.select);
    for (const e of all) publish(e);
  }
  function append(added) {
    if (!added.length) return;
    const list = cache.entries;
    // Equal timestamps are stable (archive name, then original file order).
    let last = list.at(-1);
    for (const e of added) {
      if (last && compare(last, e) > 0) return reorder();
      last = e;
    }
    for (const e of added) publish(e);
  }
  cache.select = function select(members, since = '', limit = Infinity) {
    const list = cache.entries;
    let start = 0;
    if (since) {
      // The API uses strict string comparison while the historical sort is
      // locale-aware. Arbitrary legacy timestamps need the original predicate.
      if (!lexical) return list.filter(e => (!members || members.has(e.session_id)) && String(e.ts) > since).slice(-limit);
      let end = list.length;
      while (start < end) {
        const mid = Math.floor((start + end) / 2);
        if (String(list[mid].ts) > since) end = mid;
        else start = mid + 1;
      }
    }
    if (!members) return list.slice(Math.max(start, list.length - Math.trunc(limit)));
    if (start === list.length) return [];
    if (!positions) {
      positions = new Map();
      for (let i = 0; i < list.length; i++) index(i);
    }
    // Keep original positions for ties across linked sessions. A large
    // conversation is cheaper to filter than to sort again.
    let total = 0;
    const buckets = [];
    for (const id of members) {
      const rows = positions.get(id);
      if (rows) { buckets.push(rows); total += Math.min(rows.length, limit); }
    }
    if (buckets.length > 1 && total > (list.length - start) / 4) {
      const out = [];
      for (let i = list.length - 1; i >= start && out.length < Math.trunc(limit); i--) {
        if (members.has(list[i].session_id)) out.push(list[i]);
      }
      return out.reverse();
    }
    const selected = [];
    for (const rows of buckets) {
      for (let i = rows.length - 1; i >= 0 && i >= rows.length - Math.trunc(limit) && rows[i] >= start; i--) selected.push(rows[i]);
    }
    if (buckets.length > 1) selected.sort((a, b) => b - a);
    return selected.slice(0, limit).reverse().map(i => list[i]);
  };

  // Is an entry of session id covered by its deletion timestamp?
  function isDeleted(id, ts) { const d = getDeleted(), t = id && d && Object.prototype.hasOwnProperty.call(d, id) ? String(d[id] || '') : ''; return !!t && String(ts || '') <= t; }
  const sameFile = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
  const unchanged = (a, b) => sameFile(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
  const archives = new Map();
  function scanArchives(force) {
    const now = Date.now();
    if (!force && cache.lastScan && now >= cache.lastScan && now - cache.lastScan < 60000) return false;
    let names;
    try { names = new Set(fs.readdirSync(LOG_DIR).filter(f => f.startsWith(LOG_BASE + '-') && f.endsWith('.jsonl'))); }
    catch { cache.lastScan = 0; return false; }
    let changed = false;
    cache.lastScan = now;
    for (const f of archives.keys()) {
      if (names.has(f)) continue;
      archives.delete(f);
      cache.archives.delete(f);
      changed = true;
    }
    for (const f of names) {
      const file = path.join(LOG_DIR, f);
      try {
        const st = fs.statSync(file);
        const old = cache.archives.has(f) && archives.get(f);
        if (old && unchanged(old.stat, st)) continue;
        const data = fs.readFileSync(file);
        if (data.length !== st.size || !unchanged(st, fs.statSync(file))) { cache.lastScan = 0; continue; }
        // A legacy archive can end without LF. If an existing file is being
        // extended in place, confirm that unterminated tail on the next scan.
        if (old && sameFile(old.stat, st) && st.size > old.stat.size && data.at(-1) !== 10 && !unchanged(old.pending, st)) {
          old.pending = st;
          continue;
        }
        cache.archives.set(f, parseLines(data.toString('utf8')));
        archives.set(f, { stat: st });
        changed = true;
      } catch { cache.lastScan = 0; } // retain the last complete read, retry on recovery
    }
    return changed;
  }
  function readRange(fd, offset, length) {
    const bytes = Buffer.allocUnsafe(length);
    for (let n = 0; n < length;) {
      const read = fs.readSync(fd, bytes, n, length - n, offset + n);
      if (!read) throw new Error('short read');
      n += read;
    }
    return bytes;
  }
  function readCurrent(st) {
    const cur = cache.cur;
    const fd = fs.openSync(LOG, 'r');
    try {
      if (!unchanged(st, fs.fstatSync(fd))) throw new Error('log changed');
      // Recheck the previous boundary. A truncate followed by rapid growth
      // may already have passed our offset by the next poll.
      let extend = sameFile(cur.stat, st) && st.size > cur.size;
      let data;
      if (extend) {
        data = readRange(fd, cur.size - cur.tail.length, st.size - cur.size + cur.tail.length);
        extend = data.subarray(0, cur.tail.length).equals(cur.tail);
        if (extend && cur.size > cur.tail.length) extend = readRange(fd, 0, cur.head.length).equals(cur.head);
      }
      if (!extend) data = readRange(fd, 0, st.size);
      if (!unchanged(st, fs.fstatSync(fd))) throw new Error('log changed');
      const head = extend && cur.size > cur.tail.length ? cur.head : Buffer.from(data.subarray(0, 4096));
      const tail = Buffer.from(data.subarray(-4096));
      let bytes = extend ? data.subarray(cur.tail.length) : data;
      if (extend && cur.rest.length) bytes = Buffer.concat([cur.rest, bytes]);
      const end = bytes.lastIndexOf(10) + 1;
      const added = parseLines(bytes.toString('utf8', 0, end));
      // Keep raw bytes until LF, including a possible split UTF-8 character.
      const rest = Buffer.from(bytes.subarray(end));
      const entries = extend ? cur.entries : [];
      for (const e of added) entries.push(e);
      cache.cur = { size: st.size, stat: st, head, tail, rest, entries };
      return extend ? added : null;
    } finally { fs.closeSync(fd); }
  }
  function refresh() {
    let st, missing = false;
    try { st = fs.statSync(LOG); } catch (e) { missing = e.code === 'ENOENT'; }
    const cur = cache.cur;
    let added = [], changed = false;
    if (st && !unchanged(cur.stat, st)) {
      try {
        added = readCurrent(st);
        changed = !added;
      } catch { st = null; } // retry from the previous complete snapshot
    }
    cache.error = st ? null : T`기록 파일을 읽을 수 없음: ${LOG}`;
    // Look for a renamed live log immediately, even during the gap before
    // the next writer creates it. Never publish the old live copy twice.
    const removed = missing && !!cur.stat;
    const scanned = scanArchives(removed || (changed && !!cur.stat));
    // One unrelated unreadable archive can force a retry even when the
    // rotated file itself has already been read. Drop that live copy too.
    const archived = scanned && cache.cur.stat?.ino &&
      [...archives.values()].some(a => sameFile(a.stat, cache.cur.stat));
    if ((removed && cache.lastScan) || archived) {
      cache.cur = { size: 0, rest: '', entries: [] };
      changed = true;
    }
    if (changed || scanned || deletedState !== JSON.stringify(getDeleted())) rebuild();
    else append(added);
  }
  function rotateIfNeeded() {
    // Keep the live file small: above 30 MB it is renamed to handoff-YYYYMMDD-HHMM.jsonl and the hooks start a fresh one.
    try {
      const st = fs.statSync(LOG); if (st.size < ROTATE_BYTES) return;
      const d = new Date(); const p = n => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
      let name = `${LOG_BASE}-${stamp}.jsonl`;
      for (let i = 1; fs.existsSync(path.join(LOG_DIR, name)); i++) name = `${LOG_BASE}-${stamp}-${i}.jsonl`;
      fs.renameSync(LOG, path.join(LOG_DIR, name));
      cache.lastScan = 0; refresh();
      console.log(`기록 파일을 분할했습니다 (${Math.round(st.size / 1048576)}MB → ${name})`);
    } catch (e) { /* in use; try again later */ }
  }

  return { LOG_DIR, LOG_BASE, cache, isDeleted, rebuild, refresh, rotateIfNeeded };
}

module.exports = { createSharedLog, selectorFor };
