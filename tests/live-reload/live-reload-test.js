'use strict';

// Exercise the real listener, queue, ACP permissions and page cache in a private copy.
// An unanswered approval holds the first turn open without relying on a long sleep.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { startTestServer } = require('../shared-conversation/instance');

const root = path.resolve(__dirname, '../..');
const port = 47896;
const base = 'http://127.0.0.1:' + port;
const header = { 'X-Agent-Chat': '1' };

async function call(url, body, status = 200, headers = header) {
  const response = await fetch(base + url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  const data = await response.text();
  assert.equal(response.status, status, url + ' returned ' + response.status + ' ' + data.slice(0, 200));
  return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(data) : data;
}

async function until(find, what) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = find();
    if (value) return value;
    await sleep(25);
  }
  assert.fail('Timed out waiting for ' + what);
}

function listen() {
  const events = [];
  let error;
  const req = http.get(base + '/api/events', res => {
    res.setEncoding('utf8');
    let buffer = '';
    res.on('data', chunk => {
      buffer += chunk;
      const parts = buffer.split('\n\n');
      buffer = parts.pop();
      for (const part of parts) {
        const match = /^event: (.+)\ndata: (.+)$/.exec(part);
        if (!match) continue;
        try { events.push({ type: match[1], data: JSON.parse(match[2]) }); }
        catch (e) { error = e; }
      }
    });
    res.on('error', e => { error = e; });
    res.on('end', () => { error = new Error('Unexpected end of event stream'); });
  });
  req.on('error', e => { error = e; });
  const all = (type, id) => events.filter(e => e.type === type && (!id || e.data.jobId === id));
  return {
    all, close: () => req.destroy(),
    wait: (type, id) => until(() => {
      if (error) throw error;
      return all(type, id)[0]?.data;
    }, type + ' ' + (id || '')),
  };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-reload-'));
  const app = path.join(dir, 'app'), cwd = path.join(dir, 'work');
  const serverFile = name => path.join(app, 'src/server', name);
  const page = path.join(app, 'web/chat.html'), runner = serverFile('turn-runner.js');
  const host = serverFile('session-state.js');
  const send = (agent, mode, text) => call('/api/send', { agent, mode, text, cwd, resume: false });
  const streams = [];
  let server, closed, output = '';
  try {
    for (const name of ['src', 'hooks', 'web', 'package.json', 'package-lock.json']) {
      fs.cpSync(path.join(root, name), path.join(app, name), { recursive: true });
    }
    fs.mkdirSync(cwd);
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'state/webchat-sessions.json'), JSON.stringify({
      byFolder: {}, settings: { autoName: false, snapshots: false, codexRunner: 'exec', parallel: 1 },
    }));
    fs.writeFileSync(path.join(dir, 'state/usage.jsonl'), JSON.stringify({
      ts: new Date().toISOString(), agent: 'codex', model: 'gpt-6.3-astra', input: 1000000, cached: 0, cache_write: 0, output: 0,
    }) + '\n');
    fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({
      delay: { antigravity: 100, codex: 100 },
      acpAsks: [{ kind: 'execute', name: 'run_command', rawInput: { CommandLine: 'echo test' } }],
    }));

    // The fixture sets all three CLI paths, the log, the state directory and an empty home.
    const env = { SHARED_TEST_DIR: dir, FAKE_ACP: '1', NODE_PATH: path.join(root, 'node_modules'),
      WORK_VERSIONS_DISABLE: '1', AGENTCHAT_LANG: process.env.AGENTCHAT_LANG || 'ko' };
    for (const key of ['PATH', 'PATHEXT', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    server = startTestServer(serverFile('live-view.js'), port, { cwd: app, env });
    closed = new Promise(resolve => server.on('close', resolve));
    for (const pipe of [server.stdout, server.stderr]) pipe.on('data', data => { output += data; });
    await until(() => {
      assert.equal(server.exitCode, null, 'Test server failed to start');
      return output.includes(base);
    }, 'the isolated listener');
    async function generation(number) {
      const status = await call('/api/reload');
      assert.equal(status.ok, true);
      assert.equal(status.pid, server.pid);
      assert.equal(status.generation, number);
    }
    await generation(1);
    const first = (await call('/api/entries')).build;
    assert.match(first, /^[a-f0-9]{10}$/);
    assert.ok((await call('/')).includes('data-acc-build="' + first + '"'));
    await call('/api/reload?check=1', undefined, 403, {});
    assert.equal((await call('/api/reload?check=1')).pending, null);
    const astraCost = async () => (await call('/api/usage?days=7')).models.find(m => m.model === 'gpt-6.3-astra').cost;
    assert.equal(await astraCost(), 8);
    const stream = listen();
    streams.push(stream);
    await stream.wait('jobs.snapshot');
    const old = await send('antigravity', 'safe', 'keep this approval open');
    const card = await stream.wait('approval.ask', old.jobId);
    assert.equal((await stream.wait('job.start', old.jobId)).reloadMarker, undefined);
    const queued = await send('antigravity', 'readonly', 'waiting at the limit');
    assert.equal((await stream.wait('job.queued', queued.jobId)).reason, 'limit');
    await call('/api/restart', { force: true }, 409);

    const originalPage = fs.readFileSync(page, 'utf8');
    const originalRunner = fs.readFileSync(runner, 'utf8');
    const originalHost = fs.readFileSync(host);
    const changed = originalRunner.replace(/function startEvent\(job\) \{\s*return \{/, '$& reloadMarker: 2,');
    assert.notEqual(changed, originalRunner);
    const marker = '<!-- candidate page -->';
    fs.appendFileSync(page, marker);
    fs.writeFileSync(runner, changed);
    await call('/api/reload', {}, 403, {});
    await call('/api/reload', {}, 403, { ...header, Origin: 'https://example.com' });
    fs.appendFileSync(host, '\n// changed boot module\n');
    assert.equal((await call('/api/reload', {}, 409)).code, 'restart_required');
    fs.writeFileSync(host, originalHost);
    fs.appendFileSync(runner, '\nfunction (\n');
    assert.equal((await call('/api/reload', {}, 422)).code, 'invalid_candidate');
    // Valid JavaScript with an incompatible factory must fail before a real turn uses it.
    const incomplete = changed.replace('return { preStartNote, flushPreNotes }', 'return { preStartNote }');
    assert.notEqual(incomplete, changed);
    fs.writeFileSync(runner, incomplete);
    assert.equal((await call('/api/reload', {}, 422)).code, 'invalid_candidate');
    await generation(1);
    assert.ok(!(await call('/')).includes(marker));
    fs.writeFileSync(runner, changed);

    const result = await call('/api/reload', {});
    assert.equal(result.ok, true);
    assert.equal(result.changed, true);
    assert.equal(result.pid, server.pid);
    assert.equal(result.generation, 2);
    assert.ok((await call('/')).includes(marker));
    assert.equal((await call('/api/reload', {})).changed, false);
    await generation(2);
    await call('/api/restart', { force: true }, 409);

    // Reconnection and the original stream must both see the same jobs and pending card.
    const replay = listen();
    streams.push(replay);
    assert.deepEqual((await replay.wait('jobs.snapshot')).active.sort(), [old.jobId, queued.jobId].sort());
    assert.equal((await replay.wait('approval.ask', old.jobId)).id, card.id);
    assert.equal((await replay.wait('job.queued', queued.jobId)).reason, 'limit');
    const fresh = await send('codex', 'readonly', 'run on the new version');
    assert.equal((await stream.wait('job.start', fresh.jobId)).reloadMarker, 2);
    assert.equal((await stream.wait('job.done', fresh.jobId)).ok, true);
    assert.equal(stream.all('job.done', old.jobId).length, 0);
    assert.equal(stream.all('job.start', queued.jobId).length, 0);
    const meta = await call('/api/meta');
    assert.deepEqual(meta.running.antigravity, [old.jobId]);
    assert.equal(meta.queued.antigravity, 1);

    assert.equal((await call('/api/approval/decide', { id: card.id, allow: false })).ok, true);
    const done = await stream.wait('job.done', old.jobId);
    assert.equal(done.ok, true);
    assert.match(done.finalText, /execute:deny/);
    assert.equal((await stream.wait('job.start', queued.jobId)).reloadMarker, 2);
    assert.equal((await stream.wait('job.done', queued.jobId)).ok, true);
    await replay.wait('job.done', queued.jobId);
    for (const job of [old, queued, fresh]) {
      assert.equal(stream.all('job.start', job.jobId).length, 1);
      for (const view of streams) assert.equal(view.all('job.done', job.jobId).length, 1);
    }
    assert.equal((await call('/api/meta')).busy, '');
    assert.deepEqual((await call('/api/approval/list')).pending, []);

    // Reverting to the first version must actually load it again, including its page.
    fs.writeFileSync(page, originalPage);
    fs.writeFileSync(runner, originalRunner);
    assert.equal((await call('/api/reload', {})).changed, true);
    await generation(3);
    assert.ok(!(await call('/')).includes(marker));
    const reverted = await send('codex', 'readonly', 'run after reverting');
    assert.equal((await stream.wait('job.start', reverted.jobId)).reloadMarker, undefined);
    assert.equal((await stream.wait('job.done', reverted.jobId)).ok, true);
    // Reproduce a new conversation waiting behind four unrelated turns. The
    // conditional change is also used by single-machine upgrade scripts.
    await call('/api/setting', { parallel: 4 });
    const pending = [];
    for (let n = 0; n < 5; n++) pending.push(await send('antigravity', 'safe', 'approval ' + n));
    const fifth = pending[4];
    assert.equal(fifth.reason, 'limit');
    assert.equal((await stream.wait('job.queued', fifth.jobId)).reason, 'limit');
    await call('/api/setting', { parallel: 'unlimited', ifParallel: 3 }, 409);
    assert.equal((await call('/api/meta')).queued.antigravity, 1);
    const saved = await call('/api/setting', { parallel: 'unlimited', ifParallel: 4 });
    assert.equal(saved.settings.parallel, 'unlimited');
    const waiting = await Promise.all(pending.map(job => stream.wait('approval.ask', job.jobId)));
    const open = await call('/api/meta');
    assert.equal(open.queued.antigravity, 0);
    assert.deepEqual(open.running.antigravity.sort(), pending.map(job => job.jobId).sort());
    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'state/webchat-sessions.json'), 'utf8'));
    assert.equal(stored.settings.parallel, 'unlimited');
    await call('/api/setting', { parallel: 1, ifParallel: 'unlimited' });
    assert.equal((await call('/api/meta')).running.antigravity.length, 5);
    for (const item of waiting) await call('/api/approval/decide', { id: item.id, allow: false });
    for (const job of pending) {
      assert.equal((await stream.wait('job.done', job.jobId)).ok, true);
      assert.equal(stream.all('job.start', job.jobId).length, 1);
    }
    // A price-only edit must revalue existing records without reloading the ledger.
    const rates = serverFile('usage-rates.js'), table = fs.readFileSync(rates, 'utf8');
    const before = (await call('/api/entries')).build;
    fs.writeFileSync(rates, table.replace('[8, 0.4, 40]', '[-1, 0.4, 40]'));
    assert.equal((await call('/api/reload', {}, 422)).code, 'invalid_candidate');
    assert.equal((await call('/api/reload?check=1')).pending.action, 'retry');
    assert.equal(await astraCost(), 8);
    fs.writeFileSync(rates, table.replace('[8, 0.4, 40]', '[9, 0.4, 40]'));
    const priceUpdate = await call('/api/reload', {});
    await generation(4);
    assert.equal(await astraCost(), 9);
    const after = (await call('/api/entries')).build;
    assert.notEqual(before, after);
    assert.equal(priceUpdate.pageBuild, after);
    assert.equal((await call('/api/reload', {})).pageBuild, after);
    assert.ok((await call('/')).includes('data-acc-build="' + after + '"'));
    assert.equal((await call('/api/reload?check=1')).pending, null);
    console.log('Live reload passed across four generations including rate changes, with one listener and five independent approvals');
  } catch (e) {
    console.error(output.slice(-1500));
    throw e;
  } finally {
    for (const stream of streams) stream.close();
    if (server && server.exitCode === null) server.kill();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
