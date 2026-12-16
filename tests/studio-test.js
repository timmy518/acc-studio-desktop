'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const {WorkVersions}=require('../src/versions/work-versions'),{dispatch}=require('../src/studio/core/studio-operations');
const {setTimeout:wait}=require('node:timers/promises');
test('Codex project configurations accept persistent effort', () => {
  const { validate } = require('../src/studio/ops/studio-release');
  assert.doesNotThrow(() => validate({ agents: { codex: { model: 'gpt-6.3-astra', effort: 'persistent' } } }));
  for (const agent of ['claude', 'antigravity']) {
    assert.throws(() => validate({ agents: { [agent]: { effort: 'persistent' } } }), /추론 설정/);
  }
});
async function fixture(fn){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'agent-vcs-check-')),area=path.join(tmp,'projects'),folder=path.join(area,'demo');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'calc.js'),'function a(){return 1} function b(){return 2}\nmodule.exports={a,b};\n');
  fs.writeFileSync(path.join(folder,'test.js'),"const {a,b}=require('./calc'); require('node:assert/strict').ok(a()>0 && b()>0);");
  const v=new WorkVersions(path.join(tmp,'state'),area),job={id:'seed',cwd:folder,text:'baseline',agent:'codex'};
  const id=v.begin(job,{}, {},'baseline');v.finish(id,job,{ok:true,answer:'ready'});
  const r=v.record(id),s=v.studio,p=r.project,api=(op,a={})=>dispatch(s,r,{op,...a});
  const task=(owner='codex',more={})=>api('fork',{title:'작업',owner,...more});
  const tip=t=>s.task(p,t.id).tip;
  const edit=(t,name,text,more={})=>api('write',{task:t.id,path:name,text,expected:tip(t),...more});
  async function submit(t){
    const q=await api('submit',{task:t.id,expected:tip(t)});
    for(let i=0;i<200;i++){const entry=s.db.prepare('SELECT * FROM studio_queue WHERE id=?').get(q.id);if(!['pending','testing'].includes(entry.status))return {...entry,info:JSON.parse(entry.info||'null')};await wait(35);}
    throw Error('queue timed out');
  }
  await new Promise(resolve=>setImmediate(resolve));
  try{await fn({tmp,v,r,s,p,id,folder,api,task,tip,edit,submit});}
  finally{for(let i=0;i<150 && s.running.size;i++)await wait(20);v.db.close();fs.rmSync(tmp,{recursive:true,force:true});}
}
test('logical forks use a shared revision, immutable chunks save storage, role scopes and stale writes hold',()=>fixture(async({s,v,p,task,api,edit,tip})=>{
  const a=await task(),b=await task('claude');assert.equal(a.tip,b.tip);assert.equal(a.folder,null);
  await edit(a,'private/codex/note.md','sensitive fixture',{space:'context'});
  assert.deepEqual(s.context(s.task(p,a.id),'claude'),[]);
  assert.throws(()=>s.read(s.task(p,a.id),{space:'context',path:'private/codex/note.md'},'claude'),/허용/);
  await assert.rejects(api('write',{task:a.id,path:'other',text:'bad',expected:a.tip}),/바뀌/);
  await assert.rejects(edit(a,'../outside','x'),/경로/);
  const bytes=crypto.randomBytes(4*1024*1024),changed=Buffer.from(bytes);changed[30000]^=123;
  const k=v.put(bytes),count=()=>s.db.prepare('SELECT count(*) n FROM content_chunks').get().n,n=count(),k2=v.put(changed);
  assert.ok(n>=8);assert.ok(count()<n*1.5);assert.deepEqual(v.object(k),bytes);assert.deepEqual(v.object(k2),changed);
  const ca=await api('checkout',{task:a.id}),cb=await api('checkout',{task:b.id});assert.notEqual(ca.folder,cb.folder);
  fs.writeFileSync(path.join(ca.folder,'local.txt'),'editor');
  await assert.rejects(api('submit',{task:a.id,expected:tip(a)}),/체크포인트/);
  await api('checkpoint',{task:a.id,expected:tip(a)});assert.equal((await api('read',{task:a.id,path:'local.txt'})).text,'editor');
}));
test('symbol claims and reviewed semantic merge preserve two independent edits; failing candidate cannot change main',()=>fixture(async({s,p,task,api,edit,tip,submit})=>{
  const a=await task(),b=await task('claude');const orig=(await api('read',{task:a.id,path:'calc.js'})).text;
  await api('claim',{task:a.id,path:'calc.js',symbol:'a'});
  await assert.rejects(api('claim',{task:b.id,path:'calc.js',symbol:'a'}),/선점/);
  await assert.rejects(edit(b,'calc.js',orig.replace('return 1','return 9')),/선점/);
  await edit(a,'calc.js',orig.replace('return 1','return 3'));await edit(b,'calc.js',orig.replace('return 2','return 4'));
  assert.equal((await submit(a)).status,'merged');const next=await submit(b);assert.equal(next.status,'merged',JSON.stringify(next.info));
  const head=s.project(p).main;const result=s.v.object(s.rev(p,head).tree.files['calc.js']).toString();assert.match(result,/return 3/);assert.match(result,/return 4/);
  const bad=await task();const rr=await api('review',{task:bad.id,expected:tip(bad)});assert.throws(()=>s.requireReview(s.task(p,bad.id),{gates:{requireReview:true}}),/승인/);await api('decide',{task:bad.id,expected:tip(bad),review:rr.id,decision:'approved',note:'verified'});s.requireReview(s.task(p,bad.id),{gates:{requireReview:true}});await edit(bad,'calc.js',result.replace('return 4','return -4'));assert.throws(()=>s.requireReview(s.task(p,bad.id),{gates:{requireReview:true}}),/승인/);const q=await submit(bad);assert.equal(q.status,'failed');assert.equal(s.project(p).main,head);
}));
test('conflicts persist while branch history is readable, can be resolved, undone and submitted again',()=>fixture(async({api,task,edit,tip,submit,s,p})=>{
  const a=await task(),b=await task('antigravity');await edit(a,'config.json','{"value":1}');await edit(b,'config.json','{"value":2}');
  assert.equal((await submit(a)).status,'merged');const q=await submit(b);assert.equal(q.status,'conflict');assert.equal(q.info.conflicts[0].name,'config.json');assert.ok((await api('history',{task:b.id})).meta.conflicts.length);
  await edit(b,'while-conflicted.txt','still working');await assert.rejects(edit(b,'config.json','{}'),/충돌/);
  assert.equal((await api('read',{task:b.id,path:'config.json'})).text,'{"value":2}');
  await api('resolve',{task:b.id,expected:tip(b),choices:[{kind:'files',path:'config.json',use:'text',text:'{"value":3}'}]});
  const ops=(await api('status',{task:b.id})).ops,op=ops[0];
  await api('undo',{task:b.id,expected:tip(b),operation:op.id});
  const undo=(await api('status',{task:b.id})).ops[0];await api('undo',{task:b.id,expected:tip(b),operation:undo.id});
  assert.equal((await submit(b)).status,'merged');const result=s.rev(p,s.project(p).main).tree.files['config.json'];assert.deepEqual(JSON.parse(s.v.object(result)),{value:3});assert.ok(s.rev(p,s.project(p).main).tree.files['while-conflicted.txt']);
}));
test('SQL changes run inside a branch, totals and row previews match; restricted queries cannot attach other databases',()=>fixture(async({api,s,p,task,tip,submit})=>{
  const a=await task();const doSql=(t,query,readonly=false)=>api('sql',{task:t.id,path:'example.db',expected:tip(t),sql:query,readonly});
  await doSql(a,'CREATE TABLE x(id INTEGER PRIMARY KEY,v TEXT)');await doSql(a,"INSERT INTO x VALUES(1,'base')");
  assert.equal((await submit(a)).status,'merged');
  const b=await task('claude');await doSql(b,"UPDATE x SET v='branch' WHERE id=1");
  const current=await task('codex');assert.equal((await doSql(current,'SELECT v FROM x',true)).rows[0].v,'base');
  const diff=await api('row-diff',{task:b.id,path:'example.db'});assert.equal(diff.total,1);assert.equal(diff.rows[0].before.v,'base');assert.equal(diff.rows[0].after.v,'branch');
  await assert.rejects(doSql(b,"ATTACH DATABASE ':memory:' AS outside"),/authorized|허가|권한/i);
  await assert.rejects(doSql(b,'DELETE FROM x',true),/authorized|허가|권한/i);
  assert.equal((await submit(b)).status,'merged');
}));
test('stack dependency order, whole project undo and restart-safe settings',()=>fixture(async({api,task,s,p,edit,tip,submit})=>{
  const a=await task();await edit(a,'one/value.json','{"x":1}');await edit(a,'two/value.json','{"x":2}');
  const safety=await api('point',{name:'before stack'});const old=s.project(p).main;
  const st=await api('stack',{task:a.id,expected:tip(a)});assert.equal(st.tasks.length,2);assert.equal((await api('status',{task:st.tasks[0]})).reviews[0].status,'open');
  const second=s.task(p,st.tasks[1]);await api('submit',{task:second.id,expected:second.tip});await wait(20);
  assert.equal(s.project(p).main,old);
  assert.equal((await submit(s.task(p,st.tasks[0]))).status,'merged');
  for(let i=0;i<150 && s.task(p,a.id).state!=='merged';i++)await wait(25);
  assert.equal(s.task(p,a.id).state,'merged');assert.notEqual(s.project(p).main,old);
  const restored=await api('restore',{point:safety.id,expectedGraph:(await api('status')).expectedGraph});
  assert.equal(restored.main,old);assert.notEqual(restored.safety,safety.id);assert.equal(s.task(p,a.id).state,'open');
}));
test('real Git client reads code and a separate checkpoint branch, blobless clone hydrates on demand, Git inbox imports',()=>fixture(async({api,task,s,p,tmp,edit,tip})=>{
  const a=await task();await edit(a,'한글.txt','first\n');const g=await api('git-export');
  const clone=path.join(tmp,'git-client');
  const git=(args,cwd=tmp)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']}).trim();
  git(['clone','--no-checkout','--filter=blob:none',g.repository,clone]);
  assert.match(git(['rev-list','--objects','--all','--missing=print'],clone),/^\?[a-z0-9]{40}$/m);
  git(['config','core.autocrlf','false'],clone);git(['checkout','-b','incoming','origin/tasks/'+a.id],clone);assert.equal(fs.readFileSync(path.join(clone,'한글.txt'),'utf8'),'first\n');
  fs.writeFileSync(path.join(clone,'external.txt'),'Git client');
  git(['add','external.txt'],clone);git(['-c','user.name=fixture','-c','user.email=test@localhost','commit','-m','fixture'],clone);
  git(['push','origin','HEAD:refs/heads/inbox/demo'],clone);
  await api('git-import',{task:a.id,expected:tip(a),name:'demo'});
  assert.equal((await api('read',{task:a.id,path:'external.txt'})).text,'Git client');
  assert.ok(git(['ls-tree','origin/agent-checkpoints-v1'],clone).includes('.json'));
}));

