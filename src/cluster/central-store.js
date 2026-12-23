'use strict';

// Durable ownership is separate from the worker heartbeat. Missing a heartbeat
// cannot tell us whether a CLI already performed an external action.
const { randomUUID, createHash } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { T } = require('../server/i18n');
const { WorkspaceServer } = require('./workspace-server');

const inputFields = ('id requestId requestDigest account accountUnavailable agent text cwd mode model effort attachments resumeId fork createdAt ultracode ' +
  'root sendGroup crossFrom direct kind forkFrom relayFrom relayBy relayKind relayDepth chosenProject command worker ' +
  'commandChoice branchOf teamRun roleOverride delegateFrom delegateFromAgent sessionId startedAt turnId version ' +
  'agentTools toolsHeadSent queueOrder originalRequest review instr branchKey studio forkName forkSourceName cutTs ' +
  'debateId debateTools turnCtxId relay turnContext contextIndex tcTurn tcId projectId flags aliases commandAliases').split(' ');
const copyJob = job => {
  const out = {};
  for (const k of inputFields) if (job[k] !== undefined) out[k] = job[k];
  if (job.fileJournal) out.journalId = job.fileJournal.id;
  if (job.tc) out.tc = { ...job.tc, byTool: [...job.tc.byTool] };
  if (job.group) out.group = { id: job.group.id, root: job.group.root || null };
  return out;
};
const fingerprint = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const fresh = () => new Date().toISOString();

class CentralStore {
  constructor(db, { stateDir, area, uploads, cluster }) {
    if (!db) throw Error('The central server requires its local work database.');
    this.db = db;
    this.forcedStandby = process.env.ACC_CENTRAL_STANDBY === '1';
    this.gate = process.env.ACC_CENTRAL_GATE === '1';
    this.gateFile = path.join(stateDir, 'central-active.json');
    this.cluster = cluster;
    if (cluster.role !== 'nas-coordinator' || !area) throw Error('Set CLUSTER_ROLE and WORK_VERSION_AREA before enabling central storage.');
    this.area = fs.realpathSync(area);
    this.stateDir = stateDir;
    if (!cluster.tokenConfigured) throw Error('Set a persistent cluster token before enabling the NAS coordinator.');
    this.requests = new Map();
    this.policies = new Map();
    db.exec([
      'CREATE TABLE IF NOT EXISTS central_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS central_jobs (id TEXT PRIMARY KEY, request_id TEXT UNIQUE, digest TEXT, phase TEXT NOT NULL, input TEXT, task TEXT, receipt TEXT, updated TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS central_sessions (id TEXT, agent TEXT, worker TEXT NOT NULL, native TEXT NOT NULL, PRIMARY KEY(id, agent))',
      'CREATE TABLE IF NOT EXISTS central_groups (id TEXT PRIMARY KEY, root TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS central_projects (cwd TEXT PRIMARY KEY, policy TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS central_receipts (task TEXT PRIMARY KEY, worker TEXT, proof TEXT NOT NULL, result TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS central_commits (task TEXT PRIMARY KEY, manifest TEXT NOT NULL, applied TEXT NOT NULL)',
    ].join(';\n'));
    db.prepare("INSERT OR IGNORE INTO central_meta VALUES ('server',?)").run(randomUUID());
    this.id = db.prepare("SELECT value FROM central_meta WHERE name='server'").get().value;
    this.standby = this.forcedStandby || this.gate;
    if (!this.forcedStandby && this.gate && fs.existsSync(this.gateFile)) {
      const marker = JSON.parse(fs.readFileSync(this.gateFile, 'utf8'));
      this.standby = marker.id !== this.id || marker.active !== true;
    }
    for (const row of db.prepare('SELECT * FROM central_projects').all()) this.policies.set(row.cwd, JSON.parse(row.policy));
    this.workspaces = new WorkspaceServer({ db, stateDir, area: this.area, uploads });
  }

