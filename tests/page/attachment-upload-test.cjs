'use strict';
// Exercise a real composer and HTTP server through to the prompt received by a fake CLI.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { startTestServer } = require('../shared-conversation/instance');

async function until(read, label) {
  for (let i = 0; i < 180; i++) {
    if (await read()) return;
    await delay(125);
  }
  throw Error('Timed out waiting for ' + label);
}

async function check(page, base, tmp) {
  for (const route of ['start', 'chunk', 'list', 'cancel']) {
    const rejected = await fetch(base + '/api/upload/' + route, { method: 'POST', body: '{}' });
    assert.equal(rejected.status, 403, route);
  }
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', async d => { errors.push(d.message()); await d.dismiss(); });
  page.setDefaultTimeout(45000);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#newChat').click();
  await page.locator('#text').fill('Check these attachments.');
  const pick = page.locator('#fileIn');
  const mib = 1024 * 1024;
  const sample = path.join(tmp, 'archive.bin');
  const sum = crypto.createHash('sha256');
  for (let i = 0; i < 28; i++) {
    const block = Buffer.alloc(i === 27 ? 19 : mib, i);
    sum.update(block);
    fs.appendFileSync(sample, block);
  }

  // Hold the second piece while this file is partial. Removing it must leave the draft sendable.
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const intercept = async route => {
    if (route.request().headers()['x-upload-offset'] === String(mib)) await gate;
    await route.continue().catch(() => {}); // The cancelled request can disappear before the gate opens.
  };
  await page.route('**/api/upload/chunk', intercept);
  const pending = path.join(tmp, 'uploads.pending');
  try {
    await pick.setInputFiles(sample);
    await page.locator('.fileProgress').filter({ hasText: '3%' }).waitFor();
    assert(await page.locator('#go').isDisabled());
    assert.equal(fs.readdirSync(pending).length, 1);
    const cancelled = page.waitForResponse(r => r.url().endsWith('/api/upload/cancel'));
    await page.locator('.fileChip button').click();
    assert((await cancelled).ok());
    assert.deepEqual(fs.readdirSync(pending), []);
    assert.equal(await page.locator('.fileChip').count(), 0);
    assert(await page.locator('#go').isEnabled());
  } finally {
    resume();
    await page.unroute('**/api/upload/chunk', intercept);
  }

  await pick.setInputFiles(sample);
  await page.waitForFunction(() => document.querySelector('.fileChipSize') && !document.querySelector('.fileProgress'));
  const batch = Array.from({ length: 263 }, (_, i) => 'example-' + i + '.txt');
  await page.evaluate(names => {
    const files = new DataTransfer();
    for (const name of names) files.items.add(new File([name], name, { type: 'text/plain' }));
    document.querySelector('#composer').dispatchEvent(new DragEvent('drop', { dataTransfer: files }));
  }, batch);
  await page.waitForFunction(n => document.querySelectorAll('.fileChip').length === n && !document.querySelector('.fileProgress'), batch.length + 1);
  await page.evaluate(() => {
    const files = new DataTransfer();
    files.items.add(new File([], 'empty.txt'));
    document.querySelector('#text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, cancelable: true }));
  });
  const names = ['archive.bin', ...batch, 'empty.txt'];
  await page.waitForFunction(n => document.querySelectorAll('.fileChip').length === n && !document.querySelector('.fileProgress'), names.length);
  assert.deepEqual(await page.locator('.fileChipName').allTextContents(), names);
  assert(await page.locator('#chips').evaluate(box => box.scrollHeight > box.clientHeight));
  const lists = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/upload/list')) {
      const { offset, files } = request.postDataJSON();
      assert.equal(offset, lists.length);
      lists.push(...files);
    }
  });
  const sent = page.waitForResponse(r => r.url().endsWith('/api/send'));
  await page.locator('#go').click();
  const response = await sent;
  const payload = response.request().postDataJSON();
  assert.equal(payload.fileList.count, names.length);
  const attachments = lists;
  assert.deepEqual(attachments.map(a => a.name), names);
  const dir = fs.realpathSync(path.join(tmp, 'uploads'));
  for (const a of attachments) {
    assert.equal(path.dirname(path.dirname(fs.realpathSync(a.path))), dir);
    const content = fs.readFileSync(a.path);
    if (a.name === 'archive.bin') assert.equal(crypto.createHash('sha256').update(content).digest('hex'), sum.digest('hex'));
    else assert.equal(content.toString(), a.name === 'empty.txt' ? '' : a.name);
  }
  const job = await response.json();
  assert(job.jobId, JSON.stringify(job));
  await until(async () => {
    const current = await (await fetch(base + '/api/job?id=' + job.jobId)).json();
    if (current.status !== 'done') return false;
    assert(current.ok, current.error);
    return true;
  }, 'the fake CLI');
  const prompts = fs.readFileSync(path.join(tmp, 'fake-prompts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const prompt = prompts.find(p => p.job === job.jobId).prompt;
  let last = -1;
  for (const a of attachments) {
    const i = prompt.indexOf(a.path);
    assert(i > last, 'missing or misordered attachment ' + a.name);
    last = i;
  }
  assert.deepEqual(fs.readdirSync(pending), []);
  assert.deepEqual(errors, []);
  console.log('PASS cancel, retry, 27 MiB + 19 bytes, pick/drop/paste and all 265 ordered files at the fake CLI');
}

async function main() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-upload-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE|ANTHROPIC|AGENTS_|CODEX_|AGENT_?CHAT|AGY_|LIVE_VIEW|WORK_)/i.test(key)) delete env[key];
  }
  Object.assign(env, { HOME: tmp, USERPROFILE: tmp, SHARED_TEST_DIR: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, 'cfg'),
    CLAUDE_AUTO_UPDATE: '0', CLAUDE_PROBE_START_MS: '600000' });
  fs.mkdirSync(path.join(tmp, 'work'));
  fs.writeFileSync(path.join(tmp, 'fake.json'), JSON.stringify({ prompts: true }));
  const server = startTestServer(path.join(__dirname, '../../src/server/live-view.js'), port,
    { env, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  let browser, log = '';
  for (const s of [server.stdout, server.stderr]) s.on('data', b => { log = (log + b).slice(-1600); });
  try {
    await until(async () => {
      if (server.exitCode != null) throw Error('Test server exited');
      const res = await fetch(base + '/api/reload', { headers: { 'X-Agent-Chat': '1' } }).catch(() => null);
      if (!res) return false;
      assert.equal((await res.json()).pid, server.pid);
      return true;
    }, 'the isolated server');
    const executablePath = process.env.CHROME_BIN || (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'));
    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage({ viewport: { width: 1120, height: 720 } });
    await check(page, base, tmp);
  } catch (e) {
    console.error(log);
    throw e;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server.exitCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('acc-upload-')) {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
