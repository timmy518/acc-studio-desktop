'use strict';

// Executed only in the isolated world of a signed-in ACC document. The
// in-memory capability never leaves this world, even on an account link.
function geminiBridge(server, conv, name, autoApprove) {
  const shared = conv === null;
  const valid = () => window === top && location.origin === server &&
    ['/', '/index.html'].includes(location.pathname) && document.documentElement.dataset.accChrome === 'v1' &&
    (shared ? 'accGemini' in document.documentElement.dataset : document.documentElement.dataset.accGemini === conv);
  if (!valid()) return false;
  let port, link, key, closed = false, polling = false, route;
  const joinTimer = setTimeout(close, 10000);
  const watch = new MutationObserver(() => { if (!valid()) close(); });
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-acc-gemini','data-acc-chrome'] });
  chrome.runtime.onConnect.addListener(join);
  addEventListener('pagehide', close);
  async function post(op, fields = {}) {
    const res = await fetch('/api/gemini-web', {
      method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error',
      headers:{'X-Agent-Chat':'1','Content-Type':'application/json'},
      body:JSON.stringify({op,conv,link,key,...fields}), keepalive:op === 'close' || op === 'closeAccount',
      signal:AbortSignal.timeout(15000)
    });
    const result = await res.json();
    if (!res.ok || !result.ok) throw Error(result.code || 'offline');
    return result;
  }
  const release = () => post(shared ? 'closeAccount' : 'close').catch(()=>{});
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(joinTimer);
    watch.disconnect();
    removeEventListener('pagehide',close);
    chrome.runtime.onConnect.removeListener(join);
    if (link) release();
    port?.disconnect();
  }
  async function receive(msg) {
    if (closed || !valid()) return close();
    try {
      if (!link || !key) return;
      if (shared && msg.type === 'setAutoApprove' && typeof msg.enabled === 'boolean') {
        const r = await post('setAutoApprove',{autoApprove:msg.enabled});
        if (closed || !valid() || r.autoApprove !== msg.enabled) return close();
        port.postMessage({type:'autoApprove',enabled:r.autoApprove});
        return;
      }
      if (msg.type === 'pulse') {
        if (polling) return;
        polling = true;
        const r = await post(shared ? 'pollAccount' : 'poll',{busy:!!msg.busy});
        polling = false;
        if (closed || !valid()) return close();
        if (r.question) {
          route = {id:r.id,conv:shared ? r.conv : conv};
          port.postMessage({type:'request',...route,question:r.question,review:r.review,revision:msg.revision,
            title:r.title,agent:r.agent,fresh:r.fresh,follow:r.follow,autoApproved:r.autoApproved});
        } else port.postMessage({type:'state',id:r.id});
        return;
      }
      if (!route || route.id !== msg.id) return;
      const selected = route, id = selected.id;
      if (msg.type === 'confirm') {
        const r = await post('confirm',{...selected,confirm:true});
        if (closed || !valid() || r.id !== id || !r.confirmed) return close();
        port.postMessage({type:'confirmed',id});
      } else if (msg.type === 'prepared') {
        const r = await post('verify',selected);
        if (closed || !valid() || r.id !== id || !r.verified) return close();
        port.postMessage({type:'verified',id});
      } else if (msg.type === 'answer' || msg.type === 'failed') {
        const answer = msg.type === 'answer';
        const r = await post(answer ? 'answer' : 'fail',answer ? {...selected,answer:msg.answer} : {...selected,code:msg.code});
        if (selected === route) route = null;
        if (!closed && valid()) port.postMessage({type:'done',id,code:answer ? r.code || (r.more ? 'more':'saved') : msg.code});
      }
    } catch (err) {
      if (shared && err.message === 'stale' && msg.id) {
        if (route?.id === msg.id) route = null;
        // A withdrawal can cancel the request before our denial arrives.
        // Clear that one task even if the window is already finishing it.
        port.postMessage({type:'state',staleId:msg.id});
        return;
      }
      if (shared) port.postMessage({type:'revoked'});
      close();
    }
  }
  async function join(p) {
    if (p.name !== name || p.sender?.id !== chrome.runtime.id || port || closed) return;
    port = p;
    clearTimeout(joinTimer);
    chrome.runtime.onConnect.removeListener(join);
    p.onDisconnect.addListener(close);
    p.onMessage.addListener(receive);
    try {
      const result = shared ? await post('openAccount',{autoApprove:autoApprove === true}) : await post('open');
      link = result.link; key = result.key;
      if (!link || !key) return close();
      if (closed) { release(); return; }
      if (!valid()) return close();
      port.postMessage({type:'ready',autoApprove:result.autoApprove});
    } catch (e) {
      if (!closed) port.postMessage({type:e.message === 'occupied' ? 'occupied':'revoked'});
      close();
    }
  }
  return true;
}

