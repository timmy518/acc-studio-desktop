'use strict';
const identityT = (s, ...v) => s && s.raw ? s.reduce((a, x, i) => a + (i ? String(v[i - 1]) : '') + x, '') : String(s).replace(/\{(\d+)\}/g, (m, i) => (i < v.length ? String(v[i]) : m)); // the pages' T (web/i18n.js) with no dictionary
process.env.WORK_STUDIO_UI = '1'; // this suite drives the studio page and its API, which the window keeps closed unless this is set

// Isolated HTTP integration tests for the work-version UI and recorder. All three model CLIs are fakes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {createHash} = require('node:crypto');
const {Script} = require('node:vm');
const {setTimeout:wait} = require('node:timers/promises');

const root = path.join(__dirname,'..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'work-versions-check-'));
const area = path.join(temp,'projects'), project = path.join(area,'demo'), library = path.join(temp,'materials');
Object.assign(process.env,{AGENTCHAT_MASTER_KEY_FILE:path.join(temp,'test-key','master.key'),AGENTCHAT_VAULT_FILE:path.join(temp,'state','secrets.enc.json'),WORK_VERSION_STATE_DIR:path.join(temp,'state'),WORK_VERSION_LIBRARY:library,
  WORK_ISOLATE_IMPORTS:'1',WORK_ALLOW_ANY_FOLDER:'0',WORK_TRACK_ONLY:'0',NAS_CATALOG_DIR:path.join(temp,'catalog'),
  NAS_BACKUP_DIR:'',AGENTCHAT_DISABLE_AUTO_PUSH:'1'});
const source = path.join(library,'stable-project','guide.txt');
const settings = {project_id:'stable-project',catalog_version:'catalog-1',
  agents:{claude:'revision A',codex:'Codex local instruction'},workflow:'workflow A',
  materials:[{id:'guide',source:'library',path:'guide.txt',version:'v1'}]};
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value));
const fixture = values => save(path.join(temp,'fake.json'),values);
const digest = value => createHash('sha256').update(value).digest('hex');
let base,port,child,output='',passed=0;
async function test(label,fn){await fn();console.log('PASS '+label); passed++;}
async function start(opts={}){
  output='';
  const env={...process.env,SHARED_TEST_DIR:temp,WORK_VERSION_LIBRARY:library,
    AGENTS_HANDOFF_DIR:temp,AGENTS_HANDOFF_PENDING:path.join(temp,'pending'),LIVE_VIEW_HOST:'127.0.0.1'};
  if (opts.zeroConfig) {
    for (const k of ['WORK_VERSION_AREA','WORK_TRACK_ONLY','WORK_ALLOW_ANY_FOLDER','WORK_ALLOW_REMOTE','WORK_VERSIONS_DISABLE']) delete env[k];
    env.WORK_VERSION_STATE_DIR = path.join(temp, 'zero-config-state');
    env.WORK_ALLOW_TEMP_AUTO = '1';
  } else {
    env.WORK_VERSION_AREA = area;
  }
  for(const key of ['AGENT_CHAT_LOOP_PID','AGENT_CHAT_JOB','LIVE_VIEW_PROXY','LIVE_VIEW_TOKEN'])delete env[key];
  for(const [variable,binary] of [['CLAUDE_BIN','claude'],['CODEX_BIN','codex'],['AGY_BIN','agy']]){
    env[variable]=path.join(temp,binary+'.exe');
    fs.closeSync(fs.openSync(env[variable],'a'));
  }
  child=spawn(process.execPath,[path.join(__dirname,'shared-conversation','instance.js'),path.join(root,'src','server','live-view.js'),String(port)],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',d=>output+=d);
  child.stderr.on('data',d=>output+=d);
  for(let i=0;i<100;i++){
    if(child.exitCode!==null)throw Error('Test instance exited: '+output.slice(-1600));
    try { if((await fetch(base+'/versions')).ok)return; } catch {}
    await wait(80);
  }
  throw Error('Test instance startup timeout: '+output.slice(-1600));
}
async function stop() {
  if(!child || child.exitCode!==null || child.signalCode!==null)return;
  const exited=once(child,'exit'); child.kill(); await exited;
}
async function api(route,body) {
  const r=await fetch(base+route,body===undefined ? {} : {method:'POST',headers:{'X-Agent-Chat':'1','Content-Type':'application/json'},body:JSON.stringify(body)});
  const value=await r.json();
  if(!r.ok)throw Error(value.error || String(r.status));
  return value;
}
async function turn(agent,text,folder=project,fixtureValues={}) {
  fixture(fixtureValues);
  const job=await api('/api/send',{agent,text,cwd:folder,mode:'safe',resume:false});
  assert.ok(job.jobId);
  const end=Date.now()+18000;
  while(Date.now()<end){
    const row=(await api('/api/work-versions?q='+encodeURIComponent(text))).find(v=>v.request===text);
    if(row && row.status!=='실행 중')return api('/api/work-versions/'+row.id);
    await wait(110);
  }
  throw Error('Waiting for '+text+': '+output.slice(-1400));
}
const fileVersion=(v,name)=>api('/api/work-versions/'+v.id+'/file?path='+encodeURIComponent(name));
const fork=(v,point)=>api('/api/work-versions/'+v.id+'/fork',{point});
// The OS may allocate a loopback port (e.g. 10080) that fetch refuses
// before connecting. Check with the same client before starting the fixture.
async function chooseHttpPort() {
  for (let attempt = 0; attempt < 8; attempt++) {
    const probe = http.createServer((req, res) => {
      res.writeHead(204, { Connection: 'close' });
      res.end();
    });
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const candidate = probe.address().port;
    try {
      const result = await fetch('http://127.0.0.1:' + candidate, {
        method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(3000),
      });
      assert.equal(result.status, 204);
      return candidate;
    } catch (error) {
      if (error.cause?.message !== 'bad port') throw error;
    } finally {
      await new Promise(resolve => probe.close(resolve));
    }
  }
  throw Error('No temporary loopback port accepted by fetch');
}

async function main(){
  fs.mkdirSync(path.join(project,'empty'),{recursive:true});
  fs.mkdirSync(path.join(project,'.agents','skills','sample'),{recursive:true});
  fs.mkdirSync(path.dirname(source),{recursive:true});
  fs.mkdirSync(path.join(temp,'work'));
  fs.writeFileSync(source,'material revision A');
  fs.writeFileSync(path.join(project,'example.txt'),'before');
  fs.writeFileSync(path.join(project,'binary.dat'),Buffer.from([0,255,13,10]));
  fs.writeFileSync(path.join(project,'.agents/skills/sample/SKILL.md'),'skill A');
  save(path.join(project,'work-context.json'),settings);
  port=await chooseHttpPort();
  base='http://127.0.0.1:'+port;
  await start();
  let first,revision,failed,before,after,review;
  await test('main page, version page and empty history',async()=>{
    const main=await(await fetch(base)).text();
    assert.match(main,/href="\/versions"/);
    const html=await(await fetch(base+'/versions')).text();
    const [,script]=html.match(/<script>([\s\S]*?)<\/script>/);
    new Script(script);
    const build=main.match(/data-acc-build="([a-f0-9]{10})"/)?.[1];
    assert.ok(build);
    assert.ok(main.includes('href="/chat-ui.css?acc='+build+'"'));
    assert.ok(main.includes('src="/chat-ui.js?acc='+build+'"'));
    assert.ok(html.includes('href="/chat-ui.css"'));
    assert.ok(html.includes('src="/chat-ui.js"'));
    const css=await fetch(base+'/chat-ui.css'), ui=await fetch(base+'/chat-ui.js');
    assert.match(css.headers.get('content-type'),/text\/css/);
    assert.match(await css.text(),/--codex-bg/);
    assert.match(ui.headers.get('content-type'),/javascript/);
    new Script(await ui.text());
    assert.deepEqual(await api('/api/work-versions'),[]);
  });
  await test('completed edit links source bytes, request, config, prompt, workflow, external material and tool result',async()=>{
    first=await turn('claude','첫 번째 변경',project,{versionFixture:{text:'after'},assertNoServerEnv:true});
    const saved=await api('/api/work-versions/file-journal?run='+first.id);
    assert.deepEqual(saved.records,[],'intermediate file journal must be disabled by default');
    assert.equal(first.status,'성공'); assert.equal(first.project,settings.project_id);
    assert.equal(first.initial.catalogVersion,'catalog-1');
    assert.equal(first.initial.config.mode,'safe');
    assert.equal(first.initial.config.projectInstructionFiles['.agents/skills/sample/SKILL.md'],digest('skill A'));
    assert.equal(first.initial.workflow.definition,'workflow A');
    for(const text of ['첫 번째 변경','revision A','workflow A','material revision A']) assert.ok(first.initial.prompt.includes(text));
    assert.equal(first.initial.promptSha256,digest(first.initial.prompt));
    assert.deepEqual(first.final.changes.map(c=>c.file),['example.txt']);
    assert.deepEqual(await fileVersion(first,'example.txt'),{file:'example.txt',before:'before',after:'after'});
    assert.ok(first.events.some(e=>e.type==='job.step' && e.body.step.tool==='Write'));
    assert.ok(first.events.some(e=>e.type==='tool.result' && e.body.output==='fixture saved'));
    assert.equal((await api('/api/work-versions/'+first.id+'/material?id=guide')).content,'material revision A');
    assert.equal(first.initial.materials[0].sha256,digest('material revision A'));
  });
  await test('query by changed file and request',async()=>{
    assert.deepEqual((await api('/api/work-versions?q=example.txt')).map(v=>v.id),[first.id]);
    assert.deepEqual(await api('/api/work-versions?q=doesnotexist'),[]);
    assert.deepEqual(await api('/api/work-versions?offset=1'),[]);
  });
  await test('instruction, workflow, skill and material editions are versioned even when a turn edits no code',async()=>{
    settings.agents.claude='revision B';settings.workflow='workflow B';settings.catalog_version='catalog-2';
    save(path.join(project,'work-context.json'),settings);
    fs.writeFileSync(path.join(project,'.agents/skills/sample/SKILL.md'),'skill B');
    fs.writeFileSync(source,'material revision B');
    revision=await turn('claude','설정 변경 후 확인');
    assert.equal(revision.final.ok,true);assert.equal(revision.parent,first.id);
    assert.deepEqual(revision.final.changes,[]);
    assert.equal(revision.initial.base.files['example.txt'],first.final.after.files['example.txt']);
    for(const k of ['configVersion','workflowVersion','contextVersion'])assert.notEqual(revision.initial[k],first.initial[k]);
    assert.match(revision.initial.prompt,/revision B/); assert.match(revision.initial.prompt,/material revision B/);
    assert.equal(revision.initial.materials[0].sha256,digest('material revision B'));
    assert.equal((await api('/api/work-versions/'+first.id+'/material?id=guide')).content,'material revision A');
  });
  await test('work-history HTTP compares stored source lines, file counts, and parent versus current baselines',async()=>{
    const path='/api/work-versions/'+first.id+'/diff';
    const files=await api(path), row=files.files.find(f=>f.file==='example.txt');
    assert.deepEqual([row.added,row.removed],[1,1]);
    assert.deepEqual(row.editors,['claude']);
    assert.equal((await api(path+'?editor=codex')).total,0);
    assert.ok((await api('/api/work-versions?agent=claude&q=example.txt')).some(r=>r.id===first.id));
    assert.deepEqual(await api('/api/work-versions?agent=codex&q=example.txt'),[]);
    const patch=await api(path+'?view=patch&path=example.txt');
    assert.match(patch.patch,/-before/);assert.match(patch.patch,/\+after/);
    const text=await api(path+'?view=source&path=example.txt');assert.equal(text.before.text,'before');
    const other='/api/work-versions/'+revision.id+'/diff';
    assert.equal((await api(other)).total,0);
    assert.ok((await api(other+'?base=parent')).files.some(f=>f.file==='work-context.json'));
    for(const [name,type] of [['code-diff.js','javascript'],['code-diff.css','css']]){
      const asset=await fetch(base+'/versions/'+name);assert.equal(asset.status,200);assert.ok(asset.headers.get('content-type').includes(type));
      if(type==='javascript')new Script(await asset.text());
    }
  });
  await test('failure after write preserves both files and failure reason',async()=>{
    failed=await turn('claude','쓰기 후 실패',project,{versionFixture:{text:'partial',fail:true}});
    assert.equal(failed.final.ok,false);
    assert.ok(failed.final.error); assert.deepEqual((await fileVersion(failed,'example.txt')).after,'partial');
    assert.equal(failed.final.changes[0].change,'modified');
  });
  await test('before and after restore into separate new folders, original and arbitrary binary bytes survive',async()=>{
    before=await fork(first,'before');after=await fork(first,'after');
    assert.notEqual(before.folder,after.folder);assert.equal(after.project,first.project);
    assert.equal(fs.readFileSync(path.join(before.folder,'example.txt'),'utf8'),'before');
    assert.equal(fs.readFileSync(path.join(after.folder,'example.txt'),'utf8'),'after');
    assert.equal(fs.readFileSync(path.join(project,'example.txt'),'utf8'),'partial');
    assert.deepEqual(fs.readFileSync(path.join(after.folder,'binary.dat')),Buffer.from([0,255,13,10]));
    assert.deepEqual(fs.readdirSync(path.join(after.folder,'empty')),[]);
    assert.equal(fs.readFileSync(path.join(after.folder,'.agents/skills/sample/SKILL.md'),'utf8'),'skill A');
  });
  await test('other agent continues the restored version with the pinned external material and parent summary',async()=>{
    review=await turn('codex','분기된 이력 확인',after.folder);
    assert.equal(review.status,'성공');assert.equal(review.parent,first.id);
    assert.equal(review.project,first.project);assert.equal(review.initial.branchPoint,'after');
    assert.equal(review.initial.workflow.definition,'workflow A');
    for(const text of ['첫 번째 변경','example.txt','material revision A','Codex local instruction'])assert.ok(review.initial.prompt.includes(text));
    assert.ok(!review.initial.prompt.includes('material revision B'));
  });
  await test('before-branch prompt identifies pre-edit state, third model completes',async()=>{
    const r=await turn('antigravity','시작 전 복원에서 확인',before.folder);
    assert.equal(r.final.ok,true);assert.equal(r.initial.branchPoint,'before');
    assert.match(r.initial.prompt,/시작 전 파일/); assert.equal(r.initial.agent,'antigravity');
  });
  await test('missing interaction header, foreign origin and selection outside trial are rejected',async()=>{
    const post={method:'POST',body:JSON.stringify({point:'after'})};
    const url=base+'/api/work-versions/'+first.id+'/fork';
    assert.equal((await fetch(url,post)).status,403);
    assert.equal((await fetch(url,{...post,headers:{origin:'http://elsewhere.invalid','X-Agent-Chat':'1'}})).status,403);
    await assert.rejects(api('/api/send',{cwd:temp,agent:'codex',text:'wrong folder'}));
    await assert.rejects(fork(first,'unknown'));
  });
  await test('model-free definition edits are immutable and apply on a new branch only',async()=>{
    const route='/api/work-versions/'+first.id+'/definitions';
    const baseline=await api(route);assert.equal(baseline.base.workflow,'workflow A');
    const count=(await api('/api/work-versions')).length;
    const one={name:'editor revision',spec:{agents:{codex:'editor guidance'},workflow:'editor workflow'}};
    const v=await api(route,one);
    assert.equal((await api(route,one)).id,v.id);
    const v2=await api(route,{...one,parent:v.id,spec:{agents:{},workflow:'review workflow'}});
    const history=(await api(route)).history;
    assert.equal(history.find(d=>d.id===v2.id).parent,v.id);
    assert.equal(history.find(d=>d.id===v.id).spec.workflow,'editor workflow');
    assert.equal((await api('/api/work-versions')).length,count);
    const b=await api('/api/work-versions/'+first.id+'/fork',{point:'after',definition:v.id});
    const load=f=>JSON.parse(fs.readFileSync(path.join(f,'work-context.json'),'utf8'));
    assert.equal(load(project).workflow,'workflow B');assert.equal(load(b.folder).definition_revision,v.id);
    const run=await turn('codex','저장한 설정으로 실행',b.folder);
    assert.equal(run.initial.definitionRevision,v.id);assert.match(run.initial.prompt,/editor guidance/);
    assert.equal(run.initial.workflow.definition,'editor workflow');
    assert.match(run.initial.prompt,/material revision A/);
  });
  await test('partial snapshots show exclusion; a branch is made without the excluded files and lists them',async()=>{
    fs.writeFileSync(path.join(project,'.env'),'private-test-fixture');
    const r=await turn('codex','제외 파일 확인');assert.ok(r.initial.base.skipped.includes('.env'));
    assert.deepEqual(await fileVersion(r,'.env'),{file:'.env',before:null,after:null});
    const b=await fork(r,'before'); // 1.5.0: one excluded file such as .env no longer blocks the branch
    assert.ok(b.folder && (b.notCopied||[]).includes('.env') && b.notCopiedCount>=1, JSON.stringify(b));
    assert.ok(!fs.existsSync(path.join(b.folder,'.env')), 'the secret is not copied into the branch');
  });
  await test('fork origin and child remain navigable after the child finishes',async()=>{
    const r=await api('/api/work-versions/'+first.id);
    assert.ok(r.children.some(c=>c.id===review.id));
    assert.ok(r.branches.some(b=>b.folder===review.folder && b.point==='after'));
  });
  await test('shared folder, lost terminal events, and an unavailable final directory are recorded explicitly',async()=>{
    const {WorkVersions}=require('../src/versions/work-versions');
    const state=path.join(temp,'store-test'),folder=path.join(area,'short-lived');
    fs.mkdirSync(folder); fs.writeFileSync(path.join(folder,'one.txt'),'start');
    const a=new WorkVersions(state,area);
    const job={id:'j-unit',agent:'codex',cwd:folder,text:'unit check'};
    let abandoned;
    try {
      const firstRun=a.begin(job,{},{},'request');
      a.event(firstRun,'file.edited',{path:'before-overlap.txt'});
      const child={...job,id:'j-unit-child',agent:'claude',delegateFrom:job.id};
      const secondRun=a.begin(child,{},{},'delegation');
      assert.ok(a.record(firstRun).events.some(e=>e.type==='workspace.shared'));
      assert.ok(a.record(firstRun).related.some(e=>e.id===secondRun));
      a.event(firstRun,'file.edited',{path:path.join(folder,'one.txt')});
      a.event(secondRun,'file.edited',{path:'one.txt'});
      a.event(secondRun,'file.edited',{path:'../outside.txt'});
      a.event(secondRun,'file.edited',{path:'.env'});
      fs.writeFileSync(path.join(folder,'one.txt'),'shared');
      a.finish(secondRun,child,{ok:true,answer:'done'});
      a.event(firstRun,'file.edited',{path:'after-overlap.txt'});
      const reports=a.record(secondRun).events.filter(e=>e.type==='file.edited').map(e=>[e.body.agent,e.body.file]);
      assert.deepEqual(reports,[['codex','one.txt'],['claude','one.txt']]);
      assert.deepEqual((await a.compareFiles(secondRun,new URLSearchParams())).files[0].editors,['claude','codex']);
      fs.unlinkSync(path.join(folder,'one.txt'));fs.rmdirSync(folder);
      a.finish(firstRun,job,{ok:true,answer:'tool finished'});
      const partial=a.record(firstRun);
      assert.equal(partial.final.ok,false);assert.equal(partial.final.executionOk,true);
      assert.ok(partial.final.captureError);assert.equal(partial.final.after,null);
      assert.throws(()=>a.fork(firstRun,'after'));assert.ok(fs.existsSync(a.fork(firstRun,'before').folder));
      fs.mkdirSync(folder);abandoned=a.begin(job,{},{},'about to stop');
    } finally {a.db.close();}
    const b=new WorkVersions(state,area);
    try {assert.equal(b.record(abandoned).status,'종료 기록 없음');assert.throws(()=>b.fork(abandoned,'after'));}finally{b.db.close();}
  });
  await test('persistent history, blobs, versions and branches survive restart',async()=>{
    await stop(); await start();
    assert.equal((await api('/api/work-versions/'+first.id)).final.ok,true);
    assert.equal((await api('/api/work-versions/'+review.id)).parent,first.id);
    assert.equal((await fileVersion(failed,'example.txt')).after,'partial');
    const db=new DatabaseSync(path.join(temp,'state','work-versions.sqlite'),{readOnly:true});
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM objects WHERE hash=?').get(digest('after')).n,1);
      assert.equal(db.prepare('SELECT count(*) AS n FROM objects WHERE hash=?').get(digest('private-test-fixture')).n,0);
    } finally {db.close();}
  });
  await test('three CLI adapters distinguish confirmed edits from failures, reads and missing tool reports',async()=>{
    const folder=path.join(area,'adapter-edits');
    fs.mkdirSync(folder);
    for(const agent of ['claude','codex','antigravity']){
      const events=[];
      for(const [id,file,ok] of [['1','adapter.txt',true],['2','denied.txt',false]]){
        if(agent==='claude'){
          events.push({type:'assistant',message:{content:[{type:'tool_use',id,name:'Edit',input:{file_path:file}}]}},
            {type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error:!ok,content:'edit'}]}});
        }else if(agent==='codex'){
          events.push({type:'item.completed',item:{type:'file_change',id,status:ok?'completed':'failed',changes:[{kind:'update',path:file}]}});
        }else{
          events.push({event:'step_update',step_update:{step_type:'tool',state:ok?'DONE':'ERROR',tool_name:'edit_file',tool_info:{parameters:{TargetFile:file}}}});
        }
      }
      if(agent==='claude')events.push({type:'assistant',message:{content:[{type:'tool_use',id:'read',name:'Read',input:{file_path:'read.txt'}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'read',is_error:false,content:'read'}]}});
      const entry=await turn(agent,'adapter evidence '+agent,folder,{editReports:events});
      assert.deepEqual(entry.events.filter(e=>e.type==='file.edited').map(e=>e.body.file),['adapter.txt']);
      const list=await api('/api/work-versions/'+entry.id+'/diff?editor='+agent);
      assert.deepEqual(list.files.map(f=>[f.file,f.editors]),[['adapter.txt',[agent]]]);
    }
  });
  await test('studio HTTP, three native chat turns, role binding, release evaluation and restore to an earlier trace',async()=>{
    const route='/api/work-versions/'+first.id+'/studio',op=(op,args={})=>api(route,{op,...args});
    const page=await fetch(base+'/versions/studio');assert.match(await page.text(),/에이전트 작업공간/);
    new Script(await(await fetch(base+'/versions/studio.js')).text());
    const edits=await op('fork',{title:'studio write test',owner:'codex',from:'record',point:'after'});
    let rev=edits.tip;
    for(const text of ['intermediate','after']){
      const result=await op('write',{task:edits.id,expected:rev,path:'example.txt',text});
      rev=result.tip;
    }
    const t=await op('fork',{title:'managed HTTP',owner:'codex',from:'record',point:'after'});
    const d=await op('draft',{name:'trial A',spec:{agents:{codex:{instruction:'RUN-PROFILE-TEST'}},routing:{entry:'select',nodes:{select:{contains:'review',yes:'review',no:'build'},review:{agent:'claude',mode:'readonly',instruction:'ROUTED-REVIEW-MARK'},build:{agent:'codex'}}},evaluation:[{requestIncludes:'상태 A',answerIncludes:'ok'}]}});
    await op('set-trial',{task:t.id,expected:t.tip,draft:d.id});
    const {folder}=await op('checkout',{task:t.id});
    const a=await turn('codex','상태 A private-first-token',folder);assert.equal(a.final.ok,true,JSON.stringify(a.final));assert.match(a.initial.prompt,/RUN-PROFILE-TEST/);
    const stateA=await op('status',{task:t.id});assert.notEqual(stateA.selected.tip,t.tip);
    const b=await turn('codex','상태 B second-token',folder);assert.equal(b.final.ok,true,JSON.stringify(b.final));assert.match(b.initial.prompt,/private-first-token/);
    const c=await turn('codex','상태 C third-token',folder);assert.equal(c.final.ok,true,JSON.stringify(c.final));assert.match(c.initial.prompt,/private-first-token/);assert.match(c.initial.prompt,/second-token/);
    const history=await op('history',{task:t.id});assert.ok(history.trace.frames.some(f=>f.request===a.initial.request));assert.equal(history.trace.frames.at(-1).request,c.initial.request);
    const forked=await op('fork',{owner:'codex',title:'rewind',revision:stateA.selected.tip});
    const rew=await turn('codex','rewound', (await op('checkout',{task:forked.id})).folder);assert.match(rew.initial.prompt,/private-first-token/);assert.doesNotMatch(rew.initial.prompt,/second-token|third-token/);
    const other=await op('fork',{owner:'claude',title:'other role',revision:stateA.selected.tip});const privateTrace=await turn('claude','verify role', (await op('checkout',{task:other.id})).folder);
    assert.doesNotMatch(privateTrace.initial.prompt,/private-first-token/);
    const report=await op('evaluate',{draft:d.id});assert.equal(report.runs,3);
    const next=await op('status',{task:t.id}), routeRequest={task:t.id,expected:next.selected.tip,request:'fake review stage'};
    const preview=await op('route-preview',routeRequest);assert.deepEqual(preview.steps,['select','review']);
    const routed=await op('route-turn',{...routeRequest,expectedDefinition:preview.definition});assert.equal(routed.agent,'claude');assert.equal((await op('status',{task:routed.task})).selected.parent,t.id);
    let routedRecord;for(let i=0;i<100;i++){const rows=await api('/api/work-versions?q=fake%20review%20stage'),r=rows.find(x=>x.request===routeRequest.request && x.status==='성공');if(r){routedRecord=await api('/api/work-versions/'+r.id);break;}await wait(70);}
    assert.ok(routedRecord);assert.deepEqual(routedRecord.initial.config.studio.route,preview.steps);assert.equal(routedRecord.initial.config.mode,'readonly');assert.match(routedRecord.initial.prompt,/ROUTED-REVIEW-MARK/);
    await assert.rejects(op('draft',{name:'cycle',spec:{routing:{entry:'a',nodes:{a:{contains:'x',yes:'a',no:'a'}}}}}),/순환/);
    const g=await op('git-export');assert.ok(g.httpRepository);
    const clone=path.join(temp,'git-over-http');
    await require('node:util').promisify(require('node:child_process').execFile)('git',['clone','--no-checkout','--filter=blob:none',g.httpRepository,clone],{windowsHide:true,timeout:20000});
    const show=await require('node:util').promisify(require('node:child_process').execFile)('git',['-C',clone,'show','main:example.txt'],{windowsHide:true,timeout:20000});
    assert.equal(show.stdout,'after');
    const {url}=await op('mount',{task:t.id});
    const list=await fetch(base+url,{method:'PROPFIND',headers:{Depth:'1'}});assert.equal(list.status,207);assert.match(await list.text(),/example.txt/);
    const range=await fetch(base+url+'example.txt',{headers:{Range:'bytes=1-2'}});assert.equal(range.status,206);assert.equal(await range.text(),'ft');
    const put=await fetch(base+url+'new.txt',{method:'PUT',headers:{'If-None-Match':'*'},body:'sample'});assert.ok(put.ok,await put.text());
    const stale=await fetch(base+url+'new.txt',{method:'PUT',headers:{'If-None-Match':'*'},body:'different'});assert.equal(stale.status,412);
    await stop();await start();const reloaded=await op('status',{task:t.id});assert.equal(reloaded.trialDraft,d.id);assert.ok(reloaded.files.includes('new.txt'));
  });
  await test('unregistered conversations, historical turns and tracked diff links are visible by conversation',async()=>{
    await stop();process.env.WORK_TRACK_ONLY='1';await start();
    const folder=path.join(temp,'ordinary-folder');fs.mkdirSync(folder);
    fixture({});
    const {jobId}=await api('/api/send',{agent:'claude',text:'untracked history fixture',cwd:folder,resume:false});
    let sid,run;
    for(let i=0;i<80&&!run;i++){
      const conv=(await api('/api/sessions?history=1')).sessions.find(c=>c.cwd===folder && c.count>0);
      if(conv){sid=conv.root;run=(await api('/api/steps?history=1&session='+sid)).records.find(r=>r.jobId===jobId && r.ok);}
      if(!run)await wait(100);
    }
    assert.equal(run?.request,'untracked history fixture');
    assert.ok(!(await api('/api/work-versions?q=untracked%20history%20fixture')).length);
    assert.ok((await api('/api/entries?history=1&session='+sid)).entries.every(e=>e.session_id===sid));
    const siblings=Array.from({length:202},(_,i)=>({role:'user',ts:'2020-01-01T00:00:00Z',agent:'claude',session_id:'archived-'+i,summary:'old request',cwd:folder}));
    fs.appendFileSync(path.join(temp,'handoff.jsonl'),siblings.map(r=>JSON.stringify(r)).join('\n')+'\n');
    assert.equal((await api('/api/sessions')).sessions.length,200);
    assert.ok((await api('/api/sessions?history=1')).sessions.some(c=>c.root==='archived-201'));
    const tracked=(await api('/api/steps?history=1&session='+first.final.session)).records;
    assert.equal(tracked.filter(r=>r.version===first.id).length,1);
    const trackedTurn=tracked.find(r=>r.version===first.id);
    assert.deepEqual(trackedTurn.changedFiles,['example.txt']);
    assert.equal(trackedTurn.completeDiff,1);
    assert.ok(trackedTurn.session_id && trackedTurn.started);
    const edits=(await api('/api/steps?history=1&session='+first.final.session)).fileEdits;
    assert.deepEqual(edits,[]);
    assert.ok((await api('/api/work-versions?changedOnly=1')).some(r=>r.id===first.id));
    const html=await(await fetch(base+'/versions')).text();
    assert.ok(!html.includes('개별 저장 이력') && !html.includes('중간본 열기'), 'intermediate save UI must be removed');
    assert.ok(html.includes('대화별 통합 기록') && html.includes('프로젝트별 타임라인') && html.includes('mountInlineDiff'));
    const mainHtml=await(await fetch(base+'/')).text();
    assert.ok(mainHtml.includes('data-cmenu') && mainHtml.includes('/versions#c='));
    const ui=await(await fetch(base+'/chat-ui.js')).text();
    const labels=ui.slice(ui.indexOf('function legacySource('),ui.indexOf('// End of shared prompt labels.'));
    const group=new Script(labels+html.slice(html.indexOf('function groupConversationTurns('),html.indexOf('function conversationHistory('))+';groupConversationTurns').runInNewContext({ T: identityT });
    const example=[
      {kind:'run',data:trackedTurn},
      {kind:'message',data:{role:'user',summary:trackedTurn.request,session_id:trackedTurn.session_id,agent:trackedTurn.agent,ts:trackedTurn.started}},
      {kind:'message',data:{role:'assistant',summary:'fixture answer',session_id:trackedTurn.session_id,agent:trackedTurn.agent,ts:trackedTurn.ts}},
      {kind:'files',data:{jobId:trackedTurn.jobId,ts:trackedTurn.ts,agent:trackedTurn.agent,files:[{path:'example.txt'}]}}
    ];
    const grouped=group(example);
    assert.equal(grouped.length,1);assert.equal(grouped[0].data.answer,'fixture answer');
    const relay={kind:'message',data:{...example[1].data,summary:'keep the setting',inboxJob:trackedTurn.jobId,
      promptSource:{kind:'peer',agent:'claude',channel:'instruction',number:77}}};
    const withRelay=group([example[0],example[1],relay,example[2]]);
    assert.equal(withRelay.length,2);
    assert.equal(withRelay.find(x=>x.kind==='turn').data.answer,'fixture answer');
    assert.equal(withRelay.find(x=>x.kind==='message').data.promptSource.channel,'instruction');
    // A missing hook or journal entry must not let a different sender claim a matching turn.
    const assigned={kind:'delegate',agent:'codex',number:1};
    const sameTime=(left,right)=>group([
      {kind:'run', data:{...trackedTurn,promptSource:left}},
      {kind:'message',data:{...example[1].data,promptSource:right}},
      example[2],
    ]);
    for(const other of [{kind:'user'},{kind:'forward'},{kind:'peer'},
        {...assigned,agent:'antigravity'},{...assigned,number:2}]){
      const split=sameTime(assigned,other);
      assert.equal(split.length,2);
      assert.equal(split.find(x=>x.data.jobId===trackedTurn.jobId).data.answer,trackedTurn.answer);
      assert.equal(split.find(x=>x.data.promptSource===other).data.answer,'fixture answer');
    }
    assert.equal(sameTime(assigned,{...assigned}).length,1);
    const direct={kind:'user'};
    assert.equal(sameTime(direct,direct).length,1);
    assert.equal(group([{kind:'message',data:{role:'user',summary:'a',ts:'1',session_id:'a',agent:'codex'}},{kind:'message',data:{role:'assistant',summary:'b',ts:'2',session_id:'fork',agent:'codex'}}]).length,2);
    assert.ok(!tracked.some(r=>r.jobId===jobId));
  });
  await test('a scratch turn records confirmed edits but excludes concurrent writes in a different registered Git project',async()=>{
    const {execFileSync}=require('node:child_process');
    const regEdited=path.join(temp,'reg-git-edited'), regIdle=path.join(temp,'reg-git-idle'), scratchCwd=path.join(temp,'scratch-chat');
    for(const d of [regEdited,regIdle,scratchCwd])fs.mkdirSync(d,{recursive:true});
    for(const [dir,name] of [[regEdited,'app.js'],[regIdle,'idle.js']]){
      fs.writeFileSync(path.join(dir,'.gitignore'),'ignored.log\n');
      fs.writeFileSync(path.join(dir,name),'export const v = 1;\n');
      execFileSync('git',['init','-q'],{cwd:dir,windowsHide:true});
      execFileSync('git',['-c','user.name=t','-c','user.email=t@local','add','.'],{cwd:dir,windowsHide:true});
      execFileSync('git',['-c','user.name=t','-c','user.email=t@local','commit','-qm','init'],{cwd:dir,windowsHide:true});
    }
    await api('/api/work-versions/projects',{projectId:'reg-edited',name:'등록 수정 프로젝트',folder:regEdited});
    await api('/api/work-versions/projects',{projectId:'reg-idle',name:'등록 미변경 프로젝트',folder:regIdle});
    fixture({
      assertNoServerEnv:true, delay:{claude:1200},
      externalEdits:[
        {path:path.join(regEdited,'app.js'),text:'export const v = 2;\n'},
        {path:path.join(regEdited,'ignored.log'),text:'secret noise ignored by git\n'}
      ]
    });
    const {jobId}=await api('/api/send',{agent:'claude',text:'cross-cwd registered edit test',cwd:scratchCwd,resume:false});
    // The CLI starts after baseline capture. Change a separate repository
    // from this test process while the CLI is working in the scratch folder.
    const edited=()=>fs.readFileSync(path.join(regEdited,'app.js'),'utf8').includes('v = 2');
    for(let i=0;i<200&&!edited();i++)await wait(25);
    assert.ok(edited(),'the fake CLI completed its edit');
    fs.writeFileSync(path.join(regIdle,'idle.js'),'export const v = 99;\n');
    assert.ok((await api('/api/meta')).running.claude.includes(jobId),'the external write overlapped the CLI turn');
    let watchedRun=null;
    for(let i=0;i<100&&!watchedRun;i++){
      const rows=await api('/api/work-versions?changedOnly=1&q=cross-cwd%20registered%20edit%20test');
      if(rows.length){watchedRun=await api('/api/work-versions/'+rows[0].id);break;}
      await wait(100);
    }
    assert.ok(watchedRun,'turn editing registered project from scratch cwd must record a version run');
    assert.equal(watchedRun.project,'reg-edited');
    assert.deepEqual(watchedRun.final.changes.map(c=>c.file),['app.js'],'gitignored files must not enter diff');
    const diffRes=await api('/api/work-versions/'+watchedRun.id+'/diff?editor=claude');
    assert.deepEqual(diffRes.files.map(f=>[f.file,f.editors]),[['app.js',['claude']]]);
    const idleRuns=(await api('/api/work-versions')).filter(r=>r.project==='reg-idle');
    assert.equal(idleRuns.length,0,'a concurrent change to another registered project must produce 0 runs for this turn');
    const stepRecs=(await api('/api/steps?history=1&session='+watchedRun.final.session)).records;
    const stepTurn=stepRecs.find(r=>r.jobId===jobId);
    assert.equal(stepTurn?.version,watchedRun.id);
    assert.deepEqual(stepTurn?.changedFiles,['app.js']);
  });
  await test('git-free non-git unregistered & touched-mode projects auto-record identical turn diffs without secrets',async()=>{
    await stop();process.env.WORK_ALLOW_TEMP_AUTO='1';await start();
    const nonGitUnreg=path.join(temp,'non-git-notes'), touchedReg=path.join(temp,'touched-ml-proj'), scratch2=path.join(temp,'scratch-chat-2');
    for(const d of [nonGitUnreg,touchedReg,scratch2])fs.mkdirSync(d,{recursive:true});
    fs.writeFileSync(path.join(nonGitUnreg,'plan.md'),'v1 plan\n');
    fs.writeFileSync(path.join(touchedReg,'train.py'),'lr = 0.01\n');
    await api('/api/work-versions/projects',{projectId:'touched-ml',name:'대용량 ML 테스트',folder:touchedReg,trackMode:'touched',autoPush:false});
    fixture({
      assertNoServerEnv:true,
      externalEdits:[
        {path:path.join(nonGitUnreg,'plan.md'),text:'v2 plan updated\n'},
        {path:path.join(nonGitUnreg,'.env'),text:'SECRET=must-not-capture\n'},
        {path:path.join(touchedReg,'train.py'),text:'lr = 0.001\n'}
      ]
    });
    const {jobId}=await api('/api/send',{agent:'claude',text:'git-free touched auto capture test',cwd:scratch2,resume:false});
    let matched=[];
    for(let i=0;i<100&&matched.length<2;i++){
      matched=await api('/api/work-versions?changedOnly=1&q=git-free%20touched%20auto%20capture%20test');
      if(matched.length<2)await wait(100);
    }
    assert.equal(matched.length,2,'both non-git unregistered folder and touched-mode registered project must record turns');
    const mlRow=matched.find(r=>r.project==='touched-ml');
    const unregRow=matched.find(r=>r.project!=='touched-ml');
    assert.ok(mlRow && unregRow);
    const mlRec=await api('/api/work-versions/'+mlRow.id);
    const unregRec=await api('/api/work-versions/'+unregRow.id);
    assert.equal(mlRec.initial.captureMode,'touched');
    assert.equal(mlRec.initial.registered,true);
    assert.deepEqual(mlRec.final.changes.map(c=>c.file),['train.py']);
    assert.equal(unregRec.initial.captureMode,'touched');
    assert.equal(unregRec.initial.registered,false);
    assert.deepEqual(unregRec.final.changes.map(c=>c.file),['plan.md'],'.env must be excluded from auto capture');
    const mlDiff=await api('/api/work-versions/'+mlRow.id+'/diff');
    assert.equal(mlDiff.files[0].file,'train.py');
    assert.equal(mlDiff.files[0].added,1);assert.equal(mlDiff.files[0].removed,1);
    const sum=await api('/api/work-versions/summary');
    assert.ok(sum.projects.some(p=>p.project==='touched-ml' && p.changeRuns>=1));
    assert.ok(sum.bySession[mlRec.final.session]?.changeRuns>=2);
    const filtered=await api('/api/work-versions?changedOnly=1&project=touched-ml');
    assert.ok(filtered.length>=1 && filtered.every(r=>r.project==='touched-ml'));
    const steps=(await api('/api/steps?history=1&session='+mlRec.final.session)).records;
    const multiTurn=steps.find(r=>r.jobId===jobId);
    assert.equal(multiTurn?.versions?.length,2,'multi-project turn must attach both diffs to one conversation turn card');
    delete process.env.WORK_ALLOW_TEMP_AUTO;
  });
  await test('zero-config default startup enables self-VCS and captures first-turn diff in brand-new non-git folder',async()=>{
    await stop();
    await start({zeroConfig:true});
    const freshFolder=path.join(temp,'zero-config-proj');
    fs.mkdirSync(freshFolder,{recursive:true});
    fs.writeFileSync(path.join(freshFolder,'hello.txt'),'before\n');
    fixture({
      silentWrites:[{path:path.join(freshFolder,'hello.txt'),text:'after\n'}]
    });
    const {jobId}=await api('/api/send',{agent:'claude',text:'zero-config first turn edit',cwd:freshFolder,resume:false});
    let matched=[];
    for(let i=0;i<100&&!matched.length;i++){
      matched=await api('/api/work-versions?changedOnly=1&q=zero-config%20first%20turn%20edit');
      if(!matched.length)await wait(100);
    }
    assert.equal(matched.length,1,'default-ON self-VCS must auto-capture first-turn edits with zero env config and no git');
    const diff=await api('/api/work-versions/'+matched[0].id+'/diff');
    assert.equal(diff.files.length,1);
    assert.equal(diff.files[0].file,'hello.txt');
    assert.deepEqual([diff.files[0].added,diff.files[0].removed],[1,1]);
    const patch=await api('/api/work-versions/'+matched[0].id+'/diff?view=patch&path=hello.txt');
    assert.match(patch.patch,/-before\n\+after\n/);
    const steps=(await api('/api/steps?history=1&session='+encodeURIComponent(matched[0].session))).records;
    const step=steps.find(r=>r.jobId===jobId);
    assert.equal(step?.version,matched[0].id,'first-turn conversation record must link directly to its self-VCS diff');
    // Verify main chat /api/steps (non-history) attaches versions and /api/diff serves self-VCS diff for non-git folders!
    const chatSteps=(await api('/api/steps?session='+encodeURIComponent(matched[0].session))).records;
    const chatRec=chatSteps.find(r=>r.jobId===jobId);
    assert.ok(chatRec?.versions?.some(v=>v.version===matched[0].id && v.changedFiles.includes('hello.txt')),'settled chat card must receive versions for persistent changed-files bar');
    const chatDiff=await api('/api/diff?version='+encodeURIComponent(matched[0].id)+'&rel=hello.txt');
    assert.match(chatDiff.diff,/-before\n\+after\n/,'/api/diff must serve self-VCS turn diff even for non-git folders');
  });
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  await stop();
  const target=fs.realpathSync(temp);
  if(path.dirname(target)===fs.realpathSync(os.tmpdir()) && path.basename(target).startsWith('work-versions-check-')){
    fs.rmSync(target,{recursive:true,force:true,maxRetries:4,retryDelay:120});
  }
  console.log(passed+' integration scenarios passed');
});