test('tool completion preserves write preconditions and a merge restores both code lineage and authorized conversation frames',()=>fixture(async({v,api,task,s,p,tip,submit,edit})=>{
  const t=await task(),folder=(await api('checkout',{task:t.id})).folder;
  const job={agent:'codex',id:'scope',cwd:folder,text:'remember this acceptance marker',status:'running',mode:'auto'};
  job.studio=s.runtime.prepare(job);job.version=v.begin(job,{},{},job.text);
  const apply=(op,body={})=>require('../src/studio/core/studio-agent').apply(v,job,{op,...body},async()=>({behavior:'allow'}));
  const status=await apply('status');v.event(job.version,'tool.result',{name:'status'});
  v.tx(()=>s.runtime.capture(job,job.version,v.snapshot(folder),'tool'));
  assert.notEqual(tip(t),status.revision);const updated=await apply('write',{space:'context',path:'private/codex/memo',text:'versioned detail',expected:status.revision});
  await assert.rejects(apply('write',{path:'stale',text:'no',expected:status.revision}),/바뀌/);
  await assert.rejects(apply('sql',{path:'db.sqlite',sql:'SELECT 1',readonly:'yes'}),/참 또는 거짓/);
  assert.equal((await apply('read',{space:'context',path:'private/codex/memo'})).text,'versioned detail');
  v.finish(job.version,job,{ok:true,answer:'remember a decision',usage:{input:119,output:10}});
  const historical=await api('history',{task:t.id});assert.ok(historical.trace.frames.some(x=>x.usage?.input===119));
  assert.equal((await submit(t)).status,'merged');
  const newer=await task();const trace=s.runtime.trace(s.rev(p,tip(newer)),'codex');assert.ok(trace.frames.some(x=>x.output==='remember a decision'));
  assert.doesNotMatch(JSON.stringify(s.runtime.trace(s.rev(p,tip(newer)),'claude')),/remember a decision|versioned detail/);
}));
test('evaluation, stable release, sticky canary, automatic rollback, project restoration and recovery survive actual runs',()=>fixture(async({v,api,task,s,p,tip})=>{
  const a=await task(),folder=(await api('checkout',{task:a.id})).folder;
  const draft=async label=>(await api('draft',{name:label,spec:{agents:{codex:{instruction:label}},evaluation:[{requestIncludes:'fixture eval',answerIncludes:'passed'}],rollback:{minRuns:1,errorPercent:100}}})).id;
  const first=await draft('stable'),second=await draft('candidate');
  function turn(key,ok,answer){const j={id:key,cwd:folder,agent:'codex',mode:'safe',text:'fixture eval',status:'running'};j.studio=s.runtime.prepare(j);
    const id=v.begin(j,{},{},j.text);v.finish(id,j,{ok,answer:answer??(ok?'passed':'failed test')});return j.studio.assignment;}
  const bind=d=>api('set-trial',{task:a.id,expected:tip(a),draft:d});
  const deploy=(d,n)=>api('deploy',{draft:d,percent:n,epoch:s.config.list(p).deployments[0]?.id||0});
  await assert.rejects(deploy(first,100),/평가/);
  await bind(first);assert.equal(turn('test-a',true).id,first);assert.equal((await api('evaluate',{draft:first})).ok,true);await deploy(first,100);
  const point=await api('point',{name:'stable trial'});const graph=(await api('status')).expectedGraph;
  await bind(second);assert.notEqual((await api('status')).expectedGraph,graph);
  assert.equal(turn('test-b',true).channel,'draft');assert.equal((await api('evaluate',{draft:second})).ok,true);
  await assert.rejects(deploy(first,1),/다른/);await deploy(second,25);await bind(null);
  const keys=Array.from({length:400},(_,i)=>'attempt-'+i);
  const can=keys.find(key=>s.config.assign(p,key).channel==='canary'),stable=keys.find(key=>s.config.assign(p,key).channel==='stable');assert.ok(can&&stable);
  assert.equal(turn(stable,true).id,first);assert.equal(turn(can,true,'wrong answer').id,second);assert.equal(s.config.channel(p).canary,null);assert.equal(s.config.channel(p).stable,first);
  await api('restore',{point:point.id,expectedGraph:(await api('status')).expectedGraph});assert.equal((await api('status',{task:a.id})).trialDraft,first);
}));
test('Windows file claims, archived dependencies, required tests and lossless JSON',()=>fixture(async({v,api,task,s,p,edit,tip})=>{
  const a=await task(),b=await task('claude');await api('claim',{task:a.id,path:'LIBFILE'});
  await assert.rejects(edit(b,'libfile','overlap'),/선점/);
  await api('submit',{task:b.id,expected:tip(b),dependencies:[a.id]});
  await assert.rejects(api('archive',{task:a.id,expected:tip(a)}),/의존/);await api('cancel',{task:b.id});
  await api('archive',{task:a.id,expected:tip(a)});await assert.rejects(api('submit',{task:b.id,expected:tip(b),dependencies:[a.id]}),/보관/);
  const gate=require('../src/studio/ops/studio-gate');assert.equal((await gate.check(v,{files:{}},{files:{}},{gates:{allowNoTests:false}})).ok,false);
  const merge=require('../src/studio/core/studio-merge').mergeFile,number='9007199254740993';const tree=(a,b,extra='')=>Buffer.from('{"id":'+number+',"a":'+a+',"b":'+b+extra+'}');
  const ok=merge('v.json',tree(1,1),tree(2,1),tree(1,2));assert.equal(ok.ok,true);assert.ok(ok.data.toString().includes(number));
  assert.equal(merge('v.json',tree(1,1,',"a":5'),tree(2,1),tree(1,2)).ok,false);
  await new Promise(resolve=>setImmediate(resolve));
}));

