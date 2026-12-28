'use strict';
// Private Windows runtime. The chat server, its request trust, the busy gate,
// CLI adapters, database schema and all HTTP routes stay in the shared code.
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { checkNode, stripApiKeys } = require('../src/server/launch-guard');
const { engineCache } = require('./engine-cache');

function options(argv, root) {
  const [port, lan, lang, sessions = '0'] = argv;
  if (![3,4].includes(argv.length) || !['0','1'].includes(sessions) ||
      !/^[1-9]\d{3,4}$/.test(port) || +port < 1024 || +port > 65535 ||
      !['0', '1'].includes(lan) || !['en', 'ko'].includes(lang) || !root || !path.isAbsolute(root))
    throw Error('Invalid desktop options');
  return { root: path.resolve(root), port: Number(port), lan: lan === '1', lang, sessions: sessions === '1' };
}

function environment({ root, port, lan, lang, sessions }, inherited, loop) {
  const env = { ...inherited };
  // Never borrow the profile, passwords, proxy, cluster or job identity of a
  // web server which happened to be the parent of the installer/desktop.
  for (const key of Object.keys(env)) {
    if (/^(AGENT_CHAT_|AGENTS_|AGENTCHAT_|LIVE_VIEW_|NAS_|CLUSTER_|WORK_|ACC_(?:DESKTOP|NAS|CENTRAL|LAN|TAILSCALE)_|NODE_OPTIONS$|NODE_PATH$)/i.test(key))
      delete env[key];
  }
  if (inherited.AGENT_CHAT_CLI_RUNNER) env.AGENT_CHAT_CLI_RUNNER = inherited.AGENT_CHAT_CLI_RUNNER;
  stripApiKeys(env, { log() {} });
  const history = path.join(root, 'handoff');
  const area = path.join(root, 'projects');
  return Object.assign(env, {
    PORT: String(port), AGENT_CHAT_LOOP_PID: String(loop),
    LIVE_VIEW_HOST: lan ? '0.0.0.0' : '127.0.0.1',
    LIVE_VIEW_TOKEN_DIR: path.join(root, 'access'),
    AGENTS_HANDOFF_DIR: history, AGENTS_HANDOFF_LOG: path.join(history, 'handoff.jsonl'),
    AGENTS_HANDOFF_PENDING: path.join(root, 'pending'), AGENTS_STATE_DIR: path.join(history, 'state'),
    AGENTS_DEFAULT_CWD: path.join(area, 'default'), WORK_VERSION_AREA: area,
    WORK_VERSION_LIBRARY: path.join(root, 'materials'), NAS_CATALOG_DIR: path.join(root, 'catalog'),
    WORK_TRACK_ONLY: '1', WORK_ISOLATE_IMPORTS: sessions ? '0' : '1', ACC_DESKTOP_LANG: lang,
    // One updater owns the dedicated server. Never let the source checkout
    // updater try to merge into a managed slot or into the installed MSI.
    AGENTCHAT_RELEASE_CHECK: '0',
    ACC_DESKTOP_UPDATES: inherited.ACC_DESKTOP_UPDATES === '1' && inherited.AGENTCHAT_RELEASE_CHECK !== '0' ? '1' : '0',
  });
}

