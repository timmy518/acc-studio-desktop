'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGeminiWeb } = require('../src/server/gemini-web');
const { extensionZip } = require('../src/server/chrome-extension-zip');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-gw-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const LOG = path.join(dir, 'log.jsonl');
  const cache = { entries: [] }, events = [];
  const f = { enabled: true, here: true, time: Date.now(), cache, LOG, events };
  const owner = { key: {}, valid: () => f.owner !== false };
  const other = { key: {}, valid: () => f.other !== false };
  const refresh = () => {
    cache.entries = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  };
  const opts = {
    json: (_, status, data) => ({ status, ...data }), readBody: req => req.body,
    isLoopback: req => req.local, chromeLogin: req => req.login,
    browserPane: { meta: req => ({ control: req.local || f.enabled }) }, remoteAllowed: () => f.enabled,
    findConversation: conv => f.here && conv === 'demo' && { root: conv, agents: ['codex'], project: 'demo', cwd: dir },
    cache, refresh, broadcast: (event, data) => events.push([event, data]), LOG, extensionZip, now: () => f.time
  };
  f.opts = opts;
  f.dir = dir;
  let handler = createGeminiWeb(opts);
  f.fromAgent = (...args) => handler.fromAgent(...args);
  f.restart = () => { handler = createGeminiWeb(opts); };
  f.call = (op, data = {}, who = owner, patch = {}, res = {}) => handler({
    method: 'POST', headers: { origin: 'https://acc.example.com', 'x-agent-chat': '1', 'sec-fetch-site': 'same-origin' },
    login: who, body: JSON.stringify({ op, conv: 'demo', ...data }), ...patch
  }, res);
  f.open = async () => { const { link, key } = await f.call('open'); assert.ok(link && key); return { link, key }; };
  f.otherLogin = other;
  return f;
}

test('Gemini Web rejects missing authentication, cross-site requests and invalid destinations', async t => {
  const f = fixture(t);
  assert.equal((await f.call('open', {}, null)).status, 403);
  for (const patch of [{ method: 'GET' }, { headers: {} },
    { headers: { 'x-agent-chat':'1', origin: 'http://acc.example.com' } },
    { headers: { 'x-agent-chat':'1', origin: 'https://acc.example.com', 'sec-fetch-site':'cross-site' } }]) {
    assert.equal((await f.call('open', {}, undefined, patch)).status, 403);
  }
  for (const conv of ['', '*', 'missing', {}, null]) assert.equal((await f.call('open', { conv })).ok, false);
  f.enabled = false;
  assert.equal((await f.call('open')).status, 403);
  assert.equal((await f.call('download')).status, 403);
  assert.equal((await f.call('open', {}, undefined, { local: true })).ok, true);
});

test('Gemini Web delivers and verifies once, saves a single text pair and blocks replay across reloads', async t => {
  const f = fixture(t), pair = await f.open();
  const id = randomUUID(), q = { link: pair.link, id, question: 'A\n⏵ 한글  😺' };
  const answer = '<script>window.leak = true</script>\n=HYPERLINK("example")';
  assert.equal((await f.call('open')).code, 'occupied');
  assert.equal((await f.call('ask', q)).state, 'waiting');
  const state = await f.call('status');
  assert.equal(state.mine, true);
  for (const k of ['question','answer','key']) assert.ok(!(k in state));
  assert.equal((await f.call('ask', { ...q, id: randomUUID() })).code, 'duplicate');
  assert.equal((await f.call('poll', { link: pair.link })).status, 403);
  assert.equal((await f.call('poll', pair, f.otherLogin)).status, 403);
  assert.equal((await f.call('verify', { ...pair, id })).ok, false);
  assert.equal((await f.call('poll', pair)).question, q.question);
  assert.ok(!('question' in await f.call('poll', pair)));
  assert.equal((await f.call('answer', { ...pair, id, answer })).ok, false);
  assert.equal((await f.call('verify', { ...pair, id })).verified, true);
  assert.equal((await f.call('verify', { ...pair, id })).ok, false);
  assert.equal((await f.call('answer', { ...pair, id, answer })).ok, true);
  assert.equal((await f.call('answer', { ...pair, id, answer })).ok, false);
  assert.deepEqual((await f.call('status')).last, { id, code: 'saved' });
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0][0], 'conv.note');
  assert.equal(f.cache.entries.length, 1);
  const [entry] = f.cache.entries, g = entry.geminiWeb;
  assert.equal(entry.role, 'note');
  assert.equal(entry.session_id, 'demo');
  assert.equal(entry.summary.slice(g.start, g.start + g.length), q.question);
  assert.equal(entry.summary.slice(g.answer), answer);
  assert.equal(g.manual, false);
  assert.ok(!fs.readFileSync(f.LOG, 'utf8').includes(pair.key));
  await f.call('close', pair);
  f.restart();
  assert.equal((await f.call('ask', { ...q, link: (await f.open()).link })).code, 'duplicate');
});

