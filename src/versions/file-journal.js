'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const os = require('node:os');
const crypto = require('node:crypto');
const vault = require('../auth/secret-vault');
const {sensitive} = require('./version-inputs');

const maxBytes = Number(process.env.WORK_MAX_FILE_BYTES) || 512 * 1024 * 1024;
const chunkBytes = 1024 * 1024;
// The sign-in password folder (<program folder>\access, or LIVE_VIEW_TOKEN_DIR) is left out by its full path (live-view.js passes
// it in), not by the name "access", which project folders use too; password.txt is caught by `privateFile` in any folder.
// 접속용 비밀번호 is its name up to 1.3.0.
const skip = /^(?:\.git|\.jj|\.dolt|node_modules|__pycache__|\.venv|\.config|appdata|backups?|lab-data|\.env)$/i;
// Source and documentation often describe credentials or implement the vault.
const privateFile = /^(?!.*\.(?:[cm]?[jt]sx?|mdx?)$).*(?:password|비밀번호|credentials|secrets?|master\.key|login-auth|webchat-logins|option-a\.local|worker-models-cache|\.sqlite(?:3)?(?:-wal|-shm)?$)/i;
const unknown = Symbol('unobserved');
const contained = r => !path.isAbsolute(r) && r!=='..' && !r.startsWith('..'+path.sep);
const inside = (dir,p) => contained(path.relative(dir,p));
const missing = error => error.code==='ENOENT' || error.code==='ENOTDIR';
const secretDir = /^(?:\.azure|cli-accounts|\.ssh|\.aws|\.gnupg|\.codex|\.claude|\.gemini|\.kube|\.docker|agentchat-secrets|handoff|접속용 비밀번호)$/i;
const excludedName = name => skip.test(name) || secretDir.test(name) || privateFile.test(name) || sensitive(name);
const digest = b => crypto.hash('sha256', b);

