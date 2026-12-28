'use strict';

// Isolated JSONL files and in-process route requests. No servers or model calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { gunzipSync } = require('node:zlib');
const { createSharedLog } = require('../src/server/shared-log');
const { createConversations } = require('../src/server/conversations');
const { createHistoryRoutes } = require('../src/server/history-routes');
const { ChildSessions } = require('../src/server/codex-child-sessions');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-perf-shared-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const LOG = path.join(dir, 'handoff.jsonl');
  const sessions = { created: {}, byFolder: {}, quiet: {}, links: {}, names: {}, pins: {}, hidden: {},
    review: {}, forks: {}, roles: {}, branchSessions: {}, deleted: {}, cliOwners: {} };
  const log = createSharedLog({ LOG, T: () => 'offline', getDeleted: () => sessions.deleted });
  return { dir, LOG, sessions, ...log };
}
const row = (ts, id, text, role = 'user', agent = 'codex') =>
  JSON.stringify({ ts, session_id: id, summary: text, agent, role }) + '\n';
const texts = f => f.cache.entries.map(e => e.summary);

test('indexed reads match string filtering, linked ties, late arrivals and tombstones', t => {
  const f = fixture(t);
  function compare() {
    const { entries, select } = f.cache;
    for (const members of [null, new Set(['b']), new Set(['b', 'a']), new Set(['none'])]) {
      for (const since of ['', '00', '02', 'A', 'a', '99']) {
        for (const n of [1, 2.5, 20, Infinity]) {
          const expected = entries.filter(e => (!members || members.has(e.session_id)) &&
            (!since || String(e.ts) > since)).slice(-n);
          assert.deepEqual(select(members, since, n), expected);
        }
      }
    }
  }
  const bytes = Buffer.from(row('02', 'a', '한글'));
  const offset = bytes.indexOf(Buffer.from('한')) + 1;
  fs.writeFileSync(f.LOG, row('01', 'a', 'first') + row('02', 'b', 'second'));
  f.refresh();
  const initial = f.cache.entries;
  compare();
  fs.appendFileSync(f.LOG, bytes.subarray(0, offset));
  f.refresh();
  assert.deepEqual(texts(f), ['first', 'second']);
  fs.appendFileSync(f.LOG, bytes.subarray(offset));
  f.refresh();
  assert.equal(f.cache.entries, initial);
  assert.deepEqual(texts(f), ['first', 'second', '한글']);
  compare();
  fs.appendFileSync(f.LOG, row('01', 'a', 'late') + row('03', 'a', 'next'));
  f.refresh();
  assert.deepEqual(texts(f), ['first', 'late', 'second', '한글', 'next']);
  compare();
  f.sessions.deleted.a = '02';
  f.refresh();
  assert.deepEqual(texts(f), ['second', 'next']);
  compare();
  f.sessions.deleted = {};
  fs.appendFileSync(f.LOG, row('a', 'b', 'lower') + row('A', 'a', 'upper'));
  f.refresh();
  compare();
});

test('external rotation, replacement, truncation with rapid regrowth and archive deletion', t => {
  const f = fixture(t), archive = path.join(f.dir, 'handoff-1.jsonl');
  fs.writeFileSync(f.LOG, row('01', 'a', 'one'));
  f.refresh();
  fs.renameSync(f.LOG, archive);
  f.refresh();
  assert.equal(f.cache.error, 'offline');
  assert.deepEqual(texts(f), ['one']);
  fs.writeFileSync(f.LOG, row('02', 'a', 'two'));
  f.refresh();
  assert.deepEqual(texts(f), ['one', 'two']);
  fs.writeFileSync(f.LOG, row('02', 'a', 'new'));
  fs.utimesSync(f.LOG, 1000, 1000);
  f.refresh();
  assert.deepEqual(texts(f), ['one', 'new']);
  fs.writeFileSync(f.LOG, row('03', 'b', 'much longer replacement'));
  f.refresh();
  assert.deepEqual(texts(f), ['one', 'much longer replacement']);
  fs.writeFileSync(archive, row('00', 'b', 'archive replaced'));
  f.cache.lastScan = 0;
  f.refresh();
  assert.deepEqual(texts(f), ['archive replaced', 'much longer replacement']);
  fs.unlinkSync(archive);
  fs.renameSync(f.LOG, path.join(f.dir, 'handoff-2.jsonl'));
  fs.writeFileSync(f.LOG, row('04', 'a', 'after external rotation and fast append'));
  f.refresh();
  assert.deepEqual(texts(f), ['much longer replacement', 'after external rotation and fast append']);
  fs.unlinkSync(f.LOG);
  f.refresh();
  assert.deepEqual(texts(f), ['much longer replacement']);
});

