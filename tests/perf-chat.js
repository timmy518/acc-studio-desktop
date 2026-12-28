'use strict';
// Run with node tests/perf-chat.js. No browser, listeners or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname,'../web',name),'utf8').replace(/\r\n/g,'\n');
const ui = read('chat-ui.js'), page = read('chat.html');
new vm.Script(page.slice(page.indexOf('<script>')+8,page.lastIndexOf('</script>')));
function section(from,to) {
  const start = page.indexOf(from), end = page.indexOf(to,start);
  assert.ok(start >= 0 && end > start,from);
  return page.slice(start,end);
}
function source(name) {
  const lines = page.split('\n');
  const i = lines.findIndex(s => s.startsWith('function '+name+'(') || s.startsWith('async function '+name+'('));
  assert.notEqual(i,-1,name);
  for (let n=1; n<=120; n++) {
    const code = lines.slice(i,i+n).join('\n');
    try { new vm.Script('('+code+')'); return code; } catch {}
  }
  throw Error(name);
}
const noop = () => {};
const stamp = n => new Date(1700000000000+n).toISOString();
const record = (n,session_id='a',role='assistant') => ({ts:stamp(n),agent:'codex',session_id,role,summary:'example '+n});
const conv = root => ({root,members:[root],name:root,agent:'codex',last_ts:stamp(200)});
const translate = (s,...args) => s.replace(/\{(\d+)\}/g,(_,i)=>args[i]);
function model() {
  const state={entries:[],convs:['a','b'].map(conv),projects:new Set(),hosts:new Set(),lastTs:'',feedSince:'',
    f:{text:''},jobs:{},polledOnce:true,convsReady:true,atBottom:true,selectionEpoch:1};
  const listeners={},storage={};
  const node={style:{},classList:{add:noop,remove:noop,toggle:noop}};
  const c=vm.createContext({state,T:translate,lsGet:k=>storage[k],lsSet:(k,v)=>storage[k]=v,
    document:{hidden:false,addEventListener:(k,f)=>{listeners[k]=f},querySelectorAll:()=>[]},
    window:{addEventListener:(k,f)=>{listeners[k]=f}},listeners,storage,
    $:()=>node,updates:{},location:{},checkPageBuild:noop,netNote:noop,kst:noop,addOptions:noop,
    render:noop,renderConvs:noop,settleLive:noop,loadConvs:noop,append:noop,drawEnded:noop,
    openPendingFork:noop,updateGoBtn:noop,routeViewReady:()=>true});
  vm.runInContext(ui,c);
  vm.runInContext(['entryKey','mergeEntries','pageRoot','poll','pollEntries'].map(source).join('\n')+'\n'+
    section('const seen = Object.create','function updateTitle')+
    section('const recentHistory','// ---- composer / jobs ----'),c);
  return c;
}
function indices() {
  const c = model(), {state:s} = c;
  let seed=123;
  const random=n=>((seed=seed*16807%2147483647)%n);
  const list=[], keys=new Set();
  for(let i=0;i<70;i++){
    const batch=Array.from({length:random(35)+1},()=>record(random(100),['a','b','x'][random(3)],['assistant','user','note'][random(3)]));
    for(const e of batch)if(!keys.has(c.entryKey(e))){keys.add(c.entryKey(e));list.push(e)}
    list.sort((a,b)=>a.ts.localeCompare(b.ts));
    c.mergeEntries(batch);
    assert.deepEqual(s.entries,list);
    for(const group of [conv('a'),{...conv('b'),members:['b','a','b']},conv('unknown')]){
      const seen=stamp(random(220)), hits=list.filter(e=>group.members.includes(e.session_id));
      const answers=hits.filter(e=>e.role!=='user'&&e.ts>seen).length;
      vm.runInContext('seen['+JSON.stringify(group.root)+']='+JSON.stringify(seen),c);
      assert.equal(c.unreadOf(group),answers || (group.last_ts>seen?'•':0));
    }
  }
  s.sel=s.convs[0];
  assert.deepEqual(Array.from(c.chatRecords(s,s.entryIndex,()=>true,c.pageRoot)),list.filter(e=>e.session_id==='a'));
  assert.equal(c.newestTs('a'),list.filter(e=>e.session_id==='a').at(-1).ts);
  assert.equal(c.pageRoot('x'),'x');
  c.addChatMember(s,s.sel,'x');
  assert.equal(c.pageRoot('x'),'a');
  s.entries=s.entries.filter(e=>e.session_id!=='a');
  assert.equal(c.mergeEntries([record(1)]).length,1);
  assert.equal(c.mergeEntries([record(1)]).length,0);
  const unknown=vm.runInContext('seen.unknown',c);
  c.listeners.storage({key:'agentchat.seen',newValue:JSON.stringify({a:stamp(400)})});
  c.storage['agentchat.seen']=JSON.stringify({b:stamp(500)});
  c.markSeen('x',stamp(300));
  assert.deepEqual(JSON.parse(c.storage['agentchat.seen']),{a:stamp(400),b:stamp(500),x:stamp(300),unknown});
}

