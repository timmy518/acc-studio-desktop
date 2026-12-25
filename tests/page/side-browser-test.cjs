'use strict';
// The side pane's 「브라우저」 tabs (web/side-browser.js) in headless Chrome: the real page and its styles, the browser's API faked
// (the picture is a real multipart stream of one PNG frame from this script's server), no model turns, no Chrome.
// Runs the page in iframes: 1366, 1000 and 390 px in Korean on a window of this PC, 1366 and 390 px as another device (view only),
// and 1366 px in English. It checks:
//   - the pane's menu offers 「새 브라우저 탭」; an address typed into the tab and Enter opens it (POST /api/browser/open with the
//     tab's own key), the picture is drawn, the page is given the tab's size;
//   - a click on the picture goes to the page at the same place (0..1 of the picture), keys with their text, a finished Korean
//     syllable as text, a paste as text; the tab's title, the back button and the model's 「계속」 follow the server's events;
//   - a tab the server already has (opened by the model or another window) appears by itself; × closes it on the server;
//   - the tabs belong to conversations: the open request names the one on screen; a tab of another conversation stays out of sight,
//     its wait_user marks that conversation instead of opening the pane, and the mark goes when the wait is over;
//   - another device: 보기 전용 is shown, the address cannot be changed, a click sends nothing, the ⚙ switch cannot be changed there;
//   - ⚙ 「옆 패널」 has the switch for other devices, asking once before it turns it on;
//   - 390 px: the tab takes the whole screen and nothing is wider than the screen; English words in English;
//   - a PC without a browser (and here without terminals): the 「옆 패널」 group of ⚙ is hidden, heading included.
// Usage: node tests/page/side-browser-test.cjs [path to a live-view.js]
// The fixture (startFixture) is also used by the screenshot script: require this file and call it.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http'), zlib = require('node:zlib');
const { execFile } = require('node:child_process'), { promisify } = require('node:util');
const { readPage, webDirFor } = require('./read-page');
const RUNS = [{ w: 1366, mode: 'pc', lang: 'ko' }, { w: 1000, mode: 'pc', lang: 'ko' }, { w: 390, mode: 'pc', lang: 'ko' }, { w: 1366, mode: 'ro', lang: 'ko' }, { w: 390, mode: 'ro', lang: 'ko' }, { w: 1366, mode: 'pc', lang: 'en' }, { w: 1366, mode: 'off', lang: 'ko' }];

