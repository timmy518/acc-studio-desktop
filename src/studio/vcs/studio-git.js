'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {pathToFileURL}=require('node:url');
const O=require('../core/studio-objects'),T=require('../core/studio-tree');
const { inboxFiles } = require('./catalog-inbox');
const zero='0'.repeat(40);
const clean=()=>({...Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_|^SSH_/i.test(k))),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'});
const opts={windowsHide:true,maxBuffer:64*1024*1024,timeout:30000};
function dir(s,p){return path.join(s.v.state,'project-git',T.digest(Buffer.from(p))+'.git');}
function cmd(repo,args,input,buffer=false){
  return execFileSync('git',['--git-dir='+repo,'-c','core.hooksPath=/dev/null',...args],{...opts,env:clean(),input,encoding:buffer?null:'utf8',stdio:['pipe','pipe','pipe']});
}
function ensure(s,p){
  const repo=dir(s,p);
  if(!fs.existsSync(path.join(repo,'HEAD'))){
    fs.mkdirSync(path.dirname(repo),{recursive:true});
    execFileSync('git',['init','--bare','--object-format=sha1','--initial-branch=main',repo],{...opts,env:clean(),stdio:'pipe'});
    s.db.prepare('DELETE FROM studio_git WHERE p=?').run(p);
    s.db.prepare('DELETE FROM studio_published WHERE p=?').run(p);
  }
  cmd(repo,['config','uploadpack.allowFilter','true']);cmd(repo,['config','uploadpack.allowReachableSHA1InWant','true']);
  return repo;
}
async function importStream(repo,producer){
  const child=spawn('git',['--git-dir='+repo,'-c','core.hooksPath=/dev/null','fast-import','--quiet','--done'],{env:clean(),windowsHide:true,stdio:['pipe','pipe','pipe']});
  let output='',error='';child.stdout.setEncoding('utf8').on('data',s=>output+=s);child.stderr.setEncoding('utf8').on('data',s=>error=(error+s).slice(-1500));
  // Await the callback of each write, not just drain. A closed pipe rejects a blocked writer.
  child.stdin.on('error',()=>{});
  const done=once(child,'close');done.catch(()=>{});
  const send=data=>new Promise((ok,bad)=>child.stdin.write(data,e=>e?bad(e):ok()));
  try{await producer(send);await send('done\n');child.stdin.end();const [code]=await done;if(code!==0)throw Error('Git 기록 실패 · '+error);return output.trim()?output.trim().split(/\s+/):[];}
  catch(e){child.stdin.destroy();child.kill();await done.catch(()=>{});throw e;}
}
function stamp(iso){return Math.max(1,Math.floor(new Date(iso).getTime()/1000))+' +0000';}
function data(b){return Buffer.concat([Buffer.from('data '+b.length+'\n'),b,Buffer.from('\n')]);}
class GitBridge{
  constructor(studio){
    this.s=studio;this.busy=new Set();studio.db.exec('CREATE TABLE IF NOT EXISTS studio_git(p TEXT,rev TEXT,oid TEXT NOT NULL,PRIMARY KEY(p,rev)); CREATE TABLE IF NOT EXISTS studio_published(p TEXT,ref TEXT,oid TEXT NOT NULL,PRIMARY KEY(p,ref));');
  }
  async publish(p,transcripts=false){
    const s=this.s;if(this.busy.has(p))throw Error('Git 내보내기가 진행 중입니다.');this.busy.add(p);
    const tmp='refs/work-tmp/'+crypto.randomUUID();
    let repo;
    try{
      const main=s.project(p).main;repo=ensure(s,p);
      const refs=new Map([['refs/heads/main',main]]);
      for(const t of s.db.prepare("SELECT id,tip FROM studio_tasks WHERE p=? AND state='open'").all(p))refs.set('refs/heads/tasks/'+t.id,t.tip);
      const known=new Map(s.db.prepare('SELECT rev,oid FROM studio_git WHERE p=?').all(p).map(r=>[r.rev,r.oid]));
      const order=[],seen=new Set();
      function visit(id){
        const todo=[[id,false]];
        while(todo.length){const [key,emit]=todo.pop();if(!key)continue;if(emit){order.push(key);continue;}if(seen.has(key))continue;seen.add(key);
          const rev=s.rev(p,key);todo.push([key,true],[rev.other,false],[rev.parent,false]);}
      }
      for(const tip of refs.values())visit(tip);
      const fresh=order.filter(id=>!known.has(id)),marks=new Map(fresh.map((k,i)=>[k,':'+(i+1)]));
      if(fresh.length){
        const oids=await importStream(repo,async send=>{
          for(const id of fresh){
            const r=s.rev(p,id),mark=marks.get(id),prev=r.parent?s.rev(p,r.parent).tree.files:{};
            await send('commit '+tmp+'\nmark '+mark+'\ncommitter Work Versions <studio@localhost> '+stamp(r.at)+'\n');
            await send(data(Buffer.from(r.label+'\n\nWork-Revision: '+id+(r.run?'\nWork-Run: '+r.run:''))));
            if(r.parent)await send('from '+(known.get(r.parent)||marks.get(r.parent))+'\n');
            if(r.other && r.other!==r.parent)await send('merge '+(known.get(r.other)||marks.get(r.other))+'\n');
            for(const name of Object.keys(prev))if(!T.own(r.tree.files,name))await send('D '+JSON.stringify(T.rel(name))+'\n');
            for(const [name,hash] of Object.entries(r.tree.files)){
              if(T.own(prev,name)===hash)continue;
              await send('M 100644 inline '+JSON.stringify(T.rel(name))+'\ndata '+O.sizeOf(s.db,hash)+'\n');
              for(const block of O.blocks(s.db,hash))await send(block);await send('\n');
            }
            await send('\nget-mark '+mark+'\n');
          }
        });
        if(oids.length!==fresh.length || oids.some(x=>!/^[a-f0-9]{40}$/.test(x)))throw Error('Git 커밋 대응 확인 실패');
        s.v.tx(() => {
          const insert = s.db.prepare('INSERT OR REPLACE INTO studio_git VALUES(?,?,?)');
          fresh.forEach((id, i) => { insert.run(p, id, oids[i]); known.set(id, oids[i]); });
        });
      }
      // Metadata has a separate ref so a normal main checkout contains only the project.
      const auditRef='refs/heads/agent-checkpoints-v1',auditPrev=s.db.prepare('SELECT oid FROM studio_published WHERE p=? AND ref=?').get(p,auditRef)?.oid;
      const audit=await importStream(repo,async send=>{
        await send('commit '+tmp+'-meta\nmark :1\ncommitter Work Versions <studio@localhost> '+stamp(s.rev(p,main).at)+'\n');
        await send(data(Buffer.from('작업 체크포인트 · '+known.get(main))));if(auditPrev)await send('from '+auditPrev+'\n');
        await send('deleteall\n');
        const frame = s.db.prepare('SELECT run,seq,trace FROM studio_frames WHERE rev=?');
        for(const id of order){
          const r=s.rev(p,id),trace=frame.get(id);
          let info={version:id,commit:known.get(id),run:r.run,parent:r.parent,mergeParent:r.other,actor:r.meta.actor||null,frame:trace?.trace||null};
          if(r.run){
            const stored=s.v.record(r.run);
            info={...info,project:stored.project,promptSha256:stored.initial.promptSha256,contextVersion:stored.initial.contextVersion,configVersion:stored.initial.configVersion,workflowVersion:stored.initial.workflowVersion,model:stored.final?.model||null};
            if(transcripts)info.transcript=trace?s.runtime.frame(trace):{point:r.meta.point,prompt:stored.initial.prompt,...(r.meta.point==='before'?{}:{answer:stored.final?.answer,events:stored.events})};
          }
          await send('M 100644 inline '+id+'.json\n');await send(data(Buffer.from(JSON.stringify(info))));
        }
        await send('\nget-mark :1\n');
      });
      const targets=new Map([...refs].map(([k,v])=>[k,known.get(v)]));targets.set(auditRef,audit[0]);
      const previous=new Map(s.db.prepare('SELECT ref,oid FROM studio_published WHERE p=?').all(p).map(x=>[x.ref,x.oid]));
      const lines=['start'];
      for(const [ref,oid] of targets)lines.push('update '+ref+' '+oid+' '+(previous.get(ref)||zero));
      for(const [ref,oid] of previous)if(!targets.has(ref))lines.push('delete '+ref+' '+oid);
      lines.push('prepare','commit','');
      try{cmd(repo,['update-ref','--stdin'],lines.join('\n'));}
      catch(e){ // An interrupted publish may already have installed exactly these target refs.
        if([...targets].some(([ref,oid])=>cmd(repo,['for-each-ref','--format=%(objectname)',ref]).trim()!==oid) ||
          [...previous.keys()].some(ref=>!targets.has(ref) && cmd(repo,['for-each-ref','--format=%(objectname)',ref]).trim()))
          throw Error('Git 브랜치가 외부에서 변경됐습니다. inbox 브랜치로 가져와 비교하세요.');
      }
      s.v.tx(() => {
        s.db.prepare('DELETE FROM studio_published WHERE p=?').run(p);
        const insert = s.db.prepare('INSERT INTO studio_published VALUES(?,?,?)');
        for (const [ref, oid] of targets) insert.run(p, ref, oid);
      });
      return {repository:pathToFileURL(repo).href,main:known.get(main),branches:refs.size,checkpointRef:auditRef,revisions:order.length};
    }finally{
      if(repo)for(const ref of [tmp,tmp+'-meta'])try{cmd(repo,['update-ref','-d',ref]);}catch{}
      this.busy.delete(p);
    }
  }
  inbox(t,name){
    if(!/^[a-zA-Z0-9_-]{1,80}$/.test(name))throw Error('inbox 브랜치 이름을 확인하세요.');
    const s=this.s,repo=dir(s,t.p),ref='refs/heads/inbox/'+name;
    if(!fs.existsSync(path.join(repo,'HEAD')))throw Error('먼저 로컬 Git 저장소를 내보내세요.');
    const oid=cmd(repo,['rev-parse','--verify',ref+'^{commit}']).trim();
    const exported=s.db.prepare('SELECT oid FROM studio_git WHERE p=? AND rev=?').get(t.p,t.tip);
    if(!exported)throw Error('현재 작업 버전을 먼저 Git에 내보내세요.');
    try{cmd(repo,['merge-base','--is-ancestor',exported.oid,oid]);}catch{throw Error('현재 작업 커밋을 기준으로 만든 inbox 브랜치가 아닙니다.');}
    const files = inboxFiles(
      cmd(repo, ['ls-tree', '-rz', '--long', oid]),
      input => cmd(repo, ['cat-file', '--batch'], input, true),
      body => s.v.put(body)
    );
    const old=s.rev(t.p,t.tip).tree,tree={files,context:old.context};s.assertClaims(t,old,tree);
    const revId=s.move(t,tree,'Git inbox · '+name,null,{gitSource:oid});
    try{
      const changedFiles=[...new Set([...Object.keys(old.files),...Object.keys(tree.files)])].filter(k=>T.own(old.files,k)!==T.own(tree.files,k));
      s.v?.contextIndex?.recordStudioEvent({
        projectId:t.p,taskId:t.id,revId,parentRevId:t.tip,actor:'git-inbox',
        title:`[Git inbox 가져오기] inbox/${name} (${oid.slice(0,8)})`,
        detail:`Git 커밋 ${oid} 반영 · 변경 파일(${changedFiles.length}): ${changedFiles.slice(0,25).join(', ')}`,
        changedFiles,extraLabels:['git_import','code_change']
      });
    }catch{}
    return {tip:revId,commit:oid};
  }
}
module.exports={GitBridge,dir};
