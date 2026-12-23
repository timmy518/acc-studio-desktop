'use strict';
// NAS-Main / Tailscale Multi-Device Compute Coordinator.
// Manages connected PC/laptop/NAS worker nodes, dispatches single tasks (e.g. mobile -> PC offload
// or failover when primary PC is off), and fans out parallel sub-tasks across multiple worker nodes.
const crypto = require('node:crypto');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { findBin } = require('../studio/ops/studio-bins');

const STALE_MS = 45000;

function probeTailscalePeers() {
  const ts = findBin('tailscale');
  if (!ts) return { available: false, self: null, peers: [] };
  try {
    const raw = execFileSync(ts, ['status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] });
    const data = JSON.parse(raw);
    const self = data.Self ? {
      hostname: data.Self.HostName,
      dnsName: data.Self.DNSName,
      ips: data.Self.TailscaleIPs || [],
      os: data.Self.OS,
      online: !!data.Self.Online
    } : null;
    const peers = Object.values(data.Peer || {}).map(p => ({
      hostname: p.HostName,
      dnsName: p.DNSName,
      ips: p.TailscaleIPs || [],
      os: p.OS,
      online: !!p.Online,
      lastSeen: p.LastSeen || null
    }));
    return { available: true, self, peers };
  } catch (e) {
    return { available: true, self: null, peers: [], error: e.message };
  }
}

function sanitizeModelCatalog(models) {
  if (!models || typeof models !== 'object') return { codex: [], antigravity: [] };
  const codex = Array.isArray(models.codex)
    ? models.codex.filter(m => m && typeof m.slug === 'string' && m.slug.trim()).slice(0, 80).map(m => ({
      slug: m.slug.trim().slice(0, 80),
      name: String(m.name || m.slug).trim().slice(0, 120),
      default_level: String(m.default_level || '').trim().slice(0, 24),
      ...(m.isDefault === true ? { isDefault: true } : {}),
      levels: Array.isArray(m.levels) ? m.levels.map(x => String(x || '').trim()).filter(Boolean).slice(0, 12) : []
    }))
    : [];
  const antigravity = Array.isArray(models.antigravity)
    ? models.antigravity.filter(m => m && typeof m.slug === 'string' && m.slug.trim()).slice(0, 120).map(m => ({
      slug: m.slug.trim().slice(0, 80),
      name: String(m.name || m.slug).trim().slice(0, 120)
    }))
    : [];
  return { codex, antigravity };
}

class ClusterCoordinator {
  constructor(opts = {}) {
    this.token = opts.token || process.env.CLUSTER_TOKEN || crypto.randomBytes(24).toString('hex');
    this.tokenConfigured = !!(opts.token || process.env.CLUSTER_TOKEN); // false: a random token of this start only
    this.role = opts.role || process.env.CLUSTER_ROLE || 'coordinator';
    this.workers = new Map();       // workerId -> worker state
    this.tasks = new Map();         // taskId -> task state
    this.waiters = new Map();       // taskId -> [{ resolve, reject, timer }]
    this.pollWaiters = new Map();   // workerId -> [{ resolve, timer }]
    this.onChange = opts.onChange || (() => {});
    this.central = null;
    this.controls = new Map();
  }

  checkToken(req) {
    if (!this.token) return true;
    const hdr = String(req.headers['x-cluster-token'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!hdr || Buffer.byteLength(hdr) !== Buffer.byteLength(this.token)) return false;
    return crypto.timingSafeEqual(Buffer.from(hdr), Buffer.from(this.token));
  }

  registerWorker(info = {}) {
    const id = String(info.workerId || crypto.randomUUID()).slice(0, 64);
    const now = Date.now();
    const w = {
      workerId: id,
      ...(info.protocol === 1 ? { protocol: 1, bindings: Array.isArray(info.bindings) ? info.bindings.filter(k => typeof k === 'string') : [] } : {}),
      hostname: String(info.hostname || 'unknown').slice(0, 120),
      tailscaleIp: String(info.tailscaleIp || '').slice(0, 64),
      platform: String(info.platform || 'unknown'),
      cpus: Number(info.cpus) || 1,
      memTotalMb: Number(info.memTotalMb) || 0,
      ...(info.diskFree !== undefined ? { diskFree: Number(info.diskFree) || 0, cacheBytes: Number(info.cacheBytes) || 0 } : {}),
      memFreeMb: Number(info.memFreeMb) || 0,
      gpu: info.gpu ? String(info.gpu).slice(0, 120) : null,
      profiles: require('../server/cli-profiles').workerProfiles(info.profiles),
      agents: Array.isArray(info.agents) ? info.agents.map(String) : [],
      tools: Array.isArray(info.tools) ? info.tools.map(String) : [],
      models: sanitizeModelCatalog(info.models),
      projectPaths: info.projectPaths && typeof info.projectPaths === 'object' ? info.projectPaths : {},
      maxJobs: (info.maxJobs === 0 || info.maxJobs === '0' || info.maxJobs === 'unlimited') ? 0 : Math.min(Math.max(Number(info.maxJobs) || 0, 0), 256),
      activeJobs: Number(info.activeJobs) || 0,
      registeredAt: this.workers.get(id)?.registeredAt || new Date(now).toISOString(),
      lastSeenMs: now,
      status: 'online'
    };
    if (w.protocol === 1 && Array.isArray(info.overlapping)) {
      const known = new Set(w.bindings);
      w.overlapping = info.overlapping.filter(pair => Array.isArray(pair) && pair.length === 2 && pair.every(k => known.has(k)));
    }
    this.workers.set(id, w);
    this.schedule();
    this.onChange('worker.register', w);
    return w;
  }

  heartbeat(workerId, stats = {}) {
    const w = this.workers.get(workerId);
    if (!w) return null;
    w.lastSeenMs = Date.now();
    w.status = 'online';
    if (stats.profiles !== undefined) {
      const profiles = require('../server/cli-profiles').workerProfiles(stats.profiles);
      if (JSON.stringify(profiles) !== JSON.stringify(w.profiles)) {
        w.profiles = profiles;
        this.onChange('worker.models', w);
      }
    }
    if (stats.memFreeMb !== undefined) w.memFreeMb = Number(stats.memFreeMb) || 0;
    if (stats.diskFree !== undefined) w.diskFree = Number(stats.diskFree) || 0;
    if (stats.activeJobs !== undefined) w.activeJobs = Number(stats.activeJobs) || 0;
    if (stats.tailscaleIp) w.tailscaleIp = String(stats.tailscaleIp);
    if (stats.projectPaths && typeof stats.projectPaths === 'object') w.projectPaths = stats.projectPaths;
    if (stats.models && typeof stats.models === 'object') {
      const next = sanitizeModelCatalog(stats.models);
      if (next.codex.length) w.models.codex = next.codex;
      if (next.antigravity.length) w.models.antigravity = next.antigravity;
      this.onChange('worker.models', w);
    }
    this.schedule();
    return w;
  }

  unregisterWorker(workerId) {
    const existed = this.workers.delete(workerId);
    this.closePolls(workerId);
    // A central run stays owned after the first successful poll.
    for (const t of this.tasks.values()) {
      if (t.assignedTo === workerId && (t.status === 'assigned' || (t.status === 'running' && !t.central))) {
        t.status = 'queued';
        t.assignedTo = null;
        t.requeuedFrom = workerId;
      }
    }
    this.schedule();
    return { removed: existed };
  }

  pruneStale() {
    const now = Date.now();
    for (const w of this.workers.values()) {
      if (now - w.lastSeenMs > STALE_MS) {
        w.status = 'offline';
        for (const t of this.tasks.values()) {
          if (t.assignedTo === w.workerId && t.status === 'assigned') {
            t.status = 'queued';
            t.assignedTo = null;
            t.requeuedFrom = w.workerId;
          } else if (t.assignedTo === w.workerId && t.status === 'running' && !t.central) {
            // cut off in the middle (no heartbeat for 45 s): it is never run a second time, it fails, and whoever waits hears about it
            this.failTask(t, '워커 연결이 끊겨 실행 중이던 작업이 끝나지 못했습니다(' + (w.hostname || w.workerId) + ')');
          }
        }
      }
    }
  }

  onlineWorkers() {
    this.pruneStale();
    return [...this.workers.values()].filter(w => w.status === 'online');
  }

  mergedModels() {
    const online = this.onlineWorkers();
    const list = online.length ? online : [...this.workers.values()];
    const codex = [], antigravity = [];
    const byCodexSlug = new Map(), seenA = new Set();
    for (const w of list) {
      const m = w.models || {};
      for (const model of m.codex || []) {
        let item = byCodexSlug.get(model.slug);
        if (!item) {
          item = { ...model, levels: [] };
          byCodexSlug.set(item.slug, item);
          codex.push(item);
        }
        if (model.isDefault) item.isDefault = true;
        for (const level of model.levels) if (!item.levels.includes(level)) item.levels.push(level);
      }
      for (const x of m.antigravity || []) if (x.slug && !seenA.has(x.slug)) { seenA.add(x.slug); antigravity.push(x); }
    }
    return { codex, antigravity };
  }

  closePolls(workerId) {
    const pending = this.pollWaiters.get(workerId) || [];
    this.pollWaiters.delete(workerId);
    for (const waiter of pending) { clearTimeout(waiter.timer); waiter.resolve(null); }
  }

  claim(t) {
    t.status = 'running';
    if (t.central) {
      t.claim = crypto.randomBytes(24).toString('base64url');
      t.central.resume = t.central.session?.worker === t.assignedTo ? t.central.session.native : null;
      this.central.save(t);
    }
    return t;
  }

  owned(b) {
    const t = this.tasks.get(b.taskId);
    return t?.central && t.status === 'running' && b.workerId === t.assignedTo &&
      t.claim && t.claim === b.claim ? t : null;
  }

  pickWorker(task, excludeIds = new Set()) {
    let candidates = this.onlineWorkers().filter(w => {
      if (excludeIds.has(w.workerId)) return false;
      if (task.central && !this.central.accepts(w, { cwd: task.central.cwd, agent: task.requireAgent, account: task.central.account })) return false;
      if (task.targetWorker && w.workerId !== task.targetWorker && w.hostname !== task.targetWorker) return false;
      if (task.requireAgent && !w.agents.includes(task.requireAgent)) return false;
      if (Array.isArray(task.requireTools) && task.requireTools.some(rt => !w.tools.includes(rt))) return false;
      return true;
    });
    const { model, effort } = task.payload || {};
    if (task.kind === 'agent' && task.requireAgent === 'codex' && (model || effort)) {
      // Reserve this choice for a worker that advertises it, even when that worker
      // is busy. Older workers may omit the model list or individual effort levels.
      const supported = candidates.filter(w => w.models.codex.some(m =>
        (model ? m.slug === model : m.isDefault) && (!effort || m.levels.includes(effort))));
      if (supported.length) candidates = supported;
      else {
        const unknown = candidates.filter(w => !w.models.codex.length || w.models.codex.some(m =>
          (model ? m.slug === model : m.isDefault) && !m.levels.length));
        if (unknown.length) candidates = unknown;
      }
    }
    candidates = candidates.filter(w => w.maxJobs === 0 || w.activeJobs < w.maxJobs);
    if (!candidates.length) return null;
    // Prefer lowest load ratio, then highest CPU * free RAM score
    candidates.sort((a, b) => {
      const preferred = task.central?.session?.worker;
      if (preferred && (a.workerId === preferred || b.workerId === preferred))
        return Number(b.workerId === preferred) - Number(a.workerId === preferred);
      const loadA = a.maxJobs > 0 ? a.activeJobs / a.maxJobs : a.activeJobs / Math.max(1, a.cpus);
      const loadB = b.maxJobs > 0 ? b.activeJobs / b.maxJobs : b.activeJobs / Math.max(1, b.cpus);
      if (loadA !== loadB) return loadA - loadB;
      return (b.cpus * 1000 + b.memFreeMb) - (a.cpus * 1000 + a.memFreeMb);
    });
    return candidates[0];
  }

  enqueueTask(spec = {}, centralJob = null) {
    const taskId = 'ct-' + (centralJob ? crypto.randomUUID() : crypto.randomUUID().slice(0, 12));
    const task = {
      taskId,
      kind: spec.kind || 'compute', // 'compute' | 'agent' | 'git-sync'
      label: String(spec.label || spec.kind || 'task').slice(0, 160),
      projectId: spec.projectId || null,
      repoUrl: spec.repoUrl || null,
      catalogVersion: spec.catalogVersion || null,
      requireAgent: spec.agent || spec.requireAgent || null,
      requireTools: Array.isArray(spec.requireTools) ? spec.requireTools : [],
      targetWorker: spec.targetWorker || null,
      payload: spec.payload || {},
      requestedBy: spec.requestedBy || 'gui',
      status: 'queued',
      assignedTo: null,
      assignedHost: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      result: null,
      error: null
    };
    if (centralJob && this.central) {
      task.central = centralJob.details;
      this.central.dispatch(centralJob.job, task);
    }
    this.tasks.set(taskId, task);
    this.schedule();
    return task;
  }

  schedule() {
    this.pruneStale();
    for (const t of this.tasks.values()) {
      if (t.status !== 'queued') continue;
      const w = this.pickWorker(t);
      if (!w) continue;
      t.status = 'assigned';
      t.assignedTo = w.workerId;
      t.assignedHost = w.hostname;
      t.startedAt = new Date().toISOString();
      w.activeJobs++;
      // Wake any long-polling worker immediately
      const waiters = this.pollWaiters.get(w.workerId);
      if (waiters && waiters.length) {
        const next = waiters.shift();
        clearTimeout(next.timer);
        next.resolve(this.claim(t));
      }
      this.onChange('task.assigned', t);
    }
  }

  // Long-poll endpoint called by worker-agent.js
  pollTask(workerId, waitMs = 15000, active) {
    const w = this.workers.get(workerId);
    if (!w) throw Error('등록되지 않은 워커입니다.');
    w.lastSeenMs = Date.now();
    w.status = 'online';

    // A lost poll response has not started the CLI. Re-offer the exact
    // existing claim only to this worker until it saves and accepts it.
    if (this.central && Array.isArray(active)) {
      for (const t of this.tasks.values()) {
        if (t.central && t.assignedTo === workerId && t.status === 'running' && !t.accepted && !active.includes(t.taskId))
          return Promise.resolve(t);
      }
    }
    // Check if an assigned task is already waiting for this worker
    for (const t of this.tasks.values()) {
      if (t.assignedTo === workerId && t.status === 'assigned') {
        return Promise.resolve(this.claim(t));
      }
    }
    this.schedule();
    for (const t of this.tasks.values()) {
      if (t.assignedTo === workerId && t.status === 'assigned') {
        return Promise.resolve(this.claim(t));
      }
    }

    return new Promise(resolve => {
      const list = this.pollWaiters.get(workerId) || [];
      const entry = {
        resolve,
        timer: setTimeout(() => {
          const idx = list.indexOf(entry);
          if (idx >= 0) list.splice(idx, 1);
          resolve(null);
        }, Math.min(Math.max(Number(waitMs) || 10000, 500), 30000))
      };
      entry.timer.unref();
      list.push(entry);
      this.pollWaiters.set(workerId, list);
    });
  }

  failTask(t, why) {
    if (t.status === 'done' || t.status === 'failed') return t;
    t.status = 'failed'; t.finishedAt = new Date().toISOString(); t.error = why;
    if (t.central) { this.central.save(t); this.central.closeControls(t); }
    const waiters = this.waiters.get(t.taskId) || [];
    this.waiters.delete(t.taskId);
    for (const wt of waiters) { clearTimeout(wt.timer); wt.resolve(t); }
    this.onChange('task.done', t);
    return t;
  }

  completeTask(taskId, workerId, { ok, result = null, error = null }) {
    const t = this.tasks.get(taskId);
    if (!t) throw Error('작업을 찾을 수 없습니다: ' + taskId);
    // only the worker the task is assigned to may finish it, once: an unassigned task, another worker's or an already finished one is refused
    if (t.central && t.status === 'assigned') throw Error('Worker has not accepted the task');
    if (!t.assignedTo) throw Error('배정되지 않은 작업은 완료할 수 없습니다.');
    if (t.assignedTo !== workerId) throw Error('할당된 워커와 일치하지 않습니다.');
    if (t.status === 'done' || t.status === 'failed') throw Error('이미 끝난 작업입니다.');
    const previous = t.status;
    t.status = ok ? 'done' : 'failed';
    t.finishedAt = new Date().toISOString();
    t.result = result;
    t.error = error || null;
    if (t.central) {
      const db = this.central.db;
      db.exec('SAVEPOINT central_complete');
      try {
        this.central.save(t);
        this.central.accept(t);
        db.exec('RELEASE central_complete');
      } catch (e) {
        Object.assign(t, { status: previous, result: null, error: null, finishedAt: null });
        db.exec('ROLLBACK TO central_complete; RELEASE central_complete');
        throw e;
      }
      this.central.closeControls(t);
    }
    const w = this.workers.get(workerId);
    if (w) w.activeJobs = Math.max(0, w.activeJobs - 1);

    const waiters = this.waiters.get(taskId) || [];
    this.waiters.delete(taskId);
    for (const wt of waiters) {
      clearTimeout(wt.timer);
      wt.resolve(t);
    }
    this.schedule();
    this.onChange('task.done', t);
    return t;
  }

  waitTask(taskId, timeoutMs = 120000) {
    const t = this.tasks.get(taskId);
    if (!t) return Promise.reject(Error('작업을 찾을 수 없습니다'));
    if (t.status === 'done' || t.status === 'failed') return Promise.resolve(t);
    return new Promise((resolve, reject) => {
      const list = this.waiters.get(taskId) || [];
      const entry = {
        resolve,
        timer: timeoutMs === 0 ? null : setTimeout(() => {
          const idx = list.indexOf(entry);
          if (idx >= 0) list.splice(idx, 1);
          reject(Error('클러스터 작업 대기 시간 초과: ' + taskId));
        }, timeoutMs)
      };
      entry.timer?.unref();
      list.push(entry);
      this.waiters.set(taskId, list);
    });
  }

  // Fan out multiple independent sub-tasks across ALL online worker nodes simultaneously!
  async fanout(items, { timeoutMs = 120000, requestedBy = 'gui' } = {}) {
    if (!Array.isArray(items) || !items.length) throw Error('분산 실행할 하위 작업 배열을 입력하세요.');
    const online = this.onlineWorkers();
    if (!online.length) throw Error('현재 온라인 상태인 원격 워커 PC가 없습니다. 워커 에이전트(worker-agent.js)를 먼저 연결하세요.');

    const dispatched = items.map((item, idx) => {
      // Spread initial preference round-robin across online workers when caller didn't pin one
      const preferred = item.targetWorker || (online.length > 1 ? online[idx % online.length].workerId : null);
      return this.enqueueTask({
        ...item,
        targetWorker: preferred,
        requestedBy
      });
    });

    const settled = await Promise.all(dispatched.map(t => this.waitTask(t.taskId, timeoutMs).catch(e => ({ ...t, status: 'failed', error: e.message }))));
    const usedWorkers = [...new Set(settled.map(s => s.assignedHost || s.assignedTo).filter(Boolean))];
    return {
      ok: settled.every(s => s.status === 'done'),
      total: settled.length,
      succeeded: settled.filter(s => s.status === 'done').length,
      workersUsed: usedWorkers,
      results: settled
    };
  }

  visible(t) {
    if (!t?.central) return t;
    const { taskId, kind, status, label, projectId, requireAgent, assignedHost, assignedTo, createdAt, startedAt, finishedAt, error } = t;
    return { taskId, kind, status, label, projectId, requireAgent, assignedHost, assignedTo, createdAt, startedAt, finishedAt, error,
      jobId: t.central.jobId, interrupted: status === 'running' && this.workers.get(assignedTo)?.status !== 'online' };
  }

  snapshot() {
    this.pruneStale();
    const workers = [...this.workers.values()].map(w => ({
      ...w,
      lastSeenAgoSec: Math.round((Date.now() - w.lastSeenMs) / 1000)
    }));
    const recentTasks = [...this.tasks.values()].slice(-50).reverse().map(t => this.visible(t));
    return {
      coordinator: {
        hostname: os.hostname(),
        platform: process.platform,
        role: this.role,
        cpus: os.cpus().length,
        memFreeMb: Math.round(os.freemem() / 1048576),
        memTotalMb: Math.round(os.totalmem() / 1048576)
      },
      tailscale: probeTailscalePeers(),
      onlineWorkers: workers.filter(w => w.status === 'online').length,
      totalCpus: workers.filter(w => w.status === 'online').reduce((a, w) => a + w.cpus, 0),
      totalMemFreeMb: workers.filter(w => w.status === 'online').reduce((a, w) => a + w.memFreeMb, 0),
      workers,
      tasks: recentTasks
    };
  }
}

module.exports = { ClusterCoordinator, probeTailscalePeers, STALE_MS };
