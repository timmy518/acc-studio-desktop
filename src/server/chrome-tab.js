'use strict';

// One Chrome connection per conversation. A signed-in ACC page carries
// account traffic. A manual invitation uses a separate loopback listener.
const crypto = require('node:crypto');
const net = require('node:net');
const { T } = require('./i18n');
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const isId = s => typeof s === 'string' && idPattern.test(s);
const isText = (s, max) => typeof s === 'string' && s.length <= max;

function safeStrEq(a, b) {
  return typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function site(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && u.origin === value && value.length <= 300 && u.hostname.includes('.') &&
        !net.isIP(u.hostname) && !/(^|\.)(localhost|local|internal|lan|home\.arpa|corp|intranet|home|ts\.net|nip\.io|sslip\.io|localtest\.me|lvh\.me)\.?$/i.test(u.hostname)) return value;
  } catch { /* no origin */ }
  return '';
}

function createChromeTabs({ ttl = 300000, lifetime = 3600000, max = 6, conversation } = {}) {
  const entries = new Map();
  function status(root) {
    const e = entries.get(root);
    if (e?.owner && !e.owner.valid()) disconnect(e);
    if (!e || entries.get(root) !== e) return { state: 'idle' };
    return { state: e.origin ? 'connected' : 'waiting', id: e.id, origin: e.origin, expires: e.expires, pending: !!e.task, managed: !!e.managed, ...(e.channel && { account: true }) };
  }
  function disconnect(e) {
    if (!e || entries.get(e.root) !== e) return;
    entries.delete(e.root);
    clearTimeout(e.timeout);
    clearInterval(e.heartbeat);
    e.task?.done({ error: 'Chrome 탭 연결이 끝났다. 결과를 확인하고 자동으로 다시 시도하지 마라.' });
    if (e.channel) e.socket.terminate();
    if (e.server) {
      for (const client of e.server.clients) client.terminate();
      e.server.close();
    }
  }
  function receive(e, msg) {
    const task = e.task;
    if (!task || msg?.id !== task.id) return;
    if (msg.type !== 'result' || !task.running()) return task.done({ error: '사용자가 거절했거나 Chrome 탭이 바뀌었다. 자동으로 다시 시도하지 마라.' });
    if (task.op !== 'chrome_read') return task.done({ ok: true, action: task.op });
    if (!isText(msg.text, 20000) || !Array.isArray(msg.controls) || msg.controls.length > 80) return disconnect(e);
    const controls = [];
    const refs = new Map();
    for (const c of msg.controls) {
      if (!isId(c?.ref) || refs.has(c.ref) || !['click', 'fill'].includes(c.action) ||
          !isText(c.label, 120) || !c.label.trim()) return disconnect(e);
      refs.set(c.ref, c.action);
      controls.push({ ref: c.ref, action: c.action, label: c.label });
    }
    e.refs = refs;
    e.reader = task.reader;
    task.done({ ok: true, origin: e.origin, text: msg.text, truncated: msg.truncated === true, controls });
  }

  // Only the signed-in ACC window can transport requests for the extension.
  // It posts through the normal origin, login and remote-control checks. The
  // channel key is short lived and is never included in the status API.
  function account(b, remote, owner) {
    const root = b?.conv;
    const denied = { ok: false, closed: true, status: 403 };
    if (!owner?.key || !owner.valid() || !isText(root, 200) || !root.trim() || root === '*') return denied;
    if (b.action === 'open') {
      const title = conversation(root);
      if (!title || !site(b.origin)) return denied;
      if (entries.has(root) || entries.size >= max) return { ok: false, code: 'busy', status: 409 };
      const e = { root, remote, owner, turns: new WeakMap(), id: crypto.randomUUID(),
        origin: b.origin, managed: true, expires: Date.now() + lifetime, refs: new Map() };
      const current = () => entries.get(root) === e && owner.valid() && Date.now() < e.expires;
      e.channel = require('./chrome-channel').createChannel({
        hello: { type: 'paired', permissions: 'acc-v1', title: String(title).slice(0, 100), expires: e.expires },
        receive: msg => receive(e, msg), disconnect: () => disconnect(e), current
      });
      e.socket = e.channel.socket;
      entries.set(root, e);
      e.timeout = setTimeout(() => disconnect(e), lifetime);
      e.heartbeat = setInterval(() => { if (!current()) disconnect(e); }, 1000);
      return { ok: true, ...e.channel.hello };
    }
    const e = entries.get(root);
    if (!e?.channel || e.owner.key !== owner.key || e.remote !== remote ||
        !safeStrEq(b.connection, e.channel.connection) || !['poll', 'reply', 'close', 'verify'].includes(b.action)) return denied;
    // The user may leave a review window open while signing out on a
    // different device. Confirm this exact live request before executing.
    if (b.action === 'verify') {
      return { verified: !!e.task && e.task.id === b.id && e.task.running() &&
        Date.now() < Math.min(e.task.until, e.expires) };
    }
    return e.channel.request(b.action, b.message);
  }

  async function invite(root, title, remote, owner) {
    if (entries.has(root) || entries.size >= max) throw Error(T('기존 Chrome 연결을 먼저 끊어 주세요.'));
    const { WebSocketServer } = require('ws');
    const e = { root, remote, owner, turns: new WeakMap(), id: crypto.randomUUID(), origin: '', expires: Date.now() + ttl, refs: new Map() };
    let token = crypto.randomBytes(32).toString('base64url');
    const server = e.server = new WebSocketServer({
      host: '127.0.0.1', port: 0, path: '/tab', perMessageDeflate: false, maxPayload: 192 * 1024,
      verifyClient: ({ req, origin }) => !e.socket && server.clients.size < 8 &&
        req.url === '/tab' && req.headers.host === '127.0.0.1:' + server.address().port &&
        /^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')
    });
    entries.set(root, e);
    server.on('error', () => disconnect(e));
    server.on('connection', ws => {
      const hello = setTimeout(() => ws.terminate(), 5000);
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        clearTimeout(hello);
        if (e.socket === ws) disconnect(e);
      });
      ws.on('message', (raw, binary) => {
        try {
          if (binary || (owner && !owner.valid()) || entries.get(root) !== e || Date.now() >= e.expires) return ws.terminate();
          const msg = JSON.parse(raw.toString());
          if (ws === e.socket) return receive(e, msg);
          if (e.socket || !token || msg?.type !== 'hello' || !safeStrEq(msg.token, token) || !site(msg.origin)) return ws.terminate();
          token = null;
          e.socket = ws;
          e.origin = msg.origin;
          // Both sides must opt in. A 1.0 extension still shows its own review.
          e.managed = msg.permissions === 'acc-v1';
          clearTimeout(hello);
          clearTimeout(e.timeout);
          e.expires = Date.now() + lifetime;
          e.timeout = setTimeout(() => disconnect(e), lifetime);
          let alive = true;
          ws.on('pong', () => { alive = true; });
          e.heartbeat = setInterval(() => {
            if (!alive || (owner && !owner.valid()) || ws.readyState !== 1) return disconnect(e);
            alive = false;
            ws.ping();
          }, 20000);
          ws.send(JSON.stringify({ type: 'paired', title: String(title).slice(0, 100), expires: e.expires, permissions: e.managed ? 'acc-v1' : undefined }));
        } catch { ws.terminate(); }
      });
    });
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    if (entries.get(root) !== e) throw Error(T('Chrome 연결이 종료되었습니다.'));
    e.timeout = setTimeout(() => disconnect(e), ttl);
    return { ...status(root), code: 'ACC1:' + server.address().port + ':' + token };
  }

  async function route(op, b, remote = false, owner) {
    if (op === 'chrome-account') return account(b, remote, owner);
    const root = b?.conv;
    if (!isText(root, 200) || !root.trim() || root === '*') return { ok: false, error: T('먼저 대화를 선택하세요.') };
    const e = entries.get(root);
    if (op === 'chrome-status') return { ok: true, ...status(root) };
    if (op === 'chrome-close') {
      if (e && e.id === b.id) disconnect(e);
      return { ok: true, ...status(root) };
    }
    if (op === 'chrome-pair') {
      const title = conversation(root);
      if (!title) return { ok: false, error: T('먼저 대화를 선택하세요.') };
      return { ok: true, ...await invite(root, title, remote, owner) };
    }
    return { ok: false, error: T('지원하지 않는 요청') };
  }

  async function tool(me, b, ctx) {
    const e = entries.get(ctx.root);
    if (e?.owner && !e.owner.valid()) { disconnect(e); return { error: 'Chrome 연결이 만료되었다.' }; }
    if (!e || !e.origin || e.socket.readyState !== 1 || Date.now() >= e.expires)
      return { error: '이 대화에 연결한 Chrome 탭이 없다. 사용자가 ACC 대화를 선택하고 공유할 HTTPS 탭에서 확장 아이콘을 눌러야 한다.' };
    if (e.task) return { error: '이 탭에서 다른 요청을 처리하고 있다.' };
    const op = b.op;
    if (!['chrome_read', 'chrome_click', 'chrome_fill'].includes(op)) return { error: '지원하지 않는 Chrome 작업이다.' };
    const readOnly = ctx.readOnly || ctx.mode === 'readonly' || ctx.mode === 'plan';
    const request = { type: op, id: crypto.randomUUID(), agent: me.agent };
    if (op !== 'chrome_read') {
      if (readOnly) return { error: '읽기 전용 턴에서는 Chrome 탭을 조작할 수 없다.' };
      if (e.reader !== me || !isId(b.ref) || e.refs.get(b.ref) !== op.slice(7))
        return { error: '같은 턴의 최근 chrome_read가 반환한 해당 동작의 ref가 필요하다.' };
      request.ref = b.ref;
      if (op === 'chrome_fill') {
        if (!isText(b.text, 4000) || !b.text.trim()) return { error: '입력할 글은 1~4000자다.' };
        request.text = b.text;
      }
    }
    if (!ctx.running()) return { error: '턴이 끝났다.' };
    // Derive access only from the running job. Never trust a model's mode,
    // grant or turn ID. The random handle has no meaning outside this pairing.
    if (e.managed) {
      request.access = readOnly ? 'read' : ['auto', 'bypass'].includes(ctx.mode) ? 'control' : 'ask';
      if (!e.turns.has(me)) e.turns.set(me, crypto.randomUUID());
      request.turn = e.turns.get(me);
    }
    e.refs.clear();
    e.reader = null;
    const until = Date.now() + Math.min(90000, ctx.maxWait > 0 ? Math.max(5, ctx.maxWait - 8) * 1000 : 90000);
    return new Promise(resolve => {
      function done(result) {
        clearInterval(timer);
        e.task = null;
        resolve(result);
      }
      const timer = setInterval(() => {
        if (Date.now() < until && ctx.running()) return;
        if (e.socket.readyState === 1) e.socket.send(JSON.stringify({ type: 'cancel', id: request.id }));
        done({ error: 'Chrome 확인 시간이 지났거나 턴이 끝났다. 결과를 확인하고 자동으로 다시 시도하지 마라.' });
      }, 250);
      e.task = { id: request.id, op, reader: me, running: ctx.running, until, done };
      e.socket.send(JSON.stringify({ ...request, until }));
    });
  }
  return {
    route, tool,
    closeRemote() { for (const e of entries.values()) if (e.remote) disconnect(e); },
    close() { for (const e of entries.values()) disconnect(e); }
  };
}
module.exports = { createChromeTabs };
