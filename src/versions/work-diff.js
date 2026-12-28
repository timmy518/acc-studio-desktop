'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const {hash} = require('node:crypto');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {isUtf8} = require('node:buffer');
const objects = require('../studio/core/studio-objects');
const run = promisify(execFile);
// Files up to this size show their change history (line diff and both sides); larger ones are listed as 'large'.
// WORK_DIFF_MAX_BYTES overrides it.
const previewLimit = Number(process.env.WORK_DIFF_MAX_BYTES) || 16 * 1024 * 1024;
const pageSize = 24;

function changeFor(beforeFiles, afterFiles, file) {
  const before = Object.hasOwn(beforeFiles,file) ? beforeFiles[file] : null;
  const after = Object.hasOwn(afterFiles,file) ? afterFiles[file] : null;
  if (before !== after) return {file,change:!before?'added':!after?'deleted':'modified',before,after};
}

function changedFiles(beforeFiles, afterFiles, owned=null) {
  const changes = [];
  function visit(file) {
    const change=changeFor(beforeFiles,afterFiles,file);
    if (change) changes.push(change);
  }
  if (owned) {
    for (const file of owned) if (typeof file==='string') visit(file);
  } else {
    for (const file of Object.keys(beforeFiles)) visit(file);
    for (const file of Object.keys(afterFiles)) if (!Object.hasOwn(beforeFiles,file)) visit(file);
  }
  return changes.sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
}

function checkpoints(db, version, base, review) {
  if (base !== 'start' && base !== 'parent') throw Error('비교 기준을 확인하세요.');
  const row = db.prepare("SELECT project,parent,json_extract(initial,'$.base') initialSnap,json_extract(final,'$.after') finalSnap, CASE WHEN coalesce(json_extract(initial,'$.attribution'),json_extract(final,'$.attribution'))>=2 THEN json_extract(final,'$.changes') END owned FROM runs WHERE id=?").get(version);
  if (!row) throw Error('작업 버전을 찾을 수 없습니다.');
  if (!row.finalSnap) throw Error('이 작업의 종료 시점 파일을 저장하지 못했습니다.');
  let first = row.initialSnap;
  if (base === 'parent') {
    const parent = db.prepare("SELECT json_extract(final,'$.after') snap FROM runs WHERE id=? AND project=?").get(row.parent,row.project);
    if (!parent?.snap) throw Error('부모 작업의 종료 시점 파일을 저장하지 못했습니다.');
    first = parent.snap;
  }
  if (!first) throw Error('비교할 파일 기록이 없습니다.');
  // Whole snapshots remain available for restoration and explicit parent comparisons.
  const owned = base === 'start' && row.owned ? new Set((review?.changes || JSON.parse(row.owned)).map(c => c.file)) : null;
  return [JSON.parse(first),JSON.parse(row.finalSnap),owned];
}

function wasSkipped(paths, file) {
  for (let p=file; p; ) {
    if (paths.has(p)) return true;
    const slash=p.lastIndexOf('/');
    if (slash<0) break;
    p=p.slice(0,slash);
  }
  return false;
}

function readSide(query, key, skipped, metadata) {
  if (skipped) return {format:'skipped'};
  if (!key) return {format:'absent'};
  const row=query.get(previewLimit,key);
  if (!row) throw Error('체크포인트 파일 데이터를 찾지 못했습니다.');
  const meta={bytes:row.bytes,sha256:key};
  if (row.bytes>previewLimit) return {...meta,format:'large'};
  const data=row.body!=null?Buffer.from(row.body.buffer,row.body.byteOffset,row.body.byteLength):query.read(key);
  if (data.includes(0) || !isUtf8(data)) return {...meta,format:'binary'};
  if (!metadata) return {...meta,format:'text',data};
  const eol=lineEnding(data);
  return {...meta,format:'text',data,eol,bom:data[0]===239 && data[1]===187 && data[2]===191};
}

