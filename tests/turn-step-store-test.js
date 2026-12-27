'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createTurnStepStore } = require('../src/server/turn-step-store');

test('journals keep external appends, truncation and removal visible', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-cache-'));
  const file = path.join(dir, 'session.jsonl');
  t.after(() => { fs.rmSync(file,{force:true}); fs.rmdirSync(dir); });
  const store = createTurnStepStore(() => file);
  assert.deepEqual(store.read('s'), []);
  store.append('s', {ts:'one',steps:[]});
  const first = store.read('s');
  assert.strictEqual(store.read('s'), first);
  const saved={ts:'local',steps:[{n:1}]};store.append('s',saved);saved.steps[0].n=2;
  const warm=store.read('s');assert.strictEqual(warm[0],first[0]);assert.equal(warm[1].steps[0].n,1);
  assert.equal(first.length,1);
  fs.appendFileSync(file, 'broken\n{"ts":"two"}\n');
  assert.deepEqual(store.read('s').map(r => r.ts), ['one','local','two']);
  store.append('s', {ts:'three'});
  assert.equal(store.read('s').length,4);
  fs.writeFileSync(file,'{"ts":"replaced"}\n');
  assert.equal(store.read('s')[0].ts,'replaced');
  fs.writeFileSync(file,'{"ts":"unfinished"}');assert.equal(store.read('s')[0].ts,'unfinished');
  store.append('s',{ts:'concatenated'});assert.deepEqual(store.read('s'),[]);
  fs.unlinkSync(file);
  assert.deepEqual(store.read('s'),[]);
});

test('HTTP summaries and per-turn detail agree with the original journal response', async t => {
  const path = require('node:path'), net = require('node:net');
  const {startTestServer} = require('./shared-conversation/instance');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'agentchat-step-http-'));
  const state = path.join(dir,'state'), steps = path.join(state,'steps');
  fs.mkdirSync(steps,{recursive:true});fs.mkdirSync(path.join(dir,'work'));
  fs.writeFileSync(path.join(state,'webchat-sessions.json'), JSON.stringify({links:{child:'root'},byFolder:{},settings:{autoName:false,snapshots:false}}));
  const record={session_id:'child',ts:'2026-12-07T10:00:00Z',tail:'last',steps:[{kind:'tool',n:0,detail:'unique detail'}]};
  const journal=path.join(steps,'child.jsonl');
  fs.writeFileSync(journal,JSON.stringify(record)+'\n');
  const holder=net.createServer();
  await new Promise(r=>holder.listen(0,'127.0.0.1',r));
  const port=holder.address().port;await new Promise(r=>holder.close(r));
  const child=startTestServer(path.resolve(__dirname,'../src/server/live-view.js'),port,{env:{...process.env,SHARED_TEST_DIR:dir,LIVE_VIEW_HOST:'127.0.0.1',WORK_VERSIONS_DISABLE:'1',WORK_ENABLED:'0',CLAUDE_AUTO_UPDATE:'0',CLAUDE_CONFIG_DIR:path.join(dir,'config')},stdio:'ignore'});
  const closed=new Promise(r=>child.once('close',r));
  t.after(async()=>{child.kill();await closed;
    const parent=fs.realpathSync(os.tmpdir()),target=fs.realpathSync(dir);
    if(path.dirname(target)===parent&&path.basename(target).startsWith('agentchat-step-http-'))fs.rmSync(target,{recursive:true,force:true});
  });
  const url='http://127.0.0.1:'+port;
  // A cold profile under the parallel Windows test runner can take more
  // than ten seconds. Still require our exact fixture CLI and stop on exit.
  let ready=false;
  const deadline=Date.now()+45000;
  while(!ready && Date.now()<deadline && child.exitCode===null && !child.signalCode){
    try{
      const res=await fetch(url+'/api/meta',{signal:AbortSignal.timeout(3000)});
      const meta=await res.json();
      ready=res.ok && meta.bins?.claude===path.join(dir,'bin','claude.cjs');
    }catch{ /* the server is still starting */ }
    if(!ready)await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(ready,'isolated test server is running, child exit '+String(child.exitCode));
  const get=async path=>(await fetch(url+path)).json();
  const {records}=await get('/api/steps?session=root&view=summary');
  assert.equal(records.length,1);
  assert.equal(records[0].stepCount,1);
  assert.ok(!('steps' in records[0]));
  assert.equal((await get('/api/steps?session=root')).records[0].steps[0].detail,'unique detail');
  const param=new URLSearchParams({view:'turn',session:'child',ts:record.ts,job:''});
  assert.deepEqual((await get('/api/steps?'+param)).steps,record.steps);
  param.set('session','root');assert.equal((await fetch(url+'/api/steps?'+param)).status,404);
  // Reloaded failed turns use the compact summaries, even when no regular
  // history hook wrote the request. Identical text must keep both senders.
  const ended={...record,ok:false,agent:'claude',request:'[위임] 확인',error:'stopped'};
  const sources=[{kind:'user'},{kind:'delegate',agent:'codex',number:1}];
  for(const [index,promptSource] of sources.entries()){
    fs.appendFileSync(journal,JSON.stringify({...ended,ts:'2026-12-07T12:00:0'+index+'Z',jobId:'another'+index,promptSource})+'\n');
  }
  for(const path of ['/api/steps?session=root&view=summary','/api/steps?session=root']){
    const updated=(await get(path)).records;
    assert.equal(updated.length,3);
    for(const [index,source] of sources.entries()){
      const row=updated.find(r=>r.jobId==='another'+index);
      assert.equal(row.request,ended.request);
      assert.deepEqual(row.promptSource,source);
    }
  }
  const result=await fetch(url+'/api/events');const reader=result.body.getReader();
  let replay='';try{while(!replay.includes('event: jobs.snapshot')){const {value,done}=await reader.read();if(done)break;replay+=Buffer.from(value).toString();}}finally{await reader.cancel()}
  assert.match(replay,/event: jobs\.snapshot\ndata: {"active":\[\]}/);
  for(const args of [['models'],['-p','/usage']])require('node:child_process').execFileSync(process.execPath,[path.join(dir,'bin','antigravity.cjs'),...args],{env:{...process.env,AGENTS_HANDOFF_LOG:path.join(dir,'handoff.jsonl')},cwd:path.join(dir,'work')});
  assert.equal(fs.readFileSync(path.join(dir,'handoff.jsonl'),'utf8'),'');
});
