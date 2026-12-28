'use strict';
// Offline fixture for the two history views and the paginated patch table.
// An optional reference checkout enables differential tests and timings.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
const reference = process.env.ACC_VERSIONS_REFERENCE;
const read = (dir,file)=>readFileSync(path.join(dir,'web',file),'utf8');
const translate = (s,...args)=>String(s).replace(/\{(\d+)\}/g,(_,i)=>args[i]);
function labels(dir) {
  const ui=read(dir,'chat-ui.js');
  return ui.slice(ui.indexOf('function legacySource('),ui.indexOf('// End of shared prompt labels.'));
}
function script(dir) {
  return read(dir,'versions.html').match(/<script>([\s\S]*?)<\/script>/)[1];
}
function groupFunction(dir) {
  const src=script(dir);
  return vm.runInNewContext(labels(dir)+src.slice(src.indexOf('function groupConversationTurns('),
    src.indexOf('function conversationHistory('))+';groupConversationTurns',{T:translate});
}
function turns(n) {
  const input=[];
  for(let i=0;i<n;i++) {
    const ts=k=>new Date((10*i+k)*1000).toISOString();
    const shared={agent:'codex',session_id:'s'};
    input.push({kind:'run',data:{...shared,jobId:'j'+i,started:ts(1),ts:ts(6),request:'q'+i}},
      {kind:'message',data:{...shared,role:'user',ts:ts(2),summary:'q'+i}},
      {kind:'message',data:{...shared,role:'assistant',ts:ts(4),summary:'a'+i}},
      {kind:'files',data:{jobId:'j'+i,files:[{path:'file'+i}]}});
  }
  return input;
}
const serialize=value=>JSON.stringify(value,(_,v)=>Object.prototype.toString.call(v)==='[object Set]'?[...v]:v);
test('match unique intervals, job IDs, ambiguous jobs and journal-only turns',()=>{
  const group=groupFunction(root);
  const input=turns(120);
  const grouped=group(input);
  assert.equal(grouped.length,120);
  assert.equal(grouped[0].data.answer,'a119');
  assert.deepEqual([...grouped[0].data.reported],['file119']);
  input.push(input[0],{kind:'journal',data:{journal:'other',file:'unmatched',firstAt:'2025-01-01',lastAt:'2025-01-02'}});
  const result=group(input);
  assert.ok(result.some(r=>r.kind==='files'));
  assert.ok(result.some(r=>r.data.observed?.has('unmatched')));
  if(reference)assert.equal(serialize(result),serialize(groupFunction(reference)(input)));
});

class Element {
  constructor(tag) {
    this.tag=tag;this.children=[];this.dataset={};this.attrs={};this.className='';
    this.value='';this.checked=false;this.textContent='';this.events={};
    const toggle=(c,on)=>{const set=new Set(this.className.split(' ').filter(Boolean));if(on)set.add(c);else set.delete(c);this.className=[...set].join(' ');};
    this.classList={toggle,add:c=>toggle(c,true),remove:c=>toggle(c,false)};
  }
  addEventListener(k,f){this.events[k]=f;}
  setAttribute(k,v){this.attrs[k]=String(v);}
  get firstElementChild(){return this.children[0]||null;}
  get nextElementSibling(){const a=this.parent.children;return a[a.indexOf(this)+1]||null;}
  get options(){return this.children;}
  append(...nodes) {
    for(const n of nodes) {
      if(n.tag==='#fragment'){this.append(...n.children);continue;}
      if(typeof n==='object')n.parent=this;
      this.children.push(n);
    }
  }
  insertBefore(n,before){
    if(!before)this.append(n);
    else {this.children.splice(this.children.indexOf(before),0,n);n.parent=this;}
  }
  remove(){if(this.parent){const a=this.parent.children;a.splice(a.indexOf(this),1);this.parent=null;}}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  querySelectorAll(){return this.children.filter(n=>n.tag==='button');}
  state(){
    return [this.tag,this.className,this.textContent,this.dataset,this.attrs,this.hidden,this.colSpan,this.scope,
      this.href,this.dateTime,this.children.map(n=>typeof n==='string'?n:n.state())];
  }
}
function dom(){
  const fixed=new Map(),body=new Element('body');
  const get=id=>{
    if(!fixed.has(id))fixed.set(id,new Element(id));
    return fixed.get(id);
  };
  const find=(el,id)=>{
    if(el.id===id)return el;
    for(const n of el.children||[]){const match=find(n,id);if(match)return match;}
  };
  const document={body,createElement:t=>new Element(t),createTextNode:s=>s,
    createDocumentFragment:()=>new Element('#fragment'),addEventListener(){},
    getElementById:id=>find(get('item'),id)||get(id),querySelector:get};
  return {get:document.getElementById,document};
}
function painter(dir) {
  const window={};
  vm.runInNewContext(read(dir,'code-diff.js'),{window,document:dom().document,T:translate});
  return (patch,split)=>{
    const target=new Element('target');
    window.WorkCodeDiff.paintPatch(target,patch,split);
    return target;
  };
}
const header='@@ -1,4 +2,4 @@\n';
test('unified and split pagination, text-only markup and end markers',()=>{
  const paint=painter(root),base=reference&&painter(reference);
  const patch=header+'-<b>old</b>\r\n+<b>new</b>\r\n\\ No newline at end of file\n'+
    ' same\n'.repeat(198)+'-gone\n+new\n-again\n'+header+'+more\n'.repeat(230);
  for(const split of [false,true]){
    const target=paint(patch,split),expected=base&&base(patch,split);
    let pages=0;
    for(;;){
      const state=serialize(target.state());
      if(base)assert.equal(state,serialize(expected.state()));
      assert.ok(state.includes('old')&&state.includes('mark'));
      pages++;
      if(target.children[1].hidden)break;
      assert.ok(pages<4);
      target.children[1].onclick();
      if(base)expected.children[1].onclick();
    }
    assert.equal(pages,3);
  }
});

