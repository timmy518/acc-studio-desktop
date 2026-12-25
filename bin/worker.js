'use strict';
// Zero-disk-footprint PC Worker Launcher for NAS Main Coordinator.
// - Stores cluster token ONLY in AES-256-GCM Secret Vault (never plaintext in .cmd/.json/.env).
// - Mirrors NAS vault token into local PC encrypted vault so Windows auto-start survives SMB mount delays.
// - Auto-reconnects seamlessly whenever NAS container restarts or network briefly drops.
// - Runs Claude/Codex/Antigravity & compute tasks in ephemeral temp folders deleted right after each job.
// Usage (from the program folder; `npm run worker -- <options>` is the same as `node bin/worker.js <options>`):
//   First-time setup: npm run worker -- --coordinator http://<NAS-IP>:47862 --vault-state <stateDir> --master-key <keyFile>
//                     (or --token <CLUSTER_TOKEN> instead of --vault-state/--master-key)
//   Subsequent runs:  npm run worker   [-- --max-jobs 0 --replace]
require('../src/server/launch-guard').checkNode();
require('../src/server/launch-guard').stripApiKeys(); // the worker starts the CLIs too; AGENTCHAT_ALLOW_API_KEYS=1 keeps the keys
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vault = require('../src/auth/secret-vault');
const { createWorker, detectCapabilities } = require('../src/cluster/worker-agent');

function defaultWorkerHome() {
  if (process.env.AGENTCHAT_WORKER_HOME) return path.resolve(process.env.AGENTCHAT_WORKER_HOME);
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'agentchat-worker');
  }
  return path.join(os.homedir(), '.config', 'agentchat-worker');
}

function withMasterKey(keyFile, fn) {
  const prev = process.env.AGENTCHAT_MASTER_KEY_FILE;
  if (keyFile) process.env.AGENTCHAT_MASTER_KEY_FILE = keyFile;
  else delete process.env.AGENTCHAT_MASTER_KEY_FILE;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    else process.env.AGENTCHAT_MASTER_KEY_FILE = prev;
  }
}

