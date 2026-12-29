'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('./i18n');
const { secretName } = require('./file-view');

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const WORKER_API = /^\/api\/cluster\/(register|heartbeat|unregister|poll|complete|stream|approval)$/;

// Check every supplied path, including the existing ancestors of a new file.
function editInside(cwd, input) {
  const paths = ['file_path', 'notebook_path', 'path'].filter(k => Object.hasOwn(input, k));
  if (!paths.length) return false;
  try {
    // A worker's filesystem (including its drive letters) may not exist here.
    const local = cwd && fs.lstatSync(cwd, { throwIfNoEntry: false });
    const root = local ? fs.realpathSync.native(cwd) : null;
    const unsafe = file => secretName(file) || /(?:^|[\\/])\.git[\\/]+hooks(?:[\\/]|$)/i.test(file);
    const inside = (base, file) => {
      const rel = path.relative(base, file);
      return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
    };
    return paths.every(k => {
      const file = input[k];
      if (typeof file !== 'string' || !file.trim() || file.includes('\0')) return false;
      if (file.split(/[\\/]/).includes('..') || unsafe(file.replace(/\\/g, '/'))) return false;
      if (!root) return true;
      if (process.platform !== 'win32' && (path.win32.isAbsolute(file) && !path.isAbsolute(file) || file.includes('\\'))) return false;
      let target = path.resolve(cwd, file);
      if (!inside(cwd, target) || target === path.resolve(cwd)) return false;
      // lstat sees dangling links, which must fail realpath rather than count as absent.
      while (!fs.lstatSync(target, { throwIfNoEntry: false })) {
        const parent = path.dirname(target);
        if (target === parent) return false;
        target = parent;
      }
      const real = fs.realpathSync.native(target);
      return inside(root, real) && !unsafe(real);
    });
  } catch { return false; }
}

