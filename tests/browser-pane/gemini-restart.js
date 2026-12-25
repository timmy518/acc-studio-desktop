'use strict';
// Disposable, fully intercepted Chrome for Testing. No live profiles or HTTP server.
// Exercise actual session storage across separate browser processes and
// verify no reconnect on another account, or after an explicit disconnect.
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'acc-gemini-restart-'));
const profile=path.join(tmp,'test-profile'),ext=path.join(tmp,'extension');
const host='https://acc.example.org',site='https://gemini.google.com/app';
fs.cpSync(path.resolve(__dirname,'../../chrome-extension'),ext,{recursive:true});
const mf=path.join(ext,'manifest.json');
const manifest=JSON.parse(fs.readFileSync(mf,'utf8'));
manifest.host_permissions=[host+'/*','https://gemini.google.com/*'];
fs.writeFileSync(mf,JSON.stringify(manifest));
async function boot(phase,account,delay) {
 const c=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,chromiumSandbox:true,locale:'en-US',
  serviceWorkers:'allow',args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--enable-unsafe-extension-debugging',
  '--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']});
 c.setDefaultTimeout(15000);
 let opened=0,polled=0,errors=[],foreign=[],changed=[];
 c.on('weberror',e=>errors.push(e.error().message));
 await c.route('**/*',async route=>{
  const url=route.request().url();
  if(url.startsWith('chrome-extension://'))return route.continue();
  if(url===host+'/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html data-acc-chrome="v1" data-acc-gemini="demo"><body>ACC mock</body></html>'});
  if(url===host+'/api/browser/tabs')return route.fulfill({json:{chrome:true,control:true}});
  if(url===host+'/api/gemini-web'){
    const {op,autoApprove}=route.request().postDataJSON();
    if(op==='openAccount'){
      opened++;
      if(autoApprove!==true)changed.push('lost opt-in');
      return route.fulfill({json:{ok:true,link:randomUUID(),key:randomUUID(),autoApprove}});
    }
    if(op==='pollAccount'){polled++;return route.fulfill({json:{ok:true,state:'ready'}})}
    if(op!=='closeAccount')changed.push(op);
    return route.fulfill({json:{ok:true,state:'offline'}});
  }
  if(url===site)return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><p>Gemini fixture</p><script>setTimeout(()=>{document.body.innerHTML=\'<a aria-label="Google Account ('+account+'@example.org)">Account</a><rich-textarea><div contenteditable="true"></div></rich-textarea>\'},'+delay+');</script></body></html>'});
  if(!url.endsWith('favicon.ico'))foreign.push(new URL(url).origin);
  return route.abort();
 });
 const check=async(fn,ms=15000)=>{const end=Date.now()+ms;do{const value=await fn();if(value)return value;await sleep(100)}while(Date.now()<end);throw Error('Timeout '+String(fn))};
 try{
  const worker=c.serviceWorkers()[0]||await c.waitForEvent('serviceworker');
  const press=page=>require('./toolbar').toolbar(c,worker,page);
  const popup=()=>worker.evaluate(async()=>(await chrome.runtime.getContexts({contextTypes:['POPUP']})).length);
  const badge=()=>worker.evaluate(()=>chrome.action.getBadgeText({}));
  const acc=c.pages()[0]||await c.newPage();
  const google=await c.newPage();
  if(phase===1) {
    await acc.goto(host+'/');
    const register=await press(acc);await register.click('#enable');await register.waitForSelector('#forget');await register.close();
    await google.goto(site);
    await google.waitForSelector('rich-textarea div');
    const w=await press(google);
    assert.equal(await w.isChecked('#autoApprove'),false);
    await w.check('#restoreAccount');await w.check('#autoApprove');await w.click('#account');
    await w.waitForSelector('body[data-state=ready]');
    await check(async()=>await w.evaluate(async()=>!!(await chrome.storage.local.get('acc.gemini.restore.v1'))['acc.gemini.restore.v1']));
    assert.equal(opened,1);assert.equal(await popup(),1);
    await w.close();
    await check(()=>polled>=2);
    const baseline=polled;
    await sleep(32500);
    assert(polled-baseline>=15,'background Gemini polling stopped while the popup was closed');
    assert.equal(opened,1);
    assert.equal(await popup(),0);
    assert.equal(await badge(),'ON');
    console.log('PASS consent in disposable browser, with the extension action ready at first click');
  }else{
    const binding=await worker.evaluate(async()=>!!(await chrome.storage.local.get('acc.gemini.restore.v1'))['acc.gemini.restore.v1']);
    assert.equal(binding,phase!==4);
    await google.goto(site);
    await acc.goto(host+'/');
    if(phase===3){
      await check(()=>polled>=1,20000);
      assert.equal(await popup(),0);
      assert.equal(await badge(),'ON');
      const win=await press(google);
      await win.waitForSelector('body[data-state=ready]');
      assert.equal(await win.isChecked('#autoApprove'),true);
      await check(()=>polled>=1);
      assert.equal(opened,1);assert.equal(await popup(),1);
      await win.close();
      await google.reload();await sleep(1650);
      assert.equal(await popup(),0);assert.equal(opened,1);
      const last=await press(google);
      await last.click('#end');
      await check(()=>last.evaluate(async()=>!(await chrome.storage.local.get('acc.gemini.restore.v1'))['acc.gemini.restore.v1']));
      console.log('PASS same account with slow editor reconnects exactly once with the explicit auto-approval setting');
    }else{
      await google.waitForSelector('rich-textarea div');await sleep(4400);
      assert.equal(opened,0);assert.equal(await popup(),0);
      console.log('PASS no reconnect after restart for '+(phase===2?'a different account':'explicit disconnect'));
    }
  }
  assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);assert.deepEqual(changed,[]);
 }finally{await c.close()}
}
(async()=>{
 await boot(1,'first',0);await boot(2,'other',0);await boot(3,'first',4800);await boot(4,'first',0);
 console.log('PASS four browser starts, original profile persisted, all requests intercepted and no message sent');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5});
});
