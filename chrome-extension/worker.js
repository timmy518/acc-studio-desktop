'use strict';

importScripts('profile.js','gemini-workspace.js','gemini-tab.js','gemini-session.js','tab-session.js');

// Optional one-time restore on a new Chrome session. It never opens a site
// or sends text. It requires existing signed-in tabs on both origins.
let restoringGemini = false, restoreRetry;
async function restoreGemini(retries = 3) {
  if (restoringGemini) return;
  restoringGemini = true;
  clearTimeout(restoreRetry);
  try {
    await profile.ready;
    const server = profile.saved();
    if (!server || (await chrome.storage.session.get(openedKey))[openedKey]) return;
    const saved = await chrome.storage.local.get([rememberKey,'acc.gemini.salt.v1']);
    const user = saved[rememberKey], salt = saved['acc.gemini.salt.v1'];
    if (!salt || user?.server !== server || !user.fingerprint || !await chrome.permissions.contains(geminiGrant)) return;
    // An SPA may not have mounted the editor or signed-in header at load.
    if (retries) restoreRetry = setTimeout(()=>restoreGemini(retries-1).catch(()=>{}),3500);
    if (!(await profile.find(server,'workspace')).length) return;
    const tabs = await chrome.tabs.query({url:geminiGrant.origins});
    for (const tab of tabs) {
      if (tab.incognito || tab.status !== 'complete' || tab.pendingUrl) continue;
      const nonce = crypto.randomUUID();
      const [x] = await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},world:'ISOLATED',
        func:identifyGemini,args:[salt,nonce,false,user.fingerprint]}).catch(()=>[]);
      if (!x?.documentId || x.frameId !== 0 || x.result?.fingerprint !== user.fingerprint || !x.result.ready) continue;
      if (profile.saved() !== server || (await chrome.storage.session.get(openedKey))[openedKey]) return;
      if ((await chrome.storage.local.get(rememberKey))[rememberKey]?.fingerprint !== user.fingerprint) return;
      clearTimeout(restoreRetry);
      await chrome.storage.session.set({[openedKey]:true});
      resumeAccount(tab.id,x.documentId,nonce);
      return;
    }
  } finally { restoringGemini = false; }
}
chrome.runtime.onStartup.addListener(()=>{ restoreGemini().catch(()=>{}); });
chrome.tabs.onUpdated.addListener((_,change,tab)=>{
  if (change.status !== 'complete' || !tab.url || tab.incognito) return;
  // A cold service worker can receive the tab event before local storage
  // resolves. Wait for the saved address before deciding which tab changed.
  profile.ready.then(()=>{
    const server = profile.saved();
    if (server && ['https://gemini.google.com',server].includes(profile.origin(tab.url))) return restoreGemini();
  }).catch(()=>{});
});
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area==='local' && changes['acc.profile.origin.v1']) {
    const origin=changes['acc.profile.origin.v1'];
    for (const host of [origin.oldValue,origin.newValue]) if (host) revokeGrants(grantsKey+host+'/').catch(()=>{});
    chrome.storage.local.get(rememberKey).then(v=>{
      if (v[rememberKey]?.server !== changes['acc.profile.origin.v1'].newValue) return chrome.storage.local.remove(rememberKey);
    }).catch(()=>{});
  }
});
chrome.permissions.onRemoved.addListener(()=>chrome.permissions.contains(geminiGrant).then(ok=>{
  if (!ok) return chrome.storage.local.remove(rememberKey);
}).catch(()=>{}));

// A browser without the optional ACC grant exposes no matching URL here.
// Loading the registered ACC page marks it ready, with no target selected.
chrome.tabs.onUpdated.addListener((_, change, tab) => {
  if (change.status === 'complete' && tab.url) profile.announce(tab).catch(() => {});
});
chrome.permissions.onRemoved.addListener(() => profile.lostPermission().catch(() => {}));