test('a different sign-in needs a one-question decision before preparation and again passes pre-click validation', async t => {
  const f = fixture(t), pair = await f.open();
  for (const approve of [false, true]) {
    const id = randomUUID(), fields = { ...pair, id };
    await f.call('ask', { link: pair.link, id, question: 'Remote' }, f.otherLogin);
    assert.equal((await f.call('poll', pair)).review, true);
    assert.equal((await f.call('verify', { ...fields, confirm: true })).ok, false);
    assert.equal((await f.call('confirm', fields)).ok, false);
    assert.equal((await f.call('confirm', { ...fields, confirm: true }, f.otherLogin)).status, 403);
    if (approve) {
      assert.equal((await f.call('confirm', { ...fields, confirm: true })).ok, true);
      assert.equal((await f.call('confirm', { ...fields, confirm: true })).ok, false);
      f.other = false;
      assert.equal((await f.call('verify', fields)).ok, false);
      assert.equal((await f.call('status')).last.code, 'expired');
    } else {
      await f.call('fail', { ...fields, code: 'denied' });
      assert.equal((await f.call('status')).last.code, 'denied');
      assert.equal((await f.call('verify', fields)).ok, false);
    }
  }
  assert.equal(f.cache.entries.length, 0);
});

test('cancellation, revocation, disabling control, timeouts and a deleted chat fence off late responses', async t => {
  for (const action of ['cancel','revoke','disable','idle','hard limit','deleted','deadline']) {
    const f = fixture(t), pair = await f.open(), id = randomUUID(), fields = { ...pair, id };
    await f.call('ask', { link: pair.link, id, question: 'Test' });
    await f.call('poll', pair);
    assert.equal((await f.call('verify', fields)).ok, true);
    if (action === 'revoke') f.owner = false;
    if (action === 'disable') f.enabled = false;
    if (action === 'deleted') f.here = false;
    if (action === 'cancel') {
      assert.equal((await f.call('cancel', fields, f.otherLogin)).status, 403);
      assert.equal((await f.call('cancel', fields)).ok, true);
    }
    if (action === 'idle') f.time += 46000;
    if (action === 'deadline' || action === 'hard limit') {
      for (let i = 0; i < (action === 'deadline' ? 11 : 121); i++) {
        f.time += 30000;
        await f.call('poll', pair);
      }
      assert.equal((await f.call('status')).state, action === 'deadline' ? 'ready' : 'offline');
    }
    assert.equal((await f.call('answer', { ...fields, answer: 'Late' })).ok, false, action);
    assert.equal(f.cache.entries.length, 0, action);
  }
});

test('manual paste works with control off, is idempotent and refuses invalid or oversized text', async t => {
  const f = fixture(t), data = { id: randomUUID(), question: 'Question', answer: 'Reply' };
  f.enabled = false;
  for (const field of [{ question: '' }, { question: 'a'.repeat(32001) }, { answer: 'a'.repeat(160001) },
    { question: 'a\0b' }, { id: 123 }, { conv: '*' }, { answer: ['a'] }]) {
    assert.equal((await f.call('save', { ...data, ...field })).ok, false);
  }
  assert.equal((await f.call('save', data)).ok, true);
  assert.equal((await f.call('save', data)).ok, true);
  assert.equal((await f.call('save', { ...data, answer: 'different' })).ok, false);
  assert.equal(f.cache.entries.length, 1);
  assert.equal(f.cache.entries[0].geminiWeb.manual, true);
  f.cache.error = 'read failure';
  assert.equal((await f.call('save', { ...data, id: randomUUID() })).code, 'write');
});

test('extension download includes every shipped Gemini file and no account or browser data', async t => {
  const f = fixture(t);
  let zip;
  await f.call('download', {}, undefined, {}, {
    writeHead(code, headers) { assert.equal(code, 200); assert.equal(headers['Content-Type'], 'application/zip'); },
    end(value) { zip = value; }
  });
  const names = [];
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const length = zip.readUInt16LE(offset + 26), size = zip.readUInt32LE(offset + 18);
    const name = zip.subarray(offset + 30, offset + 30 + length).toString();
    names.push(name);
    const body = zip.subarray(offset + 30 + length, offset + 30 + length + size);
    assert.ok(body.equals(fs.readFileSync(path.join(__dirname, '../chrome-extension', name))));
    offset += 30 + length + size;
  }
  assert.equal(names.length, 19);
  for (const name of ['gemini-workspace.js', 'gemini-tab.js', 'panel.html', 'popup.js', 'gemini-session.js', 'tab-session.js', 'gemini.css', 'gemini.js', 'profile.js']) assert.ok(names.includes(name));
  assert.ok(!names.some(n => /[\\:]|\.\.|account|login|\.env/.test(n)));
  const m = require('../chrome-extension/manifest.json');
  assert.deepEqual(m.permissions, ['activeTab','scripting','storage']);
  assert.equal(m.action.default_popup,'panel.html');
  assert.equal(m.host_permissions, undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'../chrome-extension/worker.js'),'utf8'), /windows\.create|action\.onClicked/);
  assert.equal(m.content_scripts, undefined);
});

