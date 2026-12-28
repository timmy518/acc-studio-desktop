'use strict';

// Exercise the actual handler and both languages without opening a port.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { createWindowHttp } = require('../src/server/window-http');
const { createPageAssets } = require('../src/server/page-assets');

const WEB_DIR = path.resolve(__dirname, '../web');
const none = () => false;
function fixture(lang = 'ko', change = '') {
  const assets = createPageAssets({
    WEB_DIR, i18n: { current: () => lang, chosen: () => lang },
    snapshot(file, encoding) {
      const bytes = fs.readFileSync(file, encoding);
      if (change && file.endsWith('chat-ui.js')) return Buffer.concat([bytes, Buffer.from(change)]);
      return bytes;
    },
  });
  const http = createWindowHttp();
  const live = { current: { assets }, pageBuild: assets.pageBuild, status: () => ({ generation: 1 }) };
  const routes = { match: none, matchWorker: none, matchWindow: none, matchRecords: none, matchExport: none, handle: none };
  const handle = http.createHandler({
    ...assets, live, isLoopback: () => true,
    access: { authed: req => !req.guest, guest: (_, res) => http.json(res, 401, {}) },
    clusterRoutes: routes, versionRoutes: routes, historyRoutes: routes, windowStatus: routes,
    fileView: routes, terminals: routes, browserPane: routes, agentRoutes: routes, jobRoutes: routes,
    collaborationRoutes: routes, projectRoutes: routes, conversationRoutes: routes,
  });
  async function request(url, coding, headers = {}, method = 'GET', preset = {}, guest = false) {
    const res = {
      headers: { ...preset },
      setHeader(k, v) { this.headers[k] = v; },
      getHeader(k) { return this.headers[k]; },
      writeHead(code, h) { this.code = code; Object.assign(this.headers, h); },
      end(body) { this.body = body; },
    };
    await handle({ url, method, guest, headers: { 'accept-encoding': coding, ...headers } }, res);
    return res;
  }
  return { assets, request, setLang(next) { lang = next; assets.invalidatePageBuild(); } };
}

function decoded(res) {
  switch (res.headers['Content-Encoding']) {
    case 'br': return zlib.brotliDecompressSync(res.body);
    case 'gzip': return zlib.gunzipSync(res.body);
    default: return Buffer.from(res.body);
  }
}

test('encoding weights, identity exclusions and wildcard precedence', async () => {
  const { request } = fixture();
  for (const [accept, expected] of [
    [undefined, undefined], ['', undefined], ['gzip, deflate, br', 'br'],
    ['GZIP;Q=0.8, BR; q=0.3', 'gzip'], ['gzip;q=.5,identity;q=0.8', undefined],
    ['br;q=0, gzip;q=0', undefined], ['gzip, br;q=0', 'gzip'], ['br;q=0, *', 'gzip'],
    ['br;q=bogus, gzip;q=1.1', undefined], ['gzip;q=0.8, *;q=0', 'gzip'],
    ['br;q=0, br, gzip', 'gzip'], ['*;q=0, identity;q=1', undefined],
    ['*;q=0', 406], ['identity;q=0, gzip;q=0, deflate', 406],
  ]) {
    const res = await request('/chat-ui.js?v=1', accept);
    assert.equal(res.headers.Vary, 'Accept-Encoding');
    if (expected === 406) {
      assert.equal(res.code, 406);
      assert.equal(res.body, undefined);
      assert.equal(res.headers['Cache-Control'], 'no-store');
    } else {
      assert.equal(res.code, 200);
      assert.equal(res.headers['Content-Encoding'], expected, accept);
    }
  }
});

