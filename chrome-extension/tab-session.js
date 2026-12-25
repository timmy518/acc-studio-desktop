'use strict';

// Same site and ACC scopes as earlier versions. Workers have no localStorage.
// Only the originating popup can import the previous extension's origin grants.
const grantsKey='acc.tab.allow.';
const grants=new Set();
const grantReady=chrome.storage.local.get(null).then(values=>{
  for (const [k,v] of Object.entries(values)) if (k.startsWith(grantsKey) && v==='1') grants.add(k);
});
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area!=='local') return;
  let dirty=false;
  for (const [k,change] of Object.entries(changes)) if (k.startsWith(grantsKey)) {
    if (change.newValue==='1') grants.add(k);
    else grants.delete(k);
    dirty=true;
  }
  if (dirty) grantsChanged();
});
function grantsChanged() {
  for (const s of sessions.values()) s.showGrants?.();
}
async function revokeGrants(prefix=grantsKey,exact=false) {
  await grantReady;
  const keys=[...grants].filter(k=>exact ? k===prefix : k.startsWith(prefix));
  for (const k of keys) grants.delete(k);
  grantsChanged();
  if (keys.length) await chrome.storage.local.remove(keys);
}
async function importGrants(keys) {
  await grantReady;
  const saved=profile.saved();
  const values={};
  for (const k of keys) {
    if (typeof k!=='string' || !k.startsWith(grantsKey)) continue;
    const parts=k.slice(grantsKey.length);
    const site=saved && parts.startsWith(saved+'/') ? parts.slice(saved.length+1) : parts;
    if (site==='*' || site.startsWith('https://') && profile.origin(site)===site) values[k]='1';
  }
  if (Object.keys(values).length) await chrome.storage.local.set(values);
  for (const k of Object.keys(values)) grants.add(k);
}
function parse(value) {
  const m = /^ACC1:([1-9]\d{0,4}):([a-zA-Z0-9_-]{43})$/.exec(value);
  if (m && Number(m[1]) <= 65535) return { port: m[1], token: m[2] };
}

