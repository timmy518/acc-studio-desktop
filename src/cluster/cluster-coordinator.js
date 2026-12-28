'use strict';
// NAS-Main / Tailscale Multi-Device Compute Coordinator.
// Manages connected PC/laptop/NAS worker nodes, dispatches single tasks (e.g. mobile -> PC offload
// or failover when primary PC is off), and fans out parallel sub-tasks across multiple worker nodes.
const crypto = require('node:crypto');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { findBin } = require('../studio/ops/studio-bins');
const { cleanChildEnv } = require('../server/cli-runtime');

const STALE_MS = 45000;

function probeTailscalePeers() {
  const ts = findBin('tailscale');
  if (!ts) return { available: false, self: null, peers: [] };
  try {
    const raw = execFileSync(ts, ['status', '--json'], { env: cleanChildEnv(), encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] });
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

const validModel = s => typeof s === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(s);
const validEffort = s => typeof s === 'string' && /^[a-z0-9_-]{1,24}$/i.test(s);

function sanitizeModelCatalog(models) {
  if (!models || typeof models !== 'object') return { codex: [], antigravity: [] };
  const codex = Array.isArray(models.codex)
    ? models.codex.filter(m => m && validModel(m.slug)).slice(0, 80).map(m => ({
      slug: m.slug,
      name: String(m.name || m.slug).trim().slice(0, 120),
      default_level: validEffort(m.default_level) ? m.default_level : '',
      ...(m.isDefault === true ? { isDefault: true } : {}),
      levels: Array.isArray(m.levels) ? m.levels.filter(validEffort).slice(0, 12) : []
    }))
    : [];
  const antigravity = Array.isArray(models.antigravity)
    ? models.antigravity.filter(m => m && validModel(m.slug)).slice(0, 120).map(m => ({
      slug: m.slug,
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
    // Keep public history intact. A requeued task retains its original insertion order.
    this.unfinished = new Set();
    this.recentTasks = [];
    this.waiters = new Map();       // taskId -> [{ resolve, reject, timer }]
    this.pollWaiters = new Map();   // workerId -> [{ resolve, timer }]
    this.onChange = opts.onChange || (() => {});
  }

  checkToken(req) {
    if (!this.token) return false;
    const hdr = String(req.headers['x-cluster-token'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const actual = Buffer.from(hdr, 'utf8'), expected = Buffer.from(this.token, 'utf8');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  registerWorker(info = {}) {
    const id = String(info.workerId || crypto.randomUUID()).slice(0, 64);
    const now = Date.now();
    const w = {
      workerId: id,
      hostname: String(info.hostname || 'unknown').slice(0, 120),
      tailscaleIp: String(info.tailscaleIp || '').slice(0, 64),
      platform: String(info.platform || 'unknown'),
      cpus: Number(info.cpus) || 1,
      memTotalMb: Number(info.memTotalMb) || 0,
      memFreeMb: Number(info.memFreeMb) || 0,
      gpu: info.gpu ? String(info.gpu).slice(0, 120) : null,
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
    if (stats.memFreeMb !== undefined) w.memFreeMb = Number(stats.memFreeMb) || 0;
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
    const polls = this.pollWaiters.get(workerId);
    this.pollWaiters.delete(workerId);
    if (polls) for (const p of polls) { clearTimeout(p.timer); p.resolve(null); }
    // Re-queue any assigned tasks that were running on the disconnected worker!
    for (const t of this.unfinished) {
      if (t.assignedTo === workerId && (t.status === 'assigned' || t.status === 'running')) {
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
      if (w.status !== 'offline' && now - w.lastSeenMs > STALE_MS) {
        w.status = 'offline';
        for (const t of this.unfinished) {
          if (t.assignedTo === w.workerId && t.status === 'assigned') {
            t.status = 'queued';
            t.assignedTo = null;
            t.requeuedFrom = w.workerId;
          } else if (t.assignedTo === w.workerId && t.status === 'running') {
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

  pickWorker(task, excludeIds = new Set()) {
    let candidates = this.onlineWorkers().filter(w => {
      if (excludeIds.has(w.workerId)) return false;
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
    // Capacity comes after model reservation. Keep the first worker on exact ties.
    let best = null, bestLoad, bestScore;
    for (const w of candidates) {
      if (w.maxJobs !== 0 && w.activeJobs >= w.maxJobs) continue;
      const load = w.activeJobs / (w.maxJobs > 0 ? w.maxJobs : Math.max(1, w.cpus));
      const score = w.cpus * 1000 + w.memFreeMb;
      if (!best || load < bestLoad || (load === bestLoad && score > bestScore)) {
        best = w;
        bestLoad = load;
        bestScore = score;
      }
    }
    return best;
  }

  enqueueTask(spec = {}) {
    const taskId = 'ct-' + crypto.randomUUID().slice(0, 12);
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
    this.tasks.set(taskId, task);
    this.unfinished.add(task);
    this.recentTasks.push(task);
    if (this.recentTasks.length > 50) this.recentTasks.shift();
    this.schedule();
    return task;
  }

  schedule() {
    this.pruneStale();
    if (!this.unfinished.size) return;
    let capacityChecked = false;
    for (const t of this.unfinished) {
      if (t.status !== 'queued') continue;
      const w = this.pickWorker(t);
      // A full pool cannot accept any later task. Check once until a slot is used.
      if (!w && !capacityChecked) {
        if (![...this.workers.values()].some(x => x.status === 'online' && (!x.maxJobs || x.activeJobs < x.maxJobs))) break;
        capacityChecked = true;
      }
      if (!w) continue;
      capacityChecked = false;
      t.status = 'assigned';
      t.assignedTo = w.workerId;
      t.assignedHost = w.hostname;
      t.startedAt = new Date().toISOString();
      w.activeJobs++;
      // Wake any long-polling worker immediately
      const waiters = this.pollWaiters.get(w.workerId);
      if (waiters && waiters.length) {
        const next = waiters.shift();
        if (!waiters.length) this.pollWaiters.delete(w.workerId);
        clearTimeout(next.timer);
        t.status = 'running';
        next.resolve(t);
      }
      this.onChange('task.assigned', t);
    }
  }

  // Long-poll endpoint called by worker-agent.js
  pollTask(workerId, waitMs = 15000, signal) {
    const w = this.workers.get(workerId);
    if (!w) throw Error('등록되지 않은 워커입니다.');
    if (signal?.aborted) return Promise.resolve(null);
    w.lastSeenMs = Date.now();
    w.status = 'online';

    // Check if an assigned task is already waiting for this worker
    for (const t of this.unfinished) {
      if (t.assignedTo === workerId && t.status === 'assigned') {
        t.status = 'running';
        return Promise.resolve(t);
      }
    }
    this.schedule();
    for (const t of this.unfinished) {
      if (t.assignedTo === workerId && t.status === 'assigned') {
        t.status = 'running';
        return Promise.resolve(t);
      }
    }

    return new Promise(resolve => {
      const list = this.pollWaiters.get(workerId) || [];
      const cancel = () => {
        const idx = list.indexOf(entry);
        if (idx < 0) return;
        list.splice(idx, 1);
        if (!list.length) this.pollWaiters.delete(workerId);
        clearTimeout(entry.timer);
        entry.resolve(null);
      };
      const entry = {
        resolve(task) {
          signal?.removeEventListener('abort', cancel);
          resolve(task);
        },
        timer: setTimeout(cancel, Math.min(Math.max(Number(waitMs) || 10000, 500), 30000))
      };
      signal?.addEventListener('abort', cancel, { once: true });
      entry.timer.unref();
      list.push(entry);
      this.pollWaiters.set(workerId, list);
    });
  }

  failTask(t, why) {
    if (t.status === 'done' || t.status === 'failed') return t;
    this.unfinished.delete(t);
    t.status = 'failed'; t.finishedAt = new Date().toISOString(); t.error = why;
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
    if (!t.assignedTo) throw Error('배정되지 않은 작업은 완료할 수 없습니다.');
    if (t.assignedTo !== workerId) throw Error('할당된 워커와 일치하지 않습니다.');
    if (t.status === 'done' || t.status === 'failed') throw Error('이미 끝난 작업입니다.');
    this.unfinished.delete(t);
    t.status = ok ? 'done' : 'failed';
    t.finishedAt = new Date().toISOString();
    t.result = result;
    t.error = error || null;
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
        timer: setTimeout(() => {
          const idx = list.indexOf(entry);
          if (idx >= 0) list.splice(idx, 1);
          if (!list.length) this.waiters.delete(taskId);
          reject(Error('클러스터 작업 대기 시간 초과: ' + taskId));
        }, timeoutMs)
      };
      entry.timer.unref();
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

  snapshot() {
    this.pruneStale();
    const now = Date.now();
    let onlineWorkers = 0, totalCpus = 0, totalMemFreeMb = 0;
    const workers = Array.from(this.workers.values(), w => {
      if (w.status === 'online') {
        onlineWorkers++;
        totalCpus += w.cpus;
        totalMemFreeMb += w.memFreeMb;
      }
      return { ...w, lastSeenAgoSec: Math.round((now - w.lastSeenMs) / 1000) };
    });
    // Share only host probes during bursts of status requests. Keep worker,
    // task and memory data live and never share caller-owned peer objects.
    if (!this.hostProbe || performance.now() >= this.hostProbe.until) {
      const cpus = os.cpus().length;
      const tailscale = probeTailscalePeers();
      this.hostProbe = { cpus, tailscale, until: performance.now() + 1000 };
    }
    return {
      coordinator: {
        hostname: os.hostname(),
        platform: process.platform,
        role: this.role,
        cpus: this.hostProbe.cpus,
        memFreeMb: Math.round(os.freemem() / 1048576),
        memTotalMb: Math.round(os.totalmem() / 1048576)
      },
      tailscale: structuredClone(this.hostProbe.tailscale),
      onlineWorkers, totalCpus, totalMemFreeMb,
      workers,
      tasks: this.recentTasks.slice().reverse()
    };
  }
}

module.exports = { ClusterCoordinator, probeTailscalePeers, STALE_MS, validModel, validEffort };