test('GET, HEAD and weak revalidation agree for every representation', async () => {
  const { request, assets } = fixture('en');
  for (const url of ['/', '/index.html', '/i18n.js', ...assets.pageAssets.keys()]) {
    const html = url === '/' || url === '/index.html';
    const expected = html ? assets.PAGE.replace('{{ACC_BUILD}}', assets.pageBuild())
      : url === '/i18n.js' ? assets.i18nScript().body : assets.pageAssets.get(url).body;
    const tags = new Set();
    for (const coding of ['identity', 'gzip', 'br']) {
      const get = await request(url, coding);
      assert.equal(get.code, 200);
      assert.equal(get.headers.Vary, 'Accept-Encoding');
      assert.equal(get.headers['Content-Length'], Buffer.byteLength(get.body));
      assert.equal(get.headers['Content-Encoding'], coding === 'identity' ? undefined : coding);
      assert.deepEqual(decoded(get), Buffer.from(expected));
      const head = await request(url, coding, {}, 'HEAD');
      assert.equal(head.code, 200);
      assert.deepEqual(head.headers, get.headers);
      assert.equal(head.body, undefined);
      const tag = get.headers.ETag;
      if (html) {
        assert.equal(get.headers['Cache-Control'], 'no-store');
        assert.equal(tag, undefined);
        assert.equal((await request(url, coding, { 'if-none-match': '*' })).code, 200);
        continue;
      }
      assert.ok(tag && !tags.has(tag));
      if (tags.size) assert.equal((await request(url, coding, { 'if-none-match': [...tags].join(', ') })).code, 200);
      tags.add(tag);
      const alternate = tag.startsWith('W/') ? tag.slice(2) : 'W/' + tag;
      for (const [method, condition] of [['GET', '"old", ' + alternate], ['HEAD', '*']]) {
        const hit = await request(url, coding, { 'if-none-match': condition }, method);
        assert.equal(hit.code, 304);
        assert.equal(hit.body, undefined);
        assert.equal(hit.headers['Content-Length'], undefined);
        for (const k of ['ETag', 'Vary', 'Cache-Control']) assert.equal(hit.headers[k], get.headers[k]);
      }
    }
  }
});

test('cache scope follows the active script, build and asset snapshot', async () => {
  const { request, setLang } = fixture();
  const old = await request('/i18n.js', 'br');
  const page = await request('/', 'br');
  setLang('en');
  const current = await request('/i18n.js', 'br', { 'if-none-match': old.headers.ETag });
  assert.equal(current.code, 200);
  assert.match(decoded(current).toString(), /"lang":"en"/);
  assert.notEqual(current.headers.ETag, old.headers.ETag);
  assert.ok(!decoded(page).equals(decoded(await request('/', 'br'))));
  const [a, b] = await Promise.all([request('/chat-ui.js', 'gzip'), request('/chat-ui.js', 'gzip')]);
  assert.equal(a.body, b.body);
  const next = fixture('en', '/*next*/');
  const changed = await next.request('/chat-ui.js', 'gzip', { 'if-none-match': a.headers.ETag });
  assert.equal(changed.code, 200);
  assert.match(decoded(changed).toString(), /\/\*next\*\/$/);
});

test('proxy headers, session checks and non-static responses stay separate', async () => {
  const { request } = fixture();
  const url = '/chat-ui.css';
  const session = { cookie: 'session=fixture', 'x-forwarded-proto': 'https' };
  const res = await request(url, 'gzip', session, 'GET', { Vary: 'Origin', 'Set-Cookie': 'fixture=1' });
  assert.equal(res.headers.Vary, 'Origin, Accept-Encoding');
  assert.equal(res.headers['Set-Cookie'], 'fixture=1');
  assert.equal(res.headers['Cache-Control'], 'private, no-cache');
  assert.equal(res.headers['X-Frame-Options'], 'DENY');
  const conditional = { 'if-none-match': res.headers.ETag };
  const uncached = await request(url, 'gzip', conditional, 'GET', { 'Cache-Control': 'no-store' });
  assert.equal(uncached.code, 200);
  assert.equal(uncached.headers['Cache-Control'], 'no-store');
  assert.equal(uncached.headers.ETag, undefined);
  const guest = await request(url, 'gzip', conditional, 'GET', {}, true);
  const foreign = await request(url, 'gzip', { ...conditional, origin: 'https://example.invalid' });
  const api = await request('/api/reload', 'br', { 'x-agent-chat': '1', 'if-none-match': '*' });
  assert.equal(guest.code, 401);
  assert.equal(foreign.code, 403);
  assert.equal(api.code, 200);
  assert.equal(api.headers['Cache-Control'], 'no-store');
  for (const response of [guest, foreign, api]) {
    assert.equal(response.headers.ETag, undefined);
    assert.equal(response.headers['Content-Encoding'], undefined);
  }
});
