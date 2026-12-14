'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readUsageLog(file) {
  const rows = [];
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return rows; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (row && row.ts) rows.push(row);
    } catch { /* A partial line must not hide later turns. */ }
  }
  return rows;
}

function createUsageLog({ STATE_DIR, USAGE_FILE, CODEX_SESSIONS, readHead, num, broadcast }) {
  const usageLog = readUsageLog(USAGE_FILE);
  const getUsageLog = () => usageLog;

  // Codex exec may omit the model. Read the start of the first matching session file.
  function codexModelOf(sessionId) {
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
    const file = find(CODEX_SESSIONS, 0);
    if (!file) return '';
    try {
      const m = readHead(file, 128 * 1024).match(/"model":"([^"]+)"/);
      return m ? m[1] : '';
    } catch { return ''; }
  }

  function recordUsage(job, u) {
    if (!u) return;
    const rec = {
      ts: job.finishedAt || new Date().toISOString(), agent: job.agent,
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
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.appendFileSync(USAGE_FILE, JSON.stringify(rec) + '\n');
    } catch { /* The running server still has this entry in memory. */ }
    broadcast('usage.turn', rec);
  }

  return { getUsageLog, recordUsage, codexModelOf };
}

module.exports = { createUsageLog };
