'use strict';

const fs = require('fs');
const path = require('path');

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
  function rebuild() {
    const all = [];
    for (const k of [...cache.archives.keys()].sort()) all.push(...cache.archives.get(k));
    all.push(...cache.cur.entries);
    all.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const deleted = getDeleted();
    cache.entries = deleted && Object.keys(deleted).length ? all.filter(e => !isDeleted(e.session_id, e.ts)) : all; // the records of a deleted conversation (deleteConversation)
  }
  // Is an entry of session `id` written at `ts` covered by the tombstone of a deleted conversation (sessions.deleted[id] = the time of the delete)?
  function isDeleted(id, ts) { const d = getDeleted(), t = id && d && Object.prototype.hasOwnProperty.call(d, id) ? String(d[id] || '') : ''; return !!t && String(ts || '') <= t; }
  function scanArchives() {
    const now = Date.now(); if (now - cache.lastScan < 60000) return false; cache.lastScan = now;
    let changed = false;
    try {
      for (const f of fs.readdirSync(LOG_DIR)) {
        if (!f.startsWith(LOG_BASE + '-') || !f.endsWith('.jsonl') || cache.archives.has(f)) continue;
        try { cache.archives.set(f, parseLines(fs.readFileSync(path.join(LOG_DIR, f), 'utf8'))); changed = true; } catch (e) { /* skip */ }
      }
    } catch (e) { /* folder unreachable */ }
    return changed;
  }
  function refresh() {
    let changed = scanArchives();
    let st;
    try { st = fs.statSync(LOG); } catch (e) { cache.error = T`기록 파일을 읽을 수 없음: ${LOG}`; if (changed) rebuild(); return; }
    cache.error = null;
    const cur = cache.cur;
    if (st.size < cur.size) { cur.size = 0; cur.entries = []; cur.rest = ''; changed = true; } // rotated or rewritten
    if (st.size > cur.size) {
      const fd = fs.openSync(LOG, 'r');
      try {
        const len = st.size - cur.size; const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, cur.size); cur.size = st.size;
        const parts = (cur.rest + buf.toString('utf8')).split('\n'); cur.rest = parts.pop();
        const added = parseLines(parts.join('\n')); if (added.length) { cur.entries.push(...added); changed = true; }
      } finally { fs.closeSync(fd); }
    }
    if (changed) rebuild();
  }
  function rotateIfNeeded() {
    // Keep the live file small: above 30 MB it is renamed to handoff-YYYYMMDD-HHMM.jsonl and the hooks start a fresh one.
    try {
      const st = fs.statSync(LOG); if (st.size < ROTATE_BYTES) return;
      const d = new Date(); const p = n => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
      fs.renameSync(LOG, path.join(LOG_DIR, `${LOG_BASE}-${stamp}.jsonl`));
      cache.lastScan = 0; refresh();
      console.log(`기록 파일을 분할했습니다 (${Math.round(st.size / 1048576)}MB → ${LOG_BASE}-${stamp}.jsonl)`);
    } catch (e) { /* in use; try again later */ }
  }

  return { LOG_DIR, LOG_BASE, cache, isDeleted, rebuild, refresh, rotateIfNeeded };
}

module.exports = { createSharedLog };