function loadOrSaveConfig(args) {
  const get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  const home = defaultWorkerHome();
  const cfgFile = path.join(home, 'config.json');
  const localState = path.join(home, 'state');
  fs.mkdirSync(localState, { recursive: true });

  let cfg = {};
  if (fs.existsSync(cfgFile)) {
    try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch {}
  }

  const coordinator = (get('--coordinator') || process.env.CLUSTER_COORDINATOR || cfg.coordinator || '').trim().replace(/\/+$/, '');
  const hostname = (get('--name') || cfg.hostname || os.hostname()).trim();
  const cliMax = get('--max-jobs');
  const maxJobs = cliMax !== null
    ? (cliMax === 'unlimited' ? 0 : Math.max(0, Number(cliMax) || 0))
    : (cfg.maxJobs !== undefined ? Math.max(0, Number(cfg.maxJobs) || 0) : 0);
  const vaultState = get('--vault-state') ? path.resolve(get('--vault-state')) : (cfg.vaultState || '');
  const masterKeyFile = get('--master-key') ? path.resolve(get('--master-key')) : (cfg.masterKeyFile || '');

  // Resolve cluster token: CLI/env -> store encrypted in local vault; else read from external vault (and mirror encrypted locally!) -> fallback local encrypted vault
  let token = (get('--token') || process.env.CLUSTER_TOKEN || '').trim();
  if (token) {
    withMasterKey(null, () => vault.setSecret(localState, 'cluster.token', token));
  } else {
    if (vaultState) {
      try {
        token = withMasterKey(masterKeyFile || null, () => vault.getSecret(vaultState, 'cluster.token') || '');
      } catch {
        token = '';
      }
      if (token) {
        // Mirror encrypted into PC local vault so Windows boot auto-start works even before A:\ SMB connects!
        try { withMasterKey(null, () => vault.setSecret(localState, 'cluster.token', token)); } catch {}
      }
    }
    if (!token) {
      try { token = withMasterKey(null, () => vault.getSecret(localState, 'cluster.token') || ''); } catch { token = ''; }
    }
  }

  if (!coordinator) {
    throw Error('NAS 코디네이터 주소가 필요합니다. 최초 1회: npm run worker -- --coordinator http://<NAS-IP>:47862 --vault-state <경로> --master-key <키> (또는 node bin/worker.js …)');
  }
  if (!token) {
    throw Error('클러스터 토큰이 암호 금고에 없습니다. 최초 1회 --token 또는 --vault-state/--master-key를 지정하세요.');
  }

  // Persist ONLY non-secret settings (NEVER store token in config.json!)
  const nextCfg = { coordinator, hostname, maxJobs, ...(vaultState ? { vaultState } : {}), ...(masterKeyFile ? { masterKeyFile } : {}), updatedAt: new Date().toISOString() };
  fs.writeFileSync(cfgFile, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');
  let nasDataRoot = '';
  if (vaultState && /[\\/]handoff[\\/]state$/i.test(vaultState)) {
    const candidate = path.resolve(vaultState, '..', '..');
    if (fs.existsSync(candidate)) nasDataRoot = candidate;
  }
  return { coordinator, hostname, maxJobs, token, home, nasDataRoot };
}

function setupLogger(logFile) {
  if (!logFile) return (line) => console.log(line);
  return (line) => {
    const stamped = `[${new Date().toISOString()}] ${line}\n`;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      try {
        const st = fs.statSync(logFile);
        if (st.size > 2 * 1024 * 1024) fs.writeFileSync(logFile, '');
      } catch {}
      fs.appendFileSync(logFile, stamped, 'utf8');
    } catch {}
    if (process.stdout && process.stdout.writable) console.log(line);
  };
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function acquirePidLock(home, replace, log) {
  const pidFile = path.join(home, 'worker.pid');
  if (fs.existsSync(pidFile)) {
    const oldPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (isPidAlive(oldPid)) {
      if (replace) {
        try { process.kill(oldPid, 'SIGTERM'); log(`[PC Worker] replaced previous worker (PID=${oldPid})`); } catch {}
      } else {
        log(`[PC Worker] already running (PID=${oldPid}). Pass --replace to restart.`);
        process.exit(0);
      }
    }
  }
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(pidFile, String(process.pid) + '\n', 'utf8');
  const release = () => {
    try {
      if (fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8').trim()) === process.pid) {
        fs.unlinkSync(pidFile);
      }
    } catch {}
  };
  process.on('exit', release);
  return release;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const replace = argv.includes('--replace');
  const log = setupLogger(process.env.AGENTCHAT_WORKER_LOG || '');
  try {
    const cfg = loadOrSaveConfig(argv);
    const releasePid = acquirePidLock(cfg.home, replace, log);
    const caps = detectCapabilities();
    const worker = createWorker({
      coordinator: cfg.coordinator,
      token: cfg.token,
      hostname: cfg.hostname,
      maxJobs: cfg.maxJobs,
      nasDataRoot: cfg.nasDataRoot || '',
      retryForever: true,
      workDir: path.join(os.tmpdir(), 'agentchat-worker-ephemeral'),
      onWaiting: (e) => log(`[PC Worker] waiting for NAS coordinator (${e.message}) — auto-retrying...`),
      onReconnect: (info) => log(`[PC Worker] reconnected automatically: id=${info.workerId} -> ${info.coordinator}`)
    });
    worker.start({ retryForever: true }).then(info => {
      log(`[PC Worker] ${info.connected ? 'connected' : 'started (retrying)'}: id=${info.workerId} -> ${info.coordinator}`);
      log(`[PC Worker] host=${cfg.hostname} agents=[${caps.agents.join(',')}] tools=[${caps.tools.join(',')}] maxJobs=${cfg.maxJobs > 0 ? cfg.maxJobs : 'unlimited'}`);
      log('[PC Worker] auto-reconnect=ON | local disk footprint: ephemeral temp dir only');
    }).catch(e => {
      log(`[PC Worker] connection failed: ${e.message}`);
      releasePid();
      process.exit(1);
    });
    for (const sig of ['SIGINT', 'SIGTERM']) {
      process.on(sig, () => worker.stop().finally(() => { releasePid(); process.exit(0); }));
    }
  } catch (e) {
    log(`[PC Worker] ERROR: ${e.message}`);
    process.exit(1);
  }
}

module.exports = { loadOrSaveConfig, defaultWorkerHome };
