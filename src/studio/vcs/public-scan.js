'use strict';
// What a public repository must not receive: personal details and a way into the author's network. One set of rules for
// the public push check (studio-catalog.js scanPublicPush) and for the manual scripts/privacy-check.js.
//   - e-mail addresses (the caller says which ones are fine: the agents' co-author and noreply addresses and the like)
//   - Windows, macOS and Linux user-profile paths, unless the account name says nothing about the person (USER, Public, %USERNAME% ...)
//   - IP addresses: LAN, Tailscale/CGNAT and public IPv4, global and unique-local IPv6 (Tailscale's fd7a range among them).
//     Fine: loopback, this-network, masks, multicast, link-local, the documentation and benchmark ranges, public DNS.
//   - DDNS and remote-access host names: a NAS or router reached from outside, a tailnet name, a tunnel
//   - the project's own forbidden words (case-insensitive), for what no pattern can know: a home domain, a mail id, a PC name
// Folder names in paths are not treated as personal by themselves; a project that disagrees lists them as forbidden words.
const net = require('node:net');

const GENERIC_ACCOUNTS = new Set(['user', 'public', 'default', 'default user', 'defaultuser0', 'all users', 'administrator',
  'admin', 'guest', 'username', 'yourname', 'your-name', 'name', 'you', 'me']);

const UNIX_ACCOUNTS = new Set([...GENERIC_ACCOUNTS, 'ubuntu', 'runner', 'node', 'root', 'docker', 'test',
  'alice', 'bob', 'example', 'shared']);

const DDNS_SUFFIXES = [
  'synology.me', 'myds.me', 'diskstation.me', 'i234.me', 'dscloud.me', 'dscloud.biz', 'dscloud.mobi', 'dsmynas.com',
  'dsmynas.net', 'dsmynas.org', 'familyds.com', 'familyds.net', 'familyds.org', 'quickconnect.to', 'myqnapcloud.com',
  'iptime.org', 'ipdisk.co.kr', 'asuscomm.com', 'tplinkdns.com', 'mynetgear.com', 'duckdns.org', 'ddns.net', 'no-ip.org',
  'no-ip.biz', 'no-ip.info', 'noip.me', 'hopto.org', 'zapto.org', 'sytes.net', 'servehttp.com', 'myftp.org', 'myftp.biz',
  'redirectme.net', 'dyndns.org', 'homeip.net', 'dynu.net', 'freeddns.org', 'mywire.org', 'ddnsfree.com', 'ts.net',
  'ngrok.io', 'ngrok.app', 'ngrok-free.app', 'trycloudflare.com', 'loca.lt'
];
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
const DDNS_RE = new RegExp(`(?<![\\w.-])((?:[a-z0-9-]+\\.)+)(${DDNS_SUFFIXES.map(escapeRe).join('|')})(?![\\w-])`, 'gi');
const PLACEHOLDER_LABEL = /^(example|sample|demo|your[\w-]*|my-?nas|nas-?name|name|host(name)?|sub(domain)?|www|x+)$/i;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const FILE_NAME_TLD = /\.(png|jpe?g|gif|svg|webp|ico|bmp|avif)$/i; // icon@2x.png is a file name
// Addresses that belong to no person: service senders, git@host remotes, GitHub's noreply form, local and reserved domains.
function isServiceMail(address) {
  const m = String(address || '');
  return /^(no-?reply|do-?not-?reply|git)@/i.test(m)
    || /@(users\.noreply\.github\.com|localhost|local)$/i.test(m)
    || /@(?:[\w-]+\.)*example\.(com|org|net)$/i.test(m)
    || /\.(example|invalid|test|localhost)$/i.test(m); // RFC 2606 names for documentation
}

