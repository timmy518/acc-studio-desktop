'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const T=require('./studio-tree'),M=require('./studio-merge'),{sql}=require('../db/studio-sql');
function pathIn(root,name){
  const parts=T.rel(name).split('/');let p=fs.realpathSync(root);
  for(const part of parts){p=path.join(p,part);if(fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink())throw Error('심볼릭 링크는 작업할 수 없습니다.');}
  return p;
}
async function apply(v,job,a,approve){
  const s=v.studio,x=job.studio,t=s.task(x.p,x.task),op=a.op;
  if(!x.allowed.includes(op))throw Error('현재 구성에서 허용하지 않은 작업입니다.');
  if(a.readonly!==undefined && typeof a.readonly!=='boolean')throw Error('readonly는 참 또는 거짓이어야 합니다.');
  const change=['pin-context','supersede-context','write','claim','checkpoint','op-undo','op-restore','table-row','table-capture','table-publish','dolt-merge','github-sync'].includes(op)||(op==='sql'&&a.readonly!==true)||(op==='dolt'&&a.readonly!==true);
  if(change && ['readonly','plan'].includes(job.mode))throw Error('이 턴은 읽기 전용입니다.');
  const doltWrite = op === 'dolt-merge' || (op === 'dolt' && a.readonly !== true);
  const taskBranch = op === 'dolt' || op === 'dolt-merge' ? s.dolt.branchForTask(t.id) : null;
  if (doltWrite && a.branch && a.branch !== taskBranch) throw Error('현재 작업의 Dolt 브랜치만 변경할 수 있습니다.');
  if(change){
    const maxMut = x.assignment?.spec?.budget?.maxMutationsPerTurn || 60;
    job._workMutations = (job._workMutations || 0) + 1;
    if (job._workMutations > maxMut) throw Error(`서킷 브레이커: 한 턴 최대 변경 작업 한도(${maxMut}회)를 초과했습니다.`);
  }
  if(change && job.mode==='safe'){
    let details={op,entryUid:a.entryUid,oldUid:a.oldUid,newUid:a.newUid,space:a.space,path:a.path,symbol:a.symbol,sql:a.sql,text:a.text};
    if(op.startsWith('table-')){
      const hash=a.path?T.own(s.rev(t.p,t.tip).tree.files,T.rel(a.path)):null;
      const snap=hash?JSON.parse(v.object(hash).toString('utf8')):null;
      const key=Object.fromEntries((snap?.key||[]).filter(k=>a.row&&Object.hasOwn(a.row,k)).map(k=>[k,a.row[k]]));
      details={op,path:a.path,connection:a.connection||snap?.source?.connection,table:a.table||snap?.source?.table,
        action:op==='table-publish'?'연결 DB에 새 wv_ 표 생성':op==='table-row'?(a.remove?'분기 행 삭제':'분기 행 저장'):'표를 분기에 가져오기',key,row:a.row};
    }
    const ans=await approve({tool:'작업 버전 · '+op,summary:JSON.stringify(details).slice(0,12000),input:details});
    if(ans?.behavior!=='allow' || job.status!=='running')throw Error('작업 실행이 승인되지 않았습니다.');
  }
  if(t.state!=='open' || job.status!=='running')throw Error('종료된 작업입니다.');
  const task=()=>s.task(x.p,x.task);
  if(op==='status')return {task:t.id,revision:t.tip,owner:t.owner,allowed:x.allowed};
  if(op==='history'){
    let rev=s.rev(t.p,t.tip);if(a.revision){const todo=[rev.id],seen=new Set();rev=null;while(todo.length){const id=todo.pop();if(!id||seen.has(id))continue;seen.add(id);const candidate=s.rev(t.p,id);if(id===a.revision){rev=candidate;break;}todo.push(candidate.parent,candidate.other);}if(!rev)throw Error('현재 분기의 이력만 열 수 있습니다.');}
    return s.runtime.trace(rev,job.agent,8,{allActors:a.allActors===true});
  }
  if(op==='files')return Object.keys(s.rev(t.p,t.tip).tree.files).sort();
  if(op==='context')return s.context(t,job.agent,x.rolePolicy||null);
  if(op==='read')return s.read(t,a,job.agent,x.rolePolicy||null);
  if(op==='claim'){
    // The authenticated runner already owns this active workspace; claim admission
    // still arbitrates against every other task. No caller-selected task is used.
    return v.tx(()=>{s.claim(task(),a,true);return {ok:true};});
  }
  if(op==='checkpoint'){
    v.tx(()=>s.runtime.capture(job,job.version,v.snapshotIncremental(job.cwd),'tool'));return {tip:task().tip};
  }
  if(op==='jj-status')return s.jj.status(t.p);
  if(op==='op-log')return {ops:s.db.prepare('SELECT * FROM studio_ops WHERE p=? AND ref=? ORDER BY id DESC LIMIT 40').all(t.p,t.id),jjOps:s.jj.available()?s.jj.opLog(t.p,20):[]};
  if(op==='op-undo')return v.tx(()=>s.restoreRef(task(),{expected:a.expected||task().tip,steps:a.steps||1,operation:a.operation}));
  if(op==='op-restore')return v.tx(()=>s.restoreRef(task(),{expected:a.expected||task().tip,toOperation:a.operation,toRevision:a.revision}));
  if (op === 'dolt') {
    const branch = a.branch || taskBranch;
    return s.dolt.query(t.p, { db: a.db || 'maindb', branch, createBranch: branch === taskBranch,
      sql: a.sql, readonly: a.readonly === true, commitMessage: a.message || '' });
  }
  if(op==='dolt-diff')return s.dolt.diff(t.p,{db:a.db||'maindb',from:'main',to:a.branch||s.dolt.branchForTask(t.id)});
  if(op==='dolt-merge')return s.dolt.merge(t.p,{db:a.db||'maindb',source:taskBranch,target:'main',message:a.message||''});
  if(op==='dolt-branches')return s.dolt.branches(t.p,a.db||'maindb');
  if(op==='catalog-status')return s.catalog.getCatalog(t.p)||{project:null,catalog:null,assets:[]};
  if(op==='github-sync')return s.catalog.syncGitRemote(t.p,{folder:job.cwd,commitMessage:a.message||''});
  if(op==='search-context')return {results:v.contextIndex.search({projectId:t.p,convRoot:'studio-task:'+t.id,scope:a.scope||'branch',taskId:t.id,tipRevId:t.tip,query:a.query||'',label:a.label||'',file:a.file||'',revId:a.revision||'',pinnedOnly:a.pinned===true,limit:15})};
  if(op==='get-context')return v.contextIndex.getEntry(String(a.entryUid||''),{projectId:t.p,window:a.window||0});
  if(op==='pin-context')return v.contextIndex.pinEntry(String(a.entryUid||''),{projectId:t.p,pinned:a.pinned!==false,label:a.label||null,reason:a.reason||'',source:'agent'});
  if(op==='supersede-context')return v.contextIndex.supersede(String(a.oldUid||''),String(a.newUid||''),{projectId:t.p,taskId:t.id,tipRevId:t.tip});
  if(op==='context-trace')return v.contextIndex.traceFor({projectId:t.p,revId:a.revision||(a.file?null:t.tip),file:a.file||null,taskId:t.id,tipRevId:t.tip,scope:a.scope||'branch'});
  if(op.startsWith('table-')){
    if(op==='table-publish'){const cur=task();verifyWriteRevision(cur);a={...a,expected:cur.tip};}
    if(a.space==='context')throw Error('프로젝트 파일 경로를 선택하세요.');
    return require('../db/studio-tables').handle(s,t,a,(bytes,onSave)=>saveBytes(bytes,null,T.rel(a.path),onSave),()=>{if(job.status!=='running'||!v.active.has(job.version))throw Error('작업이 종료되었습니다.');});
  }
  if(!['sql','write'].includes(op))throw Error('지원하지 않는 작업입니다.');
  let bytes,sqlResult=null;
  const n=T.rel(a.path);
  if(op==='sql'){
    if(!/\.(db|sqlite3?)$/i.test(n)||a.space==='context')throw Error('SQLite 파일을 지정하세요.');
    const f=pathIn(job.cwd,n),raw=fs.existsSync(f)?fs.readFileSync(f):null;
    sqlResult=await sql(raw,a.sql,a.readonly===true);
    if(!sqlResult.changed)return sqlResult;
    bytes=Buffer.from(sqlResult.data,'base64');delete sqlResult.data;
  }else{if(typeof a.text!=='string')throw Error('텍스트를 입력하세요.');bytes=Buffer.from(a.text);}
  return saveBytes(bytes,sqlResult,n);
  function verifyWriteRevision(cur){
    let cursor=cur.tip;
    while(cursor!==a.expected){const r=s.rev(cur.p,cursor);if(r.run!==job.version||r.meta.point!=='tool'||!r.meta.auditOnly||!r.parent)break;cursor=r.parent;}
    if(cursor!==a.expected)throw Error('작업 버전이 바뀌었습니다. status를 갱신하세요.');
  }
  function saveBytes(bytes,sqlResult,n,onSave){
  if(job.status!=='running')throw Error('작업이 종료되었습니다.');
  return v.tx(()=>{
    const cur=task();verifyWriteRevision(cur);
    const current=s.rev(cur.p,cur.tip),kind=a.space==='context'?'context':'files';
    if(kind==='context')T.contextAccess(job.agent,n,true,x.rolePolicy||null);
    const tre={...current.tree,[kind]:Object.assign(Object.create(null),current.tree[kind])};
    tre[kind][n]=v.put(bytes);T.valid(tre[kind]);s.assertClaims(cur,current.tree,tre);
    if(kind==='files'){
      v.fileJournal?.managed(job.fileJournal,cur,job.agent,n,T.own(current.tree.files,n),tre.files[n]);
      const full=pathIn(job.cwd,n);
      const actual=fs.existsSync(full)?T.digest(fs.readFileSync(full)):null;
      if(actual!==T.own(current.tree.files,n))throw Error('파일이 변경됐습니다. 체크포인트를 갱신하세요.');
      fs.mkdirSync(path.dirname(full),{recursive:true});const tmp=path.join(path.dirname(full),'.work-'+crypto.randomUUID());
      try{fs.writeFileSync(tmp,bytes,{flag:'wx'});fs.renameSync(tmp,full);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    }
    const next=s.move(cur,tre,'MCP 편집 · '+n,job.version,{actor:job.agent,kind,path:n});
    s.db.prepare('UPDATE studio_tasks SET folder=? WHERE id=?').run(job.cwd,cur.id);
    s.db.prepare('UPDATE studio_checkouts SET tip=? WHERE folder=?').run(next,job.cwd);
    if(onSave)onSave(next);
    return {...sqlResult,tip:next};
  });
  }
}
module.exports={apply};
