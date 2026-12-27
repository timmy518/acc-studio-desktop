'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { TurnContext } = require('../src/studio/ops/turn-context');
const { openReader, searchRows } = require('../src/studio/ops/turn-search');
const { createSearchPool, searchService, watchDelay } = require('../src/server/turn-search');
const { createContextContinuation } = require('../src/server/context-continuation');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-search-'));
  const file = path.join(dir, 'turns.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  const tc = new TurnContext({ db, objects: require('../src/studio/core/studio-objects') });
  tc.setResolver({ convName: r => r.toUpperCase(), familyOf: p => p === 'p' ? ['child'] : [] });
  let n = 0;
  function add(conv, text, { project = 'p', cwd = 'here', session = conv, resume = null, kind = '' } = {}) {
    const id = (++n).toString(16).padStart(8, '0');
    db.prepare('INSERT INTO tc_turns(id,conv_root,session_id,resume_id,project,cwd,started_at) VALUES(?,?,?,?,?,?,?)')
      .run(id, conv, session, resume, project, cwd, String(1000 + n));
    if (kind) db.prepare("INSERT INTO tc_entries(turn_id,seq,kind,tool_kind) VALUES(?,1,'tool',?)").run(id, kind);
    db.prepare('INSERT INTO tc_fts(turn_id,seq,conv_root,text) VALUES(?,?,?,?)').run(id, kind ? 1 : 0, conv, text);
    return id;
  }
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  return { db, tc, file, add };
}

