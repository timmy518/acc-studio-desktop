'use strict';
// The composer's model row in headless Chrome: the real page and its styles, every API faked, no model turns.
// The page runs in iframes 1366, 1000, 390 and 375 px wide (a headless window narrower than ~500 px is laid out wrongly).
//   - 울트라코드 is an on/off button beside the effort picker (not inside 「옵션 ▾」), shown only while Claude is picked;
//     it keeps agentchat.ultracode and puts ultracode on Claude's request.
//   - the row (.cbar) is as tall whatever is picked (Claude, Codex, Antigravity, 여러 모델 with two or three, 울트라코드 on or off), so the
//     tabs above it never move; model and effort stay in sight at every width. It has two lines at every width: from 641 px up the tabs
//     and permission·옵션 on the first and the model row alone on the second.
//   - 여러 모델 shows one button per model that opens a menu with its model and effort pickers; what is picked there is stored
//     under the same keys as the single pickers and goes out with the request.
//   - every picker and button of the row (울트라코드 included) is wholly in sight without scrolling sideways, for every pick, in Korean
//     and in English: the 여러 모델 buttons share the row from their content up (「■ model · effort ▾」, the company in title and
//     aria-label), so at 1366 and 1000 px the three model names are whole, and 울트라코드 keeps only ↯ when the row is tight.
// Usage: node tests/page/composer-bar-test.cjs [path to a live-view.js]
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { execFile } = require('node:child_process'), { promisify } = require('node:util');
const file = process.argv[2] || path.resolve(__dirname, '..', '..', 'src', 'server', 'live-view.js');
const { readPage, webDirFor } = require('./read-page');
const web = webDirFor(file);
const page = readPage(file);
const WIDTHS = [1366, 1000, 390, 375];
const FRAMES = ['ko', 'en'].flatMap(lang => WIDTHS.map(w => ({ w, lang })));
const EN = JSON.parse(fs.readFileSync(path.join(web, 'i18n', 'en.json'), 'utf8'));

