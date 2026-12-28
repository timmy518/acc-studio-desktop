'use strict';

const os = require('node:os');
const { getHeapStatistics } = require('node:v8');
const { performance } = require('node:perf_hooks');

// Limit only internal version workers. SQLite reads can overlap I/O even
// on one CPU. Tight memory always takes priority, including for reads.
const budgets = [
  { level: 'low', lanes: 1, readLanes: 1 },
  { level: 'low', lanes: 1, readLanes: 2 },
  { level: 'low', lanes: 2, readLanes: 2 },
  { level: 'normal', lanes: 2, readLanes: 2 },
  { level: 'high', lanes: 2, readLanes: 2 },
].map(Object.freeze);
const MiB = 1024 * 1024;
let nextSample = 0, previous, current = 0, lastLoop;

function measure() {
  // Use the runtime's effective parallelism and memory limits. An unknown
  // constraint is reported as zero. Zero available bytes means pressure.
  const cores = os.availableParallelism();
  const limit = process.constrainedMemory();
  const total = Math.min(os.totalmem(), limit > 0 ? limit : Infinity);
  const free = Math.min(total, os.freemem(), process.availableMemory());
  if (!(cores >= 1 && total >= 2048 * MiB && free >= 512 * MiB)) return 0;
  // A small V8 heap or an old-space override can be the tightest limit
  // even when the host has ample RAM. Use available heap, not RSS, here.
  const heap = getHeapStatistics();
  if (heap.total_available_size < 48 * MiB) return 0;
  if (cores < 2 || heap.heap_size_limit < 256 * MiB || heap.total_available_size < 96 * MiB) return 1;

  // loadavg is zero on Windows. Sample the main loop too, with no periodic
  // probes, processor inventory, subprocesses or I/O while the server idles.
  const loop = performance.eventLoopUtilization();
  const busy = lastLoop ? performance.eventLoopUtilization(loop, lastLoop).utilization : 0;
  lastLoop = loop;
  const load = Math.max(busy, os.loadavg()[0] / cores);
  if (cores <= 2 || heap.heap_size_limit < 512 * MiB || heap.total_available_size < 192 * MiB || total < 4096 * MiB || free < 1024 * MiB || load >= 0.9) return 2;
  return cores >= 8 && total >= 12288 * MiB && free >= 4096 * MiB && load < 0.65 ? 4 : 3;
}

function resourceBudget() {
  try {
    const now = performance.now();
    if (now < nextSample) return budgets[current];
    nextSample = now + 5000;
    const sample = measure();
    // Shed resources immediately. Require two healthy samples to grow again.
    current = Math.min(previous ?? sample, sample);
    previous = sample;
    return budgets[current];
  } catch {
    lastLoop = undefined;
    previous = current = 0;
    return budgets[0];
  }
}

module.exports = { resourceBudget };