async function historyPage(dir,locale,n=30){
  const {document,get}=dom(),window=new Element('window');
  const location=new URL('https://192.0.2.10/versions?view=conversations');
  const history={replaceState(a,b,url){location.href=new URL(url,location).href;}};
  const sessions=Array.from({length:n},(_,i)=>({root:'s'+i,name:'Test '+i,agents:['codex'],last_ts:'2025-06-30T11:46:00Z'}));
  const records=turns(82).filter(r=>r.kind==='run').map(r=>r.data);
  Object.assign(records[0],{version:'v',project:'p',changedFiles:['file']});
  const summary={projects:[],bySession:{s1:{changeRuns:1,projects:{p:{project:'p',folder:'Folder',name:'Name',count:1}}}}};
  const calls=[];
  const fetch=async url=>{
    calls.push(url);
    const data=url.includes('/sessions?')?{sessions}:url.endsWith('/summary')?summary:
      url.includes('/steps?')?{records}:{};
    return {ok:true,json:async()=>data};
  };
  let timer;
  const ctx=vm.createContext({URL,URLSearchParams,location,history,window,document,fetch,T:translate,I18N:{locale},
    matchMedia:()=>({matches:false,addEventListener(){}}),setTimeout:f=>{timer=f;},clearTimeout(){}});
  const src=script(dir);
  vm.runInContext(labels(dir)+src.slice(0,src.indexOf("if(viewParam==='versions'")),ctx);
  await vm.runInContext('conversationHistory()',ctx);
  return {get,calls,location,filter:async q=>{get('filter').value=q;get('filter').oninput();await timer();},
    jump:async id=>{location.hash='c='+id;await window.events.hashchange();},
    state:()=>serialize([location.href,calls,...['list','item','count','message'].map(id=>get(id).state())])};
}
test('history search, hash navigation and additional rows match both locales',async()=>{
  for(const locale of ['ko-KR','en-US']){
    const page=await historyPage(root,locale);
    const expected=reference&&await historyPage(reference,locale);
    const check=()=>{if(expected)assert.equal(page.state(),expected.state());};
    assert.equal(page.get('list').children.length,30);
    assert.equal(page.get('activityFeed').children.length,40);
    check();
    const button=page.get('list').children[1];
    for(const p of [page,expected].filter(Boolean)){
      // Switch from changed turns back to all before paging.
      await p.get('turnFilterBar').children.at(-2).onclick();
      assert.equal(p.get('activityFeed').children.length,1);
      await p.get('turnFilterBar').children[0].onclick();
      await p.get('olderActivity').onclick();
      assert.equal(p.get('activityFeed').children.length,80);
    }
    check();
    await page.jump('s1');if(expected)await expected.jump('s1');
    assert.ok(page.get('list').children[1]===button);
    check();
    for(const q of ['fOlDer','Test 1','unknown','']){
      await page.filter(q);if(expected)await expected.filter(q);
      check();
    }
    assert.equal(page.get('message').textContent,'');
  }
});


