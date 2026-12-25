'use strict';
// Ending a turn or a terminal ends what it started too. On Windows ChildProcess.kill() ends only that one process, so a shell, npm or a dev
// server the CLI launched would keep running after 「중단」; taskkill /T ends the whole tree (as browser-pane.js does for its browser).
const fs = require('node:fs');
const { spawn, execFileSync } = require('node:child_process');

// Minimal Linux images can lack ps. Each thread has its own list of children.
function procChildren(pid) {
  const dir = `/proc/${pid}/task`;
  const children = [];
  for (const tid of fs.readdirSync(dir)) {
    try {
      const list = fs.readFileSync(`${dir}/${tid}/children`, 'utf8');
      for (const child of list.match(/\d+/g) || []) children.push(Number(child));
    } catch (e) {
      if (e.code !== 'ENOENT' || fs.existsSync(`${dir}/${tid}`)) throw e;
    }
  }
  return children;
}

// One snapshot for macOS and systems without procfs.
function psChildren() {
  const listing = execFileSync('/bin/ps', ['-A', '-o', 'pid=', '-o', 'ppid='], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500, maxBuffer: 4 * 1024 * 1024,
  });
  const children = new Map();
  for (const line of listing.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const child = Number(match[1]), parent = Number(match[2]);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  return children;
}

function killDescendants(pid, sig) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
  const seen = new Set([pid, process.pid]);
  let snapshot;
  function childrenOf(parent) {
    if (process.platform === 'linux' && !snapshot) {
      try { return procChildren(parent); } catch { /* try ps */ }
    }
    if (!snapshot) {
      try { snapshot = psChildren(); } catch { snapshot = new Map(); }
    }
    return snapshot.get(parent) || [];
  }
  function visit(parent) {
    for (const child of childrenOf(parent)) {
      if (!Number.isSafeInteger(child) || child <= 1 || seen.has(child)) continue;
      seen.add(child);
      visit(child);
      try { process.kill(child, sig); } catch { /* already exited or inaccessible */ }
    }
  }
  visit(pid);
}

function killTree(pid, fallback, sig) {
  const plain = () => { if (fallback) { try { fallback(); } catch (e) { /* gone */ } } };
  if (!pid) return plain();
  if (process.platform !== 'win32') {
    try { killDescendants(pid, sig); } catch { /* still signal the root */ }
    return plain();
  }
  try {
    const p = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    p.on('error', plain);
    p.on('exit', code => { if (code !== 0) plain(); }); // 128: already gone; anything else: try the plain kill as well
  } catch (e) { plain(); }
}
// From now on child.kill() ends this child's whole tree; every stop path of the server calls job.child.kill().
function treeKillOn(child) {
  if (!child || typeof child.kill !== 'function') return child;
  const plain = child.kill.bind(child);
  child.kill = sig => {
    if (child.exitCode !== null || child.signalCode !== null) return false;
    killTree(child.pid, () => plain(sig), sig);
    return true;
  };
  return child;
}
module.exports = { killTree, treeKillOn };