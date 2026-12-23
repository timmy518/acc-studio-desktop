'use strict';
// Codex reports ChatGPT limits in two formats. Live events can omit windows,
// while rollout files provide snapshots for turns outside this server too.
const fs = require('node:fs');
const path = require('node:path');

function createCodexLimits({ CODEX_SESSIONS, readTail, num, epochIso, limits, noteLimits, T }) {
  let lastScan = 0;

  function normalizeCodexLimits(rl, ts) {
    const windows = {};
    for (const k of ['primary', 'secondary']) {
      const w = rl[k];
      if (!w) continue;
      const mins = num(w.window_minutes);
      const key = mins === 300 ? 'five_hour' : mins === 10080 ? 'seven_day' : (mins ? Math.round(mins / 60) + '시간' : k);
      windows[key] = {
        pct: Math.round((Number(w.used_percent) || 0) * 10) / 10,
        resetsAt: w.resets_at ? epochIso(w.resets_at) : (w.resets_in_seconds != null
          ? new Date(new Date(ts).getTime() + num(w.resets_in_seconds) * 1000).toISOString() : null),
      };
    }
    const out = { at: ts, windows, source: 'Codex 세션 파일', plan: rl.plan_type || '' };
    if (rl.credits && rl.credits.balance != null) out.credits = String(rl.credits.balance);
    return out;
  }

  // Both app-server and worker events use camelCase and epoch seconds.
  function normalizeCodexLive(rl) {
    const snake = { plan_type: rl.planType || '', credits: rl.credits || null };
    for (const k of ['primary', 'secondary']) {
      if (rl[k]) snake[k] = {
        used_percent: rl[k].usedPercent,
        window_minutes: rl[k].windowDurationMins,
        resets_at: rl[k].resetsAt,
      };
    }
    const out = normalizeCodexLimits(snake, new Date().toISOString());
    out.source = T('이 창의 Codex 턴');
    return out;
  }

  function noteCodexLive(rl, account = 'auto') {
    if (rl.limitId && rl.limitId !== 'codex') return;
    const lim = normalizeCodexLive(rl);
    const cur = limits[account === 'auto' ? 'codex' : 'codex:' + account];
    if (!Object.keys(lim.windows).length) return;
    if (cur) {
      lim.windows = { ...(cur.windows || {}), ...lim.windows };
      if (!lim.plan) lim.plan = cur.plan || '';
      if (lim.credits == null && cur.credits != null) lim.credits = cur.credits;
    }
    const same = cur && JSON.stringify(cur.windows) === JSON.stringify(lim.windows)
      && String(cur.credits || '') === String(lim.credits || '') && (cur.plan || '') === (lim.plan || '');
    if (!same) {
      if (account === 'auto') noteLimits('codex', lim);
      else noteLimits('codex', lim, false, account);
    }
  }

  function codexLimitsFromRollouts() {
    // Throttle only disk scans. A live event can update the shared value at any time.
    if (Date.now() - lastScan < 60000) return limits.codex;
    lastScan = Date.now();
    const files = [];
    function walk(dir, depth) {
      let names;
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of names) {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (depth < 4) walk(p, depth + 1);
        } else if (d.name.startsWith('rollout-') && d.name.endsWith('.jsonl')) {
          try { files.push({ f: p, mtime: fs.statSync(p).mtimeMs }); } catch { /* file gone */ }
        }
      }
    }
    walk(CODEX_SESSIONS, 0);
    files.sort((a, b) => b.mtime - a.mtime);
    let best = null;
    for (const it of files.slice(0, 8)) {
      if (best && new Date(best.at).getTime() > it.mtime) break;
      let tail;
      try { tail = readTail(it.f, 400 * 1024); } catch { continue; }
      const lines = tail.split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"rate_limits"')) continue;
        let o;
        try { o = JSON.parse(lines[i]); } catch { continue; }
        const rl = o.payload && o.payload.rate_limits;
        if (!rl || !rl.primary) continue;
        const lim = normalizeCodexLimits(rl, o.timestamp || new Date(it.mtime).toISOString());
        if (!best || lim.at > best.at) best = lim;
        break;
      }
    }
    if (best && (!limits.codex || best.at > limits.codex.at)) noteLimits('codex', best);
    return limits.codex;
  }

  return { noteCodexLive, codexLimitsFromRollouts };
}

module.exports = { createCodexLimits };
