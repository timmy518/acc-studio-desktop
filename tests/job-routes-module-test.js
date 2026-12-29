'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createJobRoutes, createUploads } = require('../src/server/job-routes');

function fixture() {
  const events = [], jobs = new Map(), groups = new Map();
  const record = (name, value) => (...args) => { events.push([name, ...args]); return value; };
  const sessions = { byFolder: { claude: { session_id: 'last' } } };
  const cache = { entries: [] };
  const rootOf = id => id === 'child' ? 'root' : id;
  const conversation = root => ({
    root, cwd: __dirname, name: root, members: ['child', 'alias'], agents: ['claude'], latest: { claude: 'latest' },
  });
  const deps = {
    json: (_, code, data) => ({ code, data }), readBody: (r, max) => { events.push(['read', max]); return r.body; },
    broadcast: record('event'), uploads: { validAttachment: x => x.path ? x : null },
    jobs, queues: { claude: [] }, nextJobId: () => String(jobs.size + 1),
    enqueue(j) { jobs.set(j.id, j); j.status = 'queued'; j.queuedWhy = 'lane'; events.push(['enqueue', j.id]); },
    preemptJob: j => j ? { ok: true, stopped: ['blocker'] } : { ok: false, error: 'missing' },
    finishJob: record('finish'),
    conversations: {
      sessions, skey: a => a, cache, refresh: record('refresh'), rootOf, membersOf: root => new Set([root]),
      findConversation: id => id === 'unknown' ? null : conversation(id),
      sendBatch(id) { if (!groups.has(id)) groups.set(id, { id }); return groups.get(id); },
      sharedConversationOf: record('shared', 'shared-root'),
    },
    messaging: {
      jobRoot: j => j.root, attachToConversation: (j, root, direct) => Object.assign(j, { root, direct }),
      lastAgentOf: () => 'codex', lastChoiceFor: () => ({ model: 'last-model', effort: 'high' }),
      quoteRecent: record('quote', 'quoted text'),
    },
    models: {
      AGENTS: ['claude', 'codex', 'antigravity'], asAgent: a => a || 'claude', asMode: m => m || 'safe',
      EFFORT_RE: /^(high|low|persistent)$/, refreshCodexModels: record('refreshModels'),
      supportsEffort(agent, model, effort) { events.push(['support', agent, model]); return model === 'supported' && ['persistent', 'next-level'].includes(effort); },
      defaultsOf: () => ({ codex: { model: 'supported' } }),
    },
    folders: {
      defaultCwd: () => __dirname, norm: p => p, shouldVersion: () => false, registry: { group: key => key === 'valid' },
    },
  };
  async function call(route, body = {}, method = 'POST', headers = {}) {
    const req = { method, headers, body: typeof body === 'string' ? body : JSON.stringify(body) };
    const url = new URL('/api/' + route, 'http://test');
    const handler = createJobRoutes(deps).match(req, url);
    return handler ? handler(req, {}, url) : null;
  }
  return { call, jobs, deps, cache, events, seen: k => events.filter(e => e[0] === k) };
}

test('the page reads job status with GET and sends only to known POST paths', async () => {
  const { call, jobs } = fixture();
  assert.equal(await call('job'), null);
  assert.equal(await call('send', {}, 'GET'), null);
  assert.equal(await call('agent/job'), null);
  assert.equal((await call('job?id=absent', {}, 'GET')).code, 404);
  for (const route of ['send', 'upload', 'relay', 'fork', 'preempt', 'stop']) assert.equal((await call(route, '{')).code, 400);
  const job = { id: 'a', status: 'running', text_out: 's' + 'x'.repeat(13000) + 'e' };
  jobs.set('a', job);
  const status = async () => (await call('job?id=a', {}, 'GET')).data;
  assert.equal((await status()).text, job.text_out.slice(-2000));
  job.status = 'done';
  assert.equal((await status()).text, job.text_out.slice(0, 12000));
});

