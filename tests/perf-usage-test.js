'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createUsage, kstDay } = require('../src/server/usage');
const { liveChildUsage } = require('../src/server/usage-log');

test('report preserves ledger order across Seoul midnight, historical DST and repeated reads', () => {
  const times = ['2026-01-01T14:59:59.999Z', '2026-01-01T15:00:00Z',
    '1988-06-03T13:59:59Z', '1988-06-03T14:00:00Z', '2026-01-02T01:00:00+09:00'];
  const rows = Array.from({ length: 47 }, (_, i) => ({
    ts: times[i % times.length], agent: 'codex', model: 'unknown', input: i,
  }));
  const usage = createUsage({ getUsageLog: () => rows, getChildUsage: () => [],
    getLimitsReport: () => ({}), asAgent: agent => agent });
  for (const size of [47, 30, 15, 8, 0]) {
    rows.length = size;
    const report = usage.usageReport({ period: 'all' });
    assert.deepEqual(report.recent, rows.slice(-15).reverse());
    const days = new Map();
    for (const row of rows) {
      const key = kstDay(row.ts);
      days.set(key, (days.get(key) || 0) + row.input);
    }
    assert.deepEqual(report.days.filter(d => d.codex.turns).map(d => [d.day, d.codex.input]), [...days].sort());
  }
});

test('unchanged child objects skip owner scans and replacements read current accounts', () => {
  const children = new Map([['child', { id: 'child' }]]);
  const checked = new WeakSet();
  let reads = 0;
  const options = {
    getUsageLog: () => [{ agent: 'codex', session_id: 'parent', account: String(++reads) }],
    codexChildren: { children, lineage: () => ({ ancestor: 'parent' }) },
    codexChildTotals: () => ({ input: 1 }),
  };
  assert.equal([...liveChildUsage(options, checked)][0].account, '1');
  assert.deepEqual([...liveChildUsage(options, checked)], []);
  children.set('child', { id: 'child' });
  assert.equal([...liveChildUsage(options, checked)][0].account, '2');
});
