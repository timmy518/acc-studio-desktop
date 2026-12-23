'use strict';
// Local Antigravity discovery and quota checks. The server schedules the
// initial reads and owns ACP sessions, worker selection and limit storage.
const fs = require('node:fs');

const { MODEL_TOKEN } = require('./model-choices');
const MODEL_TTL = 60 * 60000;
const MODEL_RETRY = 5 * 60000;
const USAGE_TTL = 10 * 60000;

// agy -p /usage reports the remaining percentage for each family and window.
function parseAgyUsage(text) {
  const windows = {};
  let any = false;
  for (const line of String(text).split(/\r?\n/)) {
    const p = line.split('\t').map(s => s.trim());
    if (p.length < 3) continue;
    const pct = parseFloat(p[2]);
    if (!Number.isFinite(pct)) continue;
    any = true;
    const win = /five hour/i.test(p[1]) ? 'five_hour' : /weekly/i.test(p[1]) ? 'seven_day' : p[1];
    const key = /^Gemini Models$/i.test(p[0]) ? win : `${p[0]} · ${win === 'five_hour' ? '5시간' : win === 'seven_day' ? '주간' : win}`;
    windows[key] = {
      pct: Math.max(0, Math.round((100 - pct) * 10) / 10),
      resetsAt: p[3] && /^\d{4}-/.test(p[3]) ? new Date(p[3]).toISOString() : null,
    };
  }
  return any ? { at: new Date().toISOString(), windows, source: 'agy /usage (남은 비율을 사용률로 환산)' } : null;
}

function createAgyCli({ AGY_BIN, spawnModel, cleanChildEnv, helperDir, broadcast, noteLimits }) {
  const models = { at: 0, list: [], busy: false };
  let limitBusy = false, limitAt = 0, revision = 0;

  // A quota or catalogue probe may still be running during a sign-in.
  // Discard its late response even if the next login finishes first.
  function resetAgy(signedIn) {
    revision++;
    models.list = [];
    models.busy = limitBusy = false;
    models.at = limitAt = signedIn ? 0 : Date.now();
    broadcast('meta.changed', {});
    if (signedIn) { agyModels(true); agyLimitsRefresh(true); }
  }

  // Opening or resuming an ACP session can refresh the same list without a CLI call.
  function noteAgySessionModels(s) {
    const offered = s.models && Array.isArray(s.models.availableModels)
      ? s.models.availableModels.filter(m => m && m.modelId)
        .map(m => ({ slug: String(m.modelId), name: String(m.name || m.modelId) }))
      : [];
    if (offered.length) {
      models.list = offered;
      models.at = Date.now();
    }
  }

  // Keep ordinary menus non-blocking. Lead mode can wait for a fresh list,
  // including an explicitly empty one. A failed read keeps the last good list.
  function agyModels(force = false) {
    if (models.busy || (!force && Date.now() - models.at < MODEL_TTL)) return models.list;
    models.busy = true;
    const started = revision;
    models.at = Date.now();
    let resolve;
    models.pending = new Promise(done => { resolve = done; });
    let out = '', child, timer, done = false;
    function finish(code) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (started !== revision) return resolve(models.list);
      models.busy = false;
      const list = out.split(/\r?\n/).map(l => l.split('\t'))
        .filter(p => p.length >= 2 && MODEL_TOKEN.test(p[0].trim()))
        .map(p => ({ slug: p[0].trim(), name: p[1].trim() || p[0].trim() }));
      if (code === 0 && (list.length || !out.trim())) {
        const changed = JSON.stringify(models.list) !== JSON.stringify(list);
        models.list = list;
        models.at = Date.now();
        if (changed) broadcast('meta.changed', {});
      } else models.at = Date.now() - (MODEL_TTL - MODEL_RETRY);
      resolve(models.list);
    }
    try {
      child = spawnModel(AGY_BIN, ['models'], {
        stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
        env: cleanChildEnv({ AGENTS_HANDOFF_SKIP: '1' }),
      });
    } catch { finish(-1); return models.list; }
    timer = setTimeout(() => { finish(-1); try { child.kill(); } catch {} }, 20000);
    child.stdout.setEncoding?.('utf8');
    child.stdout.on('data', d => out += d);
    child.on('error', () => finish(-1));
    child.on('close', finish);
    return models.list;
  }
  function refreshAgyModels(force) {
    agyModels(force);
    return models.busy ? models.pending : Promise.resolve(models.list);
  }

  function agyLimitsRefresh(force) {
    if (!fs.existsSync(AGY_BIN) || limitBusy || (!force && Date.now() - limitAt < USAGE_TTL)) return;
    limitBusy = true;
    const started = revision;
    limitAt = Date.now();
    let out = '', c;
    try {
      c = spawnModel(AGY_BIN, ['-p', '/usage', '--output-format', 'text', '--print-timeout', '60s'], {
        cwd: helperDir(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        env: cleanChildEnv({ AGENTS_HANDOFF_SKIP: '1' }),
      });
    } catch {
      limitBusy = false;
      return;
    }
    c.stdout.on('data', d => out += d);
    c.stderr.on('data', () => {});
    const timer = setTimeout(() => { try { c.kill(); } catch { /* already exited */ } }, 70000);
    c.on('error', () => { clearTimeout(timer); if (started === revision) limitBusy = false; });
    c.on('close', () => {
      clearTimeout(timer);
      if (started !== revision) return;
      limitBusy = false;
      const lim = parseAgyUsage(out);
      if (lim) noteLimits('antigravity', lim);
    });
  }

  return { agyModels, refreshAgyModels, noteAgySessionModels, agyLimitsRefresh, resetAgy };
}

module.exports = { createAgyCli };
