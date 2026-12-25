'use strict';
/* The side pane's file reader: what a 「파일」 tab of web/side-pane.js shows.

   GET /api/file?conv=<conversation or session id>&path=<file>[&cwd=<folder the path is relative to>][&reveal=1]
     JSON only (the browser never gets a file body it could run as a page):
       { ok:true, kind:'text',   path, name, size, mtime, text, truncated, shown, encoding, bom, eol }
       { ok:true, kind:'image',  path, name, size, mtime, mime, src }        src: the /api/file/raw address of the picture
       { ok:true, kind:'binary', path, name, size, mtime }                   not text: size and type only, no content
       { ok:false, error, code }   code: bad | missing | folder | outside | blocked | secret (+ canReveal) | cross-site
   GET /api/file/raw?conv=…&path=…[&reveal=1]
     the bytes of a picture (png, jpg, gif, webp, svg) for an <img>, with nosniff and a sandboxing CSP, so an svg opened
     by itself in a tab runs nothing.

   What may be read (judged on the real path: links, "..", letter case and 8.3 names resolved by realpath):
     - files under the conversation's working folders (the folders of its turns) and under every registered project folder;
     - files the conversation's turn records name (turn-files.jsonl and the work versions' changed files), wherever they are.
   What is never read: the folders and files live-view.js passes as `never` (the sign-in password folder, the state folder with
   its secrets and sign-in records, the vault and master key). There is no folder listing.
   Secret names (the same rule as the work record and file journal: src/versions/version-inputs.js `sensitive`, and
   src/versions/file-journal.js `secretDir` and `privateFile`: .env, keys, tokens, credentials, password files …) are refused,
   except to a window opened on this PC that asks again with reveal=1 after the user confirmed.
   Signing in is checked by live-view.js before it hands a request here. */
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('./i18n');
const { sensitive } = require('../versions/version-inputs');
const { secretDir, privateFile } = require('../versions/file-journal');

const MAX_TEXT = 2 * 1024 * 1024;   // a longer text file is shown up to here
const MAX_IMAGE = 10 * 1024 * 1024; // a larger picture is not sent
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const WIN = process.platform === 'win32';
const same = p => (WIN ? p.toLowerCase() : p);
function inside(dir, p) {
  const r = path.relative(dir, p);
  return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
}
// Never probe an untrusted network share, even to decide whether a file exists.
function isUnc(p) {
  return /^[\\/]{2}/.test(p) || /^file:[\\/]{2}[^\\/]/i.test(p);
}
function uncRoot(p) {
  if (/^file:/i.test(p)) {
    try { p = require('node:url').fileURLToPath(p); } catch { return null; }
  }
  const m = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(p);
  if (!m || /^[?.]$/.test(m[1]) || /^\.\.?$/.test(m[2])) return null;
  return same(m[1] + '/' + m[2]);
}
function realOf(p) { try { return fs.realpathSync.native(p); } catch { return null; } }

// a secret by its name: any part of the path, or the file name itself
function secretName(p) {
  const parts = path.resolve(String(p || '')).split(/[\\/]+/).filter(Boolean);
  const base = parts[parts.length - 1] || '';
  return parts.some(x => sensitive(x) || secretDir.test(x)) || privateFile.test(base);
}

// the text of a file's first bytes, or null when it is not text
function decodeText(buf, cut) {
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    const le = buf[0] === 0xff;
    let body = buf.subarray(2);
    if (body.length % 2) body = body.subarray(0, body.length - 1);
    try { return { text: new TextDecoder(le ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(body), encoding: le ? 'UTF-16LE' : 'UTF-16BE', bom: true }; } catch { return null; }
  }
  if (buf.subarray(0, 8000).includes(0)) return null;
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  let body = bom ? buf.subarray(3) : buf;
  if (cut) { // the cut may fall inside a character: step back to its first byte
    let i = body.length - 1, back = 0;
    while (i >= 0 && back < 3 && (body[i] & 0xc0) === 0x80) { i--; back++; }
    if (i >= 0 && body[i] >= 0xc0) body = body.subarray(0, i);
  }
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), encoding: 'UTF-8', bom }; } catch { /* not UTF-8 */ }
  if (bom) return null;
  try { // Korean Windows files saved in the old code page
    const text = new TextDecoder('euc-kr', { fatal: true }).decode(cut ? body.subarray(0, Math.max(0, body.length - 1)) : body);
    if (/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text.slice(0, 8000))) return null;
    return { text, encoding: 'EUC-KR', bom: false };
  } catch { return null; }
}
function eolOf(text) {
  const s = text.slice(0, 200000), crlf = (s.match(/\r\n/g) || []).length, lf = (s.match(/\n/g) || []).length - crlf;
  return crlf && lf ? 'mixed' : crlf ? 'CRLF' : lf ? 'LF' : '';
}

