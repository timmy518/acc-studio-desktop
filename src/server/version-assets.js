'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createStaticResponses } = require('./page-assets');

const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');

// These pages can be replaced independently of the chat generation.
// Check the backing file on every request, share only the I/O in flight
// and retain compressed variants for exactly one revision per filename.
function createVersionAssets(directory, port) {
  const bytes = new Map(), reading = new Map();
  const { sendAsset } = createStaticResponses({});
  async function load(name, type, retry = true) {
    const file = path.join(directory, name);
    const before = stamp(await fs.stat(file, { bigint: true }));
    const cached = bytes.get(name);
    if (cached && cached.stamp === before) return cached;
    const handle = await fs.open(file, 'r');
    try {
      const opened = stamp(await handle.stat({ bigint: true }));
      let body = await handle.readFile();
      const after = stamp(await handle.stat({ bigint: true }));
      if (opened !== after) {
        if (retry) return load(name, type, false);
        throw Error('The page changed while it was being read');
      }
      if (name === 'backup.html') {
        body = body.toString('utf8').replace('</head>', '<meta name="acc-port" content="' + port + '">\n</head>');
      }
      const asset = { stamp: after, body, type };
      bytes.set(name, asset);
      return asset;
    } finally { await handle.close(); }
  }
  return async function sendVersionAsset(req, res, name, type = 'text/html; charset=utf-8') {
    if (!reading.has(name)) {
      reading.set(name, load(name, type).finally(() => reading.delete(name)));
    }
    const asset = await reading.get(name);
    if (!res.destroyed) return sendAsset(req, res, asset, name.endsWith('.html'));
  };
}

module.exports = { createVersionAssets };
