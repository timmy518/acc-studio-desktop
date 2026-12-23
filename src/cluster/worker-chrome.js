'use strict';

// Only the user-selected extension on this PC connects here. The worker's
// existing authenticated NAS client makes every network request. Neither
// the cluster credential nor the transport key is shared with Chrome.
const { randomBytes } = require('node:crypto');
const { extensionListener, site } = require('../server/chrome-tab');

async function startChromeBridge({ api, workerId }) {
  const key = randomBytes(32).toString('base64url');
  const server = extensionListener(() => true);
  server.on('connection', ws => {
    let connection = '', pending = '', accepting = false, alive = true;
    const deadline = setTimeout(() => ws.terminate(), 9500);
    const heartbeat = setInterval(() => {
      if (!alive || ws.readyState !== 1) return ws.terminate();
      alive = false;
      ws.ping();
    }, 20000);
    const send = (op, message) => api('/api/cluster/chrome', { workerId, key, connection, op, message });
    ws.on('pong', () => { alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      if (connection) send('close').catch(() => {});
    });
    async function poll() {
      while (ws.readyState === 1) {
        const { message, closed } = await send('poll');
        if (closed || ws.readyState !== 1) return ws.terminate();
        if (!message) continue;
        if (message.type === 'cancel') {
          if (message.id !== pending) continue;
          pending = '';
        } else {
          if (pending || !['chrome_read', 'chrome_fill', 'chrome_click'].includes(message.type) ||
              !message.id || !(message.until > Date.now())) return ws.terminate();
          pending = message.id;
        }
        ws.send(JSON.stringify(message));
      }
    }
    ws.on('message', async (raw, binary) => {
      try {
        if (binary) return ws.terminate();
        const msg = JSON.parse(raw.toString());
        if (!connection) {
          if (accepting || msg?.type !== 'hello' || !site(msg.origin) || typeof msg.token !== 'string' ||
              !/^[A-Za-z0-9_-]{43}$/.test(msg.token)) return ws.terminate();
          accepting = true;
          const reply = await send('hello', { token: msg.token, origin: msg.origin,
            permissions: msg.permissions === 'acc-v1' ? 'acc-v1' : undefined });
          if (!reply.connection || reply.message?.type !== 'paired') return ws.terminate();
          connection = reply.connection;
          if (ws.readyState !== 1) return await send('close');
          clearTimeout(deadline);
          ws.send(JSON.stringify(reply.message));
          return await poll();
        }
        if (!pending || msg?.id !== pending || !['result', 'error'].includes(msg.type)) return ws.terminate();
        pending = '';
        const result = await send('reply', msg);
        if (result.closed) ws.terminate();
      } catch { ws.terminate(); } // A failed poll or reply must never replay an action.
    });
  });
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  return {
    registration: { port: server.address().port, key },
    close() { for (const ws of server.clients) ws.terminate(); server.close(); }
  };
}

module.exports = { startChromeBridge };