function recordedSteps() {
  const c=model(), answer={...record(200000),summary:'the last words'};
  const turn=(t,extra={})=>({session_id:'a',ts:stamp(t),stepCount:1,...extra});
  const near=turn(200001), exact=turn(200000-180000,{tail:'... the  last words',ok:false});
  const other=turn(200000,{session_id:'b',tail:answer.summary});
  for(const list of [[exact,other,near],[near,other,exact]]) assert.equal(c.chatStepMatch(list,answer),exact);
  assert.equal(c.chatStepMatch([turn(199999,{ok:false}),near],answer),near);
  assert.equal(c.chatStepMatch([turn(179999),turn(19999,{tail:answer.summary})],answer),undefined);
  const tie=turn(199999);
  assert.equal(c.chatStepMatch([tie,near],answer),tie);
  assert.equal(c.chatStepMatch([near,tie],answer),near);
  const s=c.state;
  c.mergeEntries([record(1,'b'),record(1,'a'),...Array.from({length:12},(_,i)=>record(i,'z'))]);
  s.sel={members:['a','b']};
  const selected=()=>Array.from(c.chatRecords(s,s.entryIndex,e=>s.sel.members.includes(e.session_id),c.pageRoot));
  assert.deepEqual(selected().map(e=>e.session_id),['b','a']);
  c.mergeEntries([record(3,'c')]);
  s.sel.members=['c','b'];
  assert.deepEqual(selected().map(e=>e.session_id),['b','c']);
}

async function recentReads() {
  const c=model(), s=c.state;
  const group=Array.from({length:65},(_,i)=>conv('recent-'+i));
  let calls=0,now=1600000000000;
  c.Date=class extends Date { static now(){return now} };
  c.fetch=async url=>{
    const id=new URL(url,'http://localhost').searchParams.get('session');
    calls++;
    return {ok:true,json:async()=>({entries:[record(1,id)]})};
  };
  async function select(conversation,force=false) {
    s.sel=conversation;
    await c.refreshHistory(conversation,++s.selectionEpoch,force);
    assert.ok(vm.runInContext('recentHistory.size',c)<=64);
  }
  for(let i=0;i<64;i++)await select(group[i]);
  assert.equal(calls,64);
  for(let i=0;i<64;i++)await select(group[i]);
  assert.equal(calls,64);
  await select(group[64]);
  await select(group[0]);
  assert.equal(calls,66);
  await select({...group[0],count:2});
  await select({...group[0],count:2});
  assert.equal(calls,67);
  const changed={...group[0],count:2,members:['recent-0','joined']};
  await select(changed);
  await select(changed,true);
  assert.equal(calls,69);
  now+=7999;
  await select(changed);
  assert.equal(calls,69);
  now++;
  await select(changed);
  assert.equal(calls,70);
  assert.equal(s.entries.length,65);
}

async function reads() {
  const c=model(),s=c.state, requests=[];
  c.fetch=url=>new Promise(resolve=>requests.push({url,answer:data=>resolve({ok:true,status:200,json:async()=>data})}));
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(section('// Share pending sidebar reads','function tags('),c);
  c.document.hidden=true;
  c.pollConvs();
  assert.equal(requests.length,0);
  c.document.hidden=false;
  const first=c.loadConvs(), next=c.loadConvs();
  assert.equal(c.loadConvs(),next);
  assert.equal(requests.length,1);
  requests.shift().answer({sessions:s.convs});
  await first; await tick();
  assert.equal(requests.length,1);
  requests.shift().answer({sessions:[conv('a'),conv('b')]});
  await next;
  c.pollConvs();
  assert.equal(requests.length,0);
  const initial=c.poll();
  assert.match(requests[0].url,/limit=400/);
  requests.shift().answer({entries:[record(10)]});
  await initial;
  let renders=0;
  c.render=()=>renders++;
  s.sel=s.convs[0];
  const late=c.refreshHistory(s.sel,1);
  s.selectionEpoch=3;
  const latest=c.refreshHistory(s.sel,3);
  assert.equal(requests.length,1);
  requests.shift().answer({entries:[record(50)]});
  await Promise.all([late,latest]);
  await c.refreshHistory(s.sel,3);
  assert.equal(renders,1);
  assert.equal(requests.length,0);
  const pending=c.poll();
  assert.equal(decodeURIComponent(requests[0].url.split('since=')[1]),stamp(10));
  await c.poll(true);await c.poll(true);
  assert.equal(requests.length,1);
  requests.shift().answer({entries:[record(40,'b')]});
  await pending;await tick();
  assert.equal(requests.length,1);
  requests.shift().answer({entries:[record(40,'b'),record(45,'b')]});
  await tick();
  assert.deepEqual(s.entries.map(e=>e.ts),[10,40,45,50].map(stamp));
  s.es={readyState:1};
  c.document.hidden=true;
  s.lastPollStart=Date.now()-3000;
  c.pollEntries();
  assert.equal(requests.length,0);
  const stale=c.refreshHistory(s.sel,3,true);
  s.deletion=1;
  vm.runInContext('recentHistory.clear()',c);
  requests.shift().answer({entries:[record(90)]});
  await tick();
  assert.equal(requests.length,1);
  requests.shift().answer({entries:[record(50)]});
  await stale;
  const removed=c.refreshHistory(s.sel,3,true);
  s.deletion=2;
  s.selectionEpoch=4;
  s.sel=null;
  requests.shift().answer({entries:[record(90)]});
  await removed;
  assert.equal(requests.length,0);
  assert.equal(s.entries.length,4);
}

