'use strict';
// Real PAGE in headless Chrome; every API is fake. No model turns or live data are used.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const file=process.argv[2]||path.resolve(__dirname,'..','..','src','server','live-view.js');
const shared=process.argv[3]||(fs.existsSync(path.join(path.dirname(file),'web','chat-ui.js'))?path.join(path.dirname(file),'web','chat-ui.js'):path.resolve(path.dirname(file),'..','..','web','chat-ui.js'));
const page=require('./read-page').readPage(file);
const pre=`<script>
window.testErrors=[];window.addEventListener('error',e=>testErrors.push(e.message));
window.testConvs=['model-chat','nas-terminal'].map((root,i)=>({root,members:[root],agents:['codex'],latest:{codex:root},agent:'codex',name:i?'NAS Terminal':'Model Chat',cwd:i?'C:/nas':'C:/models',project:root,last_ts:'2026-12-07T10:00:00Z',webchat:true}));
window.sent=[];window.entryRequests=[];window.holdEntries=false;window.holdSessions=true;window.sendError=false;
window.resolveSessions=null;window.resetResolve=null;window.holdReset=false;window.resetCalls=[];window.resetOutcome='ok';
window.testConvs[1].childSessions=[{id:'child-worker',parent:'nas-terminal',name:'review'}];
window.uploadRequests=[];window.uploadsById=new Map();window.cancelledUploads=[];window.holdSend=false;window.resolveSend=null;
window.EventSource=class {constructor(){this.handlers={};window.lastTestStream=this}addEventListener(name,fn){this.handlers[name]=fn}close(){}};
window.fetch=async(url,opts)=>{
 let data={};
 if(url==='/api/sessions'){if(holdSessions)return new Promise(r=>resolveSessions=()=>{holdSessions=false;r({ok:true,status:200,json:async()=>({sessions:testConvs})})});data={sessions:testConvs}}
 else if(url==='/api/meta')data={folders:[],defaultCwd:'C:/models',settings:{},sessions:{},local:true,agy:false,models:{claude:[{slug:'claude',name:'Claude'}],codex:[{slug:'codex',name:'Codex'}],claudeEfforts:[],codexLevels:[]}};
 else if(url.startsWith('/api/entries?session=')&&holdEntries)return new Promise(r=>entryRequests.push(()=>r({ok:true,status:200,json:async()=>({entries:[]})})));
 else if(url.startsWith('/api/child-session-log?root=nas-terminal&session=child-worker'))data={events:[{title:'작업 완료',detail:'review finished'}],cursor:200,more:false};
 else if(url==='/api/send'){sent.push(JSON.parse(opts.body));if(holdSend)return new Promise(r=>resolveSend=()=>r({status:200,text:async()=>JSON.stringify({ok:true})}));data=sendError?{error:'test failure'}:{ok:true}}
 else if(url==='/api/upload/start'){
   const file=JSON.parse(opts.body);uploadsById.set(file.name,file);
   data={uploadId:file.name,chunkSize:1024*1024};
 }else if(url==='/api/upload/chunk'){
   const file=uploadsById.get(opts.headers['X-Upload-Id']);
   const end=Number(opts.headers['X-Upload-Offset'])+opts.body.size;
   if(!(opts.body instanceof Blob)||opts.body.size>1024*1024)throw new Error('expected a binary piece');
   return new Promise(r=>{
     opts.signal.addEventListener('abort',()=>r({ok:false,json:async()=>({error:'cancelled'})}));
     uploadRequests.push(()=>r({ok:true,status:200,json:async()=>end<file.size?{next:end}:{...file,path:'/fake/'+file.name}}));
   });
 }else if(url==='/api/upload/cancel')cancelledUploads.push(JSON.parse(opts.body).uploadId);
 else if(url==='/api/reset'){
   resetCalls.push({body:JSON.parse(opts.body),method:opts.method,token:opts.headers['X-Agent-Chat']});
   if(holdReset)await new Promise(r=>resetResolve=r);
   if(resetOutcome==='network')throw Error('offline');
   if(resetOutcome==='http')return {ok:false,status:503};
   data=resetOutcome==='ok'?{ok:true}:{error:'retry'};
 }
 else if(url.startsWith('/api/entries'))data={entries:[]};
 return {ok:true,status:200,json:async()=>data,text:async()=>JSON.stringify(data)};
};
sessionStorage.setItem('agentchat.keep',JSON.stringify({sel:'nas-terminal',text:'NAS kept draft',agent:'codex',att:[{name:'NAS.txt',path:'/fake/NAS.txt'}]}));
</script>`;
// Executed by the page driver with actual DOM parsing and no external resources.
function checkStreamRendering(check) {
  const streamed = document.createElement('div'), full = document.createElement('div');
  const lines = ['# 한글 😀', '', '- **one**', '- two', '', 'paragraph', '',
    'A | B', '--- | ---', '1 | 2', '', 'end', ''];
  const prefix = lines.join('\r\n').repeat(20) + '\r\n';
  const fence = String.fromCharCode(96).repeat(3);
  let source = prefix + fence + 'js\n';
  const same = text => {
    paintStreamBody(streamed, text);
    full.innerHTML = md(text);
    return streamed.isEqualNode(full);
  };
  let ok = same(source);
  const initial = streamed.firstChild;
  for (const part of ['let a = 4;', '\n\n', '<b>', '\n', fence, '\n\n', 'fin', 'al']) {
    source += part;
    if (!same(source)) ok = false;
  }
  check('streaming preserves Markdown boundaries and reuses complete paragraphs', ok && initial && streamed.firstChild === initial);
  streamed.replaceChildren();
  check('stream resets after removal, earlier edits and truncation',
    same(source) && same('new beginning\n\n' + source) && same('short'));
}
const driver=`<script>
(async()=>{
const results=[];const check=(name,ok)=>results.push({name,ok:!!ok});
const tick=()=>new Promise(r=>setTimeout(r,30));
const until=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await tick()}throw Error('Timed out waiting for asynchronous browser event')};
try{
 resolveSessions();await tick();await tick();
 (${checkStreamRendering.toString()})(check);
 check('URL target wins over kept conversation',state.sel?.root==='model-chat'&&location.hash==='#c=model-chat');
 check('Kept attachment stays in its original conversation',state.attachments.length===0);
 const branch=document.querySelector('.child-sessions');branch.querySelector('summary').click();
 branch.querySelector('button').click();
 await until(()=>document.querySelector('#childPanel .step')?.textContent.includes('review finished'));
 check('Child log opens as a side panel under its parent without rerouting the composer',$('#childPanel').style.display!=='none'&&document.body.classList.contains('has-drawer')&&agentBody('codex','x').sessionId==='model-chat'&&location.hash==='#c=model-chat'&&sent.length===0);
 check('The helper whose log is open is marked',branch.querySelector('button.sel')?.dataset.child==='child-worker');
 document.querySelector('#childClose').click();await tick();
 check('Closing child log returns to the original conversation',$('#childPanel').style.display==='none'&&!document.querySelector('.child-sessions button.sel')&&state.sel.root==='model-chat');
 holdEntries=true;const loading=selectConv(testConvs[1]);
 check('Title switches before slow history returns',document.getElementById('banner').textContent.includes('NAS Terminal'));
 check('Request target agrees with visible title during load',agentBody('codex','x').sessionId==='nas-terminal');
 check('Saved NAS draft restored',$('#text').value==='NAS kept draft');
 check('Saved NAS attachment restored',state.attachments[0]?.name==='NAS.txt');
 $('#text').value='NAS unsent';draftSave();
 const firstKey=draftKey();
 const loading2=selectConv(testConvs[0]);
 check('Draft never migrates into another conversation',$('#text').value==='');
 check('Attachment never migrates into another conversation',state.attachments.length===0);
 appendUploadedAttachment(firstKey,{name:'late.txt',path:'/fake/late.txt'});
 check('Late upload stays out of active conversation',state.attachments.length===0);
 $('#text').value='Model request';draftSave();await send(false);
 check('Actual send uses Model Chat session',sent.at(-1)?.sessionId==='model-chat'&&sent.at(-1)?.text==='Model request');
 entryRequests.splice(0).reverse().forEach(r=>r());await loading;await loading2;
 check('Late responses do not switch selection',state.sel.root==='model-chat'&&$('#banner').textContent.includes('Model Chat'));
 holdEntries=false;location.hash='#c=nas-terminal';await tick();
 check('Hash navigation updates selected conversation',state.sel?.root==='nas-terminal');
 check('Original draft survives round trip',$('#text').value==='NAS unsent');
 check('Late upload returns with its original conversation',state.attachments.some(a=>a.name==='late.txt'));
 $('#text').value='NAS request';await send(false);
 check('Hash-navigated send uses NAS target',sent.at(-1)?.sessionId==='nas-terminal');
 location.hash='#c=missing-conversation';await tick();
 const before=sent.length;$('#text').value='must not send';await send(false);
 check('Unknown route cannot fall back to last folder session',sent.length===before&&$('#go').disabled);
 append([{role:'assistant',agent:'codex',session_id:'nas-terminal',ts:'2026-12-07T11:00:00Z',summary:'unrelated latest response'}]);
 check('Unknown route does not render unrelated live entries',!$('#list').textContent.includes('unrelated latest response'));
 location.hash='#c=%E0%A4%A';await tick();await send(false);
 check('Malformed route cannot send',sent.length===before);
 await selectConv(testConvs[0]);
 check('Explicit selection recovers from invalid route',composerRouteReady()&&!$('#go').disabled);
 // Delayed first session-list response must not overwrite a user's newer selection.
 state.convsReady=false;state.kept={sel:'nas-terminal'};holdSessions=true;
 const listWait=loadConvs();await selectConv(testConvs[0]);resolveSessions();await listWait;
 check('Delayed initialization preserves user selection',state.sel.root==='model-chat');
 holdReset=true;
 const toNew=$('#newChat').onclick(),draftView=composerView(),priorSent=sent.length;
 check('New chat shows a focused blank view synchronously',state.fresh&&!state.sel&&!!$('#list .fresh')&&document.activeElement===$('#text')&&!$('#resume').checked);
 const resetting=$('#newSess').onclick();
 check('Both buttons coalesce duplicate resets',resetCalls.length===1&&draftView===composerView()&&resetCalls[0].method==='POST'&&resetCalls[0].token==='1'&&resetCalls[0].body.cwd==='C:/models');
 $('#text').value='private draft';draftSave();
 const leavingSend=send(false);
 await tick();check('First message waits for reset',sent.length===priorSent&&state.sending);
 await selectConv(testConvs[1]);$('#convSearch').focus();await tick();
 check('Switch away cancels an unsent request immediately',sent.length===priorSent&&!state.sending&&!$('#go').disabled);
 resetResolve();await Promise.all([resetting,toNew,leavingSend]);
 check('Late receipt cannot send from or steal focus in a different conversation',sent.length===priorSent&&document.activeElement===$('#convSearch'));
 check('Late new-chat reset cannot replace newer selection',state.sel.root==='nas-terminal'&&!state.fresh);
 sendError=true;$('#text').value='retryable';await send(false);
 check('Failed send can be retried',!state.sending&&!$('#go').disabled&&$('#text').value==='retryable');
 sendError=false;await send(false);
 check('Retry succeeds after error',$('#text').value==='');
 await selectConv(null);state.fresh=true;state.freshJobs=new Set();const freshOwner=draftUploadTarget();
 $('#text').value='fresh follow-up';state.attachments=[{name:'follow-up.txt',path:'/fake/follow-up.txt'}];draftSave();openFresh('model-chat');await tick();await tick();
 check('Fresh session adoption preserves follow-up text',$('#text').value==='fresh follow-up'&&state.sel.root==='model-chat');
 check('Fresh session adoption preserves attachments',state.attachments.some(a=>a.name==='follow-up.txt'));
 appendUploadedAttachment(freshOwner,{name:'fresh-late.txt',path:'/fake/fresh-late.txt'});
 check('In-flight upload follows its new session',state.attachments.some(a=>a.name==='fresh-late.txt'));
 // Multiple files selected at once stay together even if selection changes between uploads.
 const dt=new DataTransfer();dt.items.add(new File(['one'],'one.txt'));dt.items.add(new File(['two'],'two.txt'));
 $('#fileIn').files=dt.files;$('#fileIn').dispatchEvent(new Event('change'));await until(()=>uploadRequests.length);
 check('current draft waits for both uploads',$('#go').disabled&&document.querySelectorAll('.fileProgress').length===2);
 await selectConv(testConvs[1]);check('other conversation can still send',!$('#go').disabled&&!document.querySelector('.fileProgress'));uploadRequests.shift()();await until(()=>uploadRequests.length);uploadRequests.shift()();await tick();
 check('Entire upload batch stays out of another conversation',!state.attachments.some(a=>a.name==='one.txt'||a.name==='two.txt'));
 await selectConv(testConvs[0]);check('Entire upload batch returns to origin',state.attachments.some(a=>a.name==='one.txt')&&state.attachments.some(a=>a.name==='two.txt'));
 check('sending resumes when all pieces are saved',!$('#go').disabled&&!document.querySelector('.fileProgress'));
 const many=Array.from({length:17},(_,i)=>new File(['item '+i],'part-'+i+'.txt'));
 const batchUpload=uploadFiles(many);
 for(const file of many){await until(()=>uploadRequests.length);uploadRequests.shift()()}
 await batchUpload;
 check('more than ten new files join the existing draft in order',agentBody('claude','check all').attachments.slice(-many.length).every((a,i)=>a.name===many[i].name)&&state.attachments.length>many.length);
 const large=new DataTransfer();large.items.add(new File([new Uint8Array(26*1024*1024)],'large.zip'));
 $('#composer').dispatchEvent(new DragEvent('drop',{dataTransfer:large,cancelable:true}));
 await until(()=>uploadRequests.length);uploadRequests.shift()();await until(()=>uploadRequests.length);
 check('over 25 MiB starts, shows progress and blocks incomplete sends',$('#go').disabled&&document.querySelector('.fileProgress').textContent.includes('3%'));
 $('#chips .fileProgress + button').click();uploadRequests.shift()();await tick();
 check('cancel clears pending upload only',cancelledUploads.includes('large.zip')&&!$('#go').disabled&&!state.attachments.some(a=>a.name==='large.zip')&&state.attachments.some(a=>a.name==='two.txt'));
 $('#text').value='background send';draftSave();holdSend=true;const pendingSend=send(false);await tick();await selectConv(testConvs[1]);resolveSend();await pendingSend;holdSend=false;
 check('Background success preserves active conversation',state.sel.root==='nas-terminal');
 await selectConv(testConvs[0]);check('Background success clears only its sent draft',$('#text').value===''&&state.attachments.length===0);
 // A reload must retain an explicitly selected model even if it has not joined the conversation yet.
 await selectConv(null);state.convsReady=false;state.selectionEpoch=0;state.kept={sel:'model-chat',agent:'claude'};await loadConvs();
 check('Reload restores the selected cross-conversation model',state.sel.root==='model-chat'&&state.agent==='claude');
 check('Send target is visible at the input',$('#sendTarget').textContent.includes('Model Chat'));
 location.hash='#c=missing-new-chat';await tick();holdReset=false;await $('#newSess').onclick();
 check('New Chat recovers from an invalid conversation URL',state.fresh&&composerRouteReady()&&!$('#go').disabled&&location.hash==='');
 // Fresh conversation must force resume:false even if the user switches model before sending.
 setAgent('claude');const freshBody=agentBody('claude','brand new');
 check('Fresh conversation forces resume:false across model switch',freshBody.resume===false&&!freshBody.sessionId);
 for (const outcome of ['http','network','json']) {
   await selectConv(testConvs[0]);holdReset=true;resetOutcome=outcome;
   const start=$('#newChat').onclick(),beforeFail=sent.length;
   $('#text').value='first new request';state.attachments=[{path:'/fake/new',name:'new'}];draftSave();
   const waitSend=send(false);resetResolve();await Promise.all([start,waitSend]);
   check('Reset failure preserves fresh draft and blocks sending: '+outcome,state.fresh&&!state.sending&&sent.length===beforeFail&&$('#text').value==='first new request'&&state.attachments[0]?.name==='new');
   resetOutcome='ok';
   const retrySend=send(false);
   await send(false);
   check('Retry shares one pending send: '+outcome,sent.length===beforeFail&&state.sending);
   resetResolve();await retrySend;
   check('Retry starts a new session exactly once: '+outcome,sent.length===beforeFail+1&&sent.at(-1).resume===false&&!sent.at(-1).sessionId&&sent.at(-1).attachments[0]?.name==='new'&&!$('#text').value);
   holdReset=false;
 }
 // Whole-view (no conversation selected and not fresh) remains readable, but must never silently send via byFolder.
 await selectConv(null);const beforeAll=sent.length;$('#text').value='must not hijack byFolder';await send(false);
 check('Whole view blocks silent byFolder send',sent.length===beforeAll&&$('#go').disabled&&$('#sendTarget').textContent.includes('대화 미선택'));
 append([{role:'assistant',agent:'codex',session_id:'model-chat',ts:'2026-12-07T12:00:00Z',summary:'visible in whole view'}]);
 check('Whole view still renders live entries',$('#list').textContent.includes('visible in whole view'));
 // Reload waiting for kept conversation blocks send until loadConvs finishes restoring it.
 state.convsReady=false;state.kept={sel:'model-chat'};updateGoBtn();
 check('Pending reload restoration blocks send until sessions arrive',!composerRouteReady()&&$('#go').disabled);
 state.selectionEpoch=0;await loadConvs();
 check('Reload restoration completes and re-enables exact conversation',state.sel?.root==='model-chat'&&composerRouteReady()&&!$('#go').disabled);
 await tick();await tick();
 const root=state.sel.root, entry={role:'assistant',session_id:root,ts:'2026-12-07T10:00:00Z',summary:'saved'};
 window.stepFetches=[];const normalFetch=window.fetch;
 window.fetch=async(url,opts)=>{
   if(!String(url).startsWith('/api/steps?'))return normalFetch(url,opts);
   const query=new URL(url,location.href).searchParams;
   stepFetches.push([query.get('view'),query.get('session')]);
   const data=query.get('view')==='summary'?{records:[{...entry,stepCount:1,tail:'saved',jobId:'past'}]}:
     {steps:[{n:0,kind:'tool',tool:'Read',label:'read file',detail:'historic detail'}]};
   return {ok:true,json:async()=>data};
 };
 delete state.stepCache?.[root];
 const a=document.createElement('div'),b=document.createElement('div');
 a.innerHTML=b.innerHTML='<div class="body"></div>';
 $('#list').append(a,b);
 attachSteps(a,entry);attachSteps(b,{...entry,session_id:'linked-member'});
 await until(()=>a.querySelector('.steps'));
 check('Member sessions share one summary request',stepFetches.length===1&&stepFetches[0][1]===root);
 check('Collapsed history has no detail rows',!a.querySelector('.step'));
 a.querySelector('.sh').click();await until(()=>a.querySelector('.step'));
 a.querySelector('.sh').click();a.querySelector('.sh').click();
 check('An expanded historic turn fetches its detail once',stepFetches.length===2&&a.textContent.includes('historic detail'));
 const activeCard=document.createElement('div');activeCard.className='card';activeCard.innerHTML='<div class="body"></div>';$('#list').appendChild(activeCard);
 let newer=false;delete state.stepCache[root];
 window.fetch=async url=>{if(!String(url).startsWith('/api/steps?'))return normalFetch(url);
   const rec={session_id:root,ts:entry.ts,tail:'old',stepCount:1,jobId:'earlier'};
   return {ok:true,json:async()=>({records:newer?[rec,{...rec,ts:'2026-12-07T10:00:07Z',tail:'new',jobId:'later'}]:[rec]})};};
 attachSteps(activeCard,{...entry,summary:'new',ts:'2026-12-07T10:00:07Z'});
 await until(()=>activeCard.querySelector('.steps'));
 const previous=activeCard.querySelector('.steps');newer=true;refreshRecordedSteps(root,root);
 await until(()=>activeCard.querySelector('.steps')!==previous);
 check('A late exact match replaces the provisional historical record',activeCard._stepKey.includes('later'));
 const snapshot=[{n:0,kind:'tool',label:'start',state:'run'}];
 const from=(id,r)=>({jobId:id,agent:'codex',root:r,sessionId:r,startedAt:entry.ts,text:'progress',steps:snapshot,replay:true,textSoFar:'part one'});
 onEvent('job.start',from('visible-job',root));
 onEvent('job.start',from('other-job','nas-terminal'));
 onEvent('job.step',{jobId:'other-job',step:{n:0,kind:'tool',label:'completed',state:'done'}});
 onEvent('job.text',{jobId:'other-job',text:' part two',delta:true});
 check('Only active conversation materializes replay rows',$('#live-visible-job .step')&&!$('#live-other-job .step'));
 await selectConv(testConvs[1]);
 check('Switching restores the latest hidden step and text once',$('#live-other-job .step').textContent.includes('completed')&&$('#live-other-job .body').textContent.includes('part two')&&$('#live-other-job').querySelectorAll('.step').length===1);
 onEvent('job.start',{...from('other-job','nas-terminal'),steps:[],textSoFar:''});
 check('Reconnect replaces old step rows and text',!$('#live-other-job .step')&&!$('#live-other-job .body').textContent);
 onEvent('job.tool',{jobId:'visible-job',name:'offscreen tool'});
 check('Inactive tool activity is deferred',!$('#live-visible-job .tools').textContent.includes('offscreen tool'));
 await selectConv(testConvs[0]);
 check('Switching restores deferred tool activity',$('#live-visible-job .tools').textContent.includes('offscreen tool'));
 connectEvents(true);
 window.lastTestStream.handlers['jobs.snapshot']({data:JSON.stringify({active:['visible-job']})});
 check('Reconnect retires jobs completed while disconnected',!state.jobs['other-job']&&!$('#live-other-job'));
 const failed={status:'done',ok:false,agent:'codex',sessionId:root,startedAt:'2026-12-07T10:00:00.500Z'};
 state.jobs['failed-turn']=failed;const last={role:'assistant',agent:'codex',session_id:root,ts:entry.ts};
 settleLive([last,{...last,ts:'2026-12-07T10:00:01Z',role:'note'}]);settleDone();
 check('A failed turn keeps its diagnostic after a previous reply or note',state.jobs['failed-turn']===failed);
 const okJob={...failed,ok:true};
 check('Only an assistant reply from this session after start retires the successful card',!hasRecordedReply(okJob,last)&&!hasRecordedReply(okJob,{...last,role:'note',ts:'2026-12-07T10:00:01Z'})&&hasRecordedReply(okJob,{...last,ts:'2026-12-07T10:00:01Z'}));
 delete state.jobs['failed-turn'];
 const oldEntries=state.entries;
 state.entries=Array.from({length:145},(_,i)=>({agent:'codex',session_id:root,role:'user',summary:'entry '+i,ts:new Date(1700000000000+i*1000).toISOString()}));
 state.historyShown=60;state.f.text='';render();
 check('Long conversation initially displays 60 recent entries',$('#list').querySelectorAll('.card').length===60&&$('#list .earlier-history'));
 showEarlierHistory();
 check('Older entries remain available',$('#list').querySelectorAll('.card').length===120);
 state.f.text='entry 0';render();
 check('Search includes history outside the current window',$('#list').querySelectorAll('.card').length===1&&$('#list .body').textContent.includes('entry 0'));
 state.f.text='';state.entries=oldEntries;
 window.fetch=normalFetch;
 // Stable Markdown blocks must survive a stream, never a replacement snapshot.
 const note = 'Streaming '.repeat(160)+'\\r\\n\\r\\n', fence=String.fromCharCode(96).repeat(3);
 const segments = ['# Title\\n\\n', '1. step\\n    more\\n\\n', '|A|B|\\n|--|--|\\n|1|2|\\n\\n',
   '> quote\\n> next\\n\\n', fence+'js\\nlet n = 1;\\n\\n**literal**\\n'+fence+'\\n\\n',
   '**tail** <i>text</i> [x](relative)\\n\\n','done'];
 const real = document.createElement('div'),expected = document.createElement('div');
 let partial=note,stable,identical=true;
 for (const c of segments.join('')) {
   partial+=c;paintStreamBody(real,partial);expected.innerHTML=md(partial);
   stable ||= real.firstChild;
   if (real.innerHTML!==expected.innerHTML || stable!==real.firstChild) identical=false;
 }
 check('Stream reuses complete blocks, preserves fences and matches full Markdown at every character',identical);
 for (const changed of ['replaced '+note+'\\n**snapshot**', 'short answer', '', note+'\\nnext']) {
   paintStreamBody(real,changed);expected.innerHTML=md(changed);
   identical &&= real.innerHTML===expected.innerHTML;
 }
 check('Replacement and shorter answer discard old blocks',identical);
 real.replaceChildren();paintStreamBody(real,note+'\\nnext line');expected.innerHTML=md(note+'\\nnext line');
 check('An externally cleared live body recovers the entire answer',real.innerHTML===expected.innerHTML);
 check('No browser runtime errors',testErrors.length===0);
}catch(e){results.push({name:'test exception',ok:false,error:e.stack})}
const out=document.createElement('pre');out.id='routing-result';out.textContent=JSON.stringify(results);document.body.appendChild(out);
})();
</script>`;
async function main(){
 const server=http.createServer((req,res)=>{if(req.url==='/i18n.js'){res.setHeader('Content-Type','application/javascript; charset=utf-8');res.end(fs.readFileSync(path.join(path.dirname(shared),'i18n.js'),'utf8'));return}if(req.url==='/chat-ui.js'){res.setHeader('Content-Type','application/javascript; charset=utf-8');res.end(fs.readFileSync(shared,'utf8'));return}
  const asset=req.url.split('?')[0];if(/^\/[\w.-]+\.(js|css)$/.test(asset)&&fs.existsSync(path.join(path.dirname(shared),asset.slice(1)))){res.setHeader('Content-Type',(asset.endsWith('.css')?'text/css':'application/javascript')+'; charset=utf-8');res.end(fs.readFileSync(path.join(path.dirname(shared),asset.slice(1)),'utf8'));return} /* the page's other scripts and styles (side-pane.js served as HTML was a syntax error) */
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page.replace('<script>',pre+'<script>').replace('</body>',driver+'</body>'))});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'routing-test-'));
 try{
  const chrome=path.join(process.env.ProgramFiles,'Google','Chrome','Application','chrome.exe');
  const {stdout}=await promisify(execFile)(chrome,['--headless=new','--disable-background-networking','--disable-extensions','--no-first-run','--user-data-dir='+profile,'--virtual-time-budget=7000','--dump-dom','http://127.0.0.1:'+server.address().port+'/#c=model-chat'],{windowsHide:true,timeout:25000,maxBuffer:16*1024*1024});
  const m=stdout.match(/<pre id="routing-result">([\s\S]*?)<\/pre>/);if(!m)throw Error('Browser tests did not finish.');
  const results=JSON.parse(m[1].replace(/&quot;/g,'"').replace(/&gt;/g,'>').replace(/&lt;/g,'<').replace(/&amp;/g,'&'));
  for(const r of results)console.log((r.ok?'PASS ':'FAIL ')+r.name+(r.error?' '+r.error:''));
  if(results.some(r=>!r.ok))process.exitCode=1;
  console.log(results.filter(r=>r.ok).length+'/'+results.length+' passed');
 }finally{server.close();if(path.dirname(profile)===os.tmpdir()&&path.basename(profile).startsWith('routing-test-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150})}
}
main().catch(e=>{console.error(e);process.exitCode=1});