class FileJournal {
  constructor(v, excluded=[]) {
    this.v=v;
    this.db=v.db;
    this.active=new Set();
    this.watchers=new Map();
    this.shared=new Map();
    this.excluded=[v.state,...excluded].filter(Boolean).map(p=>path.resolve(p));
    this.db.exec(`CREATE TABLE IF NOT EXISTS file_journal_turns(id TEXT PRIMARY KEY,session TEXT,agent TEXT NOT NULL,run TEXT);
      CREATE INDEX IF NOT EXISTS journal_session ON file_journal_turns(session);
      CREATE INDEX IF NOT EXISTS journal_run ON file_journal_turns(run);
      CREATE TABLE IF NOT EXISTS file_journal_entries(id INTEGER PRIMARY KEY,turn TEXT NOT NULL,ts TEXT NOT NULL,file TEXT NOT NULL,source TEXT NOT NULL,before_hash TEXT,after_hash TEXT,status TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS journal_turn ON file_journal_entries(turn,id);
      CREATE TABLE IF NOT EXISTS journal_content(hash TEXT PRIMARY KEY,size INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS journal_key_check(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS journal_blocks(hash TEXT NOT NULL,part INTEGER NOT NULL,body BLOB NOT NULL,PRIMARY KEY(hash,part))`);
  }
  key() {
    if(this.encryptionKey)return this.encryptionKey;
    const existing=this.db.prepare('SELECT 1 FROM journal_content LIMIT 1').get();
    const row=this.db.prepare('SELECT fingerprint FROM journal_key_check WHERE id=1').get();
    const key=vault.fileJournalKey(this.v.state,!existing&&!row);
    const fingerprint=crypto.createHmac('sha256',key).update('journal-key-check').digest('hex');
    if(row && row.fingerprint!==fingerprint)throw Error(T('파일 이력 마스터 키가 다릅니다'));
    if(!row)this.db.prepare('INSERT INTO journal_key_check VALUES (1,?)').run(fingerprint);
    return this.encryptionKey=key;
  }
  start(job,session,watch=true) {
    const dir=fs.realpathSync(job.cwd), id=crypto.randomUUID();
    const state={id,dir,job,known:new Map(),hints:new Set(),warnings:new Set()};
    this.db.prepare('INSERT INTO file_journal_turns VALUES(?,?,?,?)').run(id,session||null,job.agent,job.version||null);
    if(job.version)state.base=this.v.record(job.version).initial.base.files;
    if(watch && dir!==path.parse(dir).root && !inside(dir,os.homedir()) && !this.excluded.some(p=>inside(p,dir)||inside(dir,p))){
      try{state.watcher=this.subscribe(state);}
      catch{this.gap(state,'','폴더 감시를 시작할 수 없음');}
    }else if(watch)this.gap(state,'','이 폴더는 명시된 도구 편집 경로만 추적');
    this.active.add(state);return state;
  }
  subscribe(state){
    const {dir}=state;
    // The same path may now name a replacement directory. Only share a known identity.
    let identity;
    try{
      const st=fs.lstatSync(dir,{bigint:true});
      if(st.isDirectory() && st.ino)identity=st.dev+':'+st.ino+':'+st.birthtimeNs;
    }catch{ /* keep a private watch if identity is unavailable */ }
    let group=this.watchers.get(dir);
    if(!group || !identity || group.identity!==identity)group=this.openWatcher(dir,identity);
    group.members.add(state);
    return {close:()=>{
      if(!group.members.delete(state) || group.members.size)return;
      if(this.watchers.get(dir)===group)this.watchers.delete(dir);
      group.watcher.close();
    }};
  }
  // Keep the native callbacks independent of the first job and its baseline.
  openWatcher(dir,identity){
    const members=new Set();
    const watcher=fs.watch(dir,{recursive:true,persistent:false},(_event,name)=>this.changed(dir,members,name));
    const group={identity,members,watcher};
    const retire=()=>{
      if(this.watchers.get(dir)===group)this.watchers.delete(dir);
      for(const s of members){delete s.watcher;this.gap(s,'','폴더 감시 중단');}
      members.clear();
    };
    watcher.on('error',()=>{retire();watcher.close();});
    watcher.on('close',retire);
    if(identity)this.watchers.set(dir,group);
    return group;
  }
  changed(dir,members,name){
    if(!members.size)return;
    if(!name){
      for(const s of members)this.gap(s,'','파일 경로 없는 변경 알림');
      return;
    }
    // Include nested roots and tool-only jobs in ownership, but only dispatch to
    // this watch's subscribers. Capture synchronously to retain intermediate edits.
    const target=path.resolve(dir,name);
    if(this.active.size===1){
      const only=members.values().next().value;
      if(this.inScope(only,target))this.capture(only,name,'watch');
      return;
    }
    const covered=[];
    let first, count=0;
    for(const s of this.active){
      if(inside(s.dir,target) && this.inScope(s,target)){
        if(!first)first=s;
        count++;
        if(members.has(s))covered.push(s);
      }
    }
    if(!count)return;
    if(count===1){
      if(members.has(first))this.capture(first,name,'watch');
      return;
    }
    if(members.has(first)){
      let shared=this.shared.get(dir);
      if(!shared){
        shared={id:crypto.randomUUID(),dir,known:new Map(),hints:new Set(),warnings:new Set()};
        this.db.prepare('INSERT INTO file_journal_turns VALUES(?,NULL,?,NULL)').run(shared.id,'');
        this.shared.set(dir,shared);
      }
      this.capture(shared,name,'shared');
    }
    for(const s of covered)this.gap(s,'','공유 폴더 변경은 전체 파일 버전에서 확인');
  }
  bind(state,session) {
    if(state && session)this.db.prepare('UPDATE file_journal_turns SET session=? WHERE id=? AND session IS NOT ?').run(session,state.id,session);
  }
  gap(state,file,why){
    const key=file+'\0'+why;if(state.warnings.has(key))return;
    try{
      this.insert(state,file,'gap',null,null,why);state.warnings.add(key);
    }catch{
      state.persistenceFailure=true;
      if(!state.reported){state.reported=true;console.error('파일 이력 저장소에 기록할 수 없습니다.');}
    }
  }
  insert(s,file,source,before,after,status){
    return (this.addEntry ??= this.db.prepare('INSERT INTO file_journal_entries(turn,ts,file,source,before_hash,after_hash,status) VALUES(?,?,?,?,?,?,?)'))
      .run(s.id,new Date().toISOString(),file,source,before,after,status).lastInsertRowid;
  }
  managed(turn, task, actor, file, before, after){
    if(before===after || file.split('/').some(excludedName))return;
    const state=turn || {id:'studio:'+task.id+':'+(actor||'user')};
    if(!turn)this.db.prepare('INSERT OR IGNORE INTO file_journal_turns VALUES(?,?,?,NULL)').run(state.id,'studio-task:'+task.id,actor||'user');
    for(const key of [before,after])if(key)this.save(this.v.object(key),key);
    this.insert(state,file,'managed',before||null,after||null,after?(before?'수정':'생성'):'삭제');
  }
  inScope(s,full){
    const key=process.platform==='win32'?full.toLowerCase():full;
    return this.v.recordScopes?.get(s.job)?.allows(key)!==false;
  }
  file(s,input){
    if(typeof input!=='string'||!input||input.includes('\0'))return null;
    const full=path.resolve(s.dir,input), rel=path.relative(s.dir,full);
    if(!rel || !contained(rel)||!this.inScope(s,full)||this.excluded.some(p=>inside(p,full)))return null;
    const parts=rel.split(path.sep);
    if(s.dir.split(path.sep).some(p=>secretDir.test(p)) || parts.some(p=>p.includes(':') || excludedName(p)))return null;
    if(path.relative(s.dir,fs.realpathSync(s.dir))!=='')return null;
    let p=s.dir,pre;
    for(const part of parts){
      p=path.join(p,part);
      try{pre=fs.lstatSync(p);if(pre.isSymbolicLink())return null;}catch(error){if(missing(error))return {full,rel:parts.join('/'),pre:null};throw error;}
    }
    // Reuse only this path walk's leaf stat. The opened descriptor is still checked.
    return {full,rel:parts.join('/'),pre:p===full ? pre : undefined};
  }
  read(full,pre){
    let fd;
    try{
      pre ??= fs.lstatSync(full);
      if(!pre.isFile()||pre.nlink!==1)return undefined;
      if(pre.size>maxBytes)throw Error('파일 크기 한도 초과');
      fd=fs.openSync(full,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
      const stat=fs.fstatSync(fd);
      if(!stat.isFile()||stat.nlink!==1||stat.dev!==pre.dev||stat.ino!==pre.ino || path.relative(full,fs.realpathSync(full))!=='')return undefined;
      if(stat.size>maxBytes)throw Error('파일 크기 한도 초과');
      const data=Buffer.allocUnsafe(stat.size);
      for(let i=0;i<data.length;){const n=fs.readSync(fd,data,i,data.length-i,i);if(!n)throw Error('읽는 동안 파일 변경');i+=n;}
      const end=fs.fstatSync(fd);
      if(end.size!==stat.size||end.mtimeMs!==stat.mtimeMs||end.ctimeMs!==stat.ctimeMs)throw Error('읽는 동안 파일 변경');
      return data;
    }catch(error){if(missing(error))return null;throw error;}finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  hasContent(hash){
    return (this.lookupContent ??= this.db.prepare('SELECT 1 FROM journal_content WHERE hash=?')).get(hash);
  }
  save(data,hash){
    const key=this.key();
    if(this.hasContent(hash))return;
    const stmt=(this.addBlock ??= this.db.prepare('INSERT INTO journal_blocks VALUES(?,?,?)'));
    for(let offset=0,n=0;offset<data.length;offset+=chunkBytes,n++){
      const iv=crypto.randomBytes(12),enc=crypto.createCipheriv('aes-256-gcm',key,iv);
      enc.setAAD(Buffer.from(hash+'/'+n));
      const ciphertext=enc.update(data.subarray(offset,offset+chunkBytes)),tail=enc.final();
      stmt.run(hash,n,Buffer.concat([iv,enc.getAuthTag(),ciphertext,tail]));
    }
    (this.addContent ??= this.db.prepare('INSERT INTO journal_content VALUES(?,?)')).run(hash,data.length);
  }
  capture(s,input,source){
    if(!s||s.closed)return;
    let file;
    try{
      file=this.file(s,input);if(!file)return;
      const {full,rel}=file, name=process.platform==='win32'?rel.toLowerCase():rel;
      // A missing component is already a deletion observation. Do not reopen
      // the unchecked suffix if a directory appears after the walk.
      const data=file.pre===null?null:this.read(full,file.pre);if(data===undefined)return;
      const hash=data===null?null:digest(data);
      const old=s.known.get(name);
      let prev=old?old.hash:unknown;
      if(prev===unknown && s.base){
        if(!s.baseKeys && process.platform==='win32')s.baseKeys=new Map(Object.keys(s.base).map(k=>[k.toLowerCase(),k]));
        const baseName=s.baseKeys?.get(name)||rel;
        prev=Object.hasOwn(s.base,baseName)?s.base[baseName]:null;
      }
      if(source==='before')s.hints.add(rel);
      if(prev===hash && source!=='before'){
        if(source==='tool' && old?.id)this.db.prepare("UPDATE file_journal_entries SET source='tool' WHERE id=? AND source IN ('watch','finish')").run(old.id);
        if(source==='tool' && !old?.id && data!==null){
          const entry=this.v.tx(()=>{
            this.save(data,hash);
            return this.insert(s,rel,source,null,hash,'도구 완료 시점');
          });
          s.known.set(name,{hash,id:entry,rel});
        }
        return;
      }
      if(data===null && prev===unknown && source==='watch')return;
      let entry;
      this.v.tx(()=>{
        if(hash!==null)this.save(data,hash);
        if(typeof prev==='string' && !this.hasContent(prev)){
          const base=this.v.object(prev);this.save(base,prev);
        }
        if((source!=='before' || prev!==unknown) && prev!==hash){
          const status=hash===null?'삭제':prev===unknown?'최초 관찰':prev===null?'생성':'수정';
          entry=this.insert(s,rel,source,typeof prev==='string'?prev:null,hash,status);
        }
      });
      s.known.set(name,{hash,id:entry||old?.id,rel});
    }catch(e){this.gap(s,file?.rel||'',e.code||(['파일 크기 한도 초과','읽는 동안 파일 변경'].includes(e.message)?e.message:'파일 내용 저장 실패'));}
  }
  stop(s,session){
    if(!s)return;
    s.watcher?.close();
    delete s.watcher;
    try{
      this.bind(s,session);
      const pending=new Set(s.hints);
      for(const {rel} of s.known.values())pending.add(rel);
      for(const file of pending)this.capture(s,file,'finish');
      if(s.persistenceFailure)throw Error(T('파일 기록 일부를 저장하지 못했습니다'));
    }finally{
      s.closed=true;this.active.delete(s);
      if(![...this.active].some(other=>inside(other.dir,s.dir)||inside(s.dir,other.dir)))this.shared.delete(s.dir);
    }
  }
  conversationEdits(ids){
    return this.db.prepare(`SELECT t.id AS journal,t.run AS version,t.session AS session_id,t.agent,e.file,
      min(e.ts) AS firstAt,max(e.ts) AS lastAt,count(*) AS saves FROM file_journal_turns t JOIN file_journal_entries e ON e.turn=t.id
      WHERE t.session IN (SELECT value FROM json_each(?)) AND e.source<>'gap'
      GROUP BY t.id,e.file`).all(JSON.stringify(ids));
  }
  list({sessions,run,turn,agent,query,before}={}){
    const clauses=['e.id < ?'],args=[Number(before)||Number.MAX_SAFE_INTEGER];
    if(sessions){clauses.push('t.session IN (SELECT value FROM json_each(?))');args.push(JSON.stringify(sessions));}
    if(run){clauses.push('t.run=?');args.push(run);}
    if(turn){clauses.push('t.id=?');args.push(turn);}
    if(agent){clauses.push('t.agent=?');args.push(agent);}
    if(query){clauses.push('instr(lower(e.file),lower(?))>0');args.push(query);}
    return this.db.prepare(`SELECT e.id,e.ts,e.file,e.source,e.status,t.agent,t.session,t.run,
      e.before_hash IS NOT NULL hasBefore,e.after_hash IS NOT NULL hasAfter FROM file_journal_entries e JOIN file_journal_turns t ON t.id=e.turn
      WHERE ${clauses.join(' AND ')} ORDER BY e.id DESC LIMIT 101`).all(...args);
  }
  download(id,side){
    const entry=this.db.prepare('SELECT * FROM file_journal_entries WHERE id=?').get(id);
    const hash=entry?.[side==='before'?'before_hash':'after_hash'];
    if(!hash)return null;
    const meta=this.db.prepare('SELECT size FROM journal_content WHERE hash=?').get(hash);
    if(!meta)throw Error(T('저장 본문 누락'));
    const output=Buffer.allocUnsafe(meta.size),key=this.key();let offset=0;
    for(const r of this.db.prepare('SELECT part,body FROM journal_blocks WHERE hash=? ORDER BY part').iterate(hash)){
      const b=r.body,dec=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
      dec.setAAD(Buffer.from(hash+'/'+r.part));dec.setAuthTag(b.subarray(12,28));
      const chunk=dec.update(b.subarray(28)),tail=dec.final();
      chunk.copy(output,offset);offset+=chunk.length;
      if(tail.length){tail.copy(output,offset);offset+=tail.length;}
    }
    if(offset!==output.length||digest(output)!==hash)throw Error(T('파일 이력 무결성 오류'));
    return {body:output,name:path.basename(entry.file)};
  }
}
module.exports={FileJournal,secretDir,privateFile}; // the names: the side pane's file reader (src/server/file-view.js) treats them as secrets too