  async switchMode({ id, action }, busyReason, backup) {
    if (!this.gate || this.forcedStandby || id !== this.id || !['activate', 'rollback'].includes(action))
      throw Error('Invalid deployment or coordinator identity');
    if (this.switching || busyReason() || this.requests.size || this.cluster.onlineWorkers().some(w => w.activeJobs) ||
        this.db.prepare("SELECT id FROM central_jobs WHERE phase!='done' LIMIT 1").get()) throw Error('Drain all work first');
    const source = path.join(this.stateDir, 'central-source.json');
    if (action === 'activate' && fs.existsSync(source) && !JSON.parse(fs.readFileSync(source, 'utf8')).ready)
      throw Error('This is a rehearsal. Stage an unchanged source before activation.');
    const persist = active => {
      fs.writeFileSync(this.gateFile + '.tmp', JSON.stringify({ id, active, at: fresh() }), { mode: 0o600, flush: true });
      fs.renameSync(this.gateFile + '.tmp', this.gateFile);
      this.standby = !active;
    };
    this.switching = true;
    try {
      persist(false);
      const result = await backup.runNow('central-' + action);
      if (!result.ok) throw Error('Backup verification failed. The coordinator is still in standby.');
      if (action === 'activate') persist(true);
      return { ...this.info(), verifiedBackup: true };
    } finally { this.switching = false; }
  }

  info() {
    return { id: this.id, role: 'nas-coordinator', protocol: 1, standby: this.standby };
  }

  policy(cwd) {
    return this.policies.get(path.resolve(cwd)) || { mode: 'copy', worker: '', include: [] };
  }

  setPolicy(cwd, input) {
    const dir = this.workspaces.project(cwd);
    const policy = this.workspaces.validatePolicy(input);
    if (this.db.prepare("SELECT input FROM central_jobs WHERE phase!='done'").all().some(r => JSON.parse(r.input).cwd === dir))
      throw Error(T('이 폴더에서 대기 중이거나 실행 중인 요청이 있습니다.'));
    this.db.prepare('INSERT OR REPLACE INTO central_projects VALUES (?,?)').run(dir, JSON.stringify(policy));
    this.policies.set(dir, policy);
    return policy;
  }

  native(job) {
    if (!job.resumeId) return null;
    return this.db.prepare('SELECT worker,native FROM central_sessions WHERE id=? AND agent=?').get(job.resumeId, job.agent);
  }

  remember(job, task) {
    const id = task.result?.nativeSession;
    if (job.sessionId && id && /^[\w.:~-]{1,256}$/.test(id)) {
      this.db.prepare('INSERT OR REPLACE INTO central_sessions VALUES (?,?,?,?)').run(job.sessionId, job.agent, task.assignedTo, id);
    }
  }

  accepts(worker, job) {
    const policy = this.policy(job.cwd);
    if (this.standby || policy.mode === 'hold') return false;
    if (worker.protocol !== 1 || !worker.agents.includes(job.agent)) return false;
    if (job.account?.worker && (worker.workerId !== job.account.worker || !worker.profiles?.some(r =>
      r.id === job.account.id && r.agent === job.agent && r.generation === job.account.generation))) return false;
    if (policy.worker && policy.worker !== worker.workerId) return false;
    if (policy.mode === 'bound' && !worker.bindings.includes(policy.binding)) return false;
    return true;
  }

  busyBinding(job, running, sameConversation) {
    const p = this.policy(job.cwd);
    // Only this mode shares a mutable folder. Copies have independent
    // checkouts and compare their base hashes at publication instead.
    if (p.mode !== 'bound' || job.studio || ['readonly', 'plan'].includes(job.mode)) return false;
    for (const set of Object.values(running)) for (const r of set) {
      if (r === job || r.studio || ['readonly', 'plan'].includes(r.mode)) continue;
      const other = this.policy(r.cwd);
      if (other.mode !== 'bound' || p.worker !== other.worker) continue;
      const overlaps = this.cluster.workers?.get(p.worker)?.overlapping;
      if (p.binding !== other.binding && !overlaps?.some(pair => pair.includes(p.binding) && pair.includes(other.binding))) continue;
      // A shared chat can use multiple agents on the same binding, including
      // a relay whose sender is waiting for the other agent's answer. Keep
      // checking for unrelated writers and overlapping parent/child folders.
      if (job.agent !== r.agent && job.cwd === r.cwd && p.binding === other.binding && sameConversation(job, r)) continue;
      if (job.worker?.leadJobId === r.id || job.delegateFrom === r.id || job.branchOf === r.id) continue;
      return true;
    }
    return false;
  }

  available(job) {
    return this.cluster.onlineWorkers().some(w => this.accepts(w, job));
  }

