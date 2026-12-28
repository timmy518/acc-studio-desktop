'use strict';

const { resourceBudget } = require('../server/resource-budget');

const idleMs = { low: 5000, normal: 15000, high: 30000 };

// Per-store workers with affinity for repeated lookups. A lane executes
// one message at a time. Idle lanes release both the thread and its heap.
// A dead worker resolves only its own request with null (use the original
// caller's fallback), never another lane or a replacement worker's request.
function createLanes({ spawn, lanes, idle, readOnly = false }) {
  const makeSlot = () => ({ queue: [], worker: null, current: null, last: '' });
  const slots = Array.from({ length: lanes ?? 1 }, makeSlot);
  let closed = false, sequence = 0;

  // Explicit lane counts remain fixed. When both lanes are busy, wait for
  // one to finish. A queued scan must still cross its beforeScan barrier.
  function resize() {
    if (lanes != null) return;
    const budget = resourceBudget();
    const count = readOnly ? budget.readLanes : budget.lanes;
    if (slots.length < count) slots.push(makeSlot());
    if (slots.length <= count) return;
    const free = s => !s.current && !s.next;
    const spare = slots.findLast(s => free(s) && !s.queue.length) || slots.find(free);
    if (!spare) return;
    slots.splice(slots.indexOf(spare), 1);
    clear(spare);
    if (spare.queue.length) {
      // The remaining lane is busy. Merge only waiting work in arrival order.
      slots[0].queue = slots[0].queue.concat(spare.queue).sort((a, b) => a.order - b.order);
      spare.queue.length = 0;
    }
    return spare;
  }
  function clear(slot) {
    const worker = slot.worker;
    clearTimeout(slot.timer);
    slot.timer = null;
    clearImmediate(slot.next);
    slot.next = null;
    slot.worker = null;
    slot.last = '';
    if (worker) {
      try { worker.terminate()?.catch(() => {}); } catch { /* already stopped */ }
    }
  }
  function complete(slot, answer) {
    const task = slot.current;
    slot.current = null;
    task?.resolve(answer);
    if (closed) return;
    // Let the previous caller commit a new workspace head before the
    // next queued scan binds its file and database identities.
    if (slot.queue[0]?.beforeScan) {
      slot.next = setImmediate(() => {
        slot.next = null;
        pump(slot);
      });
    } else pump(slot);
  }
  function pump(slot) {
    if (closed || slot.current || slot.next) return;
    if (resize() === slot) return; // this lane was retired
    if (!slot.queue.length) {
      if (slot.worker) {
        slot.worker.unref();
        // Release a burst's second heap first. Never keep the process alive.
        const delay = idle ?? idleMs[resourceBudget().level] / (slot === slots[0] ? 1 : 2);
        slot.timer = setTimeout(() => clear(slot), delay);
        slot.timer.unref();
      }
      return;
    }
    clearTimeout(slot.timer);
    slot.current = slot.queue.shift();
    slot.last = slot.current.folder;
    if (slot.current.beforeScan) {
      let valid = false;
      try { valid = slot.current.beforeScan(); } catch { /* direct fallback */ }
      if (closed) return;
      if (!valid) return complete(slot, null);
    }
    try {
      if (!slot.worker) {
        const worker = slot.worker = spawn();
        function failed() {
          if (slot.worker !== worker) return;
          clear(slot);
          complete(slot, null);
        }
        worker.on('error', failed);
        worker.once('exit', failed);
        worker.on('message', reply => {
          if (slot.worker === worker && slot.current) complete(slot, reply);
        });
      }
      slot.worker.ref();
      slot.worker.postMessage(slot.current.input);
    } catch {
      // Repeated synchronous failures must not recurse through the backlog.
      clear(slot);
      queueMicrotask(() => complete(slot, null));
    }
  }
  function submit(id, input, beforeScan) {
    if (closed) return Promise.resolve(null);
    resize();
    const affinity = id && slots.find(s =>
      s.last === id || s.current?.folder === id || s.queue.some(t => t.folder === id));
    const slot = affinity ||
      slots.reduce((a, b) => a.queue.length + !!a.current <= b.queue.length + !!b.current ? a : b);
    return new Promise(resolve => {
      const waiting = slot.current || slot.next || slot.queue.length;
      slot.queue.push({ order: sequence++, folder: id, resolve, input, beforeScan: waiting ? beforeScan : null });
      pump(slot);
    });
  }
  function close() {
    closed = true;
    for (const slot of slots) {
      clear(slot);
      slot.current?.resolve(null);
      slot.current = null;
      for (const task of slot.queue.splice(0)) task.resolve(null);
    }
  }
  return { submit, close };
}

module.exports = { createLanes };
