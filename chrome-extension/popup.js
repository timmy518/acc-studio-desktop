'use strict';

// An action popup can disappear at any time. It contains no long-lived
// connections or credentials and always starts with a fresh worker snapshot.
const el = id => document.getElementById(id);
const lang = el('lang');
const T = (ko,en) => lang.value==='ko' ? ko : en;
lang.value=(globalThis.chrome?.i18n?.getUILanguage?.() || navigator.language).startsWith('ko') ? 'ko':'en';
let port, model, previous;
function send(type,fields={}) {
  if (!model || !port) return;
  try { port.postMessage({type,id:model.id,reviewId:model.data.reviewId,...fields}); }
  catch { offline(); }
}
function offline() {
  port=null;
  el('sessions').parentElement.hidden=true;
  el('indicator').textContent='Chrome';
  el('view').replaceChildren();
  const message=document.createElement('main');
  message.textContent=T('확장 아이콘을 다시 누르세요.','Click the extension icon again.');
  el('view').append(message);
}
function draw(next) {
  const mount=next.id!==model?.id || next.kind!==model?.kind;
  previous=model;
  model=next;
  const {kind,id,list,here,data:d}=model;
  if (mount) {
    el('view').replaceChildren(el(kind+'View').content.cloneNode(true));
    document.body.dataset.kind=kind;
  }
  document.body.dataset.state=d.state;
  document.documentElement.lang=lang.value;
  lang.setAttribute('aria-label',T('언어','Language'));
  const picker=el('sessions');
  picker.setAttribute('aria-label',T('연결 선택','Select connection'));
  const entries=list.map(x=>new Option((x.review ? T('승인 대기 · ','Review · '):'')+x.label,x.id));
  if (!list.some(x=>x.id===id)) entries.unshift(new Option(T('현재 탭','Current tab'),id));
  if (!here && id && !d.ended) entries.push(new Option(T('현재 탭 연결','Connect current tab'),'current'));
  picker.replaceChildren(...entries);
  picker.value=id;
  picker.parentElement.hidden=entries.length<2;
  const count=list.filter(x=>x.review).length;
  el('indicator').textContent=count ? T('승인 대기 '+count,count+' to review') :
    list.length ? T('연결 '+list.length,list.length+' active') : 'Chrome';
  el('indicator').dataset.tone=count?'review':list.length?'active':'';
  if (kind==='gemini') drawGemini(d,mount);
  else drawTab(d,mount);
  if (mount || d.reviewId && previous?.data?.reviewId!==d.reviewId) {
    window.scrollTo(0,0);
    if (d.reviewId) el(kind==='gemini'?'deny':'reject').focus({preventScroll:true});
  }
}
el('sessions').onchange=e=>send('switch',{to:e.target.value});
lang.onchange=()=>{if (model) draw(model);};
async function openToolbar() {
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if (!tab || tab.incognito) return offline();
  let grants=[];
  try { grants=Object.keys(localStorage).filter(k=>k.startsWith('acc.tab.allow.') && localStorage.getItem(k)==='1'); }
  catch { /* No earlier grants are available. */ }
  port=chrome.runtime.connect({name:'toolbar'});
  port.onDisconnect.addListener(()=>{void chrome.runtime.lastError; offline();});
  port.onMessage.addListener(m=>{
    if (m.migrated) {
      for (const k of grants) localStorage.removeItem(k);
    } else draw(m);
  });
  port.postMessage({type:'open',tabId:tab.id,windowId:tab.windowId,grants});
  // A person can spend longer than a worker idle interval reading setup or
  // retrieving a manual code. Only ping while that transient view is open.
  setInterval(()=>{ if (model && !model.data.active && !model.data.ended) send('view'); },15000);
}
if (location.protocol==='chrome-extension:' && chrome.extension.getViews({type:'popup'}).includes(window)) openToolbar().catch(offline);
