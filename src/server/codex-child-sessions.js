'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { redactSecrets } = require('../studio/ops/studio-context-index');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const rolloutId = file => file.match(/([0-9a-f-]{36})\.jsonl$/i)?.[1];
const safeText = (value, limit) => redactSecrets(String(value || '')).text.slice(0, limit);

// Only a native child marker establishes ancestry. An ordinary user fork can have a parent ID too.
function childMetadata(meta) {
  const spawn = meta?.source?.subagent?.thread_spawn;
  if (!spawn) return null;
  const parent = spawn.parent_thread_id || meta.parent_thread_id;
  if (!uuid.test(meta.id) || !uuid.test(parent) || meta.id === parent) return null;
  const label = (spawn.agent_path || meta.agent_path || '').split('/').filter(Boolean).pop();
  return { id: meta.id, parent, name: safeText(label || meta.agent_nickname || '보조 에이전트', 120) };
}

function readMetadata(file) {
  // Session identity is in the first JSONL record. Avoid loading the transcript into memory.
  const fd = fs.openSync(file, 'r');
  try {
    const parts = [];
    for (let bytes = 0; bytes < 2 * 1024 * 1024;) {
      const buf = Buffer.allocUnsafe(16384);
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const end = buf.subarray(0, n).indexOf(10);
      parts.push(buf.subarray(0, end < 0 ? n : end));
      bytes += n;
      if (end >= 0 || n < buf.length) break;
    }
    const row = JSON.parse(Buffer.concat(parts).toString('utf8'));
    return row.type === 'session_meta' ? row.payload : null;
  } finally { fs.closeSync(fd); }
}

// A thread's rollout can disappear while its shared log entries remain. Codex's
// thread database also stores the review source. Watch its WAL for recent rows.
function guardianThreadsFromState(dir, cache) {
  if (!dir) return new Set();
  let db;
  try {
    const versions = fs.readdirSync(dir).map(name => /^state_(\d+)\.sqlite$/.exec(name)).filter(Boolean);
    if (!versions.length) return new Set();
    versions.sort((a, b) => Number(b[1]) - Number(a[1]));
    const file = path.join(dir, versions[0][0]);
    const main = fs.statSync(file);
    const wal = fs.statSync(file + '-wal', { throwIfNoEntry: false });
    const stamp = [file, main.ino, main.mtimeMs, main.size, wal?.mtimeMs, wal?.size].join('|');
    if (cache.stamp !== stamp) {
      db = new (require('node:sqlite').DatabaseSync)(file, { readOnly: true });
      const rows = db.prepare("SELECT id FROM threads WHERE CASE WHEN json_valid(source) THEN json_extract(source, '$.subagent.other') END = 'guardian'").all();
      cache.ids = new Set(rows.map(row => row.id));
      cache.stamp = stamp;
    }
  } catch { /* Missing, busy or older database: rollout headers remain available. */ }
  finally { if (db) db.close(); }
  return cache.ids;
}

// A first scan can touch thousands of rollouts. Prime the same small
// metadata entries with bounded asynchronous reads. The real refresh still
// enumerates folders, verifies each stamp and decides visibility and order.
const fileStamp = st => [st.dev, st.ino, st.birthtimeMs, st.mtimeMs, st.ctimeMs, st.size].join('|');

function header(meta, id, mtime, size) {
  const verified = meta?.id === id;
  return {
    mtime, size, child: verified ? childMetadata(meta) : null,
    guardian: verified && meta.source != null ? meta.source?.subagent?.other === 'guardian' : undefined,
  };
}

async function loadHeader(file, id) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const st = await handle.stat();
    if (!st.isFile()) return;
    const parts = [];
    for (let bytes = 0; bytes < 2 * 1024 * 1024;) {
      const buf = Buffer.allocUnsafe(16384);
      const { bytesRead: n } = await handle.read(buf, 0, buf.length, null);
      if (!n) break;
      const end = buf.subarray(0, n).indexOf(10);
      parts.push(buf.subarray(0, end < 0 ? n : end));
      bytes += n;
      if (end >= 0 || n < buf.length) break;
    }
    const row = JSON.parse(Buffer.concat(parts).toString('utf8'));
    const entry = header(row.type === 'session_meta' ? row.payload : null, id, st.mtimeMs, st.size);
    entry.stamp = fileStamp(st);
    return entry;
  } finally { await handle.close(); }
}

class ChildSessions {
  constructor() {
    this.headers = new Map();
    this.children = new Map();
    this.guardians = new Set();
    this.guardianState = { stamp: null, ids: new Set() };
  }