test('uploads keep only regular files inside the upload directory and preserve their bytes', async t => {
  const { call, deps, seen } = fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-routes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const uploads = deps.uploads = createUploads(dir);
  const saved = (await call('upload', { name: 'sub/a:b', type: 'text/plain', data: 'YWJj' })).data;
  assert.equal(saved.name, 'sub_a_b');
  assert.equal(saved.size, 3);
  assert.equal(fs.readFileSync(saved.path, 'utf8'), 'abc');
  assert.equal(seen('read')[0][1], 40e6);
  assert.equal(uploads.validAttachment(saved).type, 'text/plain');
  for (const p of [dir, path.dirname(saved.path), __filename, saved.path + '-missing']) {
    assert.equal(uploads.validAttachment({ path: p }), null);
  }
  deps.readBody = () => { throw Object.assign(Error('large'), { status: 413 }); };
  assert.equal((await call('upload')).code, 413);
});

test('attachment-only sends keep all valid files in order', async () => {
  const { call, jobs } = fixture();
  const paths = Array.from({ length: 137 }, (_, i) => ({ path: 'file-' + i }));
  const result = await call('send', { attachments: [{}, ...paths] });
  const job = jobs.get(result.data.jobId);
  assert.deepEqual(job.attachments, paths);
  assert.match(job.text, /file-9/);
  assert.deepEqual(job.text.match(/file-\d+/g), paths.map(a => a.path));
  assert.equal((await call('send', { attachments: [{}] })).code, 400);
});

test('Codex refreshes the catalog before checking persistent for the default or explicit model', async () => {
  const { call, jobs, events, seen } = fixture();
  const body = { agent: 'codex', text: 'hi', effort: 'persistent' };
  assert.equal((await call('send', body)).data.effort, 'persistent');
  assert.deepEqual(events.map(e => e[0]), ['read', 'refreshModels', 'support', 'enqueue']);
  assert.equal((await call('send', { ...body, model: 'unsupported' })).code, 400);
  assert.deepEqual(seen('support').map(e => e[2]), ['supported', 'unsupported']);
  assert.equal(jobs.size, 1);
  assert.equal((await call('send', { ...body, effort: 'next-level' })).data.effort, 'next-level');
  assert.equal((await call('send', { ...body, effort: 'invalid' })).code, 400);
});

test('a removed folder falls back to the latest surviving folder of a conversation member', async () => {
  const { call, cache, jobs, seen } = fixture();
  const gone = path.join(__dirname, 'missing-folder-for-route-test');
  cache.entries.push({ session_id: 'root', cwd: os.tmpdir() }, { session_id: 'alias', cwd: __dirname },
    { session_id: 'child', cwd: gone }, { session_id: 'other', cwd: process.cwd() });
  const result = await call('send', { text: 'hi', cwd: gone, sessionId: 'child', direct: true, project: 'valid' });
  const job = jobs.get(result.data.jobId);
  assert.equal(job.cwd, __dirname);
  assert.equal(job.root, 'root');
  assert.equal(job.direct, true);
  assert.equal(job.chosenProject, undefined);
  assert.equal(seen('event')[0][1], 'job.note');
  assert.equal((await call('send', { text: 'hi', cwd: gone })).code, 400);
});

test('the first send settles group reuse, while single sends use their folder or project', async () => {
  const { call, jobs, seen } = fixture();
  const send = async data => jobs.get((await call('send', { text: 'hi', ...data })).data.jobId);
  assert.equal((await send({ group: 'batch1' })).root, 'shared-root');
  assert.equal((await send({ group: 'batch1', resume: false, agent: 'codex' })).root, 'shared-root');
  const first = await send({ group: 'batch2', resume: false });
  assert.equal((await send({ group: 'batch2' })).group, first.group);
  assert.equal(seen('shared').length, 1);
  assert.equal((await send({})).resumeId, 'last');
  const job = await send({ resume: false, project: 'valid', model: 'bad model' });
  assert.equal(job.resumeId, null);
  assert.equal(job.chosenProject, 'valid');
  assert.equal(job.model, '');
  assert.equal(job.effort, '');
});

