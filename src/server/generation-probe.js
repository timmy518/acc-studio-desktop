'use strict';

const { Readable, Writable } = require('node:stream');

// Only the three static requests carry this capability. The two rejections
// must exercise the public handler before any window or session is opened.
const GENERATION_PROBE = Symbol('generation-probe');
const HANDLER_FAULT = Symbol('handler-fault');
const checks = [
  { url: '/', headers: { origin: 'https://example.invalid' }, status: 403 },
  { url: '/api/reload', headers: { 'x-agent-key': 'invalid' }, status: 403 },
  { url: '/', status: 200 },
  { url: '/chat-ui.js', status: 200 },
  { url: '/i18n.js', status: 200 },
];

function response() {
  const headers = new Map();
  const chunks = [];
  let size = 0, sentStatus;
  const res = new Writable({
    final(done) {
      if (!res.headersSent) res.writeHead(res.statusCode);
      done();
    },
    write(chunk, encoding, done) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) return done(new Error('Oversized response'));
      if (!res.headersSent) res.writeHead(res.statusCode);
      chunks.push(chunk);
      done();
    },
  });
  res.statusCode = 200;
  res.headersSent = false;
  res.getHeader = name => headers.get(name.toLowerCase());
  res.setHeader = (name, value) => {
    if (res.headersSent) throw new Error('Headers already sent');
    headers.set(name.toLowerCase(), value);
    return res;
  };
  res.writeHead = (code, reason, fields) => {
    if (res.headersSent) throw new Error('Headers already sent');
    for (const [name, value] of Object.entries((typeof reason === 'string' ? fields : reason) || {})) {
      res.setHeader(name, value);
    }
    sentStatus = res.statusCode = code;
    res.headersSent = true;
    return res;
  };
  return {
    res,
    valid() {
      const length = res.getHeader('Content-Length');
      return res.writableFinished && sentStatus === res.statusCode &&
        (length == null || String(length) === String(size));
    },
    body: () => Buffer.concat(chunks, size).toString('utf8'),
  };
}

function validResponse(check, res, body) {
  if (res.statusCode !== check.status) return false;
  if (check.status === 403) return true;
  const type = res.getHeader('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (check.url === '/') {
    return type === 'text/html' && /<[a-zA-Z][^<>]*\sdata-acc-build="[0-9a-f]{10}"(?=[\s/>])/.test(body());
  }
  if (type !== 'text/javascript' && type !== 'application/javascript') return false;
  const script = body().trimStart();
  return script.length > 0 && !script.startsWith('<');
}

async function probeGeneration(handleRequest) {
  const deadline = performance.now() + 1000;
  const timeout = Symbol('timeout');
  for (const check of checks) {
    const req = Object.assign(Readable.from([]), {
      method: 'GET', url: check.url, headers: { host: 'probe.invalid', ...check.headers },
    });
    if (check.status === 200) req[GENERATION_PROBE] = true;
    const { res, valid, body } = response();
    let timer;
    try {
      const finished = new Promise((resolve, reject) => {
        req.on('error', reject);
        res.on('error', reject);
        res.once('finish', resolve);
        res.once('close', () => { if (!res.writableFinished) reject(); });
      });
      // A handler can fail after end(), or return before the response ends.
      await Promise.race([
        Promise.all([finished, Promise.resolve().then(() => handleRequest(req, res))]),
        new Promise((_, reject) => {
          timer = setTimeout(reject, deadline - performance.now(), timeout);
        }),
      ]);
      if (!valid() || !validResponse(check, res, body)) throw new Error();
      if (performance.now() >= deadline) throw timeout;
    } catch (error) {
      // A handler error, status, header or body may contain private data.
      if (error === timeout) throw new Error('Generation probe timed out: GET ' + check.url);
      throw new Error('Generation probe failed: GET ' + check.url + ' (expected ' + check.status + ')');
    } finally {
      clearTimeout(timer);
      req.destroy();
      res.destroy();
    }
  }
  return true;
}

module.exports = { GENERATION_PROBE, HANDLER_FAULT, probeGeneration };
