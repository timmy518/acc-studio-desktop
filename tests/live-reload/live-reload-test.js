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

async function request(url, body, status = 200, headers = header) {
  const response = await fetch(base + url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  const data = await response.text();
  assert.equal(response.status, status, url + ' returned ' + response.status + ' ' + data.slice(0, 200));
  return { headers: response.headers, data };
}

async function call(...args) {
  const { headers, data } = await request(...args);
  return headers.get('content-type')?.includes('application/json') ? JSON.parse(data) : data;
}

async function asset(url, tag, status = 200) {
  const { headers, data } = await request(url, undefined, status, {
    ...header, 'Accept-Encoding': 'identity', ...(tag && { 'If-None-Match': tag }),
  });
  const etag = headers.get('etag');
  assert.ok(etag, 'Missing ETag for ' + url);
  if (status === 304) {
    assert.equal(etag, tag);
    assert.equal(data, '');
  }
  return { data, etag };
}

async function checkPage(build, marker, changed) {
  assert.match(build, /^[a-f0-9]{10}$/);
  assert.equal((await call('/api/entries')).build, build);
  const html = await call('/');
  assert.equal(html.includes(marker), changed);
  assert.ok(html.includes('data-acc-build="' + build + '"'));
  for (const file of ['chat-ui.js', 'chat-ui.css', 'i18n.js']) {
    assert.ok(html.includes('"/' + file + '?acc=' + build + '"'), file);
  }
}

// Fail explicitly when the fixture no longer matches the source under test.
function edit(source, pattern, replacement) {
  const changed = source.replace(pattern, replacement);
  assert.notEqual(changed, source, 'Missing fixture target ' + pattern);
  return changed;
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
    async function generation(number, draining = 0) {
      const status = await call('/api/reload');
      assert.equal(status.ok, true);
      assert.equal(status.pid, server.pid);
      assert.equal(status.generation, number);
      assert.equal(status.draining, draining);
      return status;
    }
    const initial = await generation(1);
    const marker = '<!-- candidate page -->';
    const first = (await call('/api/entries')).build;
    await checkPage(first, marker, false);
    const firstScript = await asset('/chat-ui.js?acc=' + first);
    const firstLanguage = await asset('/i18n.js?acc=' + first);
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
    const waitingBefore = await stream.wait('job.queued', queued.jobId);
    assert.equal(waitingBefore.reason, 'limit');
    assert.equal(waitingBefore.position, 1);
    assert.equal(waitingBefore.queueMarker, undefined);
    await call('/api/restart', { force: true }, 409);

    async function stillWaiting(count) {
      const meta = await call('/api/meta');
      assert.deepEqual(meta.running.antigravity, [old.jobId]);
      assert.equal(meta.queued.antigravity, count);
      assert.deepEqual((await call('/api/approval/list')).pending.map(a => a.id), [card.id]);
      assert.equal(stream.all('job.done', old.jobId).length, 0);
      assert.equal(stream.all('job.start', queued.jobId).length, 0);
    }

    // A boot-only change blocks the server while a compatible window can advance.
    const script = path.join(app, 'web/chat-ui.js');
    const originalScript = fs.readFileSync(script, 'utf8');
    const originalPage = fs.readFileSync(page, 'utf8');
    const originalHost = fs.readFileSync(host);
    const scriptMarker = '\n/* window two */\n';
    fs.appendFileSync(page, marker);
    fs.appendFileSync(script, scriptMarker);
    fs.appendFileSync(host, '\n// changed boot module\n');
    const foreign = { ...header, Origin: 'https://example.com' };
    await call('/api/reload', {}, 403, {});
    await call('/api/reload', {}, 403, foreign);
    const blocked = await call('/api/reload', {}, 409);
    assert.equal(blocked.code, 'restart_required');
    assert.equal(blocked.pending.action, 'window');
    assert.deepEqual((await call('/api/reload?check=1')).pending, blocked.pending);

    const windowRoute = '/api/reload/window';
    await call(windowRoute, undefined, 405);
    await call(windowRoute, {}, 403, {});
    await call(windowRoute, {}, 403, foreign);
    for (const body of [null, [], { force: true }, { path: 'chat.html' }]) {
      await call(windowRoute, body, 400);
    }
    fs.writeFileSync(page, edit(originalPage, 'data-acc-api="1"', 'data-acc-api="999"') + marker);
    assert.equal((await call(windowRoute, {}, 409)).code, 'window_incompatible');
    fs.writeFileSync(page, originalPage + marker);
    assert.equal((await generation(1)).windowGeneration, initial.windowGeneration);
    await checkPage(first, marker, false);
    const screen = await call(windowRoute, {});
    assert.equal(screen.ok, true);
    assert.equal(screen.changed, true);
    assert.equal(screen.pending.action, 'restart');
    assert.equal(screen.pid, server.pid);
    assert.equal(screen.generation, 1);
    assert.equal(screen.build, initial.build);
    assert.equal(screen.windowGeneration, initial.windowGeneration + 1);
    assert.equal((await generation(1)).windowGeneration, screen.windowGeneration);
    assert.equal((await call('/api/reload?check=1')).pending.action, 'restart');
    const second = screen.pageBuild;
    assert.notEqual(second, first);
    await checkPage(second, marker, true);
    assert.equal((await call(windowRoute, {})).changed, false);

    // The old URL must revalidate its own bytes even after the default changes.
    const secondScript = await asset('/chat-ui.js?acc=' + second, firstScript.etag);
    assert.equal(secondScript.data, firstScript.data + scriptMarker);
    assert.notEqual(secondScript.etag, firstScript.etag);
    assert.deepEqual(await asset('/chat-ui.js'), secondScript);
    assert.deepEqual(await asset('/chat-ui.js?acc=' + first), firstScript);
    await asset('/chat-ui.js?acc=' + first, firstScript.etag, 304);
    await asset('/chat-ui.js?acc=' + second, secondScript.etag, 304);
    await call('/chat-ui.js?acc=expired', undefined, 410);
    assert.deepEqual(await asset('/i18n.js?acc=' + second), firstLanguage);

    // Change the active language while both previous windows are still open.
    const lang = (await call('/api/meta')).lang;
    const other = lang.current === 'ko' ? 'en' : 'ko';
    await call('/api/setting', { lang: other });
    const localized = (await call('/api/entries')).build;
    assert.notEqual(localized, second);
    await checkPage(localized, marker, true);
    const translated = await asset('/i18n.js?acc=' + localized, firstLanguage.etag);
    assert.ok(translated.data.startsWith('window.__I18N_BOOT={"lang":"' + other + '"'));
    assert.notEqual(translated.etag, firstLanguage.etag);
    assert.deepEqual(await asset('/i18n.js'), translated);
    for (const build of [first, second]) {
      assert.deepEqual(await asset('/i18n.js?acc=' + build), firstLanguage);
      await asset('/i18n.js?acc=' + build, firstLanguage.etag, 304);
    }
    await call('/api/setting', { lang: lang.chosen });
    await checkPage(second, marker, true);
    assert.deepEqual(await asset('/i18n.js?acc=' + localized), translated);
    await stillWaiting(1);

    fs.writeFileSync(host, originalHost);
    const originalRunner = fs.readFileSync(runner, 'utf8');
    const changed = edit(originalRunner, /function startEvent\(job\) \{\s*return \{/,
      '$& reloadMarker: 2, pumpedBy: job.pumpedBy,');
    fs.writeFileSync(runner, changed + '\nfunction (\n');
    assert.equal((await call('/api/reload', {}, 422)).code, 'invalid_candidate');
    // Valid JavaScript with an incompatible factory must fail before a real turn uses it.
    const incomplete = edit(changed, 'return { preStartNote, flushPreNotes }', 'return { preStartNote }');
    fs.writeFileSync(runner, incomplete);
    assert.equal((await call('/api/reload', {}, 422)).code, 'invalid_candidate');
    fs.writeFileSync(runner, changed);

    const gateway = serverFile('window-http.js'), queue = serverFile('job-queue.js');
    const completion = serverFile('turn-completion.js');
    const originalGateway = fs.readFileSync(gateway, 'utf8');
    const originalQueue = fs.readFileSync(queue, 'utf8');
    const originalCompletion = fs.readFileSync(completion, 'utf8');
    const gatewayV2 = edit(originalGateway, "const url = new URL(req.url, 'http://x');",
      "$&\n        res.setHeader('X-Test-Gateway', '2');");
    const queueV2 = edit(originalQueue, 'position, reason,', 'position, reason, queueMarker: 2,');
    fs.writeFileSync(queue, edit(queueV2, 'q.splice(i, 1);', '$& job.pumpedBy = 2;'));
    fs.writeFileSync(completion, edit(originalCompletion, "broadcast('job.done', {", '$& completionMarker: 2,'));

    // Correct factory and HTTP status, but the JS resource is an HTML error page.
    // Only the standby request should encounter it. Keep serving the split window.
    fs.writeFileSync(gateway, edit(gatewayV2, "res.setHeader('X-Test-Gateway', '2');", "$&\n" +
      "        if (url.pathname === '/chat-ui.js') {\n" +
      "          res.writeHead(200, { 'Content-Type': 'text/javascript' });\n" +
      "          return res.end('<html>unavailable</html>');\n" +
      "        }"));
    assert.equal((await call('/api/reload', {}, 422)).code, 'invalid_candidate');
    await until(() => output.includes('Generation probe failed: GET /chat-ui.js'), 'standby response rejection');
    assert.equal((await generation(1)).build, initial.build);
    assert.equal((await request('/')).headers.get('x-test-gateway'), null);
    await checkPage(second, marker, true);
    assert.deepEqual(await asset('/chat-ui.js'), secondScript);
    await stillWaiting(1);
    fs.writeFileSync(gateway, gatewayV2);

    const result = await call('/api/reload', {});
    assert.equal(result.ok, true);
    assert.equal(result.changed, true);
    assert.equal(result.pid, server.pid);
    assert.equal(result.generation, 2);
    assert.equal(result.draining, 1);
    assert.notEqual(result.pageBuild, second);
    await checkPage(result.pageBuild, marker, true);
    assert.equal((await request('/')).headers.get('x-test-gateway'), '2');
    assert.deepEqual(await asset('/chat-ui.js?acc=' + first), firstScript);
    assert.deepEqual(await asset('/i18n.js?acc=' + localized), translated);
    assert.equal((await call('/api/reload', {})).changed, false);
    await generation(2, 1);
    await call('/api/restart', { force: true }, 409);

    // Reconnection uses the new queue view for the original waiting job.
    const replay = listen();
    streams.push(replay);
    assert.deepEqual((await replay.wait('jobs.snapshot')).active.sort(), [old.jobId, queued.jobId].sort());
    assert.equal((await replay.wait('approval.ask', old.jobId)).id, card.id);
    const replayed = await replay.wait('job.queued', queued.jobId);
    assert.equal(replayed.reason, 'limit');
    assert.equal(replayed.position, 1);
    assert.equal(replayed.queueMarker, 2);
    const later = await send('antigravity', 'readonly', 'queued on the new version');
    const waitingAfter = await stream.wait('job.queued', later.jobId);
    assert.equal(waitingAfter.reason, 'limit');
    assert.equal(waitingAfter.position, 2);
    assert.equal(waitingAfter.queueMarker, 2);
    const fresh = await send('codex', 'readonly', 'run on the new version');
    assert.equal((await stream.wait('job.start', fresh.jobId)).reloadMarker, 2);
    assert.equal((await stream.wait('job.done', fresh.jobId)).ok, true);
    await stillWaiting(2);
    await generation(2, 1);
    assert.equal(stream.all('job.start', later.jobId).length, 0);

    assert.equal((await call('/api/approval/decide', { id: card.id, allow: false })).ok, true);
    const done = await stream.wait('job.done', old.jobId);
    assert.equal(done.ok, true);
    assert.match(done.finalText, /execute:deny/);
    await generation(2, 0);
    for (const job of [queued, later]) {
      const start = await stream.wait('job.start', job.jobId);
      assert.equal(start.reloadMarker, 2);
      assert.equal(start.pumpedBy, 2);
      assert.equal((await stream.wait('job.done', job.jobId)).ok, true);
    }
    for (const view of streams) {
      await view.wait('job.done', later.jobId);
      assert.equal(view.all('approval.ask', old.jobId).length, 1);
      assert.deepEqual(view.all('job.start').map(e => e.data.jobId),
        [old.jobId, fresh.jobId, queued.jobId, later.jobId]);
      for (const job of [old, queued, later, fresh]) {
        assert.equal(view.all('job.start', job.jobId).length, 1);
        const finished = view.all('job.done', job.jobId);
        assert.equal(finished.length, 1);
        assert.equal(finished[0].data.completionMarker, job === old ? undefined : 2);
      }
    }
    assert.equal((await call('/api/meta')).busy, '');
    assert.deepEqual((await call('/api/approval/list')).pending, []);

    // Reverting to the first version must actually load it again, including its page.
    fs.writeFileSync(page, originalPage);
    fs.writeFileSync(script, originalScript);
    fs.writeFileSync(runner, originalRunner);
    fs.writeFileSync(gateway, originalGateway);
    fs.writeFileSync(queue, originalQueue);
    fs.writeFileSync(completion, originalCompletion);
    assert.equal((await call('/api/reload', {})).changed, true);
    await generation(3);
    await checkPage(first, marker, false);
    assert.equal((await request('/')).headers.get('x-test-gateway'), null);
    assert.deepEqual(await asset('/chat-ui.js'), firstScript);
    assert.deepEqual(await asset('/chat-ui.js?acc=' + second), secondScript);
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
    const fifthView = await stream.wait('job.queued', fifth.jobId);
    assert.equal(fifthView.reason, 'limit');
    assert.equal(fifthView.queueMarker, undefined);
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
    // Introduce an exception not covered by the static standby probe. The
    // original request fails once. The next read uses the preceding server,
    // but the pending turn is still completed by its starting generation.
    const statusFile = serverFile('window-status.js');
    const originalStatus = fs.readFileSync(statusFile, 'utf8');
    fs.writeFileSync(statusFile, edit(originalStatus, 'function approvals(req, res) {',
      '$&\n    throw new TypeError("approval list regression");'));
    assert.equal((await call('/api/reload', {})).changed, true);
    await generation(5);
    const underTest = await send('antigravity', 'safe', 'survive rollback');
    const lastCard = await stream.wait('approval.ask', underTest.jobId);
    await call('/api/approval/list', undefined, 500);
    const restored = await generation(6, 1);
    assert.equal(restored.rollback.generation, 6);
    assert.equal(restored.build, priceUpdate.build);
    assert.equal((await call('/api/entries')).build, after);
    assert.deepEqual((await call('/api/approval/list')).pending.map(a => a.id), [lastCard.id]);
    assert.equal((await call('/api/approval/decide', { id: lastCard.id, allow: false })).ok, true);
    assert.equal((await stream.wait('job.done', underTest.jobId)).ok, true);
    assert.equal(stream.all('job.start', underTest.jobId).length, 1);
    assert.equal(stream.all('job.done', underTest.jobId).length, 1);
    await generation(6, 0);
    assert.equal((await call('/api/reload?check=1')).pending.action, 'retry');
    assert.equal(await astraCost(), 9);
    console.log('Live reload passed across six generations with one listener, approvals, rate changes and rollback');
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
