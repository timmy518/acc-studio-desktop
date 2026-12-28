'use strict';

const path = require('node:path');
const { fork } = require('node:child_process');
const { T } = require('./i18n');
const budget = require('./resource-budget');
const { recentTimings } = require('./service-timing');

const owner = Symbol.for('acc.turnSearch.v1');
const readerPath = path.join(__dirname, '../studio/ops/turn-search.js');

function startReader() {
  // In particular, do not forward the host's keys, test preloads or debugger.
  const env = {};
  for (const k of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  return fork(readerPath, [], {
    env, execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
}

// Unref'd timer per host, not per generation. Use a monotonic clock so a
// system clock correction cannot look like an outage. Log no user data.
function watchDelay(stats, warn = console.warn, period = 500, threshold = 250) {
  let last = performance.now(), lastLog = -Infinity;
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = Math.round(now - last - period);
    last = now;
    if (lag >= threshold && now - lastLog >= 10000) {
      lastLog = now;
      warn('[ACC] event-loop delay', { at: new Date().toISOString(), lagMs: lag, ...stats(), recent: recentTimings() });
    }
  }, period);
  timer.unref();
  return () => clearInterval(timer);
}

function createSearchPool(file, { start = startReader, timeout = 5000, idle,
    concurrency = 2, maxQueue = 8, warn = console.warn } = {}) {
  const readers = new Set(), pending = new Map(), waiting = [];
  let next = 0, closed = false;
  const stats = () => ({ active: [...readers].filter(r => r.task).length, queued: waiting.length });
  const stopWatch = watchDelay(stats, warn);
  const busy = () => Error(T('대화 검색 요청이 많습니다. 잠시 후 다시 시도하세요.'));
  const failed = () => Error(T('대화 검색을 완료하지 못했습니다. 잠시 후 다시 시도하세요.'));
  const expired = () => Error(T('대화 검색 시간을 초과했습니다. 검색 범위를 좁혀 다시 시도하세요.'));

  function stop(reader) {
    if (reader.stopping) return;
    reader.stopping = true;
    clearTimeout(reader.idleTimer);
    // A synchronous SQLite call cannot handle a cancel message. Only this
    // disposable reader is killed. Keep its slot until the OS reaps it.
    try { reader.child.kill('SIGKILL'); } catch {}
  }

  // Keep one warm reader between bursts. A second idle process retains a
  // separate SQLite page cache and rowid map, even on a small machine.
  function idleDelay(reader) {
    if (idle !== undefined) return idle;
    const spare = [...readers].some(r => r !== reader && !r.stopping && !r.task);
    const low = budget.resourceBudget().level === 'low';
    return spare ? (low ? 2000 : 10000) : (low ? 15000 : 60000);
  }

  function finish(task, error, rows) {
    if (pending.get(task.key) !== task) return;
    pending.delete(task.key);
    clearTimeout(task.alarm);
    if (task.reader) {
      const r = task.reader;
      r.task = null;
      if (!r.stopping) {
        r.child.channel?.unref();
        r.idleTimer = setTimeout(() => stop(r), idleDelay(r));
        r.idleTimer.unref();
      }
    } else {
      const index = waiting.indexOf(task);
      if (index !== -1) waiting.splice(index, 1);
    }
    if (error) task.reject(error);
    else task.resolve(rows);
  }

  function expire(task) {
    if (pending.get(task.key) !== task) return;
    if (task.reader) stop(task.reader);
    warn('[ACC] turn search timeout', { at: new Date().toISOString(), ...stats() });
    finish(task, expired());
    pump();
  }

  function addReader() {
    const child = start();
    const r = { child, task: null, stopping: false };
    readers.add(r);
    child.unref();
    child.on('message', msg => {
      const task = r.task;
      if (r.stopping || !task || msg?.id !== task.id) return;
      if (performance.now() >= task.deadline) return expire(task);
      if (!Array.isArray(msg.rows)) {
        stop(r);
        finish(task, failed());
      } else finish(task, null, msg.rows);
      pump();
    });
    child.on('error', () => {
      stop(r);
      if (r.task) finish(r.task, failed());
    });
    child.once('close', () => {
      readers.delete(r);
      clearTimeout(r.idleTimer);
      r.stopping = true;
      if (r.task) finish(r.task, failed());
      pump();
    });
    return r;
  }

  function pump() {
    while (!closed && waiting.length) {
      let r = [...readers].find(x => !x.stopping && !x.task);
      if (!r && readers.size >= concurrency) return;
      const task = waiting.shift();
      if (performance.now() >= task.deadline) { finish(task, expired()); continue; }
      try {
        r ||= addReader();
        clearTimeout(r.idleTimer);
        r.task = task;
        task.reader = r;
        r.child.channel?.ref();
        r.child.send({ id: task.id, file, input: task.input }, err => {
          if (err && r.task === task) { stop(r); finish(task, failed()); }
        });
      } catch {
        if (r) stop(r);
        finish(task, failed());
      }
    }
  }

  function submit(input) {
    if (closed) return Promise.reject(failed());
    // The key contains the complete, server-derived visibility and scope.
    const key = JSON.stringify(input);
    const same = pending.get(key);
    if (same) {
      if (++same.callers > 32) return Promise.reject(busy());
      return same.promise;
    }
    if (pending.size >= concurrency + maxQueue ||
        (waiting.length >= maxQueue && readers.size >= concurrency && ![...readers].some(r => !r.task && !r.stopping))) {
      return Promise.reject(busy());
    }
    const task = { id: ++next, key, input, callers: 1, deadline: performance.now() + timeout };
    task.promise = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject; });
    task.alarm = setTimeout(() => expire(task), timeout);
    pending.set(key, task);
    waiting.push(task);
    pump();
    return task.promise;
  }

  function close() {
    closed = true;
    stopWatch();
    for (const r of readers) stop(r);
    for (const t of pending.values()) finish(t, failed());
  }
  return { submit, close, stats };
}

function searchService(tc) {
  const db = tc?.db;
  if (!db) return null;
  if (tc[owner]) return tc[owner];
  const file = db.location ? db.location() : db.prepare('PRAGMA database_list').get().file;
  if (!file) return null; // :memory: fixtures have no second connection.
  const pool = createSearchPool(file);
  async function search({ query, kind, scope, conv, cwd, project, hiddenConvs, limit }) {
    const q = String(query || '').trim();
    if (!q) throw Error(T('대화 검색어를 입력하세요.'));
    if (q.length > 4096) throw Error(T('대화 검색어는 4096자까지 입력할 수 있습니다.'));
    const family = scope === 'project' ? tc.family(tc.projectOf(conv, project)) : [];
    const rows = await pool.submit({ query: q, kind: String(kind || ''), scope, conv, cwd, family,
      hiddenConvs: hiddenConvs ? [...hiddenConvs].sort() : [],
      limit: Math.min(100, Math.max(1, Math.trunc(Number(limit) || 15))) });
    return { query: q, scope, lines: rows.map(r => r.line + tc.otherTag(r.root, conv)) };
  }
  const service = { search, close() { pool.close(); delete tc[owner]; } };
  Object.defineProperty(tc, owner, { configurable: true, value: service });
  return service;
}

module.exports = { createSearchPool, searchService, watchDelay };
