'use strict';
// Compare the incremental reader to a stable full replay, without a server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSharedLog, selectorFor } = require('../src/server/shared-log');
const { createConversations } = require('../src/server/conversations');
const { ChildSessions } = require('../src/server/codex-child-sessions');

const row = (ts, session_id, summary, role = 'user', agent = 'codex') =>
  ({ ts, session_id, summary, role, agent });
const lines = rows => rows.map(e => JSON.stringify(e) + '\n').join('');
const sort = rows => [...rows].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-log-order-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const LOG = path.join(dir, 'history.jsonl');
  const sessions = { created: {}, byFolder: {}, quiet: {}, links: {}, names: {}, pins: {}, hidden: {},
    review: {}, forks: {}, roles: {}, branchSessions: {}, deleted: {} };
  const running = { claude: [], codex: [] };
  const log = createSharedLog({ LOG, T: () => 'offline', getDeleted: () => sessions.deleted });
  const cache = log.cache;
  const make = getEntries => createConversations({
    LOG, AGENTS: Object.keys(running), INTERNAL_DIR: /internal-helper/, norm: String,
    getSessions: () => sessions, getEntries, getRunning: () => running, getUsageLog: () => [],
    refresh: log.refresh, isDeleted: log.isDeleted, rootOf: id => sessions.links[id] || id,
    CLAUDE_PROJECTS: dir, CODEX_SESSIONS: dir, CODEX_INDEX: path.join(dir, 'missing'), HELPER_FALLBACK: dir, AGY_BRAIN: dir,
    codexChildren: new ChildSessions(), claudeSubFiles: { children: () => [] },
    claudeAppLinks: () => ({}), claudeModelName: String, convNameCache: new Map(),
  });
  const api = make(() => cache.entries);
  const replay = make(() => cache.entries.slice()); // ordinary arrays are never cached
  function compare() {
    const known = sort([...cache.archives.keys()].sort().flatMap(k => cache.archives.get(k)).concat(cache.cur.entries))
      .filter(e => !log.isDeleted(e.session_id, e.ts));
    assert.deepEqual(cache.entries, known);
    assert.equal(selectorFor(cache.entries), cache.select);
    for (const members of [null, new Set(['a']), new Set(['b', 'c', 'a']), new Set(['absent'])]) {
      for (const since of ['', '02', 'A', 'a', '99']) {
        const matching = known.filter(e => (!members || members.has(e.session_id)) && (!since || String(e.ts) > since));
        for (const limit of [1, 3.5, Infinity]) assert.deepEqual(cache.select(members, since, limit), matching.slice(-limit));
      }
    }
    assert.deepEqual(api.allSessions(), replay.allSessions());
    assert.deepEqual(api.conversationList(), replay.conversationList());
  }
  function append(...added) {
    fs.appendFileSync(LOG, lines(added));
    log.refresh();
  }
  return { dir, LOG, sessions, running, api, append, compare, ...log };
}

test('stable insertions repair member positions and keep feed order independent of the view', t => {
  const f = fixture(t);
  for (const k of ['b', 'a']) fs.writeFileSync(path.join(f.dir, 'history-' + k + '.jsonl'), lines([row('02', k, k)]));
  f.append(row('02', 'a', 'live'), row('10', 'b', 'end'));
  f.compare();
  const previous = f.cache.entries;
  const cursor = f.cache.feed().cursor;
  const batch = [row('02', 'b', 'same 1'), row('01', 'a', 'first'), row('12', 'a', 'tail'), row('02', 'c', 'same 2')];
  f.append(...batch);
  assert.equal(selectorFor(previous), undefined);
  assert.deepEqual(previous.map(e => e.summary), ['a', 'b', 'live', 'end']);
  assert.deepEqual(f.cache.entries.map(e => e.summary), ['first', 'a', 'b', 'live', 'same 1', 'same 2', 'end', 'tail']);
  assert.deepEqual(f.cache.cur.entries.slice(-batch.length), batch);
  assert.deepEqual(f.cache.feed(cursor).added, sort(batch));
  f.compare();
  for (const count of [1, 2, 7, 64, 65, 3]) {
    f.append(...Array.from({ length: count }, (_, i) => row(String(i * 17 % 13).padStart(2, '0'), 'abcd'[i % 4], 'v' + i)));
    f.compare();
  }
  // Locale sort and the string 'since' predicate disagree for legacy timestamps.
  f.append(row('z', 'b', 'last'));
  f.append(row('a', 'a', 'lower'), row('A', 'b', 'upper'), row('é', 'a', 'one'), row('e\u0301', 'c', 'two'));
  f.compare();
});

