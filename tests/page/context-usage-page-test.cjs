'use strict';
// The context usage button of the composer (web/context-usage.js) in headless Chrome: the real page and its styles, every API faked
// (GET /api/context-usage answers as src/server/context-usage.js does), no model turns. Frames 1366, 1000 and 390 px wide, Korean and English.
//   - one small button (#ctxBtn) in the row under the box, after 「권한·폴더 ▾」 and before the gap; it keeps that row's height and
//     overlaps nothing at any width
//   - it shows the percent of the model picked now, the highest one under 여러 모델, 「—」 with no value and in a new conversation;
//     past the new-session threshold it is marked (hot) and says so in its title
//   - it opens one row per company: name, bar with a tick at the threshold, 「{p}% 사용 ({used} / {window} 토큰)」 (English
//     "{p}% used ({used} of {window} tokens)"), 「추정」 for an estimate, 「—」 for no value
// Usage: node tests/page/context-usage-page-test.cjs [path to a live-view.js]
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { execFile } = require('node:child_process'), { promisify } = require('node:util');
const file = process.argv[2] || path.resolve(__dirname, '..', '..', 'src', 'server', 'live-view.js');
const { readPage, webDirFor } = require('./read-page');
const web = webDirFor(file);
const page = readPage(file).replace('{{ACC_BUILD}}', 'abcd0123aa');
const FRAMES = ['ko', 'en'].flatMap(lang => [1366, 1000, 390].map(w => ({ w, lang })));
const EN = JSON.parse(fs.readFileSync(path.join(web, 'i18n', 'en.json'), 'utf8'));
const CTX = {
  'ctx-chat': { root: 'ctx-chat', resetTokens: 200000, models: [
    { agent: 'claude', session: 'ctx-chat', model: 'claude-opus-5-5', used: 300000, window: 1000000, percent: 30, estimated: false, windowSource: '/context', at: '2026-12-10T01:00:00Z', running: false },
    { agent: 'codex', session: 'cx-1', model: 'gpt-6.2-astra', used: 64600, window: 258400, percent: 25, estimated: false, windowSource: 'app-server', at: '2026-12-10T01:05:00Z', running: true },
    { agent: 'antigravity', session: null, model: null, used: null, window: null, percent: null, estimated: true, windowSource: 'table', at: null, running: false }] },
  'ctx-two': { root: 'ctx-two', resetTokens: 0, models: [
    { agent: 'claude', session: null, model: null, used: null, window: null, percent: null, estimated: true, windowSource: 'table', at: null, running: false },
    { agent: 'codex', session: null, model: null, used: null, window: null, percent: null, estimated: true, windowSource: 'table', at: null, running: false },
    { agent: 'antigravity', session: 'g-1', model: 'gemini-4-hydrogen-xhigh', used: 120000, window: 1048576, percent: 11, estimated: true, windowSource: 'table', at: '2026-12-10T02:00:00Z', running: false }] }
};
const MODELS = { claude: [{ slug: 'opus', name: 'Opus 5.5' }], claudeEfforts: ['high'], codex: [{ slug: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', levels: ['high'] }], codexLevels: ['high'], antigravity: [{ slug: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' }] };
// A real usage report for one simulated Astra turn. Codex writes belong
// to input, so the model and turn rows must each show 30k tokens.
const usageApi = require('../../src/server/usage').createUsage({
  getUsageLog: () => [{ agent: 'codex', model: 'gpt-6.3-astra', ts: new Date().toISOString(),
    input: 10000, cached: 20000, cache_write: 2000, output: 500, ms: 100 }],
  asAgent: a => a, getLimitsReport: () => ({}), codexChildren: { children: new Map() }
});
const usage = usageApi.usageReport(14);
const emptyDay = usageApi.usageReport({from:'2024-02-29',to:'2024-02-29'});
// A separate report keeps the original Astra totals independent of the pricing fixtures.
const costSample = () => {
  const ts = new Date().toISOString(), model = 'claude-opus-5-6';
  const side = { n: 2, input: 100000, cached: 1000000, cache_write: 50000, cw5m: 20000, output: 1000 };
  const rows = [
    { agent: 'claude', ts, model, input: 80000, output: 4000, cost: 121.36, sub: { ...side, models: { [model]: side } } },
    ...['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon']
      .map(name => ({ agent: 'antigravity', model: name, ts, input: 1e6, cached: 1e6, output: 1e6 }))
  ];
  return require('../../src/server/usage').createUsage({
    getUsageLog: () => rows, getChildUsage: () => [], asAgent: a => a, getLimitsReport: () => ({}),
    claudeModelName: require('../../src/server/claude-cli').claudeModelName
  }).usageReport(14);
};
const pre = `<script>
window.testErrors=[];window.addEventListener('error',e=>testErrors.push(e.message));
localStorage.clear();
window.testConvs=[{root:'ctx-chat',members:['ctx-chat','cx-1'],agents:['claude','codex'],latest:{claude:'ctx-chat',codex:'cx-1'},agent:'claude',name:'Ctx Chat',cwd:'C:/work',project:'ctx',last_ts:'2026-12-10T01:05:00Z',webchat:true},
 {root:'ctx-two',members:['ctx-two','g-1'],agents:['antigravity'],latest:{antigravity:'g-1'},agent:'antigravity',name:'Ctx Two',cwd:'C:/work',project:'ctx',last_ts:'2026-12-10T02:00:00Z',webchat:true}];
window.ctxAsked=[];const CTX=${JSON.stringify(CTX)};
window.EventSource=class {constructor(){this.handlers={}}addEventListener(name,fn){this.handlers[name]=fn}close(){}};
window.fetch=async(url,opts)=>{
 let data={};
 if(url==='/api/sessions')data={sessions:testConvs};
 else if(window.pricingTest&&url.startsWith('/api/usage?'))data=${JSON.stringify(costSample())};
 else if(url==='/api/usage?from=2024-02-29&to=2024-02-29')data=${JSON.stringify(emptyDay)};
 else if(url==='/api/usage?days=7')data=${JSON.stringify(usageApi.usageReport(7))};
 else if(url.startsWith('/api/usage?'))data=${JSON.stringify(usage)};
 else if(url==='/api/meta')data={folders:[],defaultCwd:'C:/work',settings:{},sessions:{},local:true,agy:true,models:${JSON.stringify(MODELS)}};
 else if(url.startsWith('/api/context-usage')){const r=decodeURIComponent((url.split('root=')[1]||''));ctxAsked.push(r);data=CTX[r]||{root:r,resetTokens:0,models:[]}}
 else if(url.startsWith('/api/entries'))data={entries:[]};
 return {ok:true,status:200,json:async()=>data,text:async()=>JSON.stringify(data)};
};
</script>`;
const driver = `<script>
(async()=>{
const results=[];const W=innerWidth;const check=(name,ok,info)=>results.push({name:W+'px '+I18N.lang+': '+name,ok:!!ok,info:ok?undefined:info});
const tick=()=>new Promise(r=>setTimeout(r,60));
const until=async fn=>{for(let i=0;i<100;i++){if(fn())return;await tick()}throw Error('timed out')};
const R=e=>e.getBoundingClientRect();const apart=(a,b)=>{const x=R(a),y=R(b);return x.right<=y.left+0.5||y.right<=x.left+0.5||x.bottom<=y.top+0.5||y.bottom<=x.top+0.5};
const en=I18N.lang==='en';
try{
 await until(()=>typeof state!=='undefined'&&state.meta&&state.meta.models&&state.convsReady);
 const bar=$('#updateNotice'),refresh=$('#staleBtn'),action=$('#updateAction');
 check('server stamp is available before the first build poll',updates.page==='abcd0123aa'&&document.body.dataset.accApi==='1'&&bar.hidden);
 const fits=button=>R(button).width>0&&R(button).right<=innerWidth+1&&R(button).left>=0&&
   apart($('#updateMessage'),button)&&R(bar).bottom<=R($('#layout')).top+1&&button.scrollWidth<=button.clientWidth+1;
 checkPageBuild('abcd0124aa');
 check('a new server build on the first poll shows a usable refresh button',!bar.hidden&&action.hidden&&!refresh.hidden&&
   refresh.textContent.includes(en?'Refresh':'새로고침')&&fits(refresh),[bar.innerText,R(bar),R(refresh)]);
 checkPageBuild('abcd0123aa');
 check('the current build clears the refresh prompt',bar.hidden);
 const originalFetch=window.fetch, originalAsk=askYes;
 let posts=0, status={ok:true,version:'1.0.0',pending:{action:'apply',version:'1.1.0'}};
 window.fetch=async(url,opts)=>{
   if(url==='/api/reload?check=1')return {ok:true,json:async()=>status};
   if(url==='/api/reload'||url==='/api/restart'){
     posts++;
     check('local actions send only {} after confirmation',opts.body==='{}'&&opts.headers['X-Agent-Chat']==='1');
     return {ok:false,json:async()=>({ok:false,code:'restart_required',error:'busy'})};
   }
   return originalFetch(url,opts);
 };
 updates.checkedAt=0;await checkInstalledUpdate();
 check('a staged release offers apply and both versions',!bar.hidden&&refresh.hidden&&fits(action)&&
   action.textContent===(en?'Apply live':'무중단 적용')&&bar.innerText.includes('1.0.0 → 1.1.0'),bar.innerText);
 askYes=async()=>false;await action.onclick();
 check('declining the update leaves it available',posts===0&&!bar.hidden&&!action.disabled);
 askYes=async()=>true;await action.onclick();
 check('a rejected apply turns into a lasting restart prompt',posts===1&&fits(action)&&
   action.textContent===(en?'Restart server':'서버 다시 시작'),[bar.innerText,R(bar),R(action)]);
 await action.onclick();
 check('busy restart remains available',posts===2&&!bar.hidden&&!action.disabled);
 const toastBox=$('#toasts');
 check('status and error messages leave the banner clickable even when it wraps',
   toastBox.children.length&&R(toastBox).top>=R(bar).bottom-1&&apart(action,toastBox),[R(toastBox),R(bar)]);
 const uiLabel=en?'Apply UI only':'화면만 적용';
 const uiPending={action:'window',version:'1.1.0'};
 const paths=[];
 let acceptUI=false;
 window.fetch=async(url,opts)=>{
   if(url==='/api/reload?check=1')return {ok:true,json:async()=>({...status,pending:uiPending})};
   paths.push(url);
   check('update requests use the authenticated JSON route',opts.method==='POST'&&opts.body==='{}'&&
     opts.headers['X-Agent-Chat']==='1'&&opts.headers['Content-Type']==='application/json');
   if(url==='/api/reload')return {ok:false,status:409,json:async()=>({code:'restart_required',pending:uiPending})};
   if(!acceptUI)return {ok:false,status:422,json:async()=>({code:'invalid_candidate'})};
   return {ok:true,json:async()=>({ok:true,changed:true,version:'1.0.0',windowVersion:'1.1.0',
     pageBuild:'abcd0124aa',pending:{action:'restart',version:'1.1.0'}})};
 };
 updates.checkedAt=0;await checkInstalledUpdate();
 check('a compatible UI can be applied before restart',fits(action)&&action.textContent===uiLabel,bar.innerText);
 askYes=async()=>false;await action.onclick();
 check('declining the UI leaves it available',!paths.length&&!action.disabled&&action.textContent===uiLabel);
 askYes=async()=>true;
 updates.pending=status.pending;showUpdate();await action.onclick();
 check('409 preserves the UI offer',paths.join()==='/api/reload'&&action.textContent===uiLabel);
 await action.onclick();
 check('UI failure never triggers restart or full apply',paths.join()==='/api/reload,/api/reload/window'&&
   action.textContent===uiLabel&&!action.disabled);
 updates.pending=null;showUpdate();openAccess();
 check('manual UI update is separate from full apply',$('#srvReloadWindow').textContent===uiLabel&&
   $('#srvReload').textContent===(en?'Apply live':'무중단 적용'));
 const savedDraft=$('#text').value;
 $('#text').value='draft';acceptUI=true;
 await $('#srvReloadWindow').onclick();
 check('UI success retains the draft, server version and pending restart',paths.length===3&&paths[2]==='/api/reload/window'&&
   $('#text').value==='draft'&&updates.version==='1.0.0'&&updates.pending?.action==='restart'&&
   !refresh.hidden&&action.hidden&&toastBox.textContent.includes('1.1.0'));
 $('#text').value=savedDraft;$('#accessClose').click();checkPageBuild('abcd0123aa');
 check('restart remains a manual choice after refresh',action.textContent===(en?'Restart server':'서버 다시 시작'));
 const beforeManagedFetch=window.fetch;
 window.fetch=async()=>({ok:true,json:async()=>({ok:true,managed:true,version:'1.0.0',pending:{action:'retry',version:'1.1.0'}})});
 updates.checkedAt=0;await checkInstalledUpdate();openAccess();
 check('managed recovery points at Desktop settings without offering source actions',
   !bar.hidden&&action.hidden&&refresh.hidden&&bar.innerText.includes(en?'Desktop settings':'데스크톱 설정')&&
   $('#srvReloadWindow').hidden&&$('#srvReload').hidden,bar.innerText);
 $('#accessClose').click();
 window.fetch=beforeManagedFetch;updates.checkedAt=0;await checkInstalledUpdate();
 check('source controls become available after returning to a local installation',!action.hidden&&action.textContent===uiLabel);
 toastBox.replaceChildren();
 state.meta.local=false;showUpdate();
 check('remote pages have no local actions',bar.hidden);
 checkPageBuild('abcd1234aa');
 check('remote pages can still refresh',!bar.hidden&&!refresh.hidden&&action.hidden);
 checkPageBuild('abcd0123aa');
 state.meta.local=true;updates.pending=null;showUpdate();
 window.fetch=originalFetch;askYes=originalAsk;
 const btn=$('#ctxBtn'),act=document.querySelector('.cact');
 const kids=[...act.children];
 check('the button sits in the row under the box, after 「권한·폴더 ▾」 and before the gap',btn&&btn.closest('.cact')===act&&kids.indexOf(btn.closest('.menuwrap'))===kids.indexOf($('#cfgToggle'))+1&&kids[kids.indexOf(btn.closest('.menuwrap'))+1].classList.contains('grow'));
 const h0=Math.round(R(act).height);
 await selectConv(testConvs[0]);setAgent('claude');await until(()=>ctxAsked.includes('ctx-chat')&&$('#ctxPct').textContent!=='—');
 check('Claude picked: its percent (30%)',$('#ctxPct').textContent==='30%',$('#ctxPct').textContent);
 check('past the new-session threshold the button is marked and says so',btn.classList.contains('hot')&&btn.title.includes(en?'new session':'새 세션'),btn.title);
 check('its title names the company and the whole line',btn.title.includes('Claude')&&btn.title.includes(en?'30% used (300k of 1M tokens)':'30% 사용 (300k / 1M 토큰)'),btn.title);
 setAgent('codex');await tick();
 check('Codex picked: 25%, not marked',$('#ctxPct').textContent==='25%'&&!btn.classList.contains('hot'),$('#ctxPct').textContent);
 setAgent('antigravity');await tick();
 check('Antigravity picked, no session of it: —',$('#ctxPct').textContent==='—');
 localStorage.setItem('agentchat.multi','["codex","claude"]');setAgent('both');await tick();
 check('여러 모델: the highest of the models picked (30%)',$('#ctxPct').textContent==='30%');
 setAgent('claude');await tick();
 check('the row under the box keeps its height ('+h0+' px) and the button overlaps nothing',Math.round(R(act).height)===h0&&h0<=40&&apart(btn,$('#go'))&&apart(btn,$('#attach'))&&(getComputedStyle($('#cfgToggle')).display==='none'||apart(btn,$('#cfgToggle'))),{h0,h:R(act).height});
 const box=R(document.querySelector('.cbox')),b=R(btn);
 check('the button is wholly inside the box',b.left>=box.left&&b.right<=box.right&&b.top>=box.top&&b.bottom<=box.bottom,{box:[box.left,box.right],b:[b.left,b.right]});
 btn.click();await tick();
 const menu=$('#ctxMenu'),mr=R(menu);
 check('it opens above itself, inside the window',btn.closest('.menuwrap').classList.contains('open')&&mr.height>60&&mr.bottom<=b.top+1&&mr.top>=0&&mr.left>=0&&mr.right<=innerWidth+1,{m:[mr.left,mr.top,mr.right,mr.bottom]});
 const rows=[...menu.querySelectorAll('.ctxr')];
 check('one row per company in tab order',rows.map(r=>r.dataset.a).join()==='claude,codex,antigravity',rows.map(r=>r.dataset.a));
 const rc=rows[0],rx=rows[1],rg=rows[2];
 check('Claude row: name, model, the line, the bar at 30%, the tick at 20% (200k of 1M)',rc.querySelector('.who.claude').textContent==='Claude'&&rc.textContent.includes('claude-opus-5-5')&&rc.querySelector('.is').textContent===(en?'30% used (300k of 1M tokens)':'30% 사용 (300k / 1M 토큰)')&&rc.querySelector('.meter i').style.width==='30%'&&Math.abs(parseFloat(rc.querySelector('.meter s').style.left)-20)<0.01,rc.innerHTML);
 check('Codex row: 25%, the tick at 77.40% (200k of 258.4k), no estimate',rx.querySelector('.is').textContent===(en?'25% used (64.6k of 258.4k tokens)':'25% 사용 (64.6k / 258.4k 토큰)')&&Math.abs(parseFloat(rx.querySelector('.meter s').style.left)-77.4)<0.01&&!rx.querySelector('.lv').textContent.includes(en?'estimate':'추정'),rx.innerHTML);
 check('Antigravity row with no value: —, no tick',rg.querySelector('.is').textContent==='—'&&!rg.querySelector('.meter s'),rg.innerHTML);
 check('each row\\'s line ("25% used (64.6k of 258.4k tokens)") stays on one line, whole, inside the window',[rc,rx].every(r=>{const s=r.querySelector('.is'),q=R(s);return q.height<parseFloat(getComputedStyle(s).fontSize)*2&&s.scrollWidth<=s.clientWidth+1&&q.right<=innerWidth+1}),[rc,rx].map(r=>{const s=r.querySelector('.is');return [R(s).width,R(s).height,s.scrollWidth,s.clientWidth]}));
 check('the head names the threshold',menu.querySelector('.mh').textContent.includes(en?'200k':'200k'),menu.querySelector('.mh').textContent);
 if(W<=430){
   // The last job can finish after the menu has opened. Removing Stop all
   // moves its anchor while the viewport width stays the same.
   closeMenus();
   const stop=$('#stop'),prior=stop.style.display;
   stop.style.display='inline-block';
   btn.click();await tick();
   stop.style.display='none';await tick();
   const pos=R(menu);
   check('the open menu follows the button when the last job ends',btn.closest('.menuwrap').classList.contains('open')&&
     pos.left>=0&&pos.right<=document.documentElement.clientWidth+1,{left:pos.left,right:pos.right,view:document.documentElement.clientWidth});
   stop.style.display=prior;
 }
 closeMenus();
 await selectConv(testConvs[1]);setAgent('antigravity');await until(()=>ctxAsked.includes('ctx-two')&&$('#ctxPct').textContent==='11%');
 btn.click();await tick();
 const g2=$('#ctxMenu').querySelector('.ctxr[data-a="antigravity"]');
 check('an estimate says so in its row and title, and with the threshold off there is no tick',g2.querySelector('.lv').textContent.includes(en?'estimate':'추정')&&!g2.querySelector('.meter s')&&btn.title.includes(en?'estimate':'추정')&&!btn.classList.contains('hot'),g2.innerHTML+' '+btn.title);
 closeMenus();
 state.fresh=true;updateSess();await tick();
 check('a new conversation: —',$('#ctxPct').textContent==='—');
 state.fresh=false;
 await loadUsage();
 const usageRows=[...document.querySelectorAll('#usagePanel table.u tr')];
 const astra=usageRows.find(tr=>tr.querySelector('th')?.textContent.includes('gpt-6.3-astra'));
 const turn=usageRows.find(tr=>tr.cells[1]?.textContent==='gpt-6.3-astra');
 check('Astra USD estimate in model and weekly tables',astra?.cells[5]?.textContent==='$0.11'&&
   usageRows.some(tr=>tr.cells.length===3&&tr.cells[1].textContent==='$0.11'),astra?.textContent);
 check('Codex cache writes counted once in model and recent rows',astra?.cells[2]?.textContent===fmtTok(30000)&&
   turn?.cells[3]?.textContent===fmtTok(30000),[astra?.textContent,turn?.textContent]);
 check('localized context pricing note',$('#usagePanel').textContent.includes(en?'272,000 input tokens':'272,000토큰'));
 await tick();
 const start=$('#usageFrom'),end=$('#usageTo'),applyDates=$('#usageApply'),options=$('#usageDays');
 const drawer=$('#drawer'),headline=$('#usageOverview h3'),comparison=$('#usageCompare'),week=$('#usageOverview .tw:last-child');
 const above=(a,b)=>R(a).bottom<=R(b).top+1;
 check('limits appear first and the comparison and weekly estimates are expanded above dates',
   drawer.scrollTop===0&&headline.textContent.includes(en?'Subscription limits':'구독 한도')&&R(headline).top>=0&&R(headline).bottom<innerHeight&&
   above($('#usageOverview .item'),comparison)&&R(comparison).height>0&&above(comparison,week)&&R(week).height>0&&above(week,options)&&above(options,start)&&above(start,$('.usageSummary')));
 $('#usageJump').click();
 check('date shortcut puts the selector and dates in view below the sticky heading',
   document.activeElement===options&&above($('#usagePanel .ph'),options)&&R(applyDates).bottom<innerHeight);
 const figures=()=>[...document.querySelectorAll('.usageFigures strong')].map(x=>x.textContent);
 const pick=v=>{options.value=v;options.dispatchEvent(new Event('change'))};
 const fill=(el,value)=>{el.value=value;el.dispatchEvent(new Event('input'))};
 check('calendar controls visible and in bounds', [start,end,applyDates].every(el=>R(el).left>=0&&R(el).right<=innerWidth+1&&R(el).width>0)&&apart(start,end)&&apart(applyDates,end),[R(start),R(end),R(applyDates)]);
 check('exact total includes output and counts cache writes once',figures().join('|')==='30,500|30,000|500|$0.11',figures());
 const today=end.value;
 const fixedUsage=$('#usageOverview').textContent;
 fill(start,'2024-02-29');fill(end,'2024-02-28');applyDates.click();
 check('reversed dates keep the last applied report',!!$('#usageError').textContent&&state.usage.range.to===today&&options.value==='custom');
 fill(end,'2024-02-29');
 await loadUsage();
 check('incoming usage preserves edits',start.value==='2024-02-29'&&end.value===start.value&&options.value==='custom');
 applyDates.click();await tick();
 check('calendar sends both endpoints and shows no stale figures on an empty day',
   state.usage.range.span===1&&state.usage.range.to==='2024-02-29'&&figures()[0]==='0'&&
   $('#usagePeriod').textContent==='2024-02-29 · KST'&&!$('#usageReport').textContent.includes('gpt-6.3-astra')&&
   $('#usageReport').textContent.includes(en?'No usage recorded':'사용 기록이 없습니다'),$('#usagePeriod').innerText);
 check('an empty date range leaves the overview intact',fixedUsage===$('#usageOverview').textContent);
 check('model history has no expiration', $('#usageRetention').textContent===(en?'Usage by model is kept indefinitely.':'모델별 사용 기록은 기한 없이 보관됩니다.'));
 $('#usageDaily').open=true;
 pick('7');await tick();
 check('presets update both dates, keep open details and restore matching tokens',state.usage.range.span===7&&end.value===today&&start.value===state.usage.range.from&&$('#usageDaily').open&&figures()[0]==='30,500');
 const priorFetch=window.fetch;
 let unblock;
 window.fetch=(url,opts)=>url==='/api/usage?days=14'?new Promise(resolve=>{unblock=()=>resolve(priorFetch(url,opts))}):priorFetch(url,opts);
 pick('14');pick('7');await tick();unblock();await tick();window.fetch=priorFetch;
 check('slow older response cannot replace the latest selection',state.usage.range.span===7&&options.value==='7'&&start.value===state.usage.range.from);
 $('#usageDaily').open=true;
 pick('14');await tick();
 const dailyBox=$('#usageDaily .tw'),dayCell=$('#usageDaily tr:nth-child(2) th');
 check('calendar dates fit on one line',getComputedStyle(dayCell).whiteSpace==='nowrap'&&dayCell.scrollWidth<=dayCell.clientWidth+1);
 dailyBox.scrollTop=60;
 const dailyAt=dailyBox.scrollTop,chart=$('#usageReport .bars').parentElement;
 check('chart opens at latest day',Math.abs(chart.scrollWidth-chart.clientWidth-chart.scrollLeft)<2);
 chart.scrollLeft=0;
 await loadUsage();
 check('live updates preserve day and chart positions',dailyAt>0&&$('#usageDaily .tw').scrollTop===dailyAt&&$('#usageReport .bars').parentElement.scrollLeft===0,dailyAt);
 $('#usageClose').click();await tick();$('#usageBtn').click();await tick();
 check('reopening starts at limits with the date selection preserved',drawer.scrollTop===0&&R($('#usageOverview h3')).bottom<innerHeight&&options.value==='14',[drawer.scrollTop,R($('#usageOverview h3')).top,options.value]);
 window.pricingTest=true;
 await loadUsage();
 const plannerNote=$('#usagePlanner');
 const priceRows=[...document.querySelectorAll('#usagePlanner + .tw tr')];
 const estimated=(name,sub=false)=>priceRows.find(row=>row.classList.contains('usub')===sub&&row.cells[0]?.textContent.includes(name))?.cells[5]?.textContent;
 const notes=$('#usageReport').textContent;
 check('localized Claude cost notes explain tool charges and zero-agent usage',
   notes.includes(en?'agent count is zero':'에이전트 수가 0')&&
   notes.includes(en?'can include tool charges':'도구 요금이 포함될 수 있습니다')&&
   notes.includes(en?'no separate tool fees':'별도 도구 요금을 더하지 않습니다'));
 check('localized planner estimate basis',plannerNote?.textContent.includes(en?'planner':'기획 모델')&&plannerNote.scrollWidth<=plannerNote.clientWidth+1);
 check('Orchestrator prices and planner labels',estimated('Orchestrator (Neon)')==='$18.15'&&
   estimated('Orchestrator (Carbon)')==='$24.20'&&estimated('Orchestrator (Argon)')==='$24.20');
 const opusLabels=[...document.querySelectorAll('.usage-models .usage-model-name')].filter(el=>el.textContent==='claude-opus-5-6');
 check('Opus 5.6 totals include the subagents exactly once',opusLabels.length===2&&estimated('claude-opus-5-6')==='$0.40'&&
   estimated('claude-opus-5-6',true)==='$0.96'&&figures().at(-1)==='$67.91',figures());
 window.pricingTest=false;
 await loadUsage();
 check('planner note goes away when the report changes',!$('#usagePlanner')&&figures().at(-1)==='$0.11');
 check('no browser errors',testErrors.length===0,testErrors);
}catch(e){results.push({name:W+'px: test exception',ok:false,info:String(e&&e.stack||e)})}
parent.postMessage({width:W,results},'*');
})();
</script>`;
const harness = '<!doctype html><meta charset="utf-8"><pre id="ctx-result">waiting</pre>' +
  `<script>const frames=${JSON.stringify(FRAMES)},got=[];
  const next=()=>{const fr=frames[got.length];if(fr===undefined){document.getElementById('ctx-result').textContent=JSON.stringify(got.flatMap(g=>g.results));return}
    const f=document.createElement('iframe');f.title='Fixture '+fr.w+' '+fr.lang;f.width=fr.w;f.height=820;f.src='/chat?w='+fr.w+'&lang='+fr.lang+'#c=ctx-chat';document.body.appendChild(f)};
  addEventListener('message',e=>{got.push(e.data);next()});next()</script>`;

