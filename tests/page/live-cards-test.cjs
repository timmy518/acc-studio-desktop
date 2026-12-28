'use strict';
// The running and finished turn cards in the real page, in headless Chrome; every API is fake, no server or model runs.
//   1. scrolling: a reader who scrolled up (the page or a running card's step list) stays there whatever comes in, and the view
//      follows again once they are back at the bottom or press ↓
//   3. a stopped or failed turn: 「■ 중지됨」 / 「✕ 실패」, under its request in time order (inside the group of a send to several models),
//      no 「기록 대기」, the same after a reload (drawn from the turn records), old records guessed from their reason
//  3b. the same in the whole view (no conversation picked), from one request for every session it shows (/api/steps?view=ended);
//      switching conversations, deleting one, 「이전 기록 더 보기」 and a send to several models leave no card twice or behind
//   7. on a narrow list (390 px) no card element, steps unfolded, long paths and addresses included, runs past the card's right edge
// Usage: node tests/page/live-cards-test.cjs [path to a live-view.js]
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const file=process.argv[2]||path.resolve(__dirname,'..','..','src','server','live-view.js');
const web=fs.existsSync(path.join(path.dirname(file),'web','chat-ui.js'))?path.join(path.dirname(file),'web'):path.resolve(path.dirname(file),'..','..','web');
const page=require('./read-page').readPage(file);
const pre=`<script>
window.testErrors=[];window.addEventListener('error',e=>testErrors.push(e.message));
window.testConvs=[{root:'conv-a',members:['sess-a','sess-b'],agents:['claude','codex'],latest:{claude:'sess-a'},agent:'claude',name:'Cards',cwd:'C:/work',project:'work',last_ts:'2026-12-10T01:00:00Z',webchat:true}];
window.fakeEntries=[];window.fakeSteps=[];window.fakeTurns={};window.stepCalls=[];
window.EventSource=class {constructor(){this.handlers={};window.lastTestStream=this}addEventListener(name,fn){this.handlers[name]=fn}close(){}};
window.fetch=async(url,opts)=>{
 let data={};const u=String(url);
 if(u==='/api/sessions')data={sessions:testConvs};
 else if(u==='/api/meta')data={folders:[],defaultCwd:'C:/work',settings:{},sessions:{},local:true,agy:false,models:{claude:[{slug:'claude',name:'Claude'}],codex:[{slug:'codex',name:'Codex'}],claudeEfforts:[],codexLevels:[]}};
 else if(u==='/api/job?id=quoted-replay')data={id:'quoted-replay',agent:'claude',promptSource:{kind:'user'}};
 else if(u==='/api/job?id=queued-ai')data={id:'queued-ai',agent:'claude',promptSource:{kind:'delegate',agent:'codex',number:3}};
 else if(u.startsWith('/api/entries'))data={entries:fakeEntries,total:fakeEntries.length,logSize:0,now:new Date().toISOString()};
 else if(u.startsWith('/api/steps?')){const q=new URL(u,location.href).searchParams;stepCalls.push(u);
   if(q.get('view')==='turn'){const t=fakeTurns[q.get('job')];data=t?{steps:t}:{error:'none'}}
   else if(q.get('view')==='ended'){const ids=(q.get('sessions')||'').split(','),since=q.get('since')||'';data={records:fakeSteps.filter(r=>r.ok===false&&ids.includes(r.session_id)&&String(r.ts)>=since)}}
   else data={records:fakeSteps}}
 return {ok:true,status:200,json:async()=>data,text:async()=>JSON.stringify(data)};
};
</script>`;
const driver=`<script>
(async()=>{
const results=[];const check=(name,ok,info)=>results.push({name,ok:!!ok,info:ok?undefined:info});
const tick=()=>new Promise(r=>setTimeout(r,30));
const frames=async(n)=>{for(let i=0;i<(n||3);i++)await new Promise(r=>setTimeout(r,20))}; /* scroll events come with the next frame; under a virtual time budget timers stand in for frames */
const until=async(fn,what)=>{for(let i=0;i<150;i++){if(fn())return;await tick()}throw Error('Timed out waiting for '+(what||'a browser event'))};
const long=n=>Array.from({length:n},(_,i)=>'line '+i).join('\\n\\n');
/* the reader's own scrolling, as the page sees it: an input event, then the box moves */
const userScroll=async(box,top)=>{box.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:top<box.scrollTop?-100:100}));box.scrollTop=top;box.dispatchEvent(new Event('scroll'));await frames(3);await tick()};
/* headless Chrome without frames may not send the scroll event of a move: the tests send it themselves (a real one arriving too is harmless) */
const pageScroll=async(box,top)=>{box.scrollTop=top;box.dispatchEvent(new Event('scroll'));await frames(3)};
const endIntent=()=>{if(typeof scrollUser!=='undefined'){scrollUser.at=0;scrollUser.hold=false}}; /* the reader stops scrolling (no waiting out the page's grace time) */
const bottomGap=b=>b.scrollHeight-b.scrollTop-b.clientHeight;
try{
 await until(()=>state.sel&&state.sel.root==='conv-a','the conversation');
 const t0=Date.parse('2026-12-10T01:00:00Z');
 fakeEntries.length=0;
 for(let i=0;i<12;i++){fakeEntries.push({role:'user',agent:'claude',session_id:'sess-a',ts:new Date(t0+i*60000).toISOString(),summary:'question '+i});fakeEntries.push({role:'assistant',agent:'claude',session_id:'sess-a',ts:new Date(t0+i*60000+20000).toISOString(),summary:'answer '+i+'\\n\\n'+long(8)})}
 state.entries=[];state.lastTs='';state.polledOnce=false;await poll();await tick();
 const sc=$('#scroll');
 check('the seeded conversation scrolls',sc.scrollHeight>sc.clientHeight+600,[sc.scrollHeight,sc.clientHeight]);
 // ---- 1. scrolling ----
 const start=new Date(t0+13*60000).toISOString();
 onEvent('job.start',{jobId:'run1',agent:'claude',root:'conv-a',sessionId:'sess-a',startedAt:start,text:'running request'});
 for(let n=0;n<30;n++)onEvent('job.step',{jobId:'run1',step:{n,kind:'tool',tool:'Bash',label:'command '+n,detail:'echo '+n,state:'done'}});
 await frames(2);
 const rows=$('#live-run1 .steps .sl');
 check('a running card opens its step list',rows&&$('#live-run1 .steps').classList.contains('open'));
 check('the step list follows its newest step',rows.scrollHeight>rows.clientHeight&&bottomGap(rows)<=2,[rows.scrollHeight,rows.clientHeight,rows.scrollTop]);
 check('the page follows the running card',bottomGap(sc)<=2,[bottomGap(sc)]);
 await userScroll(rows,0);endIntent();
 onEvent('job.step',{jobId:'run1',step:{n:30,kind:'tool',tool:'Bash',label:'command 30',state:'run'}});
 onEvent('job.step',{jobId:'run1',step:{n:30,kind:'tool',tool:'Bash',label:'command 30',state:'done'}});
 await frames(2);
 check('a step list scrolled up stays where the reader is when steps come in',rows.scrollTop===0,[rows.scrollTop]);
 await userScroll(rows,rows.scrollHeight);endIntent();
 onEvent('job.step',{jobId:'run1',step:{n:31,kind:'tool',tool:'Read',label:'read 31',state:'done'}});
 await frames(2);
 check('back at its bottom, the step list follows again',bottomGap(rows)<=2,[bottomGap(rows)]);
 const up=Math.max(0,sc.scrollTop-700);
 await userScroll(sc,up);endIntent();
 check('scrolling the page up stops following',state.atBottom===false&&Math.abs(sc.scrollTop-up)<=1,[state.atBottom,sc.scrollTop,up]);
 for(let i=0;i<8;i++){onEvent('job.text',{jobId:'run1',text:'part '+i+'\\n\\n'+long(4),delta:true});onEvent('job.step',{jobId:'run1',step:{n:32+i,kind:'tool',tool:'Bash',label:'more '+i,state:'done'}});await frames(1)}
 onEvent('job.step',{jobId:'run1',step:{n:40,kind:'say',label:'said',detail:'said'}}); /* the answer text starts over: the list shrinks for a moment */
 onEvent('job.text',{jobId:'run1',text:'short'});
 await frames(3);
 check('text and steps coming in leave a reader who scrolled up where they are',Math.abs(sc.scrollTop-up)<=1&&state.atBottom===false,[sc.scrollTop,up]);
 await pageScroll(sc,sc.scrollHeight); /* a move the page makes itself (no wheel, touch, key or scroll bar), as when the list shrinks for a moment */
 check('a scroll the page makes itself does not turn following back on',state.atBottom===false,[state.atBottom]);
 await pageScroll(sc,up);
 onEvent('job.text',{jobId:'run1',text:'\\n\\n'+long(3),delta:true});await frames(2);
 check('and the next text leaves the reader in place',Math.abs(sc.scrollTop-up)<=1,[sc.scrollTop,up]);
 await userScroll(sc,sc.scrollHeight);endIntent();
 check('scrolling back to the bottom follows again',state.atBottom===true);
 onEvent('job.text',{jobId:'run1',text:'\\n\\n'+long(6),delta:true});await frames(2);
 check('and the newest text is in view',bottomGap(sc)<=2,[bottomGap(sc)]);
 await userScroll(sc,Math.max(0,sc.scrollTop-900));endIntent();
 const top2=sc.scrollTop;state.f.text='';render();await frames(2);
 check('a redrawn list keeps the place of a reader who scrolled up',Math.abs(sc.scrollTop-top2)<=1,[sc.scrollTop,top2]);
 $('#jump').onclick();onEvent('job.text',{jobId:'run1',text:'\\n\\n'+long(3),delta:true});await frames(2);
 check('the ↓ button follows again',state.atBottom===true&&bottomGap(sc)<=2,[state.atBottom,bottomGap(sc)]);
 // ---- 3. a stopped or failed turn stays under its request, in time order, and comes back after a reload ----
 const iso=ms=>new Date(t0+ms).toISOString();
 const recOf=(id,o)=>({session_id:'sess-a',jobId:id,agent:'claude',ok:false,stepCount:0,tail:'',ms:1000,...o});
 const order=()=>[...$('#list').querySelectorAll('.card')].map(c=>(c.classList.contains('user')?'U:':c.classList.contains('ended')?'E:':'A:')+(c.querySelector('.body')?c.querySelector('.body').textContent.trim().slice(0,24):''));
 fakeSteps.push(recOf('run1',{ts:iso(14*60000),started:start,end:'stopped',error:'사용자가 중단',request:'running request',text:'so far',tail:'so far',stepCount:41}));
 fakeTurns.run1=Array.from({length:41},(_,n)=>({n,kind:'tool',tool:'Bash',label:'command '+n,state:'done'}));
 onEvent('job.done',{jobId:'run1',agent:'claude',ok:false,end:'stopped',error:'사용자가 중단',sessionId:'sess-a',root:'conv-a',finishedAt:iso(14*60000)});
 await until(()=>$('#list [data-endjob="run1"]')&&!$('#live-run1'),'the stopped card to move into the list');
 const e1=$('#list [data-endjob="run1"]');
 check('a stopped card reads 「■ 중지됨」 in grey, not 실패',e1.querySelector('.endtag.stopped')&&e1.querySelector('.endtag').textContent==='■ 중지됨'&&!e1.textContent.includes('실패'),e1.querySelector('.meta').textContent);
 check('it keeps its reason, the text it had and its steps',e1.textContent.includes('사용자가 중단')&&e1.querySelector('.body').textContent.includes('so far')&&e1.querySelector('.steps .ttl').textContent.includes('41'),e1.textContent.slice(0,200));
 check('it sits right under its request',e1.previousElementSibling&&e1.previousElementSibling.classList.contains('user')&&e1.previousElementSibling.textContent.includes('running request'),order());
 check('nothing of it is left at the bottom, and no 「기록 대기」',!$('#live').querySelector('.card:not(.off)')&&!$('#scroll').textContent.includes('기록 대기'),$('#live').innerHTML.slice(0,200));
 fakeEntries.push({role:'user',agent:'claude',session_id:'sess-a',ts:iso(15*60000),summary:'next question'},{role:'assistant',agent:'claude',session_id:'sess-a',ts:iso(15*60000+20000),summary:'next answer'});
 await poll();await tick();
 let o=order();
 check('later turns come after it, not under it',o.indexOf('E:so far')>=0&&o.indexOf('E:so far')<o.indexOf('U:next question')&&o.indexOf('U:next question')<o.indexOf('A:next answer'),o.slice(-5));
 // a send to two models: Codex fails while Claude still works, then Claude answers
 onEvent('job.start',{jobId:'g1',agent:'claude',group:'grp',root:'conv-a',sessionId:'sess-a',startedAt:iso(16*60000),text:'group request'});
 onEvent('job.start',{jobId:'g2',agent:'codex',group:'grp',root:'conv-a',sessionId:'sess-b',startedAt:iso(16*60000),text:'group request'});
 fakeSteps.push(recOf('g2',{session_id:'sess-b',agent:'codex',ts:iso(16*60000+5000),started:iso(16*60000),end:'error',error:'종료 코드 1. boom',request:'group request',text:''}));
 onEvent('job.done',{jobId:'g2',agent:'codex',ok:false,end:'error',error:'종료 코드 1. boom',sessionId:'sess-b',root:'conv-a',finishedAt:iso(16*60000+5000)});
 await tick();await tick();await tick();
 check('a failed card reads 「✕ 실패」 in red',$('#live-g2 .endtag.failed')&&$('#live-g2 .endtag').textContent==='✕ 실패'&&!$('#live-g2').textContent.includes('중지됨'),$('#live-g2')&&$('#live-g2 .meta').textContent);
 check('while the other model of the same send still works, it waits beside it',$('#live-g2')&&!$('#list [data-endjob="g2"]'));
 fakeEntries.push({role:'user',agent:'claude',session_id:'sess-a',ts:iso(16*60000+1000),summary:'group request'},{role:'assistant',agent:'claude',session_id:'sess-a',ts:iso(16*60000+30000),summary:'group answer'});
 onEvent('job.done',{jobId:'g1',agent:'claude',ok:true,end:'ok',sessionId:'sess-a',root:'conv-a',finishedAt:iso(16*60000+30000),finalText:'group answer'});
 await poll();await until(()=>$('#list [data-endjob="g2"]')&&!$('#live-g2')&&!$('#live-g1'),'the group to settle');
 const g=$('#list [data-endjob="g2"]').closest('.cmp');
 check('the failed answer joins the other answers of the same request',g&&g.querySelectorAll(':scope > .card').length===2&&g.previousElementSibling.classList.contains('user')&&g.previousElementSibling.textContent.includes('Codex'),order().slice(-4));
 check('the request shows once',[...$('#list').querySelectorAll('.card.user')].filter(c=>c.textContent.includes('group request')).length===1,order());
 // the stopped request's own record arrives later (with the next finished turn): it folds into the card that is there
 fakeEntries.push({role:'user',agent:'claude',session_id:'sess-a',ts:new Date(Date.parse(start)+800).toISOString(),summary:'running request'});
 await poll();await tick();
 check('a late record of the stopped request does not add a second request card',[...$('#list').querySelectorAll('.card.user')].filter(c=>c.textContent.includes('running request')).length===1,order());
 // a reload: nothing live is left, the list is drawn from the records again
 const before=order();
 for(const id of Object.keys(state.jobs))delete state.jobs[id];$('#live').innerHTML='';state.stepCache={};state.entries=[];state.lastTs='';state.polledOnce=false;await poll();
 await until(()=>$('#list [data-endjob="run1"]')&&$('#list [data-endjob="g2"]'),'the cards after a reload');
 const after=order();
 check('after a reload the same cards are back in the same places',JSON.stringify(after)===JSON.stringify(before),[before.slice(-9),after.slice(-9)]);
 check('with the same marks',$('#list [data-endjob="run1"] .endtag.stopped')&&$('#list [data-endjob="g2"] .endtag.failed')&&$('#list [data-endjob="g2"]').closest('.cmp'));
 // records from before the server named the end: guessed from the reason
 fakeSteps.push(recOf('old1',{ts:iso(17*60000),started:iso(17*60000-3000),error:'Stopped by the user',request:'old stop'}),recOf('old2',{ts:iso(18*60000),started:iso(18*60000-3000),error:'boom',request:'old fail'}),recOf('old3',{ts:iso(19*60000),started:iso(19*60000-3000),error:'',request:''}));
 state.stepCache={};render();await until(()=>$('#list [data-endjob="old3"]'),'the old records');
 check('an old record whose reason says stopped reads 중지됨',$('#list [data-endjob="old1"] .endtag.stopped'));
 check('an old record with another reason reads 실패',$('#list [data-endjob="old2"] .endtag.failed'));
 check('an old record with nothing kept reads 실패 and still has its place',$('#list [data-endjob="old3"] .endtag.failed')&&order().indexOf('E:')>=0);
 await selectConv(null);await until(()=>$('#list [data-endjob="run1"]')&&$('#list [data-endjob="old3"]'),'the cards in the whole view');await tick();
 check('leaving the conversation: the whole view has each of its cards once and nothing of it at the bottom',['run1','g2','old1','old2','old3'].every(id=>$('#list').querySelectorAll('[data-endjob="'+id+'"]').length===1)&&!$('#live').querySelector('.card:not(.off)'),order().slice(-8));
 await selectConv(testConvs[0]);await until(()=>$('#list [data-endjob="run1"]'),'the cards on coming back');
 // ---- 7. nothing runs out of a card on a narrow screen (the list made 390 px wide; the media queries are checked with a real phone width elsewhere) ----
 const lp='C:\\\\Users\\\\USER\\\\Desktop\\\\'+'a-very-long-folder-name-without-any-spaces-'.repeat(3)+'\\\\file.js',url='https://example.com/'+'path/segment-without-breaks-'.repeat(6);
 const tools=['Bash','Read','Grep','Edit','WebFetch','Skill','mcp__srv__tool','Task'];
 onEvent('job.start',{jobId:'w1',agent:'codex',root:'conv-a',sessionId:'sess-b',startedAt:iso(20*60000),text:'narrow '+lp,model:'gpt-'+'x'.repeat(40)});
 tools.forEach((tool,n)=>onEvent('job.step',{jobId:'w1',step:{n,kind:'tool',tool,label:tool+' '+lp,detail:(n%2?url:lp)+' '+lp,state:n===3?'fail':'done'}}));
 onEvent('job.step',{jobId:'w1',step:{n:8,kind:'think',label:'thinking about '+url,detail:'thought '+url}});
 onEvent('job.text',{jobId:'w1',text:'see '+lp+' and '+url+'\\n\\n\`'+lp+'\`'});
 fakeSteps.push(recOf('w2',{ts:iso(21*60000),started:iso(21*60000-4000),end:'error',error:'종료 코드 1. '+lp+' '+url,request:'narrow fail '+url,text:'partial '+url,tail:'x',stepCount:3}));
 fakeTurns.w2=[{n:0,kind:'tool',tool:'Bash',label:'Bash '+lp,detail:url,state:'fail'},{n:1,kind:'tool',tool:'Read',label:'Read '+url,detail:lp,state:'done'},{n:2,kind:'say',label:'said',detail:'said '+url}];
 state.stepCache={};drawEnded();await until(()=>$('#list [data-endjob="w2"]'),'the failed card');
 const w2=$('#list [data-endjob="w2"]');w2.querySelector('.steps .sh').click();await until(()=>w2.querySelector('.step'),'its steps');
 const w1=$('#live-w1');for(const r of [...w1.querySelectorAll('.step'),...w2.querySelectorAll('.step')])r.classList.add('more');
 const clipped=(el,top)=>{for(let p=el.parentElement;p&&p!==top;p=p.parentElement){if(getComputedStyle(p).overflowX!=='visible')return true}return false};
 const sticking=c=>{const right=c.getBoundingClientRect().right+0.5;return [...c.querySelectorAll('*')].filter(el=>el.getClientRects().length&&!clipped(el,c)&&el.getBoundingClientRect().right>right).map(el=>(el.className||el.tagName)+':'+Math.round(el.getBoundingClientRect().right-right))};
 const scroller=$('#scroll'),oldCss=scroller.style.cssText;scroller.style.cssText+=';width:390px;max-width:390px;flex:none';await frames(3);
 const narrow={scroll:[scroller.scrollWidth,scroller.clientWidth],run:sticking(w1),failed:sticking(w2),stopped:sticking($('#list [data-endjob="run1"]')),request:sticking($('#list [data-endreq="w2"]')||w2)};
 check('at 390 px the list does not scroll sideways',narrow.scroll[0]<=narrow.scroll[1],narrow);
 check('nothing in a running card, opened and with every step unfolded, runs past its right edge',!narrow.run.length,narrow.run.slice(0,6));
 check('nor in a failed or stopped card and its request',!narrow.failed.length&&!narrow.stopped.length&&!narrow.request.length,[narrow.failed.slice(0,4),narrow.stopped.slice(0,4),narrow.request.slice(0,4)]);
 check('the step-list title wraps instead of running on',w1.querySelector('.steps .ttl').getClientRects().length>=1&&w1.querySelector('.steps .ttl').getBoundingClientRect().height>20,w1.querySelector('.steps .ttl').getBoundingClientRect().height);
 // A replay can contain thousands of steps. Jump backwards while new events arrive, then return to the last page.
 {
  const call=n=>({n,kind:'tool',tool:'Read',id:'p'+n,label:'row '+n,state:'done'});
  const replay=Array.from({length:502},(_,n)=>call(n));
  onEvent('job.start',{jobId:'pages',agent:'claude',root:'conv-a',sessionId:'sess-a',startedAt:iso(21*60000),text:'pages',replay:true,steps:replay});
  await frames(2);
  const card=$('#live-pages'),rows=card.querySelector('.steps'),bar=rows.querySelector('.step-pages'),ranges=bar.querySelector('select');
  check('a live replay follows the last page past 500',ranges.value==='500'&&ranges.options.length===6&&rows.querySelectorAll('.step').length===2&&rows.querySelector('[data-n="500"]'));
  check('the range picker fits a narrow card',!sticking(card).length&&scroller.scrollWidth<=scroller.clientWidth,sticking(card));
  ranges.value='0';ranges.dispatchEvent(new Event('change'));
  onEvent('job.step',{jobId:'pages',step:call(502)});
  onEvent('job.step',{jobId:'pages',step:{...call(501),state:'fail'}});
  check('new events do not move a reader or paint rows from another page',ranges.value==='0'&&rows.querySelectorAll('.step').length===100&&!rows.querySelector('[data-n="502"]')&&rows.querySelector('[data-n="0"]'));
  check('an off-page failure changes the totals once',factsOf(state.jobs.pages.steps).fails===1&&rows.querySelector('.ttl').textContent.includes('1'));
  bar.querySelectorAll('button')[1].click();
  check('next covers 101 through 200',ranges.value==='100'&&rows.querySelector('[data-n="100"]')&&rows.querySelector('[data-n="199"]'));
  bar.querySelector('button').click();
  check('previous returns to the first range',ranges.value==='0'&&bar.querySelector('button').disabled);
  bar.querySelector('button:last-of-type').click();
  check('jumping to the end shows the updated status and last row',ranges.value==='500'&&rows.querySelector('[data-n="501"].fail')&&rows.querySelector('[data-n="502"]')&&ranges.selectedOptions[0].textContent==='501–503');
  for(let n=503;n<=600;n++)onEvent('job.step',{jobId:'pages',step:call(n)});
  check('following resumes across the next boundary',ranges.value==='600'&&rows.querySelectorAll('.step').length===1&&rows.querySelector('[data-n="600"]'));
  retireLiveCard('pages',state.jobs.pages);
  const nested=stepsBox(),family=Array.from({length:103},(_,n)=>n?{...call(n),parent:'p0'}:{...call(n),tool:'Agent'});
  replaceStepRows(nested,family);
  nested.querySelector('.step-pages button:last-of-type').click();
  check('the next page repeats the parent once and reveals its children',nested.querySelector('.sg.open .step.agent[data-n="0"]')&&nested.querySelectorAll('.sg.open .sgl .step').length===3&&nested.querySelector('.sgl [data-n="102"]'));
  replaceStepRows(nested,[call(0)]);
  check('a short replacement hides navigation and resets the offset',nested.querySelector('.step-pages').hidden&&nested.querySelectorAll('.step').length===1&&nested._start===0);
 }
 scroller.style.cssText=oldCss;
 // ---- 3c. 「이전 기록 더 보기」 in a long conversation: a turn above the shown part waits for it, then comes once ----
 retireLiveCard('w1',state.jobs.w1);
 state.historyShown=3;render();await until(()=>$('#list .earlier-history'),'the earlier-history button');await tick();await tick();
 check('a stopped turn above the shown part of a long conversation is not drawn yet',!$('#list [data-endjob="run1"]'),order().slice(0,4));
 showEarlierHistory();await until(()=>$('#list [data-endjob="run1"]'),'the stopped card after 「이전 기록 더 보기」');await tick();
 check('after 「이전 기록 더 보기」 it is there once, under its request',$('#list').querySelectorAll('[data-endjob="run1"]').length===1&&$('#list [data-endjob="run1"]').previousElementSibling.classList.contains('user'),order());
 // ---- 3b. the whole view (no conversation picked) ----
 testConvs.push({root:'conv-b',members:['sess-c'],agents:['claude'],latest:{claude:'sess-c'},agent:'claude',name:'Other',cwd:'C:/other',project:'other',last_ts:iso(25*60000),webchat:true});
 await loadConvs();
 fakeEntries.push({role:'user',agent:'claude',session_id:'sess-c',ts:iso(22*60000),summary:'other question',project:'other'},{role:'assistant',agent:'claude',session_id:'sess-c',ts:iso(22*60000+20000),summary:'other answer',project:'other'});
 await selectConv(null);await poll();await tick();
 check('the whole view shows both conversations',$('#list').textContent.includes('other answer')&&$('#list').textContent.includes('next answer'),order().slice(-4));
 onEvent('job.start',{jobId:'x1',agent:'claude',root:'conv-b',sessionId:'sess-c',startedAt:iso(23*60000),text:'whole view request'});
 onEvent('job.text',{jobId:'x1',text:'x1 so far'});await tick();
 check('whole view: a running card shows at the bottom',$('#live-x1')&&!$('#live-x1').classList.contains('off'));
 fakeSteps.push(recOf('x1',{session_id:'sess-c',ts:iso(23*60000+9000),started:iso(23*60000),end:'stopped',error:'사용자가 중단',request:'whole view request',text:'x1 so far',tail:'x1 so far'}));
 onEvent('job.done',{jobId:'x1',agent:'claude',ok:false,end:'stopped',error:'사용자가 중단',sessionId:'sess-c',root:'conv-b',finishedAt:iso(23*60000+9000)});
 await until(()=>$('#list [data-endjob="x1"]')&&!$('#live-x1'),'the stopped card to move into the whole view');
 const x1=$('#list [data-endjob="x1"]');
 check('whole view: a stopped card reads 「■ 중지됨」 and sits right under its request',x1.querySelector('.endtag.stopped')&&x1.previousElementSibling&&x1.previousElementSibling.classList.contains('user')&&x1.previousElementSibling.textContent.includes('whole view request'),order().slice(-6));
 check('whole view: it names its project like the other cards',x1.querySelector('.meta .ctx')&&x1.querySelector('.meta .ctx').textContent.includes('other'),x1.querySelector('.meta').textContent);
 check('whole view: nothing of it is left at the bottom',!$('#live').querySelector('.card:not(.off)')&&!$('#scroll').textContent.includes('기록 대기'),$('#live').innerHTML.slice(0,200));
 onEvent('job.start',{jobId:'x2',agent:'claude',root:'conv-a',sessionId:'sess-a',startedAt:iso(24*60000),text:'whole view failing'});
 fakeSteps.push(recOf('x2',{ts:iso(24*60000+4000),started:iso(24*60000),end:'error',error:'종료 코드 1. whole boom',request:'whole view failing',text:''}));
 onEvent('job.done',{jobId:'x2',agent:'claude',ok:false,end:'error',error:'종료 코드 1. whole boom',sessionId:'sess-a',root:'conv-a',finishedAt:iso(24*60000+4000)});
 await until(()=>$('#list [data-endjob="x2"]')&&!$('#live-x2'),'the failed card to move into the whole view');
 const x2=$('#list [data-endjob="x2"]');
 check('whole view: a failed card of another conversation reads 「✕ 실패」 under its request',x2.querySelector('.endtag.failed')&&x2.previousElementSibling.classList.contains('user')&&x2.previousElementSibling.textContent.includes('whole view failing'),order().slice(-6));
 fakeEntries.push({role:'user',agent:'claude',session_id:'sess-c',ts:iso(25*60000),summary:'later question',project:'other'},{role:'assistant',agent:'claude',session_id:'sess-c',ts:iso(25*60000+20000),summary:'later answer',project:'other'});
 await poll();await tick();
 o=order();
 check('whole view: later turns come after them',o.indexOf('E:x1 so far')>=0&&o.indexOf('E:x1 so far')<o.indexOf('U:later question')&&o.indexOf('U:whole view failing')<o.indexOf('U:later question'),o.slice(-8));
 // a send to two models in the whole view: Codex fails, Claude answers
 onEvent('job.start',{jobId:'g3',agent:'claude',group:'grp2',root:'conv-a',sessionId:'sess-a',startedAt:iso(26*60000),text:'group two'});
 onEvent('job.start',{jobId:'g4',agent:'codex',group:'grp2',root:'conv-a',sessionId:'sess-b',startedAt:iso(26*60000),text:'group two'});
 fakeSteps.push(recOf('g4',{session_id:'sess-b',agent:'codex',ts:iso(26*60000+5000),started:iso(26*60000),end:'error',error:'종료 코드 1. boom two',request:'group two',text:''}));
 onEvent('job.done',{jobId:'g4',agent:'codex',ok:false,end:'error',error:'종료 코드 1. boom two',sessionId:'sess-b',root:'conv-a',finishedAt:iso(26*60000+5000)});
 await tick();await tick();
 check('whole view: while the other model of the send works, the failed one waits beside it',$('#live-g4')&&!$('#list [data-endjob="g4"]'));
 fakeEntries.push({role:'user',agent:'claude',session_id:'sess-a',ts:iso(26*60000+1000),summary:'group two'},{role:'assistant',agent:'claude',session_id:'sess-a',ts:iso(26*60000+30000),summary:'group two answer'});
 onEvent('job.done',{jobId:'g3',agent:'claude',ok:true,end:'ok',sessionId:'sess-a',root:'conv-a',finishedAt:iso(26*60000+30000),finalText:'group two answer'});
 await poll();await until(()=>$('#list [data-endjob="g4"]')&&!$('#live-g4')&&!$('#live-g3'),'the whole-view group to settle');
 const g2=$('#list [data-endjob="g4"]').closest('.cmp');
 check('whole view: the failed answer joins the other answer of the same request',g2&&g2.querySelectorAll(':scope > .card').length===2&&g2.previousElementSibling.classList.contains('user'),order().slice(-4));
 check('whole view: the request shows once',[...$('#list').querySelectorAll('.card.user')].filter(c=>c.textContent.includes('group two')).length===1,order().slice(-6));
 // a reload in the whole view
 const wBefore=order();
 for(const id of Object.keys(state.jobs))delete state.jobs[id];$('#live').innerHTML='';state.stepCache={};state.endedAll=null;state.entries=[];state.lastTs='';state.polledOnce=false;stepCalls.length=0;await poll();
 await until(()=>$('#list [data-endjob="x1"]')&&$('#list [data-endjob="x2"]')&&$('#list [data-endjob="g4"]'),'the whole-view cards after a reload');await tick();
 const wAfter=order();
 check('whole view: after a reload the same cards are back in the same places',JSON.stringify(wAfter)===JSON.stringify(wBefore),[wBefore.slice(-10),wAfter.slice(-10)]);
 check('whole view: with the same marks',$('#list [data-endjob="x1"] .endtag.stopped')&&$('#list [data-endjob="x2"] .endtag.failed')&&$('#list [data-endjob="g4"]').closest('.cmp'));
 check('whole view: the turn records come in one request, none per conversation',stepCalls.filter(u=>u.includes('view=ended')).length===1&&!stepCalls.some(u=>u.includes('session=')),stepCalls);
 // switching to a conversation and back
 await selectConv(testConvs[0]);await until(()=>$('#list [data-endjob="x2"]'),'conversation A');await tick();
 check('in conversation A only its own stopped and failed turns, each once',!$('#list [data-endjob="x1"]')&&$('#list').querySelectorAll('[data-endjob="x2"]').length===1&&$('#list').querySelectorAll('[data-endjob="g4"]').length===1&&!$('#live').querySelector('.card:not(.off)'));
 await selectConv(null);await until(()=>$('#list [data-endjob="x1"]')&&$('#list [data-endjob="x2"]'),'back in the whole view');await tick();
 check('back in the whole view every card is there once',['x1','x2','g4','run1'].every(id=>$('#list').querySelectorAll('[data-endjob="'+id+'"]').length===1)&&JSON.stringify(order())===JSON.stringify(wAfter),order().slice(-10));
 // deleting conversation B in the whole view takes its cards along
 dropConv('conv-b',['sess-c']);await tick();await tick();await tick();
 check('deleting a conversation removes its stopped card and request from the whole view',!$('#list [data-endjob="x1"]')&&!$('#list').textContent.includes('whole view request')&&$('#list [data-endjob="x2"]'),order().slice(-8));
 // a new conversation whose only turn was stopped at once: no record in the log, still its request and card after a reload
 testConvs.push({root:'sess-q',members:['sess-q'],agents:['claude'],latest:{claude:'sess-q'},agent:'claude',name:'quiet first request',cwd:'C:/work',project:'work',last_ts:iso(30*60000),count:0,webchat:true});
 await loadConvs();
 fakeSteps.push(recOf('q1',{session_id:'sess-q',ts:iso(30*60000+5000),started:iso(30*60000),end:'stopped',error:'Stopped by the user',request:'quiet first request',text:''})); /* ended while the server spoke English */
 for(const id of Object.keys(state.jobs))delete state.jobs[id];$('#live').innerHTML='';state.stepCache={};state.endedAll=null;state.endedSids=null;state.entries=[];state.lastTs='';state.polledOnce=false;await poll();
 await until(()=>$('#list [data-endjob="q1"]'),'the stopped first turn of a conversation with no record, in the whole view');await tick();
 const q1=$('#list [data-endjob="q1"]');
 check('whole view: a conversation whose only turn was stopped at once shows its request and 「■ 중지됨」 after a reload',q1.querySelector('.endtag.stopped')&&q1.previousElementSibling&&q1.previousElementSibling.textContent.includes('quiet first request'),order().slice(-4));
 check('whole view: they name the conversation\\'s project, not 「?」',(q1.querySelector('.meta .ctx')||{}).textContent==='⌂ work'&&!q1.previousElementSibling.querySelector('.meta').textContent.includes('⌂ ?'),[q1.querySelector('.meta').textContent,q1.previousElementSibling.querySelector('.meta').textContent]);
 await selectConv(testConvs.find(c=>c.root==='sess-q'));await until(()=>$('#list [data-endjob="q1"]'),'the stopped first turn in its conversation');await tick();
 check('the reason of a stop is drawn in the page\\'s language, whatever language the server wrote it in',($('#list [data-endjob="q1"] .endwhy')||{}).textContent==='사용자가 중단',($('#list [data-endjob="q1"] .endwhy')||{}).textContent);
 check('and in its own conversation',$('#list').querySelectorAll('[data-endjob="q1"]').length===1&&$('#list').querySelectorAll('.card.user').length===1,{order:order(),ended:$('#list').querySelectorAll('[data-endjob="q1"]').length,users:[...$('#list').querySelectorAll('.card.user')].map(c=>c.className+' '+c.textContent.slice(0,40))});
 // Authorship is server metadata, including when a user quotes an AI's task verbatim.
 const collision='[위임] 똑같은 작업 문구', tagOf=el=>el?.querySelector('.who')?.textContent;
 const sources=[
   {jobId:'auth-user',agent:'claude',promptSource:{kind:'user'}},
   {jobId:'auth-ai',agent:'codex',promptSource:{kind:'delegate',agent:'claude',number:2}}
 ];
 for(const j of sources)onEvent('job.start',{...j,root:'sess-q',sessionId:'sess-q',startedAt:iso(32*60000),text:collision,group:'auth-pair'});
 const first=$('#liveu-auth-user'), second=$('#liveu-auth-ai');
 check('live: a human quote and an AI assignment are separate even with matching text, time and group',
   tagOf(first)==='사용자 → Claude'&&first.dataset.origin==='user'&&tagOf(second)==='AI 위임 · Claude #2 → Codex'&&second.dataset.origin==='delegate',
   [tagOf(first),tagOf(second)]);
 onEvent('job.start',{jobId:'old-assign',root:'sess-q',agent:'claude',sessionId:'sess-q',startedAt:iso(33*60000),
   text:'[위임 작업 · Codex(GPT)가 맡김] 지난 요청\\n<<<HANDOFF_CONTEXT_END>>>\\n[위임] 자료 확인'});
 check('live: old long assignment headers cannot become a user card',tagOf($('#liveu-old-assign'))==='AI 위임 → Claude',tagOf($('#liveu-old-assign')));
 const oldAI=$('#liveu-old-assign');
 check('one recipient: use the standard card and distinguish the sender in text',
   getComputedStyle(first).borderLeftStyle==='solid'&&getComputedStyle(oldAI).borderLeftStyle==='solid'&&
   getComputedStyle(oldAI.querySelector('.who')).borderTopStyle==='none'&&tagOf(first)!==tagOf(oldAI)&&getComputedStyle(first.querySelector('.who')).borderTopStyle==='none');
 const older={agent:'claude',root:'sess-q',sessionId:'sess-q',text:collision,startedAt:iso(35*60000)};
 onEvent('job.start',{...older,jobId:'quoted-replay',replay:true});
 onEvent('job.queued',{...older,jobId:'queued-ai',position:1,worker:{number:3}});
 onEvent('job.queued',{...older,jobId:'late-ai',position:2,worker:{number:4}});
 onEvent('job.start',{...older,jobId:'late-ai',worker:{number:4},promptSource:{kind:'delegate',agent:'codex',number:4}});
 await tick();
 const quoted=$('#liveu-quoted-replay'), queuedAI=$('#liveu-queued-ai'), lateAI=$('#liveu-late-ai');
 check('legacy stream: a quoted assignment on replay uses the server record and the direct user grouping key',
   tagOf(quoted)==='사용자 → Claude'&&quoted.dataset.origin==='user'&&quoted.dataset.tkey===first.dataset.tkey,tagOf(quoted));
 check('legacy stream: the queued worker shows the exact assigning AI from its job record',
   tagOf(queuedAI)==='AI 위임 · Codex #3 → Claude'&&queuedAI.dataset.origin==='delegate',tagOf(queuedAI));
 check('queue to running: late sender identity updates the original card, no duplicate',
   tagOf(lateAI)==='AI 위임 · Codex #4 → Claude'&&document.querySelectorAll('#liveu-late-ai').length===1,tagOf(lateAI));

 for(const id of Object.keys(state.jobs))delete state.jobs[id];$('#live').innerHTML='';
 fakeEntries.length=0;
 for(const [n,j] of sources.entries())fakeEntries.push({role:'user',agent:j.agent,session_id:'sess-q',ts:iso(32*60000+n),summary:collision,promptSource:j.promptSource});
 fakeEntries.push({role:'user',agent:'claude',session_id:'sess-q',ts:iso(33*60000),summary:'[위임] 자료 확인'},
   {role:'user',agent:'claude',session_id:'sess-q',ts:iso(34*60000),summary:'[사용자 지시 전달 · 테스트] 과거 AI 메시지'});
 state.entries=[];state.lastTs='';state.polledOnce=false;await poll();await tick();
 const origins=[...$('#list').querySelectorAll('.card.user,.send-row')].map(tagOf);
 check('reload: conflicting original senders remain distinct, legacy AI messages stay AI-labelled',
   ['사용자 → Claude','AI 위임 · Claude #2 → Codex','AI 위임 → Claude','AI 메시지 → Claude'].every(label=>origins.includes(label)),origins);
 check('legacy AI messages use a Send row even without a number',
   [...$('#list').querySelectorAll('.send-row')].some(c=>tagOf(c)==='AI 메시지 → Claude'),origins);
 const longMessage='긴 본문\\n'.repeat(110)+'마지막 <img>';
 const compact=sendRow({role:'user',agent:'codex',summary:longMessage,promptSource:{kind:'peer',channel:'question',number:1001}});
 const expand=compact.querySelector('.send-expand');
 check('long AI messages start compact',expand&&compact.textContent.length<220&&compact._raw===longMessage,compact.textContent);
 expand?.click();
 check('the full original body is readable on demand',compact.querySelector('.send-text').textContent===longMessage&&!compact.querySelector('img'),compact.textContent);
 expand?.click();
 check('the same row collapses again',expand?.getAttribute('aria-expanded')==='false'&&compact.textContent.length<220,compact.textContent);
 const original='공개설정 유지하라고 지휘모델한테 전해';
 const frame="[지휘 모델의 추가 지시 #1247 · '대화'의 Codex(GPT)] 범위를 유지해 주세요.\\n│ 확인만 해 주세요.\\n(현재 맡은 작업의 범위와 권한 안에서 반영하고 reply(id=1247)로 수신 여부를 짧게 답하라. 사용자의 지시가 우선한다.)";
 const add=(n,summary,promptSource,extra={})=>fakeEntries.push({role:'user',agent:'codex',session_id:'sess-q',
   ts:iso(36*60000+n),summary,promptSource,...extra});
 add(0,frame,{kind:'peer'});
 add(1,frame,{kind:'user'});
 add(2,original,{kind:'peer',agent:'claude',channel:'instruction',number:99},{inboxJob:'same'});
 add(2,original,{kind:'user'});
 add(2,original,{kind:'peer',agent:'claude',channel:'question',number:100},{inboxJob:'same'});
 add(3,'두 번째 테스트',{kind:'peer',agent:'codex',channel:'guidance',number:101,recipientWorker:2},{inboxJob:'worker'});
 add(4,'<img src=x>\\nreply',{kind:'peer',agent:'claude',senderWorker:4,channel:'answer',number:102},{inboxJob:'worker'});
 const oldNote="[알림 · '다른 창'의 Codex(GPT)] 기록 확인";
 const oldFrame=oldNote+'\\n(참고만 하고 하던 일을 이어서 하라. 이 메시지에는 답하지 않는다.)';
 add(5,oldNote,undefined,{role:'note'});
 add(6,oldFrame,{kind:'peer'});
 add(7,oldFrame,{kind:'user'});
 add(8,'사용자 알림',undefined,{role:'note'});
 add(9,'기록만 남김',{kind:'peer',agent:'claude',channel:'note'},{role:'note'});
 await poll();await tick();
 function verifyInbox(where){
   const cards=[...$('#list').querySelectorAll('.card.user,.send-row')];
   const old=cards.find(c=>tagOf(c)==='Codex · 추가 지시 #1247 → Codex');
   const carried=cards.find(c=>tagOf(c)==='Claude · 사용자 지시 전달 #99 → Codex');
   const own=cards.find(c=>tagOf(c)==='사용자 → Codex'&&c._raw===frame);
   check(where+': legacy guidance shows only text and sender, direct quote untouched',old?._raw==='범위를 유지해 주세요.\\n확인만 해 주세요.'&&
     !old.textContent.includes('reply(')&&!!own,cards.map(tagOf));
   check(where+': relayed instruction stays separate from question and user with same body and time',
     carried?.dataset.origin==='peer'&&carried._raw===original&&cards.filter(c=>c._raw===original).length===3&&
     cards.some(c=>tagOf(c)==='Claude · 질문 #100 → Codex')&&cards.some(c=>tagOf(c)==='사용자 → Codex'&&c._raw===original),cards.map(tagOf));
   const rows=cards.filter(c=>c.matches('.send-row'));
   check(where+': small Send rows show both workers and literal message text',
     rows.includes(carried)&&rows.includes(old)&&rows.some(c=>tagOf(c)==='Codex · 추가 지시 #101 → Codex #2')&&
     rows.some(c=>tagOf(c)==='Claude #4 · 답변 #102 → Codex'&&c.querySelector('.send-text').textContent==='<img src=x>\\nreply'&&!c.querySelector('img'))&&
     rows.every(c=>!c.matches('.card')&&c.querySelector('.send-tag').textContent==='Send')&&
     parseFloat(getComputedStyle(carried).fontSize)<parseFloat(getComputedStyle(own.querySelector('.body')).fontSize),rows.map(tagOf));
   check(where+': old note pair appears once, preserving direct quotes, real notices and chat-only notes',
     rows.filter(c=>c._raw==='기록 확인').length===1&&rows.some(c=>tagOf(c)==='Codex · AI 메모 → Codex')&&
     rows.some(c=>tagOf(c)==='Claude · AI 메모 → quiet first request'&&c._raw==='기록만 남김')&&
     cards.some(c=>c.matches('.user')&&c._raw===oldFrame)&&
     document.querySelectorAll('#list .card.note').length===1&&$('#list .card.note').textContent.includes('사용자 알림'),cards.map(tagOf));
 }
 verifyInbox('poll');
 state.entries=[];state.lastTs='';state.polledOnce=false;await poll();await tick();
 verifyInbox('reload');
 // Arrival order can differ from display order. While a CLI is running, its
 // opening request lives in #live. The Send row belongs to its live tools.
 const midId='mid-turn', midTime=iso(38*60000);
 onEvent('job.start',{jobId:midId,agent:'codex',root:'sess-q',sessionId:'sess-q',startedAt:midTime,
   promptSource:{kind:'user'},text:'initial request'});
 onEvent('job.note',{jobId:midId,note:'사용자 지시 #112 받음 · Claude: relay during work'});
 onEvent('job.note',{jobId:midId,note:'질문 #110 받음 · Claude: older question'});
 onEvent('job.note',{jobId:midId,note:'전달 실패 #112'});
 add(121000,'relay during work',{kind:'peer',agent:'claude',channel:'instruction',number:112},{inboxJob:midId});
 add(121001,'live note',{kind:'peer',agent:'claude',channel:'note',number:113},{inboxJob:midId});
 await poll();await tick();
 const middle=()=>[...document.querySelectorAll('.card,.send-row')].filter(c=>c._raw==='relay during work');
 const precedesCard=(a,b)=>!!a&&!!b&&!!(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
 function activeOrder(where) {
   const sender=document.getElementById('liveu-'+midId), live=document.getElementById('live-'+midId);
   const messages=middle();
   check(where+': one relay and one note under the active turn',messages.length===1&&precedesCard(sender,messages[0])&&
     live.querySelector('.tools').contains(messages[0])&&messages[0].dataset.origin==='peer'&&
     tagOf(live.querySelector('.send-row[data-channel="note"]'))==='Claude · AI 메모 #113 → Codex',messages.map(tagOf));
 }
 activeOrder('live');
 onEvent('job.note',{jobId:midId,note:'User instruction #112 received · Claude: relay during work'});
 const activity=document.getElementById('live-'+midId).querySelector('.tools').textContent;
 check('older hosts: remove only a matching receipt, in either delivery order',
   activity.split('relay during work').length===2&&activity.includes('older question')&&activity.includes('전달 실패 #112'),activity);
 render();liveFilter();activeOrder('live after render');
 // An assistant record arrives while the saved original has an earlier ts.
 const lateUser={role:'user',agent:'codex',session_id:'sess-q',ts:iso(38*60000+100),summary:'initial request',promptSource:{kind:'user'}};
 const savedAnswer={role:'assistant',agent:'codex',session_id:'sess-q',ts:iso(39*60000),summary:'final answer'};
 fakeEntries.push(lateUser,savedAnswer);
 onEvent('job.done',{jobId:midId,ok:true,sessionId:'sess-q'});
 await tick();await poll();await tick();await tick();
 const saved=[...document.querySelectorAll('#list .card,#list .send-row')];
 check('saved inbox request stays between original and answer',middle().length===1&&
   precedesCard(saved.find(c=>c._raw==='initial request'),middle()[0])&&precedesCard(middle()[0],saved.find(c=>c._raw==='final answer')),
   saved.slice(-4).map(c=>c._raw));
 // A reply is a transient confirmation on the responding job. The inbox
 // record can arrive after it and is rebuilt on a history redraw.
 const workerId='reply-worker', leadId='reply-lead';
 const workerRoot={root:'sess-q',sessionId:'sess-q',startedAt:iso(40*60000),agent:'codex'};
 onEvent('job.start',{...workerRoot,jobId:workerId,worker:{number:3},delegateFrom:'codex',
   promptSource:{kind:'delegate',agent:'codex',number:3},text:'Check without editing'});
 onEvent('job.start',{...workerRoot,jobId:leadId,promptSource:{kind:'user'},text:'Lead the checks'});
 const cardOf=id=>document.getElementById('live-'+id).querySelector('.tools');
 const receipt=(id,note)=>onEvent('job.note',{jobId:id,note});
 const ack='↩ 지휘 모델의 추가 지시 #1324에 답함: 수신했습니다. <b>읽기 전용</b>으로 검증합니다.';
 const delivery="전달 완료 · 지휘 모델의 추가 지시 #1324 → '검토'의 Codex(GPT)(위임받은 턴)";
 receipt(workerId,ack);receipt(workerId,ack);
 receipt(leadId,delivery);receipt(leadId,delivery);
 receipt(workerId,'전달 실패 #1324');
 receipt(workerId,'기록에 인용함 '+ack);
 add(240010,'기존 읽기 전용은 유지하세요.',{kind:'peer',agent:'codex',channel:'guidance',number:1324,recipientWorker:3},{inboxJob:workerId});
 add(240020,'수신했습니다. <b>읽기 전용</b>으로 검증합니다.',{kind:'peer',agent:'codex',channel:'answer',number:1324,senderWorker:3},{inboxJob:leadId});
 await poll();await tick();
 function checkExchange(where) {
   const worker=cardOf(workerId),lead=cardOf(leadId);
   const tags=['Codex · 추가 지시 #1324 → Codex #3','Codex #3 · 답변 #1324 → Codex'];
   for(const [name,box] of [['worker',worker],['lead',lead]]){
     const rows=[...box.querySelectorAll('.send-row')].filter(r=>r.textContent.includes('#1324'));
     check(where+' '+name+': instruction before answer, sender and recipient on two Send rows',
       rows.length===2&&rows.every((r,i)=>tagOf(r)===tags[i]&&r.querySelector('.send-tag')?.textContent==='Send'&&
       !r.closest('.live-activity')&&!r.textContent.includes('↩')&&/\\d\\d:\\d\\d:\\d\\d/.test(r.textContent)),
       rows.map(r=>r.textContent));
     check(where+' '+name+': one literal reply and no copy in activity',rows[1]?.querySelector('.send-text')?.textContent===
       '수신했습니다. <b>읽기 전용</b>으로 검증합니다.'&&!rows[1].querySelector('b')&&
       box.textContent.split('수신했습니다.').length===(name==='worker'?3:2),box.textContent);
   }
   check(where+': failure and quoted notice remain plain activity',worker.querySelectorAll('.live-activity>div').length===2&&
     worker.querySelector('.live-activity').textContent.includes('전달 실패 #1324')&&worker.querySelector('.live-activity').textContent.includes('기록에 인용함 '+ack),worker.textContent);
 }
 checkExchange('arrival');
 render();liveFilter();receipt(workerId,ack);checkExchange('redraw and replay');
 receipt(workerId,'User request relayed #1325 received · Claude: keep the setting');
 receipt(workerId,'↩ Answered User request relayed #1325: Settings kept.');
 receipt(workerId,'↩ Answered Question #1326: All done.');
 receipt(workerId,'Question #1326 received · Antigravity: Finished?');
 const extraRows=[...cardOf(workerId).querySelectorAll('.send-row')].filter(c=>/#132[56]/.test(c.textContent));
 check('English receipts pair by job and number in either order',extraRows.length===4&&
   tagOf(extraRows[1])==='Codex #3 · 답변 #1325 → Claude'&&tagOf(extraRows[3])==='Codex #3 · 답변 #1326 → Antigravity',
   extraRows.map(tagOf));
 check('outbox confirmations never become additional chat inputs',state.entries.filter(e=>e.promptSource?.number===1324).length===2);
 // Returning to a busy conversation must not drop Send rows along
 // with the tool activity that rolls off after 30 lines.
 const currentSel=state.sel;
 state.sel={root:'away',members:['away']};liveFilter();
 receipt(workerId,'Question #1327 received · Claude: Can you read the file?');
 receipt(workerId,'↩ Answered Question #1327: Yes.');
 for(let n=0;n<48;n++)onEvent('job.tool',{jobId:workerId,name:'Read',detail:'file '+n});
 state.sel=currentSel;liveFilter();
 const busy=cardOf(workerId);
 check('offscreen Send rows survive a tool burst while activity stays capped',
   busy.querySelectorAll('.live-activity >div').length===30&&
   busy.querySelector('[data-inbox-pair="reply:1327"]')?.nextElementSibling?.dataset.outboxReceipt==='reply:1327',busy.textContent);
 {
  // Saved Send traffic has one disclosure per run. Reopen either end
  // alone, interleave other messages and deliver an answer before its ask.
  check('two live cards use one bordered pair each',
    [workerId,leadId].every(id=>cardOf(id).querySelectorAll('.send-pair > [data-channel="guidance"] + [data-channel="answer"]').length===1));
  {
   const jobId='timeline', startedAt=iso(41*60000), ms=Date.parse(startedAt);
   onEvent('job.start',{...workerRoot,jobId,startedAt,text:'Read the timeline'});
   const job=state.jobs[jobId], card=document.getElementById('live-'+jobId);
   const feed=card.querySelector('.tools'), list=()=>card.querySelector('.sl');
   const step=(n,at,state='done')=>({n,at,kind:'tool',tool:'Read',state,label:'file '+n});
   const paint=async(...ss)=>{
     for(const s of ss)onEvent('job.step',{jobId,step:s});
     paintPendingLive(job,card);
     await Promise.resolve();
   };
   const row=(n,at,reply=false,text='Test exchange')=>sendRow({role:'user',agent:reply?'claude':'codex',summary:text,
     ts:new Date(ms+at).toISOString(),
     promptSource:{kind:'peer',agent:reply?'codex':'claude',channel:reply?'answer':'question',number:n}},reply);
   await paint(step(0,1,'run'));
   for(let i=1;i<=3;i++) {
     appendLiveSend(feed,row(i,10*i));
     if(i!==1)appendLiveSend(feed,row(i,10*i+1,true));
   }
   await Promise.resolve();
   await paint(step(0,1));
   check('no age, burst or completion of the same command pushes a message out of the live feed',
     feed.querySelectorAll('.send-row').length===5&&!list().querySelector('.send-row')&&!card.querySelector('.send-archive'));
   await paint(step(1,40,'run'));
   const order=()=>[...list().children].map(el=>el.dataset.n??'S'+(el._source||el.firstElementChild?._source)?.number).join(',');
   check('a new step moves the three exchanges between the commands, without changing step numbers or counts',
     order()==='0,S1,S2,S3,1'&&!feed.querySelector('.send-row')&&job.steps.length===2&&card.querySelector('.ttl').textContent.includes('5'),order());
   appendLiveSend(feed,row(1,50,true));
   await Promise.resolve();
   check('a late reply finds its question even inside the step list, and the two move together',
     order()==='0,S2,S3,1'&&feed.querySelectorAll('.send-pair > .send-row').length===2&&card.querySelectorAll('.send-row').length===6);
   await paint(step(1,40),step(2,60));
   check('the linked reply takes its place before the next command',order()==='0,S2,S3,1,S1,2',order());
   appendLiveSend(feed,row(21,70,false,'word '.repeat(63)));
   const button=feed.querySelector('.send-expand');
   button.click();
   await paint(step(3,80));
   check('an explicitly opened text stays put while reading',feed.contains(button)&&button.getAttribute('aria-expanded')==='true');
   button.click();
   await Promise.resolve();
   check('closing a long text restores its place in the step list',list().contains(button)&&order().endsWith('2,S21,3'),order());
   const snapshot=Array.from({length:102},(_,i)=>step(i,100*i+1));
   restoreLiveSnapshot(job,card,{steps:snapshot});
   await Promise.resolve();
   const select=card.querySelector('.step-pages select');
   const choose=n=>{select.selectedIndex=n;select.dispatchEvent(new Event('change'))};
   check('replay uses server times, preserving the real page count',select.options.length===2&&list().querySelectorAll('.step').length===2&&!card.querySelector('.send-row'));
   appendLiveSend(feed,row(21,10050,true));
   await Promise.resolve();
   check('a reply can reach a question on the previous page once',order()==='100,S21,101'&&list().querySelectorAll('.send-row').length===2,order());
   choose(0);
   check('old page shows each earlier message once',list().querySelectorAll('.send-row').length===6&&order().startsWith('0,S2,S3,S1,1,'),order());
   appendLiveSend(feed,row(31,10150));
   await paint(step(102,10201));
   check('a pinned reader stays on the same page without an extra row in the feed',
     select.selectedIndex===0&&!feed.querySelector('.send-row')&&list().querySelectorAll('.send-row').length===6);
   choose(1);
   check('the latest page contains the new item once',order()==='100,S21,101,S31,102',order());
   appendLiveSend(feed,row(32,10300));
   onEvent('job.done',{jobId,ok:true,finalText:'Review complete',finishedAt:new Date(ms+10400).toISOString()});
   await Promise.resolve();
   check('finishing flushes the last message, with no extra command or archive',
     order()==='100,S21,101,S31,102,S32'&&job.steps.length===103&&!feed.querySelector('.send-row')&&!card.querySelector('.send-archive'),order());
   card.remove();dropLiveUser(jobId);delete state.jobs[jobId];
  }
  {
   const jobId='real-receipt';
   onEvent('job.start',{...workerRoot,jobId,text:'Check receipts'});
   const j=state.jobs[jobId], card=document.getElementById('live-'+jobId);
   const sendStep=async step=>{
     onEvent('job.step',{jobId,step});paintPendingLive(j,card);await Promise.resolve();
   };
   await sendStep({n:0,at:0,kind:'tool',tool:'Agent',id:'child',label:'Worker',state:'run'});
   receipt(jobId,'Question #292 received · Claude: Can you check this?');
   receipt(jobId,'Question #292 received · Claude: Can you check this?');
   await sendStep({n:1,at:10,kind:'tool',tool:'Read',label:'read',parent:'child'});
   check('live arrival order is respected despite clock skew and a collapsed child group',
     !!card.querySelector('.sl > .sg + .send-row')&&card.querySelectorAll('.send-row').length===1);
   receipt(jobId,'↩ Answered Question #292: Confirmed.');
   await sendStep({n:2,at:20,kind:'think',label:'Review'});
   check('an immediate reply and a step in the same frame stay paired outside the nested group',
     !!card.querySelector('.sl > .sg + .send-pair + .step.think')&&card.querySelectorAll('.send-row').length===2);
   receipt(jobId,'Question #292 received · Claude: Can you check this?');
   receipt(jobId,'↩ Answered Question #292: Confirmed.');
   await Promise.resolve();
   check('receipt replay after moving to steps adds no extra row and does not revive an old pair',
     card.querySelectorAll('.sl .send-row').length===2&&!card.querySelector('.tools .send-row'));
   card.remove();dropLiveUser(jobId);delete state.jobs[jobId];
  }

  {
   const body='Please verify the original question. '+ 'code '.repeat(58);
   const q={role:'user',agent:'claude',ts:new Date().toISOString(),summary:body,
     inboxJob:'another-window',inboxPeer:leadId,session_id:'away',
     promptSource:{kind:'peer',agent:'codex',channel:'question',number:240}};
   const rows=()=>[...cardOf(leadId).querySelectorAll('[data-outbox-receipt="delivery:240"]')];
   receipt(leadId,"전달 완료 · 질문 #240 → '기록'의 Claude");
   sentDelivery(q);
   await Promise.resolve();
   check('a pending cross-window question replaces the receipt with an expandable original',
     rows().length===1&&!rows()[0].hidden&&rows()[0]._raw===body&&!!rows()[0].querySelector('.send-expand'));
   const fresh=mergeEntries([q]);
   append(fresh);render();
   receipt(leadId,"전달 완료 · 질문 #240 → '기록'의 Claude");
   check('poll and receipt replay retain the pending question once in the sending card',
     rows().length===1&&rows()[0]._raw===body&&!cardOf(leadId).textContent.includes('전달 완료'));
   const answer={...q,agent:'codex',session_id:'sess-q',inboxPeer:q.inboxJob,inboxJob:leadId,summary:'Yes. '+ 'Response '.repeat(18),
     promptSource:{kind:'peer',agent:'claude',channel:'answer',number:240}};
   append(mergeEntries([answer],[[q,0]]));
   const pair=rows()[0]?.parentElement;
   check('a confirmed answer replaces the short notification with the entire response',
     rows().length===1&&pair?.matches('.send-pair')&&pair.firstElementChild._raw===body&&
     pair.lastElementChild.querySelector('.send-text').textContent===answer.summary);
  }

  for(const id of Object.keys(state.jobs))delete state.jobs[id];
  $('#live').innerHTML='';fakeEntries.length=0;fakeSteps.length=0;
  state.entries=[];state.lastTs='';state.polledOnce=true;
  const delivered=(n,channel,job,summary,ms,session_id='sess-q')=>{
    const reply=channel==='answer';
    return {ts:iso(45*60000+ms),role:'user',session_id,summary,agent:reply?'claude':'codex',inboxJob:job,
      promptSource:{kind:'peer',agent:reply?'codex':'claude',channel,number:n}};
  };
  const q1=delivered(210,'question','receive','첫 질문',1);
  const reply1=delivered(210,'answer','ask','받은 답변',5,'outside');
  const q2=delivered(211,'instruction','receive','두 번째 지시',4);
  const reply2=delivered(211,'answer','ask','두 번째 답변',2);
  const n1=delivered(212,'note','receive','참고 메모',3);
  const sendBlock=()=>$('#list .send-group'), allPairs=()=>[...document.querySelectorAll('#list .send-pair')];
  const texts=pair=>[...(pair?.querySelectorAll('.send-row')||[])].map(r=>r._raw);
  mergeEntries([q1,reply2,n1,q2],[[3,1]]);
  render();
  check('the completed Send block starts folded, with the answer under its instruction',
    !sendBlock().open&&$('#list').querySelectorAll('.send-group').length===1&&
    sendBlock().querySelector('summary').textContent.includes('지시·답변 1쌍')&&
    sendBlock().querySelector('summary').textContent.includes('AI 메모 1건')&&
    JSON.stringify(texts(allPairs()[0]))===JSON.stringify([q2.summary,reply2.summary])&&
    !$('#list > .send-row')&&!$('#list .card.user'),sendBlock().textContent);
  sendBlock().querySelector('summary').click();
  const arriving=mergeEntries([reply1],[[q1,0]]);
  append(arriving);
  check('late reply in another conversation joins the open group with no duplicate input',
    sendBlock().open&&allPairs().length===2&&state.entries.length===5&&
    JSON.stringify(texts(allPairs()[0]))===JSON.stringify([q1.summary,reply1.summary])&&
    sendBlock().querySelectorAll('.send-row').length===5&&sendBlock().querySelectorAll('.send-pair > [data-channel="answer"]').length===2,
    sendBlock().textContent);
  sendBlock().querySelector('summary').click();
  render();
  check('folded history stays folded and both pairs survive redraw',!sendBlock().open&&allPairs().length===2);
  state.entries=[];state.lastTs='';
  const remote=delivered(213,'guidance','other','a'.repeat(320)+' needle <img>',6,'outside');
  const onlyReply=delivered(213,'answer','ask','local response',7);
  mergeEntries([onlyReply],[[remote,0]]);
  render();
  check('a reply-only history restores the other side without importing another session',
    state.entries.length===1&&!state.entryIndex.sessions.has('outside')&&
    JSON.stringify(texts(allPairs()[0]))===JSON.stringify([remote.summary,onlyReply.summary])&&
    allPairs()[0].querySelector('.send-expand')?.getAttribute('aria-expanded')==='false');
  sendBlock().querySelector('summary').click();
  allPairs()[0].querySelector('.send-expand').click();
  render('send');
  check('a redraw keeps the full-length partner open without adding it to the feed',
    sendBlock().open&&allPairs()[0].querySelector('.send-expand').getAttribute('aria-expanded')==='true'&&
    allPairs()[0].querySelector('.send-text').textContent===remote.summary&&state.entries.length===1);
  sendBlock().querySelector('summary').click();
  state.f.text='needle';render();
  check('search opens and highlights a matching long partner without interpreting markup',
    sendBlock()?.open&&$('#list .send-text mark')?.textContent==='needle'&&!$('#list .send-text img'));
  state.f.text='';state.entries=[];state.lastTs='';
  mergeEntries([q1,{...reply1,session_id:'sess-q'},q2,reply2,n1]);
  render();
  check('old same-conversation deliveries pair by number and direction across interleaved notes',
    allPairs().length===2&&texts(allPairs()[0])[1]===reply1.summary&&texts(allPairs()[1])[1]===reply2.summary);
  const otherReply={...reply1,inboxJob:'another-ask',session_id:'sess-q'};
  const wrongWorker={...reply2,inboxJob:'wrong-worker',promptSource:{...reply2.promptSource,senderWorker:7}};
  state.entries=[];
  mergeEntries([q1,{...reply1,session_id:'sess-q'},otherReply,q2,wrongWorker,
    {...n1,summary:'Question #210',promptSource:{kind:'user'},inboxJob:undefined}]);
  render();
  check('ambiguous reused numbers, different workers and user quotes stay separate',
    !allPairs().length&&document.querySelectorAll('#list .send-row').length===5&&
    document.querySelectorAll('#list .card.user').length===1&&document.querySelectorAll('#list .send-group').length===2);
  state.entries=[];state.lastTs='';
  mergeEntries([{...q1,host:'first'},{...reply1,host:'second',session_id:'sess-q'}]);
  render();
  check('a reused number on a different host cannot complete a pair',
    !allPairs().length&&sendBlock().querySelectorAll('.send-row').length===2);
  state.entries=[];state.lastTs='';
  mergeEntries([q1,{...reply1,session_id:'sess-q'},...Array.from({length:60},(_,n)=>({
    agent:'codex',ts:iso(46*60000+n),session_id:'sess-q',role:'assistant',summary:'later '+n}))]);
  state.historyShown=60;render();
  check('a Send pair counts as one historical item',!allPairs().length&&!!$('#list .earlier-history'));
  showEarlierHistory();
  check('earlier history never splits the pair',allPairs().length===1&&$('#list .send-group .send-pair')?.children.length===2);
  state.entries=[];state.lastTs='';state.historyShown=60;
  const answerEntry={role:'assistant',session_id:'sess-q',agent:'codex',ts:iso(45*60000+10),summary:'Finished the review'};
  const entrySteps=[{n:0,at:0,kind:'tool',tool:'Read',label:'Read file'},{n:1,at:6,kind:'tool',tool:'Bash',label:'Test'}];
  window.fakeSteps=[{jobId:'receive',session_id:'sess-q',ms:10,ts:answerEntry.ts,tail:answerEntry.summary,stepCount:2}];
  fakeTurns.receive=entrySteps;
  delete state.stepCache[state.sel.root];
  mergeEntries([q1,n1,answerEntry,{...n1,ts:iso(45*60000+4),inboxJob:'other-turn',summary:'different job'}],[[0,reply1]]);
  const callsBefore=stepCalls.filter(s=>s.includes('view=turn')).length;
  render();await tick();
  const history=()=>$('#list .card.codex .steps');
  check('matched finished job absorbs only its own sends, with no eager detail request',
    history()?.querySelectorAll('.send-row').length===3&&!history().classList.contains('open')&&
    stepCalls.filter(s=>s.includes('view=turn')).length===callsBefore&&
    sendBlock()?.querySelectorAll('.send-row').length===1&&sendBlock().textContent.includes('different job'),$('#list').textContent);
  history().querySelector('.sh').click();await tick();
  const timeline=()=>[...history().querySelector('.sl').children].map(el=>el.dataset.n||el.dataset.channel||el.className);
  check('saved messages are interleaved by server time with intact pairs and original step numbers',
    timeline().join(',')==='0,note,send-pair,1'&&allPairs().length===1&&entrySteps.length===2,timeline());
  render();await tick();
  check('rebuilding a saved card keeps the list open with one copy and the same order',
    history().classList.contains('open')&&timeline().join(',')==='0,note,send-pair,1'&&allPairs().length===1);
  state.entries=[];state.lastTs='';
  window.fakeSteps=[{...fakeSteps[0],stepCount:0,steps:undefined}];delete state.stepCache[state.sel.root];
  const beforeEmpty=stepCalls.length;
  mergeEntries([n1,answerEntry]);render();await tick();
  if(!history()?.classList.contains('open'))history()?.querySelector('.sh').click();
  check('a matched turn without commands shows its note without loading nonexistent steps',
    history()?.querySelector('.send-row')?._raw===n1.summary&&!sendBlock()&&
    !stepCalls.slice(beforeEmpty).some(s=>s.includes('view=turn')));
  window.fakeSteps=[{...fakeSteps[0],stepCount:2}];delete state.stepCache[state.sel.root];
  delete fakeTurns.receive;
  render();await tick();
  if(!history()?.classList.contains('open'))history()?.querySelector('.sh').click();
  await tick();
  check('messages are still readable when the saved steps cannot load',
    history()?.querySelector('.send-row')?._raw===n1.summary&&history().querySelector('.ttl').textContent.includes('다시'),
    [history()?.textContent,stepCalls.slice(-4),fakeSteps]);
  fakeTurns.receive=entrySteps;
  history().querySelector('.sh').click();history().querySelector('.sh').click();await tick();
  check('retry inserts the same note once',timeline().join(',')==='0,note,1',timeline());
 }
 check('No browser runtime errors',testErrors.length===0,testErrors);
}catch(e){results.push({name:'test exception',ok:false,info:e.stack})}
const out=document.createElement('pre');out.id='cards-result';out.textContent=JSON.stringify(results);document.body.appendChild(out);
})();
</script>`;
async function main(){
 const server=http.createServer((req,res)=>{const u=req.url.split('?')[0];if(/^\/[\w.-]+\.(js|css)$/.test(u)&&fs.existsSync(path.join(web,u.slice(1)))){ /* the page's own scripts and styles (side-pane.js too: served as HTML it was a syntax error) */res.setHeader('Content-Type',(u.endsWith('.css')?'text/css':'application/javascript')+'; charset=utf-8');res.end(fs.readFileSync(path.join(web,u.slice(1)),'utf8'));return}res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page.replace('<script>',pre+'<script>').replace('</body>',driver+'</body>'))});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'cards-test-'));
 try{
  const chrome=process.env.CHROME_BIN||path.join(process.env.ProgramFiles||'C:\\Program Files','Google','Chrome','Application','chrome.exe');
  const {stdout}=await promisify(execFile)(chrome,['--headless=new','--disable-background-networking','--disable-extensions','--no-first-run','--window-size=1000,800','--user-data-dir='+profile,'--virtual-time-budget=40000','--dump-dom','http://127.0.0.1:'+server.address().port+'/#c=conv-a'],{windowsHide:true,timeout:90000,maxBuffer:32*1024*1024});
  const m=stdout.match(/<pre id="cards-result">([\s\S]*?)<\/pre>/);if(!m)throw Error('Browser tests did not finish.');
  const results=JSON.parse(m[1].replace(/&quot;/g,'"').replace(/&gt;/g,'>').replace(/&lt;/g,'<').replace(/&amp;/g,'&'));
  for(const r of results)console.log((r.ok?'PASS ':'FAIL ')+r.name+(r.info!==undefined?' '+JSON.stringify(r.info):''));
  if(results.some(r=>!r.ok))process.exitCode=1;
  console.log(results.filter(r=>r.ok).length+'/'+results.length+' passed');
 }finally{server.close();if(path.dirname(profile)===os.tmpdir()&&path.basename(profile).startsWith('cards-test-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150})}
}
main().catch(e=>{console.error(e);process.exitCode=1});