function lineEnding(data) {
  const first=data.indexOf(10);
  if(first<0) return data.includes(13)?'CR':null;
  if(data[first-1]!==13) return data.includes('\r\n',first+1)?'혼합':'LF';
  // Native search skips long lines. Avoid a native call per LF on dense input.
  for(let i=first+1;i<data.length;) {
    const next=data.indexOf(10,i);
    if(next<0) break;
    if(data[next-1]!==13) return '혼합';
    if(next-i<32) {
      for(let j=next+1;j<data.length;j++) if(data[j]===10 && data[j-1]!==13) return '혼합';
      break;
    }
    i=next+1;
  }
  return 'CRLF';
}

function publicSide(side, source) {
  const {data,...meta}=side;
  if (source && data) meta.text=data.toString('utf8');
  return meta;
}

// Line offsets include the terminator. Comparing whole lines keeps CRLF,
// the BOM and an unterminated last line distinct without allocating one object per line.
function lines(side) {
  const text=side.format==='text' && side.data ? side.data.toString('utf8') : '';
  let length=0;
  const first=text.indexOf('\n');
  if(first>=16) {
    for(let i=first;i>=0;i=text.indexOf('\n',i+1)) length++;
  } else if(first>=0) {
    for(let i=0;i<text.length;i++) if(text.charCodeAt(i)===10) length++;
  }
  if(text && !text.endsWith('\n')) length++;
  return {text,length,offsets:null};
}

// Whole-file additions, deletions and obvious cutoff cases do not need offsets.
function lineOffsets({text,length}) {
  const offsets=new Uint32Array(length+1);
  if(text.length<=8*length) {
    // Dense files would otherwise need a separate native search for every few characters.
    for(let i=0,line=1;i<text.length;i++) if(text.charCodeAt(i)===10) offsets[line++]=i+1;
  } else {
    for(let i=1;i<length;i++) offsets[i]=text.indexOf('\n',offsets[i-1])+1;
  }
  offsets[length]=text.length;
  return offsets;
}

function sameLine(a,i,b,j) {
  const x=a.offsets[i], y=b.offsets[j], size=a.offsets[i+1]-x;
  if(size!==b.offsets[j+1]-y) return false;
  for(let k=0;k<size;k++) if(a.text.charCodeAt(x+k)!==b.text.charCodeAt(y+k)) return false;
  return true;
}

// Keep the original Myers tie-break. Only patch requests need a trace,
// and only the diagonals reached at the previous distance are read back.
function myers(a,b,stats) {
  const n=a.length,m=b.length,maxD=Math.min(n+m,4096);
  if(!n || !m || Math.abs(n-m)>maxD) return {added:m,removed:n};
  a.offsets=lineOffsets(a);b.offsets=lineOffsets(b);
  // Row d has d+1 reachable diagonals. Slot i represents k=2*i-d,
  // so its predecessors in the previous row are exactly i-1 and i.
  const Row=n+maxD<=65535?Uint16Array:Uint32Array;
  const trace=stats?null:[];
  let prev=new Row(stats?maxD+1:1), row=stats?new Row(maxD+1):null;
  for(let d=0;d<=maxD;d++) {
    if(trace) trace[d]=row=new Row(d+1);
    for(let i=0;i<=d;i++) {
      const k=2*i-d;
      let x=!i || (i!==d && prev[i-1]<prev[i]) ? prev[i] : prev[i-1]+1;
      let y=x-k;
      while(x<n && y<m && sameLine(a,x,b,y)) { x++;y++; }
      row[i]=x;
      if(x<n || y<m) continue;
      const result={added:(d+m-n)/2,removed:(d+n-m)/2};
      if(stats || !d) return result;
      // Store just the edit coordinates. Long unchanged runs need no entries.
      const edits=result.edits=new Array(d);
      for(let step=d;step>0;step--) {
        const prior=trace[step-1], diag=x-y, slot=(diag+step)/2;
        const insert=!slot || (slot!==step && prior[slot-1]<prior[slot]);
        x=prior[insert?slot:slot-1];
        y=x-(insert?diag+1:diag-1);
        edits[step-1]={x,y,insert};
      }
      return result;
    }
    const old=prev;prev=row;row=old;
  }
  return {added:m,removed:n};
}