function simpleDOM(c) {
  let writes=0;
  class Element {
    constructor(){this.children=[];this.controls={};this.value='';this.className='';this.style={};this.textContent=''}
    get firstElementChild(){return this.children[0]||null}
    get nextElementSibling(){const rows=this.parent.children;return rows[rows.indexOf(this)+1]||null}
    get childNodes(){return this.children}
    set innerHTML(value){this.children=[];writes++}
    insertBefore(row,next){
      row.remove();
      row.parent=this;
      this.children.splice(next?this.children.indexOf(next):this.children.length,0,row);
    }
    prepend(row){this.insertBefore(row,this.firstElementChild)}
    appendChild(row){this.insertBefore(row,null)}
    replaceWith(...rows){for(const row of rows)this.parent.insertBefore(row,this);this.remove()}
    remove(){if(this.parent){const rows=this.parent.children;rows.splice(rows.indexOf(this),1);this.parent=null}}
    querySelector(k){
      if(k.startsWith('button'))return this.controls[k] ||= {};
      return this.children.find(el=>el.className.split(' ').some(cls=>'.'+cls===k))||null;
    }
  }
  const elements={};
  c.$=k=>k.startsWith('#list ')?elements['#list'].querySelector(k.slice(6)):elements[k] ||= new Element();
  c.document.createElement=()=>new Element();
  return ()=>writes;
}
async function feed() {
  const c = model(), s = c.state, urls = [];
  s.es = { readyState: 1 };
  c.fetch = async url => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => ({
      entries: [record(urls.length === 1 ? 80 : 2)], cursor: 'offset-' + urls.length,
    }) };
  };
  await c.poll();
  assert.match(urls[0], /limit=400&cursor=1/);
  s.feedTick = Date.now();
  s.lastPollStart -= 3000;
  c.pollEntries();
  assert.equal(urls.length, 1);
  await c.poll(true);
  assert.match(urls[1], /cursor=offset-1&since=/);
  assert.equal(s.feedCursor, 'offset-2');
  assert.deepEqual(s.entries.map(e => e.ts), [2, 80].map(stamp));
  s.feedTick -= 10000;
  s.lastPollStart -= 3000;
  c.pollEntries();
  assert.equal(urls.length, 3);
  await new Promise(resolve => setImmediate(resolve));
  c.fetch = async () => { throw Error('offline'); };
  await c.poll();
  assert.ok(s.feedFailed);
  assert.equal(s.feedCursor, 'offset-3');
}

function sidebar() {
  const c=model(), writes=simpleDOM(c);
  let selected,total;
  Object.assign(c,{spWait:()=>'',dateText:()=>'',dayKeyFormat:{},tags:()=>'',kshort:()=>'',selectConv:x=>selected=x,updateTitle:n=>total=n});
  vm.runInContext(source('convGroup')+'\n'+source('renderConvs'),c);
  const box=c.$('#convs');
  c.renderConvs();
  const a=box.children[2],b=box.children[3], before=writes();
  c.state.convs=[{...conv('a'),members:['a','x']},conv('b')];
  c.renderConvs();
  assert.equal(writes(),before);
  a.onclick();
  assert.equal(selected,c.state.convs[0]);
  c.state.convs[1].name='edited';
  c.renderConvs();
  assert.equal(writes(),before+1);
  assert.equal(box.children[2],a);
  assert.notEqual(box.children[3],b);
  c.$('#convSearch').value='edited';
  c.renderConvs();
  assert.equal(total,2);
  assert.equal(box.children.length,3);
}
function history() {
  const c=model(), s=c.state;
  simpleDOM(c);
  s.sel=s.convs[0];
  const list=c.$('#list');
  const rows=()=>list.children.filter(e=>e.className==='card');
  let made=0;
  Object.assign(c,{kday:()=> 'day',scrollBottom:noop,groupAnswers:noop,markHits:noop,
    passes:e=>e.summary.includes(s.f.text),card:e=>{made++;return Object.assign(c.document.createElement(),{className:'card',e})}});
  vm.runInContext(section('function render(reason)','function append(newOnes)')+source('putCard'),c);
  c.mergeEntries(Array.from({length:145},(_,i)=>record(i)));
  c.render();
  const last=rows().at(-1);
  assert.equal(made,60);
  c.showEarlierHistory();
  assert.equal(rows().length,120);
  assert.equal(made,120);
  assert.equal(rows().at(-1),last);
  c.showEarlierHistory();
  assert.equal(made,145);
  assert.equal(rows().length,145);
  assert.equal(rows()[0].e.ts,stamp(0));
  assert.equal(list.querySelector('.earlier-history'),null);
  s.f.text='example 0';
  c.render();
  assert.equal(rows().length,1);
}