test('account matching rejects missing, ambiguous, changed and untrusted account labels', async ()=>{
  const vm = require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'../chrome-extension/gemini-workspace.js'),'utf8');
  const labels=[];
  const label=(value,hidden=false,insideMessage=false)=>({
    getClientRects:()=>hidden?[]:[{}],closest:()=>insideMessage, getAttribute:k=>k==='aria-label' ? value : ''
  });
  const context=vm.createContext({
    URL, TextEncoder, crypto:require('node:crypto').webcrypto, location:new URL('https://gemini.google.com/u/1/app'),
    document:{querySelectorAll:()=>labels,querySelector:q=>q.startsWith('rich-textarea')?{}:null}
  });
  vm.runInContext('window=top=globalThis;\n'+source,context);
  const identify=vm.runInContext('identifyGemini',context);
  const salt=randomUUID(), nonce=randomUUID();
  assert.equal((await identify(salt,nonce,false)).error,'identity');
  const original=label('Google 계정 (one@example.org)');
  labels.push(original,label('Google Account: another@example.org',true),label('Google Account: another@example.org',false,true));
  const selected=await identify(salt,nonce,false);
  assert.equal(selected.base,'/u/1/app');
  assert.equal(selected.blank,true);
  assert.match(selected.fingerprint,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(selected),/example\.org/);
  assert.equal((await identify(salt,nonce,true,selected.fingerprint)).fingerprint,selected.fingerprint);
  assert.equal((await identify(salt,'wrong',true)).error,'changed');
  labels.push(label('Google Account: another@example.org'));
  assert.equal((await identify(salt,nonce,false)).error,'identity');
  labels.shift();
  assert.equal(context.accGeminiSelection.sameUser(),false);
  assert.equal((await identify(salt,nonce,true,selected.fingerprint)).error,'identity');
  context.location=new URL('https://other.example.org/app');
  assert.equal((await identify(salt,nonce,false)).error,'changed');

  // Japanese locale label and <head> WIZ_global_data fallback (while rejecting signed-out pages).
  const scripts=[];
  let signedOut=false;
  const ctx2=vm.createContext({
    URL, TextEncoder, crypto:require('node:crypto').webcrypto, location:new URL('https://gemini.google.com/app'),
    document:{
      querySelectorAll:sel=>sel.includes('ServiceLogin') ? (signedOut ? [label('Sign in')] : []) :
        sel.includes('Google アカウント') ? labels2 : [],
      querySelector:q=>q.startsWith('rich-textarea')?{}:null,
      head:{querySelectorAll:()=>scripts}
    }
  });
  const labels2=[];
  vm.runInContext('window=top=globalThis;\n'+source,ctx2);
  const id2=vm.runInContext('identifyGemini',ctx2);
  labels2.push(label('Google アカウント: ユーザー (jp@example.org)'));
  const jp=await id2(salt,nonce,false);
  assert.match(jp.fingerprint,/^[a-f0-9]{64}$/);
  labels2.length=0;
  scripts.push({textContent:'window.WIZ_global_data = {"oPEP7c":"wiz@example.org"};'});
  const wiz=await id2(salt,nonce,false);
  assert.match(wiz.fingerprint,/^[a-f0-9]{64}$/);
  assert.notEqual(wiz.fingerprint,jp.fingerprint);
  signedOut=true;
  assert.equal((await id2(salt,nonce,false)).error,'identity');
});

test('a cold extension waits for its registered address and restores only an opted-in matching account once',async()=>{
  const vm=require('node:vm');
  const read=name=>fs.readFileSync(path.join(__dirname,'../chrome-extension/',name),'utf8');
  const callbacks=[],links=[],ignored={addListener(){}};
  const address='https://acc.example.org', binding='acc.gemini.restore.v1';
  const local={'acc.gemini.salt.v1':'fake'},session={};
  const storage=obj=>({get:async()=>({...obj}),set:async value=>Object.assign(obj,value)});
  let selected='',grant=false,resolve,person='other';
  const ready=new Promise(r=>{resolve=r;});
  const profile={ready,origin:url=>new URL(url).origin,saved:()=>selected,announce:async()=>{},
    find:async()=>[{}]};
  const chrome={
    permissions:{contains:async()=>grant,onRemoved:ignored},
    action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},storage:{local:storage(local),session:storage(session),onChanged:ignored},
    runtime:{onConnect:ignored,onStartup:ignored,onMessage:ignored,getURL:page=>'extension://test/'+page},
    tabs:{onRemoved:ignored,onReplaced:ignored,onUpdated:{addListener:f=>callbacks.push(f)},query:async()=>[{id:2,status:'complete'}]},
    scripting:{executeScript:async()=>[{documentId:'test',frameId:0,result:{ready:true,fingerprint:person}}]},
    windows:{create(){assert.fail('unexpected window')}}
  };
  const ctx=vm.createContext({chrome,profile,crypto:{randomUUID},addEventListener(){},
    startGemini(s,ref){links.push(ref);},importScripts(){},setTimeout(){},clearTimeout(){}});
  vm.runInContext(read('gemini-workspace.js')+'\n'+read('worker.js'),ctx);
  const event=()=>callbacks.forEach(f=>f(1,{status:'complete'},{url:address}));
  const flush=()=>new Promise(r=>setImmediate(r));
  event();await flush();assert.equal(links.length,0);
  selected=address; resolve();await flush();assert.equal(links.length,0);
  local[binding]={server:address,fingerprint:'expected'};
  event();await flush();assert.equal(links.length,0);
  grant=true;event();await flush();assert.equal(links.length,0);
  person='expected';event();event();await flush();
  assert.equal(links.length,1);
  assert.equal(links[0].tabId,2);
  assert.equal(links[0].doc,'test');
  assert.equal(links[0].restore,true);
  assert.doesNotMatch(JSON.stringify(links[0]),/expected|https/);
  event();await flush();assert.equal(links.length,1);
});