function createClusterRoutes({
  cluster, versions, remoteTaskJobs, WEB_DIR, isLoopback, workRemoteOk, json, readBody,
  handleLine, broadcast, approvalAsk, approvalSummary, askTool, userPrompts,
  ownerRoutes,
  serveGit = (...args) => require('../studio/vcs/studio-git-http').serve(...args),
  serveMount = (...args) => require('../studio/vcs/studio-dav').serve(...args),
  capabilities = () => require('../studio/ops/studio-bins').capabilities(),
}) {
  // Worker requests arrive before window sign-in. Match only these POSTs and a remote
  // Git request accepted by the coordinator. No other URL skips the window's checks.
  function matchWorker(req, url) {
    if (req.method === 'POST' && WORKER_API.test(url.pathname)) return worker;
    if (url.pathname.startsWith('/work-git/') && !isLoopback(req) && versions && cluster.checkToken(req)) return git;
    return null;
  }

  async function worker(req, res, url) {
    if (!isLoopback(req) && !cluster.checkToken(req)) return json(res, 403, { error: '유효한 클러스터 토큰이 필요합니다.' });
    try {
      const b = JSON.parse(await readBody(req) || '{}');
      const op = url.pathname.slice('/api/cluster/'.length);
      if (op === 'register') return json(res, 200, { ok: true, worker: cluster.registerWorker(b) });
      if (op === 'heartbeat') {
        const w = cluster.heartbeat(String(b.workerId || ''), b);
        if (!w) return json(res, 404, { error: '미등록 워커입니다. 다시 register 하세요.' });
        // Only a worker explicitly opting in can omit the repeated catalog.
        if (req.headers?.prefer === 'return=minimal') return json(res, 200, { ok: true });
        return json(res, 200, { ok: true, worker: w });
      }
      if (op === 'unregister') return json(res, 200, cluster.unregisterWorker(String(b.workerId || '')));
      if (op === 'poll') {
        const id = String(b.workerId || '');
        if (res.destroyed) return;
        const controller = res.once && res.removeListener && new AbortController();
        const closed = () => controller.abort();
        let task;
        try {
          if (controller) {
            res.once('close', closed);
            task = await cluster.pollTask(id, b.waitMs, controller.signal);
          } else {
            task = await cluster.pollTask(id, b.waitMs);
          }
        } finally {
          if (controller) res.removeListener('close', closed);
        }
        if (controller?.signal.aborted) return;
        return json(res, 200, { ok: true, task });
      }
      // Older stream and approval messages omit the worker ID. Completion always needs it.
      const task = cluster.tasks?.get(String(b.taskId || ''));
      const missing = op === 'complete' && !b.workerId;
      const mismatch = b.workerId !== undefined && task?.assignedTo !== b.workerId;
      if (missing || (cluster.tasks && (!task?.assignedTo || mismatch))) {
        return json(res, 403, { error: '할당된 워커와 일치하지 않습니다.' });
      }
      if (op === 'stream') {
        const job = remoteTaskJobs.get(String(b.taskId || ''));
        if (job && job.status !== 'done' && Array.isArray(b.lines)) {
          for (const ln of b.lines) {
            const line = typeof ln === 'string' && ln.trim();
            if (line) handleLine(job, line, { deferFinish: true });
          }
        }
        return json(res, 200, { ok: true });
      }
      if (op === 'approval') {
        // Only the authenticated task mapping selects the owner. Call its handler
        // directly so the request cannot be read, routed or executed twice.
        const job = remoteTaskJobs.get(String(b.taskId || ''));
        const owner = job && job.status !== 'done' && ownerRoutes?.(job);
        return await (owner || routes).answerApproval(res, b, job);
      }
      if (op === 'complete') {
        const t = cluster.completeTask(String(b.taskId || ''), String(b.workerId || ''), { ok: !!b.ok, result: b.result ?? null, error: b.error ?? null });
        return json(res, 200, { ok: true, task: t });
      }
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  async function answerApproval(res, b, job) {
    if (!job || job.status === 'done') {
      return json(res, 200, b.kind === 'codex-card' ? { choice: 'decline' } : { behavior: 'deny', message: '작업이 이미 종료되었습니다' });
    }
    if (b.kind === 'codex-input' && job.agent === 'codex') {
      const answers = await userPrompts.ask(job, b.questions, { requestId: b.requestId, asynchronous: b.asynchronous === true });
      return json(res, 200, { answers });
    }
    if (b.kind === 'codex-card') {
      if (job.mode === 'readonly' || job.mode === 'plan') return json(res, 200, { choice: 'decline' });
      const choice = await approvalAsk(job, b.card && typeof b.card === 'object' ? b.card : {});
      return json(res, 200, { choice: choice || 'decline' });
    }
    const tool = String(b.tool || (b.kind === 'claude' ? '도구' : 'tool'));
    const inp = b.input && typeof b.input === 'object' ? b.input : {};
    if ((job.mode === 'readonly' || job.mode === 'plan') &&
        (EDIT_TOOLS.has(tool) || tool === 'Bash' || tool === 'PowerShell' || tool === 'ExitPlanMode')) {
      broadcast('job.tool', { jobId: job.id, name: tool, detail: T('{0} (읽기 전용이라 거부)', approvalSummary(tool, inp, 300)) });
      return json(res, 200, { behavior: 'deny', message: '읽기 전용 작업입니다.' });
    }
    if (b.kind === 'claude' && job.agent === 'claude' && tool === 'AskUserQuestion') {
      return json(res, 200, await userPrompts.claude(job, inp));
    }
    const edit = (job.mode === 'safe' || job.mode === 'auto') && EDIT_TOOLS.has(tool);
    if (edit && !editInside(job.cwd, inp)) return json(res, 200, { behavior: 'deny' });
    if (b.kind === 'claude') {
      if (edit) {
        broadcast('job.tool', { jobId: job.id, name: tool, detail: T('{0} (편집 자동 허용)', approvalSummary(tool, inp, 300)) });
        return json(res, 200, { behavior: 'allow', updatedInput: inp });
      }
      if (job.allowTools && job.allowTools.has(tool)) return json(res, 200, { behavior: 'allow', updatedInput: inp });
      if (job.mode === 'bypass') {
        broadcast('job.tool', { jobId: job.id, name: tool, detail: T('{0} (자동 허용)', approvalSummary(tool, inp, 300)) });
        return json(res, 200, { behavior: 'allow', updatedInput: inp });
      }
    }
    const ans = await askTool(job, tool, inp);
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

  // Version checks may launch six processes. Never cache a response or a token.
  let versionsUntil = 0, toolVersions;
  function statusCapabilities() {
    if (performance.now() >= versionsUntil) {
      toolVersions = capabilities();
      versionsUntil = performance.now() + 5000;
    }
    return toolVersions;
  }

  async function manage(req, res, url) {
    if (!workRemoteOk(req)) return json(res, 403, { error: T('접근 권한이 없습니다') });
    try {
      if (req.method === 'GET' && url.pathname === '/api/cluster/status') {
        return json(res, 200, {
          ...cluster.snapshot(),
          capabilities: statusCapabilities(),
          clusterTokenConfigured: !!cluster.tokenConfigured,
          ...(isLoopback(req) ? { clusterTokenHint: cluster.token } : {}) // the join command with the real token, only in a window opened on this PC
        });
      }
      if (req.method === 'POST' && req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
      const b = JSON.parse(await readBody(req) || '{}');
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

  const routes = { matchWorker, matchWindow, answerApproval };
  return routes;
}

module.exports = { createClusterRoutes };
