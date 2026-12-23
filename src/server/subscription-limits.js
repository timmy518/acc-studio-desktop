'use strict';
// Shared subscription readings for the usage panel, turn notes and delegation.
// Provider-specific polling and normalization stay in the individual adapters.
const fs = require('node:fs');

const epochIso = s => (s ? new Date(Number(s) * (Number(s) < 1e12 ? 1000 : 1)).toISOString() : null);
const isWin5h = k => /five_hour|5시간|5h/i.test(k);
const isWinWeek = k => /seven_day|주간|week/i.test(k);

function stamp(windows, at) {
  const result = {};
  for (const [k, w] of Object.entries(windows || {})) {
    if (w) result[k] = { ...w, at: w.at || at };
  }
  return result;
}

// The API marks a reading stale as soon as its window ends, without changing the stored value.
function limitView(lim, extra) {
  if (!lim) return lim;
  const now = Date.now(), windows = {};
  for (const [k, w] of Object.entries(lim.windows || {})) {
    if (w) windows[k] = { ...w, at: w.at || lim.at, stale: !!(w.resetsAt && Date.parse(w.resetsAt) <= now) };
  }
  return { ...lim, windows, ...(extra || {}) };
}

function createSubscriptionLimits({
  STATE_DIR, LIMITS_FILE, broadcast, T, AGENTS, running, getSettings, agentLimitsOf, hasAgentAvailable, accountOf = () => 'auto',
}) {
  const limits = { claude: null, codex: null, antigravity: null };
  try { Object.assign(limits, JSON.parse(fs.readFileSync(LIMITS_FILE, 'utf8'))); } catch { /* none yet */ }

  function noteLimits(agent, lim, full, account = 'auto') {
    const key = account === 'auto' ? agent : agent + ':' + account;
    if (!lim) return limits[key];
    const old = limits[key];
    // A Claude turn event may name just one window. Keep the others with their
    // original timestamps until a complete /usage snapshot replaces them.
    if (agent === 'claude' && !full && old && old.windows) {
      lim = { ...old, ...lim, windows: { ...stamp(old.windows, old.at), ...stamp(lim.windows, lim.at) } };
    } else {
      lim = { ...lim, windows: stamp(lim.windows, lim.at) };
    }
    limits[key] = lim;
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.writeFileSync(LIMITS_FILE, JSON.stringify(limits, null, 1));
    } catch { /* keep the in-memory reading */ }
    broadcast('usage.limits', account === 'auto' ? { agent, ...lim } : { agent });
    return lim;
  }

  // Translate only the displayed label. Keys on disk stay in their original form.
  function winLabel(k) {
    if (k === 'five_hour') return T('5시간');
    if (k === 'seven_day') return T('주간');
    return k.replace(/ · (5시간|주간)$/, (m, w) => ' · ' + (w === '5시간' ? T('5시간') : T('주간')));
  }

  function limitLine(lim) {
    if (!lim || !lim.windows) return '-';
    return Object.entries(limitView(lim).windows)
      .map(([k, w]) => `${winLabel(k)} ${w.stale ? '—' : Math.round(w.pct || 0) + '%'}`).join(' · ');
  }

  function windowsFor(agent, model, root) {
    const account = accountOf(agent, root);
    const lim = limits[account === 'auto' ? agent : agent + ':' + account];
    if (!lim || !lim.windows) return [];
    const m = String(model || '').toLowerCase();
    return Object.entries(lim.windows).filter(([k, w]) => {
      if (!w || !(isWin5h(k) || isWinWeek(k))) return false;
      if (agent === 'antigravity') return /claude and gpt/i.test(k) === /^(claude|gpt)/.test(m);
      if (agent === 'claude') {
        if (k === 'five_hour' || k === 'seven_day') return true;
        const family = k.split('·')[0].trim().toLowerCase();
        return !!(m && family && m.includes(family));
      }
      return true;
    }).map(([k, w]) => ({ k, w, at: w.at || lim.at || null }));
  }

  function availability(agent, model, root) {
    const reserves = agentLimitsOf(), now = Date.now();
    const windows = windowsFor(agent, model, root).map(({ k, w, at }) => {
      const reset = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
      // Delegation ignores a reading only after a positive reset time has passed.
      const passed = Number.isFinite(reset) && reset > 0 && reset < now;
      return {
        name: k, kind: isWin5h(k) ? '5h' : 'week',
        left: passed ? null : Math.max(0, Math.round((100 - (Number(w.pct) || 0)) * 10) / 10),
        resetsAt: w.resetsAt || null, at,
      };
    });
    const blocked = windows.filter(w => w.left != null && w.left <= (w.kind === '5h' ? reserves.reserve5h : reserves.reserveWeek));
    const settings = getSettings();
    const lc = settings && settings.defaults && settings.defaults[agent];
    return {
      agent, installed: agent === 'claude' || hasAgentAvailable(agent),
      working: running[agent] ? running[agent].size : 0,
      available: !blocked.length, blockedBy: blocked.map(w => w.name),
      windows, model: model || (lc && lc.model) || '',
    };
  }

  // Short form returned by list_conversations and rejected delegations.
  function modelsSummary(root) {
    return AGENTS.map(agent => {
      const { defaults } = getSettings();
      return availability(agent, (defaults && defaults[agent] && defaults[agent].model) || '', root);
    }).filter(x => x.installed).map(x => ({
      agent: x.agent, working: x.working, available: x.available,
      left: Object.fromEntries(x.windows.map(w => [w.name, w.left == null ? '초기화됨' : w.left + '%'])),
      resets: Object.fromEntries(x.windows.filter(w => w.resetsAt).map(w => [w.name, w.resetsAt])),
    }));
  }

  return { limits, noteLimits, epochIso, limitView, limitLine, availability, modelsSummary };
}

module.exports = { createSubscriptionLimits };