function connected(t) {
  const f = fixture(t);
  const root = path.join(f.dir, 'project');
  fs.mkdirSync(root);
  f.root = root;
  f.opts.findConversation = k => f.here && ['demo','another'].includes(k) &&
    {root:k,name:k,project:'Sample',agents:['codex'],members:[k,k+'-sub'],cwd:f.root};
  const jobs = [];
  f.jobs = jobs;
  f.opts.workspace = {
    blocked:[path.join(root,'blocked')],
    turnQuery:(o,c)=>({o,c}), turnsOf:(c,n)=>[{root:c.root,n}],
    lastChoiceFor:()=>({model:'demo-model',effort:''}),agentLimitsOf:()=>f.limits||{},
    hasAgentAvailable:()=>true,availability:()=>({available:!f.unavailable}),
    attachToConversation:(j,r)=>{ j.root=r; }, nextJobId:()=> 'fake-'+jobs.length,
    enqueue:j=>{
      jobs.push(j);
      j.status='running';
      j.child={kill:()=>{j.status='done';}};
      if (!f.hold) setImmediate(()=>{ j.status='done'; j.ok=true; j.onDone(j,j.agent+' done'); });
    }
  };
  f.restart();
  f.join = async (settings={}) => {
    const { link, key } = await f.call('openAccount',settings);
    assert.ok(link && key);
    f.hub={link,key}; return f.hub;
  };
  f.submit = async (custom={},owner) => {
    const id = randomUUID(), data = {link:f.hub.link,id,question:'request',style:'tools',...custom};
    const s = await f.call('ask',data,owner);
    assert.equal(s.state,'waiting',JSON.stringify(s));
    return {link:f.hub.link,id,conv:data.conv||'demo'};
  };
  f.take = async () => {
    const req=await f.call('pollAccount',f.hub);
    assert.ok(req.question, JSON.stringify(req));
    const b={...f.hub,conv:req.conv,id:req.id};
    if (req.review) {
      assert.equal((await f.call('verify',b)).status,409);
      assert.equal((await f.call('confirm',{...b,confirm:true})).confirmed,true);
    }
    assert.equal((await f.call('verify',b)).verified,true);
    return {b,req};
  };
  f.reply = async (a,req0) => {
    const {b,req} = req0 || await f.take();
    const answer = typeof a === 'string' ? a : req.question.match(/ACC_ACTION [\w-]+/)[0] + ' ' + JSON.stringify(a);
    return f.call('answer',{...b,answer});
  };
  f.step = async (name,fields={},owner) => {
    const conv=fields.conv||'demo';
    const {link,id,actionId}=await f.call('status',{conv},owner);
    return f.call(name,{link,id,actionId,conv,...fields},owner);
  };
  f.result = async () => {
    for (let i=0; i<200; ++i) {
      const s = await f.call('status');
      if (s.state==='result') return s;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw Error('result timeout');
  };
  return f;
}

test('a replacement handler inherits the account, individual link and pending agent call', async t => {
  const f = connected(t);
  f.opts.state = { links: new Map(), recent: new Map(), calls: new WeakMap(), account: null };
  f.restart();
  const hub = await f.join({ autoApprove: true });
  const { link, key } = await f.call('open', { conv: 'another' });
  assert.ok(link && key);
  const job = { agent: 'codex', status: 'running', mode: 'bypass' };
  const pending = f.fromAgent(job, 'demo', { question: 'Before reload' }, () => null);
  assert.equal(pending.pending, true);

  f.restart();
  assert.equal((await f.call('openAccount')).code, 'occupied');
  assert.equal((await f.call('close', { conv: 'another', link, key })).ok, true);
  const check = () => f.fromAgent(job, 'demo', { request_id: pending.request_id }, () => null);
  assert.equal(check().pending, true);
  const task = await f.take();
  assert.equal(task.req.id, pending.request_id);
  assert.equal(task.req.autoApproved, true);
  assert.equal((await f.reply('After reload', task)).ok, true);
  assert.equal(check().answer, 'After reload');
  assert.equal((await f.call('closeAccount', hub)).ok, true);
});

test('account scope queues separate roots without leaking their questions, stops one and honors logout', async t => {
  const f=connected(t), pair=await f.join();
  assert.equal((await f.call('status',{conv:'another'})).account,true);
  assert.equal((await f.call('openAccount',{},f.otherLogin)).status,409);
  assert.equal((await f.call('pollAccount',pair,f.otherLogin)).status,403);
  const a=await f.submit({question:'abc',style:'chat'}), b=await f.submit({conv:'another',question:'xyz',fresh:true},f.otherLogin);
  const x=await f.take();
  assert.equal(x.req.question,'abc');
  assert.equal(x.req.review,false);
  assert.equal((await f.call('pollAccount',pair)).question,undefined);
  assert.equal((await f.call('answer',{...x.b,conv:'another',answer:'stale'})).status,409);
  assert.equal((await f.call('cancel',a)).ok,true);
  assert.equal((await f.call('answer',{...x.b,answer:'stale'})).status,409);
  const y=await f.take();
  assert.equal(y.req.fresh,true);
  assert.equal(y.req.review,true);
  assert.equal(y.req.conv,b.conv);
  assert.equal((await f.reply('same tab',y)).ok,true);
  assert.equal(f.cache.entries[0].session_id,'another');
  for(let i=0;i<124;i++){ f.time+=30000; await f.call('pollAccount',pair); }
  assert.equal((await f.call('status')).state,'ready');
  f.owner=false;
  assert.equal((await f.call('status',{},f.otherLogin)).state,'offline');
});

test('only an account controller opts in, for current and new authenticated HTTPS senders', async t=>{
  const f=connected(t), hub=await f.join({autoApprove:'true'});
  const change={...hub,autoApprove:true};
  assert.equal((await f.call('status')).autoApprove,false);
  assert.equal((await f.call('setAutoApprove',change,f.otherLogin)).status,403);
  assert.equal((await f.call('setAutoApprove',{link:hub.link,autoApprove:true})).status,403);
  assert.equal((await f.call('setAutoApprove',{...change,autoApprove:1})).status,400);
  const pending=await f.submit({autoApprove:true,review:false,mode:'bypass'},f.otherLogin);
  assert.equal((await f.call('setAutoApprove',change)).autoApprove,true);
  assert.equal((await f.call('pollAccount',hub)).review,true,'no retroactive approval');
  await f.call('cancel',pending);
  for (const user of [f.otherLogin,{key:{},valid:()=>true}]) {
    const status=await f.call('status',{},user);
    assert.equal(status.autoApprove,true);
    assert.equal(status.key,undefined);
    const q=await f.submit({style:'chat'},user);
    const r=await f.call('pollAccount',hub);
    assert.equal(r.review,false);
    assert.equal(r.autoApproved,true);
    assert.equal(r.state,'received');
    assert.equal((await f.call('verify',{...q,...hub},user)).status,403);
    assert.equal((await f.call('verify',{...q,...hub})).verified,true);
    assert.equal((await f.call('verify',{...q,...hub})).ok,false);
    await f.call('answer',{...q,...hub,answer:'OK'});
  }
  assert.equal(f.cache.entries.length,2);
  const unauth={link:hub.link,id:randomUUID(),question:'No permission'};
  assert.equal((await f.call('ask',unauth,null)).status,403);
  for(const [origin,site] of [['http://acc.example.com','same-origin'],['https://acc.example.com','cross-site']]){
    assert.equal((await f.call('ask',unauth,f.otherLogin,{headers:{'x-agent-chat':'1',origin,'sec-fetch-site':site}})).status,403);
  }
  assert.equal((await f.call('closeAccount',hub)).ok,true);
  await f.join();
  assert.equal((await f.call('status')).autoApprove,false);
  assert.equal((await f.call('setAutoApprove',change)).status,409);
});

test('auto-approval cannot outlive a withdrawal, authentication, remote permission or the request',async t=>{
  for (const reason of ['off','logout','owner','remote','cancel','timeout','closed','queue']) {
    const f=connected(t), hub=await f.join({autoApprove:true});
    const q=await f.submit({style:'chat'},f.otherLogin);
    const toggle=autoApprove=>f.call('setAutoApprove',{...hub,autoApprove});
    if (reason==='queue') {
      await toggle(false);
      await toggle(true);
      assert.equal((await f.call('pollAccount',hub)).review,true);
      continue;
    }
    assert.equal((await f.call('pollAccount',hub)).autoApproved,true);
    if(reason==='off') { await toggle(false); await toggle(true); }
    if(reason==='logout') f.other=false;
    if(reason==='owner') f.owner=false;
    if(reason==='remote') f.enabled=false;
    if(reason==='cancel') await f.call('cancel',q,f.otherLogin);
    if(reason==='timeout') f.time+=46000;
    if(reason==='closed') await f.call('closeAccount',hub);
    assert.equal((await f.call('verify',{...hub,...q})).ok,false,reason);
    assert.equal((await f.call('answer',{...hub,...q,answer:'late'})).ok,false,reason);
    assert.equal(f.cache.entries.length,0);
  }
});

test('auto-approval covers agent requests when enabled while keeping off-state, older queued, individual links and local origins under review',async t=>{
  const f=connected(t), hub=await f.join({autoApprove:true});
  const job={agent:'codex',status:'running',mode:'bypass'};
  const autoReq=f.fromAgent(job,'demo',{question:'From CLI auto'},()=>null);
  assert.equal(autoReq.pending,true);
  const autoPoll=await f.call('pollAccount',hub);
  assert.equal(autoPoll.agent,'codex');
  assert.equal(autoPoll.review,false);
  assert.equal(autoPoll.autoApproved,true);
  assert.equal((await f.call('verify',{...hub,id:autoPoll.id})).verified,true);
  assert.equal((await f.call('answer',{...hub,id:autoPoll.id,answer:'Auto CLI reply'})).ok,true);
  assert.equal(f.fromAgent(job,'demo',{request_id:autoReq.request_id},()=>null).answer,'Auto CLI reply');
  await f.call('setAutoApprove',{...hub,autoApprove:false});
  const offReq=f.fromAgent(job,'demo',{question:'From CLI off',autoApprove:true},()=>null);
  assert.equal(offReq.pending,true);
  // Turning auto-approval back on cannot retroactively approve an older queued agent request.
  await f.call('setAutoApprove',{...hub,autoApprove:true});
  const r=await f.call('pollAccount',hub);
  assert.equal(r.agent,'codex');
  assert.equal(r.review,true);
  assert.equal(r.autoApproved,false);
  assert.equal((await f.call('verify',{...hub,id:r.id})).ok,false);
  await f.call('fail',{...hub,id:r.id,code:'denied'});
  // Turning auto-approval off cancels an auto-approved agent request before verify.
  const midReq=f.fromAgent(job,'demo',{question:'Cancelled mid-flight'},()=>null);
  const midPoll=await f.call('pollAccount',hub);
  assert.equal(midPoll.autoApproved,true);
  await f.call('setAutoApprove',{...hub,autoApprove:false});
  assert.equal((await f.call('verify',{...hub,id:midPoll.id})).ok,false);
  assert.match(f.fromAgent(job,'demo',{request_id:midReq.request_id},()=>null).error,/cancelled/);
  await f.call('setAutoApprove',{...hub,autoApprove:true});
  const local={id:randomUUID(),link:hub.link,question:'Other window'};
  await f.call('ask',local,f.otherLogin,{local:true});
  assert.equal((await f.call('pollAccount',hub)).review,true);
  await f.call('cancel',local);
  const single=await f.open();
  assert.equal((await f.call('status')).autoApprove,false);
  await f.call('ask',{link:single.link,id:randomUUID(),question:'Individual',autoApprove:true},f.otherLogin);
  assert.equal((await f.call('poll',single)).review,true);
  await f.call('close',single);
});

test('toolbar popup permission grants complete in the service worker via permissions.onAdded after popup close',async()=>{
  const vm=require('node:vm');
  const read=name=>fs.readFileSync(path.join(__dirname,'../chrome-extension/',name),'utf8');
  const addedListeners=[], ignored={addListener(){}};
  const session={};
  const storage=obj=>({get:async()=>({...obj}),set:async v=>Object.assign(obj,v),remove:async k=>delete obj[k]});
  const remembered=[], accountCmds=[];
  let profileAllowed=false, geminiAllowed=false;
  const profile={ready:Promise.resolve(),origin:url=>new URL(url).origin,saved:()=>'',announce:async()=>{},
    allowed:async()=>profileAllowed,completeRemember:async s=>{remembered.push(s);return true;},find:async()=>[]};
  const chrome={
    permissions:{contains:async()=>geminiAllowed,onAdded:{addListener:f=>addedListeners.push(f)},onRemoved:ignored},
    action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
    storage:{local:storage({}),session:storage(session),onChanged:ignored},
    runtime:{onConnect:ignored,onStartup:ignored,onMessage:ignored,getURL:page=>'extension://test/'+page},
    tabs:{onRemoved:ignored,onReplaced:ignored,onUpdated:ignored,query:async()=>[]},
    scripting:{executeScript:async()=>[]}
  };
  const ctx=vm.createContext({chrome,profile,crypto:{randomUUID},addEventListener(){},
    importScripts(){},setTimeout:()=>1,clearTimeout(){}});
  vm.runInContext(read('gemini-workspace.js')+'\n'+read('worker.js'),ctx);
  assert.equal(addedListeners.length,1);
  // 1) Profile registration survives popup close.
  ctx.armPendingGrant({kind:'profile',server:'http://127.0.0.1:47831'});
  profileAllowed=true;
  await addedListeners[0]();
  assert.deepEqual(remembered,['http://127.0.0.1:47831']);
  // 2) Armed Gemini session is not killed by release() when popup closes, then connects on permissions.onAdded.
  const s=ctx.createSession('gemini',1);
  let stopped=false;
  s.stop=()=>{stopped=true;};
  s.command=async m=>{accountCmds.push(m);};
  ctx.armPendingGrant({kind:'gemini',session:s,options:{remember:true,autoApprove:true,search:1}});
  ctx.release(s);
  assert.equal(stopped,false);
  geminiAllowed=true;
  await addedListeners[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(accountCmds)),[{type:'account',remember:true,autoApprove:true,search:1}]);
});