test('a failed read cannot consume a partial record or poison the next refresh', t => {
  const f = fixture(t);
  fs.writeFileSync(f.LOG, row('01', 'a', 'first'));
  f.refresh();
  fs.appendFileSync(f.LOG, row('02', 'b', '한글'));
  const read = fs.readSync;
  let unavailable = true;
  const mock = t.mock.method(fs, 'readSync', (fd, buf, off, len, pos) => {
    if (unavailable) throw Object.assign(new Error('unavailable'), { code: 'EIO' });
    return read(fd, buf, off, Math.min(7, len), pos);
  });
  f.refresh();
  assert.deepEqual(texts(f), ['first']);
  assert.equal(f.cache.error, 'offline');
  unavailable = false;
  f.refresh();
  mock.mock.restore();
  assert.equal(f.cache.error, null);
  assert.deepEqual(texts(f), ['first', '한글']);
  assert.equal(f.cache.cur.size, fs.statSync(f.LOG).size);
});

test('regrowth with a matching tail checks the beginning too', t => {
  const f = fixture(t);
  const common = row('02', 'b', 'x'.repeat(5000));
  fs.writeFileSync(f.LOG, row('01', 'a', 'old') + common);
  f.refresh();
  fs.writeFileSync(f.LOG, row('01', 'a', 'new') + common + row('03', 'b', 'extra'));
  f.refresh();
  assert.equal(f.cache.entries[0].summary, 'new');
  assert.equal(f.cache.entries.length, 3);
});

test('rotation stays unique when another archive read fails and retries', t => {
  const f = fixture(t);
  fs.writeFileSync(f.LOG, row('01', 'a', 'live'));
  f.refresh();
  fs.renameSync(f.LOG, path.join(f.dir, 'handoff-1.jsonl'));
  const other = path.join(f.dir, 'handoff-2.jsonl');
  fs.writeFileSync(other, row('02', 'a', 'other'));
  const read = fs.readFileSync;
  const fail = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === other) throw Object.assign(new Error('offline'), { code: 'EIO' });
    return read(file, ...args);
  });
  f.refresh();
  fail.mock.restore();
  assert.deepEqual(texts(f), ['live']);
  f.refresh();
  assert.deepEqual(texts(f), ['live', 'other']);
});

