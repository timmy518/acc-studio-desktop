'use strict';

// CDP uses NUL, the terminal provider uses LF. Both streams have already been
// decoded as UTF-8. Scan each incoming chunk once, even for large split frames.
function records(separator, consume) {
  let partial = '';
  return chunk => {
    let start = 0, end;
    while ((end = chunk.indexOf(separator, start)) !== -1) {
      const line = partial + chunk.slice(start, end);
      partial = '';
      start = end + 1;
      if (line) consume(line);
    }
    if (start < chunk.length) partial += chunk.slice(start);
  };
}

const BOUNDARY = 'acc-studio-frame-5b1e9c';
const HEADER = Buffer.from('--' + BOUNDARY + '\r\nContent-Type: image/jpeg\r\n\r\n');
const NEXT_PART = Buffer.from('\r\n' + HEADER);
const SLOW_BYTES = 512 * 1024;

// The following boundary lets the browser draw a still picture immediately.
// Decode into the final multipart packet once. The standalone JPEG route sees
// only the initialized image bytes, without the boundary or any padding.
function decodeFrame(data) {
  const storage = Buffer.allocUnsafe(Buffer.byteLength(data, 'base64') + NEXT_PART.length);
  const length = storage.write(data, 0, 'base64');
  NEXT_PART.copy(storage, length);
  return { jpeg: storage.subarray(0, length), packet: storage.subarray(0, length + NEXT_PART.length) };
}

// A stalled tab retains at most the latest packet. Use the same drain
// deadline as window events, including a blocked multipart header.
function waitForDrain(viewer) {
  viewer.blocked = true;
  viewer.deadline ??= setTimeout(() => abortStream(viewer), 60000).unref();
}

function abortStream(viewer) {
  viewer.close();
  try { viewer.res.destroy(); } catch { /* already closed */ }
}

function pushFrame(viewer, packet) {
  if (!viewer.authorized()) return;
  const res = viewer.res;
  if (viewer.blocked || res.writableLength > SLOW_BYTES) {
    viewer.pending = packet;
    waitForDrain(viewer);
    return;
  }
  viewer.pending = null;
  try {
    if (res.write(packet) === false && !res.destroyed && !res.writableEnded) waitForDrain(viewer);
  } catch { abortStream(viewer); }
}

function openStream(req, res, tab, options, disconnected) {
  res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=' + BOUNDARY, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
  const v = { res, pending: null, blocked: false, close: bye, authorized };
  function authorized() {
    if (req.aborted || res.writableEnded || res.destroyed || !tab.viewers.has(v)) { bye(); return false; }
    try { if (!options.authed || options.authed(req)) return true; } catch { /* revoked */ }
    bye();
    try { res.end(); } catch { abortStream(v); }
    return false;
  }
  function drain() {
    clearTimeout(v.deadline);
    v.deadline = null;
    v.blocked = false;
    if (v.pending) pushFrame(v, v.pending);
  }
  function bye() {
    if (!tab.viewers.delete(v)) return;
    clearInterval(v.ping);
    clearTimeout(v.deadline);
    v.deadline = null;
    v.pending = null;
    res.removeListener('drain', drain);
    req.removeListener('close', bye);
    res.removeListener('close', bye);
    res.removeListener('finish', bye);
    res.removeListener('error', bye);
    req.removeListener('aborted', bye);
    disconnected();
  }
  tab.viewers.add(v);
  res.on('drain', drain);
  req.on('close', bye);
  res.on('close', bye);
  res.on('finish', bye);
  res.on('error', bye);
  req.on('aborted', bye);
  try {
    if (res.write(HEADER) === false && tab.viewers.has(v)) waitForDrain(v);
  } catch { abortStream(v); return null; }
  if (!authorized()) return null;
  // A still page may go indefinitely without another frame.
  if (options.authed) v.ping = setInterval(authorized, 15000).unref();
  return v;
}

// Keep flushed batches in blocks. Trimming one block never flattens the
// entire scrollback, and a model reading again needs only the unread suffix.
class TerminalHistory {
  constructor(limit) {
    this.limit = limit;
    this.blocks = [];
    this.length = 0;
  }
  append(data) {
    const blocks = this.blocks;
    if (data.length >= this.limit) {
      blocks.length = 0;
      this.length = 0;
      // A tiny suffix of a huge command can otherwise pin its entire source string.
      const suffix = data.slice(-this.limit);
      data = data.length > 2 * this.limit ? Buffer.from(suffix, 'utf16le').toString('utf16le') : suffix;
    }
    const last = blocks.length - 1;
    if (last >= 0 && blocks[last].length + data.length <= Math.min(this.limit, 16384)) blocks[last] += data;
    else blocks.push(data);
    this.length += data.length;
    while (this.length - blocks[0].length >= this.limit) this.length -= blocks.shift().length;
  }
  read(pending, count = this.limit) {
    let remaining = Math.min(count, this.limit);
    if (remaining <= 0) return '';
    let text = pending.slice(-remaining);
    remaining -= text.length;
    for (let i = this.blocks.length - 1; i >= 0 && remaining > 0; i--) {
      const block = this.blocks[i];
      text = block.slice(-remaining) + text;
      remaining -= block.length;
    }
    // Offsets are UTF-16 code units. A cut may land between surrogate halves.
    const first = text.charCodeAt(0);
    return first >= 0xdc00 && first <= 0xdfff ? text.slice(1) : text;
  }
}

module.exports = { records, decodeFrame, pushFrame, openStream, TerminalHistory };