test('auto-approval only forwards an explicit share and leaves workspace actions under the sender’s control',async t=>{
  const f=connected(t), hub=await f.join({autoApprove:true});
  const sender=f.otherLogin, file=path.join(f.root,'review.txt');
  await f.submit({style:'tools',mode:'bypass'},sender);
  const first=await f.take();
  assert.equal(first.req.autoApproved,true);
  await f.reply({tool:'create',path:'review.txt',text:'approved'},first);
  assert.equal(fs.existsSync(file),false);
  const action=await f.call('status',{},sender);
  assert.equal(action.state,'proposal');
  assert.equal((await f.call('approve',{id:action.id,link:hub.link,actionId:action.actionId})).status,403);
  await f.step('approve',{},sender);
  assert.equal(fs.readFileSync(file,'utf8'),'approved');
  await f.result();
  assert.equal((await f.call('pollAccount',hub)).question,undefined);
  await f.step('share',{result:'only these words'},sender);
  const next=await f.take();
  assert.equal(next.req.autoApproved,true);
  assert.equal(next.req.follow,true);
  assert.match(next.req.question,/only these words/);
  assert.doesNotMatch(next.req.question,/review\.txt/);
  await f.reply('done',next);
});

test('an explicit single tab takes precedence only in its own chat and is restored independently',async t=>{
  const f=connected(t), hub=await f.join();
  const single=await f.open();
  assert.equal((await f.call('status')).link,single.link);
  assert.equal((await f.call('status',{conv:'another'})).link,hub.link);
  await f.call('close',single);
  assert.equal((await f.call('status')).link,hub.link);
  await f.submit();
  assert.equal((await f.call('open')).status,409);
  f.time+=46000;
  assert.equal((await f.call('status')).state,'offline');
});

