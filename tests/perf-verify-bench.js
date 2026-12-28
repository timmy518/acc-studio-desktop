'use strict';

// node --test tests/perf-verify-bench.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { options, timings, compare } = require('../scripts/bench-acc');

test('sample counts and nearest-rank percentiles', () => {
  assert.equal(options([]).runs, 5);
  assert.equal(options(['--long']).runs, 100);
  assert.equal(options(['--short', '--warmup', '0']).warmup, 0);
  for (const args of [['--long', '--short'], ['--runs', '0'], ['--warmup', '-1'], ['--runs', '1.5']]) {
    assert.throws(() => options(args));
  }
  assert.deepEqual(timings([2]), { p50Ms: 2, p95Ms: 2 });
  assert.deepEqual(timings(Array.from({ length: 20 }, (_, i) => 20 - i)), { p50Ms: 10, p95Ms: 19 });
});

test('changed and missing results fail comparison even when faster', () => {
  const original = { sha256: 'a', p50Ms: 2, p95Ms: 4 };
  const faster = { ...original, p50Ms: 1, p95Ms: 3 };
  const diff = compare({ metrics: { kept: original, changed: original, lost: original } },
    { metrics: { kept: faster, changed: { ...faster, sha256: 'b' }, added: faster } });
  assert.equal(diff.equivalent, false);
  assert.deepEqual(diff.mismatches, ['changed', 'lost', 'added']);
  assert.deepEqual(diff.changePct, { kept: { p50: -50, p95: -25 } });
});

test('isolated runs of the same tree agree on all synthetic workloads', () => {
  const script = require.resolve('../scripts/bench-acc');
  const args = [script, '--baseline', path.resolve(__dirname, '..'), '--long', '--runs', '1', '--warmup', '0'];
  const report = JSON.parse(execFileSync(process.execPath, args, { windowsHide: true, encoding: 'utf8' }));
  assert.equal(report.versions, 10000);
  assert.equal(report.comparison.equivalent, true);
  assert.equal(Object.keys(report.current.metrics).length, 12);
  for (const run of [report.baseline, report.current]) {
    assert.ok(run.memory.peakRssMiB > 0);
    for (const metric of Object.values(run.metrics)) {
      assert.match(metric.sha256, /^[a-f0-9]{64}$/);
      assert.ok(metric.p50Ms >= 0);
      assert.equal(metric.p50Ms, metric.p95Ms);
    }
  }
});