// model lists shaped like a real /api/meta (long Antigravity names, Codex levels per model)
const MODELS = {
  claude: [{ slug: '', name: '기본', resolved: 'Opus 5.5' }, { slug: 'fable', name: 'Fable 5.2' }, { slug: 'opus', name: 'Opus 5.5' }, { slug: 'sonnet', name: 'Sonnet 5.5' }],
  claudeEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: [{ slug: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', levels: ['high', 'persistent'], isDefault: true }, { slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }, { slug: 'gpt-6-luna', name: 'GPT-6-Luna', levels: ['low', 'medium', 'high'] }],
  codexLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  antigravity: [
    { slug: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' }, { slug: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
    { slug: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' }, { slug: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { slug: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' }
  ]
};
const pre = `<script>
window.testErrors=[];window.addEventListener('error',e=>testErrors.push(e.message));
localStorage.clear();
localStorage.setItem('agentchat.model.claude','opus');localStorage.setItem('agentchat.effort.claude','high');
localStorage.setItem('agentchat.model.codex','gpt-6.2-sol');localStorage.setItem('agentchat.effort.codex','xhigh');
localStorage.setItem('agentchat.model.antigravity','gemini-4-hydrogen-xhigh');
window.testConvs=[{root:'bar-chat',members:['bar-chat'],agents:['claude'],latest:{claude:'bar-chat'},agent:'claude',name:'Bar Chat',cwd:'C:/work',project:'bar-chat',last_ts:'2026-12-07T10:00:00Z',webchat:true}];
window.testCatalog=${JSON.stringify(MODELS)};
testCatalog.claude.find(x=>x.slug==='opus').id='current-opus';
window.sent=[];
window.EventSource=class {constructor(){this.handlers={}}addEventListener(name,fn){this.handlers[name]=fn}close(){}};
window.fetch=async(url,opts)=>{
 let data={};
 if(url==='/api/sessions')data={sessions:testConvs};
 else if(url==='/api/meta')data={folders:[],defaultCwd:'C:/work',settings:{},sessions:{},local:true,agy:true,leadMode:true,models:structuredClone(testCatalog)};
 else if(url==='/api/lead-models'){
   const agents=['claude','codex','antigravity'];
   data={agents,defaults:{},choices:agents.flatMap(agent=>testCatalog[agent].filter(x=>x.slug).map(x=>({
     agent,model:x.slug,name:x.name,family:x.family,resolvedModel:x.id,
     efforts:x.levels||(agent==='claude'?testCatalog.claudeEfforts:x.effort?[x.effort]:[])
   })))};
 }
 else if(url==='/api/send'){sent.push(JSON.parse(opts.body));data={ok:true,jobId:'j'+sent.length}}
 else if(url.startsWith('/api/entries'))data={entries:[]};
 return {ok:true,status:200,json:async()=>data,text:async()=>JSON.stringify(data)};
};
</script>`;
const driver = `<script>
(async()=>{
const results=[];const W=innerWidth;const check=(name,ok,info)=>results.push({name:W+'px '+I18N.lang+': '+name,ok:!!ok,info:ok?undefined:info});
const tick=()=>new Promise(r=>setTimeout(r,40));
const until=async fn=>{for(let i=0;i<100;i++){if(fn())return;await tick()}throw Error('timed out')};
const shown=el=>!!el&&getComputedStyle(el).display!=='none'&&el.getBoundingClientRect().width>0;
try{
 await until(()=>typeof state!=='undefined'&&state.meta&&state.meta.models&&state.convsReady);
 await selectConv(testConvs[0]);await tick();
 const ub=$('#ultraBtn');
 check('울트라코드 is a button outside every menu',ub&&ub.tagName==='BUTTON'&&!ub.closest('.menu')&&!document.getElementById('ultracode'));
 check('「옵션 ▾」 no longer holds 울트라코드',![...document.querySelectorAll('.cbar .menu')].some(m=>/울트라코드|ultracode/i.test(m.textContent)));
 const picks=[['claude',()=>setAgent('claude'),true],['codex',()=>setAgent('codex'),false],['antigravity',()=>setAgent('antigravity'),false],
   ['claude+codex',()=>{localStorage.setItem('agentchat.multi','["claude","codex"]');setAgent('both')},true],
   ['codex+antigravity',()=>{localStorage.setItem('agentchat.multi','["codex","antigravity"]');setAgent('both')},false],
   ['all three',()=>{localStorage.setItem('agentchat.multi','["claude","codex","antigravity"]');setAgent('both')},true]];
 for(const [name,pick,want] of picks){pick();await tick();check('울트라코드 '+(want?'shown':'hidden')+' for '+name,shown(ub)===want)}
 setAgent('claude');await tick();
 ub.click();await tick();
 check('turning it on lights the button and is remembered',ub.getAttribute('aria-pressed')==='true'&&ub.classList.contains('on')&&localStorage.getItem('agentchat.ultracode')==='1'&&getComputedStyle(ub).backgroundColor!==getComputedStyle($('#effort')).backgroundColor);
 $('#text').value='with ultra';await send(false);await tick();
 check('a Claude request carries ultracode while it is on',sent.length&&sent[sent.length-1].agent==='claude'&&sent[sent.length-1].ultracode===true,sent[sent.length-1]);
 ub.click();await tick();
 check('turning it off is remembered',ub.getAttribute('aria-pressed')==='false'&&localStorage.getItem('agentchat.ultracode')==='0');
 $('#text').value='without ultra';await send(false);await tick();
 check('a Claude request carries ultracode:false while it is off',sent[sent.length-1].ultracode===false);
 // the row keeps its height whatever is picked
 const H=()=>Math.round($('.cbar').getBoundingClientRect().height),segTop=()=>Math.round($('.cbar .seg').getBoundingClientRect().top),crowBox=()=>($('#crow')||$('.cbar')).getBoundingClientRect();
 const inView=el=>{const r=el.getBoundingClientRect(),c=crowBox();return shown(el)&&r.left>=c.left-1&&r.right<=c.right+1};
 const hs={},tops={};
 for(const [name,pick] of picks){ultraSet(false);pick();await tick();hs[name]=H();tops[name]=segTop();ultraSet(true);await tick();hs[name+' ultra on']=H()}
 ultraSet(false);
 const tabs=$('.cbar .seg'),tabButtons=[...tabs.querySelectorAll('button')];
 check('Gemini Web and every model tab fit without clipping',shown($('#agGeminiWeb')) &&
    tabs.scrollWidth<=tabs.clientWidth+1 && tabButtons.every(b=>!shown(b)||b.scrollWidth<=b.clientWidth+1),
    {total:tabs.scrollWidth,available:tabs.clientWidth,buttons:tabButtons.map(b=>[b.id,b.scrollWidth,b.clientWidth])});
 if(W<=390)check('phones shorten labels while keeping Gemini Web distinct',
    shown($('#agAgy .ag-short')) && !shown($('#agCodex .ag-full')) && $('#agGeminiWeb').innerText==='Gemini Web');
 const h0=hs.claude;
 check('the model row is as tall for every pick ('+h0+' px)',Object.values(hs).every(h=>h===h0),hs);
 check('the tabs above it do not move',Object.values(tops).every(t=>t===tops.claude),tops);
 check('two lines at every width',h0>50&&h0<100,h0);
 if(W>640){const sr=$('.cbar .seg').getBoundingClientRect(),mr=$('#cmore').getBoundingClientRect(),cr=crowBox();
   check('from 641 px: tabs and permission on the first line, the model row alone on the second with the whole width',Math.abs(sr.top-mr.top)<2&&cr.top>=sr.bottom&&Math.abs(cr.width-$('.cbar').getBoundingClientRect().width)<2,{seg:sr.top,more:mr.top,crow:[cr.top,cr.width]})}
 if(W<=640){const small=[...document.querySelectorAll('.cbar select')].filter(s=>parseFloat(getComputedStyle(s).fontSize)<16).map(s=>s.id||s.dataset.k);
   check('on a phone every picker of the row has 16 px text (iOS zooms into a smaller one)',!small.length,small)}
 if(W<=640){const go=$('#go').getBoundingClientRect(),ct=$('#cfgToggle').getBoundingClientRect();
   check('on a phone the line under the message box fits the screen: 권한·폴더 gives way, 보내기 is wholly in sight',document.documentElement.scrollWidth<=innerWidth&&go.right<=innerWidth&&ct.right<=go.left&&shown($('#cfgToggle')),{sw:document.documentElement.scrollWidth,go:[Math.round(go.left),Math.round(go.right)],cfg:Math.round(ct.width)})}
 if(W<=640)check('on a phone the tabs fill their own line above the pickers',Math.abs($('.cbar .seg').getBoundingClientRect().width-crowBox().width)<2&&$('.cbar .seg').getBoundingClientRect().bottom<=crowBox().top);
 for(const a of ['claude','codex','antigravity']){setAgent(a);await tick();check('model and effort in sight for '+a,inView($('#model'))&&inView($('#effort')))}
 // every picker and button of the row in sight without scrolling sideways (the scroll is only the last resort on a very narrow window)
 for(const [name,pick] of picks)for(const on of [false,true]){ultraSet(on);pick();await tick();const c=$('#crow');c.scrollLeft=0;
   const els=state.agent==='both'?[...document.querySelectorAll('#multiPick .mpw>button')]:[$('#model'),$('#effort')];if(shown(ub))els.push(ub);
   const box=e=>{const r=e.getBoundingClientRect();return (e.id||e.closest('.mpw').dataset.a)+' '+Math.round(r.left)+'-'+Math.round(r.right)};
   check('every button of the row in sight without scrolling for '+name+(on?' (울트라코드 on)':''),els.length>=2&&els.every(e=>inView(e)&&e.getBoundingClientRect().right<=innerWidth+1)&&!c.classList.contains('over')&&c.scrollWidth<=c.clientWidth+1,{crow:[Math.round(crowBox().left),Math.round(crowBox().right)],els:els.map(box)})}
 ultraSet(false);
 setAgent('claude');await tick();
 check('울트라코드 is named in its aria-label, and keeps only ↯ exactly when the row is tight',ub.getAttribute('aria-label')===T('울트라코드')&&($('#crow').classList.contains('tight')?!shown(ub.querySelector('.ul'))&&ub.getBoundingClientRect().width<60:shown(ub.querySelector('.ul'))),{tight:$('#crow').classList.contains('tight'),w:ub.getBoundingClientRect().width});
 setAgent('claude');await tick();
 const eff=$('#effort').getBoundingClientRect(),u=ub.getBoundingClientRect();
 check('울트라코드 sits right beside the effort picker',inView(ub)&&u.left>=eff.right&&u.left-eff.right<16&&Math.abs((u.top+u.height/2)-(eff.top+eff.height/2))<3,{eff:eff.right,ultra:u.left});
 // 여러 모델: one button per model
 localStorage.setItem('agentchat.multi','["claude","codex","antigravity"]');setAgent('both');await tick();
 const btns=[...document.querySelectorAll('#multiPick .mpw')];
 check('여러 모델 shows one button per model, each with its menu',btns.length===3&&btns.every(w=>w.querySelector('button[data-menu]')&&w.querySelectorAll('.menu select').length===2));
 check('no pickers or hint text outside the buttons',!document.querySelector('#multiPick > label, #multiPick > select, #multiHint'));
 check('the hint is a title now',/여러|모델|model/i.test($('#multiPick').title)&&/모델|model/i.test($('.cbar .seg').title));
 check('the Claude button and 울트라코드 right after it are in sight',inView(btns[0].querySelector('button'))&&ub.previousElementSibling===btns[0]&&inView(ub));
 const bw=btns.map(w=>Math.round(w.getBoundingClientRect().width)),last=btns[2].getBoundingClientRect().right,ur=ub.getBoundingClientRect().right;
 check('the three buttons fill the row (none shorter than its minimum)',bw.every(w=>w>=58)&&Math.abs(Math.max(last,ur)-crowBox().right)<=2,{bw,last,ultra:ur,crow:crowBox().right});
 check('each button: the model colour square, then model and effort; the company in title and aria-label, buttons in tab order',btns.map(w=>w.dataset.a).join()==='claude,codex,antigravity'&&btns.every(w=>{const b=w.querySelector('button'),a=w.dataset.a,mk=b.querySelector('.mk.'+a);
   return mk&&mk===b.firstElementChild&&getComputedStyle(mk).backgroundColor!==getComputedStyle(b).backgroundColor&&!b.querySelector('.who')&&b.title.startsWith(NAME[a]+' · ')&&b.getAttribute('aria-label').startsWith(NAME[a]+' · ')&&!b.textContent.includes(NAME[a])}),btns.map(w=>w.querySelector('button').textContent));
 if(W<=640){const nm=btns.map(w=>{const n=w.querySelector('.mn'),me=w.querySelector('.me'),ch=(()=>{const s=document.createElement('span');s.textContent='0000000000';s.style.cssText='position:absolute;visibility:hidden;white-space:pre';n.append(s);const x=s.getBoundingClientRect().width/10;s.remove();return x})();
     return {a:w.dataset.a,name:n.textContent,w:Math.round(n.clientWidth),full:Math.round(n.scrollWidth),chars:+(n.clientWidth/ch).toFixed(1),btn:Math.round(w.getBoundingClientRect().width),effort:shown(me)}});
   check('on a phone the three model names can be read: the effort leaves the button (it is in the menu and the title), each name shows 7 characters or its whole',nm.every(x=>!x.effort&&(x.chars>=7||x.full<=x.w+1)),nm);
   const tb=btns.map(w=>w.querySelector('button').title);check('the effort is still in each button\\'s title',/high/.test(tb[0])&&/xhigh/.test(tb[1]),tb);
   const c0=$('#multiPick .mpw[data-a="claude"] select[data-k="m"]'),was=c0.value;c0.value='';c0.dispatchEvent(new Event('change',{bubbles:true}));await tick();
   const n0=$('#multiPick .mpw[data-a="claude"] .mn');
   check('the default model shows the model it stands for, without 「기본 · 」 (that stays in the title)',n0.innerText.trim()==='Opus 5.5'&&/· Opus 5\\.5/.test($('#multiPick .mpw[data-a="claude"] button').title),[n0.innerText,$('#multiPick .mpw[data-a="claude"] button').title]);
   c0.value=was;c0.dispatchEvent(new Event('change',{bubbles:true}));await tick();}
 if(W>640)check('with the model row on a line of its own the three model names are whole',btns.every(w=>{const n=w.querySelector('.mn');return n.textContent&&n.scrollWidth<=n.clientWidth+1}),btns.map(w=>{const n=w.querySelector('.mn');return n.clientWidth+'/'+n.scrollWidth}));
 check('a button shows model and effort, the whole of it in the title',btns[0].textContent.includes('Opus 5.5')&&btns[0].textContent.includes('high')&&/Claude · Opus 5\.5 · high/.test(btns[0].querySelector('button').title));
 const cw=btns[1];cw.querySelector('button').click();await tick();
 const mr=cw.querySelector('.menu').getBoundingClientRect(),br=cw.querySelector('button').getBoundingClientRect();
 check('the button opens its menu above it, inside the window',cw.classList.contains('open')&&mr.height>40&&mr.bottom<=br.top+1&&mr.top>=0&&mr.left>=0&&mr.right<=innerWidth,{menu:[mr.left,mr.top,mr.right,mr.bottom],button:[br.left,br.top]});
 const pickIn=async(w,k,v)=>{const s=w.querySelector('select[data-k="'+k+'"]');s.value=v;s.dispatchEvent(new Event('change',{bubbles:true}));await tick();return s.value===v};
 const okC=await pickIn(cw,'m','gpt-6-luna')&&await pickIn(cw,'e','high');
 check('the menu changes the Codex model and effort under the same keys as the single pickers',okC&&localStorage.getItem('agentchat.model.codex')==='gpt-6-luna'&&localStorage.getItem('agentchat.effort.codex')==='high');
 check('the button shows the new choice',cw.textContent.includes('GPT-6-Luna')&&cw.textContent.includes('high'));
 closeMenus();const aw=btns[2];aw.querySelector('button').click();await tick();
 const okA=await pickIn(aw,'m','gemini-4-neon')&&await pickIn(aw,'e','low');
 check('the Antigravity menu keeps model and level apart and stores the joined slug',okA&&localStorage.getItem('agentchat.model.antigravity')==='gemini-4-neon-low'&&aw.textContent.includes('Gemini 4 Neon'));
 closeMenus();ultraSet(true);
 const before=sent.length;$('#text').value='to all three';await send(false);await tick();
 const by=a=>sent.slice(before).find(b=>b.agent===a)||{};
 check('a 여러 모델 send carries what the menus picked',sent.length-before===3&&by('codex').model==='gpt-6-luna'&&by('codex').effort==='high'&&by('antigravity').model==='gemini-4-neon-low'&&by('claude').model==='opus'&&by('claude').effort==='high'&&by('claude').ultracode===true,sent.slice(before));
 ultraSet(false);
 setAgent('codex');await tick();
 check('the single Codex pickers show the same stored choice',$('#model').value==='gpt-6-luna'&&$('#effort').value==='high');
 state.meta.settings.defaults={...state.meta.settings.defaults,codex:{model:'gpt-6.3-astra',effort:'high'}};
 const choose=(el,value)=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}))};
 choose($('#model'),'');choose($('#effort'),'persistent');
 check('persistent is selectable on the configured default',agentBody('codex','task').effort==='persistent');
 choose($('#model'),'gpt-6.2-sol');
 check('a model with no persistent hides it and drops the selection',!Array.from($('#effort').options).some(o=>o.value==='persistent')&&agentBody('codex','task').effort!=='persistent');
 choose($('#model'),'gpt-6.3-astra');choose($('#effort'),'persistent');
 setAgent('both');await tick();
 const multiEff=$('#multiPick .mpw[data-a="codex"] select[data-k="e"]');
 check('the multi-model picker sends persistent for explicit 6.3',multiEff?.value==='persistent'&&agentBody('codex','task').effort==='persistent');
 setAgent('antigravity');await tick();
 check('the single Antigravity pickers show the same stored choice',$('#model').value==='gemini-4-neon'&&$('#effort').value==='low');
 check('a long model name is cut, the whole of it in the title',$('#model').getBoundingClientRect().width<170&&/Gemini 4 Neon/.test($('#model').title));
 // The same browser instance sees a replacement CLI catalog, including a new
 // effort, a model with no effort flag and a changed Claude alias.
 setAgent('claude');
 localStorage.setItem('agentchat.leadRoster',JSON.stringify({mode:'manual',workers:[
   {agent:'codex',model:'new/model:1',effort:'deep.v3',role:'Proof'},
   {agent:'claude',model:'opus',effort:'high',resolvedModel:'old-opus'}
 ]}));
 const ready=()=>until(()=>$('#leadDialog').open&&!$('#leadRefresh').disabled&&!$('#leadDialog .leadScroll').hidden);
 const pickLead=(root,k,v)=>choose($(root+' [data-key="'+k+'"]'),v);
 const worker1='#leadRoster .leadRow:first-child',worker2='#leadRoster .leadRow:last-child';
 $('#leadBtn').click();await ready();
 check('missing saved model and changed alias block Apply',$('#leadApply').disabled&&document.querySelectorAll('#leadRoster [aria-invalid="true"]').length>=2);
 $('#leadDialog input[value="auto"]').click();
 check('stale manual slots do not block automatic mode',!$('#leadApply').disabled);
 $('#leadDialog input[value="manual"]').click();
 testCatalog.codex.push({slug:'new/model:1',name:'Next',levels:['deep.v3','auto-next']});
 testCatalog.claude.push({slug:'nova',id:'nova-5',name:'Nova 5',levels:['extended-3']});
 testCatalog.claude.push({slug:'swift',id:'swift-1',name:'Swift',levels:[]});
 testCatalog.antigravity.push({slug:'new-gemini-focus',family:'new-gemini',effort:'focus',name:'New Gemini (Focus)'});
 $('#leadRefresh').click();await ready();
 check('a refresh restores a valid saved option and keeps its role',$(worker1+' [data-key="model"]').value==='new/model:1'&&$(worker1+' [data-key="effort"]').value==='deep.v3'&&$(worker1+' input').value==='Proof');
 pickLead(worker2,'model','swift');
 check('an empty effort list is not replaced with other levels',$(worker2+' [data-key="effort"]').disabled&&$(worker2+' [data-key="effort"]').value==='');
 pickLead(worker2,'agent','antigravity');pickLead(worker2,'model','new-gemini');
 pickLead('#leadChoice','model','nova');pickLead('#leadChoice','effort','extended-3');
 check('replacement clears the warning and enables Apply',!$('#leadApply').disabled&&!$('#leadError').textContent);
 $('#leadApply').click();await tick();
 const goal=agentBody('claude','test');
 check('new lead and worker options are submitted unchanged',goal.model==='nova'&&goal.effort==='extended-3'&&goal.command?.resolvedModel==='nova-5'&&goal.command?.workers?.[0].effort==='deep.v3'&&goal.command.workers[1].model==='new-gemini-focus',goal);
 testCatalog.codex.at(-1).levels=['auto-next'];
 $('#leadEdit').click();await ready();
 check('removing only a level also blocks Apply',$('#leadApply').disabled&&$(worker1+' [data-key="effort"]').getAttribute('aria-invalid')==='true');
 pickLead(worker1,'effort','auto-next');
 check('one explicit replacement unlocks the same roster',!$('#leadApply').disabled);
 $('#leadDialog input[value="auto"]').click();$('#leadApply').click();await tick();
 const automatic=agentBody('claude','test');
 check('auto has the selected lead and no stale roster',automatic.command?.mode==='auto'&&!automatic.command.workers&&automatic.effort==='extended-3',automatic);
 testCatalog.claude=testCatalog.claude.filter(x=>x.slug!=='nova');
 await loadMeta();
 check('a disappearing lead does not turn into a default request',agentBody('claude','test').model==='nova'&&$('#model').value==='nova');
 $('#leadEdit').click();await ready();
 check('a missing lead blocks both modes',$('#leadApply').disabled&&$('#leadChoice [data-key="model"]').getAttribute('aria-invalid')==='true');
 $('#leadCancel').click();$('#leadOff').click();
 check('no browser errors',testErrors.length===0,testErrors);
}catch(e){results.push({name:W+'px: test exception',ok:false,info:String(e&&e.stack||e)})}
parent.postMessage({width:W,results},'*');
})();
</script>`;
// one frame at a time: the frames share one origin, so one localStorage
const harness = '<!doctype html><meta charset="utf-8"><pre id="bar-result">waiting</pre>' +
  `<script>const frames=${JSON.stringify(FRAMES)},got=[];
  const next=()=>{const fr=frames[got.length];if(fr===undefined){document.getElementById('bar-result').textContent=JSON.stringify(got.flatMap(g=>g.results));return}
    const f=document.createElement('iframe');f.title='Fixture '+fr.w+' '+fr.lang;f.width=fr.w;f.height=820;f.src='/chat?w='+fr.w+'&lang='+fr.lang+'#c=bar-chat';document.body.appendChild(f)};
  addEventListener('message',e=>{got.push(e.data);next()});next()</script>`;

async function main() {
  const server = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    const send = (type, body) => { res.setHeader('Content-Type', type + '; charset=utf-8'); res.end(body); };
    if (u === '/') return send('text/html', harness);
    const en = /[?&]lang=en\b/.test(req.url);
    if (u === '/chat') return send('text/html', page.replace('<script src="/i18n.js">', `<script src="/i18n.js?lang=${en ? 'en' : 'ko'}">`).replace('<script>', pre + '<script>').replace('</body>', driver + '</body>'));
    if (u === '/chat-ui.css') return send('text/css', fs.readFileSync(path.join(web, 'chat-ui.css'), 'utf8'));
    if (u === '/chat-ui.js') return send('application/javascript', fs.readFileSync(path.join(web, 'chat-ui.js'), 'utf8'));
    if (u === '/i18n.js') return send('application/javascript', (en ? `window.__I18N_BOOT=${JSON.stringify({ lang: 'en', dict: EN })};\n` : '') + fs.readFileSync(path.join(web, 'i18n.js'), 'utf8'));
    res.statusCode = 404; res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'composer-bar-test-'));
  try {
    const chrome = process.env.CHROME_BIN || path.join(process.env.ProgramFiles || '', 'Google', 'Chrome', 'Application', 'chrome.exe');
    const { stdout } = await promisify(execFile)(chrome, ['--headless=new', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--hide-scrollbars',
      '--user-data-dir=' + profile, '--window-size=1400,900', '--virtual-time-budget=30000', '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/'],
      { windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    const m = stdout.match(/<pre id="bar-result">([\s\S]*?)<\/pre>/);
    if (!m || m[1] === 'waiting') throw Error('the browser checks did not finish');
    const results = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
    for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.info !== undefined ? ' ' + JSON.stringify(r.info).slice(0, 400) : ''));
    const bad = results.filter(r => !r.ok).length;
    console.log(bad ? bad + ' check(s) failed' : 'all ' + results.length + ' checks passed');
    if (bad) process.exitCode = 1;
  } finally {
    server.close();
    if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('composer-bar-test-')) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