function browser(t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  const f = fixture(t), { dir, LOG, sessions, cache, refresh, isDeleted } = f;
  const paths = Object.fromEntries(['CODEX_SESSIONS','CLAUDE_PROJECTS','HELPER_FALLBACK','AGY_BRAIN']
    .map(key => [key, path.join(dir, key)]));
  for (const p of Object.values(paths)) fs.mkdirSync(p);
  paths.CODEX_INDEX = path.join(dir, 'index.jsonl');
  const running = { claude: [], codex: [], antigravity: [] };
  const codexChildren = new ChildSessions(), claudeSubFiles = { children: () => [] };
  const rootOf = id => sessions.links[id] || id;
  const membersOf = id => new Set([id, ...Object.keys(sessions.links).filter(k => rootOf(k) === id)]);
  const getUsageLog = () => [];
  const calls = { scans: 0, homes: [] };
  const api = createConversations({
    ...paths, AGENTS: Object.keys(running), LOG, INTERNAL_DIR: /internal-helper/, norm: String,
    getSessions: () => sessions, getEntries: () => cache.entries, getRunning: () => running,
    getUsageLog, refresh, rootOf, isDeleted, codexChildren, claudeSubFiles,
    claudeAppLinks() { calls.scans++; return {}; }, claudeModelName: String, convNameCache: new Map(),
    profileFolders: agent => agent === 'claude' ? calls.homes : [],
  });
  const routes = createHistoryRoutes({
    conversations: { ...api, rootOf, membersOf, sessions },
    log: { cache, refresh, isDeleted, getUsageLog }, jobs: new Map(),
    children: { codexChildren, claudeSubFiles }, steps: {}, pageBuild: () => 'build',
    fileView: { secretName: () => false },
    json: (res, code, body) => { res.writeHead(code); res.end(JSON.stringify(body)); },
  });
  async function request(name = 'sessions', encoding = '') {
    const req = { method: 'GET', headers: { 'accept-encoding': encoding } };
    const url = new URL('/api/' + name, 'http://test');
    let body, headers;
    await routes.match(req, url)(req, {
      writeHead(code, values) { assert.equal(code, 200); headers = values || {}; },
      end(bytes) { body = bytes; },
    }, url);
    const compressed = headers['Content-Encoding'] === 'gzip';
    return { headers, size: Buffer.byteLength(body), data: JSON.parse(compressed ? gunzipSync(body) : body) };
  }
  const list = async name => (await request(name)).data.sessions;
  return { ...f, ...paths, ...api, running, calls, request, list };
}

test('sidebar invalidation, uncached control paths, attribution and version-specific live jobs', async t => {
  const f = browser(t);
  fs.writeFileSync(f.LOG, row('01', 'a', 'note', 'note', 'claude'));
  assert.deepEqual((await f.list())[0].agents, ['claude']);
  await f.list();
  assert.equal(f.calls.scans, 1);
  f.sessions.hidden.a = true;
  assert.equal((await f.list())[0].hidden, true);
  f.sessions.names.a = 'saved';
  assert.equal((await f.list())[0].name, 'saved');
  f.sessions.pins.a = true;
  assert.equal((await f.list())[0].pinned, true);
  fs.appendFileSync(f.LOG, row('02', 'a', 'title') + row('02', 'b', 'peer'));
  const named = (await f.list()).find(c => c.root === 'a');
  assert.deepEqual(named.agents, ['codex']);
  assert.equal(named.count, 2);
  f.sessions.links.b = 'a';
  assert.deepEqual((await f.list())[0].members, ['a', 'b']);
  assert.deepEqual((await f.request('entries?session=b&limit=2')).data.entries.map(e => e.summary), ['title', 'peer']);
  assert.equal((await f.request('entries?session=b&limit=1&history=1')).data.entries.length, 3);
  assert.equal((await f.request('entries?since=01&limit=1')).data.entries.length, 2);
  const scans = f.calls.scans;
  f.findConversation('a');
  await f.list('sessions?fresh=1');
  await f.list('sessions?history=1');
  await f.list('sessions?imports=1');
  assert.equal(f.calls.scans, scans + 4);
  await f.list();
  f.running.claude.push({ kind: 'fork', sessionId: 'fork', root: 'fork', startedAt: '03', cwd: f.dir, forkName: 'Now' });
  assert.ok((await f.list()).some(c => c.root === 'fork'));
  f.running.claude.length = 0;
  assert.equal((await f.list()).length, 1);
  f.sessions.deleted = { a: '02', b: '02' };
  assert.deepEqual(await f.list(), []);
  fs.appendFileSync(f.LOG, row('03', 'a', 'back'));
  assert.equal((await f.list())[0].count, 1);
});

