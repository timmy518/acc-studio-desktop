'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { blockedFolder, canonicalPath, insideFolder, isUnc } = require('./request-trust');
const { secretName } = require('./file-view');
const { T } = require('./i18n');

const versionAssets = new Map([
  ['/versions/studio.js', 'text/javascript; charset=utf-8'],
  ['/versions/studio.css', 'text/css; charset=utf-8'],
  ['/versions/code-diff.css', 'text/css; charset=utf-8'],
  ['/versions/code-diff.js', 'text/javascript; charset=utf-8'],
  ['/versions/cluster.js', 'text/javascript; charset=utf-8']
]);

function createVersionRoutes({
  WEB_DIR, PORT, STUDIO_PAGE, versions, fileJournal, nasBackups, cluster,
  workRemoteOk, isLoopback, fileView, authed, isHttps, json, readBody, holdWork,
  membersOf, rootOf, jobs, nextJobId, enqueue,
}) {
  function match(req, url) {
    if (url.pathname === '/backup' && req.method === 'GET') return backupPage;
    if (url.pathname === '/versions' || url.pathname === '/versions/studio' ||
        versionAssets.has(url.pathname) || url.pathname.startsWith('/api/work-versions')) return handle;
    return null;
  }

  // The page itself can open on a remote device. The backup APIs check access separately.
  function backupPage(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(WEB_DIR, 'backup.html'), 'utf8').replace('</head>', `<meta name="acc-port" content="${PORT}">\n</head>`)); // the page names this server's own port
  }

  function handle(req, res, url) {
    if (!versions || !workRemoteOk(req)) return json(res, 403, { error: T('로컬 시험판 전용') });
    // The cluster and backup pages still load studio.css when the Studio page is closed.
    if (!STUDIO_PAGE && (url.pathname === '/versions/studio' || url.pathname === '/versions/studio.js'
        || /^\/api\/work-versions\/[a-f0-9-]{36}\/studio$/.test(url.pathname))) {
      return json(res, 404, { error: T('에이전트 작업공간은 모델 전용입니다. 여러 모델에게 나눠 맡기면 모델이 work_branch 도구로 분기를 만들고 합칩니다.') });
    }
    const diffAsset = versionAssets.get(url.pathname);
    if (req.method === 'GET' && diffAsset) {
      res.writeHead(200, { 'Content-Type': diffAsset, 'Cache-Control': 'no-cache' });
      const fname = url.pathname === '/versions/studio.js' ? 'studio-ui.js' : url.pathname === '/versions/cluster.js' ? 'cluster-ui.js' : path.basename(url.pathname);
      return res.end(fs.readFileSync(path.join(WEB_DIR, fname)));
    }
    if (req.method === 'GET' && ['/versions', '/versions/studio'].includes(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(WEB_DIR, url.pathname === '/versions/studio' ? 'studio.html' : 'versions.html')));
    }
    return api(req, res, url);
  }

  function unknown(res) { return json(res, 404, { error: T('작업 버전 경로 오류') }); }

  const denied = res => json(res, 403, { error: T('제외된 경로의 파일입니다') });

  async function api(req, res, url) {
    try {
      if (req.method === 'GET' && url.pathname === '/api/work-versions/file-journal') {
        if (!fileJournal) return json(res, 200, { records: [], more: false });
        const p = url.searchParams, sid = p.get('session'), sessions = sid ? [...new Set([sid, ...membersOf(rootOf(sid))])] : undefined;
        const rows = fileJournal.list({
          sessions,
          run: p.get('run'),
          turn: p.get('turn'),
          query: p.get('q'),
          agent: p.get('agent'),
          before: p.get('before')
        });
        return json(res, 200, { records: rows.slice(0, 100), more: rows.length > 100 });
      }
      const journalDownload = /^\/api\/work-versions\/file-journal\/(\d+)\/(before|after)$/.exec(url.pathname);
      if (req.method === 'GET' && journalDownload) {
        if (!fileJournal) return json(res, 404, { error: T('개별 저장 이력이 비활성화되어 있습니다') });
        const id = Number(journalDownload[1]), remote = !isLoopback(req);
        if (remote) {
          // download() returns only the basename. Check the recorded path before loading any bytes.
          const entry = fileJournal.db?.prepare('SELECT file FROM file_journal_entries WHERE id=?').get(id);
          if ([url.searchParams.get('path'), entry?.file].some(p => p && secretName(p))) return denied(res);
        }
        const saved = fileJournal.download(id, journalDownload[2]);
        if (!saved) return json(res, 404, { error: T('이 시점의 파일 본문이 없습니다') });
        if (remote && [saved.name, saved.path, saved.file].some(p => p && secretName(p))) return denied(res);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(saved.name).replace(/'/g, '%27'), 'Content-Length': saved.body.length });
        return res.end(saved.body);
      }
      if (req.method === 'GET' && url.pathname === '/api/work-versions') return json(res, 200, versions.list(url.searchParams.get('q') || '', url.searchParams.get('offset') || 0, url.searchParams.get('agent') || '', url.searchParams.get('changedOnly') === '1', url.searchParams.get('project') || ''));
      if (req.method === 'GET' && url.pathname === '/api/work-versions/summary') return json(res, 200, versions.historySummary());
      if (req.method === 'GET' && url.pathname === '/api/work-versions/capabilities') return json(res, 200, require('../studio/ops/studio-bins').capabilities());
      if (req.method === 'GET' && url.pathname === '/api/work-versions/projects') return json(res, 200, { projects: versions.listRegisteredProjects(), catalog: versions.studio.catalog.listProjects() });
      if (req.method === 'POST' && url.pathname === '/api/work-versions/projects') {
        if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
        const b = JSON.parse(await readBody(req) || '{}');
        if (b.op === 'unregister') return json(res, 200, versions.unregisterProject(String(b.projectId || '')));
        const reg = versions.registerProject(b);
        versions.studio.catalog.linkProject(reg.project_id, {
          name: reg.name,
          folder: reg.folder,
          materialsDir: reg.materials_dir,
          githubRepo: reg.github_repo,
          autoPush: reg.auto_push
        });
        return json(res, 201, reg);
      }
      if (req.method === 'POST' && url.pathname === '/api/work-versions/analyze') {
        if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
        const b = JSON.parse(await readBody(req) || '{}');
        const folder = String(b.folder || '').trim();
        if (!folder) return json(res, 400, { error: T('폴더가 없습니다') });
        const privateDirs = /(?:^|[\\/])(?:state|token)[. ]*(?:[\\/]|$)/i;
        if (blockedFolder(folder, !isLoopback(req), fileView, versions.state, privateDirs)) return denied(res);
        return json(res, 200, versions.studio.catalog.analyzeProject(path.resolve(folder), b));
      }
      if (req.method === 'GET' && url.pathname === '/api/work-versions/catalog') {
        const pid = url.searchParams.get('projectId') || '';
        return json(res, 200, pid ? (versions.studio.catalog.getCatalog(pid, url.searchParams.get('version') || null) || { project: null }) : { projects: versions.studio.catalog.listProjects() });
      }
      if (url.pathname === '/api/work-versions/github-list') {
        if (req.method === 'GET') return json(res, 200, versions.studio.catalog.ensureGithubList({ create: false }));
        if (req.method === 'POST') {
          if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
          const b = JSON.parse(await readBody(req) || '{}');
          if (b.op === 'tag') return json(res, 200, versions.studio.catalog.tagGithubRepo(b.repo, { listName: b.listName, topic: b.topic }));
          return json(res, 200, versions.studio.catalog.ensureGithubList({ listName: b.listName, create: true }));
        }
      }
      if (url.pathname === '/api/work-versions/doctor' && req.method === 'GET') {
        const pid = url.searchParams.get('projectId') || '';
        const health = require('../studio/ops/studio-ops-health');
        if (pid) return json(res, 200, await health.doctor(versions.studio, pid, { coordinator: cluster }));
        const all = versions.db.prepare('SELECT p FROM studio_projects').all();
        const reports = [];
        for (const row of all) reports.push(await health.doctor(versions.studio, row.p, { coordinator: cluster }));
        return json(res, 200, { ok: reports.every(r => r.ok), projects: reports });
      }
      if (url.pathname === '/api/work-versions/gc' && req.method === 'POST') {
        if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
        const b = JSON.parse(await readBody(req) || '{}');
        return json(res, 200, require('../studio/ops/studio-ops-health').gc(versions.studio, {
          projectId: b.projectId,
          dryRun: b.dryRun !== false,
          olderThanHours: b.olderThanHours ?? 24,
          vacuumOrphanBlobs: b.vacuumOrphanBlobs === true
        }));
      }
      if (url.pathname === '/api/work-versions/autopush/status' && req.method === 'GET') {
        return json(res, 200, versions.studio.catalog.autoPushStatus(versions, url.searchParams.get('projectId') || null));
      }
      if (url.pathname === '/api/work-versions/backup' || url.pathname.startsWith('/api/work-versions/backup/')
          || url.pathname === '/api/work-versions/vault/status') return await backup(req, res, url);
      if (url.pathname.startsWith('/api/work-versions/context')) return await context(req, res, url);
      return await record(req, res, url);
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  function backupPathsAllowed(b) {
    const files = [b.outputFile, b.backupFile, b.restoreDir].filter(p => p != null);
    const dirs = [b.directory, b.local?.directory, b.extra?.directory].filter(p => p != null && p !== '');
    if (!files.length && !dirs.length) return true;
    if ([...files, ...dirs].some(p => typeof p !== 'string' || !p.trim() || isUnc(p.trim()))) return false;
    const status = nasBackups.status();
    // A remote config update must not move the boundary to an arbitrary new root.
    const configured = (status.destinations || []).map(d => d.directory).filter(Boolean);
    if (status.directory) configured.push(status.directory);
    function allowed(root, value, allowRoot) {
      if (!root || isUnc(root) || !path.isAbsolute(root)) return false;
      const base = path.resolve(root), target = path.resolve(value);
      if (isUnc(target) || !insideFolder(base, target, allowRoot)) return false;
      try {
        const realBase = canonicalPath(base), realTarget = canonicalPath(target);
        return !isUnc(realBase) && !isUnc(realTarget) && insideFolder(realBase, realTarget, allowRoot);
      } catch { return false; }
    }
    if (!files.every(p => allowed(status.directory, p, false)) ||
        !dirs.every(p => path.isAbsolute(p.trim()) && configured.some(root => allowed(root, p.trim(), true)))) return false;
    // Pass exactly the normalized paths that were checked to the backup worker.
    for (const key of ['outputFile', 'backupFile', 'restoreDir']) {
      if (b[key] != null) b[key] = path.resolve(b[key]);
    }
    for (const slot of [b, b.local, b.extra]) {
      if (slot?.directory) slot.directory = path.resolve(slot.directory.trim());
    }
    return true;
  }

  async function backup(req, res, url) {
    const backupAdminOk = () => isLoopback(req) || (process.env.CLUSTER_ROLE === 'nas-coordinator' && process.env.WORK_ALLOW_REMOTE === '1' && authed(req));
    if (url.pathname === '/api/work-versions/backup/status' && req.method === 'GET') {
      if (!backupAdminOk()) return json(res, 403, { error: T('백업 상태는 이 PC 또는 인증된 NAS 관리자 세션에서만 확인할 수 있습니다.') });
      return json(res, 200, nasBackups.status());
    }
    if (url.pathname === '/api/work-versions/backup/config' && req.method === 'POST') {
      if (!backupAdminOk()) return json(res, 403, { error: T('백업 설정은 이 PC 또는 인증된 NAS 관리자 세션에서만 변경할 수 있습니다.') });
      if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
      const b = JSON.parse(await readBody(req) || '{}');
      if (!isLoopback(req) && !backupPathsAllowed(b)) return json(res, 403, { error: T('백업 경로에 접근할 수 없습니다.') });
      const where = v => (v && typeof v === 'object') ? { enabled: v.enabled, directory: v.directory } : undefined;
      return json(res, 200, nasBackups.reconfigure({
        local: where(b.local),
        extra: where(b.extra),
        retention: (b.retention && typeof b.retention === 'object') ? b.retention : undefined,
        directory: b.directory,
        encryptArchive: b.encryptArchive,
        backupPassphrase: b.backupPassphrase,
        clearPassphrase: b.clearPassphrase === true,
        nasUsername: b.nasUsername,
        nasPassword: b.nasPassword,
        clearNasPassword: b.clearNasPassword === true,
        enabled: b.enabled
      }));
    }
    if (url.pathname === '/api/work-versions/backup/run-now' && req.method === 'POST') {
      if (!backupAdminOk()) return json(res, 403, { error: T('백업 실행은 이 PC 또는 인증된 NAS 관리자 세션에서만 가능합니다.') });
      if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
      const release = holdWork(T('즉시 백업·검증 진행 중'));
      try { return json(res, 200, await nasBackups.runNow('manual')); }
      finally { release(); }
    }
    if (url.pathname === '/api/work-versions/vault/status' && req.method === 'GET') {
      if (!backupAdminOk()) return json(res, 403, { error: T('금고 상태는 이 PC 또는 인증된 NAS 관리자 세션에서만 확인할 수 있습니다.') });
      return json(res, 200, require('../auth/secret-vault').vaultStatus(versions.state));
    }
    if (url.pathname === '/api/work-versions/backup' && req.method === 'POST') {
      if (!backupAdminOk()) return json(res, 403, { error: T('백업 관리는 이 PC 또는 인증된 NAS 관리자 세션에서만 가능합니다.') });
      if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
      const b = JSON.parse(await readBody(req) || '{}');
      if (!isLoopback(req) && !backupPathsAllowed(b)) return json(res, 403, { error: T('백업 경로에 접근할 수 없습니다.') });
      const bk = require('../backup/backup-state');
      if (!['create', 'verify', 'restore'].includes(b.op)) return json(res, 400, { error: T('백업 작업을 지정하세요.') });
      const release = holdWork(T('백업·복원 진행 중'));
      try {
        const args = {
          stateDir: versions.state,
          areaDir: versions.area,
          libraryDir: versions.library,
          outputFile: b.outputFile,
          passphrase: b.passphrase,
          encryptArchive: b.encryptArchive,
          backupFile: b.backupFile,
          restoreDir: b.restoreDir
        };
        return json(res, 200, await bk.runBackupJob(b.op, args));
      } finally { release(); }
    }
    return unknown(res);
  }

  async function context(req, res, url) {
    const sub = url.pathname.slice('/api/work-versions/context'.length);
    if (req.method === 'GET' && (sub === '' || sub === '/search')) {
      return json(res, 200, { results: versions.contextIndex.search({
        projectId: url.searchParams.get('projectId') || null,
        convRoot: url.searchParams.get('convRoot') || null,
        scope: url.searchParams.get('scope') || (url.searchParams.get('tipRevId') ? 'branch' : 'project'),
        taskId: url.searchParams.get('taskId') || null,
        tipRevId: url.searchParams.get('tipRevId') || null,
        query: url.searchParams.get('q') || '',
        label: url.searchParams.get('label') || '',
        file: url.searchParams.get('file') || '',
        revId: url.searchParams.get('revId') || '',
        pinnedOnly: url.searchParams.get('pinned') === '1',
        limit: Number(url.searchParams.get('limit') || 25)
      }) });
    }
    if (req.method === 'GET' && sub === '/entry') {
      return json(res, 200, versions.contextIndex.getEntry(url.searchParams.get('id') || '', { window: Number(url.searchParams.get('window') || 0) }));
    }
    if (req.method === 'GET' && sub === '/trace') {
      return json(res, 200, versions.contextIndex.traceFor({
        projectId: url.searchParams.get('projectId') || '',
        revId: url.searchParams.get('revId') || null,
        file: url.searchParams.get('file') || null,
        taskId: url.searchParams.get('taskId') || null,
        tipRevId: url.searchParams.get('tipRevId') || null,
        scope: url.searchParams.get('scope') || null
      }));
    }
    if (req.method === 'GET' && sub === '/stats') {
      return json(res, 200, versions.contextIndex.stats(url.searchParams.get('projectId') || null));
    }
    if (req.method === 'POST') {
      if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
      const b = JSON.parse(await readBody(req) || '{}');
      if (sub === '/pin') return json(res, 200, versions.contextIndex.pinEntry(String(b.entryUid || ''), {
        pinned: b.pinned !== false,
        label: b.label || null,
        reason: b.reason || '',
        source: 'user'
      }));
      if (sub === '/supersede') return json(res, 200, versions.contextIndex.supersede(String(b.oldUid || ''), String(b.newUid || '')));
      if (sub === '/compaction') return json(res, 200, versions.contextIndex.markCompaction({
        projectId: b.projectId || '__global__',
        convRoot: b.convRoot || null,
        sessionId: b.sessionId || null,
        agent: b.agent || null,
        reason: b.reason || 'manual'
      }));
    }
    return unknown(res);
  }

  async function record(req, res, url) {
    const m = url.pathname.match(/^\/api\/work-versions\/([a-f0-9-]{36})(?:\/(file|diff|fork|material|definitions|studio))?$/);
    if (!m) return unknown(res);
    if (req.method === 'POST' && req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
    if (m[2] === 'studio' && ['GET', 'POST'].includes(req.method)) return studio(req, res, url, m[1]);
    if (req.method === 'GET' && m[2] === 'definitions') return json(res, 200, versions.definition(m[1]));
    if (req.method === 'POST' && m[2] === 'definitions') return json(res, 201, versions.saveDefinition(m[1], JSON.parse(await readBody(req))));
    if (req.method === 'GET' && !m[2]) return json(res, 200, versions.record(m[1]));
    if (req.method === 'GET' && m[2] === 'material') return json(res, 200, versions.material(m[1], url.searchParams.get('id')));
    if (req.method === 'GET' && m[2] === 'diff') return json(res, 200, await versions.compareFiles(m[1], url.searchParams));
    if (req.method === 'GET' && m[2] === 'file') {
      const reqPath = url.searchParams.get('path');
      if (!isLoopback(req) && reqPath && secretName(reqPath)) return denied(res);
      return json(res, 200, versions.file(m[1], reqPath));
    }
    if (req.method === 'POST' && m[2] === 'fork') {
      const body = JSON.parse(await readBody(req)); return json(res, 201, versions.fork(m[1], body.point, body.definition));
    }
    return json(res, 405, { error: T('지원하지 않는 요청') });
  }

  const waitJobDone = (jobId, timeoutMs = 180000) => new Promise((resolve, reject) => {
    const end = Date.now() + timeoutMs;
    const tick = () => {
      const j = jobs.get(jobId);
      if (!j) return reject(Error('작업을 찾을 수 없습니다'));
      if (j.status === 'done') return resolve({ ok: !!j.ok, answer: j.text_out || '', error: j.error || null, jobId });
      if (Date.now() > end) return reject(Error('턴 대기 시간 초과'));
      setTimeout(tick, 120);
    };
    tick();
  });

  async function studio(req, res, url, runId) {
    const input = req.method === 'POST' ? JSON.parse(await readBody(req)) : {
      op: 'status',
      task: url.searchParams.get('task'),
      offset: url.searchParams.get('offset')
    };
    const run = versions.record(runId);
    if (['route-preview', 'route-turn'].includes(input.op)) {
      const s = versions.studio, parent = s.task(run.project, input.task);
      s.fresh(parent, input.expected);
      const id = nextJobId();
      const route = require('../studio/core/studio-routing').route(s, parent, input.request, parent.id + '|' + parent.tip + '|' + input.request);
      if (input.expectedDefinition && input.expectedDefinition !== route.assignment.id) throw Error('미리보기 이후 배포가 바뀌었습니다.');
      if (input.op === 'route-preview') return json(res, 200, {
        agent: route.agent,
        steps: route.steps,
        definition: route.assignment.id,
        channel: route.assignment.channel
      });
      const created = await require('../studio/core/studio-operations').dispatch(s, run, {
        op: 'fork',
        owner: route.agent,
        title: '워크플로 · ' + route.steps.at(-1),
        revision: parent.tip,
        parent: ['open', 'split'].includes(parent.state) ? parent.id : null
      });
      const checkout = s.v.tx(() => s.checkout(created));
      const job = {
        kind: 'studio',
        id,
        agent: route.agent,
        text: input.request,
        cwd: checkout.folder,
        mode: route.mode,
        model: '',
        effort: '',
        attachments: [],
        resumeId: null,
        fork: false,
        status: 'new',
        createdAt: new Date().toISOString(),
        studioRoute: route
      };
      enqueue(job);
      return json(res, 202, {
        jobId: id,
        task: created.id,
        agent: route.agent,
        steps: route.steps,
        definition: route.assignment.id
      });
    }
    if (input.op === 'workflow-run') return workflow(req, res, run, input);
    if (input.op === 'evaluate-sandbox') return evaluate(res, run, input);
    const result = await require('../studio/core/studio-operations').dispatch(versions.studio, run, input);
    if (input.op === 'git-export') result.httpRepository = 'http://127.0.0.1:' + PORT + '/work-git/' + path.basename(require('../studio/vcs/studio-git').dir(versions.studio, run.project));
    return json(res, 200, result ?? { ok: true });
  }

  // Compare the same two revisions whether a workflow node ran here or on a worker.
  function workflowChanges(s, run, sourceTip, afterTip) {
    const before = s.rev(run.project, sourceTip).tree.files;
    const after = s.rev(run.project, afterTip).tree.files;
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key]);
  }

  async function workflow(req, res, run, input) {
    const s = versions.studio, wf = require('../studio/ops/studio-workflow');
    const t = s.task(run.project, input.task);
    const draftId = input.draft || s.db.prepare('SELECT draft FROM studio_trials WHERE task=?').get(t.id)?.draft || s.config.channel(run.project).stable;
    const spec = input.spec || (draftId ? s.config.draft(run.project, draftId).spec : {});
    const graph = input.graph || spec.workflowGraph || spec.routing;
    if (!graph) throw Error('실행할 워크플로 그래프(workflowGraph 또는 routing)가 없습니다.');
    const out = await wf.runWorkflow(s, {
      projectId: run.project, task: t, graph, request: input.request || '', spec,
      execAgent: async ({ nodeId, node, prompt, task: curT, currentTaskId, currentTip, useCluster }) => {
        if (input.dryRun === true) {
          return { ok: true, answer: `[dry-run:${node.agent}:${nodeId}] ${prompt.slice(0, 160)}`, worker: 'dry-run' };
        }
        const sourceTaskId = currentTaskId || curT.id;
        const sourceTip = currentTip || s.task(run.project, sourceTaskId).tip;
        const sub = await require('../studio/core/studio-operations').dispatch(s, run, {
          op: 'fork',
          owner: node.agent,
          title: 'DAG · ' + nodeId,
          revision: sourceTip,
          parent: sourceTaskId
        });
        const shouldUseCluster = (useCluster || process.env.CLUSTER_ROLE === 'nas-coordinator') && cluster.onlineWorkers().length > 0;
        if (shouldUseCluster) {
          const gitBridge = require('../studio/vcs/studio-git');
          // Serialize parallel git.publish calls on the same project
          for (let tries = 0; tries < 40 && s.git.busy.has(run.project); tries++) await new Promise(r => setTimeout(r, 100));
          await s.git.publish(run.project, false);
          const reqHostBase = req.headers.host ? ((isHttps(req) ? 'https://' : 'http://') + req.headers.host) : ('http://127.0.0.1:' + PORT);
          const advBase = (process.env.CLUSTER_ADVERTISE_URL || reqHostBase).replace(/\/+$/, '');
          const repoUrl = advBase + '/work-git/' + path.basename(gitBridge.dir(s, run.project));
          const pushBranch = 'wf-' + nodeId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 36) + '-' + Date.now().toString(36);
          const ct = cluster.enqueueTask({
            kind: 'agent',
            label: 'wf:' + nodeId,
            projectId: run.project,
            repoUrl,
            requireAgent: node.agent,
            payload: { agent: node.agent, prompt, mode: node.mode || 'safe', branch: 'tasks/' + sub.id, pushBranch }
          });
          const done = await cluster.waitTask(ct.taskId, 300000);
          if (done.status === 'done' && done.result?.pushedBranch) {
            try { s.v.tx(() => s.git.inbox(s.task(run.project, sub.id), done.result.pushedBranch)); } catch {}
          }
          const afterTip = s.task(run.project, sub.id).tip;
          const changedFiles = workflowChanges(s, run, sourceTip, afterTip);
          return {
            ok: done.status === 'done',
            answer: done.result?.answer || done.result?.stdout || '',
            error: done.error,
            worker: done.assignedHost || done.assignedTo,
            taskId: sub.id,
            tip: afterTip,
            changedFiles: changedFiles.length ? changedFiles : (done.result?.changedFiles || [])
          };
        }
        const checkout = s.v.tx(() => s.checkout(sub));
        const id = nextJobId();
        const job = {
          kind: 'studio',
          id,
          agent: node.agent,
          text: prompt,
          cwd: checkout.folder,
          mode: node.mode || 'safe',
          model: '',
          effort: '',
          attachments: [],
          resumeId: null,
          fork: false,
          status: 'new',
          createdAt: new Date().toISOString()
        };
        enqueue(job);
        const result = await waitJobDone(id, 180000);
        const afterTip = s.task(run.project, sub.id).tip;
        const changedFiles = workflowChanges(s, run, sourceTip, afterTip);
        return { ...result, taskId: sub.id, tip: afterTip, changedFiles };
      }
    });
    return json(res, 200, out);
  }

  async function evaluate(res, run, input) {
    const s = versions.studio, wf = require('../studio/ops/studio-workflow');
    const isDryRun = input.dryRun === true && input.live !== true;
    const out = await wf.runSandboxEvaluation(s, {
      projectId: run.project, draftId: input.draft, seedRecord: run, dryRun: isDryRun,
      execCase: async ({ request, agent, task: forkTask }) => {
        const checkout = s.v.tx(() => s.checkout(forkTask));
        const id = nextJobId();
        const job = {
          kind: 'studio',
          id,
          agent,
          text: request,
          cwd: checkout.folder,
          mode: 'safe',
          model: '',
          effort: '',
          attachments: [],
          resumeId: null,
          fork: false,
          status: 'new',
          createdAt: new Date().toISOString()
        };
        enqueue(job);
        const r = await waitJobDone(id, 180000);
        const changed = require('../versions/work-diff').changedFiles(s.rev(run.project, forkTask.base).tree.files, s.rev(run.project, s.task(run.project, forkTask.id).tip).tree.files).map(c => c.file);
        return { ...r, changedFiles: changed };
      }
    });
    return json(res, 200, out);
  }

  return { match };
}

module.exports = { createVersionRoutes };