  async preload(dirs, budget = 3500) {
    const current = this.headers;
    if (current.size) return;
    const end = performance.now() + budget;
    const active = () => this.headers === current && performance.now() < end;
    const files = [];
    async function walk(dir, depth) {
      if (!active()) return;
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.isDirectory() && depth < 4) await walk(path.join(dir, e.name), depth + 1);
        else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) {
          const id = rolloutId(e.name);
          if (id) files.push([path.join(dir, e.name), id]);
        }
      }
    }
    for (const dir of dirs) await walk(dir, 0);
    let index = 0;
    async function load() {
      while (active() && index < files.length) {
        const [file, id] = files[index++];
        try {
          const entry = await loadHeader(file, id);
          if (entry && active()) current.set(file, entry);
        } catch { /* A live refresh will retry missing or incomplete rows. */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(files.length, 8) }, load));
  }

  refresh(files, stateDir) {
    const guardians = new Set(guardianThreadsFromState(stateDir, this.guardianState));
    const headers = new Map(), children = new Map(), parents = new Set();
    for (const { f, mtime, size } of files) {
      const id = rolloutId(f);
      if (!id) continue;
      let entry = this.headers.get(f);
      if (!entry || entry.mtime !== mtime || entry.size !== size) {
        try {
          entry = header(readMetadata(f), id, mtime, size);
        } catch { continue; } // A new rollout may still be writing its header.
      }
      headers.set(f, entry);
      if (entry.guardian === true) guardians.add(id);
      else if (entry.guardian === false) guardians.delete(id);
      if (entry.child && !children.has(id)) {
        entry.child.file = f;
        entry.child.last_ts = new Date(mtime).toISOString();
        children.set(id, entry.child);
        parents.add(entry.child.parent);
      }
    }
    this.headers = headers;
    this.children = children;
    this.guardians = guardians;
    return parents;
  }

  lineage(id) {
    const seen = new Set();
    while (this.children.has(id)) {
      if (seen.has(id)) return null;
      seen.add(id);
      id = this.children.get(id).parent;
    }
    return { ancestor: id, depth: seen.size };
  }

  byConversation(rootOf) {
    const groups = new Map();
    for (const { id, parent, name, last_ts } of this.children.values()) {
      const lineage = this.lineage(id);
      if (!lineage) continue;
      const root = rootOf(lineage.ancestor);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push({ id, parent, name, last_ts, depth: lineage.depth });
    }
    return groups;
  }
}

// Expose selected work events, never the raw rollout, tool payloads or reasoning records.
function workEvent(row, id) {
  const p = row.payload || {};
  if (p.thread_id && p.thread_id !== id) return null;
  let title, detail = '';
  if (row.type === 'event_msg') {
    if (p.type === 'task_started') title = '작업 시작';
    if (p.type === 'task_complete') title = '작업 완료';
    if (p.type === 'turn_aborted') title = '작업 중단';
    if (p.type === 'item_completed') {
      const item = p.item || {};
      if (item.type === 'CommandExecution') {
        title = '명령 실행' + (Number.isInteger(item.exit_code) ? ' · 종료 코드 ' + item.exit_code : '');
        // Parsed commands carry file names separately from raw shell arguments and output.
        detail = (item.parsed_cmd || []).map(cmd => [cmd.type, cmd.path || cmd.name].filter(Boolean).join(' ')).join('\n');
      }
      if (item.type === 'FileChange') {
        title = '파일 변경' + (item.status ? ' · ' + item.status : '');
        detail = Object.keys(item.changes || {}).join('\n');
      }
    }
  }
  if (row.type === 'response_item') {
    if (p.type === 'message' && p.role === 'assistant' && (!p.channel || ['commentary','final'].includes(p.channel)) && (!p.phase || ['commentary', 'final_answer'].includes(p.phase))) {
      title = p.phase === 'final_answer' ? '최종 답변' : '에이전트 메시지';
      detail = (p.content || []).filter(x => x.type === 'output_text').map(x => x.text).join('\n');
      if (!detail) return null;
    }
    if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      title = '도구 호출';
      detail = [p.namespace, p.name].filter(Boolean).join('.');
    }
    if (p.type === 'agent_message') {
      const message = (p.content || []).filter(x => x.type === 'input_text').map(x => x.text).join('');
      const payload = message.indexOf('Payload:\n');
      if (payload >= 0) {
        title = message.startsWith('Message Type: NEW_TASK') ? '위임받은 작업' : '에이전트 간 메시지';
        detail = message.slice(payload + 9).trim();
      }
    }
  }
  if (!title) return null;
  const clean = safeText(detail, 12001);
  return { time: row.timestamp, title: safeText(title, 160), detail: clean.length > 12000 ? clean.slice(0, 12000) + '…' : clean };
}