async function versionPage(dir){
  const {document,get}=dom(),window=new Element('window');
  const location=new URL('https://192.0.2.10/versions?view=versions');
  const history={replaceState(a,b,url){location.href=new URL(url,location).href;}};
  const versions=Array.from({length:203},(_,i)=>({
    id:String(i).padStart(36,'0'),request:'request '+i,agent:'codex',status:'ok',folder:'sample',
    started:'2025-05-01T02:03:04Z',initial:{request:'request '+i,agent:'codex'},
    events:[{type:'job.start',body:{},at:'2025-05-01T02:03:04Z'}]
  }));
  const calls=[],boundaries=[];
  const fetch=async (url,options)=>{
    calls.push(url);
    if(options?.headers?.['X-ACC-After'])boundaries.push(options.headers['X-ACC-After']);
    const offset=Number(new URL(url,location).searchParams.get('offset'));
    const data=url.endsWith('/summary')?{}:url.includes('?')?versions.slice(offset,offset+200):versions[Number(url.split('/').pop())];
    return {ok:true,json:async()=>data};
  };
  const ctx=vm.createContext({URL,URLSearchParams,location,history,window,document,fetch,T:translate,I18N:{locale:'ko-KR'},
    md:s=>s,matchMedia:()=>({matches:false,addEventListener(){}}),setTimeout,clearTimeout});
  const src=script(dir);
  vm.runInContext(labels(dir)+src.slice(0,src.indexOf("if(viewParam==='versions'")),ctx);
  await vm.runInContext('openHistory()',ctx);
  const states=[];
  function save(){states.push(serialize([location.href,calls,...['list','item','count','message','more'].map(id=>get(id).state())]));}
  save();
  await get('more').onclick();
  if(dir===root)assert.deepEqual(boundaries,[versions[199].id]);
  assert.equal(get('list').children.length,203);
  save();
  location.hash=versions[201].id;
  await vm.runInContext('show(currentId())',ctx);
  assert.equal(get('list').children[201].attrs['aria-current'],'true');
  assert.equal(get('list').children[0].attrs['aria-current'],'false');
  save();
  return states;
}
test('version detail, selected row and pagination keep the original routes',async()=>{
  const states=await versionPage(root);
  if(reference)assert.deepEqual(states,await versionPage(reference));
});

const diff=dir=>require(path.join(dir,'src/versions/work-diff'));
const side=s=>({format:'text',data:Buffer.from(s)});
test('sparse edits, repeated lines, mixed EOL and distance cutoff',()=>{
  const {jsDiffFile}=diff(root);
  const f={before:side('a\n'.repeat(9000)),after:side('b\n')};
  const patch=jsDiffFile(f);
  assert.equal(patch.removed,9000);
  assert.equal(patch.added,1);
  if(!reference)return;
  const previous=diff(reference);
  let seed=43;
  const random=n=>(seed=(Math.imul(1664525,seed)+1013904223)>>>0)%n;
  for(let i=0;i<600;i++){
    const a=Array.from({length:random(70)},()=>['a','b','','c','\r','aaa','u','z','\ufeff','\ud83d\udc19'][random(10)]);
    const b=a.slice();
    for(let j=random(25);j-->0;)b.splice(random(b.length+1),random(3),...['w','c','a'].slice(0,random(4)));
    const pair={before:side(a.join('\n')),after:side(b.join('\n'))};
    assert.deepEqual(jsDiffFile(pair),previous.jsDiffFile(pair));
  }
});

if(reference)test('offline timings (median ms)',async()=>{
  const input=turns(1000),patch=header+'-old\n'.repeat(50000)+'+new\n'.repeat(50000);
  const pair={before:side('x\n'.repeat(100000)),after:side('x\n'.repeat(50000)+'y\n'+'x\n'.repeat(49999))};
  for(const dir of [reference,root]){
    const page=await historyPage(dir,'ko-KR',1000),group=groupFunction(dir),paint=painter(dir),engine=diff(dir);
    for(const [name,run] of Object.entries({group:()=>group(input),patch:()=>paint(patch,true),
      sparse:()=>engine.jsDiffFile(pair),jump:i=>page.jump('s'+i),search:i=>page.filter(i%2?'test':'t')})){
      const times=[];
      for(let i=0;i<5;i++){
        const start=performance.now();await run(i);times.push(performance.now()-start);
      }
      console.log(dir===root?'now':'base',name,times.sort((a,b)=>a-b)[2].toFixed(2));
    }
  }
});
