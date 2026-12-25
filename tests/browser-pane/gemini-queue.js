'use strict';
// Real local ACC server and queue. All model processes are fake-cli.js and the
// Chrome side below is just an HTTP client. No external accounts or web calls.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const os = require('node:os');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: pause } = require('node:timers/promises');
const { startTestServer } = require('../shared-conversation/instance');

async function queueTest() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acc-gw-queue-'));
  const profile=path.join(dir,'profile'), work=path.join(dir,'work');
  fs.mkdirSync(work); fs.mkdirSync(profile);
  fs.writeFileSync(path.join(work,'demo.txt'),'Read only this line');
  const ts=new Date(Date.now()-5000).toISOString();
  const log=path.join(profile,'handoff.jsonl');
  const root='test-'+randomUUID();
  fs.writeFileSync(log,JSON.stringify({agent:'codex',role:'user',ts,cwd:work,host:'DEMO',summary:'A sample conversation',session_id:root})+'\n');
  fs.writeFileSync(path.join(profile,'fake.json'),JSON.stringify({agyCatalog:'fake-model\tFake Model\n',
    recordChoices:true,delay:{claude:120,codex:100,antigravity:110}}));
  const portFinder=net.createServer().listen(0,'127.0.0.1');
  await once(portFinder,'listening');
  const port=portFinder.address().port;
  await new Promise(r=>portFinder.close(r));
  const server=startTestServer(path.resolve(__dirname,'../../src/server/live-view.js'),port,{
    cwd:profile,stdio:['ignore','pipe','pipe'],env:{...process.env,SHARED_TEST_DIR:profile,FAKE_ACP:'1',
      AGENTCHAT_TUNNEL_PORT:'',AGENTCHAT_LANG:'en',LIVE_VIEW_LAN:'0',LIVE_VIEW_PROXY:'0',LIVE_VIEW_AUTH_MODE:'',
      WORK_VERSIONS_DISABLE:'1',CLAUDE_AUTO_UPDATE:'0',HOME:profile,USERPROFILE:profile}
  });
  let output='';
  server.stdout.on('data',c=>output+=c); server.stderr.on('data',c=>output+=c);
  const until=async fn=>{
    const end=Date.now()+30000;
    do {
      if (server.exitCode!==null) throw Error('Server exited '+server.exitCode);
      const v=await fn(); if (v) return v;
      await pause(100);
    } while (Date.now()<end);
    throw Error('Timed out waiting for '+String(fn).slice(0,100));
  };
  const api=async (name,body)=>{
    const r=await fetch('http://127.0.0.1:'+port+'/api/'+name,{method:body?'POST':'GET',
      headers:{'X-Agent-Chat':'1','Content-Type':'application/json'},body:body&&JSON.stringify(body),
      signal:AbortSignal.timeout(12000),redirect:'error'});
    const data=await r.json();
    assert.equal(r.ok,true, name+' '+(body?.op || '')+' '+r.status+' '+(data.code || data.error || ''));
    return data;
  };
  try {
    await until(()=>output.includes(':'+port));
    assert.ok((await api('sessions')).sessions.some(c=>c.root===root));
    const gw=(op,fields={})=>api('gemini-web',{op,conv:root,...fields});
    const {link,key,autoApprove}=await gw('openAccount',{autoApprove:true});
    assert.equal(autoApprove,true);
    const channel={link,key};
    const answer=async reply=>{
      const r=await gw('pollAccount',channel);
      assert.equal(r.conv,root);
      assert.equal(r.review,false);
      const b={...channel,id:r.id};
      assert.equal((await gw('verify',b)).verified,true);
      return gw('answer',{...b,answer:typeof reply==='string' ? reply :
        r.question.match(/ACC_ACTION [\w-]+/)[0]+' '+JSON.stringify(reply)});
    };
    const agents=['claude','codex','antigravity'];
    for (const style of ['tools','lead','debate','panel']) {
      const id=randomUUID();
      await gw('ask',{link,id,style,question:'Synthetic exchange '+style,mode:'readonly',
        agents:style==='tools'?[]:agents});
      const proposal=style==='tools'?{tool:'read',path:'demo.txt'}:
        style==='lead'?{tool:'delegate',tasks:agents.map(agent=>({agent,text:'Review '+agent}))}:'Initial view';
      const posted=await answer(proposal);
      assert.equal(posted.more,true,JSON.stringify(posted));
      const review=await gw('status');
      assert.equal(review.state,'proposal');
      if (style!=='tools') assert.ok(review.tasks.every(a=>a.mode==='readonly'));
      await gw('approve',{link,id,actionId:review.actionId});
      const result=await until(async()=>{ const s=await gw('status');return s.state==='result'&&s; });
      assert.equal(result.failed,undefined,result.result);
      if (style==='tools') assert.match(result.result,/Read only this line/);
      else for (const agent of agents) {
        assert.ok(result.result.includes(agent),agent);
        assert.doesNotMatch(result.result,/ · failed/);
      }
      await gw('share',{link,id,actionId:result.actionId,result:result.result});
      await answer('Synthesis '+style);
      const saved=await gw('status');
      assert.deepEqual(saved.last,{id,code:'saved'});
      const entries=(await api('entries?session='+root)).entries;
      assert.equal(entries.filter(e=>e.geminiWeb?.id===id && e.summary.includes('Synthesis '+style)).length,1);
      console.log('PASS Gemini Web '+style+' with the ACC server, approval, result review and same history');
    }
    const records=fs.readFileSync(log,'utf8').trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(records.filter(e=>!!e.geminiWeb).length,4);
    for (const agent of agents) assert.ok(records.some(e=>e.agent===agent && e.role==='assistant'),agent+' missing');
    // The account grant covers CLI questions too. Withdraw it before testing manual review.
    assert.equal((await gw('setAutoApprove',{...channel,autoApprove:false})).autoApprove,false);
    // Start a normal user turn on the isolated server. Its fake CLI exposes
    // its own temporary test key for exercising the actual stdio MCP helper.
    fs.writeFileSync(path.join(profile,'fake.json'),JSON.stringify({args:true,delay:{codex:6000}}));
    const job=await api('send',{agent:'codex',text:'test the signed-in review',mode:'safe',sessionId:root,cwd:work});
    const find=(name)=>{
      const file=path.join(profile,'fake-'+name+'.jsonl');
      if (!fs.existsSync(file)) return;
      return fs.readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s)).find(r=>r.job===job.jobId);
    };
    const sender=await until(()=>find('keys'));
    const argv=await until(()=>find('args'));
    assert.ok(argv.args.join(' ').includes('AGENT_CHAT_GEMINI'),'Gemini Web MCP registration');
    const mcp=(args,senderKey=sender.key)=>{
      const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'ask_gemini_web',arguments:{...args,wait:false}}})+'\n';
      const encoded=require('node:child_process').execFileSync(process.execPath,[path.resolve(__dirname,'../../hooks/agentchat-mcp.js')],
        {input,encoding:'utf8',windowsHide:true,cwd:profile,timeout:5000,env:{SystemRoot:process.env.SystemRoot,
          AGENT_CHAT_PORT:String(port),AGENT_CHAT_JOB:job.jobId,AGENT_CHAT_KEY:senderKey,AGENT_CHAT_GEMINI:'1'}});
      return JSON.parse(JSON.parse(encoded).result.content[0].text);
    };
    assert.ok(mcp({question:'invalid test turn'},'invalid').error);
    const pending=mcp({question:'What else should be reviewed?'});
    assert.ok(pending.pending);
    const inbox=await gw('pollAccount',channel);
    assert.equal(inbox.agent,'codex');
    assert.equal(inbox.review,true);
    assert.equal(inbox.autoApproved,false);
    assert.equal(inbox.id,pending.request_id);
    const request={...channel,id:inbox.id};
    await gw('confirm',{...request,confirm:true});
    await gw('verify',request);
    await gw('answer',{...request,answer:'Review all boundaries.'});
    assert.equal(mcp({request_id:inbox.id}).answer,'Review all boundaries.');
    assert.ok(mcp({request_id:randomUUID()}).error);
    const denied=mcp({question:'Decline this question'});
    const incoming=await gw('pollAccount',channel);
    assert.equal(incoming.id,denied.request_id);
    await gw('fail',{...channel,id:incoming.id,code:'denied'});
    assert.match(mcp({request_id:incoming.id}).error,/denied/);
    await until(async()=> (await api('job?id='+job.jobId)).status==='done');
    assert.ok(mcp({request_id:incoming.id}).error);
    console.log('PASS real stdio MCP request to Gemini Web, per-question review, denial and job isolation');
    await gw('closeAccount',channel);
    assert.equal((await gw('status')).state,'offline');
  } catch (e) {
    console.error(output.slice(-1000)); throw e;
  } finally {
    if (server.exitCode===null && !server.signalCode) { const exited=once(server,'exit'); server.kill(); await exited; }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}
queueTest().catch(e=>{console.error(e);process.exitCode=1;});
