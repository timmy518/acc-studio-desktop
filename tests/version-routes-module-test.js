'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createVersionRoutes } = require('../src/server/version-routes');

const run = '01234567-89ab-cdef-0123-456789abcdef';
const prefix = '/api/work-versions';
function fixture(options = {}) {
  const calls = [], fn = (k, result) => (...args) => { calls.push([k, ...args]); return result; };
  const versions = {
    historySummary: fn('summary', { count: 1 }), list: fn('list', []), record: fn('record', { id: run }),
    material: fn('material', {}), file: fn('file', {}), fork: fn('fork', { ok: true }),
    definition: fn('definition', {}), saveDefinition: fn('save', {}), compareFiles: fn('compare', {}),
    registerProject: fn('register', { project_id: 'p', name: 'P', folder: 'folder' }), unregisterProject: fn('forget', {}),
    studio: { catalog: { linkProject: fn('link'), listProjects: fn('projects', []) } },
    contextIndex: { search: fn('search', ['result']), pinEntry: fn('pin', {}), markCompaction: fn('mark', {}) },
  };
  const journal = {
    list: fn('history', Array.from({ length: 101 }, (_, i) => i)),
    download: fn('download', { name: "파일's.txt", body: Buffer.from('abc') }),
  };
  const nasBackups = {
    status: fn('backup', { available: true }), reconfigure: fn('configure', { ok: true }),
    runNow: async why => { calls.push(['run', why]); if (options.fail) throw Error('backup failed'); return { done: true }; },
  };
  const deps = {
    WEB_DIR: path.resolve(__dirname, '../web'), PORT: 3456, STUDIO_PAGE: !!options.studio,
    versions: options.off ? null : versions, fileJournal: options.noJournal ? null : journal, nasBackups, cluster: {},
    workRemoteOk: r => r.local || process.env.WORK_ALLOW_REMOTE === '1',
    isLoopback: r => r.local, authed: r => r.signed, isHttps: () => false,
    json: (res, status, data) => { res.writeHead(status); res.end(data); },
    readBody: async r => { calls.push(['body']); return r.body; },
    holdWork: () => { calls.push(['hold']); return fn('release'); },
    membersOf: id => [id, 's', 'two'], rootOf: () => 'root', jobs: new Map(), nextJobId: fn('next', 'j'), enqueue: fn('enqueue'),
  };
  const { match } = createVersionRoutes(deps);
  async function send(suffix, body, override = {}) {
    const url = new URL(suffix.startsWith('/') ? suffix : prefix + (suffix ? '/' + suffix : ''), 'http://fixture.test');
    const req = { method: body === undefined ? 'GET' : 'POST', local: true, signed: true,
      body: JSON.stringify(body), headers: { 'x-agent-chat': '1' }, ...override };
    const handler = match(req, url);
    if (!handler) return null;
    const result = { sent: 0 }, res = {
      writeHead(status, headers) { Object.assign(result, { status, headers }); },
      end(data) { result.sent++; result.data = data; },
    };
    await handler(req, res, url);
    assert.equal(result.sent, 1);
    return result;
  }
  return { send, calls, versions, of: key => calls.filter(c => c[0] === key) };
}

function preserveEnvironment(t) {
  for (const key of ['CLUSTER_ROLE', 'WORK_ALLOW_REMOTE']) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
}

test('backup shell includes the active port independently of version storage', async () => {
  const f = fixture({ off: true });
  const page = await f.send('/backup');
  assert.equal(page.headers['Cache-Control'], 'no-store');
  assert.match(page.data, /name="acc-port" content="3456"/);
  assert.equal((await f.send('/versions')).status, 403);
  assert.equal((await f.send('summary')).status, 403);
  assert.equal(await f.send('/api/turns'), null);
  assert.equal(await f.send('/backup', {}), null);
});

test('a hidden Studio denies the page, script and API while preserving shared styles', async () => {
  const f = fixture();
  for (const url of ['/versions/studio', '/versions/studio.js', run + '/studio']) assert.equal((await f.send(url)).status, 404);
  const css = await f.send('/versions/studio.css');
  assert.equal(css.headers['Cache-Control'], 'no-cache');
  assert.match(css.headers['Content-Type'], /^text\/css/);
  assert.equal(f.calls.length, 0);
  assert.equal((await fixture({ studio: true }).send('/versions/studio')).status, 200);
});

test('file history groups linked sessions and caps the page with a more flag', async () => {
  const f = fixture();
  const r = await f.send('file-journal?session=s&agent=claude&q=file');
  assert.equal(r.data.records.length, 100);
  assert.equal(r.data.more, true);
  const params = f.of('history')[0][1];
  assert.deepEqual(params.sessions, ['s', 'root', 'two']);
  assert.equal(params.agent, 'claude');
  assert.equal(params.query, 'file');
  assert.deepEqual((await fixture({ noJournal: true }).send('file-journal')).data, { records: [], more: false });
});