function formatRange(start, count) {
  return count===1 ? String(start) : start+','+count;
}

function jsDiffFile(file) {
  const a=lines(file.before), b=lines(file.after);
  const {added,removed,edits}=myers(a,b,false);
  if(!added && !removed) return {added,removed,patch:''};
  const chunks=[];
  function header(x,y,n,m) {
    chunks.push('@@ -'+formatRange(n?x+1:x,n)+' +'+formatRange(m?y+1:y,m)+' @@\n');
  }
  function emit(sign,side,start,end) {
    if(start===end) return;
    const text=side.offsets?side.text.slice(side.offsets[start],side.offsets[end]):side.text;
    const nl=text.endsWith('\n');
    chunks.push(sign,(nl?text.slice(0,-1):text).replace(/\n/g,'\n'+sign),'\n');
    if(!nl) chunks.push('\\ No newline at end of file\n');
  }
  if(!edits) {
    // Addition, deletion or the legacy edit-distance cutoff.
    header(0,0,a.length,b.length);
    emit('-',a,0,a.length);emit('+',b,0,b.length);
  } else {
    const ctx=3;
    for(let i=0;i<edits.length;) {
      const first=edits[i], lead=Math.min(ctx,first.x,first.y);
      let x=first.x-lead, y=first.y-lead, end=i, ax,by;
      do {
        const e=edits[end++];
        ax=e.x+Number(!e.insert);by=e.y+Number(e.insert);
      } while(end<edits.length && edits[end].x-ax<=ctx*2);
      const tail=Math.min(ctx,a.length-ax);
      header(x,y,ax+tail-x,by+tail-y);
      for(;i<end;i++) {
        const e=edits[i];
        emit(' ',a,x,e.x);
        if(e.insert) emit('+',b,e.y,e.y+1);
        else emit('-',a,e.x,e.x+1);
        x=e.x+Number(!e.insert);
      }
      emit(' ',a,ax,ax+tail);
    }
  }
  return {added,removed,patch:chunks.join('')};
}

function lineCount(data) {
  if(!data?.length) return 0;
  let count=data[data.length-1]===10?0:1;
  for(let i=0;i<data.length;i++) if(data[i]===10) count++;
  return count;
}

function jsDiffStats(files) {
  for(const f of files) {
    if(!f.before.data?.length || !f.after.data?.length) {
      f.added=lineCount(f.after.data);f.removed=lineCount(f.before.data);
    } else {
      const counts=myers(lines(f.before),lines(f.after),true);
      f.added=counts.added;f.removed=counts.removed;
    }
  }
}

// Git sees only generated names and saved bytes. It never opens a project working tree.
// When the git binary is not installed, pure-JS Myers unified diff computes exact stats and hunks from SQLite snapshots.
async function runGitDiff(files, stats) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'agentchat-diff-'));
  try {
    await fs.mkdir(path.join(dir,'before'));
    await fs.mkdir(path.join(dir,'after'));
    for (const [i,file] of files.entries()) {
      for (const side of ['before','after']) {
        if (file[side].format==='text') await fs.writeFile(path.join(dir,side,String(i)),file[side].data);
      }
    }
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
    Object.assign(env,{GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_ATTR_NOSYSTEM:'1',GIT_CEILING_DIRECTORIES:os.tmpdir(),LC_ALL:'C'});
    const args=['--no-pager','-c','core.autocrlf=false','-c','core.attributesFile=/dev/null','diff','--no-index','--no-renames','--no-color','--no-ext-diff','--no-textconv','--text',
      ...(stats?['--numstat','-z']:['--unified=3']),'--','before','after'];
    try {
      return (await run('git',args,{cwd:dir,env,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:Math.max(4*1024*1024,previewLimit*4)})).stdout;
    } catch (e) {
      if (e.code===1 && !e.killed) return e.stdout;
      const err = Error(e.code==='ENOENT'?'Git 실행 파일을 찾을 수 없습니다.':'Git에서 줄 차이를 계산하지 못했습니다.');
      err.code = e.code;
      throw err;
    }
  } finally {
    await fs.rm(dir,{recursive:true,force:true});
  }
}

