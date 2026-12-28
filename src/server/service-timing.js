'use strict';

// Fixed labels only. No paths, identifiers, prompts, SQL or request payloads.
// Keep the last 128 samples per operation for in-process diagnostics.
const { performance } = require('node:perf_hooks');
const channel = require('node:diagnostics_channel').channel('acc.performance');
const operations = new Map();
const httpLabels = new Map([
  ['/', 'page.chat'], ['/api/meta', 'http.meta'], ['/api/entries', 'http.entries'],
  ['/api/sessions', 'http.sessions'], ['/api/turns', 'http.turns'], ['/api/steps', 'http.steps'],
  ['/api/send', 'http.send'], ['/api/usage', 'http.usage'], ['/api/reload', 'http.reload'],
  ['/api/work-versions', 'http.versions'], ['/api/work-versions/summary', 'http.summary'],
]);
const routeLabel = pathname => httpLabels.get(pathname);
const recent = [];

// A delayed timer can correlate its warning with completed stages. The
// elapsed time of an asynchronous stage also includes waits for I/O.
function recentTimings() {
  const now = performance.now();
  return recent.filter(sample => now - sample.end < 5000)
    .map(({ operation, ms, end }) => ({ operation, ms, ago: Math.round(now - end) }));
}

function record(label, elapsed, waiting = false) {
  let row = operations.get(label);
  if (!row) {
    if (operations.size >= 64) return;
    operations.set(label, row = { samples: new Float64Array(128), count: 0, last: -Infinity });
  }
  row.samples[row.count++ % row.samples.length] = elapsed;
  if (channel.hasSubscribers) channel.publish({ operation: label, ms: elapsed });
  // A long queue or provider response is not evidence of a stalled server.
  if (waiting) return;
  if (elapsed >= 50) {
    recent.push({ operation: label, ms: Math.round(elapsed), end: performance.now() });
    if (recent.length > 8) recent.shift();
  }
  if (elapsed >= 250 && performance.now() - row.last >= 10000) {
    row.last = performance.now();
    console.warn('[ACC] slow operation', { operation: label, ms: Math.round(elapsed), count: row.count });
  }
}

function timed(label, fn) {
  return function measured(...args) {
    const start = performance.now();
    try { return fn.apply(this, args); }
    finally { record(label, performance.now() - start); }
  };
}

function summary() {
  const result = {};
  for (const [label, row] of operations) {
    const data = row.samples.slice(0, Math.min(row.count, row.samples.length)).sort();
    const at = q => Math.round(data[Math.ceil(data.length * q) - 1] * 100) / 100;
    result[label] = { count: row.count, window: data.length, p50: at(.50), p95: at(.95), p99: at(.99) };
  }
  return result;
}

// A job can span live generations or switch execution tiers. Time each
// attempt separately without adding published fields or keeping jobs alive.
const phases = new WeakMap();
const turns = {
  queue(job) { phases.set(job, { queued: performance.now() }); },
  start(job) {
    const at = performance.now(), before = phases.get(job);
    if (before?.queued != null) record('turn.queue', at - before.queued, true);
    phases.set(job, { start: at });
  },
  dispatch(job) {
    const row = phases.get(job);
    if (!row) return;
    row.sent = performance.now();
    record('turn.prepare', row.sent - row.start);
  },
  text(job) {
    const row = phases.get(job);
    if (row?.sent == null || row.text != null || row.finish != null) return;
    row.text = performance.now();
    record('turn.firstText', row.text - row.sent, true);
  },
  finish(job) {
    const row = phases.get(job);
    if (!row || row.finish != null) return;
    row.finish = performance.now();
    if (row.sent != null) record('turn.provider', row.finish - row.sent, true);
    if (row.text != null) record('turn.stream', row.finish - row.text, true);
  },
  published(job) {
    const row = phases.get(job);
    phases.delete(job);
    if (row?.finish != null) record('turn.persist', performance.now() - row.finish);
  },
};

module.exports = { timed, record, summary, routeLabel, recentTimings, turns };
