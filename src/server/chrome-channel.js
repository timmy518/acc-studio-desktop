'use strict';
const { randomBytes } = require('node:crypto');

// A single pull channel for one connection. Hold commands in memory only.
// A lost response closes the connection instead of resending a click or input.
function createChannel({ hello, receive, disconnect, current }) {
  const connection = randomBytes(32).toString('base64url');
  let wait, timer, idle, closed = false;
  const queue = [];
  function deliver(result) {
    if (!wait) return;
    const done = wait;
    wait = null;
    clearTimeout(timer);
    done(result);
  }
  function flush() {
    if (wait && queue.length) deliver({ message: queue.shift() });
  }
  function reset() {
    clearTimeout(idle);
    idle = setTimeout(disconnect, 25000);
  }
  const socket = {
    get readyState() { return closed ? 3 : 1; },
    send(raw) {
      if (closed) return;
      const msg = JSON.parse(raw);
      // Don't dispatch a timed-out request even if the next poll arrives late.
      if (msg.type === 'cancel' && queue.some(x => x.id === msg.id)) {
        queue.splice(queue.findIndex(x => x.id === msg.id), 1);
        return;
      }
      if (queue.length >= 2) return disconnect();
      queue.push(msg);
      flush();
    },
    terminate() {
      closed = true;
      clearTimeout(idle);
      queue.length = 0;
      deliver({ closed: true });
    }
  };
  reset();
  return {
    socket, connection, hello: { connection, message: hello },
    request(op, message) {
      if (!current() || closed || op === 'close') {
        disconnect();
        return { closed: true };
      }
      if (op === 'reply') {
        receive(message);
        return { closed };
      }
      if (op !== 'poll' || wait) {
        disconnect();
        return { closed: true };
      }
      reset();
      return new Promise(resolve => {
        wait = resolve;
        timer = setTimeout(() => deliver({}), 10000);
        flush();
      });
    }
  };
}

module.exports = { createChannel };
