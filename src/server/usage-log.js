'use strict';

const fs = require('node:fs');
const path = require('node:path');

// These are accounting records, independent of conversation and backup retention.
// Read complete lines without converting years of history to a single JS string.
function readRows(file, accept) {
  const parse = line => {
    let r;
    try { r = JSON.parse(line); } catch { return; }
    if (r && r.ts) accept(r);
  };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const decoder = new (require('node:string_decoder').StringDecoder)('utf8');
    const buf = Buffer.allocUnsafe(128 * 1024);
    let rest = '', n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null))) {
      const lines = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop();
      for (const line of lines) if (line) parse(line);
    }
    if (rest) parse(rest + decoder.end());
  } catch (e) {
    if (!e.code) throw e;
    // A new profile has no files. Never truncate a ledger after a failed read.
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function appender(file) {
  let checkTail = true, pending = '', retryAt = 0;
  return function append(rows) {
    if (rows?.length) pending += rows.map(r => JSON.stringify(r) + '\n').join('');
    else if (!pending || Date.now() < retryAt) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let separator = '';
      // Keep a partial or unterminated last row separate from the next turn.
      if (checkTail) {
        const size = fs.statSync(file, { throwIfNoEntry: false })?.size;
        if (size) {
          const fd = fs.openSync(file, 'r');
          try {
            const last = Buffer.alloc(1);
            fs.readSync(fd, last, 0, 1, size - 1);
            if (last[0] !== 10) separator = '\n';
          } finally { fs.closeSync(fd); }
        }
      }
      fs.appendFileSync(file, separator + pending, { mode: 0o600, flush: true });
      pending = '';
      checkTail = false;
    } catch {
      // The rows stay in memory. Retry on the next append or subsequent read.
      checkTail = true;
      retryAt = Date.now() + 5000;
    }
  };
}

function* liveChildUsage({ getUsageLog, codexChildren, codexChildTotals }, checked) {
  if (!codexChildren.children.size) return;
  const owners = new Map();
  for (const r of getUsageLog()) if (r.agent === 'codex' && r.session_id) owners.set(r.session_id, r.account);
  for (const child of codexChildren.children.values()) {
    // ChildSessions replaces the object on size or modification changes.
    if (checked?.has(child)) continue;
    const line = codexChildren.lineage(child.id);
    if (!line || !owners.has(line.ancestor)) continue;
    const t = codexChildTotals(child);
    if (!t) continue;
    yield { thread: child.id, ...(owners.get(line.ancestor) && { account: owners.get(line.ancestor) }), ts: t.at || child.last_ts, model: t.model || '',
      input: t.input, cached: t.cached, cache_write: t.cache_write ?? 0, output: t.output };
    checked?.add(child);
  }
}

// A rollout can disappear when the CLI cleans up old sessions. Persist only
// measurements from native child threads belonging to a turn in this ledger.
// A parent session_id is shared by siblings, so use the child's own id.
function createChildUsageLog({ STATE_DIR, getUsageLog, codexChildren, codexChildTotals, kstDay }) {
  const file = path.join(STATE_DIR, 'usage-codex-children.jsonl');
  const append = appender(file), latest = new Map(), daily = new Map();
  const fields = ['input', 'cached', 'cache_write', 'output'];
  const { createHash } = require('node:crypto');
  function accept(r) {
    if (typeof r.thread !== 'string' || !/^[a-f0-9]{64}$/.test(r.thread) ||
        typeof r.ts !== 'string' || !Number.isFinite(Date.parse(r.ts)) || typeof r.model !== 'string' ||
        fields.some(k => !Number.isSafeInteger(r[k]) || r[k] < 0)) return false;
    const prev = latest.get(r.thread);
    if (prev && (Date.parse(r.ts) < Date.parse(prev.ts) || fields.some(k => r[k] < prev[k]))) return false;
    if (!fields.some(k => r[k] > (prev?.[k] || 0))) return false;
    // The CLI reports cumulative counters. Replay each increase once on the
    // day and model observed, without moving older usage to the latest day.
    const key = r.thread + '|' + kstDay(r.ts) + '|' + r.model;
    let sum = daily.get(key);
    if (!sum) {
      sum = { thread: r.thread, ...(r.account && { account: r.account }), ts: r.ts, model: r.model, input: 0, cached: 0, cache_write: 0, output: 0 };
      daily.set(key, sum);
    }
    for (const k of fields) sum[k] += r[k] - (prev?.[k] || 0);
    latest.set(r.thread, r);
    return true;
  }
  readRows(file, accept);
  const checked = new WeakSet();
  function capture(checkFiles = false) {
    const pending = [];
    for (const row of liveChildUsage({ getUsageLog, codexChildren, codexChildTotals }, checkFiles ? null : checked)) {
      row.thread = createHash('sha256').update(row.thread.toLowerCase()).digest('hex');
      if (!row.model) row.model = latest.get(row.thread)?.model || '';
      if (accept(row)) pending.push(row);
    }
    append(pending);
  }
  function captureWorker(rows, account) {
    const pending = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || typeof r.model !== 'string' || r.model.length > 160) continue;
      const row = { thread: r.thread, ...(account && { account }), ts: r.ts, model: r.model || latest.get(r.thread)?.model || '',
        input: r.input, cached: r.cached, cache_write: r.cache_write, output: r.output };
      if (accept(row)) pending.push(row);
    }
    append(pending);
  }
  return { capture, captureWorker, getChildUsage() { capture(true); return daily.values(); } };
}

