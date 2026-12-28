'use strict';

const fs = require('node:fs');
const budget = require('../server/resource-budget');

// Measure operations already needed by this walk. A drive letter can be a
// mapped share. Even a UNC path stays serial when its metadata is cached.
const clock = () => performance.now();
function metadataWindow(root, now = clock, leafNow = clock) {
  const unc = /^(?:\\\\|\/\/)(?![?.][\\/])|^\\\\\?\\UNC\\/i.test(root);
  const threshold = unc ? 0.10 : 0.16;
  let samples = 0, slow = 0, width = 1;
  let pathTime = 0, statSamples = 0, costlyStats = 0;
  return {
    get width() { return width; },
    // In a cold scan an extra directory check before each read can cost
    // more than the overlap saves. Compare the first real leaf checks with
    // the path lookups. Scale probes have no such follow-up work.
    scanWidth(hits) {
      return costlyStats >= 4 && (width === 2 || hits < 3) ? 1 : width;
    },
    leafStat(full) {
      if (statSamples >= 6) return fs.lstatSync(full, { bigint: true });
      const start = leafNow();
      const st = fs.lstatSync(full, { bigint: true });
      if (leafNow() - start >= Math.max(threshold, pathTime) / 2) costlyStats++;
      statSamples++;
      return st;
    },
    measure(fn) {
      if (width > 1) return fn();
      const start = now();
      const result = fn();
      pathTime = now() - start;
      if (pathTime >= threshold) slow++;
      if (++samples === 6) {
        // A single stall (e.g. a cold file or GC) is not a slow share.
        if (slow >= 4) width = budget.resourceBudget().level === 'low' ? 2 : 4;
        samples = slow = 0;
      }
      return result;
    },
  };
}

// Only workers pass a window. All synchronous callers run to completion
// without yielding, including the same error paths and depth-first order.
function runWalk(walk) {
  const first = walk.next();
  if (first.done) return first.value;
  return resume(walk, first);
}

async function resume(walk, step) {
  while (!step.done) step = walk.next(await step.value);
  return step.value;
}

// The only prefetched file information is its canonical path. Never pass a
// speculative stat to the cache, size checks, or object writer. A failed native
// lookup takes the usual synchronous fallback at the point of consumption.
async function resolvePath(full) {
  try { return await fs.promises.realpath(full); } catch { return null; }
}

module.exports = { metadataWindow, runWalk, resolvePath };
