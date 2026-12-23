'use strict';
const fs = require('node:fs');
const { num } = require('./usage');

const CLAUDE_LIMIT_MIN = 10 * 60000, CLAUDE_LIMIT_BACKOFF = 30 * 60000,
  CLAUDE_LIMIT_IDLE = 6 * 3600000, CLAUDE_LIMIT_PAID = 24 * 3600000;

// Claude's windows are stored under the names its /usage reading uses ("five_hour", "seven_day", "Fable · 주간"). A rate_limit_event names
// them by Claude Code's internal types, which are mapped onto those names so that one limit is one window. seven_day_overage_included is
// the weekly limit of the model a plan meters on its own beside the all-model week: Fable on 2026-12-09 (the CLI's own strings "You've
// reached your Fable limit for this week" and "overage-included models"; its reset time was that of the "Fable · 주간" of /usage, and its
// figure rose while a Fable turn ran). It takes the name of the one per-model weekly window the stored figures hold, else "Fable · 주간".
// A type this code does not know is left out: under a made-up label it could show one limit twice again, and its raw name means nothing
// to the user.
const CLAUDE_EVENT_WINDOWS = {
  five_hour: 'five_hour',
  seven_day: 'seven_day',
  seven_day_opus: 'Opus · 주간',
  seven_day_sonnet: 'Sonnet · 주간'
};
function claudeWindowName(type, have) {
  if (CLAUDE_EVENT_WINDOWS[type]) return CLAUDE_EVENT_WINDOWS[type];
  if (/ · (5시간|주간)$/.test(type)) return type;
  if (type !== 'seven_day_overage_included') return null;
  const own = Object.keys(have || {}).filter(k => / · 주간$/.test(k) && !/^(Opus|Sonnet) · /.test(k));
  return own.length === 1 ? own[0] : 'Fable · 주간';
}
// renames and drops as above; two readings of one limit keep the newer one (by its record time, else the entry's)
function claudeNamedWindows(ws, have, at) {
  const out = {}, t = w => Date.parse((w && w.at) || at || '') || 0;
  for (const [k, w] of Object.entries(ws || {})) {
    const name = w && claudeWindowName(k, have);
    if (name && (!out[name] || t(w) >= t(out[name]))) out[name] = w;
  }
  return out;
}

function claudeLimitsFromCache(c) {
  const u = c && c.utilization;
  if (!u || !c.fetchedAtMs) return null;
  const at = new Date(Number(c.fetchedAtMs)).toISOString();
  const iso = s => {
    const t = Date.parse(s || '');
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  };
  const win = (pct, resets) => ({ pct: Math.round((Number(pct) || 0) * 10) / 10, resetsAt: iso(resets), at });
  const list = Array.isArray(u.limits) ? u.limits : [];
  const windows = {};
  if (u.five_hour) windows.five_hour = win(u.five_hour.utilization, u.five_hour.resets_at);
  if (u.seven_day) windows.seven_day = win(u.seven_day.utilization, u.seven_day.resets_at);
  else {
    const all = list.find(l => l && l.kind === 'weekly_all');
    if (all) windows.seven_day = win(all.percent, all.resets_at);
  }
  for (const l of list) {
    const name = l && l.kind === 'weekly_scoped' && l.scope && l.scope.model && l.scope.model.display_name;
    if (name) windows[`${name} · 주간`] = win(l.percent, l.resets_at);
  }
  for (const [k, name] of [['seven_day_opus', 'Opus'], ['seven_day_sonnet', 'Sonnet']])
    if (u[k] && !windows[`${name} · 주간`]) windows[`${name} · 주간`] = win(u[k].utilization, u[k].resets_at);
  if (!Object.keys(windows).length) return null;
  return { at, windows, source: 'claude /usage (모델 호출 없음)' };
}

