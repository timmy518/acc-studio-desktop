'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { createWindowHttp } = require('../src/server/window-http');

const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({ hash = true, busy = '', blocker = null, gate, windowFor } = {}) {
  const http = createWindowHttp(gate), calls = [];
  const answer = name => (req, res) => {
    calls.push(name);
    http.json(res, 200, { name });
  };
  const match = name => (req, url) => url.pathname === '/' + name && answer(name);
  const pane = name => ({
    handle(req, res, url) {
      if (url.pathname !== '/' + name) return false;
      answer(name)(req, res);
      return true;
    },
  });
  const deps = {
    access: {
      HASH_AUTH: hash, authed: req => !req.guest, guest: answer('guest'), logout: answer('logout'),
      rotate: answer('rotate'), changePassword: answer('change'), recoveryCode: answer('code'), logoutAll: answer('all'),
    },
    isLoopback: req => !req.remote, busyReason: () => typeof busy === 'function' ? busy() : busy, restartBlocker: () => blocker,
    scheduleExit: () => calls.push('exit'),
    live: {
      windowFor,
      async applyWindow() { calls.push('window'); return { status: 200, body: { ok: true, changed: true } }; },
      pageBuild: () => '012345abcd',
      status() { calls.push('status'); return { generation: 1 }; },
      async apply() { calls.push('apply'); return { status: 200, body: { generation: 2 } }; },
    },
    pageAssets: new Map([['/a.css', { type: 'text/css', body: 'css' }]]), PAGE: 'page',
    i18nScript: () => ({ body: 'script', etag: '"a"' }),
    clusterRoutes: { matchWorker: match('worker'), matchWindow: match('cluster') },
    fileView: pane('file'), terminals: pane('terminal'), browserPane: pane('browser'),
    historyRoutes: { match: match('history'), matchRecords: url => match('records')(null, url), matchExport: match('export') },
    versionRoutes: { match: match('version') }, windowStatus: { match: match('status') },
    agentRoutes: { match: match('agent') }, projectRoutes: { match: match('project') },
    collaborationRoutes: { match: match('team') },
    conversationRoutes: { match: (_, url) => ['/api/setting', '/api/name', '/api/reset', '/api/flag'].includes(url.pathname) && answer('state') },
    jobRoutes: {
      match: (_, url) => url.pathname === '/job' && (async (req, res) => {
        await http.readBody(req);
        answer('job')(req, res);
      }),
    },
  };
  const handle = http.createHandler(deps);
  function start(url, options = {}) {
    const { method = 'POST', headers, guest, remote } = options;
    const req = Object.assign(new PassThrough(), {
      url, method, guest, remote, headers: { host: 'localhost:80', 'x-agent-chat': '1', ...headers },
    });
    const res = {
      headers: {}, ends: 0,
      setHeader(k, v) { this.headers[k] = v; },
      writeHead(code, headers) { this.code = code; this.headersSent = true; Object.assign(this.headers, headers); },
      end(body) { this.ends++; this.body = body; },
    };
    const done = handle(req, res);
    return { req, res, done };
  }
  async function call(url, options = {}) {
    const { req, res, done } = start(url, options);
    await tick();
    req.write(options.body ?? '{}');
    req.end();
    await done;
    return res;
  }
  return { http, deps, calls, start, call };
}