function reconnect() {
  const c=model(), calls=[], handlers={};
  c.state.sel=c.state.convs[0];
  c.state.jobs={still:{status:'running'},gone:{status:'running'}};
  c.window.dispatchEvent=noop;
  Object.assign(c,{
    EventSource:class { addEventListener(k,f){handlers[k]=f} },
    CustomEvent:class {},promptTray:{listen:noop},liveFilter:noop,refreshUsage:noop,loadMeta:noop,
    refreshRecordedSteps:noop,retireLiveCard:id=>delete c.state.jobs[id],
    refreshHistory:(sel,epoch,force)=>calls.push([sel.root,epoch,force]),
    poll:wake=>calls.push(wake),loadConvs:()=>calls.push('sessions'),
    approvalCard:d=>calls.push(d.id)
  });
  vm.runInContext(source('connectEvents'),c);
  c.connectEvents(true);
  handlers['jobs.snapshot']({data:JSON.stringify({active:['still']})});
  assert.deepEqual(Object.keys(c.state.jobs),['still']);
  assert.deepEqual(calls,[true,'sessions',['a',1,true]]);
  handlers['approval.ask']({data:JSON.stringify({id:'prompt'})});
  assert.equal(calls.at(-1),'prompt');
  c.state.feedCursor = 'position';
  c.state.lastOk = 1;
  handlers['entries.status']({data:'false'});
  assert.ok(c.state.feedTick > 1);
  assert.equal(calls.at(-1),'prompt');
  handlers['entries.status']({data:'true'});
  assert.equal(calls.at(-1),true);
  assert.equal(c.state.feedTick,0);
}

function streaming() {
  const c=model(), {state:s}=c;
  const j=s.jobs.active={jobId:'active',agent:'codex',root:'a',status:'running'};
  let paints=0,scrolls=0,frame;
  const body={},who={},card={querySelector:k=>k==='.body'?body:k==='.who'?who:null};
  Object.assign(c,{md:t=>{paints++;return t},scrollBottom:()=>scrolls++,liveCard:()=>card,
    liveJobVisible:()=>true,setTimeout:()=>1,clearTimeout:noop,requestAnimationFrame:f=>{frame=f;return 1},
    cancelAnimationFrame:noop,agentName:x=>x,loadMeta:noop,poll:noop,buildChangedFilesBar:noop,
    forkSessionSeen:noop,refreshRecordedSteps:noop,announce:noop,endClass:()=>'ok',stepFacts:new WeakMap()});
  c.document.getElementById=()=>card;
  vm.runInContext(section('const livePaints =','// Older hosts announced')+source('restoreLiveSnapshot')+'\n'+source('onEvent'),c);
  const send=t=>c.onEvent('job.text',{jobId:'active',text:t,delta:true});
  for(let n=0;n<100;n++)send(String(n%10));
  assert.equal(j.textAcc.length,100);
  frame();
  assert.equal(paints,1);
  assert.equal(scrolls,1);
  assert.equal(body.innerHTML,'0123456789'.repeat(10));
  s.atBottom=false;
  send(' stale');
  c.restoreLiveSnapshot(j,card,{steps:[],textSoFar:'saved'});
  frame();
  assert.equal(body.innerHTML,'saved');
  send(' end');
  c.onEvent('job.done',{jobId:'active',ok:true});
  assert.equal(body.innerHTML,'saved end');
  frame();
  assert.equal(paints,3);
  assert.equal(scrolls,1);
}

(async()=>{
  indices();
  recordedSteps();
  await reads();
  await recentReads();
  await feed();
  sidebar();
  history();
  reconnect();
  streaming();
  console.log('Chat indexes, requests, sidebar, paging and streaming passed');
})().catch(err=>{console.error(err);process.exitCode=1});
