'use strict';

// Slots contain only runtime files, never the Windows host or a user profile.
// Publishing one short pointer is the only operation that changes the next boot.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { check, newer, fileName, compatible, limit, forEachLimit } = require('./web-release');

function readJson(file) {
  try {
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (info?.isFile() && info.nlink === 1 && info.size < 32768) return JSON.parse(fs.readFileSync(file));
  } catch {}
  return null;
}

function writeJson(file, value) {
  const tmp = file + '.' + crypto.randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
  try { fs.renameSync(tmp, file); }
  catch (err) { try { fs.unlinkSync(tmp); } catch {} throw err; }
}

function digest(files) {
  const hash = crypto.createHash('sha256');
  for (const key of [...files.keys()].sort()) {
    const data = files.get(key);
    hash.update(key + '\0' + data.length + '\0').update(data);
  }
  return hash.digest('hex');
}
function directory(dir) {
  const info = fs.lstatSync(dir);
  check(info.isDirectory() && !info.isSymbolicLink());
}
function contents(dir) {
  const files = new Map();
  let total = 0;
  function visit(root, prefix, depth) {
    check(depth <= 18);
    directory(root);
    for (const name of fs.readdirSync(root)) {
      const key = prefix + name;
      const file = path.join(root, name);
      const info = fs.lstatSync(file);
      if (info.isDirectory()) {
        fileName(key + '/child.js');
        visit(file, key + '/', depth + 1);
      } else {
        fileName(key);
        check(info.isFile() && info.nlink === 1 && info.size <= 8 * 1024 * 1024 &&
          (total += info.size) <= limit && files.size < 1500);
        files.set(key, fs.readFileSync(file));
      }
    }
  }
  visit(dir, '', 0);
  return files;
}

function engineCache(root, bundled) {
  const slots = path.join(root, 'engines');
  const pointer = path.join(root, 'engine-choice.json');
  const base = { bundled, pkg: fs.readFileSync(path.join(bundled, 'package.json')),
    lock: fs.readFileSync(path.join(bundled, 'package-lock.json')) };
  base.version = JSON.parse(base.pkg).version;
  const state = () => readJson(pointer) || {};
  const location = ref => {
    check(/^slot-[a-f0-9]{32}$/.test(ref?.id) && /^[a-f0-9]{64}$/.test(ref.digest) &&
      /^[a-f0-9]{40}$/.test(ref.sha) && newer(ref.version, base.version));
    directory(slots);
    return path.join(slots, ref.id);
  };
  function verified(ref) {
    const dir = location(ref);
    const files = contents(dir);
    check(digest(files) === ref.digest && files.has('bin/server.js') && files.has('src/server/live-view.js'));
    compatible(files, base, ref.version);
    return dir;
  }
  function discard(ref) {
    // Only clean an unchanged slot we created. Leave altered user files alone.
    try {
      const dir = verified(ref);
      if (path.dirname(dir) !== slots) return;
      fs.rmSync(dir, { recursive: true, maxRetries: 2 });
    } catch {}
  }
  const fallback = { dir: bundled, version: base.version, ref: null };
  function select() {
    const { selected, previous } = state();
    for (const ref of [selected, previous]) {
      if (!ref) continue;
      try { return { dir: verified(ref), version: ref.version, ref }; } catch {}
    }
    return fallback;
  }
  function reject(ref) {
    const old = state();
    if (!ref || old.selected?.id !== ref.id) return;
    writeJson(pointer, { selected: old.previous || null, failed: ref.sha, version: ref.version });
  }
  function healthy(ref) {
    const old = state();
    if (!ref || old.selected?.id !== ref.id || !old.trial) return;
    writeJson(pointer, { ...old, trial: false });
  }
  async function stage(files, offer, running) {
    check(newer(offer.version, running.version) && /^[a-f0-9]{40}$/.test(offer.sha));
    compatible(files, base, offer.version);
    if (!fs.existsSync(slots)) fs.mkdirSync(slots);
    const ref = { id: 'slot-' + crypto.randomBytes(16).toString('hex'),
      sha: offer.sha, version: offer.version, digest: digest(files) };
    const dir = location(ref);
    fs.mkdirSync(dir);
    let published = false;
    try {
      const parents = new Map();
      await forEachLimit([...files], 4, async ([name, bytes]) => {
        fileName(name);
        const file = path.join(dir, name), parent = path.dirname(file);
        if (parent !== dir) {
          if (!parents.has(parent)) parents.set(parent, fs.promises.mkdir(parent, { recursive: true }));
          await parents.get(parent);
        }
        await fs.promises.writeFile(file, bytes, { flag: 'wx' });
      });
      verified(ref);
    } catch (err) {
      // The path is random, exclusively created above, and never supplied by a caller.
      try {
        if (location(ref) === dir && fs.lstatSync(dir).isDirectory()) fs.rmSync(dir, { recursive: true });
      } catch {}
      throw err;
    }
    const old = state();
    return {
      ref, dir,
      commit() {
        check(!published);
        // A hot version has never proved it can cold-start. Keep the last
        // *booted* server, even across consecutive live updates.
        writeJson(pointer, { selected: ref, previous: running.ref, trial: true });
        published = true;
      },
      close() {
        if (!published) return discard(ref);
        for (const prior of [old.selected, old.previous]) {
          if (prior && prior.id !== running.ref?.id && prior.id !== ref.id) discard(prior);
        }
      },
    };
  }
  return { base, stage, select, state, reject, healthy, verified };
}

module.exports = { engineCache, readJson, writeJson, digest };
