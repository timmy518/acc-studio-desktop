'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('./i18n');

const protocol = require('../cluster/central-protocol');
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const WORKER_API = /^\/api\/cluster\/(register|heartbeat|unregister|chrome|poll|accepted|complete|stream|approval|transfer|control|relay|packet|receipt)$/;

function createClusterRoutes({
  cluster, agent, jobKey, pump, browserPane, versions, remoteTaskJobs, WEB_DIR, isLoopback, workRemoteOk, json, readBody,
  handleLine, broadcast, approvalAsk, approvalSummary, askTool,
  serveGit = (...args) => require('../studio/vcs/studio-git-http').serve(...args),
  serveMount = (...args) => require('../studio/vcs/studio-dav').serve(...args),
  capabilities = () => require('../studio/ops/studio-bins').capabilities(),
}) {
  // Worker requests arrive before window sign-in. Match only these POSTs and a remote
  // Git request accepted by the coordinator. No other URL skips the window's checks.
  function matchWorker(req, url) {
    if (cluster.central && req.method === 'GET' && url.pathname === '/api/central/identity')
      return (request, res) => json(res, 200, cluster.central.info());
    if (req.method === 'POST' && WORKER_API.test(url.pathname)) return worker;
    if (url.pathname.startsWith('/work-git/') && !isLoopback(req) && versions && cluster.checkToken(req)) return git;
    return null;
  }

  async function worker(req, res, url) {
    if ((cluster.central || !isLoopback(req)) && !cluster.checkToken(req)) return json(res, 403, { error: '유효한 클러스터 토큰이 필요합니다.' });
    try {
      let b = JSON.parse(await readBody(req) || '{}');
      let op = url.pathname.slice('/api/cluster/'.length);
      const central = cluster.central;
      if (['transfer', 'control', 'relay', 'packet', 'receipt', 'accepted'].includes(op) && !central) return json(res, 404, { error: 'Central mode is off' });
      if (op === 'chrome') {
        if (!central || central.standby || !cluster.token || !browserPane?.chromeWorker)
          return json(res, 403, { closed: true });
        return json(res, 200, await browserPane.chromeWorker(b));
      }
      if (op === 'register') {
        const worker = cluster.registerWorker(b);
        if (central) browserPane?.registerChrome?.(worker, b.chrome);
        return json(res, 200, { ok: true, worker, ...(central && { central: central.info() }) });
      }
      if (op === 'heartbeat') {
        const w = cluster.heartbeat(String(b.workerId || ''), b);
        if (!w) return json(res, 404, { error: '미등록 워커입니다. 다시 register 하세요.' });
        return json(res, 200, { ok: true, worker: w });
      }
      if (op === 'unregister') {
        const result = cluster.unregisterWorker(String(b.workerId || ''));
        if (central) browserPane?.registerChrome?.();
        return json(res, 200, result);
      }
      if (op === 'poll') {
        const id = String(b.workerId || '');
        const task = await (central ? cluster.pollTask(id, b.waitMs, b.active) : cluster.pollTask(id, b.waitMs));
        return json(res, 200, { ok: true, task });
      }
      if (central && op === 'receipt') {
        const confirmed = central.receipt(b);
        return json(res, 200, { confirmed, active: !!cluster.owned(b) });
      }
      if (central && op === 'complete' && central.completed(b)) return json(res, 200, { ok: true, confirmed: true });
      const task = central && cluster.owned(b);
      if (central && (b.claim || cluster.tasks.get(b.taskId)?.central || ['transfer', 'control', 'relay', 'packet', 'accepted'].includes(op))) {
        if (!task) return json(res, 409, { error: T('작업 실행 권한이 만료되었습니다.') });
        const job = remoteTaskJobs.get(task.taskId);
        if (op === 'packet') {
          const part = protocol.packet(central, task, b);
          if (!part.body) return json(res, 200, part);
          op = b.action;
          b = part.body;
        }
        if (op === 'accepted') {
          if (!task.accepted) {
            if (!/^[0-9a-f]{32}$/.test(b.delivery)) throw Error('Invalid delivery');
            task.accepted = b.delivery;
            try { central.save(task); } catch (e) { task.accepted = false; throw e; }
          }
          return json(res, 200, { ok: task.accepted === b.delivery });
        }
        if (op === 'relay') return await protocol.relay(task, job, b, agent, jobKey, res);
        if (op === 'control') return json(res, 200, central.control(task, b));
        if (op === 'transfer') return json(res, 200, await central.workspaces.transfer(job, task, b));
        if (op === 'stream') {
          if (!Number.isSafeInteger(b.seq) || b.seq < 1 || !Array.isArray(b.lines)) throw Error('Invalid progress record');
          const next = (task.lastStream || 0) + 1;
          if (b.seal) {
            if (b.seq >= next) return json(res, 200, { replayFrom: next });
            if ((task.saved || 0) < b.seq) {
              task.saved = task.lastStream;
              try { central.save(task); } catch (e) { task.saved = 0; throw e; }
            }
            return json(res, 200, { ok: true, saved: task.saved });
          }
          if (b.seq < next) return json(res, 200, { ok: true, saved: task.saved || 0 });
          if (b.seq > next) return json(res, 200, { replayFrom: next });
        }
        if (op === 'complete' && b.ok && ['copy', 'chat'].includes(task.central.policy.mode) &&
            !['readonly', 'plan'].includes(job.mode) && !central.workspaces.committed(task.taskId))
          return json(res, 409, { error: T('작업 파일이 아직 NAS에 저장되지 않았습니다.') });
      }
      if (op === 'stream') {
        const job = remoteTaskJobs.get(String(b.taskId || ''));
        if (job && job.status !== 'done' && Array.isArray(b.lines)) {
          for (const ln of b.lines) {
            if (typeof ln !== 'string' || !ln.trim()) continue;
            if (task && require('../cluster/worker-changes').receiveChange(job, task, versions?.fileJournal, ln)) continue;
            handleLine(job, ln.trim(), { deferFinish: true });
          }
          if (task) protocol.progress(central, job, task, b.seq);
        }
        return json(res, 200, task ? { ok: true, saved: task.saved || 0 } : { ok: true });
      }
      if (op === 'approval') return await answerApproval(res, b);
      if (op === 'complete') {
        const t = cluster.completeTask(String(b.taskId || ''), String(b.workerId || ''), { ok: !!b.ok, result: b.result ?? null, error: b.error ?? null });
        return json(res, 200, t.central ? { ok: true, confirmed: true } : { ok: true, task: t });
      }
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  async function answerApproval(res, b) {
    const job = remoteTaskJobs.get(String(b.taskId || ''));
    if (!job || job.status === 'done') {
      return json(res, 200, b.kind === 'codex-card' ? { choice: 'decline' } : { behavior: 'deny', message: '작업이 이미 종료되었습니다' });
    }
    if (b.kind === 'codex-card') {
      const choice = await approvalAsk(job, b.card && typeof b.card === 'object' ? b.card : {});
      return json(res, 200, { choice: choice || 'decline' });
    }
    if (b.kind === 'claude') {
      const tool = String(b.tool || '도구');
      const inp = b.input && typeof b.input === 'object' ? b.input : {};
      if (job.mode === 'safe' && EDIT_TOOLS.has(tool)) {
        broadcast('job.tool', { jobId: job.id, name: tool, detail: T('{0} (편집 자동 허용)', approvalSummary(tool, inp, 300)) });
        return json(res, 200, { behavior: 'allow', updatedInput: inp });
      }
      if (job.allowTools && job.allowTools.has(tool)) return json(res, 200, { behavior: 'allow', updatedInput: inp });
      if (job.mode === 'bypass') {
        broadcast('job.tool', { jobId: job.id, name: tool, detail: T('{0} (자동 허용)', approvalSummary(tool, inp, 300)) });
        return json(res, 200, { behavior: 'allow', updatedInput: inp });
      }
      const ans = await askTool(job, tool, inp);
      return json(res, 200, ans || { behavior: 'deny' });
    }
    const ans = await askTool(job, String(b.tool || 'tool'), b.input && typeof b.input === 'object' ? b.input : {});
    return json(res, 200, ans || { behavior: 'deny' });
  }

  function git(req, res, url) {
    return serveGit(versions.studio, req, res, url, { allowPush: true });
  }

  // The remaining routes run after sign-in and the common restart check.
  function matchWindow(req, url) {
    if (url.pathname.startsWith('/work-git/') || url.pathname.startsWith('/work-mount/')) return share;
    if (url.pathname === '/cluster' && req.method === 'GET') return page;
    if (url.pathname.startsWith('/api/cluster/')) return manage;
    return null;
  }

  function share(req, res, url) {
    if (!versions || !workRemoteOk(req)) return json(res, 403, { error: T('로컬 시험판 전용') });
    if (url.pathname.startsWith('/work-git/')) return git(req, res, url);
    return serveMount(versions.studio, req, res, url);
  }

  function page(req, res) {
    if (!workRemoteOk(req)) return json(res, 403, { error: T('접근 권한이 없습니다') });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(WEB_DIR, 'cluster.html')));
  }

  async function manage(req, res, url) {
    if (!workRemoteOk(req)) return json(res, 403, { error: T('접근 권한이 없습니다') });
    try {
      if (req.method === 'GET' && url.pathname === '/api/cluster/status') {
        return json(res, 200, {
          ...cluster.snapshot(),
          ...(cluster.central && { central: protocol.status(cluster.central) }),
          capabilities: capabilities(),
          clusterTokenConfigured: !!cluster.tokenConfigured,
          ...(isLoopback(req) && !cluster.central ? { clusterTokenHint: cluster.token } : {}) // the join command with the real token, only in a window opened on this PC
        });
      }
      if (req.method === 'POST' && req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
      const b = JSON.parse(await readBody(req) || '{}');
      if (cluster.central && req.method === 'POST' && url.pathname === '/api/cluster/estimate') {
        return json(res, 200, await cluster.central.workspaces.estimate(b.cwd, b));
      }
      if (cluster.central && req.method === 'POST' && url.pathname === '/api/cluster/project') {
        const policy = cluster.central.setPolicy(b.cwd, b);
        pump();
        return json(res, 200, { ok: true, policy });
      }
      if (cluster.central && req.method === 'POST' && url.pathname === '/api/cluster/reconcile') {
        return json(res, 200, protocol.reconcile(cluster.central, cluster.tasks.get(b.taskId), b.confirm));
      }
      if (req.method === 'POST' && url.pathname === '/api/cluster/dispatch') {
        const t = cluster.enqueueTask({ ...b, requestedBy: b.requestedBy || 'gui' });
        if (b.wait !== false) {
          const done = await cluster.waitTask(t.taskId, Math.min(Number(b.timeoutMs) || 120000, 300000));
          return json(res, 200, done);
        }
        return json(res, 202, t);
      }
      if (req.method === 'POST' && url.pathname === '/api/cluster/fanout') {
        const resFan = await cluster.fanout(b.tasks || [], { timeoutMs: Math.min(Number(b.timeoutMs) || 120000, 300000), requestedBy: b.requestedBy || 'gui' });
        return json(res, 200, resFan);
      }
      if (req.method === 'POST' && url.pathname === '/api/cluster/dispatch-agent') {
        const agent = String(b.agent || 'codex');
        if (!['claude', 'codex', 'antigravity'].includes(agent)) return json(res, 400, { error: T('지원하지 않는 모델: {0}', agent) });
        const t = cluster.enqueueTask({
          kind: 'agent',
          label: b.label || ('remote-' + agent),
          projectId: b.projectId || null,
          repoUrl: b.repoUrl || null,
          requireAgent: agent,
          targetWorker: b.targetWorker || null,
          payload: { agent, prompt: String(b.prompt || ''), mode: b.mode || 'safe', branch: b.branch || null, pushBranch: b.pushBranch || null, timeoutMs: b.timeoutMs || 240000 },
          requestedBy: b.requestedBy || 'gui'
        });
        if (b.wait !== false) {
          const done = await cluster.waitTask(t.taskId, Math.min(Number(b.timeoutMs) || 180000, 300000));
          return json(res, 200, done);
        }
        return json(res, 202, t);
      }
      return json(res, 404, { error: T('알 수 없는 클러스터 경로') });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  return { matchWorker, matchWindow };
}

module.exports = { createClusterRoutes };
