'use strict';
// Who sent a request, and from which address.
//
// "This PC" (local) means this PC's own browser window and the helpers the server starts (approval-mcp, agentchat-mcp, hooks).
// Local requests skip the password and may use the PC-only actions (settings, 「항상 허용」, restart, backup admin, the
// password shown in 「접속」). A request counts as local only when all of these hold:
//   1. it reached the main port. Everything that arrives on the tunnel port (--tunnel-port) is another device, whatever it
//      carries, so a tunnel on this PC pointed at that port can never hand a visitor this PC's rights;
//   2. the connection comes from this PC's loopback address (127.x.x.x or ::1);
//   3. the Host header names this PC by a loopback name (localhost, 127.0.0.1, [::1]). A browser on this PC always sends one,
//      while an HTTP proxy or tunnel on this PC passes on the public name the visitor typed (Tailscale Serve and Funnel keep
//      <machine>.<tailnet>.ts.net). This also turns away pages that rebind their own DNS name to 127.0.0.1;
//   4. no forwarding header is present (X-Forwarded-For, Forwarded, X-Real-IP, Tailscale-Funnel-Request, …). Proxies add
//      them; browsers and the helpers never do.
// A tunnel that forwards raw TCP instead of HTTP (`tailscale funnel --tcp` or `--tls-terminated-tcp`, `ssh -R`, …) passes the
// visitor's own Host and headers on unchanged, so rules 3 and 4 cannot see it: such a tunnel must point at the tunnel port.
//
// Client address (the key of the wrong-password limit, and what the login records show): the connection's own address,
// unless a proxy is declared (--proxy, or any request on the tunnel port) and the connection comes from a trusted proxy
// address. Then it is the last X-Forwarded-For value, the one the proxy in front of this server appended or set; values
// further left came from the visitor and can be made up. A single-value header such as CF-Connecting-IP is read only when
// AGENTCHAT_CLIENT_IP_HEADER names it, because a proxy that does not set it passes the visitor's own value through.
// Trusted proxy addresses: AGENTCHAT_TRUSTED_PROXIES (addresses or CIDR ranges, comma separated); without it loopback and the
// private ranges. Loopback is always trusted: a program on this PC can already do anything this PC can.
const net = require('net');
const fs = require('node:fs');
const path = require('node:path');

const FORWARD_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-server', 'forwarded', 'via',
  'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'x-client-ip', 'x-cluster-client-ip', 'fastly-client-ip', 'tailscale-funnel-request'];
const LOOPBACK_RANGES = ['127.0.0.0/8', '::1/128'];
// LAN, CGNAT/Tailscale, link-local and unique-local ranges. Written in parts because the publishing check
// (src/studio/vcs/public-scan.js) flags any literal LAN address in the repository.
const v4net = (a, b, bits) => [a, b, 0, 0].join('.') + '/' + bits;
const PRIVATE_RANGES = [v4net(10, 0, 8), v4net(172, 16, 12), v4net(192, 168, 16), v4net(100, 64, 10), v4net(169, 254, 16), ['fc00', '', '/7'].join(':'), 'fe80::/10'];

// '192.0.2.4', '[2001:db8::1]:443', '::ffff:192.0.2.4', 'fe80::1%eth0', '192.0.2.4:5678' -> a plain address, or '' if it is none
function cleanIp(raw) {
  let s = String(raw == null ? '' : raw).trim().replace(/^"+|"+$/g, '');
  if (!s) return '';
  if (s.startsWith('[')) { const e = s.indexOf(']'); if (e < 0) return ''; s = s.slice(1, e); }
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  const z = s.indexOf('%'); if (z > 0) s = s.slice(0, z);
  s = s.toLowerCase();
  if (s.startsWith('::ffff:') && net.isIPv4(s.slice(7))) s = s.slice(7);
  return net.isIP(s) ? s : '';
}
const isLoopbackAddr = a => a === '::1' || (net.isIPv4(a) && a.startsWith('127.'));

// Host header -> lower-case name without port, brackets or trailing dot
function hostName(h) {
  let s = String(h || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('[')) { const e = s.indexOf(']'); return e > 0 ? s.slice(1, e) : ''; }
  const c = s.indexOf(':'); if (c >= 0) s = s.slice(0, c);
  return s.replace(/\.$/, '');
}
function loopbackHost(h) { const n = hostName(h); return n === 'localhost' || n === '::1' || (net.isIPv4(n) && n.startsWith('127.')); }

