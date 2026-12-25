'use strict';
// Playwright's page list excludes Chrome action popups. Use Chrome's own
// toolbar action and the popup's page target in this disposable test browser.
const assert = require('node:assert/strict');
const { setTimeout: pause } = require('node:timers/promises');

async function until(fn, label, ms = 16000) {
  const end=Date.now()+ms;
  do {
    const value=await fn();
    if (value) return value;
    await pause(55);
  } while (Date.now()<end);
  throw Error('Timed out waiting for '+label);
}

async function toolbar(context,worker,tab) {
  await tab.bringToFront();
  const id=new URL(worker.url()).host;
  const url='chrome-extension://'+id+'/panel.html';
  const session=await context.browser().newBrowserCDPSession();
  const targets=async type=>(await session.send('Target.getTargets',{filter:[{type}]})).targetInfos;
  const {targetId}=await until(async()=>(await targets('tab')).find(t=>t.url===tab.url()),'active tab');
  const count=await worker.evaluate(async()=>(await chrome.windows.getAll()).length);
  await session.send('Extensions.triggerAction',{id,targetId});
  const target=await until(async()=>(await targets('page')).find(t=>t.url===url),'native popup');
  const {sessionId}=await session.send('Target.attachToTarget',{targetId:target.targetId,flatten:false});
  let serial=0,closed=false;
  const pending=new Map();
  session.on('Target.receivedMessageFromTarget',event=>{
    if (event.sessionId!==sessionId) return;
    const msg=JSON.parse(event.message);
    const waiter=pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.error || msg.result?.exceptionDetails) waiter.reject(Error(msg.error?.message || msg.result.exceptionDetails.exception?.description));
    else waiter.resolve(msg.result.result.value);
  });
  session.on('Target.detachedFromTarget',event=>{
    if (event.sessionId!==sessionId) return;
    closed=true;
    for (const req of pending.values()) req.reject(Error('Popup closed unexpectedly'));
    pending.clear();
  });
  const evaluate=(fn,arg)=>new Promise((resolve,reject)=>{
    if (closed) return reject(Error('Popup already closed'));
    const id=++serial;
    const expression='('+fn.toString()+')('+JSON.stringify(arg)+')';
    pending.set(id,{resolve,reject});
    session.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({
      id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true,userGesture:true}
    })}).catch(reject);
  });
  async function waitForSelector(selector,options={}) {
    const hidden=options.state==='hidden';
    try {
      return await until(()=>evaluate(({selector,hidden})=>{
        const node=document.querySelector(selector);
        return !!node?.getClientRects().length!==hidden;
      },{selector,hidden}),selector,options.timeout);
    } catch (e) {
      if (!closed) console.error('Popup state:',await evaluate(()=>[document.body.dataset.state,document.body.innerText.slice(0,500)]));
      throw e;
    }
  }
  const click=async selector=>{
    await waitForSelector(selector);
    await until(()=>evaluate(sel=>{
      const el=document.querySelector(sel);
      if (!el || el.disabled) return false;
      el.scrollIntoView({block:'center'});
      el.click();
      return true;
    },selector),'click '+selector);
  };
  const isChecked=selector=>evaluate(sel=>document.querySelector(sel)?.checked,selector);
  const isEnabled=selector=>evaluate(sel=>!!document.querySelector(sel+':enabled'),selector);
  const innerText=selector=>evaluate(sel=>document.querySelector(sel)?.innerText,selector);
  const input=(selector,value,event)=>evaluate(({selector,value,event})=>{
    const el=document.querySelector(selector);
    el.value=value;
    el.dispatchEvent(new Event(event,{bubbles:true}));
  },{selector,value,event});
  const locator=sel=>({
    waitFor:options=>waitForSelector(sel,options),click:()=>click(sel),
    fill:value=>input(sel,value,'input'), selectOption:value=>input(sel,value,'change'),
    inputValue:()=>evaluate(s=>document.querySelector(s).value,sel),
    textContent:()=>evaluate(s=>document.querySelector(s).textContent,sel),
    isVisible:()=>evaluate(s=>!!document.querySelector(s)?.getClientRects().length,sel),
    isHidden:()=>evaluate(s=>!document.querySelector(s)?.getClientRects().length,sel),
    isDisabled:async()=>!await isEnabled(sel),innerText:()=>innerText(sel),
    count:()=>evaluate(s=>document.querySelectorAll(s).length,sel),
    getAttribute:name=>evaluate(([s,n])=>document.querySelector(s).getAttribute(n),[sel,name])
  });
  const close=async()=>{
    if (!closed) {
      await evaluate(()=>{setTimeout(()=>window.close(),1);}).catch(()=>{});
      await until(()=>closed,'closed popup');
    }
    await session.detach();
  };
  await waitForSelector('body[data-state]');
  assert.equal(await evaluate(()=>chrome.extension.getViews({type:'popup'}).includes(window)),true);
  assert.equal(await worker.evaluate(async()=>(await chrome.windows.getAll()).length),count);
  assert.equal(await evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'popup horizontal overflow');
  const size=await evaluate(()=>[innerWidth,innerHeight,document.body.offsetWidth]);
  if (process.env.PROBE_SIZE) console.log('POPUP',size);
  assert(size[0]>=370 && size[0]<=430 && size[1]<=600,'toolbar dimensions '+size);
  return {
    evaluate,click,isChecked,isEnabled,innerText,locator,waitForSelector,close,url:()=>url,isClosed:()=>closed,
    check:async sel=>{ if (!await isChecked(sel)) await click(sel); },
    uncheck:async sel=>{ if (await isChecked(sel)) await click(sel); },
    waitTitle:async text=>{
      try { await until(async()=>await innerText('#title')===text,text); }
      catch (err) { console.error('Popup title',await innerText('#title')); throw err; }
    }
  };
}
module.exports={toolbar,until};