async function main() {
  const server = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    const en = /[?&]lang=en\b/.test(req.url);
    const send = (type, body) => { res.setHeader('Content-Type', type + '; charset=utf-8'); res.end(body); };
    if (u === '/') return send('text/html', harness);
    if (u === '/chat') return send('text/html', page.replace('<script src="/i18n.js">', `<script src="/i18n.js?lang=${en ? 'en' : 'ko'}">`).replace('<script>', pre + '<script>').replace('</body>', driver + '</body>'));
    if (u === '/i18n.js') return send('application/javascript', (en ? `window.__I18N_BOOT=${JSON.stringify({ lang: 'en', dict: EN })};\n` : '') + fs.readFileSync(path.join(web, 'i18n.js'), 'utf8'));
    if (/^\/[\w-]+\.(css|js)$/.test(u) && fs.existsSync(path.join(web, u.slice(1)))) return send(u.endsWith('.css') ? 'text/css' : 'application/javascript', fs.readFileSync(path.join(web, u.slice(1)), 'utf8'));
    res.statusCode = 404; res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-page-test-'));
  try {
    const chrome = process.env.CHROME_BIN || path.join(process.env.ProgramFiles || '', 'Google', 'Chrome', 'Application', 'chrome.exe');
    const { stdout } = await promisify(execFile)(chrome, ['--headless=new', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--hide-scrollbars',
      '--user-data-dir=' + profile, '--window-size=1400,900', '--virtual-time-budget=30000', '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/'],
      { windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    const m = stdout.match(/<pre id="ctx-result">([\s\S]*?)<\/pre>/);
    if (!m || m[1] === 'waiting') throw Error('the browser checks did not finish');
    const results = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
    for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.info !== undefined ? ' ' + JSON.stringify(r.info).slice(0, 400) : ''));
    const bad = results.filter(r => !r.ok).length;
    console.log(bad ? bad + ' check(s) failed' : 'all ' + results.length + ' checks passed');
    if (bad) process.exitCode = 1;
  } finally {
    server.close();
    if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('ctx-page-test-')) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