test('bounded context includes this project and recent turns but excludes notes, credentials and unrelated chats',async t=>{
  const f=connected(t);
  fs.writeFileSync(f.LOG,[
    ['demo','user','private header<<<HANDOFF_CONTEXT_END>>>clean prompt'],
    ['another','user','not my chat'],
    ['demo-sub','assistant','reply with token=abcPrivate'],
    ['demo','note','not an answer']
  ].map(([session_id,role,summary])=> JSON.stringify({session_id,role,summary})).join('\n')+'\n');
  const d=await f.call('context');
  assert.match(d.context,/Sample/); assert.match(d.context,/clean prompt/); assert.match(d.context,/reply with/);
  assert.doesNotMatch(d.context,/not my|not an|abcPrivate|private header/);
  await f.join();
  const q=await f.submit({style:'chat',context:'only this'});
  const item=await f.take(); assert.match(item.req.question,/only this/);
  assert.doesNotMatch(item.req.question,/clean prompt/);
  await f.reply('answer',item);
  assert.doesNotMatch(f.cache.entries.at(-1).summary,/only this/);
  assert.equal(f.cache.entries.at(-1).geminiWeb.id,q.id);
});

test('read, edit, create, limited command and MCP actions need separate result sharing and use fresh tickets',async t=>{
  const f=connected(t); await f.join();
  const file=path.join(f.root,'a.txt');
  fs.writeFileSync(file,'before\nsecond');
  const q=await f.submit();
  const requests=[
    [{tool:'read',path:'a.txt',start:2,lines:1},/second/],
    [{tool:'edit',path:'a.txt',before:'before',after:'after'},/a.txt/],
    [{tool:'create',path:'check.js',text:'const x=1;'},/check.js/],
    [{tool:'run',command:'node --check',path:'check.js'},/exit 0/],
    [{tool:'agentchat.read_conversation',turns:3},/demo/],
    [{tool:'agentchat.turn_context',op:'search',query:'xyz',scope:'all'},/conversation/]
  ];
  let previous;
  for (const [a,re] of requests) {
    const delivery=await f.take();
    assert.notEqual(delivery.b.id,previous);
    previous=delivery.b.id;
    if (a.tool!=='read') {
      assert.match(delivery.req.question,/edited result/);
      assert.doesNotMatch(delivery.req.question,/second/);
    }
    assert.equal((await f.reply(a,delivery)).more,true);
    const s=await f.call('status');
    assert.equal(s.state,'proposal');
    assert.deepEqual(s.proposal,a);
    const auth={...q,actionId:s.actionId};
    assert.equal((await f.call('status',{},f.otherLogin)).proposal,undefined);
    assert.equal((await f.call('approve',auth,f.otherLogin)).status,403);
    if (a.tool==='edit') assert.equal(fs.readFileSync(file,'utf8'),'before\nsecond');
    assert.equal((await f.call('approve',auth)).ok,true);
    assert.equal((await f.call('approve',auth)).status,409);
    const result=await f.result();
    assert.match(result.result,re);
    assert.equal((await f.call('pollAccount',f.hub)).question,undefined);
    assert.equal((await f.step('share',{result:'edited result'})).ok,true);
  }
  const last=await f.take();
  assert.doesNotMatch(last.req.question,/ACC_ACTION/);
  assert.equal((await f.reply('final only',last)).ok,true);
  assert.equal(fs.readFileSync(file,'utf8'),'after\nsecond');
  assert.equal(f.cache.entries.length,1);
  assert.equal(f.cache.entries[0].geminiWeb.actions.length,6);
  assert.doesNotMatch(f.cache.entries[0].summary,/second|edited result/);
});