test('file journal downloads preserve bytes and safely encode the filename', async () => {
  const f = fixture(), r = await f.send('file-journal/5/after');
  assert.deepEqual(f.of('download')[0], ['download', 5, 'after']);
  assert.deepEqual(r.data, Buffer.from('abc'));
  assert.equal(r.headers['Content-Length'], 3);
  assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
  assert.ok(r.headers['Content-Disposition'].endsWith(encodeURIComponent('파일') + '%27s.txt'));
  assert.equal((await fixture({ noJournal: true }).send('file-journal/5/before')).status, 404);
});

test('remote backup administration requires all NAS, remote and login conditions', async t => {
  preserveEnvironment(t);
  const f = fixture();
  for (const nas of [false, true]) for (const remote of [false, true]) for (const signed of [false, true]) {
    process.env.CLUSTER_ROLE = nas ? 'nas-coordinator' : 'pc';
    process.env.WORK_ALLOW_REMOTE = remote ? '1' : '0';
    const expected = nas && remote && signed ? 200 : 403;
    assert.equal((await f.send('backup/status', undefined, { local: false, signed })).status, expected);
    assert.equal((await f.send('backup/config', {}, { local: false, signed })).status, expected);
    assert.equal((await f.send('backup/status')).status, 200);
  }
  assert.equal(f.of('configure').length, 1);
  assert.equal(f.of('body').length, 1);
});

test('backup updates whitelist destination fields and releases run holds on success and failure', async () => {
  const f = fixture();
  assert.equal((await f.send('backup/config', {}, { headers: {} })).status, 403);
  assert.equal(f.calls.length, 0);
  await f.send('backup/config', { local: { enabled: false, directory: 'where', unexpected: 'skip' }, clearPassphrase: 1 });
  const config = f.of('configure')[0][1];
  assert.deepEqual(config.local, { enabled: false, directory: 'where' });
  assert.equal(config.clearPassphrase, false);
  for (const fail of [false, true]) {
    const g = fixture({ fail });
    const r = await g.send('backup/run-now', {});
    assert.equal(r.status, fail ? 400 : 200);
    assert.deepEqual(g.calls.map(c => c[0]), ['hold', 'run', 'release']);
  }
});

test('branch tips default to branch searches and user pins retain their source', async () => {
  const f = fixture();
  await f.send('context/search?tipRevId=tip&file=a&pinned=1');
  await f.send('context?q=hi');
  const [a, b] = f.of('search').map(c => c[1]);
  assert.equal(a.scope, 'branch');
  assert.equal(a.pinnedOnly, true);
  assert.equal(b.scope, 'project');
  assert.equal(b.limit, 25);
  await f.send('context/pin', { entryUid: 'u', label: 'test' });
  assert.deepEqual(f.of('pin')[0], ['pin', 'u', { pinned: true, label: 'test', reason: '', source: 'user' }]);
  assert.equal((await f.send('context/unknown')).status, 404);
  assert.equal((await f.send('context/pin', {}, { headers: {} })).status, 403);
});

test('registration links the catalog, while unregistering leaves it alone', async () => {
  const f = fixture();
  assert.equal((await f.send('projects', { folder: 'folder' })).status, 201);
  assert.equal(f.of('link')[0][1], 'p');
  assert.equal((await f.send('projects', { op: 'unregister', projectId: 'p' })).status, 200);
  assert.equal(f.of('link').length, 1);
  assert.equal(f.of('forget').length, 1);
});

test('record paths keep response codes for forks, missing headers, bad JSON and unsupported methods', async () => {
  const f = fixture();
  assert.equal((await f.send(run)).data.id, run);
  assert.equal((await f.send(run + '/fork', {})).status, 201);
  assert.equal((await f.send(run + '/definitions', { selected: true })).status, 201);
  assert.equal((await f.send(run + '/fork', {}, { headers: {} })).status, 403);
  assert.equal((await f.send(run + '/definitions', {}, { body: '{' })).status, 400);
  assert.equal((await f.send(run + '/definitions', undefined, { method: 'DELETE' })).status, 405);
  assert.equal((await f.send('unknown')).status, 404);
  f.versions.compareFiles = async () => { throw Error('test diff'); };
  const r = await f.send(run + '/diff');
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'test diff');
});

test('history paging forwards a bounded optional cursor only on later pages', async () => {
  const f = fixture();
  for (const [offset, key, expected] of [[200, 'abc-123', 'abc-123'], [200, 'bad value', null], [0, 'abc', null]]) {
    const r = await f.send('/api/work-versions?offset=' + offset, undefined, { headers: { 'x-acc-after': key } });
    assert.equal(r.status, 200);
    const call = f.of('list').at(-1);
    assert.deepEqual(call.slice(1), ['', String(offset), '', false, '', ...(expected ? [expected] : [])]);
  }
});