  // Reserve a receive slot before awaiting validation, including a multi-part
  // attachment list. A retry uses the original receipt, even after a restart.
  async send(body, run, json, res) {
    if (!body.requestId) return run();
    const id = String(body.requestId);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) return json(res, 400, { error: 'Invalid request id' });
    // Rebuilding a dropped request on a different client can reorder JSON
    // fields or replace a consumed attachment-list handle.
    const digest = createHash('sha256').update(JSON.stringify(body, (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)).digest('hex');
    const conflict = () => json(res, 409, { error: T('같은 요청 번호로 다른 내용을 보낼 수 없습니다.') });
    const pending = this.requests.get(id);
    if (pending) {
      if (digest !== pending.digest) return conflict();
      await pending.ready;
    }
    const row = this.db.prepare('SELECT digest,receipt FROM central_jobs WHERE request_id=?').get(id);
    if (row) {
      if (row.digest !== digest) return conflict();
      return json(res, 200, { ...JSON.parse(row.receipt), duplicate: true });
    }
    let done;
    const ready = new Promise(r => { done = r; });
    this.requests.set(id, { ready, digest });
    try { return await run(id, digest); }
    finally { this.requests.delete(id); done(); }
  }

  queue(job) {
    if (this.standby) throw Error(T('NAS 이전 확인 중입니다. 원래 서버에서 작업하세요.'));
    const { id: jobId, agent, root, resumeId, cwd, model, effort } = job;
    const receipt = JSON.stringify({ jobId, agent, root, resumeId, cwd, model, effort, status: 'queued' });
    this.db.prepare('INSERT INTO central_jobs (id,request_id,digest,phase,input,receipt,updated) VALUES (?,?,?,?,?,?,?)')
      .run(job.id, job.requestId || null, job.requestDigest || null, 'queued', JSON.stringify(copyJob(job)), receipt, fresh());
  }

  loadGroup(group) {
    const row = this.db.prepare('SELECT root FROM central_groups WHERE id=?').get(group.id);
    if (row && !group.root) {
      group.root = row.root;
      group.conv = row.root;
    }
    return group;
  }

  dispatch(job, task) {
    if (job.sendGroup && (job.root || job.group?.root)) {
      this.db.prepare('INSERT OR IGNORE INTO central_groups VALUES (?,?)').run(job.sendGroup, job.root || job.group.root);
    }
    // Preserve the user request and task relation before making it pollable.
    const changed = this.db.prepare("UPDATE central_jobs SET input=?,task=?,phase='pending',updated=? WHERE id=? AND phase='queued'")
      .run(JSON.stringify(copyJob(job)), JSON.stringify(task), fresh(), job.id);
    if (!changed.changes) throw Error('The job no longer owns this dispatch.');
  }

  save(task) {
    if (!task.central) return;
    const phase = task.status === 'assigned' || task.status === 'queued' ? 'pending'
      : task.status === 'running' ? 'running' : 'received';
    const changed = this.db.prepare("UPDATE central_jobs SET phase=?,task=?,updated=? WHERE id=? AND phase!='done'")
      .run(phase, JSON.stringify(task), fresh(), task.central.jobId);
    if (!changed.changes) throw Error('Expired central job');
  }

  append(log, job, entries) {
    // Only a recovered terminal task could already have been appended.
    const prior = new Set();
    if (job.restored && fs.existsSync(log)) {
      for (const line of fs.readFileSync(log, 'utf8').split('\n')) {
        if (!line.includes(job.id)) continue;
        try { const r = JSON.parse(line); if (r.centralJob === job.id) prior.add(r.role); } catch {}
      }
    }
    const lines = entries.filter(r => !prior.has(r.role)).map(r => JSON.stringify({ ...r, centralJob: job.id }) + '\n');
    if (lines.length) fs.appendFileSync(log, lines.join(''), { encoding: 'utf8', flush: true });
  }

  // The worker keeps its checkout until this receipt survives a restart.
  receipt(b) {
    const row = this.db.prepare('SELECT * FROM central_receipts WHERE task=?').get(String(b.taskId));
    return !!row && row.worker === b.workerId && row.proof === fingerprint(b.claim || '');
  }

  completed(b) {
    const row = this.db.prepare('SELECT * FROM central_receipts WHERE task=?').get(String(b.taskId));
    if (!row) return false;
    if (row.worker !== b.workerId || row.proof !== fingerprint(b.claim || '') ||
        row.result !== fingerprint([!!b.ok, b.result || null, b.error || null])) throw Error('Invalid or mismatched receipt');
    return true;
  }