test('the shared reader uses an in-memory rowid index, a bounded cache and a fresh snapshot after writes', t => {
  const { db, file, add } = fixture(t);
  add('one', 'A 커밋 😎x');
  const id = add('one', 'B 커밋 😎x');
  const before = db.prepare('PRAGMA data_version').get();
  const reader = openReader(file);
  const input = { conv: 'one', scope: 'conversation', query: '커밋' };
  try {
    const old = reader.read(input);
    assert.equal(old.length, 2);
    assert.match(old[0].line, /B 커밋/);
    assert.equal(reader.read(input), old);
    assert.equal(reader.read({ ...input, query: '😎x' }).length, 2);
    assert.deepEqual(db.prepare('PRAGMA data_version').get(), before);
    assert.ok(!db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'tc_search_%'").get());
    db.prepare('DELETE FROM tc_fts WHERE turn_id=?').run(id);
    db.prepare('DELETE FROM tc_turns WHERE id=?').run(id);
    add('other', 'private 커밋');
    assert.equal(reader.read(input).length, 1);
    assert.match(reader.read({ ...input, conv: 'other' })[0].line, /private/);
    add('one', 'recent 커밋');
    assert.match(reader.read(input)[0].line, /recent/);
  } finally { reader.close(); }
});

test('short searches seek by FTS rowid or scan once, and long searches use MATCH', t => {
  const { db } = fixture(t);
  db.exec('CREATE TEMP TABLE tc_search_map(rid INTEGER PRIMARY KEY,turn_id TEXT); CREATE INDEX temp.tc_search_turn ON tc_search_map(turn_id)');
  function explain(query, scope) {
    let plan;
    const capture = { prepare(sql) { return { all(...args) {
      plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(r => r.detail);
      return [];
    } }; } };
    searchRows(capture, { query, conv: 'a', scope }, () => {});
    return plan;
  }
  const short = explain('커밋', 'conversation');
  assert.match(short.join(' '), /tc_search_turn/);
  assert.match(short.join(' '), /VIRTUAL TABLE INDEX \d+:=/);
  assert.match(explain('커밋', 'all')[0], /SCAN f VIRTUAL/);
  assert.match(explain('커밋함', 'conversation')[0], /VIRTUAL TABLE INDEX \d+:M/);
});

test('the real child serves all scopes and respects exclusions, kinds, limits, labels and changes', async t => {
  const { db, tc, add } = fixture(t);
  add('a', '커밋 results', { kind: 'read' });
  for (let i = 0; i < 6; i++) add('a', '커밋 results');
  add('b', '커밋 results', { project: 'child', cwd: 'elsewhere' });
  add('c', '커밋 results', { project: 'other' });
  add('private', '커밋 results');
  add('d', '커밋 results', { session: 'secret' });
  add('e', '커밋 results', { resume: 'secret' });
  const opts = { conv: 'a', cwd: 'HERE', hiddenConvs: new Set(['private', 'secret']) };
  const first = searchService(tc);
  const api = createContextContinuation({ turnCtx: tc });
  assert.equal(searchService(tc), first);
  const fallback = tc.search.bind(tc);
  tc.search = () => assert.fail('synchronous search on the host');
  try {
    for (const query of ['커밋', 'results']) {
      for (const [scope, count] of [['conversation', 7], ['project', 8], ['folder', 8], ['all', 9]]) {
        const result = await api.turnQuery({ op: 'search', query, scope }, opts);
        assert.equal(result.lines.length, count);
        assert.deepEqual(result, fallback({ ...opts, query, scope }));
      }
    }
    const filter = await api.turnQuery({ op: 'search', query: '커밋', limit: 1, kind: 'read' }, opts);
    assert.match(filter.lines[0], /#1/);
    const all = await api.turnQuery({ op: 'search', query: '커밋', scope: 'all' }, { ...opts, hiddenConvs: new Set() });
    assert.match(all.lines.join(' '), /\[PRIVATE\]/);
    const narrowed = await api.turnQuery({ op: 'search', query: '커밋', scope: 'all' }, opts);
    assert.doesNotMatch(narrowed.lines.join(' '), /PRIVATE/);
    db.exec("UPDATE tc_turns SET conv_root='moved' WHERE conv_root='a'");
    assert.deepEqual((await api.turnQuery({ op: 'search', query: '커밋' }, opts)).lines, []);
    await assert.rejects(api.turnQuery({ op: 'search', query: ' ' }, opts));
    await assert.rejects(api.turnQuery({ op: 'search', query: 'x'.repeat(4097) }, opts));
  } finally { first.close(); }
});

function fake() {
  const children = [];
  const start = () => {
    const c = new EventEmitter();
    children.push(c);
    c.unref = () => {};
    c.send = m => { c.message = m; };
    c.reply = (rows = []) => c.emit('message', { id: c.message.id, rows });
    c.kill = signal => { c.killed = signal; setImmediate(() => c.emit('close')); };
    return c;
  };
  return { children, start };
}

test('two readers, bounded queue, request coalescing only for identical scopes, and crash recovery', async () => {
  const { children, start } = fake();
  const pool = createSearchPool('test', { start, maxQueue: 1 });
  try {
    const a = pool.submit({ query: 'ab', hiddenConvs: ['hidden'] });
    assert.equal(pool.submit({ query: 'ab', hiddenConvs: ['hidden'] }), a);
    const b = pool.submit({ query: 'ab', hiddenConvs: [] });
    const c = pool.submit({ query: 'cd' });
    assert.deepEqual(pool.stats(), { active: 2, queued: 1 });
    await assert.rejects(pool.submit({ query: 'ef' }));
    children[0].emit('close');
    await assert.rejects(a);
    assert.equal(children.length, 3);
    children[1].reply(['b']);
    children[2].reply(['c']);
    assert.deepEqual(await Promise.all([b, c]), [['b'], ['c']]);
    assert.deepEqual(pool.stats(), { active: 0, queued: 0 });
  } finally { pool.close(); }
});

test('a timeout kills only its reader and never logs input, and does not poison subsequent searches', async () => {
  const { children, start } = fake();
  const logs = [];
  const pool = createSearchPool('test', { start, timeout: 100, warn: (...a) => logs.push(a) });
  try {
    const timeout = pool.submit({ query: 'sensitive' });
    const other = pool.submit({ query: 'fast' });
    children[1].reply(['ok']);
    assert.deepEqual(await other, ['ok']);
    await assert.rejects(timeout, /시간|time/);
    assert.equal(children[0].killed, 'SIGKILL');
    assert.ok(!children[1].killed);
    assert.doesNotMatch(JSON.stringify(logs), /sensitive/);
    const same = pool.submit({ query: 'sensitive' });
    children[0].reply(['late']);
    children[1].reply(['fresh']);
    assert.deepEqual(await same, ['fresh']);
  } finally { pool.close(); }
});

test('a stuck native call is stopped in a real child while the parent keeps ticking', async () => {
  let child;
  const start = () => {
    child = require('node:child_process').spawn(process.execPath, ['-e',
      "process.on('message',()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000))"],
      { windowsHide: true, stdio: ['ignore','ignore','ignore','ipc'] });
    return child;
  };
  let ticks = 0;
  const pool = createSearchPool('test', { start, timeout: 400, warn() {} });
  const ticker = setInterval(() => ticks++, 15);
  try {
    const stuck = pool.submit({ query: 'x' });
    const closed = once(child, 'close');
    await assert.rejects(stuck, /시간|time/);
    await closed;
    assert.ok(ticks >= 3);
    assert.equal(child.killed, true);
  } finally { clearInterval(ticker); pool.close(); }
});

test('lag monitoring reports delay with aggregate pool counts, then throttles repeated warnings', async () => {
  const reports = [];
  const stop = watchDelay(() => ({ active: 1, queued: 0 }), (...a) => reports.push(a), 10, 20);
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 65);
    await wait(50);
    assert.equal(reports.length, 1);
    assert.equal(reports[0][1].active, 1);
    assert.ok(reports[0][1].lagMs >= 20);
  } finally { stop(); }
});