// Calling chrome.permissions.request() from a toolbar popup closes the popup
// while Chrome shows its native grant prompt. Arm the pending action here so
// permissions.onAdded completes it in the service worker after the user clicks Allow.
const pendingProfileKey = 'acc.pending.profile.v1';
let pendingGrant = null, pendingGrantTimer;
function clearPendingGrant(kind, session) {
  if (!pendingGrant) return;
  if (kind && pendingGrant.kind !== kind) return;
  if (session && pendingGrant.session !== session) return;
  const old = pendingGrant;
  pendingGrant = null;
  clearTimeout(pendingGrantTimer);
  if (old.kind === 'profile') chrome.storage.session?.remove?.(pendingProfileKey)?.catch?.(() => {});
  if (old.session) {
    old.session.armed = false;
    release(old.session);
  }
}
function armPendingGrant(entry) {
  clearPendingGrant();
  pendingGrant = { ...entry, expires: Date.now() + 120000 };
  if (entry.kind === 'profile') {
    chrome.storage.session?.set?.({ [pendingProfileKey]: { server: entry.server, expires: pendingGrant.expires } })?.catch?.(() => {});
  }
  if (entry.session) entry.session.armed = true;
  pendingGrantTimer = setTimeout(() => clearPendingGrant(), 120000);
}
// Both the popup and onAdded may report the same grant. Only the worker
// writes the address, after rechecking it against the current profile.
async function finishProfileGrant(target) {
  await profile.ready;
  if (!await profile.allowed(target.server) || pendingGrant !== target) return;
  clearPendingGrant('profile');
  const saved = profile.saved();
  if (Date.now() < target.expires && (!saved || saved === target.server)) await profile.completeRemember(target.server);
}
chrome.permissions.onAdded?.addListener(async () => {
  try {
    let target = pendingGrant;
    if (!target && chrome.storage.session?.get) {
      const saved = (await chrome.storage.session.get(pendingProfileKey))[pendingProfileKey];
      if (pendingGrant) return;
      if (saved?.server && Date.now() < saved.expires) pendingGrant = target = { kind: 'profile', server: saved.server, expires: saved.expires };
    }
    if (!target || Date.now() >= target.expires) return clearPendingGrant();
    if (target.kind === 'profile') {
      await finishProfileGrant(target);
    } else if (target.kind === 'gemini') {
      if (!await chrome.permissions.contains(geminiGrant) || pendingGrant !== target) return;
      const { session, options } = target;
      pendingGrant = null;
      clearTimeout(pendingGrantTimer);
      session.armed = false;
      if (!session.closed) await session.command({ type: 'account', ...options });
      release(session);
    }
  } catch { clearPendingGrant(); }
});