function exclusive(root, filename = 'desktop-lock.sqlite') {
  // A real kernel-backed lock survives a frozen window, but not a dead process.
  const db = new DatabaseSync(path.join(root, filename));
  try { db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
  catch (e) { db.close(); throw e; }
  return db;
}

function seed(env) {
  for (const key of ['AGENTS_DEFAULT_CWD', 'AGENTS_HANDOFF_PENDING', 'AGENTS_STATE_DIR', 'WORK_VERSION_LIBRARY',
    'LIVE_VIEW_TOKEN_DIR', 'NAS_CATALOG_DIR']) fs.mkdirSync(env[key], { recursive: true });
  function once(file, value) {
    try { fs.writeFileSync(file, value, { flag: 'wx' }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  once(path.join(env.AGENTS_DEFAULT_CWD, 'work-context.json'), '{"project_id":"default"}\n');
  once(env.AGENTS_HANDOFF_LOG, '');
  once(path.join(env.AGENTS_STATE_DIR, 'webchat-sessions.json'), JSON.stringify({
    byFolder: {}, settings: { autoName: false, snapshots: false, lang: env.ACC_DESKTOP_LANG },
  }));
}

function stopRequested(request, pid, serverPid, now) {
  return request?.pid === pid && request.serverPid === serverPid &&
    Number.isSafeInteger(request.expires) && request.expires >= now && request.expires <= now + 120000;
}

function run(config) {
  checkNode();
  const { root, port, lan } = config;
  fs.mkdirSync(root, { recursive: true });
  let lock;
  try { lock = exclusive(root); }
  catch (e) { if (e.errcode === 5) { process.exitCode = 4; return; } throw e; }
  const env = environment(config, process.env, process.pid);
  const runtime = path.join(root, 'runtime.json'), stop = path.join(root, 'stop.json');
  const app = path.resolve(__dirname, '..');
  const cache = engineCache(root, app);
  // Dependencies and native tools always come from the Windows package.
  env.NODE_PATH = path.join(app, 'node_modules');
  env.AGENTCHAT_TOOLS_DIR = path.join(app, 'tools');
  seed(env);
  let failures = 0;
  function finish(code) {
    try {
      if (JSON.parse(fs.readFileSync(runtime, 'utf8')).pid === process.pid) fs.unlinkSync(runtime);
    } catch {}
    lock.close();
    process.exitCode = code;
  }
  function launch() {
    // Start in the installed host. Only the worker needs to enter an engine
    // directory, and it must verify the full snapshot immediately before use.
    const selected = cache.state().selected;
    const started = Date.now();
    const worker = fork(__filename, ['--worker', String(port), lan ? '1' : '0', config.lang, config.sessions ? '1' : '0'], {
      // Losing only the Windows supervisor must not end active model calls.
      // Keep IPC and the normal shutdown/exit handling in the supervisor.
      env, cwd: app, windowsHide: true, detached: process.platform === 'win32',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    worker.on('error', () => { /* close follows even on a launch failure */ });
    let ready = false, booted;
    worker.on('message', msg => {
      // A fallback is not evidence for or against the selected slot. Never
      // accept a path or replacement pointer from a worker message.
      if (msg?.boot === worker.pid && booted === undefined) {
        booted = typeof msg.slot === 'string' && selected?.id === msg.slot ? selected : null;
        return;
      }
      if (msg?.ready !== worker.pid || ready) return;
      ready = true;
      if (booted) {
        try { cache.healthy(booted); } catch {}
      }
    });
    worker.once('close', code => {
      let request;
      try { request = JSON.parse(fs.readFileSync(stop, 'utf8')); } catch {}
      if (code === 0 && stopRequested(request, process.pid, worker.pid, Date.now())) return finish(0);
      if (code === 3 || code === 4) return finish(code);
      // A broken entry point can return successfully without ever listening.
      // Only a ready server (or the scoped stop above) can exit normally.
      if (!ready && selected) {
        try {
          // A worker can die before its first IPC write completes.
          const ref = booted === undefined ? cache.select().ref : booted;
          if (ref && ref.id === selected.id) cache.reject(ref);
        } catch {}
      }
      if (ready && (Date.now() - started >= 30000 || code === 0)) failures = 0;
      if (++failures > 3) return finish(1);
      setTimeout(launch, 700 * failures);
    });
  }
  launch();
}

function serve() {
  // A surviving worker must keep its own lock even if its supervisor died.
  // Only the worker holding this lock is allowed to publish the current PID.
  if (!process.send || !process.env.AGENTS_HANDOFF_DIR) throw Error('Missing parent process');
  const root = path.dirname(process.env.AGENTS_HANDOFF_DIR);
  const { port, lan, sessions } = options(process.argv.slice(3), root);
  let guard;
  try { guard = exclusive(root, 'worker-lock.sqlite'); }
  catch (e) { if (e.errcode === 5) { process.exitCode = 4; return; } throw e; }
  const runtime = path.join(root, 'runtime.json');
  const state = { pid: process.ppid, serverPid: process.pid, port, lan, sessions };
  function publish() {
    fs.writeFileSync(runtime + '.new', JSON.stringify(state));
    fs.renameSync(runtime + '.new', runtime);
  }
  process.once('exit', () => {
    // We still hold the worker lock. A surviving worker owns its own
    // cleanup because the supervisor can no longer remove this record.
    if (state.detached) {
      try {
        if (JSON.parse(fs.readFileSync(runtime, 'utf8')).serverPid === process.pid) fs.unlinkSync(runtime);
      } catch {}
    }
    guard.close();
  });
  process.once('disconnect', () => {
    // Never interrupt an active turn when only the supervisor disappears.
    // There is no remaining loop to perform a normal server restart.
    delete process.env.AGENT_CHAT_LOOP_PID;
    state.detached = true;
    try { publish(); } catch { /* Keep running if the profile is temporarily read-only. */ }
  });
  // Listening for a supervisor disconnect refs the IPC channel. It must not
  // keep a release alive if its entry point returns without starting a server.
  // A real listener and its jobs still keep the worker alive independently.
  process.channel?.unref();
  publish();
  // Load the installed updater before executing any release entry point.
  const { updates } = require('./engine-updates');
  const cache = engineCache(root, path.resolve(__dirname, '..'));
  const running = cache.select();
  try {
    if (process.connected) process.send({ boot: process.pid, slot: running.ref?.id || null }, () => {});
  } catch { /* A detached worker still owns the lock. */ }
  if (running.dir !== process.cwd()) process.chdir(running.dir);
  let ready = false;
  function started({ live } = {}) {
    if (ready) return;
    ready = true;
    try { if (process.connected) process.send({ ready: process.pid }, () => {}); } catch {}
    if (process.env.ACC_DESKTOP_UPDATES === '1') {
      setImmediate(() => updates({ root, cache, running, live }).start());
    }
  }
  require('node:diagnostics_channel').channel('acc-studio.server.ready').subscribe(started);
  process.argv = [process.execPath, path.join(running.dir, 'bin/server.js'), String(port)];
  require(process.argv[1]);
  // A web release without the optional live bridge can still be updated on
  // the next clean start. Only accept readiness from this exact worker.
  const probe = setInterval(async () => {
    if (ready) return clearInterval(probe);
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/api/reload',
        { headers: { 'X-Agent-Chat': '1' }, redirect: 'error', signal: AbortSignal.timeout(1800) });
      const body = await res.json();
      if (body.ok && body.pid === process.pid && body.version === running.version) started();
    } catch {}
  }, 2500);
  probe.unref();
}

if (require.main === module) {
  if (process.argv[2] === '--worker') serve();
  else run(options(process.argv.slice(2), process.env.ACC_DESKTOP_ROOT));
}
module.exports = { options, environment, seed, exclusive, stopRequested };