test('Ctrl+Enter never preempts when only capacity or a CLI update is blocking the send', async () => {
  const { call, deps } = fixture();
  deps.preemptJob = () => assert.fail('no earlier turn to interrupt');
  for (const reason of ['limit', 'update']) {
    deps.enqueue = j => { j.status = 'queued'; j.queuedWhy = reason; };
    const { data } = await call('send', { text: 'start a new conversation', interrupt: true });
    assert.equal(data.reason, reason);
    assert.equal(data.preempt, undefined);
  }
});

test('interrupting a batch reports every result and lists each stopped job once', async () => {
  const { call } = fixture();
  const first = await call('send', { text: 'one', interrupt: true });
  assert.equal(first.data.preempt.ok, true);
  const second = await call('send', { text: 'two' });
  assert.equal((await call('preempt')).code, 400);
  const result = (await call('preempt', { jobIds: [first.data.jobId, 'unknown', second.data.jobId] })).data;
  assert.equal(result.ok, true);
  assert.deepEqual(result.stopped, ['blocker']);
  assert.deepEqual(result.results.map(r => r.ok), [true, false, true]);
  assert.equal(result.error, 'missing');
});

test('a queued cancellation finishes once while a running child is stopped through its handle', async () => {
  const { call, jobs, deps, seen } = fixture();
  const queued = { id: 'q', agent: 'claude', status: 'queued' };
  let killed = 0;
  jobs.set('q', queued);
  jobs.set('r', { id: 'r', status: 'running', child: { kill() { killed++; } } });
  deps.queues.claude.push(queued);
  for (const jobId of ['q', 'r']) assert.equal((await call('stop', { jobId })).data.ok, true);
  assert.equal(killed, 1);
  assert.deepEqual(deps.queues.claude, []);
  assert.deepEqual(seen('finish').map(e => e[1].id), ['q']);
  assert.equal((await call('stop', { jobId: 'gone' })).code, 404);
});

test('forwarding quotes members and uses the receiving model and effort', async () => {
  const { call, jobs, seen } = fixture();
  const data = { fromRoot: 'child', toRoot: 'target', quoteTurns: 2 };
  const result = await call('relay', data);
  const job = jobs.get(result.data.jobId);
  assert.equal(job.root, 'target');
  assert.equal(job.relayFrom, 'root');
  assert.equal(job.promptSource.kind, 'forward');
  assert.equal(job.relayBy, 'user');
  assert.equal(job.agent, 'codex');
  assert.equal(job.effort, 'high');
  assert.match(job.text, /quoted text/);
  assert.deepEqual([...seen('quote')[0][1]], ['root', 'child', 'alias']);
  assert.equal((await call('relay', { ...data, toRoot: 'root' })).code, 400);
});

test('a native Claude fork needs a latest session and no cut point', async () => {
  const { call, jobs } = fixture();
  for (const extra of [{}, { uptoTs: '2026-12-10' }, { agent: 'codex' }]) {
    const res = await call('fork', { root: 'child', ...extra });
    const job = jobs.get(res.data.jobId);
    const native = !extra.agent && !extra.uptoTs;
    assert.equal(res.data.native, native);
    assert.equal(job.resumeId, native ? 'latest' : null);
    assert.equal(job.forkFrom, 'root');
    assert.deepEqual([...job.members], ['root', 'child', 'alias']);
  }
});

function transferFixture(t, idleMs) {
  const { Readable } = require('node:stream');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-pieces-'));
  const dir = path.join(base, 'uploads'), transfers = new Map();
  const { deps, call } = fixture();
  let holds = 0;
  const make = () => {
    deps.uploads = createUploads(dir, {
      transfers, idleMs,
      holdWork() { holds++; return () => { holds--; }; },
    });
    return deps.uploads;
  };
  make();
  t.after(async () => {
    for (const id of transfers.keys()) await deps.uploads.cancelUpload(id);
    assert.equal(holds, 0);
    assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  });
  const start = async size => (await call('upload/start', { name: 'a/한글.bin', type: 'application/octet-stream', size })).data;
  const piece = (id, offset, blocks) => {
    const req = Object.assign(Readable.from(blocks), {
      method: 'POST', headers: { 'x-upload-id': id, 'x-upload-offset': String(offset) },
    });
    const url = new URL('/api/upload/chunk', 'http://test');
    return createJobRoutes(deps).match(req, url)(req, {}, url);
  };
  return { dir, call, start, piece, make, transfers, holds: () => holds };
}