test('origin comes before worker authentication, which is separate from the window session', async () => {
  const { call, calls } = fixture();
  const denied = await call('/worker', { guest: true, headers: { origin: 'https://elsewhere' } });
  assert.equal(denied.code, 403);
  assert.equal(denied.headers['X-Frame-Options'], 'DENY');
  assert.equal(denied.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(denied.headers['Referrer-Policy'], 'no-referrer');
  assert.match(denied.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  await call('/worker', { guest: true, headers: { origin: 'https://localhost:80' } });
  await call('/agent', { guest: true });
  await call('/agent', { headers: { origin: 'http://localhost:80' } });
  assert.deepEqual(calls, ['worker', 'guest', 'agent']);
});

test('a delayed sign-in navigation returns to the same server only for an existing session', async () => {
  const { call, calls } = fixture();
  const get = (url, opts) => call(url, { method: 'GET', remote: true, ...opts });
  assert.equal(JSON.parse((await get('/login', { guest: true })).body).name, 'guest');
  for (const url of ['/login', '/login?next=//elsewhere']) {
    const r = await get(url);
    assert.equal(r.code, 302);
    assert.equal(r.headers.Location, '/');
    assert.equal(r.headers['Cache-Control'], 'no-store');
    assert.equal(r.headers['Set-Cookie'], undefined);
    assert.equal((await get(r.headers.Location)).body, 'page');
  }
  assert.equal((await get('/login', { headers: { origin: 'https://elsewhere' } })).code, 403);
  assert.equal((await call('/login', { remote: true })).code, 404);
  assert.equal((await get('/login/other')).code, 404);
  assert.deepEqual(calls, ['guest']);
});

test('the shared POST header gate follows the routes with their own checks', async () => {
  const { call, calls } = fixture();
  const headers = { 'x-agent-chat': undefined };
  for (const name of ['cluster', 'version', 'history', 'status', 'file', 'terminal', 'browser', 'records']) {
    await call('/' + name, { headers });
    assert.equal(calls.at(-1), name);
  }
  for (const name of ['agent', 'job', 'export', 'team', 'project']) {
    assert.equal((await call('/' + name, { headers })).code, 403);
    assert.equal((await call('/' + name)).code, 200);
    assert.equal(calls.at(-1), name);
  }
  assert.equal(calls.length, 13);
});

test('password endpoints need a hash session and the POST header', async () => {
  const { call, calls } = fixture(), token = fixture({ hash: false });
  for (const op of ['change-password', 'recovery-code', 'logout-all']) {
    const url = '/api/auth/' + op;
    assert.equal((await call(url, { headers: { 'x-agent-chat': '0' } })).code, 403);
    assert.equal((await token.call(url)).code, 404);
    await call(url);
  }
  await call('/api/token/rotate');
  assert.deepEqual(calls, ['change', 'code', 'all', 'rotate']);
});

test('page, language and CSS responses keep their distinct cache rules', async () => {
  const { call } = fixture();
  const get = (url, headers) => call(url, { method: 'GET', headers });
  for (const url of ['/', '/index.html?x=1']) {
    const page = await get(url);
    assert.equal(page.body, 'page');
    assert.equal(page.headers['Cache-Control'], 'no-store');
  }
  const css = await get('/a.css?v=2');
  assert.equal(css.headers['Content-Type'], 'text/css');
  assert.equal(css.headers['Cache-Control'], 'no-cache');
  const script = await get('/i18n.js');
  assert.equal(script.body, 'script');
  const cached = await get('/i18n.js', { 'if-none-match': script.headers.ETag });
  assert.equal(cached.code, 304);
  assert.equal(cached.body, undefined);
  assert.equal(cached.headers.ETag, '"a"');
  assert.equal((await get('/missing')).code, 404);
});

test('the desktop session protects pinned assets and expired builds cannot return current files', async () => {
  const selected = [];
  const { call, calls } = fixture({ windowFor(build) {
    selected.push(build);
    if (build === 'expired') return undefined;
    const version = build || 'current';
    return {
      pageAssets: new Map([['/a.css', { body: version + ' CSS' }]]),
      sendAsset(req, res, asset) { res.end(asset.body); },
      sendLanguage(req, res) { res.end(version + ' language'); },
      sendPage(req, res) { res.end(version + ' page'); },
    };
  } });
  const get = (url, opts) => call(url, { method: 'GET', ...opts });
  await get('/a.css?acc=old', { guest: true });
  assert.deepEqual(calls, ['guest']);
  assert.deepEqual(selected, []);
  assert.equal((await get('/')).body, 'current page');
  assert.equal((await get('/a.css?acc=old')).body, 'old CSS');
  assert.equal((await get('/i18n.js?acc=old')).body, 'old language');
  assert.equal((await get('/a.css?acc=expired')).code, 410);
  assert.equal((await get('/i18n.js?acc=expired')).code, 410);
});

test('force only bypasses a missing restart loop on the host', async () => {
  const body = '{"force":true}', url = '/api/restart';
  const missing = fixture({ blocker: { error: 'loop', forceable: true } });
  assert.equal((await missing.call(url, { body, remote: true })).code, 403);
  assert.equal((await missing.call(url)).code, 409);
  assert.equal((await missing.call(url, { body })).code, 200);
  assert.equal(missing.http.isRestarting(), true);
  assert.deepEqual(missing.calls, ['exit']);
  for (const item of [fixture({ busy: 'busy' }), fixture({ blocker: { error: 'syntax' } })]) {
    assert.equal((await item.call(url, { body })).code, 409);
    assert.equal(item.http.isRestarting(), false);
    assert.deepEqual(item.calls, []);
  }
});

test('a late body gets exactly one 503 and never resumes its job', async () => {
  const { start, call, calls } = fixture();
  const { req, res } = start('/job');
  await tick();
  req.write('{');
  assert.equal((await call('/api/restart')).code, 200);
  req.write('}');
  req.end();
  await tick();
  assert.equal(res.code, 503);
  assert.equal(res.ends, 1);
  assert.deepEqual(calls, ['exit']);
});

test('a restart blocks new work, allows state saves and stays local to its server', async () => {
  const { call, calls } = fixture(), other = fixture();
  await call('/api/restart');
  for (const path of ['/api/restart', '/job', '/api/token/rotate', '/api/reset/extra']) {
    assert.equal((await call(path)).code, 503);
  }
  for (const path of ['setting', 'name', 'reset', 'flag', 'logout']) {
    assert.equal((await call('/api/' + path)).code, 200);
  }
  assert.equal((await other.call('/job')).code, 200);
  assert.deepEqual(calls, ['exit', 'state', 'state', 'state', 'state', 'logout']);
});

test('a restart accepted by a replacement handler closes the old generation to new work', async () => {
  const gate = { restarting: false };
  const first = fixture({ gate }), second = fixture({ gate });
  const late = first.start('/api/reload/window');
  late.req.write('{');
  assert.equal((await second.call('/api/restart')).code, 200);
  late.req.end('}');
  await tick();
  assert.equal(late.res.code, 503);
  assert.equal(late.res.ends, 1);
  assert.equal((await first.call('/job')).code, 503);
  assert.equal((await first.call('/api/setting')).code, 200);
  assert.deepEqual(first.calls, ['state']);
  assert.deepEqual(second.calls, ['exit']);
});

test('body size is inclusive and overflow rejects once while the request drains', async () => {
  const { readBody } = createWindowHttp();
  const a = new PassThrough(), b = new PassThrough(), c = new PassThrough();
  const ok = readBody(a, 3), over = readBody(b, 2), error = readBody(c);
  for (const req of [a, b]) {
    req.write('ab');
    req.write('c');
    req.end();
  }
  c.emit('error', new Error('lost'));
  assert.equal(await ok, 'abc');
  await assert.rejects(over, { status: 413 });
  await assert.rejects(error, /lost/);
});

test('an async route error sends one response, even after headers were written', async () => {
  const { deps, call } = fixture();
  const saved = console.error;
  try {
    console.error = () => {};
    for (const sent of [false, true]) {
      deps.agentRoutes.match = () => async (_, res) => {
        if (sent) res.writeHead(202);
        throw new Error('route failed');
      };
      const response = await call('/agent');
      assert.equal(response.code, sent ? 202 : 500);
      assert.equal(response.ends, 1);
      if (!sent) assert.match(JSON.parse(response.body).error, /route failed/);
    }
  } finally {
    console.error = saved;
  }
});

test('request limits count decoded text consistently at every UTF-8 split', async () => {
  const { readBody } = createWindowHttp();
  const value = '{"text":"봄🔍é"}', bytes = Buffer.from(value);
  for (let i = 1; i < bytes.length; i++) {
    const req = new PassThrough();
    const body = readBody(req, value.length);
    req.write(bytes.subarray(0, i));
    req.end(bytes.subarray(i));
    assert.equal(await body, value);
  }
  const req = new PassThrough();
  const over = readBody(req, value.length - 1);
  for (const byte of bytes) req.write(Buffer.of(byte));
  req.end();
  await assert.rejects(over, { status: 413 });
});

test('a truncated UTF-8 sequence is replaced once when the request ends', async () => {
  const req = new PassThrough();
  const body = createWindowHttp().readBody(req);
  req.write(Buffer.of(0xe2));
  req.end(Buffer.of(0x82));
  assert.equal(await body, '\ufffd');
});

test('live updates require the local session, same origin and explicit window header even for status', async () => {
  const { call, calls } = fixture({ busy: 'running' });
  for (const method of ['GET', 'POST']) {
    for (const opts of [{ remote: true }, { headers: { 'x-agent-chat': '0' } }, { headers: { origin: 'https://elsewhere' } }]) {
      assert.equal((await call('/api/reload', { method, ...opts })).code, 403);
    }
    await call('/api/reload', { guest: true, method });
  }
  assert.equal((await call('/api/reload', { method: 'PUT' })).code, 405);
  for (const body of ['null', '[]', '{', '{"force":true}', '{"path":"x"}', '{"url":"x"}']) {
    assert.equal((await call('/api/reload', { body })).code, 400);
  }
  assert.deepEqual(calls, ['guest', 'guest']);
  assert.equal(JSON.parse((await call('/api/reload', { method: 'GET' })).body).generation, 1);
  assert.equal(JSON.parse((await call('/api/reload')).body).generation, 2);
  assert.equal((await call('/api/restart', { body: '{"force":true}' })).code, 409);
  assert.deepEqual(calls, ['guest', 'guest', 'status', 'apply']);
});

test('a live update with an unfinished request body cannot pass a normal restart', async () => {
  const { start, call, calls } = fixture();
  const late = start('/api/reload');
  late.req.write('{');
  assert.equal((await call('/api/restart')).code, 200);
  late.req.end('}');
  await tick();
  assert.equal(late.res.code, 503);
  assert.equal(late.res.ends, 1);
  assert.equal((await call('/api/reload')).code, 503);
  assert.deepEqual(calls, ['exit']);
});

test('model credentials never reach window or cluster handlers, even with window credentials', async () => {
  const { call, calls } = fixture();
  for (const key of ['x-agent-key', 'x-work-key', 'x-work-cap']) {
    const headers = { [key]: 'turn-credential', cookie: 'agentchat_local=fixture', 'x-window-key': 'window' };
    for (const url of ['/worker', '/cluster', '/version', '/team', '/job', '/api/window-key',
      '/api/cluster/dispatch-agent', '/api/work-versions/sample/studio', '/api/relay', '/api/approval/decide']) {
      assert.equal((await call(url, { headers })).code, 403, key+' '+url);
    }
    assert.equal((await call('/version', { headers, method: 'GET' })).code, 403);
  }
  assert.deepEqual(calls, []);
  for (const url of ['/api/agent/send','/api/approval/ask','/api/work-branch','/api/studio-agent']) {
    // No model routes installed in this fixture. The request can reach normal dispatch.
    assert.equal((await call(url, { headers: { 'x-agent-key': 'fixture' } })).code, 404, url);
  }
  assert.equal((await call('/version')).code, 200);
  assert.deepEqual(calls, ['version']);
});

test('restart preflight rechecks the queue, and overlapping requests schedule only one exit', async () => {
  let busy = '';
  const pending = Promise.withResolvers();
  const first = fixture({ busy: () => busy, blocker: pending.promise });
  const attempt = first.call('/api/restart', { body: '{"force":true}' });
  await tick();
  await tick();
  busy = 'new turn';
  pending.resolve(null);
  assert.equal((await attempt).code, 409);
  assert.deepEqual(first.calls, []);
  assert.equal(first.http.isRestarting(), false);
  const pair = Promise.withResolvers();
  const second = fixture({ blocker: pair.promise });
  const calls = [second.call('/api/restart'), second.call('/api/restart')];
  await tick();
  await tick();
  pair.resolve(null);
  const replies = await Promise.all(calls);
  assert.deepEqual(replies.map(r => r.code).sort(), [200, 503]);
  assert.deepEqual(replies.map(r => r.ends), [1, 1]);
  assert.deepEqual(second.calls, ['exit']);
});

test('the router hears an internal local read failure once, never an input error or a transport failure', async t => {
  t.mock.method(console, 'error', () => {});
  const { createRouter } = require('../src/server/generation-router');
  const { http, deps } = fixture();
  let calls = 0, failures = 0, error;
  deps.windowStatus.match = () => () => { calls++; throw error; };
  const server = { handlers: { handleRequest: http.createHandler(deps) } };
  const { dispatch } = createRouter(() => server, generation => {
    assert.equal(generation, server);
    failures++;
  });
  async function request(url, options = {}) {
    const req = { method: 'GET', headers: { host: 'localhost:80', 'x-agent-chat': '1' }, url, ...options };
    const res = { setHeader() {}, writeHead(code) { this.code = code; this.headersSent = true; }, end() {} };
    await dispatch.handleRequest(req, res);
    return res.code;
  }
  error = Error('broken handler');
  assert.equal(await request('/api/approval/list?x=1'), 500);
  assert.equal(await request('/api/approval/list', { remote: true }), 500);
  assert.equal(await request('/api/approval/list', { guest: true }), 200);
  error = Object.assign(Error('storage'), { code: 'ENOSPC' });
  assert.equal(await request('/api/approval/list'), 500);
  assert.equal(failures, 0);
  error = new TypeError('bad dependency');
  assert.equal(await request('/api/approval/list'), 500);
  assert.equal(failures, 1);
  assert.equal(calls, 4);
});

test('a window-only update checks the desktop session and accepts no caller-selected files', async () => {
  const { call, calls } = fixture({ busy: 'running' });
  const url = '/api/reload/window';
  for (const opts of [{ remote: true }, { headers: { 'x-agent-chat': undefined } }, { headers: { origin: 'https://elsewhere' } },
    { headers: { 'x-agent-key': 'turn' } }]) {
    assert.equal((await call(url, opts)).code, 403);
  }
  await call(url, { guest: true });
  assert.equal((await call(url, { method: 'GET' })).code, 405);
  assert.equal((await call(url, { body: '{"path":"elsewhere"}' })).code, 400);
  assert.deepEqual(calls, ['guest']);
  const response = await call(url);
  assert.equal(response.code, 200);
  assert.deepEqual(JSON.parse(response.body), { ok: true, changed: true, pageBuild: '012345abcd' });
  assert.deepEqual(calls, ['guest', 'window']);
});