function createUsageLog({ STATE_DIR, USAGE_FILE, CODEX_SESSIONS, readHead, num, broadcast }) {
  const usageLog = [], append = appender(USAGE_FILE);
  readRows(USAGE_FILE, r => usageLog.push(r));
  const getUsageLog = () => { append(); return usageLog; };

  // Codex exec may omit the model. Read the start of the first matching session file.
  function codexModelOf(sessionId, home) {
    if (!sessionId) return '';
    function find(dir, depth) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
      for (const entry of entries) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth >= 4) continue;
          const match = find(file, depth + 1);
          if (match) return match;
        } else if (entry.name.includes(sessionId) && entry.name.endsWith('.jsonl')) {
          return file;
        }
      }
      return null;
    }
    const file = find(home ? path.join(home, 'sessions') : CODEX_SESSIONS, 0);
    if (!file) return '';
    try {
      const m = readHead(file, 128 * 1024).match(/"model":"([^"]+)"/);
      return m ? m[1] : '';
    } catch { return ''; }
  }

  function recordUsage(job, u) {
    if (!u) return;
    // A committed central outcome can resume between the usage append and
    // the final job receipt. Keep the original measurement exactly once.
    if (job.restored && job.id && usageLog.some(r => r.jobId === job.id)) return;
    const rec = {
      ts: job.finishedAt || new Date().toISOString(), agent: job.agent,
      ...(job.account && { account: require('./ai-accounts').identity(job.account) }),
      model: u.model || job.model || '', effort: job.effort || '',
      kind: job.kind || (job.debateId ? 'debate' : 'chat'),
      jobId: job.id || null, session_id: job.sessionId || null, root: job.root || null,
      cwd: job.cwd || '', ok: job.ok !== false,
      ms: job.startedAt && job.finishedAt ? Math.max(0, new Date(job.finishedAt) - new Date(job.startedAt)) : 0,
      api_ms: num(u.api_ms), turns: num(u.turns) || 1,
      input: num(u.input), cached: num(u.cached), cache_write: num(u.cache_write),
      output: num(u.output), cost: Number(u.cost) || 0,
      ...(u.cw5m != null ? { cw5m: num(u.cw5m) } : {}),
      ...(job.agent === 'codex' && u.long_context ? { long_context: {
        input: num(u.long_context.input), cached: num(u.long_context.cached),
        cache_write: num(u.long_context.cache_write), output: num(u.long_context.output),
      } } : {}),
      ...(u.sub ? { sub: u.sub } : {}),
    };
    usageLog.push(rec);
    append([rec]);
    broadcast('usage.turn', rec);
  }

  return { getUsageLog, recordUsage, codexModelOf };
}

module.exports = { createUsageLog, createChildUsageLog, liveChildUsage };