function createClaudeLimits({
  CLAUDE_BIN, CLAUDE_STATE_JSON, LIMITS_FILE, limits, epochIso, isRestarting,
  spawnModel, helperDir, cleanChildEnv, noteLimits, recordUsage, claudeUsage, T,
}) {
  const claudeLimit = { busy: false, readAt: 0, triedAt: null, ok: null, error: '', next: 0, paid: false };

  // figures stored before this mapping may hold one limit twice ("seven_day_overage_included" beside "Fable · 주간"): cleaned on load
  if (limits.claude && limits.claude.windows) {
    const ws = claudeNamedWindows(limits.claude.windows, limits.claude.windows, limits.claude.at);
    if (Object.keys(ws).join('\n') !== Object.keys(limits.claude.windows).join('\n')) {
      limits.claude.windows = ws;
      try { fs.writeFileSync(LIMITS_FILE, JSON.stringify(limits, null, 1)); } catch (e) { /* memory only */ }
    }
  }

  // Claude Code reports its subscription windows in rate_limit_event (utilization 0..1, resetsAt in epoch seconds), named as above.
  // null when the event names no window this code knows: it then changes nothing (nor does it make the stored figure look fresh).
  function normalizeClaudeLimits(info, account = 'auto') {
    const windows = {};
    for (const [k, w] of Object.entries(info.unifiedWindows || {})) windows[k] = {
      pct: Math.round((Number(w.utilization) || 0) * 1000) / 10,
      resetsAt: epochIso(w.resetsAt),
      status: w.status || ''
    };
    if (!Object.keys(windows).length && info.rateLimitType) windows[info.rateLimitType] = {
      pct: Math.round((Number(info.utilization) || 0) * 1000) / 10,
      resetsAt: epochIso(info.resetsAt),
      status: info.status || ''
    };
    const named = claudeNamedWindows(windows, limits[account === 'auto' ? 'claude' : 'claude:' + account]?.windows);
    if (!Object.keys(named).length) return null;
    return {
      at: new Date().toISOString(),
      windows: named,
      status: info.status || '',
      overage: !!info.isUsingOverage,
      source: '이 창의 Claude 턴'
    };
  }

  // Claude's plan usage without a model call: `claude -p /usage` answers with no turn (num_turns 0, no tokens) and the CLI writes what
  // it fetched into .claude.json (cachedUsageUtilization). Interactive Claude Code sessions refresh that entry too, so it is read
  // first (a file read, at most once a minute); the CLI is started only when the stored figure is still older than minAge.
  function readClaudeCache() {
    try {
      if (fs.statSync(CLAUDE_STATE_JSON).size > 20 * 1024 * 1024) return null;
      return JSON.parse(fs.readFileSync(CLAUDE_STATE_JSON, 'utf8')).cachedUsageUtilization || null;
    } catch (e) { return null; }
  }

  // Takes the figures the CLI last wrote when they are newer than what is stored. minMs: true only for figures fetched after then.
  function claudeLimitsTakeCache(minMs) {
    const c = readClaudeCache();
    const f = c ? Number(c.fetchedAtMs) || 0 : 0;
    if (!f) return false;
    const have = limits.claude ? Date.parse(limits.claude.at) || 0 : 0;
    if (minMs && f < minMs) return false;
    if (f <= have) return !!minMs; // a turn reported something newer meanwhile: fresh all the same
    const lim = claudeLimitsFromCache(c);
    if (!lim) return false;
    noteLimits('claude', lim, true);
    return true;
  }

  function claudeLimitsAge() {
    const at = limits.claude ? Date.parse(limits.claude.at) : 0;
    return at ? Date.now() - at : Infinity;
  }

  // Not held across a restart: a cut run is simply tried again later. A failed run waits CLAUDE_LIMIT_BACKOFF before the next.
  // Breaker: once a run's result shows that a model was used (a future CLI might send "/usage" to the model), runs start at most
  // once in 24 hours from then on, whatever their outcome (the user's rule for a paid check: once a day). Kept in memory only.
  function claudeLimitsRefresh(minAge) {
    if (Date.now() - claudeLimit.readAt >= 60000) {
      claudeLimit.readAt = Date.now();
      claudeLimitsTakeCache();
    }
    if (isRestarting() || claudeLimit.busy || Date.now() < claudeLimit.next ||
        claudeLimitsAge() < (minAge || CLAUDE_LIMIT_MIN) || !fs.existsSync(CLAUDE_BIN)) return;
    const t0 = Date.now();
    claudeLimit.busy = true;
    claudeLimit.triedAt = new Date(t0).toISOString();
    claudeLimit.next = t0 + (claudeLimit.paid ? CLAUDE_LIMIT_PAID : CLAUDE_LIMIT_MIN);
    const done = (ok, error) => {
      claudeLimit.busy = false;
      claudeLimit.ok = ok;
      claudeLimit.error = error || '';
      claudeLimit.next = Date.now() + (claudeLimit.paid ? CLAUDE_LIMIT_PAID
        : ok ? CLAUDE_LIMIT_MIN : CLAUDE_LIMIT_BACKOFF);
    };
    const cwd = helperDir();
    let child;
    try {
      child = spawnModel(CLAUDE_BIN, ['-p', '/usage', '--model', 'haiku', '--effort', 'low', '--max-turns', '1',
        '--no-session-persistence', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose'], {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: cleanChildEnv({ AGENTS_HANDOFF_SKIP: '1' })
      });
    } catch (e) { return done(false, T('Claude CLI를 띄우지 못함')); }
    let buf = '', result = null, over = false, evented = false;
    const onLine = line => {
      let o;
      try { o = JSON.parse(line); } catch (e) { return; }
      if (o.type === 'rate_limit_event' && o.rate_limit_info) {
        const l = normalizeClaudeLimits(o.rate_limit_info);
        if (l) {
          noteLimits('claude', l);
          evented = true;
        }
      } else if (o.type === 'result') result = o;
    };
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } }, 90000);
    child.stdout.on('data', d => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onLine(line);
      }
    });
    child.stderr.on('data', () => {});
    const finish = why => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      if (buf.trim()) onLine(buf.trim());
      const u = (result && result.usage) || {};
      // /usage calls no model today; should that ever change, what it cost is recorded under 'limits' instead of passing unseen
      if (result && (num(result.num_turns) || num(u.input_tokens) || num(u.output_tokens) ||
          num(u.cache_read_input_tokens) || num(u.cache_creation_input_tokens))) {
        claudeLimit.paid = true;
        recordUsage({
          agent: 'claude',
          model: 'haiku',
          effort: 'low',
          kind: 'limits',
          startedAt: new Date(t0).toISOString(),
          finishedAt: new Date().toISOString(),
          ok: !result.is_error,
          sessionId: result.session_id || null,
          cwd
        }, claudeUsage({ model: 'haiku' }, result));
      }
      // The CLI does not fetch again when its own cached figure is only minutes old, so "ok" means: the stored figure is fresh now
      // (taken from the cache, or from a rate_limit_event during this run), not that the cache was rewritten by this very run.
      claudeLimitsTakeCache();
      const ok = evented || claudeLimitsAge() < CLAUDE_LIMIT_MIN;
      done(ok, ok ? '' : why || (result && result.is_error ? T('claude /usage가 오류로 끝남') : T('claude /usage가 한도 값을 남기지 않음')));
    };
    child.on('error', () => finish(T('Claude CLI를 띄우지 못함')));
    child.on('close', () => finish());
    try {
      child.stdin.on('error', () => {});
      child.stdin.end();
    } catch (e) { /* ignore */ }
  }

  function claudeLimitState() {
    return {
      triedAt: claudeLimit.triedAt,
      ok: claudeLimit.ok,
      error: claudeLimit.error,
      nextAt: claudeLimit.next ? new Date(claudeLimit.next).toISOString() : null,
      busy: claudeLimit.busy,
      paid: claudeLimit.paid
    };
  }

  return { normalizeClaudeLimits, claudeLimitsRefresh, claudeLimitState, CLAUDE_LIMIT_IDLE };
}

module.exports = { createClaudeLimits };