// A toolbar view is short-lived. Sessions own the two document-bound ports,
// pending questions and expiry timers. None of those move to disk.
const sessions = new Map(), viewers = new Set();
const popupURL = chrome.runtime.getURL('panel.html');
let lastBadge;
function refresh() {
  const live = [...sessions.values()].filter(s => s.keep);
  const count = live.filter(s => s.review).length;
  const badge = count ? String(count) : live.length ? 'ON' : '';
  if (badge !== lastBadge) {
    lastBadge = badge;
    chrome.action.setBadgeBackgroundColor({color:count ? '#AC4506' : '#186549'}).catch(()=>{});
    chrome.action.setBadgeText({text:badge}).catch(()=>{});
  }
  for (const v of viewers) {
    const s = v.current;
    if (!s?.data) continue;
    const list = live.map(x => ({id:x.id, label:x.label, review:!!x.review}));
    try { v.port.postMessage({id:s.id, kind:s.kind, list, data:s.data, here:s.tabId===v.tabId && !s.workspace}); }
    catch { /* The popup may be gone. Never release an active session here. */ }
  }
}
function createSession(kind, tabId) {
  const s = {
    id:crypto.randomUUID(), tabId, kind, keep:false, closed:false,
    publish(data) {
      if (s.closed) return;
      s.data = data;
      s.review = data.reviewId;
      s.keep = data.active && !data.ended;
      s.label = kind === 'gemini' ? 'Gemini Web' : data.site;
      if (data.conversation) s.label += ' · ' + data.conversation;
      if (data.ended) {
        s.closed = true;
        sessions.delete(s.id);
      }
      refresh();
    }
  };
  sessions.set(s.id,s);
  return s;
}
function release(s) {
  if (s && !s.keep && !s.armed && !s.closed && ![...viewers].some(v=>v.current===s)) {
    s.stop?.();
    sessions.delete(s.id);
  }
}
function display(v,s) {
  const old = v.current;
  v.current = s;
  if (old !== s) release(old);
  refresh();
}
function resumeAccount(tabId,doc,nonce) {
  if ([...sessions.values()].some(s=>s.workspace)) return;
  const s = createSession('gemini',tabId);
  startGemini(s,{tabId,doc,nonce,restore:true});
}
const geminiPage = u => u.origin === 'https://gemini.google.com' && /^\/(?:u\/\d+\/)?app(?:\/[\w-]+)?\/?$/.test(u.pathname);
async function selectTab(v, initial = false, ordinary = false) {
  const ticket = ++v.ticket;
  const current = () => viewers.has(v) && v.ticket === ticket;
  let tab, key = 'invalid';
  try {
    tab = await chrome.tabs.get(v.tabId);
    if (!current()) return;
    if (!tab.active || tab.incognito || tab.windowId !== v.windowId) throw Error();
    const live = [...sessions.values()].filter(s=>s.keep);
    // Opening a badge must never attach the unrelated tab under the pointer.
    const review = initial && live.find(s=>s.review);
    const same = live.find(s=>s.tabId===tab.id && !s.workspace);
    if (review || same) return display(v,review || same);
    const u = new URL(tab.url);
    const ready = tab.status === 'complete' && !tab.pendingUrl && !u.username && !u.password;
    if (ordinary && !geminiPage(u)) throw Error();
    if (ready && !ordinary && geminiPage(u)) {
      const account = live.find(s=>s.workspace);
      if (initial && account) return display(v,account);
      const [r] = await chrome.scripting.executeScript({
        target:{tabId:tab.id,frameIds:[0]},world:'ISOLATED',args:[tab.url],
        func: url => {
          if (window !== top || location.href !== url || globalThis.accStudioTab) return false;
          globalThis.accGeminiSelection = {href:url,nonce:crypto.randomUUID()};
          return globalThis.accGeminiSelection.nonce;
        }
      });
      if (!current()) return;
      if (r?.frameId===0 && r.documentId && r.result) {
        const s = createSession('gemini',tab.id);
        s.sourceDoc=r.documentId;
        display(v,s);
        startGemini(s,{tabId:tab.id, doc:r.documentId, nonce:r.result});
        return;
      }
      key = 'busy';
    }
    if (ready && ['/', '/index.html'].includes(u.pathname) && profile.origin(tab.url)) {
      const [r] = await chrome.scripting.executeScript({
        target:{tabId:tab.id,frameIds:[0]},world:'ISOLATED',args:[tab.url],
        func: url => location.href===url && document.documentElement.dataset.accChrome==='v1'
      });
      if (r?.frameId===0 && r.documentId && r.result) {
        // The page marker alone cannot replace a trusted origin or select a target tab.
        const saved = profile.saved();
        key = saved && saved !== u.origin ? 'conflict' : {profile:true,doc:r.documentId,server:u.origin};
      }
    }
    if (!current()) return;
    // ON can also mean "manage my link". Do not grant an unrelated site
    // a new session unless the user explicitly chooses Connect current tab.
    if (initial && key==='invalid' && live.length) return display(v,live[0]);
    if (ready && key==='invalid' && u.protocol==='https:' && u.hostname.includes('.') &&
        !/(^|\.)(localhost|local|internal|lan)\.?$|^[\d.]+$/i.test(u.hostname)) {
      const name = crypto.randomUUID();
      const [r] = await chrome.scripting.executeScript({
        target:ordinary ? {tabId:tab.id,documentIds:[v.current.sourceDoc]} : {tabId:tab.id,frameIds:[0]},
        world:'ISOLATED',func:attach,args:[tab.url,name]
      });
      if (r?.frameId===0 && r.documentId && r.result==='ok') key = {doc:r.documentId,name};
      else if (r?.result==='busy') key = 'busy';
    }
  } catch { /* A restricted page or a document that has gone away. */ }
  if (!current()) {
    // The view can close while injection is in flight. Release the content
    // listener immediately instead of leaving a busy tab for 15 seconds.
    if (key.name) chrome.tabs.connect(v.tabId,{documentId:key.doc,name:key.name}).disconnect();
    return;
  }
  const s = createSession('tab',v.tabId);
  display(v,s);
  if (key === 'conflict') return s.publish({state:'conflict',setup:true,ended:true});
  startTab(s,key);
}
chrome.runtime.onConnect.addListener(port=>{
  const sender = port.sender;
  if (port.name !== 'toolbar' || sender?.id !== chrome.runtime.id || sender.url !== popupURL ||
      sender.origin !== new URL(popupURL).origin || sender.tab || sender.frameId > 0) return;
  const v = {port,ticket:0};
  port.onDisconnect.addListener(()=>{
    void chrome.runtime.lastError;
    viewers.delete(v);
    release(v.current);
  });
  viewers.add(v);
  port.onMessage.addListener(async msg=>{
    if (!viewers.has(v)) return;
    try {
      if (msg?.type==='open' && !v.opened) {
        v.opened=true;
        const [popup] = await chrome.runtime.getContexts({contextTypes:['POPUP'],documentUrls:[popupURL],incognito:false});
        if (!popup || popup.incognito || !viewers.has(v)) return port.disconnect();
        v.tabId = msg.tabId;
        v.windowId = msg.windowId;
        await Promise.all([profile.ready,grantReady]);
        if (Array.isArray(msg.grants) && msg.grants.length) {
          await importGrants(msg.grants);
          port.postMessage({migrated:true});
        }
        if (!viewers.has(v)) return;
        return await selectTab(v,true);
      }
      const s = v.current;
      if (!s || s.id!==msg?.id) return;
      if (msg.type==='switch') {
        if (msg.to==='current') return await selectTab(v);
        const other=sessions.get(msg.to);
        if (other?.keep) { ++v.ticket; display(v,other); }
        else refresh();
        return;
      }
      if (s.closed || msg.type==='view') return;
      if (s.kind==='gemini' && msg.type==='denied') {
        if (pendingGrant?.options?.search===msg.search) clearPendingGrant('gemini',s);
        return;
      }
      if (s.setup && msg.type==='profileGranted') {
        const target = pendingGrant;
        if (target?.kind==='profile' && target.server===s.data.server) await finishProfileGrant(target);
        return;
      }
      if (msg.type==='ordinary' && s.kind==='gemini' && !s.keep) {
        if (!await s.original() || v.current!==s || s.keep) return s.stop('offline');
        return await selectTab(v,false,true);
      }
      await s.command(msg);
    } catch { v.current?.stop?.('offline'); }
  });
});
const endTab = id => {
  for (const s of sessions.values()) if (s.tabId===id && !s.workspace) s.stop('offline');
};
chrome.tabs.onRemoved.addListener(endTab);
chrome.tabs.onReplaced.addListener((_,id)=>endTab(id));
chrome.tabs.onUpdated.addListener((id,change)=>{
  if (change.status==='loading' || change.url!==undefined || change.discarded) {
    for (const s of sessions.values()) if (s.kind==='tab' && !s.setup && s.tabId===id) s.stop('offline');
  }
});
addEventListener('acc-address',()=>{
  for (const s of sessions.values()) s.addressChanged?.();
});
chrome.permissions.onRemoved.addListener(()=>{
  for (const s of sessions.values()) s.checkAccess?.().catch(()=>s.stop('offline'));
});
// Chrome can retain a badge after a service worker has been reclaimed.
refresh();

// Serialized by chrome.scripting. Never send the target's full URL to ACC.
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
    const st = getComputedStyle(el);
    return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      (st.opacity === '' || Number(st.opacity) >= 0.05) && st.fontSize !== '0px' && el.getClientRects().length > 0;
  }
  function describe(el) {
    if (!el?.isConnected || !visible(el) || el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[contenteditable]') ||
        el.matches(':disabled,[readonly],[aria-readonly="true"]')) return;
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (!r.width || !r.height || !el.contains(document.elementFromPoint(x, y))) return;
    const fill = el.matches('textarea,input[type="text"],input[type="search"],input:not([type])');
    if ((fill || el.matches('button,input[type="submit"]')) && Array.from(el.form?.elements || []).some(x => x.type === 'password')) return;
    if (fill) {
      if (el.value || (el.autocomplete && !['off', 'on'].includes(el.autocomplete)) ||
          getComputedStyle(el).webkitTextSecurity !== 'none') return;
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
