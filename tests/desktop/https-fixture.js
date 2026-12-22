'use strict';
// Two HTTPS origins in front of the same isolated app. Same IP, different
// ports: sharing a cookie jar between these origins would leak a login.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { X509Certificate } = require('node:crypto');

async function remoteFixture(f) {
  const git = execFileSync('git', ['--exec-path'], { windowsHide: true, encoding: 'utf8' }).trim();
  const bundled = path.resolve(git, '../../../usr/bin/openssl.exe');
  const key = path.join(f.profile, 'test.key'), cert = path.join(f.profile, 'test.crt');
  execFileSync(fs.existsSync(bundled) ? bundled : 'openssl.exe',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert],
    { cwd: f.profile, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const tls = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.unlinkSync(key);
  const mode = path.join(f.profile, 'proxy-mode');
  const servers = [];
  const close = () => { for (const server of servers) { server.close(); server.closeAllConnections(); } };
  function forward(req, res) {
    const flag = fs.existsSync(mode) && fs.readFileSync(mode, 'utf8').trim();
    const primary = req.socket.localPort === servers[0].address().port;
    const central = typeof flag === 'string' && flag.startsWith('central-');
    const identity = {
      id: flag === 'central-other' && !primary ? '1702b833-f49c-49a2-937b-46bb2a36fe2e' : 'dd56e724-bf07-423d-bace-c778d32fa949',
      role: 'nas-coordinator', protocol: 1, standby: !primary && flag === 'central-standby'
    };
    if (central && flag !== 'central-healthy' && primary) { res.writeHead(503); res.end(); return; }
    if (central && req.url === '/api/central/identity') {
      if (req.headers.cookie || req.headers.authorization) { res.writeHead(400); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(identity)); return;
    }
    if (flag === 'down') { res.writeHead(503); res.end(); return; }
    if (flag === 'unrelated') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('Test service'); return; }
    if (flag === 'redirect' && req.url === '/login') { res.writeHead(302, { Location: '/elsewhere' }); res.end(); return; }
    if (flag === 'local' && req.url === '/api/meta') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ local: true, models: {}, settings: {}, running: [] }));
      return;
    }
    const headers = { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.10' };
    const upstream = http.request({ host: '127.0.0.1', port: f.port, path: req.url, method: req.method, headers }, reply => {
      if (central && req.url === '/api/meta' && reply.statusCode === 200) {
        const chunks = [];
        reply.on('data', chunk => chunks.push(chunk));
        reply.on('end', () => {
          const meta = JSON.parse(Buffer.concat(chunks).toString());
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ...meta, central: identity }));
        });
        return;
      }
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    res.once('close', () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  }
  try {
    for (let i = 0; i < 2; ++i) {
      const server = https.createServer(tls, forward);
      servers.push(server);
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
    }
    return { close, args: [...servers.map(s => String(s.address().port)), new X509Certificate(tls.cert).fingerprint256.replaceAll(':', '')] };
  } catch (e) { close(); throw e; }
}

module.exports = { remoteFixture };