test('late owners, titles and linked order match fresh summaries across skipped reads and deletion changes', t => {
  const f = fixture(t);
  f.sessions.links.b = 'a';
  f.append(row('03', 'a', 'initial'), row('03', 'b', 'second'), row('04', 'c', 'note', 'note'),
    row('05', 'a', 'note', 'note', 'claude'), row('06', 'a', 'answer', 'assistant'));
  f.compare();
  f.running.claude.push({ sessionId: 'c', startedAt: '04', text: 'live' });
  f.append(row('02', 'b', 'before'), row('01', 'a', 'older', 'user', 'claude'));
  f.append(row('07', 'a', 'newer'));
  f.append(row('01', 'a', 'tied'), row('02', 'b', 'same'));
  f.compare();
  const a = f.api.allSessions().filter(s => s.session_id === 'a');
  assert.deepEqual(a.map(s => [s.agent, s.title, s.count]), [['claude', 'older', 2], ['codex', 'tied', 4]]);
  f.running.claude.length = 0;
  f.append(row('01', 'c', 'reply', 'assistant'), row('02', 'a', 'another'));
  f.compare();
  f.sessions.deleted.a = '03';
  f.refresh();
  f.compare();
  const cursor = f.cache.feed().cursor;
  f.append(row('01', 'a', 'hidden'), row('01', 'b', 'shown'));
  assert.deepEqual(f.cache.feed(cursor).added.map(e => e.summary), ['shown']);
  f.compare();
  f.sessions.deleted = {};
  f.refresh();
  assert.equal(f.cache.feed(cursor).added, undefined);
  f.compare();
  f.append(row('08', 1, 'legacy'), row('09', '1', 'string'));
  f.compare();
  f.append(row('01', '1', 'late collision'));
  f.compare();
});

test('complete UTF-8 lines survive chunk boundaries, rotation and replacement', t => {
  const f = fixture(t);
  const big = row('03', 'a', '한글'.repeat(60000));
  f.append(big, row('04', 'b', 'end'));
  const next = row('01', 'a', '늦은 기록');
  const bytes = Buffer.from(lines([next]));
  const split = bytes.indexOf(Buffer.from('늦')) + 1;
  fs.appendFileSync(f.LOG, bytes.subarray(0, split));
  f.refresh();
  assert.deepEqual(f.cache.entries[0], big);
  assert.equal(f.cache.entries.length, 2);
  fs.appendFileSync(f.LOG, bytes.subarray(split));
  f.refresh();
  assert.deepEqual(f.cache.entries[0], next);
  f.compare();
  const cursor = f.cache.feed().cursor;
  const archive = path.join(f.dir, 'history-old.jsonl');
  fs.renameSync(f.LOG, archive);
  fs.writeFileSync(f.LOG, lines([row('01', 'a', 'new')]));
  f.refresh();
  assert.equal(f.cache.feed(cursor).added, undefined);
  assert.deepEqual(f.cache.entries[2], big);
  f.compare();
  fs.writeFileSync(archive, JSON.stringify(row('01', 'b', 'rewritten')));
  f.cache.lastScan = 0;
  f.refresh();
  assert.deepEqual(f.cache.entries.map(e => e.summary), ['rewritten', 'new']);
  f.compare();
});

test('one late row leaves unrelated log contributions and the warm selector intact', t => {
  const f = fixture(t);
  f.append(...Array.from({ length: 2048 }, (_, i) =>
    row(String(i).padStart(5, '0'), i % 2 ? 'a' : 'b', 'old ' + i)));
  f.cache.select(new Set(['a']));
  f.api.allSessions();
  // Detect whole-log replay deterministically, independent of machine speed.
  let reads = 0;
  for (const e of f.cache.entries) {
    for (const key of ['session_id', 'ts']) {
      const value = e[key];
      Object.defineProperty(e, key, { get() { reads++; return value; } });
    }
  }
  f.append(row('01000', 'c', 'late'));
  assert.equal(f.cache.select(new Set(['b'])).length, 1024);
  assert.deepEqual(f.api.allSessions().map(s => s.count), [1024, 1024, 1]);
  assert.ok(reads < 100, 'a binary search should touch only a few old rows, read ' + reads);
  const before = f.cache.entries;
  f.append(row('03000', 'c', 'tail'), row('02099', 'b', 'earlier in batch'));
  assert.equal(before.length, 2049);
  assert.equal(selectorFor(before), undefined);
  assert.deepEqual(f.cache.entries.slice(-2).map(e => e.summary), ['earlier in batch', 'tail']);
});
