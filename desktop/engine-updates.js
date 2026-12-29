'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { check, github, newer, download } = require('./web-release');
const { readJson } = require('./engine-cache');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

// A window reading the previous status can briefly keep Windows from replacing
// it. Retry the rename on the same flushed file, without blocking the server or
// removing the last complete status. Never retry a download or a commit here.
async function writeStatus(file, value) {
  const tmp = file + '.' + randomUUID();
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally { await handle.close(); }
    for (let ms = 4; ; ms *= 2) {
      try { await fs.rename(tmp, file); return; }
      catch (err) {
        if (ms > 128 || !['EPERM','EBUSY','EACCES'].includes(err.code)) throw err;
        await delay(ms);
      }
    }
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

// Keep the release source, URL and filesystem entirely out of WebView messages.
// A desktop request can only wake a check or approve one exact previously seen offer.
function updates({ root, cache, running, live, source = github(), now = Date.now }) {
  const status = path.join(root, 'engine-update.json');
  const settings = path.join(root, 'engine-preferences.json');
  const request = path.join(root, 'engine-request.json');
  const preferences = () => !existsSync(settings) || readJson(settings)?.automatic === true;
  let nextCheck = 0, blocked = 0, current, inFlight, lastRequest;
  let report = {}, retryAt = 0, retryDelay = 0;
  // A live rollback can arrive while the applied status is still being renamed.
  // Serialize status writes without delaying the synchronous boot pointer change.
  let lastSave = Promise.resolve();
  function saveReport() {
    const value = report;
    lastSave = lastSave.catch(() => {}).then(() => persist(value));
    return lastSave;
  }
  async function persist(value) {
    try {
      await writeStatus(status, value);
      retryAt = retryDelay = 0;
    } catch (err) {
      // After activation the new snapshot already owns the next launch.
      // Preserve that outcome even if the status reader holds its lock longer.
      if (!['applied','restart','rollback'].includes(value.state)) throw err;
      retryDelay = Math.min(30000, retryDelay * 2 || 1000);
      retryAt = now() + retryDelay;
    }
    return report;
  }
  function publish(state, item = null) {
    report = { state, pid: process.pid, version: item?.version || null, sha: item?.sha || null,
      id: item?.id || 0, checked: now() };
    return saveReport();
  }
  const same = (a, b) => !!a && !!b && a.sha === b.sha && a.version === b.version && a.id === b.id;
  async function activate(files, offer, approved) {
    const stage = await cache.stage(files, offer, running);
    function commit() {
      check(approved || preferences(), 'manual');
      stage.commit();
    }
    try {
      if (!live?.activateSnapshot) {
        commit();
        return 'restart';
      }
      // Non-page assets, hooks and launchers are loaded by path and must wait
      // for a new process. Live-reload owns the compatibility test for src/.
      const { PAGE_FILES } = require(path.join(running.dir, 'src/server/page-assets.js'));
      const pages = new Set(PAGE_FILES.map(file => 'web/' + file));
      const bytes = new Map();
      let restart = false;
      for (const [name, data] of files) {
        if (pages.has(name) || /^src\/.*\.(?:[cm]?js|json)$/.test(name) || /^package(?:-lock)?\.json$/.test(name)) {
          bytes.set(name, data);
        } else {
          let old = await fs.readFile(path.join(running.dir, name)).catch(() => null);
          if (!old && name.startsWith('chrome-extension/') && running.dir === cache.base.bundled)
            old = await fs.readFile(path.join(path.dirname(running.dir), name)).catch(() => null);
          if (!old?.equals(data) && (!old || old.includes(0) ||
            old.toString().replaceAll('\r\n','\n') !== data.toString())) restart = true;
        }
      }
      for (const dir of ['hooks','web','bin']) {
        const existing = await fs.readdir(path.join(running.dir, dir), { recursive: true, withFileTypes: true });
        if (existing.some(e => e.isFile() && !files.has(path.relative(running.dir, path.join(e.parentPath, e.name))
          .split(path.sep).join('/')))) restart = true;
      }
      function rollback() {
        // The slot ID belongs to this installation, even if a tag is reused.
        if (cache.state().selected?.id !== stage.ref.id) return;
        cache.reject(stage.ref);
        return publish('rollback', offer);
      }
      const res = await live.activateSnapshot({ bytes, version: offer.version, commit, restart, rollback });
      if (!res.body.ok && !approved && !preferences()) return 'available';
      check(res.body.ok && (res.body.changed || res.body.pending?.action === 'restart'));
      return res.body.changed ? 'applied' : 'restart';
    } finally { stage.close(); }
  }
  async function work(command) {
    const automatic = preferences();
    const force = command?.action === 'install';
    const skip = report.state === 'restart' || now() < blocked;
    if (skip) return report;
    if (!command && !automatic) {
      if (!report.state) return publish('manual');
      return report;
    }
    try {
      const version = live?.status().version || running.version;
      const previous = current;
      await publish('checking');
      const offer = await source.latest(version);
      nextCheck = now() + 3600000;
      current = offer;
      if (!offer || !newer(offer.version, version)) {
        return cache.state().failed ? publish('rollback') : publish('current');
      }
      if (cache.state().failed === offer.sha) return publish('rollback', offer);
      const approved = force && same(previous, offer) && same(command, offer);
      if ((force && !approved) || (!approved && (!automatic || !preferences()))) return publish('available', offer);
      await publish('downloading', offer);
      const files = await download(source, offer, running.dir, cache.base);
      // Recheck the tag after the last byte. No partial or withdrawn release
      // becomes a boot candidate. A settings change also takes effect here.
      const latest = await source.latest(version);
      check(same(latest, offer));
      if (!approved && !preferences()) return publish('available', offer);
      const result = await activate(files, offer, approved);
      if (result !== 'available') current = null;
      // A handler may have failed before activateSnapshot returned.
      if (report.state === 'rollback' && same(report, offer)) return lastSave;
      return publish(result, offer);
    } catch (err) {
      blocked = Math.max(blocked, err.retryAfter || 0);
      nextCheck = Math.max(blocked, now() + 600000);
      return publish(err.code === 'dependencies' ? 'dependencies' : err.code === 'manual' ? 'available' : 'error', current);
    }
  }
  function tick() {
    if (inFlight) return inFlight;
    if (retryAt) {
      if (now() < retryAt) return Promise.resolve(report);
      // Leave any new request unread until the next poll.
      inFlight = saveReport().finally(() => { inFlight = null; });
      return inFlight;
    }
    const cmd = readJson(request);
    const manual = cmd && cmd.pid === process.pid && cmd.nonce && cmd.nonce !== lastRequest &&
      ['check','install'].includes(cmd.action) && Math.abs(now() - cmd.at) < 60000;
    if (manual) lastRequest = cmd.nonce;
    if (!manual && now() < nextCheck) return Promise.resolve(report);
    if (!manual && !preferences()) nextCheck = now() + 10000;
    inFlight = work(manual ? cmd : null).finally(() => { inFlight = null; });
    return inFlight;
  }
  function start() {
    const poll = () => {
      tick().catch(() => { nextCheck = now() + 600000; }); // read-only profile: keep serving
    };
    poll();
    return setInterval(poll, 2000).unref();
  }
  return { start, tick };
}

module.exports = { updates };
