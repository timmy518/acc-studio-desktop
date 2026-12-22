'use strict';
// The coordinator periodically commits the running transcript. Keep only the
// uncommitted tail on disk, including while the server is unreachable. Replaying
// a stream packet never launches a model or executes an agent tool.
const fs = require('node:fs');
const path = require('node:path');

function workerStream(dir, call) {
  const name = i => path.join(dir, i + '.json');
  const pending = () => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter(x => /^[1-9]\d*\.json$/.test(x)).map(x => +x.slice(0, -5)).sort((a, b) => a - b);
  let lines = [], seq = 0, timer, chain = Promise.resolve(), failed;
  let oldest = 1;
  async function send(i) {
    let cursor = i;
    while (cursor <= i) {
      if (cursor < oldest) return;
      const body = JSON.parse(fs.readFileSync(name(cursor), 'utf8'));
      const result = await call('stream', body);
      if (Number.isSafeInteger(result.replayFrom)) {
        if (result.replayFrom >= cursor || result.replayFrom < oldest) throw Error('Missing progress records');
        cursor = result.replayFrom;
        continue;
      }
      if (!result.ok) throw Error('Progress not accepted');
      const through = Math.min(cursor, result.saved || 0);
      while (oldest <= through) {
        fs.rmSync(name(oldest), { force: true });
        oldest++;
      }
      cursor++;
    }
  }
  // Seal the last checkpoint before publication. If the coordinator restarted
  // between the last progress response and this call, replay the missing tail.
  async function seal() {
    if (!seq) return;
    for (;;) {
      const result = await call('stream', { seq, seal: true, lines: [] });
      if (result.ok && result.saved >= seq) return;
      if (!Number.isSafeInteger(result.replayFrom) || result.replayFrom < oldest || result.replayFrom > seq)
        throw Error('Could not confirm the last progress record');
      for (let i = result.replayFrom; i <= seq; i++) await send(i);
    }
  }
  async function replay() {
    const files = pending();
    if (files.length) oldest = files[0];
    for (const i of files) { await send(i); seq = i; }
    await seal();
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (lines.length && !failed) {
      const i = ++seq;
      try {
        fs.mkdirSync(dir, { mode: 0o700, recursive: true });
        fs.writeFileSync(name(i) + '.tmp', JSON.stringify({ seq: i, lines }), { mode: 0o600, flush: true });
        fs.renameSync(name(i) + '.tmp', name(i));
        chain = chain.then(() => failed ? undefined : send(i)).catch(e => { failed = e; });
      } catch (e) { failed = e; }
    }
    lines = [];
    return chain;
  }
  function emitLine(line) {
    if (failed) return;
    lines.push(String(line));
    if (lines.length >= 12) flush();
    else timer ||= setTimeout(flush, 150);
  }
  return { flush, emitLine, replay, done: async () => { await flush(); if (failed) throw failed; await seal(); } };
}

module.exports = { workerStream };