  accept(task) {
    this.db.prepare('INSERT INTO central_receipts VALUES (?,?,?,?)').run(task.taskId, task.assignedTo, fingerprint(task.claim),
      fingerprint([task.status === 'done', task.result, task.error]));
  }

  attach(job, task) {
    job.stopped = !!task.stop;
    job.child = {
      remote: true,
      steer: text => {
        if (job.stopped || task.status !== 'running') return { ok: false, error: T('실행 중인 작업이 아닙니다.') };
        const id = randomUUID();
        (task.messages ||= []).push({ id, text });
        this.save(task);
        return new Promise(resolve => { this.cluster.controls.set(id, resolve); });
      },
      kill: () => {
        task.stop = true;
        if (['assigned', 'queued'].includes(task.status)) this.cluster.failTask(task, T('사용자가 중단'));
        else if (task.status === 'running') this.save(task);
      },
    };
    if (task.progress) Object.assign(job, task.progress);
    if (job.tc && Array.isArray(job.tc.byTool)) job.tc = { ...job.tc, byTool: new Map(job.tc.byTool) };
  }

  control(task, b) {
    if (b.ack && task.messages?.some(m => m.id === b.ack)) {
      task.messages = task.messages.filter(m => m.id !== b.ack);
      this.save(task);
      this.cluster.controls.get(b.ack)?.({ ok: b.ok === true, error: b.error || undefined });
      this.cluster.controls.delete(b.ack);
    }
    return { stop: !!task.stop, messages: task.messages || [] };
  }

  closeControls(task) {
    for (const m of task.messages || []) {
      this.cluster.controls.get(m.id)?.({ ok: false, error: T('작업이 끝났습니다') });
      this.cluster.controls.delete(m.id);
    }
  }

  // A completion outlives the process and the short-lived in-memory job.
  // Reuse the visible conversation log for its answer. A second transcript
  // in the receipt would survive deletion or a change to the conversation.
  finishedJob(id, { refresh, cache, isDeleted }) {
    if (!id) return;
    const row = this.db.prepare("SELECT receipt, updated FROM central_jobs WHERE id=? AND phase='done'").get(id);
    if (!row) return;
    const saved = JSON.parse(row.receipt);
    if (isDeleted(saved.sessionId, row.updated) || isDeleted(saved.root, row.updated)) return;
    refresh();
    const answer = cache.entries.findLast(e => e.centralJob === id && e.session_id === saved.sessionId &&
      e.role === 'assistant' && e.agent === saved.agent);
    return { ...saved, id, finishedAt: row.updated, text_out: answer?.summary || '' };
  }

  finish(job) {
    const receipt = JSON.stringify({ jobId: job.id, agent: job.agent, cwd: job.cwd, status: 'done',
      mode: job.mode, startedAt: job.startedAt, delegateFrom: job.delegateFrom,
      root: job.root || job.sessionId || null, ok: job.ok, error: job.error, sessionId: job.sessionId || null });
    this.db.prepare("UPDATE central_jobs SET phase='done',input=NULL,task=NULL,receipt=?,updated=? WHERE id=?")
      .run(receipt, fresh(), job.id);
  }

  // Only unclaimed jobs can go back to the queue. Once delivered, reconnect to
  // the same run or leave it visible for manual reconciliation. Never run twice.
  restore({ enqueue, jobs, running, sendBatch, resume, broadcast }) {
    const groups = new Map(), waiting = [];
    for (const row of this.db.prepare("SELECT * FROM central_jobs WHERE phase!='done' ORDER BY rowid").all()) {
      const job = JSON.parse(row.input);
      job.restored = true;
      if (job.group) {
        if (!groups.has(job.group.id)) {
          const group = sendBatch ? sendBatch(job.group.id) : {};
          Object.assign(group, job.group);
          groups.set(job.group.id, this.loadGroup(group));
        }
        job.group = groups.get(job.group.id);
      }
      if (row.phase === 'queued') { waiting.push(job); continue; }
      const task = JSON.parse(row.task);
      if (row.phase === 'pending') Object.assign(task, { status: 'queued', assignedTo: null, assignedHost: null });
      this.cluster.tasks.set(task.taskId, task);
      job.status = 'running';
      jobs.set(job.id, job);
      running[job.agent].add(job);
      resume(job, task);
      broadcast('job.note', { jobId: job.id, note: T('NAS에 저장된 작업 상태를 복원했습니다.') });
    }
    for (const job of waiting) enqueue(job, true);
    this.cluster.schedule();
  }
}

module.exports = { CentralStore };