function lineCounts(output, files) {
  const fields=output.split('\0');
  for (let i=0;i<fields.length-1;) {
    const match=/^(\d+)\t(\d+)\t$/.exec(fields[i++]);
    const before=fields[i++], after=fields[i++];
    const name=/^(?:before|after)\/(\d+)$/.exec(before==='/dev/null'?after:before);
    if (!match || !name || !files[Number(name[1])]) throw Error('Git 줄 통계를 읽지 못했습니다.');
    const f=files[Number(name[1])];
    f.added=Number(match[1]);f.removed=Number(match[2]);
  }
  if (files.some(f=>f.added==null)) throw Error('일부 파일의 줄 통계를 확인하지 못했습니다.');
}

// Check permissions, paths and object integrity on every request. Reuse only
// Git's stdout, keyed by the ordered bytes Git actually sees (including absent
// sides), never by an unverified object ID. Concurrent readers share one run.
const gitResults=new WeakMap();
const {resourceBudget}=require('../server/resource-budget');
async function gitDiff(db, files, stats) {
  const key=JSON.stringify([stats,process.env.PATH,process.env.PATHEXT,os.tmpdir(),
    files.map(f=>[f.before,f.after].map(s=>s.data?hash('sha256',s.data):null))]);
  let cache=gitResults.get(db);
  if(!cache) gitResults.set(db,cache=new Map());
  const budget=resourceBudget();
  const capacity=budget.readLanes===1?1:budget.level==='low'?3:8;
  let entry=cache.get(key);
  if(entry) cache.delete(key);
  while(cache.size>=capacity) cache.delete(cache.keys().next().value);
  if(!entry) {
    entry={output:runGitDiff(files,stats)};
  }
  cache.set(key,entry);
  try {
    const output=await entry.output;
    let patch;
    if(stats) lineCounts(output,files);
    else {
      const first=output.search(/^@@ /m);
      if(first<0 && (files[0].before.bytes || files[0].after.bytes)) throw Error('저장된 텍스트의 변경 줄을 읽지 못했습니다.');
      patch=first<0?'':output.slice(first);
    }
    // Retain at most 8 x 64 Ki UTF-16 code units per live database.
    if(output.length<=65536) entry.output=output;
    else if(cache.get(key)===entry) cache.delete(key);
    return patch;
  } catch(e) {
    if(cache.get(key)===entry) cache.delete(key);
    throw e;
  }
}

function reportedEditors(db, version, changes) {
  const editors=new Map(changes.map(({file})=>[file,[]]));
  const reports=db.prepare(`SELECT DISTINCT json_extract(body,'$.file') file,json_extract(body,'$.agent') agent,
    json_extract(body,'$.windows') windows FROM events WHERE run=? AND type='file.edited' ORDER BY agent`).all(version);
  const folded=new Map();
  if(reports.some(r=>r.windows)){
    for(const name of editors.keys()){
      const key=name.toLowerCase();
      folded.set(key,folded.has(key)?null:name);
    }
  }
  for(const {file,agent,windows} of reports){
    if(typeof file!=='string' || !agent)continue;
    const list=editors.get(file) || (windows && editors.get(folded.get(file.toLowerCase())));
    if(list && !list.includes(agent))list.push(agent);
  }
  return editors;
}