test('binary uploads survive a generation change, keep same-name files separate and publish only on completion', async t => {
  const { dir, start, piece, make, holds, transfers } = transferFixture(t);
  const size = 32 * 1024 * 1024 + 7;
  const { uploadId: id, chunkSize } = await start(size);
  assert(chunkSize > 0 && chunkSize < size);
  const expected = require('node:crypto').createHash('sha256');
  let uploads, saved;
  for (let offset = 0; offset < size; offset += chunkSize) {
    const bytes = Buffer.alloc(Math.min(chunkSize, size - offset), offset / chunkSize);
    expected.update(bytes);
    const result = await piece(id, offset, [bytes.subarray(0, 3), bytes.subarray(3)]);
    assert.equal(result.code, 200);
    if (offset + bytes.length < size) {
      assert.deepEqual(result.data, { next: offset + bytes.length });
      assert.equal(holds(), 1);
      assert(!fs.existsSync(dir));
      if (offset === 0) {
        uploads = make();
        assert.equal(uploads.validAttachment({ path: transfers.get(id).temp }), null);
        assert.equal((await piece(id, 0, [bytes])).code, 409);
      }
    } else saved = result.data;
  }
  assert.equal(holds(), 0);
  assert.equal(saved.size, size);
  assert.equal(saved.name, 'a_한글.bin');
  assert.equal(uploads.validAttachment(saved).path, saved.path);
  const actual = require('node:crypto').createHash('sha256');
  for await (const b of fs.createReadStream(saved.path)) actual.update(b);
  assert.equal(actual.digest('hex'), expected.digest('hex'));
  const empty = await start(0);
  const other = (await piece(empty.uploadId, 0, [])).data;
  assert.equal(fs.statSync(other.path).size, 0);
  assert.notEqual(other.path, saved.path);
  assert.equal((await piece(id, 0, [])).code, 409);
  assert.deepEqual(fs.readdirSync(dir + '.pending'), []);
});

test('an invalid offset, malformed piece, cancellation or interrupted request never publishes partial bytes', async t => {
  const { dir, call, start, piece, holds } = transferFixture(t);
  for (const size of [-1, 1.1, '256', null, 1e20, 512 * 1024 ** 2 + 1, 5 * 1024 ** 3]) assert.equal((await call('upload/start', { size })).code, 400);
  for (const n of [0, 1, 3]) {
    const { uploadId: id } = await start(2);
    assert.equal((await piece(id, 0, [Buffer.alloc(n)])).code, 409);
    assert.equal(holds(), 0);
  }
  for (const action of ['cancel', 'short', 'error']) {
    const { uploadId: id, chunkSize } = await start(512 * 1024 ** 2);
    assert.equal((await piece(id, -1, [])).code, 409);
    assert.equal((await piece(id, 0, [Buffer.alloc(chunkSize)])).code, 200);
    if (action === 'cancel') assert.equal((await call('upload/cancel', { uploadId: id })).code, 200);
    if (action === 'short') assert.equal((await piece(id, chunkSize, [Buffer.alloc(1)])).code, 409);
    if (action === 'error') await piece(id, chunkSize, (async function* () { yield Buffer.alloc(2); throw Error('interrupted'); })());
    assert.equal(holds(), 0);
    assert.deepEqual(fs.readdirSync(dir + '.pending'), []);
    assert(!fs.existsSync(dir));
  }
});

