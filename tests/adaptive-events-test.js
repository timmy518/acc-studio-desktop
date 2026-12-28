'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const zlib = require('node:zlib');
const { createHistoryRoutes } = require('../src/server/history-routes');
const { createWindowHttp } = require('../src/server/window-http');
const { createSharedLog } = require('../src/server/shared-log');
const { createStaticResponses } = require('../src/server/page-assets');
const { openStream, pushFrame } = require('../src/server/pane-streams');

function fixture(sidebarLimit) {
  const sessions = { deleted: {} };
  const log = createSharedLog({ LOG: 'unused.jsonl', getDeleted: () => sessions.deleted });
  const { cache, rebuild } = log;
  cache.cur.entries = Array.from({ length: 3000 }, (_, i) => ({
    session_id: i % 2 ? 'a' : 'b', ts: String(10000 + (i >> 1)),
    summary: '\ud55c\uae00 \n\u{1f642} "quote" \\ \ud800 ' + i,
  }));
  rebuild();
  const settings = { members: ['a', 'b'], build: 'one', refreshes: 0 };
  const http = createWindowHttp();
  const historyRoutes = createHistoryRoutes({
    json: http.json, pageBuild: () => settings.build, fileView: { secretName: () => false },
    conversations: { sessions, rootOf: id => id, membersOf: () => new Set(settings.members),
      conversationList: () => cache.entries.slice(0, sidebarLimit).map(row => ({ name: row.summary })) },
    log: { cache, refresh: () => settings.refreshes++ }, children: {}, steps: {},
  });
  const handle = http.createHandler({
    historyRoutes, isLoopback: () => false, pageAssets: new Map(),
    access: { authed: req => !req.guest, guest: (_, res) => http.json(res, 401, {}) },
    clusterRoutes: { matchWindow() {}, matchWorker() {} }, versionRoutes: { match() {} },
  });
  async function get(encoding, path = 'entries?session=a&history=1', options = {}) {
    const res = {
      headers: {}, setHeader(k, v) { this.headers[k] = v; },
      writeHead(code, headers) { this.code = code; Object.assign(this.headers, headers); },
      end(bytes) { this.body = bytes; },
    };
    const pending = handle({ url: '/api/' + path, method: 'GET', guest: options.guest,
      headers: { 'accept-encoding': encoding, ...options.headers } }, res);
    if (options.cancel) res.destroyed = true;
    await pending;
    if (res.body) res.text = res.headers['Content-Encoding'] ? zlib.gunzipSync(res.body).toString() : res.body.toString();
    return res;
  }
  return { cache, sessions, settings, get, rebuild };
}

test('large history shares compression, keeping exact bytes and per-request metadata and authorization', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 123456 });
  const { get, cache, sessions, settings, rebuild } = fixture();
  const spy = t.mock.method(zlib, 'deflateRaw');
  const plain = await get('gzip;q=0');
  const [one, two] = await Promise.all([get('gzip'), get('br, gzip')]);
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(plain.headers['Content-Encoding'], undefined);
  assert.equal(one.headers['Content-Encoding'], 'gzip');
  assert.equal(one.headers.Vary, 'Accept-Encoding');
  assert.equal(one.headers['Cache-Control'], 'no-store');
  assert.equal(one.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(one.text, plain.text);
  assert.equal(two.text, JSON.stringify({ now: new Date().toISOString(), total: 3000, logSize: 0,
    error: null, build: 'one', entries: cache.entries }));
  assert.ok(one.body.length < plain.body.length);
  t.mock.timers.tick(20);
  cache.cur.size = 42;
  settings.build = 'two';
  const fresh = JSON.parse((await get('gzip', 'entries?limit=3000&cursor=1')).text);
  assert.equal(fresh.build, 'two');
  assert.equal(fresh.logSize, 42);
  assert.ok(fresh.cursor);
  assert.equal(fresh.now, new Date().toISOString());
  assert.equal(spy.mock.callCount(), 1);
  assert.equal((await get('gzip', undefined, { guest: true })).code, 401);
  assert.equal((await get('gzip', undefined, { headers: { origin: 'https://example.invalid' } })).code, 403);
  assert.equal(settings.refreshes, 4);
  t.mock.timers.tick(15001);
  await get('gzip');
  assert.equal(spy.mock.callCount(), 2);
  settings.members = ['b'];
  const subset = JSON.parse((await get('gzip')).text);
  assert.deepEqual(subset.entries, cache.entries.filter(e => e.session_id === 'b'));
  settings.members = ['a'];
  const different = JSON.parse((await get('gzip')).text);
  assert.deepEqual(different.entries, cache.entries.filter(e => e.session_id === 'a'));
  sessions.deleted.a = '10222';
  rebuild();
  const after = JSON.parse((await get()).text);
  assert.deepEqual(after.entries, cache.entries.filter(e => e.session_id === 'a'));
  assert.equal((await get('gzip', undefined, { cancel: true })).body, undefined);
});