const WIN_PROFILE_RE = /\b[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)([^\\/\s'"`<>|:*?]+)/gi; // X:\Users\<name>, doubled backslashes or slashes too
const BASH_PROFILE_RE = /(?<![\w.:])\/[a-z]\/Users\/([^\\/\s'"`<>|:*?]+)/gi;          // /c/Users/<name> (Git Bash)

const UNIX_PROFILE_RE = /(?<![\w.])(?<![A-Za-z]:)\/(?:home|Users)\/([^\\/\s'"`<>|:*?]+)(?=\/)/g;

const IPV4_RE = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\d|\.\d|[A-Za-z_])/g;
const USER_AGENT_BEFORE = /(?:Mozilla|AppleWebKit|Gecko|Chrome|Chromium|CriOS|Edg|EdgA|EdgiOS|Edge|Firefox|FxiOS|OPR|Opera|Safari|Version|Electron|YaBrowser|SamsungBrowser|Whale)\/$/i;
const PUBLIC_DNS = new Set(['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9', '149.112.112.112', '208.67.222.222', '208.67.220.220']);
const IPV6_RE = /(?<![\w:.])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?![\w:])/g;

// null = fine to publish
function ipv4Kind(text) {
  const parts = String(text).split('.');
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || (p.length > 1 && p[0] === '0'))) return null; // 09.12.10.30 is a time
  const [a, b, c] = parts.map(Number);
  if (parts.some(p => Number(p) > 255)) return null;
  if (a === 0 || a === 127 || a >= 224) return null;                         // this network, loopback, multicast, reserved and masks
  if (a === 169 && b === 254) return null;                                   // link-local
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return null; // documentation
  if (a === 198 && (b === 18 || b === 19)) return null;                      // benchmarking
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'LAN IP';
  if (a === 100 && b >= 64 && b <= 127) return 'Tailscale/CGNAT IP';
  return PUBLIC_DNS.has(parts.join('.')) ? null : 'public IP';
}

function ipv6Kind(text) {
  const s = String(text);
  if (net.isIP(s) !== 6) return null;
  const mapped = /^(?:0{0,4}:)+ffff:([a-f\d]{1,4}):([a-f\d]{1,4})$/i.exec(s);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return ipv4Kind([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  }
  const groups = s.split(':');
  const g0 = groups[0] ? parseInt(groups[0], 16) : 0, g1 = groups[1] ? parseInt(groups[1], 16) : 0;
  if ((g0 & 0xfe00) === 0xfc00) return 'IPv6 address';                       // unique local
  if ((g0 & 0xe000) === 0x2000 && !(g0 === 0x2001 && g1 === 0x0db8)) return 'IPv6 address'; // global unicast, documentation aside
  return null;
}

// text: one line (or a commit message). deny: forbidden words. mailOk(address) -> true for addresses that are fine.
function findPersonal(text, { deny = [], mailOk = () => false } = {}) {
  const s = String(text || '');
  const out = [];
  for (const m of s.matchAll(EMAIL_RE)) if (!FILE_NAME_TLD.test(m[0]) && !isServiceMail(m[0]) && !mailOk(m[0])) out.push({ type: 'email', value: m[0] });
  for (const re of [WIN_PROFILE_RE, BASH_PROFILE_RE, UNIX_PROFILE_RE]) {
    const generic = re === UNIX_PROFILE_RE ? UNIX_ACCOUNTS : GENERIC_ACCOUNTS;
    for (const m of s.matchAll(re)) {
      const account = m[1].replace(/[$.,;)\]}*+?]+$/, ''); // USER$ inside a regular expression is USER
      if (generic.has(account.toLowerCase()) || /^[%$\{\[]/.test(account)) continue;
      out.push({ type: 'user folder path', value: m[0] });
    }
  }
  for (const m of s.matchAll(IPV4_RE)) {
    if (m[0] && USER_AGENT_BEFORE.test(s.slice(Math.max(0, m.index - 20), m.index))) continue; // Chrome/131.0.0.0
    const kind = ipv4Kind(m[0]);
    if (kind) out.push({ type: kind, value: m[0] });
  }
  for (const m of s.matchAll(IPV6_RE)) {
    const kind = m[0].length > 2 && ipv6Kind(m[0]);
    if (kind) out.push({ type: kind, value: m[0] });
  }
  for (const m of s.matchAll(DDNS_RE)) {
    if (m[1].slice(0, -1).split('.').every(label => PLACEHOLDER_LABEL.test(label))) continue;
    out.push({ type: 'DDNS host', value: m[0] });
  }
  const low = s.toLowerCase();
  for (const raw of Array.isArray(deny) ? deny : []) {
    const w = String(raw || '').trim();
    if (w && low.includes(w.toLowerCase())) out.push({ type: 'forbidden word', value: w });
  }
  return out;
}

module.exports = { findPersonal, isServiceMail, ipv4Kind, ipv6Kind, GENERIC_ACCOUNTS, DDNS_SUFFIXES };