// Iterate complete lines with byte-accurate offsets, including CRLF and split UTF-8 characters.
async function* rolloutLines(file, start, size) {
  if (start >= size) return;
  let pending = [], length = 0;
  for (let offset = start; offset < size;) {
      const block = Buffer.allocUnsafe(Math.min(64 * 1024, size - offset));
      const { bytesRead } = await file.read(block, 0, block.length, offset);
      if (!bytesRead) break;
      offset += bytesRead;
      const chunk = block.subarray(0, bytesRead);
      let pos = 0;
      while (pos < chunk.length) {
        const lf = chunk.indexOf(10, pos);
        const end = lf < 0 ? chunk.length : lf;
        length += end - pos;
        const oversized = length > 4 * 1024 * 1024;
        if (!oversized) pending.push(chunk.subarray(pos, end));
        if (lf < 0) break;
        const next = start + length + 1;
        let row = null;
        if (!oversized) {
          try { row = JSON.parse(Buffer.concat(pending).toString('utf8')); } catch { /* malformed record */ }
        }
        yield { start, next, row, oversized };
        start = next; pos = lf + 1; pending = []; length = 0;
      }
  }
}

async function ownWorkStart(child, file, size) {
  if (child.startPosition !== undefined) return child.startPosition;
  let index = 0;
  for await (const { start, row } of rolloutLines(file, 0, size)) {
    if (index++ === 0) {
      if (row?.type !== 'session_meta' || row.payload.id !== child.id) throw Error('session mismatch');
      continue;
    }
    // A native fork may replay complete parent turns, even task_started events.
    // A clean child starts immediately. In a replay wait for this thread's own marker.
    if ((index === 2 && row?.type === 'event_msg' && row.payload?.type === 'task_started') ||
        (row?.type === 'event_msg' && row.payload?.thread_id === child.id)) {
      child.startPosition = start;
      return start;
    }
  }
  return null; // New child, no own events yet.
}

// What the helper used: the last token_count event of its rollout (total_token_usage is the thread's running total; input_tokens
// includes the cached part) and the model its last turn_context names. Read from the end of the file, kept while size and time match.
const totalsCache = new Map();
function tokenTotals(child) {
  let st; try { st = fs.statSync(child.file); } catch { return null; }
  const hit = totalsCache.get(child.file);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.totals;
  let totals = null, model = '';
  try {
    const fd = fs.openSync(child.file, 'r');
    try {
      for (const span of [256 * 1024, 4 * 1024 * 1024]) {
        const n = Math.min(span, st.size), buf = Buffer.alloc(n);
        fs.readSync(fd, buf, 0, n, st.size - n);
        const lines = buf.toString('utf8').split('\n');
        for (let i = lines.length - 1; i >= (n < st.size ? 1 : 0) && !(totals && model); i--) {
          const l = lines[i];
          if (!totals && l.includes('"token_count"')) { try { const p = JSON.parse(l).payload || {}; const u = p.info && p.info.total_token_usage; if (u) totals = { input: Math.max(0, Number(u.input_tokens || 0) - Number(u.cached_input_tokens || 0)), cached: Number(u.cached_input_tokens || 0), cache_write: Number(u.cache_write_input_tokens || 0), output: Number(u.output_tokens || 0), at: JSON.parse(l).timestamp || null }; } catch { /* a line cut by the window */ } }
          if (!model && l.includes('"turn_context"')) { const m = l.match(/"model":"([^"]+)"/); if (m) model = m[1]; }
        }
        if ((totals && model) || n === st.size) break;
      }
    } finally { fs.closeSync(fd); }
  } catch { /* unreadable: no figures */ }
  if (totals) totals.model = model;
  totalsCache.set(child.file, { size: st.size, mtime: st.mtimeMs, totals });
  while (totalsCache.size > 500) totalsCache.delete(totalsCache.keys().next().value);
  return totals;
}

async function readWorkPage(child, cursor = 0) {
  const file = await fs.promises.open(child.file, 'r');
  try {
    const { size } = await file.stat();
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > size) throw new RangeError('invalid cursor');
    const tok = tokenTotals(child);
    const info = { agent: 'codex', ...(tok ? { model: tok.model || '', usage: { input: tok.input, cached: tok.cached, cache_write: tok.cache_write, output: tok.output } } : {}) };
    const floor = await ownWorkStart(child, file, size);
    if (floor === null) return { events: [], cursor: 0, more: false, info };
    const start = Math.max(floor, cursor);
    if (cursor > floor) {
      const byte = Buffer.alloc(1);
      await file.read(byte, 0, 1, cursor - 1);
      if (byte[0] !== 10) throw new RangeError('invalid cursor');
    }
    let next = start;
    const events = [];
    for await (const line of rolloutLines(file, start, size)) {
      next = line.next;
      const event = line.oversized ? { title: '대용량 기록 · 미리보기 생략', detail: '', time: null }
        : line.row && workEvent(line.row, child.id);
      if (event) events.push(event);
      if (events.length >= 80 || next - start >= 4 * 1024 * 1024) return { events, cursor: next, more: next < size, info };
    }
    return { events, cursor: next, more: false, info };
  } finally { await file.close(); }
}

module.exports = { ChildSessions, fileStamp, readWorkPage, rolloutId, rolloutLines, tokenTotals };
