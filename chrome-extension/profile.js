'use strict';

// The popup remembers one trusted ACC origin. Chrome's optional host grant
// applies to the hostname, so check scheme AND port before every injection.
const profile = (() => {
  const key = 'acc.profile.origin.v1';
  function origin(url) {
    try {
      const u = new URL(url);
      if (!u.username && !u.password && (u.protocol === 'https:' ||
          (u.protocol === 'http:' && ['127.0.0.1','localhost'].includes(u.hostname)))) return u.origin;
    } catch {}
    return '';
  }
  const grant = server => { const u = new URL(server); return { origins: [u.protocol + '//' + u.hostname + '/*'] }; };
  // This is device-local storage. Never sync a server address or a login.
  const store = globalThis.chrome?.storage?.local;
  let selected = '';
  const ready = store ? store.get(key).then(v => { selected = origin(v[key]); }).catch(() => {}) : Promise.resolve();
  function saved() { return selected; }
  if (store) chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[key]) return;
    selected = origin(changes[key].newValue);
    globalThis.dispatchEvent(new Event('acc-address'));
  });
  // Announce readiness to ACC on sign-in and reload. This code never reads
  // another tab's contents or starts a model action.
  async function announce(tab) {
    if (!tab?.url || tab.incognito || tab.pendingUrl || !['/', '/index.html'].includes(new URL(tab.url).pathname)) return;
    await ready;
    const server = saved();
    if (!server || origin(tab.url) !== server || !await allowed(server)) return;
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] }, world: 'ISOLATED', args: [server, key],
      func: async (expected, name) => {
        const d = document.documentElement.dataset;
        if (window !== top || location.origin !== expected || d.accChrome !== 'v1') return;
        if (!globalThis.accReadyListener) {
          globalThis.accReadyListener = true;
          chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes[name]?.newValue !== expected && changes[name]) delete d.accReady;
          });
        }
        if ((await chrome.storage.local.get(name))[name] === expected) d.accReady = 'v1';
      }
    });
  }
  async function lostPermission() {
    await ready;
    if (selected && !await allowed(selected)) await store.remove(key);
  }
  const allowed = server => chrome.permissions.contains(grant(server));
  async function completeRemember(server) {
    await ready;
    if (!server || origin(server) !== server || !await allowed(server)) return false;
    const previous = saved();
    await store.set({ [key]: server });
    selected = server;
    if (previous && grant(previous).origins[0] !== grant(server).origins[0]) {
      await chrome.permissions.remove(grant(previous)).catch(() => {});
    }
    const tabs = await chrome.tabs.query({ url: grant(server).origins });
    await Promise.allSettled(tabs.map(announce));
    return true;
  }
  async function remember(server) {
    if (!server || origin(server) !== server || !await chrome.permissions.request(grant(server))) return false;
    return completeRemember(server);
  }
  async function forget() {
    const server = saved();
    await store.remove(key);
    selected = '';
    if (server && await allowed(server)) await chrome.permissions.remove(grant(server));
  }

  // These functions run only in the isolated world of a top-level ACC tab.
  // The browser supplies the original HttpOnly login. No cookie or account
  // secret is read, transferred to the target page or saved by the extension.
  async function inspect(server) {
    if (window !== top || location.origin !== server || !['/', '/index.html'].includes(location.pathname)) return;
    const d = document.documentElement.dataset;
    if (d.accChrome !== 'v1') return;
    const r = await fetch('/api/browser/tabs', { cache: 'no-store', redirect: 'error',
      credentials: 'same-origin', signal: AbortSignal.timeout(5000) });
    const info = r.ok && await r.json();
    if (!info.chrome && !(info.control && 'accGemini' in d)) return { disabled: true };
    return { workspace: !!info.control && 'accGemini' in d, conv: info.chrome && d.accConversation || '', gemini: info.control && d.accGemini || '', title: d.accTitle || '' };
  }
  async function probe(tabId, server, doc) {
    try {
      const [x] = await chrome.scripting.executeScript({ target: doc ? { tabId, documentIds: [doc] } : { tabId, frameIds: [0] },
        world: 'ISOLATED', func: inspect, args: [server] });
      if (x.frameId === 0 && x.documentId && x.result) return { ...x.result, tabId, doc: x.documentId, server };
    } catch {}
  }
  async function find(server, gemini = false) {
    if (!server || saved() !== server || !await chrome.permissions.contains(grant(server))) return [];
    const tabs = await chrome.tabs.query({ url: grant(server).origins });
    const hosts = tabs.filter(t => t.url && !t.incognito && !t.pendingUrl && origin(t.url) === server &&
      ['/', '/index.html'].includes(new URL(t.url).pathname));
    const rows = await Promise.all(hosts.map(t => probe(t.id, server)));
    const choices = rows.filter(x => x && !x.disabled).map(x => gemini ? { ...x, conv: x.gemini } : x);
    if (gemini === 'workspace') return choices.filter(x=>x.workspace);
    return [...new Map(choices.filter(x => x.conv).map(x => [x.conv, x])).values()];
  }
  function bridge(server, conv, name) {
    const valid = () => window === top && location.origin === server &&
      document.documentElement.dataset.accChrome === 'v1' &&
      document.documentElement.dataset.accConversation === conv;
    if (!valid()) return false;
    let port, connection, closed = false, opening = false;
    const timer = setTimeout(close, 10000);
    const watch = new MutationObserver(() => { if (!valid()) close(); });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-acc-conversation', 'data-acc-chrome'] });
    chrome.runtime.onConnect.addListener(join);
    addEventListener('pagehide', close);
    async function post(action, data = {}) {
      const res = await fetch('/api/browser/chrome-account', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'X-Agent-Chat': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, conv, connection, ...data }), keepalive: action === 'close',
        signal: AbortSignal.timeout(18000)
      });
      const result = await res.json();
      if (!res.ok || result.closed) throw Error(result.code || 'offline');
      return result;
    }
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      watch.disconnect();
      removeEventListener('pagehide', close);
      chrome.runtime.onConnect.removeListener(join);
      port?.disconnect();
      if (connection) post('close').catch(() => {});
    }
    function join(p) {
      if (p.name !== name || p.sender?.id !== chrome.runtime.id || port || closed) return;
      port = p;
      p.onDisconnect.addListener(close);
      p.onMessage.addListener(async msg => {
        if (closed || !valid()) return close();
        try {
          if (connection && msg.type === 'verify') {
            const result = await post('verify', { id: msg.id });
            if (closed || !valid()) return close();
            port.postMessage({ type: 'verified', id: msg.id, ok: result.verified === true });
            return;
          }
          if (connection && msg.type !== 'hello') return await post('reply', { message: msg });
          if (msg.type !== 'hello' || opening) return close();
          opening = true;
          const hello = await post('open', { origin: msg.origin });
          connection = hello.connection;
          if (!connection) return close();
          if (closed) { post('close').catch(() => {}); return; }
          if (!valid()) return close();
          clearTimeout(timer);
          port.postMessage(hello.message);
          while (!closed) {
            const reply = await post('poll');
            if (closed || !valid()) return close();
            if (reply.message) port.postMessage(reply.message);
          }
        } catch (e) {
          if (!closed && e.message === 'busy') port.postMessage({ type: 'busy' });
          close();
        }
      });
    }
    return true;
  }
  async function open(row, targetOrigin, onMessage, onEnd) {
    if (saved() !== row.server || targetOrigin === row.server) throw Error();
    const name = crypto.randomUUID();
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: row.tabId, documentIds: [row.doc] }, world: 'ISOLATED',
      func: bridge, args: [row.server, row.conv, name]
    });
    if (result?.result !== true || saved() !== row.server) throw Error();
    const port = chrome.tabs.connect(row.tabId, { documentId: row.doc, name });
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; onEnd(); });
    port.onMessage.addListener(onMessage);
    port.postMessage({ type: 'hello', origin: targetOrigin });
    return port;
  }
  return { origin, saved, ready, allowed, remember, completeRemember, forget, announce, lostPermission, probe, find, open };
})();
