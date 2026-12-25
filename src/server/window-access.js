'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const loginAuth = require('../auth/login-auth');
const tokenFiles = require('./token-files');
const i18n = require('./i18n');
const { T } = i18n;

function safeEq(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }

function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (err) {
    if (err.code !== 'EEXIST') try { fs.unlinkSync(temp); } catch { /* no temporary file */ }
    throw err;
  }
}

// Keep credentials, sessions and rate limits private to this instance. The server applies the
// origin check before dispatching guests and the request header check before account changes.
function createWindowAccess({ APP_ROOT, STATE_DIR, LAN, TRUST_PROXY, TUNNEL_PORT, reqTrust, themeVars, json, readBody }) {
  const { isLocal: isLoopback, clientIp, isHttps } = reqTrust;
  // The password other devices type lives in its own folder next to this script: <program folder>\access\password.txt (first line),
  // with README.txt beside it; LIVE_VIEW_TOKEN_DIR names another folder. Until 1.3.0 the folder and files had Korean names
  // (접속용 비밀번호\비밀번호.txt, 읽어주세요.txt): src/server/token-files.js moves them on the first start and keeps the password.
  // In NAS / hash mode (`LIVE_VIEW_AUTH_MODE=hash` or `login-auth.json` present), ONLY an irreversible scrypt hash is stored.
  const TOKEN_DIR = process.env.LIVE_VIEW_TOKEN_DIR || path.join(APP_ROOT, tokenFiles.DIR);
  const TOKEN_PLACE = tokenFiles.settle(TOKEN_DIR);
  for (const note of TOKEN_PLACE.notes) console.log('접속 비밀번호 파일: ' + note);
  const TOKEN_FILE = TOKEN_PLACE.file; // password.txt; the old file only when password.txt could not be written
  const OLD_TOKEN_FILE = path.join(STATE_DIR, 'webchat-token.txt'); // where it used to be; moved on first start
  const HASH_AUTH = process.env.LIVE_VIEW_AUTH_MODE === 'hash' || loginAuth.authStatus(STATE_DIR).hasPassword;
  function writeTokenReadme() {
    try { fs.writeFileSync(TOKEN_PLACE.readme, tokenFiles.README_TEXT); } catch (e) { /* ignore */ }
  }
  // Pin an explicit environment password until this instance rotates it.
  let useStartupToken = !!process.env.LIVE_VIEW_TOKEN?.trim();
  function loadToken() {
    if (HASH_AUTH) return '';
    if (useStartupToken) return process.env.LIVE_VIEW_TOKEN.trim();
    try { const t = fs.readFileSync(TOKEN_FILE, 'utf8').split(/\r?\n/)[0].trim(); if (t) { if (!fs.existsSync(TOKEN_PLACE.readme)) writeTokenReadme(); return t; } } catch (e) { /* none yet */ }
    let t = '';
    try { t = fs.readFileSync(OLD_TOKEN_FILE, 'utf8').split(/\r?\n/)[0].trim(); } catch (e) { /* no old file */ } // keep the password devices already know
    if (!t) t = crypto.randomBytes(9).toString('base64url');
    try { writePrivate(TOKEN_FILE, t + '\r\n'); writeTokenReadme(); if (fs.existsSync(OLD_TOKEN_FILE)) fs.unlinkSync(OLD_TOKEN_FILE); } catch (e) { /* memory only */ }
    return t;
  }
  let TOKEN = loadToken();
  let tokenMtime = 0;
  let authHashMtime = HASH_AUTH ? loginAuth.authMtime(STATE_DIR) : 0;
  function syncAuthHash() {
    if (!HASH_AUTH) return;
    const m = loginAuth.authMtime(STATE_DIR);
    if (m && m !== authHashMtime) {
      authHashMtime = m;
      revokeAll();
      loginLimit.reset();
      console.log('접속 비밀번호 해시가 갱신되어 다시 읽었습니다(모든 기기 로그아웃 · 잠금 해제)');
    }
  }
  function currentToken() { // the file may be edited by hand: pick that up without a restart (and sign every device out)
    if (HASH_AUTH) return '';
    if (useStartupToken) return TOKEN;
    try {
      const st = fs.statSync(TOKEN_FILE);
      if (st.mtimeMs !== tokenMtime) {
        const t = fs.readFileSync(TOKEN_FILE, 'utf8').split(/\r?\n/)[0].trim();
        tokenMtime = st.mtimeMs;
        if (t && t !== TOKEN) {
          TOKEN = t;
          revokeAll();
          console.log('접속 비밀번호 파일이 바뀌어 다시 읽었습니다(모든 기기 로그아웃)');
        }
      }
    } catch { /* keep the current one */ }
    return TOKEN;
  }
  function verifyLoginPassword(candidate) {
    if (HASH_AUTH) {
      syncAuthHash();
      return loginAuth.verifyPassword(STATE_DIR, candidate);
    }
    return safeEq(String(candidate || '').trim(), currentToken());
  }

  function cookies(req) {
    const m = Object.create(null);
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      try { m[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
      catch { continue; }
    }
    return m;
  }
  // Logins issue a random session id (the password itself never travels in the cookie); ids live 30 days and can be revoked by rotating the password.
  const AUTH_FILE = path.join(STATE_DIR, 'webchat-logins.json');
  let logins = {}; try { logins = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) || {}; } catch (e) { /* none */ }
  function saveLogins() {
    try { writePrivate(AUTH_FILE, JSON.stringify(logins, null, 1)); } catch { /* memory only */ }
  }
  const revokeListeners = new Set();
  function onAuthRevoke(fn) {
    revokeListeners.add(fn);
    return () => revokeListeners.delete(fn);
  }
  function notifyRevoked() {
    for (const fn of revokeListeners) {
      try { fn(); } catch { /* a broken listener must not interrupt revocation */ }
    }
  }
  function revokeAll(keep) {
    logins = keep && Object.hasOwn(logins, keep) ? { [keep]: logins[keep] } : {};
    saveLogins();
    notifyRevoked();
  }
  const LOGIN_TTL = 30 * 86400000;
  function loginOk(sid) { const s = sid && Object.hasOwn(logins, sid) && logins[sid]; if (!s) return false; const created = Date.parse(s.created); if (!Number.isFinite(created) || Date.now() - created > LOGIN_TTL) { delete logins[sid]; saveLogins(); return false; } const now = Date.now(); if (!s.lastMs || now - s.lastMs > 600000) { s.lastMs = now; s.last = new Date(now).toISOString(); saveLogins(); } return true; }
  // Only a session id from /api/login opens the door. (A cookie holding the password itself was accepted too until 1.3.0; it was
  // checked on every request without counting failures, so it let anyone guess the password with no limit.)
  const authed = req => { if (HASH_AUTH) syncAuthHash(); if (isLoopback(req)) return true; const c = cookies(req).agentchat || ''; return !!c && loginOk(c); };
  // Wrong-password limits (src/server/login-limit.js): 10 per address (IPv6 per /64) in 15 minutes lock that address for 15 minutes;
  // AGENTCHAT_LOGIN_GLOBAL_LIMIT (default 30, 0 = off) failures from all addresses together lock every password try for 15 minutes.
  const LOGIN_GLOBAL_LIMIT = (() => { const v = process.env.AGENTCHAT_LOGIN_GLOBAL_LIMIT; const n = v === undefined || v === '' ? 30 : Number(v); return Number.isInteger(n) && n >= 0 ? n : 30; })();
  const loginLimit = require('./login-limit').createLoginLimiter({ globalMax: LOGIN_GLOBAL_LIMIT });
  const tooMany = (res, gate) => { res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'too many attempts', scope: gate.scope })); };
  const failNote = f => (f.until ? ' → 15분 잠금' : '') + (f.all ? ` · 모든 주소를 합쳐 15분 안에 ${LOGIN_GLOBAL_LIMIT}회 틀려 15분 동안 다른 기기의 로그인을 모두 막습니다` : '');
  function rotateToken() {
    if (HASH_AUTH) throw Error('단방향 해시 모드에서는 비밀번호 변경 또는 set-password를 사용하세요');
    // Only publish the replacement after its atomic rename succeeds.
    const token = crypto.randomBytes(12).toString('base64url');
    writePrivate(TOKEN_FILE, token + '\r\n');
    useStartupToken = false;
    TOKEN = token;
    tokenMtime = 0;
    writeTokenReadme();
    revokeAll();
    return TOKEN;
  }

  const lpEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const lpH = (s, ...v) => i18n.fill(lpEsc(T(s)), v); // translated text for HTML; values go in as they are
  const lpJs = s => JSON.stringify(T(s)); // translated text as a script string
  // Where the password file is, for the sign-in screen: relative to the program folder, or its last folders only (the screen is
  // seen before signing in, so it never shows the whole path with the user name).
  const tokenHint = () => {
    const rel = path.relative(APP_ROOT, TOKEN_FILE);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return lpH('비밀번호: 프로그램 폴더의 {0} 첫 줄', `<code>${lpEsc(rel)}</code>`);
    return lpH('비밀번호: 서버 PC의 {0} 첫 줄', `<code>${lpEsc(['…', ...TOKEN_FILE.split(/[\\/]/).slice(-3)].join(path.sep))}</code>`);
  };
  const loginPage = () => `<!doctype html><html lang="${i18n.current()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${lpH('ACC Studio · 비밀번호')}</title>
<style>${themeVars()}*{box-sizing:border-box}::selection{background:var(--accent);color:var(--on-accent)}:focus-visible{outline:1px solid var(--accent);outline-offset:1px}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:13px/1.5 var(--font)}.box{background:var(--panel);border:1px solid var(--line);width:min(92vw,380px)}.box>form,.box>div{padding:12px 14px 14px}h1{font-size:13px;font-weight:700;margin:0;padding:5px 12px;background:var(--accent);color:var(--on-accent)}input{width:100%;font:inherit;padding:5px 8px;min-height:34px;border:1px solid var(--line2);border-radius:0;background:var(--panel2);color:var(--text);margin-top:8px}button{margin-top:10px;width:100%;font:inherit;font-weight:700;min-height:34px;padding:6px;border:1px solid var(--accent);border-radius:0;background:var(--accent);color:var(--on-accent);cursor:pointer}button.sec{background:transparent;border-color:var(--line2);color:var(--text);font-weight:400}.lnk{display:inline-block;margin-top:12px;color:var(--accent);font-size:12px;font-weight:400;cursor:pointer;text-decoration:underline;background:none;border:0;padding:0;min-height:0;width:auto}p{color:var(--muted);font-size:12px;margin:10px 0 0;line-height:1.5}.err{color:var(--danger)}.ok{color:var(--live);font-weight:700;margin-top:0}.codebox{background:var(--bg);border:1px solid var(--accent);padding:12px;margin-top:12px;text-align:center}.codebox .cap{font-size:12px;color:var(--muted)}.codebox code{display:block;font-size:16px;letter-spacing:1.2px;color:var(--warn);margin:8px 0;user-select:all}@media (max-width:640px){input{font-size:16px}}</style></head>
<body><div class="box"><h1>ACC Studio — Agent Chat & Code</h1>
<form id="f"><input id="t" type="password" placeholder="${HASH_AUTH ? lpH('접속 비밀번호') : lpH('비밀번호')}" autocomplete="current-password" autofocus>${HASH_AUTH ? '' : `<p id="hint">${tokenHint()}</p>`}<button>${lpH('들어가기')}</button><p id="m" class="err"></p>${HASH_AUTH ? `<button type="button" class="lnk" id="showRec">${lpH('비밀번호를 잊으셨나요? 복구 코드로 재설정')}</button>` : ''}</form>
${HASH_AUTH ? `<form id="rf" style="display:none"><p style="margin-top:0">${lpH('발급받아 둔 1회용 복구 코드로 새 비밀번호를 바로 설정할 수 있습니다.')}</p><input id="rc" type="text" placeholder="${lpH('복구 코드 (XXXX-XXXX-XXXX-XXXX)')}" autocomplete="off"><input id="np1" type="password" placeholder="${lpH('새 비밀번호 (6자 이상)')}" autocomplete="new-password"><input id="np2" type="password" placeholder="${lpH('새 비밀번호 확인')}" autocomplete="new-password"><button>${lpH('비밀번호 재설정')}</button><button type="button" class="sec" id="backLogin">${lpH('로그인으로 돌아가기')}</button><p id="rm" class="err"></p><p>${lpH('복구 코드도 분실했다면 Synology DSM Container Manager 터미널에서 {0}로 즉시 재설정할 수 있습니다.', '<code>node /app/deploy/vault-cli.js set-password</code>')}</p></form><div id="recDone" style="display:none"><p class="ok">${lpH('✓ 비밀번호가 재설정되었고 로그인되었습니다.')}</p><div class="codebox"><div class="cap">${lpH('새 1회용 비상 복구 코드 (지금 한 번만 표시됩니다)')}</div><code id="newCode"></code><button type="button" class="sec" id="copyCode">${lpH('복구 코드 복사')}</button></div><button type="button" id="goHome">${lpH('대화창으로 들어가기')}</button></div>` : ''}
</div>
<script>const f=document.getElementById('f'),rf=document.getElementById('rf'),rd=document.getElementById('recDone');
f.onsubmit=async e=>{e.preventDefault();const m=document.getElementById('m');m.textContent='';const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json','X-Agent-Chat':'1'},body:JSON.stringify({token:document.getElementById('t').value})});if(r.ok)location.href='/';else if(r.status===429)m.textContent=${lpJs('시도가 너무 많습니다. 15분 뒤 다시 시도하거나 복구/재설정하세요.')};else m.textContent=${lpJs('비밀번호가 맞지 않습니다.')}};
if(rf){document.getElementById('showRec').onclick=()=>{f.style.display='none';rf.style.display='block';document.getElementById('rc').focus()};document.getElementById('backLogin').onclick=()=>{rf.style.display='none';f.style.display='block';document.getElementById('t').focus()};
rf.onsubmit=async e=>{e.preventDefault();const rm=document.getElementById('rm');rm.textContent='';const p1=document.getElementById('np1').value.trim(),p2=document.getElementById('np2').value.trim();if(p1.length<6){rm.textContent=${lpJs('새 비밀번호는 6자 이상으로 입력하세요.')};return}if(p1!==p2){rm.textContent=${lpJs('새 비밀번호가 서로 일치하지 않습니다.')};return}const r=await fetch('/api/auth/recover',{method:'POST',headers:{'Content-Type':'application/json','X-Agent-Chat':'1'},body:JSON.stringify({recoveryCode:document.getElementById('rc').value,newPassword:p1})});const j=await r.json().catch(()=>({}));if(r.ok&&j.ok){rf.style.display='none';rd.style.display='block';document.getElementById('newCode').textContent=j.newRecoveryCode||'';}else if(r.status===429){rm.textContent=${lpJs('시도가 너무 많습니다. 15분 뒤 다시 시도하세요.')};}else{rm.textContent=j.error||${lpJs('복구 코드가 일치하지 않습니다.')};}};
document.getElementById('copyCode').onclick=()=>{const c=document.getElementById('newCode').textContent;if(navigator.clipboard)navigator.clipboard.writeText(c);document.getElementById('copyCode').textContent=${lpJs('복사됨')}};document.getElementById('goHome').onclick=()=>{location.href='/'};}</script></body></html>`;

  async function guest(req, res, url) {
    if (req.method === 'POST' && url.pathname === '/api/login') {
      if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { ok: false, error: T('요청 헤더가 필요합니다') });
      if (HASH_AUTH) syncAuthHash();
      const ip = clientIp(req);
      const gate = loginLimit.check(ip);
      if (!gate.ok) return tooMany(res, gate);
      let b; try { b = JSON.parse(await readBody(req, 10000) || '{}'); } catch (e) { b = {}; }
      if (verifyLoginPassword(b.token)) {
        loginLimit.succeeded(ip);
        const sid = crypto.randomBytes(24).toString('hex');
        logins[sid] = { created: new Date().toISOString(), ip, ua: String(req.headers['user-agent'] || '').slice(0, 120) }; saveLogins();
        console.log(`로그인: ${ip}${isHttps(req) ? ' (https)' : ''}`);
        res.writeHead(200, { 'Set-Cookie': `agentchat=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${isHttps(req) ? '; Secure' : ''}`, 'Content-Type': 'application/json' }); return res.end('{"ok":true}');
      }
      const f = loginLimit.failed(ip); console.log(`로그인 실패 ${f.n}회: ${ip}${failNote(f)}`);
      res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"ok":false}');
    }
    if (HASH_AUTH && req.method === 'POST' && url.pathname === '/api/auth/recover') {
      if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { ok: false, error: T('요청 헤더가 필요합니다') });
      syncAuthHash();
      const ip = clientIp(req);
      const gate = loginLimit.check(ip);
      if (!gate.ok) return tooMany(res, gate);
      let b; try { b = JSON.parse(await readBody(req, 10000) || '{}'); } catch (e) { b = {}; }
      try {
        const rec = loginAuth.recoverWithCode(STATE_DIR, b.recoveryCode, b.newPassword);
        if (!rec.ok) {
          const f = loginLimit.failed(ip); console.log(`복구 코드 실패 ${f.n}회: ${ip}${failNote(f)}`);
          return json(res, 401, { ok: false, error: rec.error || T('복구 코드가 일치하지 않습니다.') });
        }
        authHashMtime = loginAuth.authMtime(STATE_DIR);
        loginLimit.succeeded(ip);
        revokeAll();
        const sid = crypto.randomBytes(24).toString('hex');
        logins[sid] = { created: new Date().toISOString(), ip, ua: String(req.headers['user-agent'] || '').slice(0, 120) }; saveLogins();
        console.log(`복구 코드로 비밀번호 재설정 완료: ${ip}${isHttps(req) ? ' (https)' : ''}`);
        res.writeHead(200, {
          'Set-Cookie': `agentchat=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${isHttps(req) ? '; Secure' : ''}`,
          'Content-Type': 'application/json'
        });
        return res.end(JSON.stringify({ ok: true, newRecoveryCode: rec.newRecoveryCode }));
      } catch (e) {
        return json(res, 400, { ok: false, error: e.message });
      }
    }
    if (url.pathname === '/login') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(loginPage()); }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { res.writeHead(302, { Location: '/login' }); return res.end(); }
    res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"login required"}');
  }

  // Browser channels are scoped to this login object, never to a cookie value
  // sent to the extension. A rotation/revocation replaces or removes the object.
  const localChrome = {};
  function chromeLogin(req) {
    if (isLoopback(req)) return { key: localChrome, valid: () => true };
    const sid = cookies(req).agentchat;
    if (!sid || !Object.hasOwn(logins, sid) || !loginOk(sid)) return null;
    const key = logins[sid];
    return { key, valid: () => logins[sid] === key && Date.now() - Date.parse(key.created) <= LOGIN_TTL };
  }

  function logout(req, res) {
    const sid = cookies(req).agentchat;
    if (sid && Object.hasOwn(logins, sid)) {
      delete logins[sid];
      saveLogins();
      notifyRevoked();
    }
    res.writeHead(200, { 'Set-Cookie': 'agentchat=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0', 'Content-Type': 'application/json' }); return res.end('{"ok":true}');
  }

  function rotate(req, res) {
    if (req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청 헤더가 필요합니다') });
    if (!isLoopback(req)) return json(res, 403, { error: T('이 PC의 창에서만 바꿀 수 있습니다') });
    const t = rotateToken(); console.log('접속 비밀번호를 새로 만들었습니다(기존 로그인 모두 해제)');
    return json(res, 200, { ok: true, token: t });
  }

  function checkCurrent(req, res, password) {
    const ip = clientIp(req);
    const gate = loginLimit.check(ip);
    if (!gate.ok) { tooMany(res, gate); return false; }
    if (!loginAuth.verifyPassword(STATE_DIR, password)) {
      loginLimit.failed(ip);
      json(res, 403, { error: T('현재 비밀번호가 맞지 않습니다.') });
      return false;
    }
    loginLimit.succeeded(ip);
    return true;
  }

  async function changePassword(req, res) {
    let b; try { b = JSON.parse(await readBody(req, 10000) || '{}'); } catch (e) { b = {}; }
    if (!checkCurrent(req, res, b?.currentPassword)) return;
    try {
      const r = loginAuth.setPassword(STATE_DIR, b.newPassword, { scrubLegacyVault: true });
      authHashMtime = loginAuth.authMtime(STATE_DIR);
      revokeAll(cookies(req).agentchat);
      console.log('웹 화면에서 접속 비밀번호가 변경되었습니다(다른 기기 모두 로그아웃)');
      return json(res, 200, { ok: true, updatedAt: r.updatedAt, logins: Object.keys(logins).length });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  async function recoveryCode(req, res) {
    let b; try { b = JSON.parse(await readBody(req, 10000) || '{}'); } catch (e) { b = {}; }
    if (!checkCurrent(req, res, b?.currentPassword)) return;
    try {
      const r = loginAuth.rotateRecoveryCode(STATE_DIR);
      authHashMtime = loginAuth.authMtime(STATE_DIR);
      console.log('웹 화면에서 새 1회용 복구 코드가 발급되었습니다');
      return json(res, 200, { ok: true, recoveryCode: r.recoveryCode, createdAt: r.createdAt });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  function logoutAll(req, res) {
    revokeAll(cookies(req).agentchat);
    return json(res, 200, { ok: true, logins: Object.keys(logins).length });
  }

  function info(req) {
    return {
      lan: LAN, proxy: TRUST_PROXY, tunnel: TUNNEL_PORT, local: isLoopback(req), token: !HASH_AUTH && isLoopback(req) && (LAN || TRUST_PROXY || TUNNEL_PORT) ? TOKEN : undefined, logins: Object.keys(logins).length,
      authMode: HASH_AUTH ? 'hash' : 'token', hasRecovery: HASH_AUTH ? loginAuth.authStatus(STATE_DIR).hasRecovery : false, authUpdatedAt: HASH_AUTH ? loginAuth.authStatus(STATE_DIR).updatedAt : null,
      tokenFile: HASH_AUTH ? '' : TOKEN_FILE,
    };
  }

  return { TOKEN_DIR, TOKEN_FILE, HASH_AUTH, LOGIN_GLOBAL_LIMIT, authed, guest, chromeLogin, logout, rotate, changePassword, recoveryCode, logoutAll, onAuthRevoke, info };
}

module.exports = { createWindowAccess, safeEq };