async function workDiff(db, version, params, pair=null, options=null) {
  const view=params.get('view')||'list';
  if (!['list','patch','source'].includes(view)) throw Error('비교 형식을 확인하세요.');
  const [left,right,owned]=pair||checkpoints(db,version,params.get('base')||'start',options?.review);
  const skippedBefore=new Set(left.skipped||[]), skippedAfter=new Set(right.skipped||[]);
  const legacy=db.prepare('SELECT length(body) bytes, CASE WHEN length(body)<=? THEN body END body FROM objects WHERE hash=?');
  const parts=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='object_parts'").get()?db.prepare('SELECT size bytes,NULL body FROM object_parts WHERE hash=?'):null;
  const query={get:(limit,key)=>legacy.get(limit,key)||parts?.get(key),read:key=>objects.read(db,key)};
  function load(change) {
    const before=readSide(query,change.before,!change.before && wasSkipped(skippedBefore,change.file),view!=='list');
    const after=readSide(query,change.after,!change.after && wasSkipped(skippedAfter,change.file),view!=='list');
    const reason=['skipped','large','binary'].find(k=>before.format===k || after.format===k) || null;
    return {file:change.file,change:reason==='skipped'?'unknown':change.change,before,after,reason};
  }
  if (view==='list') {
    const offset=Number(params.get('offset')||0);
    if (!Number.isSafeInteger(offset) || offset<0) throw Error('파일 목록 위치를 확인하세요.');
    const editor=params.get('editor')||'';
    const changes=changedFiles(left.files,right.files,owned);
    const byFile=version && !pair && (params.get('base')||'start')==='start' ? reportedEditors(db,version,changes) : null;
    if(editor && !byFile)throw Error('편집 모델은 이 작업의 시작·종료 비교에서 선택하세요.');
    const editorCounts=Object.create(null);
    if(byFile)for(const names of byFile.values()){
      for(const name of names.length?names:['unreported'])editorCounts[name]=(editorCounts[name]||0)+1;
    }
    const matching=editor ? changes.filter(({file})=>{
      const names=byFile.get(file);
      return editor==='unreported' ? names.length===0 : names.includes(editor);
    }) : changes;
    const files=matching.slice(offset,offset+pageSize).map(load);
    const textFiles=files.filter(f=>!f.reason);
    let warning=null;
    if (textFiles.length) {
      if (options?.engine === 'js') {
        jsDiffStats(textFiles);
      } else {
        try { await gitDiff(db,textFiles,true); }
        catch(e) {
          if (e.code === 'ENOENT') jsDiffStats(textFiles);
          else warning=e.message;
        }
      }
    }
    return {total:matching.length,offset,pageSize,partial:!!(skippedBefore.size || skippedAfter.size),warning,
      ...(byFile?{editorCounts}:{}),
      files:files.map(({file,change,reason,added,removed})=>({file,change,reason,added:added??null,removed:removed??null,
        ...(byFile?{editors:byFile.get(file)}:{})}))};
  }
  const name=params.get('path');
  const selected=typeof name==='string' && (!owned || owned.has(name)) && changeFor(left.files,right.files,name);
  if (!selected) throw Error('두 시점 사이 변경 목록에 없는 파일입니다.');
  const file=load(selected);
  const source=view==='source';
  const result={file:file.file,change:file.change,reason:file.reason,before:publicSide(file.before,source),after:publicSide(file.after,source)};
  if (!source && !file.reason) {
    if (options?.engine === 'js') {
      result.patch = jsDiffFile(file).patch;
    } else {
      try {
        result.patch=await gitDiff(db,[file],false);
      } catch (e) {
        if (e.code === 'ENOENT') result.patch = jsDiffFile(file).patch;
        else throw e;
      }
    }
  }
  return result;
}
module.exports={changedFiles,workDiff,jsDiffFile};
