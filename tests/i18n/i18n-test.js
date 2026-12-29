'use strict';
// The English UI option, token-free.
// Part 1, static: every Korean text of the pages goes through T (scripts/i18n/scan.js finds nothing left unwrapped), every key has an
// English entry with the same {0} placeholders and no Korean left (except the names in scripts/i18n/en-overrides.json), and every
// key the server modules pass to T has an English entry in src/i18n/en.json or web/i18n/en.json. A count-dependent word
// {n|one|other} names a value the key has, and both T runtimes (web/i18n.js, src/server/i18n.js) pick it by the count and drop a
// key's note {#...}.
// Part 2, live: a live-view.js on port 47873 with fake CLIs (tests/shared-conversation/instance.js), AGENTCHAT_LANG=ko and the
// proxy mode: /i18n.js starts in Korean with no dictionary; POST /api/setting {lang:'en'} switches /i18n.js, /api/meta and the page
// build; the sign-in page seen from "another device" (a forwarded request) is English; {lang:''} and an unknown value go back to
// automatic. No model is called and the production server is not touched.
// Usage: node tests/i18n/i18n-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const acorn = require('acorn');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.resolve(process.argv[2] || path.join(ROOT, 'src', 'server', 'live-view.js'));
const WRAP = path.join(ROOT, 'tests', 'shared-conversation', 'instance.js');
const PORT = 47873;
const scan = require(path.join(ROOT, 'scripts', 'i18n', 'scan.js'));
const HANGUL = /[ㄱ-ㆎ가-힣]/;
let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + detail}`); if (!ok) failed++; };
const holes = s => (String(s).match(/\{\d+\}/g) || []).sort().join(',');
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- part 1: the dictionaries ----------
const pageDict = readJson(path.join(ROOT, 'web', 'i18n', 'en.json'));
const serverDict = readJson(path.join(ROOT, 'src', 'i18n', 'en.json'));
const overrides = readJson(path.join(ROOT, 'scripts', 'i18n', 'en-overrides.json'));
const pageKeys = new Set(), unwrapped = [];
for (const rel of scan.PAGE_FILES) {
  const r = scan.scanFile(rel);
  for (const u of r.units) unwrapped.push(`${rel}: ${JSON.stringify(u.key).slice(0, 70)}`);
  for (const d of r.done) pageKeys.add(d.key);
  for (const s of r.statics) if (s.kind !== 'attr-other') pageKeys.add(s.key);
}
for (const line of fs.readFileSync(path.join(ROOT, 'scripts', 'i18n', 'extra-keys.txt'), 'utf8').split(/\r?\n/)) if (line.trim() && !line.startsWith('#')) pageKeys.add(line.trim());
check('every Korean text in the pages goes through T (run node scripts/i18n/scan.js --write)', !unwrapped.length, unwrapped.slice(0, 5).join(' | '));
const missingPage = [...pageKeys].filter(k => pageDict[k] == null);
check(`every page key has an English entry (${pageKeys.size} keys)`, !missingPage.length, `${missingPage.length} missing, e.g. ${missingPage.slice(0, 3).map(k => JSON.stringify(k).slice(0, 60)).join(' | ')}`);
// web/i18n/en.json is built from scripts/i18n/en-phrases.json (phrases.js build): an entry written into en.json alone is lost at the next build
{
  const { pieces } = require(path.join(ROOT, 'scripts', 'i18n', 'phrases.js'));
  const phrases = readJson(path.join(ROOT, 'scripts', 'i18n', 'en-phrases.json'));
  const lost = [...new Set([...pageKeys].filter(k => overrides[k] === undefined).flatMap(k => pieces(k).filter(p => p.ph !== undefined && phrases[p.ph] === undefined).map(p => p.ph)))];
  check('every phrase of the page keys is in scripts/i18n/en-phrases.json, so a rebuild of en.json keeps every entry', !lost.length, `${lost.length} missing, e.g. ${lost.slice(0, 3).map(p => JSON.stringify(p).slice(0, 60)).join(' | ')}`);
}
for (const [name, dict] of [['page', pageDict], ['server', serverDict]]) {
  const badHoles = Object.entries(dict).filter(([k, v]) => holes(k) !== holes(v));
  check(`${name} dictionary: placeholders match`, !badHoles.length, badHoles.slice(0, 3).map(([k]) => JSON.stringify(k).slice(0, 60)).join(' | '));
  const korean = Object.entries(dict).filter(([k, v]) => HANGUL.test(v) && overrides[k] !== v);
  check(`${name} dictionary: no Korean left in the English`, !korean.length, korean.slice(0, 3).map(([k, v]) => JSON.stringify(v).slice(0, 60)).join(' | '));
}
// keys the server modules pass to T
function tKeys(file) {
  const keys = [];
  const ast = acorn.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true });
  (function walk(n) {
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'T' && n.arguments[0] && n.arguments[0].type === 'Literal' && typeof n.arguments[0].value === 'string') keys.push(n.arguments[0].value);
    if (n.type === 'TaggedTemplateExpression' && n.tag.type === 'Identifier' && n.tag.name === 'T') { let k = ''; n.quasi.quasis.forEach((q, i) => { k += q.value.cooked; if (i < n.quasi.expressions.length) k += `{${i}}`; }); keys.push(k); }
    for (const key of Object.keys(n)) { const v = n[key]; if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v); }
  })(ast);
  return keys;
}
const serverFiles = ['src/server/live-view.js', 'src/server/server-generation.js', 'src/server/generation-router.js', 'src/server/window-events.js', 'src/server/host-image.js', 'src/server/window-generations.js', 'src/server/generation-probe.js', 'src/server/prompts.js', 'src/server/usage.js', 'src/server/claude-limits.js', 'src/server/claude-cli.js', 'src/server/codex-limits.js', 'src/server/agy-cli.js', 'src/server/subscription-limits.js', 'src/server/context-monitor.js', 'src/server/approvals.js', 'src/server/job-queue.js', 'src/server/agent-command.js', 'src/server/window-settings.js', 'src/server/conversation-purge.js', 'src/server/server-timers.js', 'src/server/model-choices.js', 'src/server/restart-guard.js', 'src/server/live-reload.js', 'src/server/server-listeners.js', 'src/server/snapshot-git.js', 'src/server/file-scope.js', 'src/server/work-stores.js', 'src/server/codex-adapter.js', 'src/server/cli-runtime.js', 'src/server/session-state.js', 'src/server/turn-runner.js', 'src/server/cli-process.js', 'src/server/turn-recording.js', 'src/server/remote-turn.js', 'src/server/turn-completion.js', 'src/server/usage-log.js', 'src/server/page-assets.js', 'src/server/window-http.js', 'src/server/conversation-routes.js', 'src/server/project-routes.js', 'src/server/collaboration-routes.js', 'src/server/job-routes.js', 'src/server/agent-routes.js', 'src/server/command-workers.js', 'src/server/window-status.js', 'src/server/history-routes.js', 'src/server/version-routes.js', 'src/server/cluster-routes.js', 'src/server/cli-events.js', 'src/server/agy-acp.js', 'src/server/project-records.js', 'src/server/conversation-messaging.js', 'src/server/window-access.js', 'src/server/snapshots.js', 'src/server/conversations.js', 'src/server/schedules.js', 'src/server/turn-steps.js', 'src/server/debates.js', 'src/server/teams.js', 'src/server/shared-log.js', 'src/server/turn-files.js', 'src/server/conversation-helpers.js', 'src/server/conversation-batches.js', 'src/server/context-continuation.js', 'src/server/turn-search.js', 'src/server/auto-review.js', 'src/server/model-catalog.js', 'src/server/open-session.js', 'src/server/work-branch.js', 'src/server/codex-appserver.js', 'src/server/agent-settings.js', 'src/server/file-view.js', 'src/server/terminals.js', 'src/server/browser-pane.js', 'src/server/chrome-tab.js', 'src/projects/project-registry.js', 'src/versions/work-versions.js', 'src/versions/file-journal.js', 'src/auth/login-auth.js', 'src/auth/secret-vault.js',
  ...fs.readdirSync(path.join(ROOT, 'src', 'backup')).filter(f => f.endsWith('.js')).map(f => 'src/backup/' + f)];
const missingServer = [];
let serverKeyCount = 0;
for (const rel of serverFiles) { const f = path.join(ROOT, rel); if (!fs.existsSync(f)) continue; for (const k of tKeys(f)) { serverKeyCount++; if (HANGUL.test(k) && serverDict[k] == null && pageDict[k] == null) missingServer.push(`${rel}: ${JSON.stringify(k).slice(0, 60)}`); } }
check(`every key the server passes to T has an English entry (${serverKeyCount} calls)`, !missingServer.length, `${missingServer.length} missing, e.g. ${missingServer.slice(0, 3).join(' | ')}`);

// count-dependent words and notes
const PLURAL = /\{(\d+)\|([^|{}]*)\|([^|{}]*)\}/g;
for (const [name, dict] of [['page', pageDict], ['server', serverDict]]) {
  const bad = Object.entries(dict).filter(([k, v]) => [...String(v).matchAll(PLURAL)].some(m => !holes(k).split(',').includes('{' + m[1] + '}')) || /\{\d+\|/.test(String(v).replace(PLURAL, '')));
  check(`${name} dictionary: every {n|one|other} names a value of its key and is well formed`, !bad.length, bad.slice(0, 3).map(([k, v]) => JSON.stringify(v).slice(0, 60)).join(' | '));
  const notes = Object.entries(dict).filter(([, v]) => /\{#/.test(v));
  check(`${name} dictionary: no note {#...} left in the English`, !notes.length, notes.slice(0, 3).map(([k]) => JSON.stringify(k).slice(0, 60)).join(' | '));
}
{
  const vm = require('vm');
  const runtime = (lang, dict) => {
    const win = { __I18N_BOOT: { lang, dict } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'web', 'i18n.js'), 'utf8'), { window: win, document: { documentElement: {}, addEventListener() {} }, MutationObserver: class { observe() {} } });
    return win.T;
  };
  const d = { '파일 {0}개': '{0} {0|file|files}', '고정{#묶음}': 'Pinned', '고정': 'Pin', '총 {0}턴 · {1}': '{0} {0|turn|turns} · {1}' };
  const en = runtime('en', d), ko = runtime('ko', null);
  const got = [en('파일 {0}개', 1), en('파일 {0}개', 2), en('파일 {0}개', 0), en('파일 {0}개', '1,000'), en('고정{#묶음}'), en('고정'), en('총 {0}턴 · {1}', 1, 'x'), ko('고정{#묶음}'), ko('파일 {0}개', 1), en`파일 ${1}개`, ko`고정{#묶음} ${2}`];
  const want = ['1 file', '2 files', '0 files', '1,000 files', 'Pinned', 'Pin', '1 turn · x', '고정', '파일 1개', '1 file', '고정 2'];
  check('the page T picks the word for a count and drops a note', JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  const si = require(path.join(ROOT, 'src', 'server', 'i18n.js'));
  const sgot = [si.fill('{0} {0|file|files}', [1]), si.fill('{0} {0|file|files}', [3]), si.bare('고정{#묶음}'), si.Tin('ko', '고정{#묶음}'), si.Tin('en', '바뀌는 파일 {0}개: {1}', 1, 'a.js')];
  const swant = ['1 file', '3 files', '고정', '고정', '1 file changes: a.js'];
  check('the server T picks the word for a count and drops a note', JSON.stringify(sgot) === JSON.stringify(swant), JSON.stringify(sgot));
}