test('mutable input, compression failure, retry and small polls retain their original behavior', async t => {
  const { cache, get } = fixture();
  cache.entries = cache.entries.slice();
  const before = await get('gzip');
  cache.entries[0].summary = 'changed';
  assert.notEqual((await get('gzip')).text, before.text);
  const spy = t.mock.method(zlib, 'deflateRaw', (_, options, done) => done(new Error('failed')));
  const failed = await get('gzip', 'sessions?history=1');
  assert.equal(failed.headers['Content-Encoding'], undefined);
  spy.mock.restore();
  const retry = await get('gzip', 'sessions?history=1');
  assert.equal(retry.headers['Content-Encoding'], 'gzip');
  assert.deepEqual(JSON.parse(retry.text).sessions, JSON.parse(failed.text).sessions);
  assert.equal((await get('gzip', 'entries?limit=1')).headers['Content-Encoding'], undefined);
});

test('oversized lists use ordinary gzip without retaining a reusable variant', async t => {
  const { cache, get } = fixture();
  const large = '\uac00'.repeat(512);
  for (const row of cache.entries) row.summary = large;
  const raw = t.mock.method(zlib, 'deflateRaw');
  const zipped = await get('gzip');
  assert.equal(zipped.headers['Content-Encoding'], 'gzip');
  assert.equal(raw.mock.callCount(), 0);
  assert.deepEqual(JSON.parse(zipped.text).entries, cache.entries);
  assert.deepEqual(JSON.parse((await get('identity')).text).entries, cache.entries);
});

test('idle handlers do no speculative compression, simultaneous requests share the requested variant', async () => {
  const asset = { body: Buffer.from('sample'), type: 'text/css' };
  const pageAssets = new Map([['/a.css', asset]]);
  let reads = 0;
  const api = createStaticResponses({ PAGE: '"/a.css"', pageAssets,
    live: { current: { assets: { pageAssets } }, pageBuild() { reads++; return 'build'; } },
    i18nScript() { reads++; return asset; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 0);
  async function read() {
    let body;
    await api.sendAsset({ method: 'GET', headers: { 'accept-encoding': 'gzip' } },
      { writeHead() {}, end(bytes) { body = bytes; } }, asset);
    return body;
  }
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(a, b);
  assert.deepEqual(zlib.gunzipSync(a), asset.body);
});

function stream() {
  const req = new EventEmitter(), tab = { viewers: new Set() };
  const res = Object.assign(new EventEmitter(), {
    writes: [], writeHead() {}, write(bytes) { this.writes.push(bytes); return !this.slow; },
    end() { this.writableEnded = true; }, destroy() { this.destroyed = true; },
  });
  const state = { ok: true, closed: 0 };
  const viewer = openStream(req, res, tab, { authed: () => state.ok }, () => state.closed++);
  return { req, res, tab, state, viewer };
}

test('a stalled viewer holds only the newest frame and rechecks access before draining', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { viewer, res, req, state, tab } = stream();
  res.slow = true;
  for (let i = 0; i < 1000; i++) pushFrame(viewer, Buffer.from(String(i)));
  assert.equal(res.writes.length, 2);
  assert.equal(viewer.pending.toString(), '999');
  res.slow = false;
  res.emit('drain');
  assert.equal(res.writes.at(-1).toString(), '999');
  t.mock.timers.tick(61000);
  assert.equal(state.closed, 0);
  res.slow = true;
  pushFrame(viewer, Buffer.from('next'));
  pushFrame(viewer, Buffer.from('pending'));
  state.ok = false;
  res.emit('drain');
  assert.equal(res.writes.at(-1).toString(), 'next');
  assert.equal(state.closed, 1);
  assert.equal(tab.viewers.size, 0);
  assert.equal(viewer.pending, null);
  assert.deepEqual(req.eventNames(), []);
  assert.deepEqual(res.eventNames(), []);
});

test('a timeout, abort, error, finish or failed write disposes only that viewer', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const reason of ['timeout', 'aborted', 'error', 'finish', 'write']) {
    const { req, res, viewer, state } = stream();
    res.slow = true;
    if (reason === 'write') res.write = () => { throw new Error('gone'); };
    pushFrame(viewer, Buffer.from('frame'));
    if (reason === 'timeout') { t.mock.timers.tick(60001); assert.equal(res.destroyed, true); }
    else if (reason === 'aborted') req.emit(reason);
    else if (reason !== 'write') res.emit(reason);
    res.emit('close');
    assert.equal(state.closed, 1);
    assert.deepEqual(req.eventNames(), []);
    assert.deepEqual(res.eventNames(), []);
  }
});

test('alternating compressed lists keep independent bounded variants, including changed sidebar rows', async t => {
  const { cache, get } = fixture(200);
  const spy = t.mock.method(zlib, 'deflateRaw');
  const first = JSON.parse((await get('gzip')).text);
  const side = JSON.parse((await get('gzip', 'sessions?history=1')).text);
  assert.equal(side.sessions.length, 200);
  assert.deepEqual(JSON.parse((await get('gzip')).text).entries, first.entries);
  assert.equal(spy.mock.callCount(), 2);
  cache.entries = cache.entries.slice();
  cache.entries[0] = { ...cache.entries[0], summary: 'new label' };
  const next = JSON.parse((await get('gzip', 'sessions?history=1')).text);
  assert.equal(next.sessions[0].name, 'new label');
  assert.equal(spy.mock.callCount(), 3);
});