function startTab(s,key) {
  const tabId=s.tabId, setup=s.setup=!!key.profile;
  const uuid = s => typeof s === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
  let state = 'loading', closed = false, paired = false, managed = false, ws, channel, timer, pending, expiry;
  let site='',conversation='',heartbeat,search=0;
  let server='', choices=[], autoPort, account=false;
  const turns=new Set();
  const prefix=()=>grantsKey+(account ? server+'/' : '');
  const siteKey=()=>prefix()+site, allKey=()=>prefix()+'*';
  function render(next=state) {
    state=next;
    s.publish({
      state,setup,ended:closed,active:!!ws || account,managed,account,site,conversation,server,search,
      registered:!!server && profile.saved()===server,
      grants:{all:grants.has(allKey()),site:grants.has(siteKey()),turn:!!turns.size,any:!!grants.size},
      choices:state==='choose' ? choices.map(r=>({title:r.title,conv:r.conv.slice(0,8)})) : [],
      reviewId:state==='review' ? pending.id : null,
      pending:state==='review' ? {type:pending.type,access:pending.access,target:pending.target,text:pending.text,agent:pending.agent} : null
    });
  }
  function end(reason = 'offline') {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(expiry);
    pending = null;
    clearInterval(heartbeat);
    conversation = '';
    site = '';
    channel?.disconnect();
    autoPort?.disconnect();
    ws?.close();
    render(reason);
  }
  function send(data) {
    if (closed) return;
    if (autoPort) {
      try { autoPort.postMessage(data); } catch { end(); }
      return;
    }
    if (ws?.readyState !== WebSocket.OPEN) return end();
    ws.send(JSON.stringify(data));
  }
  function cancel(next) {
    clearTimeout(expiry);
    if (pending) channel.postMessage({ type: 'cancel', id: pending.id });
    pending = null;
    if (!closed) render(next);
  }
  function receive(msg) {
    if (!paired) {
      if (msg?.type !== 'paired' || typeof msg.title !== 'string' || !Number.isFinite(msg.expires)) return end('rejected');
      paired = true;
      managed = msg.permissions === 'acc-v1';
      clearTimeout(timer);
      timer = setTimeout(() => end(), Math.min(3600000, msg.expires - Date.now()));
      conversation = msg.title.slice(0, 100);
      // A document check while a link is live also covers quiet loopback
      // sockets. An address change releases the document on its own side.
      heartbeat=setInterval(()=>{
        try { channel.postMessage({type:'check'}); } catch { end(); }
      },15000);
      return render('paired');
    }
    if (!uuid(msg?.id)) return end();
    if (account && msg.type === 'verified') {
      if (pending?.id !== msg.id || !pending.verifying) return;
      if (!msg.ok) return cancel('timeout');
      return perform(pending.scope, true);
    }
    if (msg.type === 'cancel') {
      if (pending?.id === msg.id) cancel('timeout');
      return;
    }
    const { type, id, ref, until, agent } = msg;
    if (pending || !['chrome_read', 'chrome_fill', 'chrome_click'].includes(type) ||
        !Number.isFinite(until) || (type !== 'chrome_read' && !uuid(ref)) ||
        (type === 'chrome_fill' && (typeof msg.text !== 'string' || !msg.text || msg.text.length > 4000))) return end();
    if (managed && (!uuid(msg.turn) || !['control', 'read', 'ask'].includes(msg.access) ||
        (msg.access === 'read' && type !== 'chrome_read'))) return end();
    const text = type === 'chrome_fill' ? msg.text : '';
    pending = { type, id, ref, access: msg.access, turn: msg.turn, agent: String(agent).slice(0, 32), text, until };
    expiry = setTimeout(() => cancel('timeout'), Math.min(90000, until - Date.now()));
    // Validate the reference against the current document before passing any text.
    channel.postMessage({ type: 'preview', op: type, id, ref, until });
  }
  function fromTab(msg) {
    if (closed) return;
    if (state === 'loading' && msg.type === 'attached') {
      clearTimeout(timer);
      site = msg.origin;
      return discover();
    }
    if (!pending || pending.id !== msg.id) return;
    if (msg.type === 'preview' && !pending.sent) {
      if (managed && (pending.access !== 'ask' || turns.has(pending.turn) || grants.has(allKey()) || grants.has(siteKey()))) return perform();
      pending.target = [msg.label, msg.destination].filter(Boolean).join('\n');
      render('review');

      return;
    }
    const ok = pending.sent && msg.type === 'result';
    send(ok ? msg : { type: 'error', id: pending.id });
    cancel(ok ? 'paired' : 'failed');
  }

  async function setupProfile() {
    try {
      await profile.ready;
      server=key.server;
      const row=await profile.probe(tabId,server,key.doc);
      if (closed) return;
      if (!row || row.disabled) return render('blocked');
      render(profile.saved()===server && await profile.allowed(server) ? 'enabled':'setup');
    } catch { end('invalid'); }
  }
  async function discover() {
    if (account || ws || closed) return;
    const ticket=++search;
    await profile.ready;
    if (closed) return;
    server = profile.saved();
    if (!server) return render('enter');
    if (server === site) return end('invalid');
    render('searching');
    const rows=await profile.find(server).catch(()=>[]);
    if (closed || account || ws || ticket!==search) return;
    choices=rows;
    if (choices.length === 1) return connectProfile(choices[0]);
    render(choices.length ? 'choose' : 'missing');
  }
  async function connectProfile(row) {
    if (closed || account || ws) return;
    account = true;
    render('connecting');
    timer = setTimeout(() => end('offline'), 12000);
    try {
      const port = await profile.open(row, site, msg => {
        if (closed) return;
        if (msg?.type === 'busy') return end('occupied');
        try { receive(msg); } catch { end(); }
      }, () => end());
      if (closed) port.disconnect();
      else autoPort = port;
    } catch { end(); }
  }

  async function perform(scope, verified = false) {
    if (!pending || pending.sent || pending.saving || (pending.verifying && !verified)) return;
    if (!autoPort && ws?.readyState !== WebSocket.OPEN) return end();
    if (Date.now() >= pending.until) return cancel('timeout');
    if (account && profile.saved() !== server) return end();
    if (account && !verified) {
      pending.verifying = true;
      pending.scope = scope;
      render('working');
      return send({ type: 'verify', id: pending.id });
    }
    if (scope === 'turn') turns.add(pending.turn);
    if (scope === 'allowSite' || scope === 'always') {
      const request=pending;
      pending.saving=true;
      render('working');
      try {
        const k=scope==='always' ? allKey() : siteKey();
        await chrome.storage.local.set({[k]:'1'});
        if (closed || pending!==request || Date.now()>=request.until || account && profile.saved()!==server) {
          await chrome.storage.local.remove(k);
          if (!closed && pending===request) cancel('timeout');
          return;
        }
        grants.add(k);
        grantsChanged();
      }
      catch {
        if (closed || pending!==request) return;
        send({ type: 'error', id: pending.id });
        return cancel('storage');
      }
    }
    pending.sent = true;
    render('working');
    try { channel.postMessage({ type:'allow', id:pending.id, text:pending.text }); } catch { end(); }
  }

  function pair(value) {
    const pairing=parse(value);
    if (!pairing || ws || account || closed || !['enter','missing'].includes(state)) return;
    try {
      ws = new WebSocket('ws://127.0.0.1:' + pairing.port + '/tab');
      render('connecting');
      timer = setTimeout(() => end('rejected'), 10000);
      ws.onopen = () => {
        send({ type: 'hello', permissions: 'acc-v1', token: pairing.token, origin: site });
        pairing.token = '';
      };
      ws.onmessage = event => {
        if (closed) return;
        try { receive(JSON.parse(event.data)); } catch { end(); }
      };
      ws.onclose = ws.onerror = () => end(paired ? 'offline' : 'rejected');
    } catch { end('rejected'); }
  }
  s.stop=end;
  s.showGrants=()=>render();
  s.addressChanged=()=>{
    if (account && profile.saved()!==server) return end();
    if (setup && state==='enabled' && profile.saved()!==server) return end('forgotten');
    if (setup && server && profile.saved()===server) return render('enabled');
    if (!setup && !account && !ws && site) return discover();
  };
  s.checkAccess=async()=>{
    if (!closed && server && !await profile.allowed(server)) {
      if (account) end();
      else if (setup && state==='enabled') end('forgotten');
    }
  };
  s.command=async m=>{
    if (closed) return;
    if (m.type==='end') return end();
    if (m.type==='forget' && server && profile.saved()===server && (setup || ['missing','choose'].includes(state))) {
      await revokeGrants(grantsKey+server+'/');
      if (server!==profile.saved()) return end('forgotten');
      try { await profile.forget(); } catch { return end('retained'); }
      return end('forgotten');
    }
    if (setup) {
      if (m.type==='armProfile' && server) return armPendingGrant({kind:'profile',server});
      if (m.type==='denied') { clearPendingGrant('profile'); return render('denied'); }
      if (m.type==='registered' && server===profile.saved()) { clearPendingGrant('profile'); return render('enabled'); }
      return;
    }
    if (m.type==='retry' && ['choose','missing'].includes(state)) return discover();
    if (m.type==='choose' && state==='choose' && m.search===search && choices[m.index]) return connectProfile(choices[m.index]);
    if (m.type==='pair') return pair(m.value);
    if (m.type==='forgetSite') return revokeGrants(siteKey(),true);
    if (m.type==='forgetAll') {
      for (const session of sessions.values()) session.clearTurns?.();
      return revokeGrants();
    }
    if (state!=='review' || !pending || m.reviewId!==pending.id) return;
    if (m.type==='reject') {
      send({type:'error',id:pending.id});
      return cancel('paired');
    }
    if (m.type==='allow') return perform();
    if (managed && pending.access==='ask' && ['turn','allowSite','always'].includes(m.type)) return perform(m.type);
  };
  s.clearTurns=()=>turns.clear();
  render();
  if (setup) return setupProfile();
  if (!key.doc || !uuid(key.name)) return end(key==='busy' ? 'busy':'invalid');
  timer=setTimeout(()=>end('invalid'),12000);
  try {
    channel=chrome.tabs.connect(tabId,{documentId:key.doc,name:key.name});
    channel.onDisconnect.addListener(()=>{ void chrome.runtime.lastError; end(); });
    channel.onMessage.addListener(fromTab);
  } catch { end('invalid'); }
}
