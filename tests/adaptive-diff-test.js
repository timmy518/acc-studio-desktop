'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {workDiff,jsDiffFile}=require('../src/versions/work-diff');

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE objects(hash TEXT PRIMARY KEY,body BLOB NOT NULL)');
  const insert=db.prepare('INSERT OR REPLACE INTO objects VALUES(?,?)');
  const put=(key,body)=>insert.run(key,Buffer.from(body));
  const pair=[{files:{f:'left'}},{files:{f:'right'}}];
  const get=(view='patch',engine,path='f')=>workDiff(db,null,new URLSearchParams({view,path}),pair,{engine});
  return {db,put,get,pair};
}

test('preview preserves terminators, BOM, dense mixed endings and invalid bytes',async t=>{
  const {put,get}=fixture(t);
  put('left','before');
  for(const [body,eol] of [
    ['',null],['\uFEFF한글',null],['\r\r','CR'],['\n\r','LF'],['\r\n\r','CRLF'],
    ['\n\r\n','혼합'],['\r\n'.repeat(256)+'\n','혼합'],[('x'.repeat(64)+'\r\n').repeat(100),'CRLF'],
    ['\uFEFF\r\n'+'x'.repeat(64)+'\n','혼합'],['\n'.repeat(256)+'\r\n','혼합']
  ]) {
    put('right',body);
    const {after}=await get('source');
    assert.deepEqual([after.format,after.text,after.eol,after.bom],['text',body,eol,body.startsWith('\uFEFF')]);
  }
  for(const bytes of [[0,10],[0xc0,0xaf],[0xfe,0xff]]) {
    put('right',bytes);
    const result=await get();
    assert.equal(result.reason,'binary');
    assert.ok(!('patch' in result));
  }
});

const before='x\nx\na\nx\nx\n', after='x\na\nx\na\nx\n';
const jsPatch='@@ -1,5 +1,5 @@\n x\n+a\n x\n a\n x\n-x\n';
const gitPatch='@@ -1,5 +1,5 @@\n x\n-x\n a\n x\n+a\n x\n';
const gitMissing=spawnSync('git',['--version'],{windowsHide:true}).error?.code==='ENOENT';

test('Git shares concurrent and repeated work but checks current bytes and paths', {skip:gitMissing},async t=>{
  const {put,get,db}=fixture(t);
  put('left',before);put('right',after);
  const dirs=t.mock.method(fs,'mkdtemp');
  const first=await Promise.all([get(),get(),get()]);
  for(const result of first) assert.equal(result.patch,gitPatch);
  first[0].patch='modified by reader';
  assert.equal((await get()).patch,gitPatch);
  assert.equal((await get('patch','js')).patch,jsPatch);
  await assert.rejects(get('patch',undefined,'../f'),/목록에 없는/);
  assert.equal(dirs.mock.callCount(),1);
  put('right','new\n');
  assert.match((await get()).patch,/^\+new$/m);
  assert.equal(dirs.mock.callCount(),2);
  put('right',[0]);
  assert.equal((await get()).reason,'binary');
  db.exec("DELETE FROM objects WHERE hash='right'");
  await assert.rejects(get(),/체크포인트/);
});

test('Git stats keep ordered sides and never reuse mutable result objects',{skip:gitMissing},async t=>{
  const {put,get,pair}=fixture(t);
  put('left','a\n');put('right','a\nb\nc\n');
  pair[1].files.g='left';
  const dirs=t.mock.method(fs,'mkdtemp');
  const counts=async()=> (await get('list')).files.map(f=>[f.file,f.added,f.removed]);
  (await get('list')).files[0].added=99;
  assert.deepEqual(await counts(),[['f',2,0],['g',1,0]]);
  assert.equal(dirs.mock.callCount(),1);
  pair.reverse();
  assert.deepEqual(await counts(),[['f',0,2],['g',0,1]]);
  assert.equal(dirs.mock.callCount(),2);
});

test('failures and oversized patches leave no persistent Git result',{skip:gitMissing},async t=>{
  const {put,get}=fixture(t);
  put('left',before);put('right',after);
  const dirs=t.mock.method(fs,'mkdtemp');
  dirs.mock.mockImplementationOnce(async()=>{throw Object.assign(Error('missing'),{code:'ENOENT'});});
  assert.equal((await get()).patch,jsPatch);
  assert.equal((await get()).patch,gitPatch);
  put('right','y'.repeat(66000));
  assert.ok((await get()).patch.length>65536);
  await get();
  assert.equal(dirs.mock.callCount(),4);
});

test('JS preserves repeated-line choices, wide coordinates and the edit cutoff',()=>{
  const side=text=>({format:'text',data:Buffer.from(text)});
  const diff=(a,b)=>jsDiffFile({before:side(a),after:side(b)});
  assert.equal(diff(before,after).patch,jsPatch);
  const prefix='same\n'.repeat(65536);
  assert.equal(diff(prefix+'a',prefix+'b').patch,
    '@@ -65534,4 +65534,4 @@\n same\n same\n same\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n');
  assert.equal(diff('','a\r\nb').patch,'@@ -0,0 +1,2 @@\n+a\r\n+b\n\\ No newline at end of file\n');
  const a='a\n'.repeat(2049), b='b\n'.repeat(2049);
  assert.equal(diff(a,b).patch,'@@ -1,2049 +1,2049 @@\n'+'-a\n'.repeat(2049)+'+b\n'.repeat(2049));
});
