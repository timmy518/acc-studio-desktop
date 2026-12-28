'use strict';
// Real SSE, a real browser session and the app-server fixture. No account,
// personal browser profile, real model, shared log or fixed port.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { startTestServer } = require('../shared-conversation/instance');
const { agentKeyWait } = require('../shared-conversation/agent-key');
const app = path.resolve(process.argv[2] || path.join(__dirname, '../../src/server/live-view.js'));
const st = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-prompts-'));
const work = path.join(st, 'work');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const logFile = name => path.join(st, name + '.jsonl');
function lines(name) {
  return fs.existsSync(logFile(name)) ? fs.readFileSync(logFile(name), 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
}
async function until(fn, ms = 12000) {
  const end = Date.now() + ms;
  do { const v = await fn(); if (v) return v; await sleep(60); } while (Date.now() < end);
  throw Error('Timed out: ' + String(fn).slice(0, 180));
}
async function run() {
  const socket = require('node:net').createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port, base = 'http://127.0.0.1:' + port;
  await new Promise(resolve => socket.close(resolve));
  fs.mkdirSync(work);
  const cfg = { codexCatalog:[{ model:'gpt-test', isDefault:true, supportedReasoningEfforts:[{reasoningEffort:'medium'}] }], recordChoices: true, delay: { codex:120000, claude:120000 }, inbox: { claude:120000 }, codexInteractions: [
    { id:'progress', text:'Normal progress', phase:'commentary' },
    { id:'notice', text:'Working in the background.', delivery:'async', questions:null },
    { id:'choice', text:'One view fits on a phone.\nWhich view?', delivery:'async', questions:[{ title:'Which view?', options:['Cards', 'List <b>view</b>'] }] },
  ] };
  fs.writeFileSync(path.join(st, 'fake.json'), JSON.stringify(cfg));
  const env = { ...process.env, SHARED_TEST_DIR: st, CLAUDE_SESSIONS_DIR:path.join(st,'sessions'), HOME: st, USERPROFILE: st, LOCALAPPDATA: st, AGENTCHAT_LANG: 'ko',
    WORK_VERSIONS_DISABLE:'0', WORK_TRACK_ONLY:'1', CLAUDE_AUTO_UPDATE:'0', AGENT_CHAT_SANDBOX_DISABLE:'1' };
  for (const k of ['AGENT_CHAT_JOB','AGENT_CHAT_PORT','AGENT_CHAT_KEY','AGENT_CHAT_CONV','AGENTS_PROJECT_MAP','LIVE_VIEW_PROXY','LIVE_VIEW_TOKEN']) delete env[k];
  const server = startTestServer(app, port, { cwd: st, stdio: ['ignore','pipe','pipe'], env });
  let log = '', browser, page;
  server.stdout.on('data', b => { log += b; });
  server.stderr.on('data', b => { log += b; });
  const errors = [];
  try {
    await until(() => log.includes(':' + port), 25000);
    browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || path.join(process.env.ProgramFiles || 'C:\\Program Files','Google/Chrome/Application/chrome.exe'), headless:true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
    page = await context.newPage();
    page.setDefaultTimeout(11000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(() => window.pageEvents?.readyState === 1 && !!state.meta);
    const api = async (route, data, expected = 200) => {
      const result = await page.evaluate(async ({ route, data }) => {
        const res = await fetch(route, { method:data ? 'POST':'GET', headers: { 'Content-Type':'application/json','X-Agent-Chat':'1' }, body:JSON.stringify(data) });
        return [res.status, await res.json()];
      }, { route, data });
      assert.equal(result[0], expected, route + ' ' + JSON.stringify(result[1]));
      return result[1];
    };
    await api('/api/setting', { codexRunner:'appserver', parallel:'unlimited' });
    // Give the conversation a completed turn, just as the conversation list expects.
    fs.writeFileSync(path.join(st, 'fake.json'), JSON.stringify({ delay:{ claude:100 } }));
    const seed = await api('/api/send', { agent:'claude', cwd:work, text:'Seed', resume:false, mode:'safe' });
    const seedJob = await until(async () => {
      const j = await api('/api/job?id=' + seed.jobId);
      return j.status === 'done' && j;
    });
    const conversation = seedJob.root;
    assert.ok(seedJob.ok && conversation);
    fs.writeFileSync(path.join(st, 'fake.json'), JSON.stringify(cfg));
    const launch = await api('/api/send', { agent:'codex', model:'gpt-test', effort:'medium', cwd:work, text:'Compare views', sessionId:conversation, mode:'safe' });
    const jobId = launch.jobId;
    assert.ok(jobId, JSON.stringify(launch));
    const key = await agentKeyWait(st, jobId);
    if (!key) throw Error('Test turn did not reach fake CLI ' + JSON.stringify(await api('/api/job?id=' + jobId)).slice(-600));
    const post = (route, data) => fetch(base + route, { method:'POST', headers:{ 'X-Agent-Chat':'1','X-Agent-Key':key,'Content-Type':'application/json' }, body:JSON.stringify({ ...data, jobId }) });
    const tool = (name, args) => new Promise((resolve, reject) => {
      const hook = path.resolve(path.dirname(app), '../../hooks/agentchat-mcp.js');
      const child = require('node:child_process').execFile(process.execPath, [hook], {
        windowsHide:true, timeout:25000, cwd:st,
        env:{ ...env, AGENT_CHAT_JOB:jobId, AGENT_CHAT_KEY:key, AGENT_CHAT_PORT:String(port),
          AGENT_CHAT_PIPE:'', AGENT_CHAT_SETTINGS:'1', AGENT_CHAT_COMMAND:'' }
      }, (err, stdout) => {
        if (err) return reject(err);
        try { resolve(JSON.parse(JSON.parse(stdout).result.content[0].text)); } catch (e) { reject(e); }
      });
      child.stdin.end(JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:args}}) + '\n');
    });
    const tray = page.locator('#promptTray'), question = tray.locator('.question'), notice = tray.locator('.notice');
    await question.waitFor();
    await notice.waitFor();
    assert.equal(await tray.locator('section').count(), 2);
    assert.equal(await page.locator('.card.approval').count(), 0);
    assert.equal((await api('/api/job?id=' + jobId)).status, 'running');
    const id = await question.getAttribute('data-prompt');
    const answer = { jobId, id, answers:[{ indices:[1] }] };
    assert.equal((await post('/api/user-prompts/answer', answer)).status, 403);
    assert.equal((await post('/api/user-prompts/list', {})).status, 403);
    await api('/api/user-prompts/answer', { ...answer, jobId:'wrong' }, 410);
    await api('/api/user-prompts/answer', { ...answer, answers:[{ indices:[99] }] }, 400);
    await api('/api/user-prompts/answer', { jobId, id, allow:true }, 400);
    assert.equal(lines('fake-steers').length, 0);
    console.log('PASS notices do not block or become approvals, agent keys and invalid choices cannot answer');
    await notice.locator('.up-close').click();
    await notice.waitFor({state:'detached'});
    await page.reload();
    await question.waitFor();
    assert.equal(await question.getAttribute('data-prompt'), id);
    assert.equal(await notice.count(), 0);
    assert.equal(await question.locator('.up-intro').innerText(), 'One view fits on a phone.');
    assert.equal((await question.innerText()).split('Which view?').length, 2);
    assert.equal(await question.locator('.up-option b').count(), 0);
    assert.equal(await question.locator('[aria-pressed=true]').count(), 0);
    await question.locator('.up-toggle').click();
    assert.equal(await question.locator('.up-body').isVisible(), false);
    await question.locator('.up-toggle').click();
    const second = await context.newPage();
    second.setDefaultTimeout(11000);
    second.on('pageerror', e => errors.push(e.message));
    await second.goto(base);
    const mirrored = second.locator('#promptTray .question');
    await mirrored.waitFor();
    assert.equal(await mirrored.getAttribute('data-prompt'), id);
    await page.bringToFront();
    await question.locator('.up-option').nth(1).click();
    await mirrored.waitFor({ state:'detached' });
    await second.close();
    await question.waitFor({state:'detached'});
    const [first] = await until(() => lines('fake-steers').length === 1 && lines('fake-steers'));
    assert.equal(first.job, jobId);
    assert.equal(first.turn, 'U1');
    assert.match(first.text, /List <b>view<\/b>/);
    assert.ok(!first.text.includes('Cards'));
    assert.ok(first.text.includes('Which view?'), 'include the matching question for simultaneous prompts');
    await api('/api/user-prompts/answer', answer, 410);
    console.log('PASS one desktop click after reload reaches the original turn once and clears the other tab');
    await page.setViewportSize({width:360,height:740});
    const draft = page.locator('#text');
    await draft.fill('Draft in the composer');
    const pending = post('/api/agent/ask_user', { questions: [
      { title:'Choose two', multiSelect:true, options:['Alpha','Beta','Gamma'] },
      { title:'Name?', options:null }
    ] }).then(r => r.json());
    await question.waitFor();
    assert.ok(await draft.evaluate(el => document.activeElement === el));
    await question.locator('.up-option').first().tap();
    await question.locator('.up-option').last().tap();
    assert.equal(await question.locator('.up-send').isDisabled(), true);
    await question.locator('.up-text').last().fill('직접 답변');
    assert.ok((await question.locator('.up-option').first().boundingBox()).height >= 44);
    assert.ok(await tray.evaluate(t => t.scrollWidth <= t.clientWidth + 1));
    await page.route('**/api/user-prompts/answer', route => route.abort(), { times: 1 });
    await question.locator('.up-send').tap();
    await question.locator('.up-error').waitFor();
    assert.equal(await question.locator('[aria-pressed=true]').count(), 2);
    assert.equal(await question.locator('.up-text').last().inputValue(), '직접 답변');
    assert.equal(await draft.inputValue(), 'Draft in the composer');
    await question.locator('.up-send').tap();
    assert.deepEqual(await pending, { ok:true, answers:[['Alpha','Gamma'],['직접 답변']] });
    assert.equal(lines('fake-steers').length, 1);
    await question.waitFor({ state:'detached' });
    console.log('PASS mobile tap, multiple choices and typed input, no second delivery');
    const single = tool('ask_user', { questions:[{title:'Continue?', options:['Yes','No']}] });
    await question.locator('.up-option').first().tap();
    assert.deepEqual(await single, { ok:true, answers:[['Yes']] });
    await question.waitFor({ state:'detached' });
    const skip = post('/api/agent/ask_user', { questions:[{ title:'Optional', options:['A','B'] }] }).then(r => r.json());
    await question.locator('.up-skip').tap();
    assert.equal((await skip).ok, false);
    // An independent test sender uses the same helper routes as a live Claude.
    const sourceText='Please keep the publication setting';
    const sender = (await api('/api/send', { agent:'claude', cwd:work, text:sourceText, resume:false, mode:'safe' })).jobId;
    assert.ok(sender);
    const skey=await agentKeyWait(st,sender);
    assert.ok(skey,'other test job started');
    const request = async (route, extra, bearer = skey, id = sender) => {
      const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Agent-Chat':'1','X-Agent-Key':bearer},body:JSON.stringify({jobId:id,...extra})});
      const data=await r.json();
      assert(r.ok,route+' HTTP '+r.status+' '+JSON.stringify(data).slice(0,160));
      return data;
    };
    const noteBody='I finished checking 12 orders.';
    const other=await request('/api/agent/note',{conversation,message:noteBody});
    assert.ok(other.ok && other.delivered_live?.length===1,JSON.stringify(other));
    const live = page.locator('#live-'+jobId);
    const nrow = live.locator('.send-row[data-channel=note]');
    await nrow.waitFor();
    await until(()=>nrow.first().innerText().then(t=>t.includes(noteBody)));
    assert.equal(await nrow.count(),1);
    assert.equal(await live.locator('.tools').innerText().then(t=>t.split(noteBody).length),2);
    assert.equal(await page.locator('#list .card.note').filter({hasText:noteBody}).count(),0);
    assert.equal(await page.locator('#promptTray .notice').filter({hasText:noteBody}).count(),0);
    assert.equal(lines('handoff').filter(e=>e.summary.includes(noteBody)).length,1);
    const msg=await request('/api/agent/send',{conversation,as_user_instruction:true,agent:'codex',message:sourceText});
    assert.ok(msg.ok&&msg.as_user_instruction,JSON.stringify(msg));
    await live.locator('.send-row[data-channel=instruction]').waitFor();
    assert.equal((await live.locator('.send-row[data-channel=instruction]').count()),1);
    const back=await request('/api/agent/reply',{id:msg.messageId,message:'Confirmed and continuing.'},key,jobId);
    assert.ok(back.ok,JSON.stringify(back));
    await page.locator('#live-'+sender+' .send-row[data-channel=answer]').waitFor();
    const q=await request('/api/agent/send',{conversation,agent:'codex',message:'Is the second test finished?'});
    assert.ok(q.ok,JSON.stringify(q));
    await live.locator('.send-row[data-channel=question]').waitFor();
    assert.equal(await tray.locator('section').count(),0);
    const outgoingQuestion = page.locator('#live-'+sender+' .send-row[data-channel=question] .send-text');
    await until(async () => (await outgoingQuestion.allTextContents()).includes('Is the second test finished?'));
    assert.equal(await outgoingQuestion.count(),1);
    const ack=await request('/api/agent/reply',{id:q.messageId,message:'Finished.'},key,jobId);
    assert.ok(ack.ok);
    await page.reload();
    const archive = live.locator('.send-archive');
    await archive.locator('.send-row[data-channel=note]').waitFor({state:'attached'});
    assert.equal(await nrow.isVisible(),false);
    assert.equal(await live.locator('.tools > .send-pair').count() <= 2,true);
    await archive.locator('summary').tap();
    await nrow.waitFor();
    await live.locator('.send-row[data-channel=question]').waitFor();
    // The second answer may be delivered after the reload. Both jobs
    // recover the full pair, replacing receipts without adding inputs.
    const source = page.locator('#live-' + sender);
    for (const card of [live, source]) {
      await until(async () => (await card.locator('.send-pair').count()) === 2);
      assert.deepEqual(await card.locator('.send-pair .send-text').allTextContents(), [
        sourceText, 'Confirmed and continuing.', 'Is the second test finished?', 'Finished.',
      ]);
    }
    assert.equal(await live.locator('.send-row').count(),5);
    assert.equal(await source.locator('.send-row').count(),4);
    assert.equal(lines('handoff').filter(e => e.inboxJob).length,5);
    assert.equal(await nrow.count(),1);
    assert.equal(await nrow.locator('.send-text').textContent(),noteBody);
    assert.equal(await live.locator('.tools').innerText().then(t=>t.split(noteBody).length),2);
    assert.equal(await page.locator('#list .card.note').filter({hasText:noteBody}).count(),0);
    assert.equal(await tray.locator('section').count(),0);
    console.log('PASS live note + original relay + question with two replies, no duplicate body, no alert after reload');
    const claudeQuestion=request('/api/approval/ask',{tool_name:'AskUserQuestion',input:{questions:[{question:'Select output',header:'Output',options:[{label:'A'},{label:'B'}],multiSelect:false}]}});
    await question.locator('.up-option').last().tap();
    const response=await claudeQuestion;
    assert.equal(response.behavior,'allow',JSON.stringify(response));
    assert.deepEqual(response.updatedInput.answers,{'Select output':'B'});
    assert.equal((await api('/api/approval/list')).pending.length,0);
    console.log('PASS Claude choice returned to its own input request without an approval');
    await until(() => lines('fake-steers').length === 4);

    assert.equal((await tool('notify_user', { message:'No action needed' })).ok, true);
    await notice.waitFor();
    assert.equal(await notice.locator('.up-intro').innerText(), 'No action needed');
    const waiting = post('/api/agent/ask_user', { questions:[{ title:'Stop?', options:['Keep','Cancel'] }] }).then(r => r.json());
    await question.waitFor();
    const expired = await question.getAttribute('data-prompt');
    await api('/api/stop', { jobId });
    await question.waitFor({ state:'detached' });
    assert.equal((await waiting).ok, false);
    await api('/api/user-prompts/answer', { ...answer, id:expired }, 410);
    assert.deepEqual((await api('/api/user-prompts/list', {})).pending, []);
    assert.equal(lines('fake-steers').length, 4);
    // Once the recipient is gone, the next turn still needs one plain note.
    const offline = 'Please keep this for later.';
    const saved = await request('/api/agent/note', { conversation, message:offline });
    assert.ok(saved.ok && !saved.delivered_live && !saved.pending_live);
    const row = page.locator('#list .send-row[data-channel=note]').filter({hasText:offline});
    await row.waitFor();
    await page.reload();
    await row.waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await row.getAttribute('data-inbox-job'), null);
    const entries = lines('handoff').filter(e => e.summary.includes(offline));
    assert.equal(entries.length, 1);
    assert.equal(entries[0].role, 'note');
    assert.equal(entries[0].summary, offline);
    assert.equal(entries[0].promptSource.kind, 'peer');
    assert.equal(await tray.locator('section').count(), 0);
    assert.equal(lines('fake-steers').length, 4);
    await api('/api/stop', { jobId:sender });
    console.log('PASS idle conversation keeps exactly one AI note across reloads');
    assert.deepEqual(errors, []);
    console.log('PASS skip, cancellation, expiration and stale responses');
  } catch (e) {
    console.error(log.slice(-1400), errors);
    throw e;
  } finally {
    await browser?.close();
    server.kill();
    if (server.exitCode == null) await Promise.race([new Promise(r => server.once('exit',r)),sleep(1500)]);
    if (path.dirname(st) === os.tmpdir() && path.basename(st).startsWith('acc-prompts-')) fs.rmSync(st, {recursive:true,force:true,maxRetries:5});
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
