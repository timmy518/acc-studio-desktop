'use strict';

// Preserve a stable working directory for native sessions. One checkout may
// own a slot at a time. A stale lease is evidence to keep, never permission to
// overwrite. A retained copy is reused only if it still matches its receipt.
const path = require('node:path');
const fs = require('node:fs');
const { digest, inventory, safeFile } = require('./workspace-files');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj), { mode: 0o600, flag: 'wx', flush: true });
const slotKey = t => digest(JSON.stringify([t.central.serverId, t.central.cwd, t.central.sessionId, t.requireAgent])).slice(0, 32);
const slotDir = (home, task) => path.join(home, 'work', slotKey(task));

async function openSlot(home, dir, task) {
  const slot = slotDir(home, task);
  const policy = task.central.policy;
  const cwd = path.join(slot, 'files');
  const lock = path.join(slot, 'owner.json');
  const retained = path.join(slot, 'saved.json');
  const previous = path.join(dir, 'previous');
  const fallback = () => {
    const fresh = path.join(dir, 'files');
    fs.mkdirSync(fresh);
    return { cwd: fresh, matches: new Map() };
  };
  if (!task.central.sessionId || !['copy', 'chat'].includes(policy.mode)) return fallback();
  fs.mkdirSync(slot, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(slot) !== path.join(fs.realpathSync(home), 'work', slotKey(task))) throw Error('Invalid checkout location');
  try { save(lock, { taskId: task.taskId }); }
  catch (e) { if (e.code === 'EEXIST') return fallback(); throw e; }
  const matches = new Map();
  if (fs.existsSync(cwd)) {
    let clean = false;
    try {
      const saved = read(retained);
      const skipped = [];
      const rows = await inventory(cwd, {}, name => skipped.push(name));
      clean = !skipped.length && digest(JSON.stringify(rows)) === saved.hash && fs.realpathSync(cwd) === cwd;
      if (clean) for (const row of rows) matches.set(row.name, row.hash);
    } catch {}
    if (!clean) {
      // Preserve local edits and fall back to a fresh task folder.
      fs.unlinkSync(lock);
      return fallback();
    }
    fs.renameSync(cwd, previous);
    fs.unlinkSync(retained);
  }
  fs.mkdirSync(cwd);
  save(path.join(dir, 'slot.json'), { taskId: task.taskId });
  return { cwd, matches, previous };
}

function location(home, task) {
  const dir = path.join(home, 'runs', task.taskId);
  if (!fs.existsSync(path.join(dir, 'slot.json'))) return path.join(dir, 'files');
  const slot = slotDir(home, task);
  if (read(path.join(slot, 'owner.json')).taskId !== task.taskId ||
      fs.realpathSync(slot) !== path.join(fs.realpathSync(home), 'work', slotKey(task))) throw Error('Invalid working lease');
  return path.join(slot, 'files');
}

function reuse(slot, row, to) {
  if (slot.matches.get(row.name) !== row.hash) return false;
  const from = safeFile(slot.previous, row.name);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  fs.chmodSync(to, row.executable ? 0o700 : 0o600);
  return true;
}

async function closeSlot(home, task, state) {
  const dir = path.join(home, 'runs', task.taskId);
  if (!fs.existsSync(path.join(dir, 'slot.json'))) return;
  const slot = slotDir(home, task), cwd = location(home, task);
  const skipped = [];
  let clean = false;
  try {
    const rows = await inventory(cwd, {}, name => skipped.push(name));
    clean = !state.keep && !skipped.length && state.verified === digest(JSON.stringify(rows)) && fs.realpathSync(cwd) === cwd;
  } catch {}
  if (clean && task.central.policy.keep) save(path.join(slot, 'saved.json'), { hash: state.verified });
  else {
    if (!clean) state.keep = true;
    // Any unconfirmed contents move to this task's recovery folder.
    fs.renameSync(cwd, path.join(dir, 'files'));
  }
  fs.unlinkSync(path.join(dir, 'slot.json'));
  fs.unlinkSync(path.join(slot, 'owner.json'));
}

module.exports = { openSlot, location, reuse, closeSlot };
