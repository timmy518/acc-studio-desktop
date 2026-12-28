'use strict';

const fs = require('node:fs');

// One asynchronous metadata check for all subscribed windows. A silent or
// failed probe automatically returns clients to their ordinary polling loop.
// Keep file details local. In particular, an event never contains a log row.
function createJournalSignal(file, emit, { stat = fs.promises.stat, every = setInterval, cancel = clearInterval } = {}) {
  let timer, subscribers = 0, busy = false, last, generation = 0, quiet = 0;
  async function probe() {
    if (busy || !subscribers) return;
    const id = generation;
    busy = true;
    try {
      const st = await stat(file, { bigint: true });
      if (!subscribers || id !== generation) return;
      const changed = !last || last.ino !== st.ino || last.dev !== st.dev ||
        last.size !== st.size || last.mtimeNs !== st.mtimeNs || last.ctimeNs !== st.ctimeNs ||
        last.birthtimeNs !== st.birthtimeNs;
      last = st;
      if (changed || ++quiet >= 2) {
        quiet = 0;
        emit(changed);
      }
    } catch {
      last = undefined;
    } finally {
      busy = false;
    }
  }

  function subscribe() {
    if (++subscribers === 1) {
      last = undefined;
      quiet = 0;
      timer = every(probe, 1500);
      timer.unref?.();
    }
  }
  function unsubscribe() {
    if (subscribers && --subscribers === 0) {
      generation++;
      cancel(timer);
      timer = last = undefined;
    }
  }
  return { subscribe, unsubscribe };
}

module.exports = { createJournalSignal };
