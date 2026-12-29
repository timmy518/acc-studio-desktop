'use strict';

// A delayed require(), a SQL/search worker or a newly spawned MCP helper
// must not observe a half-installed host. Keep only executable application
// files in a private boot directory. Data, settings, credentials, .git and
// dependencies stay at their original paths. Node resolves dependencies in
// the parent installation as usual.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const sealFile = '.boot';
const prefixFor = root => crypto.createHash('sha256').update(os.hostname() + '\0' + root).digest('hex').slice(0, 16);

// Only reclaim complete, unchanged images created on this machine. A network
// share can be in use by another computer whose PID table we cannot see.
function seal(dir) {
  const digest = crypto.createHash('sha256').update(path.basename(dir));
  function visit(parent) {
    for (const name of fs.readdirSync(parent).sort()) {
      if (parent === dir && name === sealFile) continue;
      const file = path.join(parent, name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw Error('Linked boot file');
      digest.update('\0' + path.relative(dir, file) + '\0');
      if (stat.isDirectory()) visit(file);
      else {
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw Error('Changed boot file');
        digest.update(String(stat.size) + '\0').update(fs.readFileSync(file));
      }
    }
  }
  visit(dir);
  return digest.digest('hex');
}

function discard(root, dir) {
  if (path.dirname(dir) !== root || !/^\.acc-host-\d+-[a-zA-Z0-9_-]{6}$/.test(path.basename(dir))) return;
  if (!fs.lstatSync(dir).isDirectory() || path.dirname(fs.realpathSync(dir)) !== fs.realpathSync(root)) return;
  fs.rmSync(dir, { recursive: true, maxRetries: 2 });
}

function reclaim(appRoot) {
  const root = path.resolve(appRoot);
  const here = prefixFor(root);
  for (const name of fs.readdirSync(root)) {
    const match = /^\.acc-host-([1-9]\d*)-[a-zA-Z0-9_-]{6}$/.exec(name);
    if (!match) continue;
    try { process.kill(Number(match[1]), 0); continue; }
    catch (error) { if (error.code !== 'ESRCH') continue; }
    const dir = path.join(root, name);
    try {
      if (!fs.lstatSync(dir).isDirectory()) continue;
      const file = path.join(dir, sealFile);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 81) continue;
      const value = fs.readFileSync(file, 'utf8');
      if (value.startsWith(here + ':') && value === here + ':' + seal(dir)) discard(root, dir);
    } catch { /* Not ours, changed, still open, or another host reaped it. */ }
  }
}

function createHostImage(appRoot) {
  const root = path.resolve(appRoot);
  const prefix = path.join(root, '.acc-host-' + process.pid + '-');
  const dir = fs.mkdtempSync(prefix);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (path.dirname(dir) !== root || !dir.startsWith(prefix)) return;
    try { discard(root, dir); }
    catch { /* A helper can briefly retain a file on Windows. */ }
  }
  function copy(name, optional = false) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat && optional) return;
    if (!stat || stat.isSymbolicLink()) throw Error('Invalid program file: ' + name);
    const dest = path.join(dir, name);
    if (stat.isDirectory()) {
      fs.mkdirSync(dest);
      for (const leaf of fs.readdirSync(file, { withFileTypes: true })) {
        if (leaf.name.startsWith('.') || leaf.name === 'node_modules') continue;
        if (!leaf.isDirectory() && !/\.(?:[cm]?js|json|css|html|png|svg|wasm)$/i.test(leaf.name)) continue;
        copy(path.join(name, leaf.name));
      }
    } else {
      if (!stat.isFile()) throw Error('Invalid program file: ' + name);
      fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    }
  }
  try {
    copy('src');
    copy('web');
    for (const name of ['hooks', 'bin', 'chrome-extension', 'package.json', 'package-lock.json']) copy(name, true);
    fs.writeFileSync(path.join(dir, sealFile), prefixFor(root) + ':' + seal(dir), { flag: 'wx', mode: 0o600 });
    return { root: dir, close };
  } catch (error) {
    close();
    throw error;
  }
}

function bootRoot(appRoot) {
  // Bundled and downloaded desktop engines already have immutable slots.
  if (process.env.ACC_DESKTOP_UPDATES === '1' && process.env.ACC_DESKTOP_LANG) return appRoot;
  try {
    reclaim(appRoot);
    const image = createHostImage(appRoot);
    process.once('exit', image.close);
    return image.root;
  } catch (error) {
    // Read-only installations can still serve local requests and use
    // in-memory updates. Never let an unpinned installer rewrite this host.
    console.error('Cannot pin server files. In-place installation disabled:', error.message);
    return appRoot;
  }
}

// A pinned worker resolves __dirname inside the image. Bind external inputs
// after loading the installation's local overrides and before opening stores.
// Worker threads and backup subprocesses inherit the same installation paths.
function installDefaults(appRoot, codeRoot, env = process.env) {
  if (appRoot === codeRoot) return;
  env.AGENTCHAT_TOOLS_DIR ||= path.join(appRoot, 'tools');
  env.AGENTCHAT_PROJECTS_SEED ||= path.join(appRoot, 'projects.local.json');
}

module.exports = { createHostImage, bootRoot, installDefaults, reclaim };
