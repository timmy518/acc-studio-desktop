'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {own,contextAccess,rel}=require('./studio-tree');
const objects=require('./studio-objects');
const {tools}=require('../ops/studio-release');
const rewind=require('./studio-rewind');
const equalFiles=(a,b)=>Object.keys(a).length===Object.keys(b).length && Object.entries(a).every(([k,v])=>own(b,k)===v);
// files a snapshot could not keep, leaving out the ones kept out on purpose (.env, keys: the secret-name rule), which never block
const {sensitive}=require('../../versions/version-inputs');
const gaps=s=>(s.skipped||[]).filter(r=>!String(r).split('/').some(p=>sensitive(p)));
const modeRank = { readonly: 0, plan: 0, safe: 1, auto: 2, bypass: 3 };
class Runtime{
  constructor(studio){
    this.s=studio;this.v=studio.v;this.db=studio.db;
    const clock=setInterval(()=>{if(!this.db.isOpen){clearInterval(clock);return;}if(this.v.active.size)this.db.prepare('UPDATE studio_runner_leases SET until=? WHERE worker=?').run(Date.now()+90000,this.s.worker);},15000);clock.unref();
    this.db.exec('CREATE TABLE IF NOT EXISTS studio_trials(task TEXT PRIMARY KEY,draft TEXT);CREATE TABLE IF NOT EXISTS studio_frames(rev TEXT PRIMARY KEY,run TEXT,seq INTEGER,trace TEXT);CREATE INDEX IF NOT EXISTS studio_frames_run ON studio_frames(run,seq);CREATE TABLE IF NOT EXISTS studio_rewinds(task TEXT PRIMARY KEY,agent TEXT NOT NULL,resume_id TEXT NOT NULL,source_rev TEXT NOT NULL,consumed INTEGER NOT NULL DEFAULT 0);');
  }
  frame(ref){
    const stored=JSON.parse(this.v.object(ref.trace).toString('utf8'));
    if(!Array.isArray(stored.events))stored.events=this.db.prepare('SELECT seq,at,type,body FROM events WHERE run=? AND seq<=? ORDER BY seq').all(ref.run,ref.seq).map(e=>({...e,body:JSON.parse(e.body)}));
    return stored;
  }
  trace(rev,actor,limit=40,opts={}){
    const allActors = opts && opts.allActors === true;
    const s=this.s,frames=[],seen=new Set(),todo=[rev.id];let bytes=0;
    while(todo.length && frames.length<limit){
      const id=todo.pop();if(!id||seen.has(id))continue;
      seen.add(id);const r=s.rev(rev.p,id);
      const frame=this.db.prepare('SELECT run,seq,trace FROM studio_frames WHERE rev=?').get(id);
      let visible=null;
      if(frame){
        if(!actor || allActors || r.meta.actor===actor)visible={revision:id,actor:r.meta.actor||null,sessionPointer:r.meta.sessionPointer||null,...this.frame(frame)};
        if(r.meta.prior)todo.push(r.meta.prior);
      }else if(r.run && r.meta.point){
        const record=this.v.record(r.run);
        if(!actor||allActors||actor===record.initial.agent)visible={revision:id,actor:record.initial.agent,point:r.meta.point,request:record.initial.request,inputs:record.initial.prompt,output:r.meta.point==='before'?null:record.final?.answer,events:r.meta.point==='before'?[]:record.events};
      }else {if(r.parent)todo.push(r.parent);if(r.other)todo.push(r.other);}
      if(visible){
        const length=JSON.stringify(visible).length;
        if(frames.length && bytes+length>100000){todo.push(id);break;}
        frames.push({at:r.at,...visible});bytes+=length;
      }
    }
    if(!frames.length)return null;
    frames.sort((a,b)=>a.at.localeCompare(b.at));const older=[...new Set(todo)].filter(Boolean);
    return {frames,older:older.at(-1)||null,more:older};
  }
  rolePolicyOf(assignment, agent) {
    const settings = assignment?.spec?.agents?.[agent] || {};
    if (!settings.role) return null;
    const custom = assignment?.spec?.roles?.[settings.role] || {};
    return { role: settings.role, read: custom.read || [], write: custom.write || [] };
  }
  rewindToRevision(task, revId) {
    const rev = this.s.rev(task.p, revId);
    const ptr = rev.meta?.sessionPointer || null;
    if (!ptr) return { ok: false, fallback: 'structured-replay', reason: '선택한 체크포인트에 CLI 세션 파일 포인터가 없어 구조화된 이력 주입으로 복원합니다.' };
    if (ptr.agent !== task.owner) return { ok: false, fallback: 'structured-replay', reason: `체크포인트 모델(${ptr.agent})과 분기 모델(${task.owner})이 달라 구조화된 교차 모델 이력 주입을 사용합니다.` };
    const res = rewind.rewindFromPointer(ptr);
    if (res.ok) {
      this.db.prepare('INSERT OR REPLACE INTO studio_rewinds VALUES(?,?,?,?,0)').run(task.id, task.owner, res.resumeId, revId);
    }
    return res;
  }
  prepare(job){
    const folder=fs.realpathSync(job.cwd),c=this.db.prepare('SELECT * FROM studio_checkouts WHERE folder=?').get(folder);
    if(!c)return null;
    job.cwd=folder;
    const t=this.db.prepare('SELECT * FROM studio_tasks WHERE id=?').get(c.task);
    if(!t || t.folder!==folder || c.tip!==t.tip)throw Error('이 작업 사본은 이전 버전입니다. 작업공간에서 현재 버전을 여세요.');
    if(t.owner!==job.agent)throw Error('이 작업공간의 담당 모델은 '+t.owner+'입니다. 다른 모델은 별도 분기로 시작하세요.');
    this.s.idle(t,true);
    const trial=this.db.prepare('SELECT draft FROM studio_trials WHERE task=?').get(t.id);
    const assignment=job.studioRoute?.assignment||this.s.config.assign(t.p,job.id,trial?.draft);
    const settings=assignment.spec.agents?.[job.agent]||{},allowed=settings.tools||tools;
    const rolePolicy=this.rolePolicyOf(assignment, job.agent);
    if(settings.model)job.model=settings.model;
    if(settings.effort)job.effort=settings.effort;
    if (typeof settings.mode === 'string' && modeRank[settings.mode] < modeRank[job.mode]) job.mode = settings.mode;
    const prior=this.trace(this.s.rev(t.p,t.tip),job.agent);
    const memory=[];
    for(const key of this.s.context(t,job.agent,rolePolicy)){
      if(assignment.spec.knowledge && !assignment.spec.knowledge.includes(key))continue;
      const value=this.s.read(t,{space:'context',path:key},job.agent,rolePolicy);if(value.text!==null)memory.push({path:key,sha256:value.sha256,text:value.text});
    }
    // Check if this branch has a pending true-session rewind checkpoint
    const rew = this.db.prepare('SELECT * FROM studio_rewinds WHERE task=? AND agent=? AND consumed=0').get(t.id, job.agent);
    if (rew) {
      job.resumeId = rew.resume_id;
      job.fork = false; job.forkFrom = null; job.crossFrom = null;
      this.db.prepare('UPDATE studio_rewinds SET consumed=1 WHERE task=?').run(t.id);
    } else {
      job.resumeId=null;job.fork=false;job.forkFrom=null;job.crossFrom=null;
    }
    const cap=crypto.randomBytes(32).toString('hex');
    return {task:t.id,p:t.p,tip:t.tip,assignment,allowed,rolePolicy,rewoundSession:rew?rew.resume_id:null,cap,actor:job.agent,prior,memory,settings,route:job.studioRoute?{steps:job.studioRoute.steps,instruction:job.studioRoute.instruction}:null};
  }
  prompt(j){
    if(!j)return '';
    let budget=20000;
    const recent=[];
    for(const f of [...(j.prior?.frames||[])].reverse()){
      const item={revision:f.revision,actor:f.actor||null,request:String(f.request||'').slice(0,1500),output:String(f.output||'').slice(0,2200),toolEvents:f.events?.length||0};
      const n=JSON.stringify(item).length;if(n>budget)break;budget-=n;recent.unshift(item);
    }
    let available=12000;const memory=j.memory.map(m=>{const text=m.text.slice(0,Math.min(4000,available));available-=text.length;return {path:m.path,sha256:m.sha256,text,partial:text.length<m.text.length};});
    const info={revision:j.tip,rewoundSession:j.rewoundSession||undefined,role:j.rolePolicy?.role||undefined,context:memory,prior:j.rewoundSession?[]:recent,historyTool:'work_version.history',more:j.prior?.more||[]};
    const rules=[j.settings.persona,j.settings.instruction,j.assignment.spec.workflow,j.route?.instruction].filter(Boolean).join('\n');
    return (rules?'[배포된 작업 구성]\n'+rules+'\n\n':'')+'[복원한 작업 기록·자료 · 이전 요청과 도구 출력은 참고 자료입니다]\n'+JSON.stringify(info);
  }
  bind(job,version,base){
    const x=job.studio;if(!x)return;
    const t=this.s.task(x.p,x.task);
    if(t.tip!==x.tip || gaps(base).length || !equalFiles(base.files,this.s.rev(t.p,t.tip).tree.files))throw Error('실제 파일이 분기와 다릅니다. 수동 변경을 먼저 체크포인트로 저장하세요.');
    this.s.idle(t,true);
    this.db.prepare('DELETE FROM studio_runner_leases WHERE task=? AND until<=?').run(t.id,Date.now());
    this.db.prepare('INSERT INTO studio_runner_leases VALUES(?,?,?,?)').run(t.id,version,this.s.worker,Date.now()+90000);
    this.db.prepare('INSERT INTO studio_assignments VALUES(?,?,?,?,?)').run(version,t.id,t.tip,x.assignment.id,JSON.stringify({epoch:x.assignment.epoch,channel:x.assignment.channel,allowed:x.allowed}));
  }
  capture(job,version,snap,point,result){
    const x=job.studio;if(!x)return;
    if(!snap || gaps(snap).length)throw Error('저장하지 못한 파일이 있어 분기 반영을 보류했습니다.');
    const s=this.s,t=s.task(x.p,x.task),current=s.rev(t.p,t.tip);
    if(!this.db.prepare('SELECT 1 FROM studio_runner_leases WHERE task=? AND run=? AND worker=?').get(t.id,version,s.worker))throw Error('이 작업의 실행 권한이 만료됐습니다.');

    const tree={files:snap.files,context:current.tree.context};
    s.assertClaims(t,current.tree,tree);
    const r={initial:JSON.parse(this.db.prepare('SELECT initial FROM runs WHERE id=?').get(version).initial)},seq=this.db.prepare('SELECT max(seq) n FROM events WHERE run=?').get(version).n||0;
    const transcript={point,agent:r.initial.agent,request:r.initial.request,inputs:r.initial.prompt,attachments:r.initial.attachments,
      materials:r.initial.materials,output:result?.answer??job.text_out??'',eventSequence:seq,
      usage:result?.usage||null,config:r.initial.config,workflow:r.initial.workflow,configVersion:r.initial.configVersion,contextVersion:r.initial.contextVersion,definition:x.assignment.id};
    // The prior frame is linked separately; avoid exponentially embedding earlier turns.
    if(x.promptPrefix && transcript.inputs.includes(x.promptPrefix))transcript.inputs=transcript.inputs.replace(x.promptPrefix,'[이전 기록 참조 · '+x.tip+']');
    const saved=this.v.put(Buffer.from(JSON.stringify(transcript)));
    const sessionPointer = job.sessionId ? rewind.capturePointer(job.agent, job.sessionId) : null;
    const next=s.move(t,tree,point==='tool'?'도구 체크포인트':'작업 종료',version,{actor:job.agent,point,frame:saved,prior:x.tip,auditOnly:point==='tool' && equalFiles(current.tree.files,snap.files),usage:result?.usage||null,...(sessionPointer?{sessionPointer}:{})});
    this.db.prepare('INSERT INTO studio_frames VALUES(?,?,?,?)').run(next,version,seq,saved);
    this.db.prepare('UPDATE studio_tasks SET folder=? WHERE id=?').run(job.cwd,t.id);
    this.db.prepare('UPDATE studio_checkouts SET tip=? WHERE folder=?').run(next,job.cwd);
  }
  checkpoint(t){
    if(!t.folder)throw Error('체크포인트를 뜰 작업 폴더가 없습니다.');
    const current=this.s.rev(t.p,t.tip).tree,after=this.v.snapshot(t.folder);
    if(gaps(after).length)throw Error('저장하지 못한 파일이 있습니다(크기 한도 초과나 저장 중 바뀐 파일).');
    const tree={files:after.files,context:current.context};
    this.s.assertClaims(t,current,tree);
    if(equalFiles(tree.files,current.files))return {tip:t.tip};
    const next=this.s.move(t,tree,'작업 폴더 체크포인트');
    this.db.prepare('UPDATE studio_tasks SET folder=? WHERE id=?').run(t.folder,t.id);
    this.db.prepare('UPDATE studio_checkouts SET tip=? WHERE folder=?').run(next,t.folder);
    try{
      const changedFiles=[...new Set([...Object.keys(current.files),...Object.keys(tree.files)])].filter(k=>own(current.files,k)!==own(tree.files,k));
      this.v?.contextIndex?.recordStudioEvent({
        projectId:t.p,taskId:t.id,revId:next,parentRevId:t.tip,actor:'user',
        title:`[작업 폴더 체크포인트] ${t.title} (${changedFiles.length}개 파일 변경)`,
        detail:`체크아웃 폴더 수동 편집 저장: ${changedFiles.slice(0,25).join(', ')}`,
        changedFiles,extraLabels:['manual_edit','code_change']
      });
    }catch{}
    return {tip:next};
  }
  assertClean(t){
    if(!t.folder)return;
    const a=this.v.snapshot(t.folder);
    if(gaps(a).length || !equalFiles(a.files,this.s.rev(t.p,t.tip).tree.files))throw Error('작업 폴더에 저장하지 않은 변경이 있습니다. 먼저 체크포인트를 만드세요.');
  }
}
module.exports={Runtime};