test('profile ownership and independent Codex title changes are rechecked', async t => {
  const f = browser(t), id = '00000000-0000-4000-8000-000000000001';
  fs.writeFileSync(f.LOG, row('01', 'a', 'other'));
  const home = path.join(f.dir, 'profile'), project = path.join(home, 'projects', 'p');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, id + '.jsonl'), JSON.stringify({ type: 'user', message: { content: 'owned' } }) + '\n');
  f.calls.homes.push(home);
  assert.equal((await f.list()).length, 1);
  f.sessions.cliOwners[id] = 'profile/account';
  assert.equal((await f.list()).length, 2);
  f.calls.homes.length = 0;
  assert.equal((await f.list()).length, 1);
  f.calls.homes.push(home);
  assert.equal((await f.list()).length, 2);
  delete f.sessions.cliOwners[id];
  assert.equal((await f.list()).length, 1);
  const file = path.join(f.CODEX_SESSIONS, 'rollout-' + id + '.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, source: 'cli' } }) + '\n');
  fs.writeFileSync(f.CODEX_INDEX, JSON.stringify({ id, thread_name: 'old' }));
  t.mock.timers.tick(60001);
  assert.equal((await f.list()).find(c => c.root === id).name, 'old');
  fs.writeFileSync(f.CODEX_INDEX, JSON.stringify({ id, thread_name: 'new title' }));
  assert.equal(f.findConversation(id).name, 'new title');
  fs.unlinkSync(file);
  assert.equal((await f.list('sessions?fresh=1')).length, 1);
});

test('session compression requires client support and preserves the exact JSON payload', async t => {
  const f = browser(t);
  fs.writeFileSync(f.LOG, Array.from({ length: 200 }, (_, i) => row('01', String(i), '한글 title ' + i)).join(''));
  const plain = await f.request('sessions', 'gzip;q=0, identity');
  const zipped = await f.request('sessions', 'br, gzip;q=0.8');
  assert.equal(plain.headers['Content-Encoding'], undefined);
  assert.equal(zipped.headers['Content-Encoding'], 'gzip');
  assert.equal(zipped.headers['Cache-Control'], 'no-store');
  assert.equal(zipped.headers.Vary, 'Accept-Encoding');
  assert.deepEqual(zipped.data, plain.data);
  assert.ok(zipped.size < plain.size);
});

test('append cursor delivers delayed rows and ties exactly once with timestamp and session compatibility', async t => {
  const f = browser(t);
  const get = async q => (await f.request('entries?' + q)).data;
  fs.writeFileSync(f.LOG, row('15', 'a', 'first'));
  const old = await get('limit=400');
  assert.equal('cursor' in old, false);
  const a = await get('limit=400&cursor=1');
  assert.deepEqual(a.entries, old.entries);
  assert.equal(typeof a.cursor, 'string');
  assert.equal((await get('cursor=1')).cursor, a.cursor);
  const query = 'since=15&cursor=' + a.cursor;
  assert.deepEqual((await get(query)).entries, []);
  fs.appendFileSync(f.LOG, row('15', 'b', 'equal') + row('02', 'b', 'slow') + row('16', 'a', 'next'));
  const b = await get(query);
  assert.notEqual(b.cursor, a.cursor);
  assert.deepEqual(b.entries.map(e => e.summary), ['slow', 'equal', 'next']);
  assert.deepEqual((await get('since=15')).entries.map(e => e.summary), ['next']);
  assert.deepEqual((await get(query)).entries, b.entries); // another window
  const scoped = await get('session=a&' + query);
  assert.equal('cursor' in scoped, false);
  assert.deepEqual(scoped.entries.map(e => e.summary), ['next']);
  assert.deepEqual((await get('since=16&cursor=' + b.cursor)).entries, []);
  f.sessions.deleted.b = '17';
  const after = await get(query);
  assert.deepEqual(after.entries.map(e => e.summary), ['first', 'next']);
  assert.notEqual(after.cursor, b.cursor);
  fs.appendFileSync(f.LOG, row('03', 'b', 'hidden') + row('04', 'a', 'late'));
  assert.deepEqual((await get('since=16&cursor=' + after.cursor)).entries.map(e => e.summary), ['late']);
  fs.renameSync(f.LOG, path.join(f.dir, 'handoff-001.jsonl'));
  fs.writeFileSync(f.LOG, row('01', 'c', 'new file'));
  const rotated = await get(query);
  assert.deepEqual(rotated.entries.map(e => e.summary), ['new file', 'late', 'first', 'next']);
  assert.equal((await get('since=16&cursor=' + rotated.cursor)).entries.length, 0);
  fs.writeFileSync(f.LOG, row('01', 'a', 'replacement'));
  const fresh = await get('since=16&cursor=' + rotated.cursor);
  assert.deepEqual(fresh.entries.map(e => e.summary), ['replacement', 'late', 'first', 'next']);
  assert.deepEqual((await get('since=16&cursor=__proto__')).entries, fresh.entries);
});