// ---------- part 2: the running server ----------
const call = (method, pth, body, headers = {}) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', ...headers, ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, timeout: 8000 }, x => {
    let s = ''; x.setEncoding('utf8'); x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, text: s, json: j, headers: x.headers }); });
  });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const boot = text => { const m = /^window\.__I18N_BOOT=(.*?);\n/.exec(text || ''); try { return m ? JSON.parse(m[1]) : null; } catch (e) { return null; } };

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-i18n-'));
  const server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST, AGENTCHAT_LANG: 'ko', LIVE_VIEW_PROXY: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; server.stdout.on('data', c => { log += c; }); server.stderr.on('data', c => { log += c; });
  let up = false; for (let i = 0; i < 60 && !up; i++) { await sleep(250); up = (await call('GET', '/api/meta')).status === 200; }
  if (!up) { console.error('the test instance did not start:\n' + log.slice(-600)); try { server.kill(); } catch (e) { /* gone */ } process.exit(2); }
  try {
    let r = await call('GET', '/i18n.js'), b = boot(r.text);
    check('/i18n.js starts in Korean (automatic, AGENTCHAT_LANG=ko) without a dictionary', r.status === 200 && b && b.lang === 'ko' && b.chosen === '' && b.dict === null, JSON.stringify(b).slice(0, 120));
    check('/i18n.js carries the T runtime', /window\.T\s*=/.test(r.text), r.text.slice(0, 80));
    const page = await call('GET', '/');
    check('the chat page loads /i18n.js before its own scripts', /<script src="\/i18n\.js\?acc=([a-f0-9]{10})"><\/script>\s*<script src="\/chat-ui\.js\?acc=\1">/.test(page.text), page.text.slice(0, 200));
    const b0 = (await call('GET', '/api/entries?limit=1')).json?.build;
    r = await call('POST', '/api/setting', { lang: 'en' });
    check('POST /api/setting {lang:"en"} is stored', r.status === 200 && r.json?.settings?.lang === 'en', r.text?.slice(0, 160));
    r = await call('GET', '/i18n.js'); b = boot(r.text);
    check('/i18n.js then sends English with the dictionary', b && b.lang === 'en' && b.chosen === 'en' && b.dict && b.dict['닫기'] === 'Close' && Object.keys(b.dict).length >= 900, JSON.stringify(b || {}).slice(0, 120));
    const again = await call('GET', '/i18n.js', undefined, { 'If-None-Match': r.headers.etag });
    check('an unchanged /i18n.js answers 304 to its ETag', again.status === 304, again.status);
    const meta = (await call('GET', '/api/meta')).json || {};
    check('/api/meta says the language', meta.lang && meta.lang.current === 'en' && meta.lang.chosen === 'en' && meta.lang.system === 'ko', JSON.stringify(meta.lang));
    const b1 = (await call('GET', '/api/entries?limit=1')).json?.build;
    check('the page build changes with the language, so open pages offer a reload', b0 && b1 && b0 !== b1, `${b0} -> ${b1}`);
    const login = await call('GET', '/login', undefined, { 'X-Forwarded-For': '203.0.113.7' });
    check('the sign-in page seen from another device is English', login.status === 200 && /<html lang="en">/.test(login.text) && /Sign in/.test(login.text) && !HANGUL.test(login.text), login.text.slice(0, 160));
    const saved = readJson(path.join(ST, 'state', 'webchat-sessions.json'));
    check('the choice is saved with the other settings', saved.settings && saved.settings.lang === 'en', JSON.stringify(saved.settings || {}).slice(0, 120));
    r = await call('POST', '/api/setting', { lang: 'fr' });
    const m2 = (await call('GET', '/api/meta')).json || {};
    check('an unknown language means automatic', r.status === 200 && !('lang' in (r.json?.settings || {})) && m2.lang?.chosen === '' && m2.lang?.current === 'ko', JSON.stringify(m2.lang));
    await call('POST', '/api/setting', { lang: 'en' });
    r = await call('POST', '/api/setting', { lang: '' });
    b = boot((await call('GET', '/i18n.js')).text);
    check('{lang:""} goes back to automatic', b && b.lang === 'ko' && b.chosen === '' && b.dict === null, JSON.stringify(b).slice(0, 120));
    const loginKo = await call('GET', '/login', undefined, { 'X-Forwarded-For': '203.0.113.7' });
    check('the sign-in page is Korean again', /<html lang="ko">/.test(loginKo.text) && /들어가기/.test(loginKo.text), loginKo.text.slice(0, 120));
  } finally {
    try { server.kill(); } catch (e) { /* gone */ }
    await sleep(500);
    try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* a file still open */ }
  }
  console.log(out.join('\n'));
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('harness error', e); process.exit(2); });
