'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { GENERATION_PROBE, probeGeneration } = require('../src/server/generation-probe');

const html = '<html><body data-acc-build="123456abcd"></body></html>';

function answer(req, res) {
  if (!req[GENERATION_PROBE]) return res.writeHead(403).end('forbidden');
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
    res.write(html.slice(0, 30));
    return res.end(Buffer.from(html.slice(30)));
  }
  res.setHeader('content-type', req.url === '/i18n.js' ? 'application/javascript' : 'text/javascript; charset=utf-8');
  res.end(Buffer.from('void 0;'));
}

test('each invocation checks both public guards before the three internal GETs', async () => {
  assert.equal(typeof GENERATION_PROBE, 'symbol');
  const calls = [];
  const handle = (req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.socket?.remoteAddress, undefined);
    assert.equal(res.socket, undefined);
    calls.push([req.url, req[GENERATION_PROBE], req.headers.origin, req.headers['x-agent-key']]);
    assert.notEqual(req.headers.host, 'example.invalid');
    assert.ok(req.headers.host);
    setImmediate(() => answer(req, res));
  };
  await probeGeneration(handle);
  await probeGeneration(handle);
  const expected = [
    ['/', undefined, 'https://example.invalid', undefined],
    ['/api/reload', undefined, undefined, 'invalid'],
    ['/', true, undefined, undefined],
    ['/chat-ui.js', true, undefined, undefined],
    ['/i18n.js', true, undefined, undefined],
  ];
  assert.deepEqual(calls, [...expected, ...expected]);
});

function failsAt(index, respond, expected = /^Generation probe failed/) {
  let calls = 0;
  return assert.rejects(probeGeneration((req, res) => {
    if (calls++ === index) return respond(res);
    return answer(req, res);
  }), error => {
    assert.match(error.message, expected);
    assert.doesNotMatch(error.stack, /PRIVATE/);
    assert.equal(error.cause, undefined);
    assert.equal(calls, index + 1);
    return true;
  });
}

test('wrong status at any step stops the probe, including a blanket 200 or 403', async () => {
  for (let index = 0; index < 5; index++) {
    await failsAt(index, res => res.writeHead(index < 2 ? 200 : 403).end('PRIVATE'));
  }
  await failsAt(0, res => res.writeHead('PRIVATE').end());
  await failsAt(0, res => { res.end(); res.statusCode = 403; });
});

test('200 must have the requested type and real build marker or script bytes', async () => {
  const send = (type, body) => res => res.writeHead(200, { 'Content-Type': type }).end(body);
  for (const bad of ['PRIVATE', '{{ACC_BUILD}}', '123456789', 'abcdef12345', 'ABCDEF1234', '123456789g']) {
    await failsAt(2, send('text/html', html.replace('123456abcd', bad)));
  }
  await failsAt(2, send('text/plain', html));
  await failsAt(2, res => res.end(html));
  for (const index of [3, 4]) {
    await failsAt(index, send('text/html', html));
    await failsAt(index, send('text/javascript', html));
    await failsAt(index, send('text/javascript', ' \n\t'));
    await failsAt(index, send('text/javascript-private', 'PRIVATE'));
    await failsAt(index, res => res.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Length': 99 }).end('short'));
  }
});

test('handler and stream failures stay private even after an apparently valid response', async () => {
  await failsAt(0, () => { throw new Error('PRIVATE'); });
  await failsAt(1, async res => {
    res.writeHead(403).end();
    await new Promise(resolve => setImmediate(resolve));
    throw new Error('PRIVATE');
  });
  await failsAt(2, res => res.destroy(new Error('PRIVATE')));
  await failsAt(3, res => res.destroy());
});

test('both a missing end and a hung handler are bounded', { timeout: 4000 }, async () => {
  await Promise.all([
    failsAt(0, res => res.writeHead(403), /timed out/),
    failsAt(1, res => {
      res.writeHead(403).end();
      return new Promise(() => {});
    }, /timed out/),
  ]);
});
