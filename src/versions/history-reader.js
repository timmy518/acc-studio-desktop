'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { createLanes } = require('./worker-lanes');
const { resourceBudget } = require('../server/resource-budget');
const { current } = require('../server/i18n');
const { record } = require('../server/service-timing');

// Bound both the number and serialized size of small, reusable pages.
// An active list can stay hot after its read worker has gone away.
const limits = {
  low: { pages: 1, chars: 128 * 1024, idle: 10000 },
  normal: { pages: 2, chars: 256 * 1024, idle: 30000 },
  high: { pages: 4, chars: 512 * 1024, idle: 60000 },
};

const methods = new Set(['list', 'historySummary', 'record', 'file', 'definition', 'material', 'compareFiles']);
const labels = { list: 'history.list', historySummary: 'history.summary', record: 'history.detail',
  file: 'history.file', definition: 'history.definition', material: 'history.material', compareFiles: 'history.diff' };

// Version routes already performed the caller and file checks. Never send a
// request object, session credentials, live jobs or the writable store.
function createHistoryReader(store, { idle, start } = {}) {
  const db = store.db;
  const file = db.location?.() || db.prepare('PRAGMA database_list').get()?.file;
  if (!file) return null;
  const { dev, ino } = fs.statSync(file, { bigint: true });
  const spawn = start || (() => new Worker(path.join(__dirname, 'history-worker.js'), {
    name: 'acc-read', execArgv: [], workerData: { kind: 'acc-read', file, dev, ino },
  }));
  const pool = createLanes({ spawn, idle, readOnly: true });
  const version = db.prepare('PRAGMA data_version');
  const changes = db.prepare('SELECT total_changes() AS n');
  const pending = new Map();
  const cache = new Map();
  let last = '', timer, policy;
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    cache.clear();
    last = '';
  }
  function cachePolicy() {
    const next = limits[resourceBudget().level];
    if (next !== policy) {
      if (policy && next.pages < policy.pages) cache.clear();
      clearTimeout(timer);
      timer = undefined;
      policy = next;
      if (cache.size) touch();
    }
    return policy;
  }
  function touch() {
    if (timer) timer.refresh();
    else {
      timer = setTimeout(reset, policy.idle);
      timer.unref();
    }
  }
  function stamp() {
    // total_changes tracks this connection. data_version tracks other
    // connections, including legacy writers, corrections and imports.
    return JSON.stringify([version.get().data_version, changes.get().n, current(),
      !!store.fileJournal, [...store.active]]);
  }
  function copy(method, value) {
    const result = structuredClone(value);
    if (method === 'historySummary') Object.setPrototypeOf(result.bySession, null);
    return result;
  }
  function transient(method, value) {
    if (method === 'list') return value.some(row => row.ok === null);
    return method === 'record' && !value.final;
  }
  async function dispatch(method, args, key, revision, retry = true) {
    // A worker can start reading a newer SQLite snapshot than the active
    // IDs that accompanied its request. Re-read pending rows if either
    // side changed, so a just-started job never appears to have ended.
    const tracked = method === 'list' || method === 'record';
    const before = tracked ? revision || stamp() : null;
    const input = { method, args: method === 'compareFiles' ? [args[0], args[1].toString()] : args,
      active: [...store.active], fileJournal: !!store.fileJournal, lang: current() };
    const response = await pool.submit('', input);
    if (!response) return store[method](...args);
    if (response.error) throw Error(response.error);
    if (tracked && transient(method, response.value) && db.isOpen && before !== stamp()) {
      if (retry && !db.isTransaction) return dispatch(method, args, null, null, false);
      return store[method](...args);
    }
    if (key && db.isOpen && !db.isTransaction && statusCurrent(revision)) {
      const value = response.value;
      // Cache only a few small list pages. Never cache file bytes, requests
      // with search terms, individual turn detail or large diffs.
      const { chars, pages } = cachePolicy();
      if (key.length + JSON.stringify(value).length <= chars) {
        if (cache.size >= pages) cache.delete(cache.keys().next().value);
        cache.set(key, value);
        touch();
      }
    }
    return response.value;
  }
  function statusCurrent(revision) { return last === revision && stamp() === revision; }
  async function query(method, args) {
    if (!methods.has(method)) throw Error('Unknown history query');
    const begin = performance.now();
    try {
      if (!db.isOpen || db.isTransaction) return store[method](...args);
      const cacheable = method === 'historySummary' || (method === 'list' && !args[0]);
      cachePolicy();
      if (!cacheable) return await dispatch(method, args);
      const revision = stamp();
      if (revision !== last) { reset(); last = revision; }
      const key = JSON.stringify([method, args]);
      if (cache.has(key)) {
        touch();
        return copy(method, cache.get(key));
      }
      const group = revision + key;
      if (!pending.has(group)) {
        pending.set(group, dispatch(method, args, key, revision).finally(() => {
          pending.delete(group);
          if (!pending.size && !cache.size) last = '';
        }));
      }
      return copy(method, await pending.get(group));
    } finally { record(labels[method], performance.now() - begin); }
  }
  return { query, close() { pool.close(); reset(); } };
}

module.exports = { createHistoryReader };
