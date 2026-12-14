'use strict';

// Only an explicit toolbar click can start a connection. No persistent host grant.
chrome.action.onClicked.addListener(async tab => {
  let key = 'invalid';
  try {
    const u = new URL(tab.url);
    if (u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.') &&
        !/(^|\.)(localhost|local|internal|lan)\.?$|^[\d.]+$/i.test(u.hostname) &&
        tab.status === 'complete' && !tab.pendingUrl && !tab.incognito) {
      const name = crypto.randomUUID();
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] }, world: 'ISOLATED', func: attach, args: [tab.url, name]
      });
      if (r.frameId === 0 && r.documentId && r.result === 'ok') key = [tab.id, r.documentId, name].join('/');
      else if (r.result === 'busy') key = 'busy';
    }
  } catch { /* Chrome may refuse this page or the tab may have gone away. */ }
  await chrome.windows.create({ type: 'popup', width: 462, height: 595, url: chrome.runtime.getURL('panel.html') + '#' + key });
});

// Serialized by chrome.scripting. Only the extension window talks to the server.
// Keep element references in this document. Never act on a selector from a model.
function attach(url, name) {
  if (window !== top || location.href !== url) return 'invalid';
  if (globalThis.accStudioTab) return 'busy';
  globalThis.accStudioTab = true;
  let channel, closed = false, pending;
  const controls = new Map();
  const timer = setTimeout(close, 15000);
  const moved = () => { if (location.href !== url) close(); };
  navigation.addEventListener('currententrychange', moved);
  addEventListener('pagehide', close);
  chrome.runtime.onConnect.addListener(connect);

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    controls.clear();
    delete globalThis.accStudioTab;
    chrome.runtime.onConnect.removeListener(connect);
    navigation.removeEventListener('currententrychange', moved);
    removeEventListener('pagehide', close);
    channel?.disconnect();
  }
  function connect(port) {
    if (port.name !== name || port.sender?.id !== chrome.runtime.id) return;
    if (location.href !== url) return close();
    chrome.runtime.onConnect.removeListener(connect);
    clearTimeout(timer);
    channel = port;
    port.onDisconnect.addListener(close);
    port.onMessage.addListener(receive);
    port.postMessage({ type: 'attached', origin: location.origin });
  }

  const privateArea = 'script,style,noscript,template,iframe,object,embed,svg,input,textarea,select,[contenteditable],[role="textbox"],[aria-hidden="true"],[hidden],[inert]';
  function visible(el) {
    return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      getComputedStyle(el).fontSize !== '0px' && el.getClientRects().length > 0;
  }
  function describe(el) {
    if (!el?.isConnected || !visible(el) || el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[contenteditable]') ||
        el.matches(':disabled,[readonly],[aria-readonly="true"]')) return;
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (!r.width || !r.height || !el.contains(document.elementFromPoint(x, y))) return;
    const fill = el.matches('textarea,input[type="text"],input[type="search"],input:not([type])');
    if (fill) {
      if (el.value || (el.autocomplete && !['off', 'on'].includes(el.autocomplete)) ||
          el.form?.querySelector('input[type="password"]') || getComputedStyle(el).webkitTextSecurity !== 'none') return;
    } else if (!el.matches('button,a[href]') || el.matches('[download]') ||
        (el.matches('a') && (el.protocol !== 'https:' || el.username || el.password))) return;
    const label = (el.getAttribute('aria-label') || (fill ? el.labels?.[0]?.innerText || el.placeholder : el.innerText) || el.title || '').trim();
    if (!label || label.length > 120) return;
    return { action: fill ? 'fill' : 'click', label, href: el.href || '' };
  }
  function read() {
    controls.clear();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let text = '', node;
    while ((node = walker.nextNode()) && text.length <= 20000) {
      const el = node.parentElement;
      if (!el || el.closest(privateArea) || !node.data.trim() || !visible(el)) continue;
      text += node.data.trim().slice(0, 20001) + '\n';
    }
    const list = [];
    for (const el of document.querySelectorAll('button,a[href],textarea,input')) {
      const item = describe(el);
      if (!item) continue;
      const ref = crypto.randomUUID();
      controls.set(ref, { el, ...item });
      list.push({ ref, action: item.action, label: item.label });
      if (list.length === 80) break;
    }
    return { text: text.slice(0, 20000), truncated: text.length > 20000, controls: list };
  }
  function target(request) {
    const item = controls.get(request.ref);
    const now = describe(item?.el);
    if (!now || request.type !== 'chrome_' + item.action || item.action !== now.action ||
        item.label !== now.label || item.href !== now.href || location.href !== url) throw Error();
    return item;
  }
  function receive(msg) {
    if (location.href !== url) return close();
    const id = msg.id;
    try {
      if (msg.type === 'cancel') { if (pending?.id === id) pending = null; return; }
      if (msg.type === 'preview') {
        pending = { id, type: msg.op, ref: msg.ref, until: msg.until };
        const item = pending.type === 'chrome_read' ? null : target(pending);
        channel.postMessage({ type: 'preview', id, label: item?.label, destination: item?.href ? new URL(item.href).origin : '' });
        return;
      }
      if (msg.type !== 'allow' || !pending || pending.id !== id) return;
      const request = pending;
      pending = null;
      if (Date.now() >= request.until) throw Error();
      let data;
      if (request.type === 'chrome_read') data = read();
      else {
        const { el, action } = target(request);
        if (action === 'fill') {
          el.focus({ preventScroll: true });
          if (document.activeElement !== el || !msg.text || msg.text.length > 4000 || target(request).el !== el) throw Error();
          if (el.maxLength >= 0 && msg.text.length > el.maxLength) throw Error();
          const proto = el.matches('textarea') ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, msg.text);
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: msg.text }));
          if (el.value !== msg.text) throw Error();
        } else el.click();
        controls.clear();
      }
      if (location.href !== url) return close();
      channel.postMessage({ type: 'result', id, ...data });
    } catch {
      pending = null;
      if (!closed) channel.postMessage({ type: 'error', id });
    }
  }
  return 'ok';
}
