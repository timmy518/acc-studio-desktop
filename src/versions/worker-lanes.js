'use strict';

// Per-store workers with affinity for repeated lookups. A lane executes
// one message at a time. Idle lanes release both the thread and its heap.
// A dead worker resolves only its own request with null (use the original
// caller's fallback), never another lane or a replacement worker's request.
function createLanes({ spawn, lanes = 2, idle = 90000 }) {
  const slots = Array.from({ length: lanes }, () => ({ queue: [], worker: null, current: null, last: '' }));
  let closed = false;
  function clear(slot) {
    const worker = slot.worker;
    clearTimeout(slot.timer);
    clearImmediate(slot.next);
    slot.next = null;
    slot.worker = null;
    slot.last = '';
    if (worker) worker.terminate().catch(() => {});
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
    if (!slot.queue.length) {
      if (slot.worker) {
        slot.worker.unref();
        slot.timer = setTimeout(() => clear(slot), idle);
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
      clear(slot);
      complete(slot, null);
    }
  }
  function submit(id, input, beforeScan) {
    if (closed) return Promise.resolve(null);
    const slot = (id && slots.find(s => s.last === id || s.queue.some(t => t.folder === id))) ||
      slots.reduce((a, b) => a.queue.length + !!a.current <= b.queue.length + !!b.current ? a : b);
    return new Promise(resolve => {
      const waiting = slot.current || slot.next || slot.queue.length;
      slot.queue.push({ folder: id, resolve, input, beforeScan: waiting ? beforeScan : null });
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
