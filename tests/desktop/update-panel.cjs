'use strict';
// Exercise the exact documents embedded by the desktop build. Use a disposable
// headless browser over its private pipe. No server, installation or real profile.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { render } = require('../../desktop/render');
const path = require('node:path');

(async () => {
  const executablePath = process.env.CHROME_BIN || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
  const browser = await chromium.launch({executablePath, headless:true});
  let count = 0;
  try {
    for (const lang of ['ko','en']) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => {
        window.sent = [];
        window.chrome.webview = { postMessage: msg => window.sent.push(msg), addEventListener() {} };
      });
      await page.goto('data:text/html;charset=utf-8;base64,' + Buffer.from(render(lang)).toString('base64'));
      const mock = { reset:true, panel:true, connected:true, port:47863, own:true, version:'1.9.18' };
      const base = { enabled:true, automatic:true, engine:'available', engineVersion:'1.9.19', engineKey:'engine-42',
        app:'available', appVersion:'0.6.1', appKey:'app-2', installed:true };
      async function state(updates, s = {}) {
        await page.evaluate(data => {
          window.showDesktop(data);
          document.querySelector('#updates').open = true;
        }, { ...mock, ...s, updates:{...base,...updates} });
      }
      for (const [width,height] of [[680,520],[760,720],[900,720],[1366,900]]) {
        await page.setViewportSize({width,height});
        for (const engine of ['manual','checking','downloading','current','applied','available','restart','dependencies','rollback','error']) {
          for (const installed of [true,false]) {
            const app = ['applied','restart','current'].includes(engine) ? 'ready' : engine === 'error' ? 'error' : 'available';
            await state({engine,app,installed});
            const result = await page.evaluate(() => {
              const q = id => document.getElementById(id);
              const panel = q('updates');
              const buttons = [...panel.querySelectorAll('button')].filter(b=>b.offsetWidth);
              const bounds = panel.getBoundingClientRect();
              const rects = buttons.map(b=>b.getBoundingClientRect());
              return {
                english: !/[가-힣]/.test(panel.innerText),
                scroll:document.documentElement.scrollWidth > innerWidth,
                overflow: rects.some(r=>r.right>bounds.right || r.left<bounds.left || r.bottom>bounds.bottom),
                overlap: rects.some((r,i)=>rects.some((b,j)=>i!==j && b.left<r.right && b.right>r.left && b.top<r.bottom && b.bottom>r.top)),
                action:q('engineAction').offsetWidth>0, check:q('checkUpdates').disabled,
              };
            });
            assert.deepEqual(result, { english:lang==='en', scroll:false, overflow:false, overlap:false,
              action:['available','restart'].includes(engine),check:['checking','downloading'].includes(engine) },
              [lang,width,engine,app,installed].join(' ') + ' ' + JSON.stringify(result));
            count++;
          }
        }
      }
      await state({engine:'rollback'});
      assert.equal(await page.locator('#engineUpdate').innerText(),
        lang === 'ko' ? '업데이트에 문제가 있어 이전 버전으로 돌아갔습니다.' : 'An update failed. The previous version is back in use.');
      await state({});
      const send = async selector => {
        await page.locator(selector).click({timeout:2500});
        return page.evaluate(()=>window.sent.pop());
      };
      assert.deepEqual(await send('#updateAuto'),{action:'updateAutomatic',automatic:false});
      assert.deepEqual(await send('#engineAction'),{action:'updateEngine',updateKey:'engine-42'});
      assert.deepEqual(await send('#checkUpdates'),{action:'updateCheck'});
      assert.deepEqual(await send('#appAction'),{action:'updateApp',updateKey:'app-2'});
      await state({engine:'restart'});
      assert.deepEqual(await send('#engineAction'),{action:'updateRestart',updateKey:'engine-42'});
      for (const remote of [null,'https://studio.example.org/']) {
        await state({}, {own:false,remote});
        for (const sel of ['#engineRow','#autoRow','#engineAction']) assert.ok(await page.locator(sel).isHidden());
        assert.ok(await page.locator('#appAction').isVisible());
      }
      await state({enabled:false,app:'idle',engine:null});
      assert.ok(await page.locator('#updateAuto').isDisabled() && await page.locator('#checkUpdates').isDisabled());
      await state({}, {asking:'notifications',number:3});
      assert.ok(await page.locator('#updates').isHidden());
      await state({}, {panel:false});
      assert.ok(await page.locator('#settingsBtn.notice').isVisible());
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('PASS ' + count + ' desktop update layouts, two languages, native requests and connection modes');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