test('offset history is bounded and contains no journal payloads', t => {
  const f = fixture(t);
  fs.writeFileSync(f.LOG, row('01', 'first', 'private'));
  f.refresh();
  const original = f.cache.feed('1').cursor;
  let token = original;
  for (let i = 0; i < 512; i++) {
    const line = JSON.parse(row('02', 'a', 'more'));
    f.cache.cur.entries.push(line);
    const result = f.cache.feed(token);
    assert.deepEqual(result.added, [line]);
    assert.equal(result.cursor.includes('private'), false);
    token = result.cursor;
  }
  assert.equal(f.cache.feed(original).added, undefined);
  assert.deepEqual(f.cache.feed(token).added, []);
});

test('compressed entries preserve cursor, privacy, order and the small response path', async t => {
  const f = browser(t);
  fs.writeFileSync(f.LOG, Array.from({ length: 150 }, (_, i) =>
    row(String(100 + i), i % 2 ? 'a' : 'b', '한글 example '.repeat(60) + i)).join(''));
  const read = name => f.request(name, 'br, gzip');
  for (const q of ['entries?limit=400&cursor=1', 'entries?session=a&limit=65']) {
    const plain = await f.request(q, 'gzip;q=0');
    const zipped = await read(q);
    assert.equal(plain.headers['Content-Encoding'], undefined);
    assert.equal(zipped.headers['Content-Encoding'], 'gzip');
    assert.equal(zipped.headers['Cache-Control'], 'no-store');
    assert.deepEqual(plain.data, zipped.data);
    assert.ok(zipped.size < plain.size);
  }
  const small = await read('entries?limit=1');
  assert.equal(small.headers['Content-Encoding'], undefined);
  assert.equal(small.data.entries.length, 1);
});

