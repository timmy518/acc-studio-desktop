'use strict';

const timing = require('./service-timing');

const { T } = require('./i18n');

const { GENERATION_PROBE, HANDLER_FAULT } = require('./generation-probe');
const { createStaticResponses } = require('./page-assets');

// These POSTs only save state and cannot start a turn while the server is shutting down.
const STATE_ONLY = /^\/api\/(logout|setting|flag|name|reset)$/;

function jsonHead(res, code) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}

function json(res, code, obj) {
  jsonHead(res, code);
  res.end(JSON.stringify(obj));
}

// Allow a route to send already encoded JSON with exactly the same policy.
json.serialized = (res, code, body) => {
  jsonHead(res, code);
  res.end(body);
};

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host || '';
  return origin === `http://${host}` || origin === `https://${host}`;
}

// Every route, including login, reads the same per-server restart state.
function createWindowHttp(gate = { restarting: false }) {
  const isRestarting = () => gate.restarting;

  function readBody(req, limit) {
    const max = limit || 1e6;
    return new Promise((resolve, reject) => {
      let s = '', over = false;
      req.setEncoding('utf8');
      req.on('data', text => {
        if (over) return;
        s += text;
        if (s.length > max) {
          // Keep draining the request after reporting the error.
          over = true;
          s = '';
          const e = new Error(T('요청 내용이 너무 큽니다'));
          e.status = 413;
          reject(e);
        }
      });
      req.on('end', () => {
        if (over) return;
        // A request that overlapped restart gets one 503. Its route must never resume.
        if (gate.restarting && req.refuseLate) return req.refuseLate();
        resolve(s);
      });
      req.on('error', reject);
    });
  }

  function createHandler({
    accounts, access, isLoopback, busyReason, restartBlocker, scheduleExit, live,
    pageAssets, i18nScript, PAGE, fileView, terminals, browserPane,
    clusterRoutes, versionRoutes, historyRoutes, windowStatus, agentRoutes,
    jobRoutes, collaborationRoutes, projectRoutes, conversationRoutes,
  }) {
    const { authed, HASH_AUTH } = access;

    async function restart(req, res) {
      if (!isLoopback(req)) return json(res, 403, { error: T('이 PC의 창에서만 할 수 있습니다') });
      let rb = {};
      try { rb = JSON.parse(await readBody(req) || '{}'); } catch (e) { /* no body */ }
      // Check before starting I/O, then once more without yielding before committing to exit.
      const busy = busyReason();
      if (busy) return json(res, 409, { error: busy });
      const blocker = await restartBlocker();
      if (gate.restarting) return req.refuseLate();
      const busyAfterCheck = busyReason();
      if (busyAfterCheck) return json(res, 409, { error: busyAfterCheck });
      if (blocker && !(rb.force === true && blocker.forceable)) return json(res, 409, { error: blocker.error });
      gate.restarting = true;
      json(res, 200, { ok: true, note: blocker ? T('서버를 끕니다. 자동 실행 루프가 없으므로 직접 다시 켜야 합니다.') : T('서버를 끕니다. 자동 실행 루프가 몇 초 안에 새 코드로 다시 띄웁니다.') });
      scheduleExit();
    }

    const fallback = live?.windowFor ? null : {
      PAGE, pageAssets, ...createStaticResponses({ PAGE, pageAssets, i18nScript, live }),
    };
    function assetRequest(req, res, url, bundle) {
      if (!bundle) return json(res, 410, { error: 'Window build expired' });
      if (url.pathname === '/i18n.js') return bundle.sendLanguage(req, res);
      const asset = bundle.pageAssets.get(url.pathname);
      if (asset) return bundle.sendAsset(req, res, asset);
      return bundle.sendPage(req, res);
    }

    return async function handle(req, res, preview) {
      let operation, started, canReport = false;
      try {
        const url = new URL(req.url, 'http://x');
        operation = !preview && timing.routeLabel(url.pathname);
        if (operation) started = performance.now();
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'no-referrer');
        // The parts of a content security policy that change nothing the pages do (their scripts are inline, so script-src waits): no plugins,
        // no framing by any site, no <base> that would move relative addresses. A route with a stricter policy of its own (file view) replaces it.
        res.setHeader('Content-Security-Policy', "object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
        if (!sameOrigin(req)) { res.writeHead(403); return res.end('forbidden'); }
        // Check the caller before handing out a window session or dispatching
        // earlier routes (cluster jobs, version workflows and approvals).
        const isKeyedHelper = req.method === 'POST' && (url.pathname.startsWith('/api/agent/') ||
          ['/api/approval/ask', '/api/work-branch', '/api/studio-agent'].includes(url.pathname));
        if (!isKeyedHelper && ['x-agent-key', 'x-work-key', 'x-work-cap'].some(key => req.headers[key] != null)) {
          return json(res, 403, { error: T('접근 권한이 없습니다') });
        }

        // A private symbol and a bundle are supplied in memory only. No
        // request header can reach the standby or skip authentication.
        if (preview && req[GENERATION_PROBE] === true && req.method === 'GET') {
          return await assetRequest(req, res, url, preview);
        }
        const local = isLoopback(req);
        // Worker requests use their own credentials. The remaining routes use the window session.
        const workerRoute = clusterRoutes.matchWorker(req, url);
        if (workerRoute) return await workerRoute(req, res, url);
        if (!authed(req)) return await access.guest(req, res, url);
        // A tab can arrive at /login after its session has been restored.
        // Send it back to this server only, without forwarding query parameters.
        if (req.method === 'GET' && url.pathname === '/login') {
          res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
          return res.end();
        }
        if (req.method === 'POST' && !STATE_ONLY.test(url.pathname)) {
          const refuse = () => json(res, 503, { error: T('서버를 다시 시작하는 중입니다. 몇 초 뒤 다시 해 주세요') });
          if (gate.restarting) return refuse();
          req.refuseLate = refuse;
        }

        // Only authenticated, argument-free local reads can signal a broken
        // generation. Invalid input, denied requests and I/O failures are
        // ordinary request errors. Never replay a request after a switch.
        canReport = !preview && req.method === 'GET' && local && req.url === url.pathname &&
          ['/', '/index.html', '/api/approval/list', '/api/meta', '/api/reload', '/chat-ui.js', '/i18n.js'].includes(url.pathname);
        if (accounts && url.pathname === '/api/ai-accounts') return await accounts(req, res);
        const windowOnly = url.pathname === '/api/reload/window';
        if (live && (url.pathname === '/api/reload' || (windowOnly && live.applyWindow))) {
          if (!isLoopback(req) || req.headers['x-agent-chat'] !== '1') {
            return json(res, 403, { error: T('이 PC의 창에서만 할 수 있습니다') });
          }
          if (req.method === 'GET' && !windowOnly) {
            if (url.searchParams.get('check') === '1') return json(res, 200, await live.inspect());
            return json(res, 200, live.status());
          }
          if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
          // The caller cannot select code, a URL, a path, or a force option.
          try {
            const body = JSON.parse(await readBody(req, 1024) || '{}');
            if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length) throw new Error();
          } catch { return json(res, 400, { error: 'Expected {}' }); }
          const result = windowOnly ? await live.applyWindow() : await live.apply();
          if (result.body.ok && live.pageBuild) result.body.pageBuild = live.pageBuild();
          return json(res, result.status, result.body);
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
          if (url.pathname === '/i18n.js' || pageAssets.has(url.pathname)) {
            const assets = fallback || live.windowFor(url.searchParams.get('acc'));
            return await assetRequest(req, res, url, assets);
          }
        }

        const clusterRoute = clusterRoutes.matchWindow(req, url);
        if (clusterRoute) return await clusterRoute(req, res, url);
        const versionRoute = versionRoutes.match(req, url);
        if (versionRoute) return await versionRoute(req, res, url);
        const historyRoute = historyRoutes.match(req, url);
        if (historyRoute) return await historyRoute(req, res, url);
        const statusRoute = windowStatus.match(req, url);
        if (statusRoute) return await statusRoute(req, res, url);
        if (req.method === 'POST' && (url.pathname === '/api/logout' || url.pathname === '/api/restart') &&
            req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
        if (req.method === 'POST' && url.pathname === '/api/logout') return access.logout(req, res);
        if (req.method === 'POST' && url.pathname === '/api/restart') return await restart(req, res);
        if (req.method === 'POST' && url.pathname === '/api/token/rotate') return access.rotate(req, res);

        if (fileView.handle(req, res, url)) return; // GET /api/file, /api/file/raw: one file for the side pane, never a folder listing
        if (await terminals.handle(req, res, url)) return; // /api/terms, /api/term[/…]: the side pane's terminals; typing only from this PC unless ⚙ allows it
        if (await browserPane.handle(req, res, url)) return; // /api/browser/*: the side pane's browser tabs (picture, input, addresses)
        const recordRoute = historyRoutes.matchRecords(url);
        if (recordRoute) return await recordRoute(req, res, url);

        // Side panes and version routes above check their own requests.
        if (req.method === 'POST' && req.headers['x-agent-chat'] !== '1') { res.writeHead(403); return res.end('missing header'); }
        if (HASH_AUTH && req.method === 'POST' && url.pathname === '/api/auth/change-password') return await access.changePassword(req, res);
        if (HASH_AUTH && req.method === 'POST' && url.pathname === '/api/auth/recovery-code') return await access.recoveryCode(req, res);
        if (HASH_AUTH && req.method === 'POST' && url.pathname === '/api/auth/logout-all') return access.logoutAll(req, res);

        const agentRoute = agentRoutes.match(req, url);
        if (agentRoute) return await agentRoute(req, res, url);
        const jobRoute = jobRoutes.match(req, url);
        if (jobRoute) return await jobRoute(req, res, url);
        const exportRoute = historyRoutes.matchExport(req, url);
        if (exportRoute) return await exportRoute(req, res, url);
        const collaborationRoute = collaborationRoutes.match(req, url);
        if (collaborationRoute) return await collaborationRoute(req, res, url);
        const projectRoute = projectRoutes.match(req, url);
        if (projectRoute) return await projectRoute(req, res, url);
        const conversationRoute = conversationRoutes.match(req, url);
        if (conversationRoute) return await conversationRoute(req, res, url);

        if (url.pathname === '/' || url.pathname === '/index.html') {
          const bundle = fallback || live.windowFor();
          if (req.method === 'GET' || req.method === 'HEAD') return await bundle.sendPage(req, res);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(!fallback ? bundle.PAGE : live?.pageBuild ? PAGE.replace('{{ACC_BUILD}}', live.pageBuild()) : PAGE);
        }
        res.writeHead(404); res.end('not found');
      } catch (err) {
        console.error('HTTP 요청 처리 오류:', req.method, req.url, err && err.stack || err);
        if (!res.headersSent) {
          json(res, 500, { error: T('서버 내부 오류: {0}', err && err.message || String(err)) });
        } else {
          try { res.end(); } catch {}
        }
        if (canReport && !req.aborted && !res.destroyed && !err?.code) return HANDLER_FAULT;
      } finally {
        if (operation) timing.record(operation, performance.now() - started);
      }
    };
  }

  return { json, readBody, isRestarting, createHandler };
}

module.exports = { createWindowHttp };