// a PNG of w x h: a plain page with a dark bar on top (enough to see it was drawn)
function png(w, h) {
  const rows = [];
  for (let y = 0; y < h; y++) { const row = Buffer.alloc(1 + w * 3, y < 48 ? 0x30 : 0xf4); row[0] = 0; rows.push(row); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

function pre(mode) {
  const local = mode !== 'ro', avail = mode !== 'off';
  return `<script>
window.testErrors=[];window.addEventListener('error',e=>testErrors.push(e.message));
localStorage.clear();
window.posts=[];window.fakeTabs=[];window.testSettings={};
window.testConvs=[{root:'web-chat',members:['web-chat'],agents:['claude'],latest:{claude:'web-chat'},agent:'claude',name:'Browser',cwd:'C:/work',project:'work',last_ts:'2026-12-10T10:00:00Z',webchat:true}];
window.testEntries=[{ts:'2026-12-10T09:59:00.000Z',agent:'claude',role:'user',session_id:'web-chat',cwd:'C:/work',project:'work',summary:'로그인 화면을 열어 줘'},
  {ts:'2026-12-10T10:00:00.000Z',agent:'claude',role:'assistant',session_id:'web-chat',cwd:'C:/work',project:'work',summary:'옆 패널에 열었습니다.'}];
window.EventSource=class{constructor(){this.h={};window.testES=this}addEventListener(n,f){(this.h[n]=this.h[n]||[]).push(f)}close(){}emit(n,d){for(const f of this.h[n]||[])f({data:JSON.stringify(d)})}};
window.fetch=async(url,opts)=>{
 let data={},status=200;const body=opts&&opts.body?JSON.parse(opts.body):null;
 if(opts&&opts.method==='POST')posts.push({url,body});
 if(url==='/api/sessions')data={sessions:testConvs};
 else if(url==='/api/meta')data={folders:[],defaultCwd:'C:/work',settings:testSettings,sessions:{},local:${local},agy:true,models:{claude:[{slug:'',name:'기본'}],claudeEfforts:[],codex:[],codexLevels:[],antigravity:[]},browser:{available:${avail},name:'Chrome',control:${local},remote:false}};
 else if(url.startsWith('/api/entries'))data={entries:testEntries};
 else if(url.startsWith('/api/browser/tabs'))data={available:${avail},name:'Chrome',chrome:${local}||!!testSettings.sidePane?.remoteBrowser,control:${local}||!!testSettings.sidePane?.remoteBrowser,remote:!!(testSettings.sidePane&&testSettings.sidePane.remoteBrowser),max:6,tabs:fakeTabs};
 else if(url==='/api/browser/open'){if(!${local}){status=403;data={ok:false,code:'view-only',error:'보기 전용'}}else{const t={id:'b'+(fakeTabs.length+1),url:'https://example.com/',title:'',loading:true,canBack:false,canForward:false,w:800,h:600,req:body.req||'',conv:body.conv||'',sleeping:false};fakeTabs.push(t);data={ok:true,url:t.url,tab:t}}}
 else if(url==='/api/browser/chrome-pair')data={ok:true,id:'test',code:'fake-code',state:'waiting'};
 else if(url==='/api/browser/chrome-status')data=window.accountStatus||{ok:true,state:'idle'};
 else if(url==='/api/browser/close'){window.fakeTabs=fakeTabs.filter(t=>t.id!==body.tab);data={ok:true}}
 else if(url.startsWith('/api/browser/'))data={ok:true};
 else if(url==='/api/setting'){if(body.sidePane)testSettings.sidePane=body.sidePane;data={ok:true,settings:testSettings}}
 return {ok:status<400,status,json:async()=>data,text:async()=>JSON.stringify(data)};
};
</script>`;
}

const driver = `<script>
(async()=>{
const results=[];const W=innerWidth;const Q=new URLSearchParams(location.search),MODE=Q.get('mode'),LANG=Q.get('lang');const tag=W+'px '+MODE+' '+LANG+': ';
const check=(name,ok,info)=>results.push({name:tag+name,ok:!!ok,info:ok?undefined:info});
const tick=(ms)=>new Promise(r=>setTimeout(r,ms||40));
const until=async(fn,what)=>{for(let i=0;i<150;i++){try{if(fn())return true}catch(e){}await tick()}throw Error('timed out: '+(what||fn))};
const P=()=>document.getElementById('sidePanel');
const host=()=>document.querySelector('#sidePanel .sp-host:not([hidden]):not(.sp-empty)');
const activeTab=()=>document.querySelector('#sidePanel .sp-tab[aria-selected="true"]');
const tabsN=()=>document.querySelectorAll('#sidePanel .sp-tab').length;
const shownEl=el=>!!el&&getComputedStyle(el).display!=='none'&&el.getBoundingClientRect().width>0;
const last=op=>posts.filter(p=>p.url==='/api/browser/'+op).pop();
const inputs=()=>posts.filter(p=>p.url==='/api/browser/input').flatMap(p=>p.body.events);
const ko=LANG!=='en';
try{
 if(MODE==='off'){
   await until(()=>typeof state!=='undefined'&&state.meta&&state.convsReady&&window.SidePane&&window.SideBrowser&&SideBrowser.state.info,'page ready');
   document.getElementById('settingsBtn').click();await tick(120);
   check('no browser and no terminals: ⚙ hides the 「옆 패널」 group, heading included',!shownEl(document.getElementById('spHead'))&&!shownEl(document.getElementById('spBrowserRow'))&&!shownEl(document.getElementById('spTermRow')),[document.getElementById('spHead').style.display]);
   document.getElementById('settingsClose').click();SidePane.show();await tick();
   document.getElementById('sidePaneMenuBtn').click();await tick(80);
   check('and the pane\\'s menu offers no browser tab',![...document.querySelectorAll('#sidePaneMenu .mi')].some(b=>/브라우저/.test(b.textContent)));
   check('no browser errors',testErrors.length===0,testErrors);
   throw 'done';
 }
 await until(()=>typeof state!=='undefined'&&state.meta&&state.convsReady&&window.SidePane&&window.SideBrowser&&SideBrowser.state.registered,'page ready');
 await selectConv(testConvs[0]);
 check('the browser kind is registered when the server has a browser',SideBrowser.state.info.available===true);
 // the settings switch
 document.getElementById('settingsBtn').click();await tick(80);
 const row=document.getElementById('spBrowserRow'),box=document.getElementById('spRemoteBrowser');
 const head=[...document.querySelectorAll('#settingsPanel h3')].find(h=>h.textContent===(ko?'옆 패널':'Side pane'));
 check('⚙ has the 「옆 패널」 group with the switch for other devices',!!head&&shownEl(head)&&shownEl(row)&&row.textContent.includes(ko?'다른 기기에서 브라우저 조작 허용':'Allow driving the browser from other devices'),row&&row.textContent);
 check('its note is written in the page, like the terminal row\\'s, and the terminal row stays hidden without terminals',row.querySelector('.is').textContent.length>40&&/이 PC에서 연 창에서만 바꿀 수 있습니다|Only a window opened on this PC can change this/.test(row.querySelector('.is').textContent)&&!shownEl(document.getElementById('spTermRow')),row.textContent);
 if(MODE==='pc'&&W===1366&&ko){
   check('on this PC the switch can be changed, and it is off at first',!box.disabled&&!box.checked);
   box.click();await until(()=>document.querySelector('.ask [data-a="yes"]'),'ask box');
   check('turning it on asks once',/로그인을 그대로/.test(document.querySelector('.ask').textContent));
   document.querySelector('.ask [data-a="yes"]').click();
   await until(()=>last('../setting')||posts.some(p=>p.url==='/api/setting'),'saved');
   const sp=posts.filter(p=>p.url==='/api/setting').pop();
   check('then it is stored on the server',sp&&sp.body.sidePane&&sp.body.sidePane.remoteBrowser===true,sp);
   box.click();await until(()=>posts.filter(p=>p.url==='/api/setting').length===2,'off');
   check('turning it off asks nothing',posts.filter(p=>p.url==='/api/setting').pop().body.sidePane.remoteBrowser===false&&!document.querySelector('.ask [data-a="yes"]'));
 }
 if(MODE==='ro')check('another device cannot change the switch',box.disabled&&/이 PC에서 연 창에서만|Only a window opened on this PC/.test(box.title),box.title);
 document.getElementById('settingsClose').click();
 // Remote pairing follows server state even in an already open menu.
 SidePane.show();await tick();
 const chromeItem=()=>[...document.querySelectorAll('#sidePaneMenu .mi')].find(b=>b.textContent.startsWith(ko?'Chrome 탭 연결':'Connect a Chrome tab'));
 if(MODE==='ro'){
   document.getElementById('sidePaneMenuBtn').click();await tick(80);
   check('no remote Chrome entry before local opt-in',!chromeItem());
   const d=document.documentElement.dataset;
   check('no conversation exposed to the extension while view only',d.accChrome==='v1'&&!d.accConversation);
   testSettings.sidePane={remoteBrowser:true};await SideBrowser.refresh();await tick();
   check('a live opt-in adds the Chrome menu item',!!chromeItem());
   check('the extension sees the selected conversation',d.accConversation===testConvs[0].root);
   chromeItem().click();await tick();
   const create=document.querySelector('.sb-chrome-actions .sb-go');
   check('the remote Chrome tab has no PC-only warning',!!create&&activeTab().querySelector('.sp-lo').hidden);
   check('the current extension can be downloaded here',document.querySelector('.sb-extension')?.getAttribute('href')==='/api/browser/chrome-extension.zip');
   d.accReady='v1';await tick();
   const readyBox=document.querySelector('.sb-chrome');
   check('the active login shows auto-connect readiness without creating a code',readyBox.classList.contains('is-ready')&&readyBox.querySelector('ol').hidden&&!last('chrome-pair'));
   check('ready devices see the next step ahead of the manual fallback',!create.classList.contains('sb-go')&&readyBox.querySelector('.sb-chrome-info').nextElementSibling===readyBox.querySelector('.sb-extension'));
   const chromeTab=SidePane.tabs().find(t=>t.type==='chrome');
   window.accountStatus={ok:true,id:'bound',account:true,managed:true,state:'connected',origin:'https://example.com'};
   await chromeTab.data.refresh();await tick();
   check('a signed-in connection replaces setup with the shared site',readyBox.classList.contains('is-linked')&&!readyBox.classList.contains('is-ready')&&readyBox.querySelector('ol').hidden&&readyBox.querySelector('.sb-extension').hidden&&readyBox.querySelector('.sb-chrome-site').textContent==='https://example.com'&&create.hidden);
   window.accountStatus=null;await chromeTab.data.refresh();await tick();
   check('disconnect restores readiness and the download',readyBox.classList.contains('is-ready')&&!readyBox.querySelector('.sb-extension').hidden&&!create.hidden);
   delete d.accReady;await tick();
   check('forgetting the address restores setup instructions',!readyBox.classList.contains('is-ready')&&!readyBox.querySelector('ol').hidden&&create.classList.contains('sb-go'));
   create.click();await tick();
   const field=document.querySelector('.sb-chrome input');
   check('remote window can generate a code',field.value==='fake-code');
   testSettings.sidePane={remoteBrowser:false};await SideBrowser.refresh();await tick();
   check('revocation removes the conversation, code and panel',!d.accConversation&&!field.value&&!field.isConnected&&!SidePane.open('chrome',{}));
   document.getElementById('sidePaneMenuBtn').click();await tick(80);
   check('no Chrome tab appears in new or recently closed entries after revocation',!chromeItem());
   document.getElementById('sidePaneMenuBtn').click();await tick(80);
 }
 // a new tab from the pane's menu
 document.getElementById('sidePaneMenuBtn').click();await tick(80);
 const item=[...document.querySelectorAll('#sidePaneMenu .mi')].find(b=>b.textContent.startsWith(ko?'새 브라우저 탭':'New browser tab'));
 check('the pane\\'s menu offers a new browser tab',!!item,[...document.querySelectorAll('#sidePaneMenu .mi')].map(b=>b.textContent));
 item.click();
 await until(()=>host()&&host().querySelector('.sb-url'),'browser tab');
 const h=host(),url=h.querySelector('.sb-url'),screen=h.querySelector('.sb-screen'),img=h.querySelector('.sb-img');
 check('it is a tab of the pane with an address bar and buttons',activeTab().textContent.includes('◎')&&h.querySelectorAll('.sb-bar button').length===3&&url.placeholder===(ko?'주소를 넣고 Enter':'Type an address and press Enter'),url.placeholder);
 check('the empty tab says what to do',shownEl(h.querySelector('.sb-hint'))&&h.querySelector('.sb-hint').textContent.length>10);
 if(MODE==='ro'){
   check('another device: 보기 전용 is shown and the address cannot be changed',shownEl(h.querySelector('.sp-bar'))&&/보기 전용|View only/.test(h.querySelector('.sp-bar').textContent)&&url.readOnly&&activeTab().querySelector('.sp-lo')&&!activeTab().querySelector('.sp-lo').hidden,h.querySelector('.sp-bar').textContent);
   // a tab the server has shows up, and a click on it sends nothing
   fakeTabs.push({id:'b9',url:'https://example.com/',title:'Example Domain',loading:false,canBack:false,canForward:false,w:800,h:600,conv:'web-chat',sleeping:false});
   testES.emit('browser.tabs',{tabs:fakeTabs});
   await until(()=>[...document.querySelectorAll('#sidePanel .sp-tab')].some(t=>t.textContent.includes('Example Domain')),'server tab');
   [...document.querySelectorAll('#sidePanel .sp-tab')].find(t=>t.textContent.includes('Example Domain')).click();
   await until(()=>host().querySelector('.sb-img').naturalWidth>1,'picture');
   const s2=host().querySelector('.sb-screen'),r=s2.getBoundingClientRect();
   s2.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:r.left+50,clientY:r.top+50,button:0,buttons:1,pointerId:3,pointerType:'mouse'}));
   s2.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:r.left+50,clientY:r.top+50,button:0,buttons:0,pointerId:3,pointerType:'mouse'}));
   await tick(150);
   check('another device sees the picture but a click sends nothing, nor a resize',inputs().length===0&&!last('resize'),posts.map(p=>p.url));
 } else {
   url.value='example.com';
   url.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
   await until(()=>last('open'),'open');
   const op=last('open').body;
   check('Enter opens the address with the tab\\'s own key and the conversation on screen',op.url==='example.com'&&/^new-/.test(op.req)&&!op.tab&&op.conv==='web-chat',op);
   await until(()=>img.naturalWidth>1,'picture');
   check('the picture is drawn from the stream',/\\/api\\/browser\\/stream\\?tab=b1/.test(img.src)&&img.naturalWidth===800&&!shownEl(h.querySelector('.sb-hint')),img.src);
   await until(()=>last('resize'),'resize');
   const rs=last('resize').body,sr=screen.getBoundingClientRect();
   check('the page is given the tab\\'s size',rs.tab==='b1'&&Math.abs(rs.w-sr.width)<=1&&Math.abs(rs.h-sr.height)<=1&&rs.dpr>=1,[rs,sr.width,sr.height]);
   // a click at a quarter across and half down the picture
   const ir=img.getBoundingClientRect(),sc=Math.min(ir.width/800,ir.height/600),cx=ir.left+0.25*800*sc,cy=ir.top+0.5*600*sc;
   screen.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:cx,clientY:cy,button:0,buttons:1,pointerId:2,pointerType:'mouse'}));
   screen.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:cx,clientY:cy,button:0,buttons:0,pointerId:2,pointerType:'mouse'}));
   await until(()=>inputs().some(e=>e.e==='up'),'click sent');
   const dn=inputs().find(e=>e.t==='m'&&e.e==='down'),upE=inputs().find(e=>e.t==='m'&&e.e==='up');
   check('a click goes to the same place of the page',dn&&upE&&Math.abs(dn.x-0.25)<0.01&&Math.abs(dn.y-0.5)<0.01&&dn.b==='left'&&dn.n===1&&upE.b==='left',[dn,upE]);
   const ime=h.querySelector('.sb-ime');
   check('the click gives the keyboard to the tab',document.activeElement===ime);
   ime.dispatchEvent(new KeyboardEvent('keydown',{key:'a',code:'KeyA',keyCode:65,bubbles:true,cancelable:true}));
   ime.dispatchEvent(new KeyboardEvent('keyup',{key:'a',code:'KeyA',keyCode:65,bubbles:true,cancelable:true}));
   ime.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}));
   ime.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',code:'KeyG',keyCode:229,bubbles:true,cancelable:true}));
   ime.dispatchEvent(new CompositionEvent('compositionstart',{data:'',bubbles:true}));
   check('while a Korean syllable is composed it is shown at the bottom of the picture',screen.classList.contains('composing')&&getComputedStyle(ime).opacity==='1');
   ime.dispatchEvent(new CompositionEvent('compositionend',{data:'한',bubbles:true}));
   const dt=new DataTransfer();dt.setData('text/plain','붙여넣은 글');
   ime.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
   await until(()=>inputs().some(e=>e.t==='x'&&e.text==='붙여넣은 글'),'typed');
   const ks=inputs().filter(e=>e.t!=='m');
   check('keys go with their text, the IME key itself does not, the syllable and the paste go as text',ks.length===5&&ks[0].e==='down'&&ks[0].text==='a'&&ks[1].e==='up'&&ks[2].key==='Enter'&&ks[2].text==='\\r'&&ks[3].t==='x'&&ks[3].text==='한'&&ks[4].text==='붙여넣은 글',ks);
   // the server's events
   testES.emit('browser.state',{id:'b1',url:'https://example.com/',title:'Example Domain',loading:false,canBack:true,canForward:false,w:800,h:600,wait:{message:'로그인해 주세요'}});
   await until(()=>activeTab().textContent.includes('Example Domain'),'title');
   check('the page\\'s title becomes the tab\\'s title and back can be pressed',!h.querySelector('.sb-bar button').disabled&&url.value==='https://example.com/');
   const go=[...h.querySelectorAll('.sb-note.wait button')][0];
   check('the model\\'s wait_user shows its message and 「계속」',!!go&&/로그인해 주세요/.test(h.querySelector('.sb-note.wait').textContent)&&go.textContent===(ko?'계속':'Continue'));
   go.click();await until(()=>last('continue'),'continue');
   check('「계속」 tells the server',last('continue').body.tab==='b1');
   h.querySelector('.sb-bar button').click();await until(()=>last('nav'),'nav');
   check('← goes back on the server',last('nav').body.op==='back');
   // a tab the model opened appears by itself, marked until it is looked at
   fakeTabs.push({id:'b2',url:'https://example.org/',title:'Example Org',loading:false,canBack:false,canForward:false,w:800,h:600,by:'model',conv:'web-chat',sleeping:false});
   testES.emit('browser.tabs',{tabs:fakeTabs});
   await until(()=>[...document.querySelectorAll('#sidePanel .sp-tab')].some(t=>t.textContent.includes('Example Org')),'model tab');
   testES.emit('browser.attention',{id:'b2',kind:'open',message:'모델이 옆 패널에 페이지를 열었습니다: example.org'});
   await until(()=>activeTab().textContent.includes('Example Org'),'model tab picked');
   check('a tab the model opened appears and, with the pane open, is shown',activeTab().textContent.includes('Example Org'));
   const n=tabsN();
   activeTab().querySelector('.sp-x').click();
   await until(()=>last('close'),'close');
   check('× closes it on the server',last('close').body.tab==='b2'&&tabsN()===n-1);
   // a tab of another conversation (a model's turn there): out of sight here; its wait marks that conversation, the pane stays
   fakeTabs.push({id:'b3',url:'https://example.net/',title:'Example Net',loading:false,canBack:false,canForward:false,w:800,h:600,by:'model',conv:'other-chat',sleeping:false});
   testES.emit('browser.tabs',{tabs:fakeTabs});
   await until(()=>SidePane.tabs().some(t=>t.args.id==='b3'),'other conversation\\'s tab');
   const b3=SidePane.tabs().find(t=>t.args.id==='b3'),act0=activeTab().textContent,rowTabs=()=>[...document.querySelectorAll('#sidePanel .sp-tab')].filter(t=>shownEl(t));
   check('a tab of another conversation is not in this conversation\\'s tab row',b3.conv==='other-chat'&&!b3.inView()&&!rowTabs().some(t=>t.textContent.includes('Example Net')),rowTabs().map(t=>t.textContent));
   testES.emit('browser.state',{id:'b3',wait:{message:'로그인해 주세요'}});
   testES.emit('browser.attention',{id:'b3',kind:'wait',message:'로그인해 주세요'});
   await tick(120);
   check('its wait_user leaves the pane on this conversation\\'s tab and marks the other conversation',activeTab().textContent===act0&&SidePane.waiting('other-chat')&&!SidePane.waiting('web-chat'),{act:activeTab().textContent,act0});
   testES.emit('browser.state',{id:'b3',wait:null});
   await tick(120);
   check('when the wait is over the mark goes',!SidePane.waiting('other-chat'));
   b3.close();await until(()=>last('close').body.tab==='b3','b3 closed');
   // the picture's stream stops when the tab is not visible
   SidePane.hide();await tick(60);
   check('a hidden tab does not keep its picture stream open',!/\\/api\\/browser\\/stream/.test(img.src));
   SidePane.show();await tick(60);
   check('and opens it again when shown',/\\/api\\/browser\\/stream/.test(img.src));
 }
 const D=document.getElementById('drawer').getBoundingClientRect();
 if(W<=640){
   check('on a phone the browser tab takes the whole screen',Math.abs(D.left)<=1&&Math.abs(D.width-innerWidth)<=1,D);
   const b=host().querySelector('.sb-bar').getBoundingClientRect(),u=host().querySelector('.sb-url').getBoundingClientRect();
   check('the address bar fits, with buttons big enough to press',b.right<=innerWidth+1&&u.width>120&&host().querySelector('.sb-bar button').getBoundingClientRect().height>=34&&parseFloat(getComputedStyle(host().querySelector('.sb-url')).fontSize)>=16,[b.right,u.width]);
   check('nothing in the pane is wider than the screen',P().scrollWidth<=innerWidth+1,P().scrollWidth);
 }
 check('no browser errors',testErrors.length===0,testErrors);
}catch(e){if(e!=='done')results.push({name:tag+'test exception',ok:false,info:String(e&&e.stack||e)})}
parent.postMessage({results},'*');
})();
</script>`;

const harness = '<!doctype html><meta charset="utf-8"><pre id="sb-result">waiting</pre>' +
  `<script>const runs=${JSON.stringify(RUNS)},got=[];
  const next=()=>{const r=runs[got.length];if(!r){document.getElementById('sb-result').textContent=JSON.stringify(got.flatMap(g=>g.results));return}
    const f=document.createElement('iframe');f.width=r.w;f.height=820;f.src='/chat?mode='+r.mode+'&lang='+r.lang+'#c=web-chat';document.body.appendChild(f)};
  addEventListener('message',e=>{got.push(e.data);next()});next()</script>`;

function startFixture({ file, extra = driver } = {}) {
  file = file || path.resolve(__dirname, '..', '..', 'src', 'server', 'live-view.js');
  const web = webDirFor(file), page = readPage(file);
  const dict = JSON.parse(fs.readFileSync(path.join(web, 'i18n', 'en.json'), 'utf8'));
  const frame = png(800, 600);
  const assets = { '/chat-ui.css': 'text/css', '/chat-ui.js': 'application/javascript', '/i18n.js': 'application/javascript', '/side-pane.css': 'text/css', '/side-pane.js': 'application/javascript', '/side-browser.css': 'text/css', '/side-browser.js': 'application/javascript', '/context-usage.js': 'application/javascript' };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    const send = (type, body) => { res.setHeader('Content-Type', type + '; charset=utf-8'); res.end(body); };
    if (p === '/') return send('text/html', harness);
    if (p === '/chat') {
      const en = u.searchParams.get('lang') === 'en';
      const boot = en ? `<script>window.__I18N_BOOT=${JSON.stringify({ lang: 'en', dict })};</script>` : '';
      return send('text/html', page.replace('<script src="/i18n.js">', boot + '<script src="/i18n.js">').replace('<script>', pre(u.searchParams.get('mode')) + '<script>').replace('</body>', extra + '</body>'));
    }
    if (p === '/api/browser/stream') { // one frame, then the stream ends (a headless run waits for open requests)
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' });
      res.write(`--frame\r\nContent-Type: image/png\r\nContent-Length: ${frame.length}\r\n\r\n`); res.write(frame); res.end('\r\n--frame--\r\n');
      return;
    }
    if (assets[p]) return send(assets[p], fs.readFileSync(path.join(web, p.slice(1)), 'utf8'));
    res.statusCode = 404; res.end();
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, url: 'http://127.0.0.1:' + server.address().port })));
}

async function main() {
  const { server, url } = await startFixture({ file: process.argv[2] });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'side-browser-test-'));
  try {
    const chrome = process.env.CHROME_BIN || path.join(process.env.ProgramFiles || '', 'Google', 'Chrome', 'Application', 'chrome.exe');
    const { stdout } = await promisify(execFile)(chrome, ['--headless=new', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--hide-scrollbars',
      '--user-data-dir=' + profile, '--window-size=1400,900', '--virtual-time-budget=40000', '--dump-dom', url + '/'],
      { windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    const m = stdout.match(/<pre id="sb-result">([\s\S]*?)<\/pre>/);
    if (!m || m[1] === 'waiting') throw Error('the browser checks did not finish');
    const results = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
    for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.info !== undefined ? ' ' + JSON.stringify(r.info).slice(0, 400) : ''));
    const bad = results.filter(r => !r.ok).length;
    console.log(bad ? bad + ' check(s) failed' : 'all ' + results.length + ' checks passed');
    if (bad) process.exitCode = 1;
  } finally {
    server.close();
    if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('side-browser-test-')) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { startFixture, png };