// Account and single-conversation links belong to the service worker.
// Only presentation fields are published. Session keys stay in the ACC document.
function startGemini(s,{tabId,doc,nonce,restore:startup=false}) {
  let hub, hostRow, reconnecting = false, pendingAccount = false, changing = false, supported = true;
  let approvalRevision = 0;
  let server, row, acc, target, timer, task, ended = false, joined = false, search = 0;
  let state, detail, choices=[], autoApprove=false, remember=false, forgotten=false;
  function render(next=state, reason) {
    if (next!==state || reason!==undefined) detail=reason;
    state=next;
    const label = r => r && {title:r.title,conv:r.conv.slice(0,8)};
    s.publish({
      state,detail,ended,revision:approvalRevision,server,workspace:!!hub,active:!!row || pendingAccount || startup,
      account:!!hostRow,changing,supported,autoApprove,remember,forgotten,busy:!!task,
      choices:state==='choose' ? choices.map(label) : [], search,
      conversation:hub ? task?.title : row?.title, current:label(hub ? task : row),
      reviewId:state==='review' ? task.id : null,
      question:state==='review' ? task.question : '', agent:!!task?.agent
    });
  }
  async function find() {
    if (ended || row || pendingAccount) return;
    const n=++search;
    render('find');
    await profile.ready;
    server=profile.saved();
    const rows=server ? await profile.find(server,true).catch(()=>[]) : [];
    const hosts=server ? await profile.find(server,'workspace').catch(()=>[]) : [];
    if (ended || row || n!==search) return;
    choices=rows;
    hostRow=[...sessions.values()].some(other=>other!==s && other.workspace) ? null : hosts[0];
    if (startup) {
      if (!hostRow) return stop('offline');
      return connectAccount(true,false);
    }
    render(rows.length || hostRow ? 'choose':'missing');
  }
  function stop(reason) {
    if (ended) return;
    ended=true;
    s.armed=false;
    clearPendingGrant('gemini',s);
    clearInterval(timer);
    clearTimeout(joined);
    target?.disconnect(); acc?.disconnect();
    const pending=!!task;
    task=null;
    render(reason ? 'error':'closed',pending ? 'check':reason);
  }
  function listen(port, handler) {
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; stop('offline'); });
    port.onMessage.addListener(m => {
      if (!ended) { try { handler(m); } catch { stop('offline'); } }
    });
    return port;
  }
  async function connect(r) {
    if (pendingAccount || row || ended || r.server !== server || !tabId || !doc || !nonce) return;
    row = r;
    render('connecting');
    joined = setTimeout(() => stop('offline'), 20000);
    if (profile.saved() !== server || !await profile.allowed(server)) return stop('offline');
    const name = crypto.randomUUID();
    const [x] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [doc] },
      world: 'ISOLATED', func: installGeminiTab, args: [name, nonce] });
    if (x?.result === 'login' || x?.result === 'unavailable') return stop(x.result);
    if (ended || x?.result !== 'ok' || x.frameId !== 0) return stop('offline');
    target = listen(chrome.tabs.connect(tabId, { documentId: doc, name }), fromTarget);
  }
  async function bind() {
    const name = crypto.randomUUID();
    const [x] = await chrome.scripting.executeScript({target:{tabId:row.tabId,documentIds:[row.doc]},
      world:'ISOLATED',func:geminiBridge,args:[server,hub ? null : row.conv,name,!!hub && autoApprove]});
    if (ended || !x?.result || x.frameId !== 0 || profile.saved() !== server) return stop('offline');
    const port = chrome.tabs.connect(row.tabId,{documentId:row.doc,name});
    acc = port;
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (acc !== port || ended) return;
      if (!hub || task) return stop('offline');
      acc = null;
      clearInterval(timer);
      clearTimeout(joined);
      void restore().catch(()=>stop('offline'));
    });
    port.onMessage.addListener(m => {
      if (acc === port && !ended) { try { fromAcc(m); } catch { stop('offline'); } }
    });
  }
  async function restore() {
    if (reconnecting) return stop('offline');
    reconnecting = true;
    render('connecting','reconnect');
    for (let i=0; i<20 && !ended; ++i) {
      await new Promise(resolve=>setTimeout(resolve,1250));
      const [host] = await profile.find(server,'workspace');
      if (!host || ended) continue;
      row = host;
      reconnecting = false;
      joined = setTimeout(()=>stop('offline'),20000);
      return bind();
    }
    stop('offline');
  }

  async function connectAccount(restoreAccount, allow) {
    if (!hostRow || row || ended || pendingAccount || !tabId || !doc || !nonce) return;
    if ([...sessions.values()].some(other=>other!==s && other.workspace)) return stop('occupied');
    s.armed=false;
    clearPendingGrant('gemini',s);
    pendingAccount=s.workspace=true;
    row=hostRow;
    remember=restoreAccount===true;
    autoApprove=allow===true;
    render('connecting','identity');
    try {
      let expected='';
      if (!await chrome.permissions.contains(geminiGrant)) return stop('offline');
      if (startup) {
        const binding=(await chrome.storage.local.get(rememberKey))[rememberKey];
        if (!binding?.fingerprint || binding.server!==server) return stop('offline');
        expected=binding.fingerprint;
        autoApprove=binding.autoApprove===true;
      }
      hub=await createGeminiWorkspace(server,tabId,doc,nonce,expected);
      if (ended) return;
      joined=setTimeout(()=>stop('offline'),20000);
      await bind();
    } catch (err) { stop(err.message==='identity' ? 'identity':'offline'); }
    finally { pendingAccount=false; }
  }
  function updateApproval(enabled) {
    if (!hub || !acc || ended || changing || !supported || enabled===autoApprove) return;
    changing=true;
    autoApprove=enabled;
    if (!autoApprove) {
      ++approvalRevision;
      hub.remember(remember,false).catch(()=>stop('offline'));
    }
    render();
    acc.postMessage({type:'setAutoApprove',enabled:autoApprove});
  }
  function releaseTarget() {
    if (!hub) return;
    const old = target;
    target = null;
    old?.disconnect();
  }
  function failTask(code) {
    if (!task || task.finishing || !acc || ended) return;
    task.finishing = true;
    acc.postMessage({type:'failed',id:task.id,code});
  }
  function fromTarget(m) {
    if (m.type === 'attached') {
      if (!hub && !acc) return void bind().catch(()=>stop('offline'));
      if (hub && task && !task.finishing) target.postMessage({type:'prepare',id:task.id,question:task.question});
      return;
    }
    if (!task || task.finishing || task.id !== m.id || !acc) return;
    if (m.type === 'prepared') acc.postMessage({type:'prepared',id:m.id});
    else if (m.type === 'answer' || m.type === 'failed') {
      const original = task;
      original.finishing = true;
      const deliver = () => { if (!ended && task === original) acc.postMessage(m); };
      if (!hub || m.type !== 'answer') return deliver();
      original.save(m.path).then(deliver,()=>{
        if (!ended && task === original) acc.postMessage({type:'failed',id:m.id,code:'thread'});
      });
    }
  }
  function prepare() {
    render('sending');
    if (!hub) return target.postMessage({type:'prepare',id:task.id,question:task.question});
    const current = task, live = () => task === current && !current.finishing && !ended;
    hub.connect(current,live).then(({port,save})=>{
      if (!live()) return port.disconnect();
      target = port;
      current.save = save;
      port.onDisconnect.addListener(()=>{
        void chrome.runtime.lastError;
        if (target === port && live()) failTask('changed');
      });
      port.onMessage.addListener(m=>{
        if (target === port && live()) { try { fromTarget(m); } catch { failTask('uncertain'); } }
      });
    }).catch(err=>{
      if (live()) failTask(['identity','thread','unavailable','offline'].includes(err.message) ? err.message : 'uncertain');
    });
  }
  function pulse() {
    if (!acc || ended) return;
    try {
      acc.postMessage({type:'pulse',busy:!!task || changing,revision:approvalRevision});
      if (task && !task.finishing) target?.postMessage({type:'pulse'});
    } catch { stop('offline'); }
  }

  function fromAcc(m) {
    if (m.type==='occupied') return stop('occupied');
    if (m.type==='revoked') {
      if (hub) hub.remember(false).catch(()=>{});
      return stop('offline');
    }
    if (m.type==='autoApprove' && hub && changing) {
      if (m.enabled!==autoApprove) return stop('offline');
      changing=false;
      hub.remember(remember,autoApprove).catch(()=>stop('offline'));
      render();
      pulse();
      return;
    }
    if (m.type==='ready') {
      clearTimeout(joined);
      if (hub) {
        changing=false;
        supported=typeof m.autoApprove==='boolean';
        if (supported && m.autoApprove!==autoApprove) return stop('offline');
        autoApprove=m.autoApprove===true;
        hub.remember(remember,autoApprove).catch(()=>stop('offline'));
      }
      render('ready');
      timer = setInterval(pulse,1500);
      pulse();
    } else if (m.type === 'request') {
      if (task) return stop('offline');
      task = m;
      // A delayed poll from before a withdrawal cannot type into Gemini,
      // even if the user has already switched automatic approval back on.
      if (m.autoApproved && (!hub || !autoApprove || m.revision !== approvalRevision))
        return failTask('denied');
      if (m.agent && !m.review && !m.autoApproved)
        return failTask('denied');

      if (m.review) render('review');
      else prepare();
    } else if (m.type === 'state' && task && (m.staleId ? m.staleId === task.id : !task.finishing && m.id !== task.id)) {
      if (!hub) return stop('offline');
      releaseTarget();
      task = null;
      render('ready','stopped');
    } else if (m.type === 'confirmed' && task?.review && task.id === m.id) {
      task.review = false;
      prepare();
    } else if (m.type === 'verified' && task && task.id === m.id && !task.sent) {
      task.sent = true;
      target.postMessage({type:'send',id:task.id});
      render('working');
    } else if (m.type === 'done' && task && task.id === m.id) {
      releaseTarget();
      task = null;

      if (m.code==='saved' || m.code==='more') render(m.code);
      else render('error',m.code || 'check');
    }
  }
  s.stop=stop;
  s.original=async()=>{
    const [r]=await chrome.scripting.executeScript({
      target:{tabId,documentIds:[doc]}, world:'ISOLATED', args:[nonce],
      func: seal=>location.origin==='https://gemini.google.com' && globalThis.accGeminiSelection?.nonce===seal &&
        globalThis.accGeminiSelection.href===location.href
    });
    return r?.frameId===0 && r.result===true;
  };
  s.command=async m=>{
    if (ended) return;
    if (m.type==='retry') return find();
    if (m.type==='armAccount' && state==='choose' && m.search===search && hostRow)
      return armPendingGrant({kind:'gemini',session:s,options:{remember:m.remember,autoApprove:m.autoApprove,search:m.search}});
    if (m.type==='account' && state==='choose' && m.search===search) return connectAccount(m.remember,m.autoApprove);
    if (m.type==='choose' && state==='choose' && m.search===search && choices[m.index]) return connect(choices[m.index]);
    if (m.type==='auto' && typeof m.enabled==='boolean' && m.revision===approvalRevision) return updateApproval(m.enabled);
    if (m.type==='forgetThreads' && hub && !task && !changing) {
      remember=false;
      updateApproval(false);
      await hub.remember(false);
      await hub.forget();
      forgotten=true;
      return render();
    }
    if (m.type==='end') {
      stop();
      if (hub || s.workspace) {
        await chrome.storage.session.set({[openedKey]:true});
        await chrome.storage.local.remove(rememberKey);
      }
      return;
    }
    if (state!=='review' || !task?.review || task.id!==m.reviewId) return;
    if (m.type==='approve') {
      render('approving');
      acc.postMessage({type:'confirm',id:task.id});
    } else if (m.type==='deny') {
      task.finishing=true;
      render('declining');
      acc.postMessage({type:'failed',id:task.id,code:'denied'});
    }
  };
  s.addressChanged=()=>{
    if (!row) find().catch(()=>stop('offline'));
    else if (profile.saved()!==server) stop('offline');
  };
  s.checkAccess=async()=>{
    if (hub && !await chrome.permissions.contains(geminiGrant) || server && !await profile.allowed(server)) stop('offline');
  };
  find().catch(()=>stop('offline'));
}