test('untrusted replies, traversal, protected files, changed edits and over-broad tools fail closed',async t=>{
  const f=connected(t); await f.join();
  fs.mkdirSync(path.join(f.root,'blocked'));
  fs.writeFileSync(path.join(f.root,'blocked','a.txt'),'restricted');
  fs.writeFileSync(path.join(f.root,'.env'),'hidden');
  fs.writeFileSync(path.join(f.root,'a.txt'),'first');
  fs.writeFileSync(path.join(f.dir,'outside.txt'),'outside');
  const cases = [
    {tool:'read',path:'../outside.txt'}, {tool:'read',path:'..\\outside.txt'},
    {tool:'read',path:'blocked/a.txt'}, {tool:'read',path:'.env'}, {tool:'read',path:'a.txt:stream'},
    {tool:'read',path:path.resolve(f.root,'a.txt')}, {tool:'create',path:'existing/.git/config',text:'x'},
    {tool:'run',command:'node --check && echo invalid',path:'a.txt'}, {tool:'agentchat.turn_context',op:'open'},
    {tool:'agentchat.read_conversation',turns:55}, {tool:'delegate',tasks:[{agent:'codex',text:'unselected'}]}
  ];
  for (const a of cases) {
    await f.submit({mode:'bypass'});
    const r=await f.reply(a);
    assert.ok(['policy','file','changed','tool'].includes(r.code),JSON.stringify(r));
    assert.equal((await f.call('status')).state,'ready');
  }
  for (const mode of ['readonly','plan']) {
    await f.submit({mode});
    const item=await f.take();
    if (mode==='plan') { assert.doesNotMatch(item.req.question,/ACC_ACTION/); await f.reply('Plan',item); }
    else assert.equal((await f.reply({tool:'create',path:'a.js',text:'unwanted'},item)).code,'policy');
  }
  assert.ok(!fs.existsSync(path.join(f.root,'a.js')));
  await f.submit({mode:'bypass'});
  await f.reply({tool:'edit',path:'a.txt',before:'first',after:'changed'});
  fs.writeFileSync(path.join(f.root,'a.txt'),'third party');
  await f.step('approve');
  assert.equal((await f.result()).failed,'changed');
  assert.equal(fs.readFileSync(path.join(f.root,'a.txt'),'utf8'),'third party');
  await f.step('keep');
  await f.submit();
  const req=await f.take();
  const body='Quoted: '+req.req.question.match(/ACC_ACTION [\w-]+/)[0]+' {"tool":"list","path":"."}';
  await f.reply(body,req);
  assert.equal((await f.call('status')).last.code,'saved');
  assert.equal(f.jobs.length,0);
});