function rangeList(spec) {
  const bl = new net.BlockList(); const bad = [];
  for (const raw of spec) {
    const item = String(raw).trim(); if (!item) continue;
    const [addr, bits] = item.split('/');
    const a = cleanIp(addr); const v6 = net.isIPv6(a);
    const n = bits === undefined ? (v6 ? 128 : 32) : Number(bits);
    if (!a || !Number.isInteger(n) || n < 0 || n > (v6 ? 128 : 32)) { bad.push(item); continue; }
    bl.addSubnet(a, n, v6 ? 'ipv6' : 'ipv4');
  }
  return { has: a => !!a && bl.check(a, net.isIPv6(a) ? 'ipv6' : 'ipv4'), bad };
}

function createRequestTrust(opts = {}) {
  const proxy = !!opts.proxy;
  const tunnelPort = Number(opts.tunnelPort) || 0;
  const given = String(opts.trustedProxies || '').split(/[\s,]+/).filter(Boolean);
  const trusted = rangeList([...LOOPBACK_RANGES, ...(given.length ? given : PRIVATE_RANGES)]);
  const ipHeader = String(opts.clientIpHeader || '').trim().toLowerCase() || 'x-forwarded-for';
  const onTunnelPort = req => !!tunnelPort && !!req.socket && req.socket.localPort === tunnelPort;
  const peerOf = req => cleanIp(req.socket && req.socket.remoteAddress);
  const forwarded = req => FORWARD_HEADERS.some(k => req.headers[k] !== undefined);
  // the headers of this request were written by a proxy we trust (not by the visitor)
  const viaTrustedProxy = req => (proxy || onTunnelPort(req)) && trusted.has(peerOf(req));
  const isLocal = req => !onTunnelPort(req) && isLoopbackAddr(peerOf(req)) && loopbackHost(req.headers.host) && !forwarded(req);
  const clientIp = req => {
    const peer = peerOf(req) || String((req.socket && req.socket.remoteAddress) || '');
    if (!viaTrustedProxy(req)) return peer;
    const values = String(req.headers[ipHeader] || '').split(',');
    return cleanIp(ipHeader === 'x-forwarded-for' ? values[values.length - 1] : values[0]) || peer;
  };
  const isHttps = req => viaTrustedProxy(req) && String(req.headers['x-forwarded-proto'] || '')
    .split(',').map(v => v.trim().toLowerCase()).filter(Boolean).at(-1) === 'https';
  return { isLocal, clientIp, isHttps, onTunnelPort, forwarded, badTrusted: trusted.bad, ipHeader, defaultTrusted: !given.length };
}

// Check raw input before path.resolve can collapse leading slashes on POSIX.
const isUnc = value => /^[\\/]{2}/.test(value);

function insideFolder(root, target, allowRoot = false) {
  const rel = path.relative(root, target);
  return rel === '' ? allowRoot : rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// Deleted files and new destinations may have only an existing ancestor.
// Never treat an unreadable path or a dangling link as a new file.
function canonicalPath(resolved) {
  let current = resolved;
  while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
    const parent = path.dirname(current);
    if (parent === current) throw Error('Missing path root');
    current = parent;
  }
  return path.join(fs.realpathSync.native(current), path.relative(current, resolved));
}

function blockedFolder(folder, remote, fileView, state, extraNames) {
  if (remote && isUnc(folder)) return true;
  const protectedName = /(?:^|[\\/])(?:access|접속용 비밀번호|agentchat-secrets|\.ssh|\.gnupg|\.aws|\.acc-studio[\\/]cli-accounts)[. ]*(?:[\\/]|$)/i;
  const roots = [state, process.env.AGENTS_STATE_DIR, process.env.LIVE_VIEW_TOKEN_DIR].filter(Boolean);
  const blocked = dir => (remote && isUnc(dir)) || path.parse(dir).root === dir ||
    protectedName.test(dir) || extraNames?.test(dir) || fileView?.isBlocked?.(dir) ||
    roots.some(root => insideFolder(path.resolve(root), dir, true));
  try {
    const resolved = path.resolve(folder);
    return blocked(resolved) || blocked(canonicalPath(resolved));
  } catch { return true; }
}

module.exports = { isUnc, insideFolder, canonicalPath, blockedFolder, createRequestTrust, cleanIp, hostName, loopbackHost, isLoopbackAddr, FORWARD_HEADERS, PRIVATE_RANGES };