test('async rollouts match direct header classification and refresh handles replacements and partial records', async t => {
  const f = fixture(t), root = path.join(f.dir, 'sessions'), dir = path.join(root, '2026', '01', '02');
  fs.mkdirSync(dir, { recursive: true });
  const ids = Array.from({ length: 5 }, (_, n) => '00000000-0000-4000-8000-00000000000' + n);
  const files = ids.map(id => path.join(dir, 'rollout-' + id + '.jsonl'));
  const save = (n, source, extra = '') => fs.writeFileSync(files[n], JSON.stringify({
    type: 'session_meta', payload: { id: ids[n], source, extra },
  }) + '\n' + JSON.stringify({ type: 'user', text: 'not in a public header' }));
  const helper = { subagent: { thread_spawn: { parent_thread_id: ids[0], agent_path: 'team/child' } } };
  const guardian = { subagent: { other: 'guardian' } };
  save(0, 'cli');
  save(1, helper, '한글'.repeat(9000));
  save(2, guardian);
  save(3, { subagent: { other: 'ordinary' } });
  fs.writeFileSync(files[4], '{"type":');
  const old = new ChildSessions(), warm = new ChildSessions();
  await warm.preload([root, path.join(root, 'absent')]);
  assert.equal(warm.headers.size, 4);
  assert.equal(warm.children.size + warm.guardians.size, 0);
  assert(!JSON.stringify([...warm.headers.values()]).includes('not in a public header'));
  const { fileStamp } = require('../src/server/codex-child-sessions');
  function check() {
    const rows = files.filter(f => fs.existsSync(f)).map(f => {
      const s = fs.statSync(f);
      return { f, size: s.size, mtime: s.mtimeMs, stamp: fileStamp(s) };
    });
    for (const s of rows) if (warm.headers.get(s.f)?.stamp !== s.stamp) warm.headers.delete(s.f);
    assert.deepEqual(warm.refresh(rows), old.refresh(rows));
    assert.deepEqual(warm.children, old.children);
    assert.deepEqual(warm.guardians, old.guardians);
    assert.deepEqual(warm.byConversation(x => x), old.byConversation(x => x));
  }
  save(3, guardian);
  save(4, helper);
  check();
  assert.deepEqual([...warm.guardians], [ids[2], ids[3]]);
  assert.deepEqual([...warm.children.keys()], [ids[1], ids[4]]);
  fs.unlinkSync(files[2]);
  check();
  const racing = new ChildSessions();
  const pre = racing.preload([root]);
  racing.refresh([]);
  await pre;
  assert.equal(racing.headers.size, 0);
  await racing.preload([root], 0);
  assert.equal(racing.headers.size, 0);
});


test('background title index revalidates identity and ownership, and never publishes a late scan', async t => {
  const f = browser(t), id = '10000000-0000-4000-8000-000000000001';
  const a = '10000000-0000-4000-8000-000000000002', g = '10000000-0000-4000-8000-000000000003';
  fs.writeFileSync(f.LOG, row('2019-01-01', 'older', 'ok'));
  const file = path.join(f.CODEX_SESSIONS, 'rollout-' + id + '.jsonl');
  const record = (id, source, title) => [
    JSON.stringify({ type: 'session_meta', payload: { id, source } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: title } }),
  ].join('\n') + '\n';
  const home = path.join(f.dir, 'profile'), proj = path.join(home, 'projects', 'fixture');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, a + '.jsonl'), JSON.stringify({ type: 'user', message: { content: 'private' } }) + '\n');
  f.calls.homes.push(home);
  f.sessions.cliOwners[a] = 'profile/first';
  fs.writeFileSync(file, record(id, 'cli', 'first'));
  fs.writeFileSync(path.join(f.CODEX_SESSIONS, 'rollout-' + g + '.jsonl'), record(g, { subagent: { other: 'guardian' } }, 'hidden'));
  assert.equal(await f.preload(f.dir), true);
  const original = fs.openSync, reads = [];
  t.mock.method(fs, 'openSync', function(target, ...args) {
    if (target === file) reads.push(target);
    return original.call(fs, target, ...args);
  });
  const items = await f.list();
  assert.equal(items.find(c => c.root === id).title, 'first');
  assert(items.some(c => c.root === a));
  assert(!items.some(c => c.root === g));
  assert.equal(reads.length, 0, 'first query used the warmed title and relationship');
  const saved = fs.statSync(file), temp = file + '.new';
  fs.writeFileSync(temp, record(id, 'cli', 'other'));
  fs.utimesSync(temp, saved.atime, saved.mtime);
  fs.renameSync(temp, file);
  delete f.sessions.cliOwners[a];
  const newer = await f.list('sessions?fresh=1');
  assert.equal(newer.find(c => c.root === id).title, 'other');
  assert(!newer.some(c => c.root === a));
  assert(reads.length > 0);
  const late = f.preload(f.dir);
  f.conversationList(true);
  assert.equal(await late, false);
  assert.equal(f.findConversation(id).title, 'other');
});
