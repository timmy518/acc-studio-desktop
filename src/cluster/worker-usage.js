'use strict';
// A coordinator cannot open the PC's Codex session store. Send cumulative
// counters for descendants of this turn only. No rollout text, local path,
// native thread ID or other account's usage goes over the wire.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { ChildSessions, tokenTotals } = require('../server/codex-child-sessions');
const { liveChildUsage } = require('../server/usage-log');
const sessions = new ChildSessions();

async function childMeasurements(directory, nativeSession) {
  if (!directory || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(nativeSession)) return [];
  const files = [];
  async function scan(dir, depth) {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const f = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) await scan(f, depth + 1);
      if (!e.isFile() || !e.name.startsWith('rollout-') || !e.name.endsWith('.jsonl')) continue;
      const st = fs.lstatSync(f, { throwIfNoEntry: false });
      if (st?.isFile()) files.push({ f, mtime: st.mtimeMs, size: st.size });
    }
  }
  await scan(directory, 0);
  sessions.refresh(files.sort((a, b) => b.mtime - a.mtime));
  const rows = liveChildUsage({ getUsageLog: () => [{ agent: 'codex', session_id: nativeSession }],
    codexChildren: sessions, codexChildTotals: tokenTotals });
  return Array.from(rows, row => ({ ...row, thread: createHash('sha256').update(row.thread.toLowerCase()).digest('hex') }));
}

module.exports = { childMeasurements };