/* o.isLocal(req): a window opened on this PC (src/server/request-trust.js)
   o.scope(conv): { folders: [absolute folders], files: [absolute files] } the conversation may read
   o.never(): absolute folders and files that are never read
   o.maxText, o.maxImage: limits (tests make them small) */
function createFileView(o) {
  const maxText = o.maxText || MAX_TEXT, maxImage = o.maxImage || MAX_IMAGE;
  const send = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(obj));
  };
  const fail = (code, key, error, extra) => ({ status: code, body: { ok: false, code: key, error, ...(extra || {}) } });

  function isNever(p, real) {
    const abs = path.resolve(String(p));
    // Standalone routes check the original and canonical paths separately.
    // Compare UNC names lexically unless locate already verified the share.
    const lexicalOnly = real === undefined && (isUnc(p) || isUnc(abs));
    real ||= lexicalOnly ? abs : realOf(abs) || abs;
    return (o.never() || []).filter(Boolean).some(entry => {
      const dir = path.resolve(String(entry));
      if (inside(dir, abs) || inside(dir, real)) return true;
      if (lexicalOnly || (isUnc(dir) && uncRoot(dir) !== uncRoot(abs))) return false;
      const resolved = realOf(dir);
      return !!resolved && inside(resolved, real);
    });
  }

  // where a request points, and whether it may be read
  function locate({ conv, file, cwd, reveal, local }) {
    file = String(file || '').trim();
    if (!file || file.length > 4096 || file.includes('\0')) return fail(400, 'bad', T('파일 경로가 없거나 잘못되었습니다.'));
    const scope = o.scope(String(conv || '')) || {};
    const folders = (scope.folders || []).filter(Boolean).map(f => path.resolve(String(f)));
    const shares = new Set(folders.filter(isUnc).map(uncRoot).filter(Boolean));
    const permitted = p => !isUnc(p) || shares.has(uncRoot(p));
    const outside = p => fail(403, 'outside', T('이 대화의 작업 폴더, 등록된 프로젝트 폴더, 턴 기록에 나온 파일만 열 수 있습니다.'), { path: p });
    if (!permitted(file)) return outside(file);
    if (/^file:/i.test(file)) { try { file = require('node:url').fileURLToPath(file); } catch { return fail(400, 'bad', T('파일 경로가 없거나 잘못되었습니다.')); } }
    if (!permitted(file)) return outside(file);
    const realFolders = folders.filter(permitted).map(realOf).filter(Boolean);
    const realFiles = new Set((scope.files || []).filter(Boolean).map(f => path.resolve(String(f))).filter(permitted).map(realOf).filter(Boolean).map(same));
    const allowed = real => realFolders.some(d => inside(d, real)) || realFiles.has(same(real));
    const bases = path.isAbsolute(file) ? [''] : [cwd, ...folders].filter(Boolean).map(String).filter(permitted);
    let seen = !path.isAbsolute(file) && cwd && !permitted(cwd) ? file : null;
    for (const base of bases) {
      const abs = base ? path.resolve(base, file) : path.resolve(file);
      if (!permitted(abs)) return outside(abs);
      const real = realOf(abs);
      if (!real) continue;
      if (isNever(abs, real)) return fail(403, 'blocked', T('이 파일은 열 수 없습니다(서버의 비밀번호·상태 폴더).'));
      if (!allowed(real)) { seen = seen || abs; continue; }
      let st;
      try { st = fs.statSync(real); } catch { continue; }
      if (st.isDirectory()) return fail(400, 'folder', T('폴더는 열 수 없습니다. 파일을 골라 주세요.'));
      if (!st.isFile()) return fail(400, 'bad', T('보통 파일이 아니라 열 수 없습니다.'));
      const name = path.basename(abs);
      if (secretName(abs) || secretName(real)) {
        if (!(reveal && local)) return fail(403, 'secret', local ? T('비밀값이 들어 있을 수 있는 파일입니다. 확인한 뒤에 엽니다.') : T('비밀값이 들어 있을 수 있는 파일은 이 PC에서 연 창에서만 볼 수 있습니다.'), { secret: true, canReveal: !!local, path: abs, name, size: st.size });
      }
      return { status: 200, abs, real, st, name };
    }
    if (seen) return outside(seen);
    return fail(404, 'missing', T('파일을 찾을 수 없습니다.'));
  }

  function read(req, url) {
    const q = url.searchParams;
    return locate({ conv: q.get('conv'), file: q.get('path'), cwd: q.get('cwd'), reveal: q.get('reveal') === '1', local: !!o.isLocal(req) });
  }

  function info(req, res, url) {
    const at = read(req, url);
    if (at.status !== 200) return send(res, at.status, at.body);
    const { abs, real, st, name } = at;
    const base = { ok: true, path: abs, name, size: st.size, mtime: st.mtime.toISOString() };
    const mime = IMAGES[path.extname(name).toLowerCase()];
    if (mime) {
      if (st.size > maxImage) return send(res, 200, { ...base, kind: 'image', mime, tooBig: true, limit: maxImage });
      const p = new URLSearchParams({ conv: url.searchParams.get('conv') || '', path: abs });
      if (url.searchParams.get('reveal') === '1') p.set('reveal', '1');
      return send(res, 200, { ...base, kind: 'image', mime, src: '/api/file/raw?' + p + '&v=' + Math.round(st.mtimeMs) });
    }
    const want = Math.min(st.size, maxText);
    const buf = Buffer.alloc(want);
    let got = 0;
    try { const fd = fs.openSync(real, 'r'); try { while (got < want) { const n = fs.readSync(fd, buf, got, want - got, got); if (!n) break; got += n; } } finally { fs.closeSync(fd); } }
    catch { return send(res, 500, { ok: false, code: 'bad', error: T('파일을 읽지 못했습니다.') }); }
    const truncated = st.size > got;
    const dec = decodeText(buf.subarray(0, got), truncated);
    if (!dec) return send(res, 200, { ...base, kind: 'binary' });
    return send(res, 200, { ...base, kind: 'text', text: dec.text, truncated, shown: got, limit: maxText, encoding: dec.encoding, bom: dec.bom, eol: eolOf(dec.text) });
  }

  function raw(req, res, url) {
    const at = read(req, url);
    if (at.status !== 200) return send(res, at.status, at.body);
    const mime = IMAGES[path.extname(at.name).toLowerCase()];
    if (!mime) return send(res, 415, { ok: false, code: 'bad', error: T('그림 파일만 이 주소로 보냅니다.') });
    if (at.st.size > maxImage) return send(res, 413, { ok: false, code: 'bad', error: T('그림 파일이 너무 큽니다.') });
    let body;
    try { body = fs.readFileSync(at.real); } catch { return send(res, 500, { ok: false, code: 'bad', error: T('파일을 읽지 못했습니다.') }); }
    res.writeHead(200, {
      'Content-Type': mime, 'Content-Length': body.length, 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin'
    });
    res.end(body);
  }

  // live-view.js calls this for /api/file and /api/file/raw after the sign-in check; true when the request was answered
  function handle(req, res, url) {
    if (url.pathname !== '/api/file' && url.pathname !== '/api/file/raw') return false;
    if (req.method !== 'GET') { send(res, 405, { ok: false, code: 'bad', error: T('GET만 받습니다') }); return true; }
    // another site's page may not make this browser fetch files (browsers that send Fetch Metadata say where a request comes from)
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site === 'cross-site' || site === 'same-site') { send(res, 403, { ok: false, code: 'cross-site', error: T('다른 사이트에서 온 요청은 받지 않습니다.') }); return true; }
    if (url.pathname === '/api/file') info(req, res, url); else raw(req, res, url);
    return true;
  }

  return { handle, locate, isNever, isBlocked: isNever, secretName };
}

module.exports = { createFileView, secretName, decodeText, MAX_TEXT, MAX_IMAGE };