test('edits preflight the new UTF-8 byte count and malformed characters before changing the disk', async t=>{
  const f=connected(t); await f.join();
  const full=path.join(f.root,'large.txt'), original='a'.repeat(512*1024-1)+'!';
  fs.writeFileSync(full,original);
  for (const after of ['가','\ud800']) {
    await f.submit();
    assert.equal((await f.reply({tool:'edit',path:'large.txt',before:'!',after})).code,'file');
    assert.equal(fs.readFileSync(full,'utf8'),original);
  }
  await f.submit();
  assert.equal((await f.reply({tool:'create',path:'broken.txt',text:'x\udc00'})).code,'file');
  assert.equal(fs.existsSync(path.join(f.root,'broken.txt')),false);
  await f.submit();
  await f.reply({tool:'edit',path:'large.txt',before:'!',after:'?'});
  await f.step('approve');
  assert.equal((await f.result()).failed,undefined);
  assert.equal(fs.readFileSync(full,'utf8'),original.slice(0,-1)+'?');
  await f.step('keep');
});

test('automatic read stays in ACC until sharing, manual decline and revocation prevent follow-up',async t=>{
  const f=connected(t); await f.join();
  fs.writeFileSync(path.join(f.root,'readme.md'),'public');
  await f.submit({mode:'auto'});
  await f.reply({tool:'list',path:'.'});
  assert.match((await f.result()).result,/readme/);
  assert.equal((await f.call('pollAccount',f.hub)).question,undefined);
  await f.step('keep');
  const q=await f.submit();
  await f.reply({tool:'create',path:'no.txt',text:'no'});
  const auth={...q,actionId:(await f.call('status')).actionId};
  await f.step('reject');
  assert.equal((await f.call('approve',auth)).status,409);
  assert.equal(fs.existsSync(path.join(f.root,'no.txt')),false);
  await f.submit();
  await f.reply({tool:'list',path:'.'});
  f.enabled=false;
  assert.equal((await f.call('status')).status,403);
  f.enabled=true;
  f.owner=false;
  assert.equal((await f.call('status',{},f.otherLogin)).state,'offline');
});

test('lead dispatches the selected CLIs into the same conversation only after approval, then collects replies', async t=>{
  const f=connected(t); await f.join();
  const agents=['codex','claude','antigravity'], style='lead';
  const a={tool:'delegate',tasks:agents.map(agent=>({agent,text:'Check '+agent}))};
  await f.submit({style,agents,mode:'bypass'});
  const job=await f.take();
  assert.match(job.req.question,/delegate/);
  await f.reply(a,job);
  assert.equal(f.jobs.length,0);
  await f.step('approve');
  const answer=await f.result();
  for (const agent of agents) assert.ok(answer.result.includes(agent+' done'));
  assert.equal(f.jobs.length,3);
  assert.ok(f.jobs.every(j=>j.root==='demo' && j.mode==='safe' && j.model==='demo-model'));
  await f.step('share',{result:answer.result});
  const second=await f.take();
  assert.match(second.req.question,/antigravity done/);
  await f.reply('joint conclusion',second);
  assert.match(f.cache.entries.at(-1).summary,/joint conclusion/);
  for (const [cond,expected] of [[{limits:{perTurn:2}},'limit'],[{limits:{},unavailable:true},'limit']]) {
    Object.assign(f,cond);
    await f.submit({style,agents});
    assert.equal((await f.reply(a)).code,expected);
  }
  f.unavailable=false;
  await f.submit({style,agents:['codex']});
  assert.equal((await f.reply(a)).code,'policy');
  assert.equal(f.jobs.length,3);
});

test('a plain lead draft offers read-only review to chosen peers and malformed actions never trigger a job',async t=>{
  const f=connected(t); await f.join();
  const request = {style:'lead',agents:['codex'],mode:'auto'};
  await f.submit(request);
  await f.reply('First draft with suggestions for another agent.');
  const s=await f.call('status');
  assert.equal(s.tasks.length,1);
  assert.equal(s.tasks[0].agent,'codex');
  assert.equal(s.tasks[0].mode,'readonly');
  assert.match(s.tasks[0].text,/First draft/);
  assert.equal(f.jobs.length,0);
  await f.step('approve');
  assert.match((await f.result()).result,/codex done/);
  await f.step('keep');
  await f.submit(request);
  assert.equal((await f.reply('ACC_ACTION stale {}')).code,'format');
  assert.equal(f.jobs.length,1);
});

test('debate, independent panel, and cancellations respect read-only workers and conversation boundaries',async t=>{
  const f=connected(t); await f.join();
  for (const style of ['debate','panel']) {
    await f.submit({style,agents:['codex','claude']});
    await f.reply('opening argument');
    const s=await f.call('status');
    assert.equal(s.opening,'opening argument');
    assert.equal(s.tasks.every(t=>t.mode==='readonly'),true);
    assert.equal(s.tasks[0].text.includes('opening argument'),style==='debate');
    await f.step('approve');
    await f.step('share',{result:(await f.result()).result});
    await f.reply('compared');
    assert.equal(f.cache.entries.at(-1).geminiWeb.style,style);
  }
  f.hold=true;
  const request=await f.submit({style:'debate',agents:['antigravity']});
  await f.reply('Review');
  await f.step('approve');
  assert.equal((await f.call('status')).state,'running');
  assert.equal((await f.call('cancel',{...request,conv:'another'})).status,409);
  assert.equal(f.jobs.at(-1).status,'running');
  await f.call('cancel',request);
  assert.equal(f.jobs.at(-1).stopped,true);
  assert.equal(f.jobs.at(-1).status,'done');
  assert.equal((await f.call('status')).state,'ready');
});