test('simultaneous writes cannot claim one offset and an abandoned piece expires', async t => {
  const { dir, piece, start, holds } = transferFixture(t, 100);
  const { uploadId: id, chunkSize } = await start(7 * 1024 ** 2);
  const a = piece(id, 0, [Buffer.alloc(chunkSize)]);
  assert.equal((await piece(id, 0, [Buffer.alloc(chunkSize)])).code, 409);
  assert.equal((await a).code, 200);
  for (let i = 0; i < 100 && holds(); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(holds(), 0);
  assert.equal((await piece(id, chunkSize, [Buffer.alloc(chunkSize)])).code, 409);
  assert(!fs.existsSync(dir));
  assert.deepEqual(fs.readdirSync(dir + '.pending'), []);
});

test('lists larger than the JSON request limit arrive in full, in order and only once', async t => {
  const { deps, call, jobs } = fixture();
  const transfers = new Map();
  const real = createUploads(os.tmpdir(), { transfers });
  const records = Array.from({ length: 5013 }, (_, i) => ({ path: 'item-' + i + '-' + 'x'.repeat(196), name: i + '.txt', type: 'text/plain' }));
  assert(JSON.stringify(records).length > 1e6);
  deps.uploads = { ...real, validAttachment: f => f };
  t.after(async () => { for (const id of transfers.keys()) await real.cancelUpload(id); });
  let listId;
  for (let offset = 0; offset < records.length; offset += 256) {
    const files = records.slice(offset, offset + 256);
    const r = await call('upload/list', { listId, offset, files });
    assert.equal(r.code, 200);
    listId ||= r.data.listId;
    assert.deepEqual(r.data, { listId, next: offset + files.length });
    if (!offset) {
      assert.equal((await call('upload/list', { listId, offset, files })).code, 409);
      assert.equal((await call('send', { fileList: { listId, count: records.length } })).code, 409);
      assert.equal(jobs.size, 0);
      deps.uploads = { ...createUploads(os.tmpdir(), { transfers }), validAttachment: f => f };
    }
  }
  const fileList = { listId, count: records.length };
  const sent = await call('send', { text: 'all', fileList });
  assert.equal(sent.code, 200);
  assert.deepEqual(jobs.get(sent.data.jobId).attachments, records);
  assert.equal(transfers.size, 0);
  assert.equal((await call('send', { text: 'retry', fileList })).code, 409);
  assert.equal(jobs.size, 1);
  assert.equal((await call('upload/list', { files: [{}], offset: 0 })).code, 409);
  const other = await call('upload/list', { files: records.slice(0, 2), offset: 0 });
  await call('upload/cancel', { uploadId: other.data.listId });
  assert.equal(transfers.size, 0);
  assert.equal((await call('send', { fileList: { listId: other.data.listId, count: 2 } })).code, 409);
  assert.equal(jobs.size, 1);
});

test('the window fixes authorship before queuing and rejects tool credentials and forged senders', async () => {
  const { call, jobs } = fixture();
  const body = { text: '[위임 작업 · example] request', cwd: __dirname, agent: 'claude' };
  for (const route of ['send','relay','fork']) {
    for (const field of ['as_user_instruction','promptSource','delegateFrom','relayBy','worker','jobId']) {
      assert.equal((await call(route, { ...body, [field]: 'user' })).code, 403);
    }
    for (const field of ['x-agent-key','x-work-key','x-work-cap']) {
      assert.equal((await call(route, body, 'POST', { [field]:'key' })).code, 403);
    }
  }
  assert.equal(jobs.size, 0);
  const result = await call('send', body);
  assert.deepEqual(jobs.get(result.data.jobId).promptSource, { kind:'user' });
});

test('a stale window cannot silently drop its isolation request', async t => {
  const { call, jobs } = fixture();
  const lang = require('../src/server/i18n');
  const original = lang.chosen();
  t.after(() => lang.setLang(original));
  assert.equal((await call('send', { isolation: 'auto', promptSource: 'forged' })).code, 403);
  lang.setLang('en');
  for (const route of ['send', 'relay', 'fork']) {
    for (const isolation of ['auto', 'windows', 'container', 'unknown']) {
      const result = await call(route, { text: 'example', isolation });
      assert.equal(result.code, 409);
      assert.match(result.data.error, /requested isolation/);
    }
  }
  lang.setLang('ko');
  assert.match((await call('send', { isolation: 'auto' })).data.error, /요청한 격리/);
  assert.equal(jobs.size, 0);
  assert.equal((await call('send', { text: 'ordinary', isolation: 'host' })).code, 200);
  assert.equal(jobs.size, 1);
});