test('work history captures a large attachment by blocks and can recover its exact bytes', t => fixture(async ({ tmp, v, folder }) => {
  const objects = require('../src/studio/core/studio-objects');
  const name = 'payload.bin', file = path.join(tmp, name), expected = crypto.createHash('sha256');
  for (let i = 0; i <= 26; i++) {
    const part = Buffer.alloc(i === 26 ? 7 : 1024 * 1024, i);
    expected.update(part);
    fs.appendFileSync(file, part);
  }
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    if (typeof target === 'string') assert.notEqual(path.resolve(target), file, 'whole attachment read');
    return read(target, ...args);
  });
  const job = { id: 'attachment', cwd: folder, text: 'inspect', agent: 'codex',
    attachments: [{ name, path: file, type: 'application/octet-stream' }] };
  const id = v.begin(job, {}, {}, job.text);
  v.finish(id, job, { ok: true, answer: 'recorded' });
  const [item] = v.record(id).initial.attachments;
  assert.equal(item.bytes, 26 * 1024 * 1024 + 7);
  assert.equal(item.sha256, expected.digest('hex'));
  fs.unlinkSync(file);
  const actual = crypto.createHash('sha256');
  for (const block of objects.blocks(v.db, item.sha256)) actual.update(block);
  assert.equal(actual.digest('hex'), item.sha256);
}));
