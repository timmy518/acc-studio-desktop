'use strict';
// Makes the screenshots of the documentation and their tables from scratch, in Korean and English: docs/images/<lang>/dark/
// <name>.png and docs/images/<lang>/catalog.md. The window has one theme since 1.4.0; the folder keeps the name "dark" from the
// time there were two, because the docs' links use it. For each language: a demo server with fake CLIs in a temporary folder on
// port 47881, in that language, with demo conversations and records written in it; a headless Chrome driven over CDP takes every
// shot; then everything is stopped. No model is called and nothing of this PC's own records is read.
//   node scripts/docs-shots/capture.js                 every shot, both languages
//   node scripts/docs-shots/capture.js --lang en       one language (ko | en | all, default all)
//   node scripts/docs-shots/capture.js --only a,b      only these shots (names from shots.js; a trailing * matches a prefix)
//   node scripts/docs-shots/capture.js --out <dir>     write pictures and catalogs under <dir>/<lang>/ instead of docs/images
//                                                      (a trial run that leaves the repository's pictures alone)
//   node scripts/docs-shots/capture.js --keep          leave the demo server running at the end (the last language's; Ctrl+C stops it)
//   node scripts/docs-shots/capture.js --reuse --only a  shoot again on a server left by --keep (its language), without seeding
//   node scripts/docs-shots/capture.js --catalog-only  rewrite the catalogs only (after editing shots.js or shots.en.js)
//   node scripts/docs-shots/capture.js --lang-report   take every picture even when its language check fails, and list what
//                                                      failed (a survey; such pictures stay out of lang-check.json)
// Every picture is checked for its language before it is taken (lang-scan.js): an English picture may show no Hangul, and the
// window must be in the run's language. A picture that fails is not written and the shot counts as failed. The pictures that
// passed are recorded with their SHA-256 in docs/images/<lang>/lang-check.json, which npm run docs:check compares with the files.
// See README.md beside this file.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { world } = require('./world');
const { launch } = require('./cdp');
const forLang = require('./ui');
const shotList = require('./shots');
const langScan = require('./lang-scan');

const PORT = 47881;
const REPO = path.resolve(__dirname, '..', '..');
const BASE = `http://127.0.0.1:${PORT}`;
const THEME_DIR = 'dark'; // the pictures' folder (the name of the old dark theme, kept for the links)
const sleep = ms => new Promise(r => setTimeout(r, ms));
const argv = process.argv.slice(2);
const opt = n => { const i = argv.indexOf(n); return i >= 0 ? (argv[i + 1] || '') : null; };
const IMAGES = opt('--out') ? path.resolve(opt('--out')) : path.join(REPO, 'docs', 'images');
const ONLY = (opt('--only') || '').split(',').map(s => s.trim()).filter(Boolean);
const KEEP = argv.includes('--keep');
const REUSE = argv.includes('--reuse');
const LANG_REPORT = argv.includes('--lang-report');
if (argv.includes('--both-themes')) throw Error('--both-themes is gone: the window has one theme since 1.4.0');
const LANG_ARG = opt('--lang');
const LANGS = (() => {
  const v = String(LANG_ARG || 'all').toLowerCase();
  if (v === 'all') return ['ko', 'en'];
  if (v === 'ko' || v === 'en') return [v];
  throw Error('--lang takes ko, en or all');
})();
let WARNS = 0; // lines starting with '  !' (a step found nothing, a wait timed out): the shot that logs one is named at the end
const log = (...a) => { if (/^\s+!/.test(String(a[0]))) WARNS++; console.log(new Date().toISOString().slice(11, 19), ...a); };
const dbg = (...a) => { if (process.env.DOCS_SHOTS_DEBUG) log('   ·', ...a); };

// ---------- the language of the current run ----------
let LANG = 'ko', W = null, U = null, SHOTS = [];
function useLang(lang) {
  LANG = lang; W = world(lang); U = forLang(lang);
  SHOTS = shotList({ lang, D: { ...W.D, REQ: W.REQ }, ui: U.ui, uiRe: U.uiRe });
  // nothing is drawn on a picture any more (the owner's rule, 2026-12-10): no numbered badges, circles or outlines
  const marked = SHOTS.filter(s => s.marks).map(s => s.name);
  if (marked.length) throw Error(`shots.js: ${marked.join(', ')} still has marks. Nothing is drawn on pictures (no numbers, circles or outlines); name the parts in the docs and give a part that needs it a close-up shot of its own.`);
  // the window has one theme since 1.4.0: no shot is taken in light any more
  const themed = SHOTS.filter(s => s.themes).map(s => s.name);
  if (themed.length) throw Error(`shots.js: ${themed.join(', ')} still has themes. The window has one theme; take the mark out (every shot is one picture in docs/images/<lang>/dark/).`);
  const names = SHOTS.map(s => s.name), twice = names.filter((n, i) => names.indexOf(n) !== i);
  if (twice.length) throw Error(`shots.js: the name ${[...new Set(twice)].join(', ')} is used twice`);
}
const outDir = lang => path.join(IMAGES, lang, THEME_DIR);

// ---------- the language record (docs/images/<lang>/lang-check.json) ----------
// Which pictures passed the language check, by the SHA-256 of the file. docs:check (scripts/docs/check.js) reports a picture
// whose file is not recorded or differs from the record: it was not taken by this tool, or not with the check passing.
const LANG_FILE = 'lang-check.json';
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function readLangRecord(lang) {
  try { const j = JSON.parse(fs.readFileSync(path.join(IMAGES, lang, LANG_FILE), 'utf8')); if (j && j.shots) return j; } catch (e) { /* none yet */ }
  return { shots: {} };
}
function writeLangRecord(lang, passed, dropped, full) {
  const old = readLangRecord(lang).shots || {};
  const names = new Set(SHOTS.map(s => s.name));
  const shots = {};
  for (const [k, v] of Object.entries(old)) if (!dropped.has(k) && !passed[k] && (!full || names.has(k))) shots[k] = v;
  Object.assign(shots, passed);
  const sorted = Object.fromEntries(Object.keys(shots).sort().map(k => [k, shots[k]]));
  const rec = {
    note: 'Written by scripts/docs-shots/capture.js; do not edit. The SHA-256 of every picture in dark/ that passed the language check (scripts/docs-shots/lang-scan.js). npm run docs:check compares it with the files.',
    lang, check: lang === 'en' ? 'no Hangul visible; the window in English' : 'the window in Korean',
    shots: sorted
  };
  fs.mkdirSync(path.join(IMAGES, lang), { recursive: true });
  fs.writeFileSync(path.join(IMAGES, lang, LANG_FILE), JSON.stringify(rec, null, 1) + '\n');
}

// ---------- the demo drive ----------
// The demo lives on a substituted drive letter (subst), so paths in the pictures read W:\shop-cart and never the account folder.
const ROOT = path.join(os.tmpdir(), 'agentchat-docs-shots');
function substList() { const r = spawnSync('subst', [], { encoding: 'utf8' }); return String(r.stdout || ''); }
function pickDrive() {
  const list = substList();
  for (const l of 'WVUTSRQP') {
    const mine = new RegExp('^' + l + ':\\\\: => ' + ROOT.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), 'im').test(list);
    if (mine) { spawnSync('subst', [l + ':', '/d']); }
    if (!fs.existsSync(l + ':\\')) return l + ':';
  }
  throw Error('no free drive letter for the demo (W: to P: are all in use)');
}
let DRIVE = null;
function setupDrive() {
  try { fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { /* left over and locked */ }
  fs.mkdirSync(ROOT, { recursive: true });
  DRIVE = pickDrive();
  const r = spawnSync('subst', [DRIVE, ROOT], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(DRIVE + '\\')) throw Error('subst failed: ' + (r.stdout || '') + (r.stderr || ''));
  return DRIVE;
}
function teardownDrive() { if (DRIVE) spawnSync('subst', [DRIVE, '/d']); DRIVE = null; }

// ---------- the demo server ----------
let server = null, serverLog = null;
// The sign-in password folder, laid out as on a real install (<program folder>\access\password.txt), in a folder of the demo
// drive named like the program. The real program folder (this repository) is never written to: its access folder may hold a
// password that is in use. The sign-in page therefore names the file by its last folders (「서버 PC의 …\acc-studio\access\
// password.txt」), as the server does for a password folder outside the program folder.
const tokenDir = () => path.join(DRIVE + '\\', 'acc-studio', 'access');
function demoEnv(st, project) {
  const keep = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATH', 'Path', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData',
    'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'PSModulePath'];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  const home = path.join(st, 'home'), tmp = path.join(st, 'tmp');
  for (const d of [home, tmp, path.join(home, 'AppData', 'Roaming'), path.join(home, 'AppData', 'Local')]) fs.mkdirSync(d, { recursive: true });
  Object.assign(env, {
    USERPROFILE: home, HOME: home, HOMEDRIVE: DRIVE, HOMEPATH: home.slice(2), APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TEMP: tmp, TMP: tmp,
    GIT_AUTHOR_NAME: 'demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'demo', GIT_COMMITTER_EMAIL: 'demo@example.com', GIT_CONFIG_NOSYSTEM: '1',
    CLAUDE_BIN: path.join(st, 'bin', 'claude.cjs'), CODEX_BIN: path.join(st, 'bin', 'codex.cjs'), AGY_BIN: path.join(st, 'bin', 'antigravity.cjs'),
    AGENT_CHAT_CLI_RUNNER: process.execPath, AGENTS_HANDOFF_LOG: path.join(st, 'handoff.jsonl'), AGENTS_STATE_DIR: path.join(st, 'state'),
    LIVE_VIEW_TOKEN_DIR: tokenDir(), LIVE_VIEW_TOKEN: 'demo-password-1234', AGENTS_DEFAULT_CWD: project, AGY_PRINT: '1',
    LIVE_VIEW_PROXY: '1', // a request carrying X-Forwarded-For counts as another device: the login shot uses it
    CLAUDE_PROBE_START_MS: '600000', CLAUDE_UPDATE_START_MS: '600000',
    // the side pane's terminals run in a scripted terminal (demo-pty.js, what it prints is pty.json): no real shell, path or name
    AGENT_CHAT_TERMINAL_PROVIDER: path.join(st, 'bin', 'demo-pty.js'),
    AGENTCHAT_LANG: LANG // the window's language (settings.lang below says the same; this one reaches the backup worker too)
  });
  return env;
}
function writeDemoFiles(st, project) {
  for (const d of ['bin', 'state']) fs.mkdirSync(path.join(st, d), { recursive: true });
  fs.mkdirSync(tokenDir(), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'demo-cli.js'), path.join(st, 'bin', 'demo-cli.js'));
  fs.copyFileSync(path.join(__dirname, 'demo-pty.js'), path.join(st, 'bin', 'demo-pty.js'));
  fs.writeFileSync(path.join(st, 'pty.json'), JSON.stringify(W.PTY, null, 1));
  for (const a of ['claude', 'codex', 'antigravity']) fs.writeFileSync(path.join(st, 'bin', a + '.cjs'), `#!/usr/bin/env node\nprocess.argv.splice(2, 0, ${JSON.stringify(a)});\nrequire('./demo-cli.js');\n`);
  fs.writeFileSync(path.join(st, 'handoff.jsonl'), '');
  fs.writeFileSync(path.join(st, 'scenarios.json'), JSON.stringify({ lang: LANG, fallback: W.fallbacks, list: W.scenarios(project) }, null, 1));
  const now = Date.now(), iso = ms => new Date(now + ms).toISOString(), at = new Date(now).toISOString();
  // The temporary demo ledger spans a week, including one quiet day.
  const past = [4, 7, 0, 9, 6, 12].flatMap((count, day) =>
    Array.from({ length: count }, (_, n) => {
      // Keep the three Orchestrator estimates and the Opus split reproducible even
      // when only the Usage screenshots are requested. All data is synthetic.
      if (day === 5 && n < 4) {
        const sample = { ts: iso((day - 6) * 86400000 + n * 1000), kind: 'chat', ms: 4200 };
        if (n < 3) return JSON.stringify({ ...sample, agent: 'antigravity',
          model: ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon'][n],
          input: 32000 + n * 5000, cached: 400000, output: 8000 + n * 1200 });
        const model = 'claude-opus-5-6';
        const extra = { n: 2, input: 100000, cached: 1000000, cache_write: 50000, cw5m: 20000, output: 1000 };
        return JSON.stringify({ ...sample, agent: 'claude', model, input: 80000, cached: 0, output: 4000,
          cost: 121.36, sub: { ...extra, models: { [model]: extra } } });
      }
      const [agent, model] = [['codex', 'gpt-6.3-astra'], ['claude', 'claude-opus-5-5'],
        ['antigravity', 'gemini-4-neon-high']][(n + day) % 3];
      return JSON.stringify({ ts: iso((day - 6) * 86400000), agent, model, kind: 'chat',
        input: 1400 + n * 90, cached: 18240 + day * 3200, output: 410 + n * 115, ms: 2600 });
    }));
  fs.writeFileSync(path.join(st, 'state', 'usage.jsonl'), past.join('\n') + '\n');
  // 4: the live shots keep four Claude turns waiting at once. codexAllow: one 「항상 허용」 entry for the Codex approvals panel
  // (the demo's fake Codex runs in exec mode and cannot ask for one through a card). lang: the window's language (⚙ → 화면 언어).
  // schedules: a weekday 09:00 prompt and the 22:00 digest, written here with lastRun = now instead of through /api/schedule. A schedule
  // saved through the API counts as missed when its time passed less than 6 hours ago and runs at once (a 「◷ …」 conversation would
  // appear in some runs and not in others, and the digest would call the fake Claude); with lastRun now, nothing is due during the run.
  const profiles = require('../../src/server/cli-profiles').createProfiles(
    path.join(demoEnv(st, project).LOCALAPPDATA, '.acc-studio', 'cli-accounts'));
  const extra = profiles.add('claude', LANG === 'ko' ? '업무용' : 'Work');
  profiles.mark('claude', extra.id, true);
  profiles.identify('antigravity', 'auto', 'second@example.com');
  profiles.saveAgy(LANG === 'ko' ? '개인용' : 'Personal');
  profiles.identify('antigravity', 'auto', 'demo@example.com');
  profiles.saveAgy(LANG === 'ko' ? '업무용' : 'Work');
  const S = W.D.schedule;
  const schedules = [
    { id: 'scdemo1', kind: 'prompt', name: S.name, time: '09:00', days: [1, 2, 3, 4, 5], enabled: true, missed: 'run', agent: 'claude', model: '', effort: '', mode: 'readonly', conv: 'new', cwd: project, text: S.text, lastRun: at },
    { id: 'digest', kind: 'digest', name: W.D.digest, time: '22:00', days: [], enabled: true, missed: 'run', lastRun: at }
  ];
  fs.writeFileSync(path.join(st, 'state', 'webchat-sessions.json'), JSON.stringify({ byFolder: {}, schedules, settings: { autoName: false, snapshots: true, codexRunner: 'exec', parallel: 4, lang: LANG,
    codexAllow: { 'DEMO-PC': { 'computer-use:chrome': { label: 'Computer Use · Google Chrome', at: iso(-26 * 3600e3) } } } } }));
  // the sources are written in Korean, as the server itself writes them (live-view.js); the page shows them in its language
  fs.writeFileSync(path.join(st, 'state', 'usage-limits.json'), JSON.stringify({
    claude: { at, windows: { five_hour: { pct: 42, resetsAt: iso(2.5 * 3600e3), status: 'allowed', at }, seven_day: { pct: 18, resetsAt: iso(4 * 86400e3), status: 'allowed', at } }, status: 'allowed', source: '이 창의 Claude 턴' },
    codex: { at, windows: { five_hour: { pct: 12, resetsAt: iso(3.2 * 3600e3), at }, seven_day: { pct: 35, resetsAt: iso(2 * 86400e3), at } }, source: 'Codex 세션 파일', plan: 'plus' },
    antigravity: { at, windows: { five_hour: { pct: 5, resetsAt: iso(1.5 * 3600e3), at }, seven_day: { pct: 21, resetsAt: iso(5 * 86400e3), at } }, source: 'agy /usage (남은 비율을 사용률로 환산)' }
  }, null, 1));
  // Claude's plan usage as the Claude CLI leaves it in its own state file (the window reads it instead of asking the CLI)
  fs.mkdirSync(path.join(st, 'home'), { recursive: true });
  fs.writeFileSync(path.join(st, 'home', '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: now, accountUuid: 'demo', utilization: { five_hour: { utilization: 42, resets_at: iso(2.5 * 3600e3) }, seven_day: { utilization: 18, resets_at: iso(4 * 86400e3) } } } }));
  // the Codex model list the window offers, as Codex keeps it in its own folder (invented names)
  fs.mkdirSync(path.join(st, 'home', '.codex'), { recursive: true });
  fs.writeFileSync(path.join(st, 'home', '.codex', 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', default_reasoning_level: 'medium', supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].map(effort => ({ effort })), visibility: 'list' },
    { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', default_reasoning_level: 'high', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }], visibility: 'list' },
    { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }], visibility: 'list' }
  ] }));
  W.writeProject(project);
  const g = (...a) => spawnSync('git', a, { cwd: project, env: demoEnv(st, project), encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-q', '-m', W.D.commit);
  fs.mkdirSync(path.join(DRIVE + '\\', 'shop-docs'), { recursive: true });
  fs.writeFileSync(path.join(DRIVE + '\\', 'shop-docs', 'README.md'), W.D.docsReadme);
}
async function startServer(st, project) {
  serverLog = fs.openSync(path.join(st, 'server.log'), 'a');
  server = spawn(process.execPath, [path.join(__dirname, 'demo-server.js'), String(PORT)], { cwd: st, env: demoEnv(st, project), stdio: ['ignore', serverLog, serverLog], windowsHide: true });
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(BASE + '/api/meta'); if (r.ok) { const m = await r.json(); if (m.bins && path.resolve(m.bins.claude) === path.join(st, 'bin', 'claude.cjs')) return m; throw Error('port 47881 answers, but not as this demo server'); } } catch (e) { if (/not as this demo/.test(e.message)) throw e; }
    await sleep(250);
  }
  throw Error('the demo server did not start; see ' + path.join(st, 'server.log'));
}
function stopServer() {
  if (server && server.pid) spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  server = null;
  if (serverLog) { try { fs.closeSync(serverLog); } catch (e) { /* closed */ } serverLog = null; }
}
function portBusy() { return new Promise(res => { const s = http.get({ host: '127.0.0.1', port: PORT, path: '/', timeout: 800 }, r => { r.resume(); res(true); }); s.on('error', () => res(false)); s.on('timeout', () => { s.destroy(); res(true); }); }); }

// ---------- talking to the demo server ----------
const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify(b || {}) }).then(r => r.json()).catch(e => ({ error: e.message }));
const getJ = p => fetch(BASE + p).then(r => r.json());
const events = [];
let sse = null;
function listen() {
  sse = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, res => {
    let buf = ''; res.on('error', () => {});
    res.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const part = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (part.match(/^event: (.*)$/m) || [])[1], data = (part.match(/^data: (.*)$/m) || [])[1]; if (ev && data) { try { events.push({ ev, d: JSON.parse(data) }); } catch (e) { /* skip */ } } } });
  }).on('error', () => {});
}
const doneOf = id => events.find(x => x.ev === 'job.done' && x.d.jobId === id);
async function waitDone(ids, ms = 60000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (ids.every(doneOf)) { await sleep(900); return true; } await sleep(150); } log('  ! a job did not finish in time:', ids.filter(id => !doneOf(id)).join(' ')); return false; }
async function waitIdle(ms = 60000) { // every job the server started has ended (an automatic review starts one by itself)
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { await sleep(1200); if (events.filter(x => x.ev === 'job.start').every(x => doneOf(x.d.jobId))) return true; }
  log('  ! jobs still running'); return false;
}
async function send(agent, text, o = {}) {
  const r = await post('/api/send', { agent, text, command: o.command, cwd: o.cwd || PROJECT, mode: o.mode || 'safe', resume: o.resume !== false, sessionId: o.sessionId, group: o.group, groupAgents: o.groupAgents, model: o.model || '', effort: o.effort || '' });
  if (!r.jobId) throw Error('send failed: ' + JSON.stringify(r).slice(0, 300));
  return r.jobId;
}
async function sendGroup(agents, text, o = {}) {
  const group = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const ids = [];
  for (const a of agents) ids.push(await send(a, text, { ...o, group, groupAgents: agents }));
  return ids;
}
const rootOfJob = id => { const d = doneOf(id); return d && (d.d.root || d.d.sessionId); };

// ---------- the demo records ----------
let PROJECT = null;
const C = {}; // conversation key -> root, filled by seed()
async function seed(st) {
  const { REQ, D } = W, N = D.names;
  log('seed: project registration');
  const reg = await post('/api/work-versions/projects', { folder: PROJECT, name: 'shop-cart', autoPush: false });
  if (!reg.project_id) log('  ! register:', JSON.stringify(reg).slice(0, 200));
  const grp = await post('/api/projects', { op: 'upsertGroup', name: D.group });
  const gid = grp.id || (grp.group && grp.group.id) || ((await getJ('/api/projects')).groups || []).find(g => g.name === D.group)?.id;
  if (gid) { await post('/api/projects', { op: 'addPath', group: gid, folder: PROJECT, role: 'main' }); await post('/api/projects', { op: 'addPath', group: gid, folder: path.join(DRIVE + '\\', 'shop-docs'), role: 'docs' }); }
  await post('/api/instructions', { scope: 'global', text: D.global, on: true, apply: 'both' });
  await post('/api/instructions', { scope: 'folder', cwd: PROJECT, text: D.folderInstr, on: true, apply: 'both' });

  log('seed: conversation 1 (Claude, fix → coupon → review in Lead mode)');
  let id = await send('claude', REQ.fix, { resume: false }); await waitDone([id]); C.fix = rootOfJob(id);
  id = await send('claude', REQ.coupon, { sessionId: C.fix }); await waitDone([id]);
  id = await send('claude', REQ.review, { sessionId: C.fix,
    command: { mode: 'manual', workers: [{ agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', role: D.reviewRole || 'Review' }] } }); await waitDone([id], 90000); await sleep(1500);
  // The demo CLIs do not steer a running turn. Seed the server's clean
  // inbox records in the review session, between assignment and answer.
  if (['chat-relay', 'chat-send-folded', 'chat-send-mobile'].some(name => want({ name }))) {
    const file = path.join(st, 'handoff.jsonl');
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const assignment = rows.find(e => e.agent === 'codex' && e.promptSource?.kind === 'delegate');
    const end = rows.find(e => e.role === 'assistant' && e.session_id === assignment?.session_id);
    if (!assignment || !end) throw Error('Missing the Lead demo session');
    const t = Date.parse(assignment.ts), span = Date.parse(end.ts) - t;
    const sample = (i, actor, recipient, channel, number, summary) => {
      const agent = name => name === 'worker' ? 'codex' : name;
      const promptSource = { kind: 'peer', agent:agent(actor), channel, number };
      if (actor === 'worker') promptSource.senderWorker = 1;
      if (recipient === 'worker') promptSource.recipientWorker = 1;
      return JSON.stringify({
        ts: new Date(t + Math.round(i * span / 7)).toISOString(), cwd: PROJECT, project: assignment.project,
        host: assignment.host, session_id: recipient === 'worker' ? assignment.session_id : C.fix,
        role:'user', agent:agent(recipient), summary, promptSource, inboxJob:'demo-'+recipient, inboxPeer:'demo-'+actor,
      });
    };
    fs.appendFileSync(file, [
      sample(1, 'antigravity', 'claude', 'instruction', 13, D.relay.original),
      sample(2, 'claude', 'antigravity', 'answer', 13, D.relay.received),
      sample(3, 'claude', 'worker', 'guidance', 14, D.relay.guidance),
      sample(4, 'worker', 'claude', 'question', 15, D.relay.question),
      sample(5, 'claude', 'worker', 'answer', 15, D.relay.reply),
      sample(6, 'worker', 'claude', 'answer', 14, D.relay.answer),
    ].join('\n') + '\n');
  }
  // Same recipient, different authors. Use an actual direct send after the
  // worker finishes, so the recorded cards exercise both server identities.
  if (want({ name: 'chat-delegation' })) {
    const direct = await send('codex', REQ.directReview, { sessionId: C.fix });
    await waitDone([direct]);
  }
  await post('/api/name', { root: C.fix, name: N.fix });
  await post('/api/role', { root: C.fix, name: D.role.name, prompt: D.role.prompt });

  log('seed: conversation 2 (three models at once, notes)');
  const ids = await sendGroup(['claude', 'codex', 'antigravity'], REQ.rounding, { mode: 'readonly', resume: false });
  await waitDone(ids); C.rounding = rootOfJob(ids[0]);
  const ids2 = await sendGroup(['claude', 'codex'], REQ.rounding2, { mode: 'readonly', sessionId: C.rounding });
  await waitDone(ids2);
  await post('/api/name', { root: C.rounding, name: N.rounding });

  log('seed: conversation 3 (Codex README, auto review by Claude)');
  id = await send('codex', REQ.readme, { model: 'gpt-6.3-astra', mode: 'auto', resume: false }); await waitDone([id]); C.readme = rootOfJob(id);
  await post('/api/review', { root: C.readme, mode: 'claude', perm: 'readonly' });
  id = await send('codex', REQ.readme2, { model: 'gpt-6.3-astra', mode: 'auto', sessionId: C.readme }); await waitDone([id]); await waitIdle();
  await post('/api/name', { root: C.readme, name: N.readme });

  log('seed: conversation 4 (Antigravity)');
  id = await send('antigravity', REQ.outdated, { resume: false }); await waitDone([id]); C.outdated = rootOfJob(id);
  await post('/api/name', { root: C.outdated, name: N.outdated });

  log('seed: conversation 5 (a failed Codex turn)');
  id = await send('codex', REQ.deploy, { mode: 'auto', resume: false }); await waitDone([id]); C.deploy = rootOfJob(id);
  if (C.deploy) await post('/api/name', { root: C.deploy, name: N.deploy });

  log('seed: conversation 6 (pinned) and 7 (hidden)');
  id = await send('claude', REQ.csv, { resume: false }); await waitDone([id]); C.csv = rootOfJob(id);
  await post('/api/name', { root: C.csv, name: N.csv }); await post('/api/flag', { root: C.csv, pinned: true });
  id = await send('claude', REQ.old, { resume: false, mode: 'readonly' }); await waitDone([id]); C.old = rootOfJob(id);
  await post('/api/name', { root: C.old, name: N.old }); await post('/api/flag', { root: C.old, hidden: true });

  // a real stopped turn: the fake Claude has said part of its answer and keeps working (world.js REQ.csvStop) when 「중단」 is
  // pressed (POST /api/stop, what the card's button sends). Its context stays under the new-session threshold, so the turn
  // resumes conversation 6's session.
  log('seed: a turn of conversation 6 stopped by the user');
  id = await send('claude', REQ.csvStop, { sessionId: C.csv });
  { const t0 = Date.now(); while (Date.now() - t0 < 15000 && !events.some(x => x.ev === 'job.text' && x.d.jobId === id)) await sleep(150); }
  await sleep(600);
  await post('/api/stop', { jobId: id }); await waitDone([id]);
  if (((doneOf(id) || {}).d || {}).end !== 'stopped') log('  ! the stopped turn ended as', JSON.stringify(((doneOf(id) || {}).d || {}).end));

  log('seed: conversation 8 (a folder that is not a registered project, a long command output)');
  id = await send('claude', REQ.changelog, { resume: false, mode: 'auto', cwd: path.join(DRIVE + '\\', 'shop-docs') }); await waitDone([id]); C.docs = rootOfJob(id);
  if (C.docs) await post('/api/name', { root: C.docs, name: N.docs });
  id = await send('claude', REQ.changelog2, { mode: 'auto', sessionId: C.docs, cwd: path.join(DRIVE + '\\', 'shop-docs') }); await waitDone([id]);

  if (['chat-steps-pages', 'versions-steps-pages'].some(name => want({ name }))) {
    id = await send('claude', REQ.manySteps, { mode: 'auto', sessionId: C.docs, cwd: path.join(DRIVE + '\\', 'shop-docs') }); await waitDone([id]);
  }

  if (want({ name: 'versions-correction' }) || want({ name: 'versions-reviewed' })) {
    // Duplicate one demo checkpoint, leaving the original available for all other shots.
    const file = path.join(st, 'state', 'work-versions.sqlite');
    if (!fs.existsSync(file)) throw Error('Missing demo database');
    const db = new (require('node:sqlite').DatabaseSync)(file);
    try {
      const r = db.prepare("SELECT id FROM runs WHERE json_array_length(final,'$.changes')>0 ORDER BY rowid LIMIT 1").get();
      if (want({ name: 'versions-correction' })) {
        C.corrected = require('node:crypto').randomUUID();
        db.prepare('INSERT INTO runs SELECT ?,folder,project,parent,started,initial,final FROM runs WHERE id=?').run(C.corrected, r.id);
        db.prepare('INSERT INTO detached_versions VALUES(?,?,?,?,?)').run(C.corrected, 'demo', null, 'demo', new Date().toISOString());
      }
      if (want({ name: 'versions-reviewed' })) {
        C.reviewed = r.id;
        const refs = ['first', 'second'].map(s => require('node:crypto').createHash('sha1').update(s).digest('hex'));
        db.prepare("INSERT INTO reviewed_changes SELECT id,'demo',?,json_extract(final,'$.changes'),? FROM runs WHERE id=?")
          .run(JSON.stringify(refs), new Date().toISOString(), r.id);
      }
    } finally { db.close(); }
  }

  log('seed: team (the schedules are in the demo settings file: writeDemoFiles)');
  await post('/api/team', { op: 'save', team: { name: D.team.name, flow: 'pipeline', merge: true, members: [{ root: C.fix, role: { name: D.team.a.name, prompt: D.team.a.prompt } }, { root: C.readme, role: { name: D.team.b.name, prompt: D.team.b.prompt } }] } });
  log('seed: done', JSON.stringify(C));
  fs.writeFileSync(path.join(st, 'roots.json'), JSON.stringify({ lang: LANG, drive: DRIVE, project: PROJECT, C }));
}

// The turns that are still at work when the live shots are taken (a running card, approval cards).
let live = { started: false, ids: [] };
async function startLive(st) {
  if (live.started) return; live.started = true;
  try { fs.unlinkSync(path.join(st, 'release-running')); } catch (e) { /* not there */ }
  log('live: starting turns that wait (running card, approval cards)');
  live.ids.push(await send('claude', W.REQ.running, { sessionId: C.fix }));
  live.ids.push(await send('claude', W.REQ.coverage, { resume: false }));
  await sleep(1500);
  live.ids.push(await send('claude', W.REQ.setting, { resume: false }));
  live.ids.push(await send('claude', W.REQ.merge, { resume: false }));
  await sleep(4000);
}
async function stopLive(st) {
  if (!live.started) return;
  fs.writeFileSync(path.join(st, 'release-running'), '');
  for (const a of ((await getJ('/api/approval/list')).pending || [])) await post('/api/approval/decide', { id: a.id, allow: false });
  await waitDone(live.ids, 20000);
}

// The shots of the hashed-password login (security.md) need a server that started with login-auth.json present: the server is
// restarted once, after every other shot, with a demo password stored as a scrypt hash (and a recovery code issued).
let hashMode = false;
async function switchToHash(st) {
  if (hashMode) return;
  if (REUSE) throw Error('the hashed-password shots need a full run (not --reuse)');
  log('server: restarting with a hashed password (login-auth.json)');
  await stopLive(st).catch(() => {});
  try { if (sse) sse.destroy(); } catch (e) { /* closed */ }
  stopServer();
  for (let i = 0; i < 40 && await portBusy(); i++) await sleep(250);
  const auth = require(path.join(REPO, 'src', 'auth', 'login-auth.js'));
  auth.setPassword(path.join(st, 'state'), 'demo-pass-5678');
  auth.rotateRecoveryCode(path.join(st, 'state'));
  await startServer(st, PROJECT);
  listen(); await sleep(400);
  hashMode = true;
}

// ---------- helper sessions (the sessions Codex starts by itself inside a conversation) ----------
// The server lists them from Codex's own rollout files (<home>\.codex\sessions\**\rollout-*.jsonl, codex-child-sessions.js): a
// file whose first line is session_meta with source.subagent.thread_spawn = { parent_thread_id, agent_path } is a helper of the
// session parent_thread_id, and its later lines are the work log. The helper shots write such files for the Codex session of a
// demo conversation just before they are taken ({ helpers: 'readme' }) and remove them afterwards ({ helpers: null }), so that no
// other picture shows them. The names and texts are the run language's (world.js D.helpers).
let STATE = null; // the demo state folder of the current run (W:\_demo)
// the subagent records demo Claude turns wrote (<home>\.claude\projects\<folder>\<session>\subagents, demo-cli.js { agent })
function removeClaudeSubagents() {
  if (!STATE) return;
  const root = path.join(STATE, 'home', '.claude', 'projects');
  let projects = []; try { projects = fs.readdirSync(root); } catch (e) { return; }
  for (const p of projects) { let ss = []; try { ss = fs.readdirSync(path.join(root, p)); } catch (e) { continue; } for (const s of ss) { const d = path.join(root, p, s, 'subagents'); if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true }); } }
}
let helperFiles = [];
function writeHelpers(key) {
  removeHelpers();
  const parent = C[key], H = W.D.helpers;
  if (!parent || !STATE) { log('  ! helpers: no conversation', key); return; }
  const dir = path.join(STATE, 'home', '.codex', 'sessions', '2026', '12', '10');
  fs.mkdirSync(dir, { recursive: true });
  let t = Date.now() - 40 * 60e3;
  const ts = () => new Date(t += 23000).toISOString();
  const meta = (id, from, name) => ({ type: 'session_meta', timestamp: ts(), payload: { id, cwd: PROJECT, originator: 'codex_cli', parent_thread_id: from, source: { subagent: { thread_spawn: { parent_thread_id: from, agent_path: '/root/' + name } } } } });
  const ev = (type, extra) => ({ type: 'event_msg', timestamp: ts(), payload: { type, ...extra } });
  const say = (text, phase = 'commentary') => ({ type: 'response_item', timestamp: ts(), payload: { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }] } });
  const cmd = (exit, parsed) => ev('item_completed', { item: { type: 'CommandExecution', exit_code: exit, parsed_cmd: parsed } });
  const call = name => ({ type: 'response_item', timestamp: ts(), payload: { type: 'function_call', name } });
  const msg = (kind, text) => ({ type: 'response_item', timestamp: ts(), payload: { type: 'agent_message', content: [{ type: 'input_text', text: `Message Type: ${kind}\nFrom: /root\nPayload:\n${text}` }] } });
  // the model and the running token total the panel's first lines show (codex-child-sessions.js tokenTotals); turn_context comes after
  // task_started, which must stay the second line for the log to find where the helper's own work starts
  const ctx = () => ({ type: 'turn_context', timestamp: ts(), payload: { model: 'gpt-6.2-sol' } });
  const tok = (input, cached, output) => ev('token_count', { info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output } } });
  const a = crypto.randomUUID(), b = crypto.randomUUID(), c = crypto.randomUUID();
  const files = [
    [c, [meta(c, parent, H.c.name), ev('task_started'), ctx(), msg('NEW_TASK', H.c.task), say(H.c.say), cmd(0, [{ type: 'unknown', name: 'npm install' }]), cmd(0, [{ type: 'unknown', name: 'npm test' }]),
      ev('item_completed', { item: { type: 'FileChange', status: 'completed', changes: { 'README.md': {} } } }), say(H.c.final, 'final_answer'), tok(186400, 151200, 2380), ev('task_complete')]],
    [b, [meta(b, a, H.b.name), ev('task_started'), ctx(), msg('NEW_TASK', H.b.task), cmd(0, [{ type: 'unknown', name: 'npm test' }]), say(H.b.final, 'final_answer'), tok(61200, 47900, 910), ev('task_complete')]],
    [a, [meta(a, parent, H.a.name), ev('task_started'), ctx(), msg('NEW_TASK', H.a.task), say(H.a.say), call('shell'),
      cmd(0, [{ type: 'read', path: 'package.json' }, { type: 'read', path: 'README.md' }]), cmd(1, [{ type: 'unknown', name: 'npm run lint' }]),
      msg('MESSAGE', H.a.reply), cmd(0, [{ type: 'search', name: 'rg "node" README.md' }]), say(H.a.final, 'final_answer'), tok(243500, 201300, 3120), ev('task_complete')]]
  ];
  // the list shows the newest file first: a (with b under it), then c
  files.forEach(([id, rows], i) => {
    const f = path.join(dir, `rollout-2026-12-10T09-0${i}-00-${id}.jsonl`);
    fs.writeFileSync(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const at = new Date(Date.now() - (3 - i) * 60e3); fs.utimesSync(f, at, at);
    helperFiles.push(f);
  });
}
function removeHelpers() { for (const f of helperFiles) { try { fs.unlinkSync(f); } catch (e) { /* gone */ } } helperFiles = []; }

// ---------- the demo site (what the side pane's browser tab opens) ----------
// A page such as the demo project's dev server would show (world.js sitePage, in the run's language), served on localhost by this
// process. The demo server's own Chrome opens it (POST /api/browser/open), so its address bar reads http://localhost:5173/; another
// port is taken when 5173 is busy. Only loopback addresses listen.
let site = null, SITE_PORT = 0;
async function startSite() {
  if (site) return;
  // the browser tab shows this page as a picture, which the language check cannot read: its source is checked here instead
  if (LANG === 'en' && langScan.hasHangul(W.sitePage())) throw Error('world.js sitePage() has Korean in the English demo site');
  const handler = (req, res) => {
    if (req.url !== '/' && !req.url.startsWith('/?')) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(W.sitePage());
  };
  const listen = (srv, port, host) => new Promise(res => { srv.once('error', () => res(false)); srv.listen(port, host, () => res(true)); });
  const a = http.createServer(handler);
  if (!await listen(a, 5173, '127.0.0.1')) { if (!await listen(a, 0, '127.0.0.1')) throw Error('the demo site could not listen'); log('  ! port 5173 is busy: the demo site uses', a.address().port); }
  SITE_PORT = a.address().port;
  const b = http.createServer(handler); // localhost may resolve to ::1 first
  site = [a, (await listen(b, SITE_PORT, '::1')) ? b : null].filter(Boolean);
}
function stopSite() { for (const s of site || []) { try { s.close(); s.closeAllConnections && s.closeAllConnections(); } catch (e) { /* closed */ } } site = null; SITE_PORT = 0; }

// ---------- turns and terminals started by a shot's steps ----------
const JOBS = {}; // key -> jobId of a turn a step started ({ send: { …, key } })
let BROWSER_TAB = '';
async function termsNow() { try { return (await getJ('/api/terms')).terms || []; } catch (e) { return []; } }
const newest = (list, kind) => list.filter(t => t.kind === kind && t.status === 'running').sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0] || null;
async function waitTerm(s) {
  const want = s.waitTerm, t0 = Date.now();
  while (Date.now() - t0 < (s.ms || 15000)) {
    const t = newest(await termsNow(), want.kind || 'shell');
    if (t && (!want.text || String((await getJ('/api/term?id=' + encodeURIComponent(t.id)).catch(() => ({}))).text || '').includes(want.text)) && (!want.ask || t.ask)) return t;
    await sleep(200);
  }
  log('  ! prep waitTerm timed out:', JSON.stringify(want)); return null;
}

// ---------- shooting ----------
function resolveUrl(u) { return BASE + String(u).replace(/@([a-z]+)/g, (m, k) => encodeURIComponent(C[k] || '')); }
// a page-side test of an element's text: s.text (contains) or s.re (a RegExp source); true when neither is given
const textTest = s => (s.re ? `(e => new RegExp(${JSON.stringify(s.re)}).test(e.textContent))` : s.text ? `(e => e.textContent.includes(${JSON.stringify(s.text)}))` : '(e => true)');
const what = s => s.text || (s.re ? '/' + s.re + '/' : '');
async function runPrep(page, steps) {
  for (const s of steps || []) {
    if (s.click) {
      const ok = await page.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(s.click)})].filter(e => e.getClientRects().length).find(${textTest(s)}); if (!el) return false; el.scrollIntoView({ block: 'nearest' }); el.click(); return true; })()`);
      if (!ok && !s.optional) log('  ! prep click found nothing:', s.click, what(s));
    } else if (s.eval) { const r = await page.evaluate(s.eval); if (r !== undefined) dbg('eval →', String(r).slice(0, 600)); }
    else if (s.post) await post(s.post, s.body || {});
    else if (s.pane) await openPaneTab(page, s);
    else if ('helpers' in s) { if (s.helpers) writeHelpers(s.helpers); else removeHelpers(); }
    else if ('claudeSubagents' in s) removeClaudeSubagents(); // the records a demo Claude subagent left (demo-cli.js): later pictures do not show them
    else if (s.files) { // put files into an <input type=file> as if they were picked
      const doc = await page.send('DOM.getDocument', { depth: 0 });
      const q = await page.send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: s.files.sel });
      await page.send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: s.files.paths.map(p => p.replace('@project', PROJECT).replace('@attach', path.join(path.dirname(PROJECT), 'attach'))) });
    }
    else if (s.send) {
      if (s.send.key && STATE) { try { fs.unlinkSync(path.join(STATE, 'release-' + s.send.key)); } catch (e) { /* not there */ } }
      const id = await send(s.send.agent, s.send.text, { sessionId: s.send.conv ? C[s.send.conv] : undefined, resume: !!s.send.conv, mode: s.send.mode || 'safe' });
      if (s.send.key) JOBS[s.send.key] = id;
    }
    // a turn a step started: stop it (POST /api/stop, the card's 「중단」), or let a scenario's { hold } / { holdAt } go on and wait for it
    else if (s.stop) { if (JOBS[s.stop]) { await post('/api/stop', { jobId: JOBS[s.stop] }); await waitDone([JOBS[s.stop]], s.ms || 20000); } else log('  ! prep stop: no turn', s.stop); }
    else if (s.release) { if (STATE) fs.writeFileSync(path.join(STATE, 'release-' + s.release), ''); }
    else if (s.waitJob) { if (JOBS[s.waitJob]) await waitDone([JOBS[s.waitJob]], s.ms || 20000); else log('  ! prep waitJob: no turn', s.waitJob); }
    // the side pane's terminals (src/server/terminals.js), straight to the demo server like a window on this PC
    else if (s.waitTerm) await waitTerm(s);
    else if (s.termInput != null) {
      const t = newest(await termsNow(), s.kind || 'shell');
      if (!t) log('  ! prep termInput: no running', s.kind || 'shell', 'terminal');
      else for (const part of [].concat(s.termInput)) { await post('/api/term/input', { id: t.id, data: part }); await sleep(s.gap ?? 700); }
    } else if (s.closeTerms) { for (const t of await termsNow()) await post('/api/term/close', { id: t.id }); }
    // the side pane's browser (src/server/browser-pane.js): open the demo site in a new server tab, or close every tab
    else if (s.browserOpen != null) {
      await startSite();
      const conv = await page.evaluate('(typeof state !== "undefined" && state.sel && state.sel.root) || ""'); // a tab of the conversation on screen (chat.html's `const state` is not a property of window)
      const r = await post('/api/browser/open', { url: `http://localhost:${SITE_PORT}${s.browserOpen || '/'}`, conv });
      BROWSER_TAB = (r.tab && r.tab.id) || '';
      if (!BROWSER_TAB || r.ok === false) log('  ! prep browserOpen:', JSON.stringify(r).slice(0, 300));
    } else if (s.browserClose) {
      const tabs = ((await getJ('/api/browser/tabs').catch(() => ({}))).tabs || []);
      for (const t of tabs) await post('/api/browser/close', { tab: t.id });
      BROWSER_TAB = '';
    }
    else if (s.waitFor) {
      const t0 = Date.now(); let ok = false;
      while (Date.now() - t0 < (s.ms || 8000)) { ok = await page.evaluate(`!!([...document.querySelectorAll(${JSON.stringify(s.waitFor)})].filter(e => e.getClientRects().length).find(${textTest(s)}))`); if (ok) break; await sleep(150); }
      if (!ok && !s.optional) log('  ! prep waitFor timed out:', s.waitFor, what(s));
    } else if (s.scroll) {
      // scroll a scrolling box inside the page (scrolling the top-level window gives black shots in headless Chrome)
      await page.evaluate(`(() => { const sc = document.querySelector(${JSON.stringify(s.scroll)}); if (!sc) return; ${s.to === 'bottom' ? 'sc.scrollTop = sc.scrollHeight;' : s.to === 'top' ? 'sc.scrollTop = 0;' : `const el = [...sc.querySelectorAll(${JSON.stringify(s.to)})].filter(e => e.getClientRects().length).find(${textTest(s)}); if (el) sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - ${s.offset ?? 12};`} })()`);
    } else if (s.hover || s.tap) {
      // a real mouse: buttons that only appear while the pointer is over a row need it
      const r = await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(s.hover || s.tap)}); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      if (!r) log('  ! prep hover/tap found nothing:', s.hover || s.tap);
      else {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
        if (s.tap) { await sleep(150); await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 }); await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 }); }
      }
    }
    await sleep(s.wait ?? 350);
  }
}
// A tab of the side pane (web/side-pane.js), for any registered kind: { pane: type, args, ready, readyJs, ms }. The tab is opened
// through the page's own SidePane.open(type, args, { focus, show }), as a click on a file link or a changed file does. In args,
// '@conv' is the selected conversation's root and '@cwd' its working folder (both read in the page); '@term:<kind>' is the id of the
// newest running terminal of that kind (shell | run | exec) and '@browser' the server tab the last { browserOpen } made (both read
// from the demo server). Then the step waits until the tab's own area shows `ready` (a selector inside the visible tab, default:
// anything but the 「불러오는 중…」 note) and, when given, `readyJs` is true (an expression; `h` is the visible tab's area). A kind
// that is not registered (its feature is off on this PC: no Codex or node-pty for terminals, no Chrome or Chromium for the browser)
// fails the step loudly.
async function openPaneTab(page, s) {
  const args = {};
  for (const [k, v] of Object.entries(s.args || {})) {
    if (typeof v === 'string' && v.startsWith('@term:')) { const t = newest(await termsNow(), v.slice(6)); if (!t) log('  ! pane: no running', v.slice(6), 'terminal for', k); args[k] = t ? t.id : ''; }
    else if (v === '@browser') { if (!BROWSER_TAB) log('  ! pane: no browser tab (a { browserOpen } step first)'); args[k] = BROWSER_TAB; }
    else args[k] = v;
  }
  const r = await page.evaluate(`(() => {
    if (!window.SidePane) return 'no SidePane on this page';
    const st = (typeof state !== 'undefined' && state) || {}, sel = st.sel || {}, sub = v => v === '@conv' ? (sel.root || '') : v === '@cwd' ? (sel.cwd || '') : v;
    const a = {}; for (const [k, v] of Object.entries(${JSON.stringify(args)})) a[k] = sub(v);
    try { const t = SidePane.open(${JSON.stringify(s.pane)}, a, { focus: true, show: true }); return t ? 'ok' : 'no tab'; } catch (e) { return String(e && e.message || e); }
  })()`);
  if (r !== 'ok') { log('  ! pane: could not open a', s.pane, 'tab:', r, '(is that kind of tab on in this demo? terminals need the scripted terminal, the browser needs Chrome or Chromium)'); return; }
  const ready = s.ready || ':scope > :not(.sp-bar):not(:empty)';
  const t0 = Date.now(); let ok = false;
  while (Date.now() - t0 < (s.ms || 8000)) {
    ok = await page.evaluate(`(() => { const h = document.querySelector('#sidePanel .sp-host:not([hidden]):not(.sp-empty)'); if (!h || h.querySelector('.sp-view > .hint:only-child')) return false; if (!h.querySelector(${JSON.stringify(ready)})) return false; ${s.readyJs ? `return !!(${s.readyJs});` : 'return true;'} })()`);
    if (ok) break; await sleep(150);
  }
  if (!ok) log('  ! pane: the', s.pane, 'tab did not show', ready, s.readyJs ? '/ ' + s.readyJs.slice(0, 120) : '');
}
async function clipOf(page, shot) {
  if (!shot.clip) return null;
  if (typeof shot.clip === 'object' && !Array.isArray(shot.clip)) return shot.clip;
  const pad = shot.pad ?? 8;
  // clip: 'a|b' (the first visible match of each), or [{ sel, text | re, last }] (the first visible match whose text fits)
  const parts = Array.isArray(shot.clip) ? shot.clip.map(p => (typeof p === 'string' ? { sel: p } : p)) : shot.clip.split('|').map(sel => ({ sel, text: shot.clipText }));
  return page.evaluate(`(() => {
    const els = ${JSON.stringify(parts)}.map(p => { const all = [...document.querySelectorAll(p.sel)].filter(e => e.getClientRects().length && (p.re ? new RegExp(p.re).test(e.textContent) : !p.text || e.textContent.includes(p.text))); return p.last ? all[all.length - 1] : all[0]; }).filter(Boolean);
    if (!els.length) return null;
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const e of els) { const x = e.getBoundingClientRect(); l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom); }
    const pad = ${pad};
    l = Math.max(0, l - pad); t = Math.max(0, t - pad); r = Math.min(innerWidth, r + pad); b = Math.min(innerHeight, b + pad);
    if (r - l < 4 || b - t < 4) return null; // outside the page: the caller says so
    return { x: l, y: t, width: r - l, height: b - t };
  })()`);
}
// The language check of one picture (lang-scan.js): [] when the picture may be used, else what is wrong with it.
async function checkLanguage(page, shot, clip) {
  const box = clip ? { x: clip.x, y: clip.y, width: clip.width, height: clip.height } : null;
  const allow = [], allowRe = [];
  for (const a of [].concat(shot.langAllow || [])) (a instanceof RegExp ? allowRe.push(a.source) : allow.push(String(a)));
  let scan;
  try { scan = await page.evaluate(langScan.scanExpr({ box, allow, allowRe })); } catch (e) { return ['the language check failed in the page: ' + e.message]; }
  dbg('language check:', scan && scan.lang, scan && scan.scanned, 'texts,', scan && scan.hits.length, 'hits');
  return langScan.verdict(LANG, scan);
}
let LANG_HITS = []; // --lang-report: { shot, problems } of the pictures that failed the language check
// One shot: a clean page, the steps, the picture.
async function shoot(page, st, shot) {
  if (shot.desktop === 'setup' || shot.desktop === 'setup-ready') {
    const bytes = require('./setup')(LANG, shot.desktop);
    const file = path.join(outDir(LANG), shot.name + '.png');
    fs.writeFileSync(file, bytes);
    log('  ' + LANG + '/' + shot.name + '.png  ' + Math.round(bytes.length / 1024) + ' KB');
    return sha256(file);
  }
  if (shot.server === 'hash') await switchToHash(st);
  else if (shot.live) await startLive(st);
  else if (shot.late) await stopLive(st); // a late shot starts a turn of its own: the waiting turns would take its place in the queue
  await page.headers(shot.headers || {});
  if (shot.intercept) {
    // an answer given as a function is made now, from the demo server's current state
    shot.answers = {};
    for (const [k, v] of Object.entries(shot.intercept)) shot.answers[k] = typeof v === 'function' ? await v({ getJ }) : v;
    await page.send('Fetch.enable',{ patterns: Object.keys(shot.intercept).map(u => ({ urlPattern: '*' + u + '*' })) });
  } else await page.send('Fetch.disable');
  await page.view(shot.width || 1366, shot.height || 860);
  // every shot starts from a clean page: what an earlier shot chose (model, open panel, side pane width) is kept in localStorage
  if (shot.desktop) {
    const { render } = require('../../desktop/render');
    await page.go('data:text/html;charset=utf-8;base64,' + Buffer.from(render(LANG)).toString('base64'));
    const own = ['own', 'detached', 'updates', 'restart-update', 'rollback-update'].includes(shot.desktop);
    const remote = shot.desktop.startsWith('remote');
    const state = { panel: !['bar', 'remote-bar'].includes(shot.desktop), reset: true, port: remote ? 0 : own ? 47863 : 47862,
      remote: remote ? 'https://studio.example.org:8443/' : null, signedIn: shot.desktop === 'remote-connected',
      own, sessions: !!shot.accountSessions, auto: true, detached: shot.desktop === 'detached',
      connected: ['bar', 'connected', 'remote-connected', 'remote-bar', 'detached', 'consent', 'permissions', 'retry',
        'updates', 'restart-update', 'rollback-update'].includes(shot.desktop),
      // An existing server can still be running an earlier release.
      version: shot.desktop === 'connected' ? '1.8.0' : require('../../package.json').version };
    if (shot.desktop === 'consent') { state.asking = 'notifications'; state.number = 1; }
    if (shot.desktop === 'retry') {
      state.needsView = true;
      const key = '작업 공간을 열지 못했습니다. WebView2와 데이터 폴더 권한을 확인하세요.';
      state.message = LANG === 'en' ? require('../../web/i18n/en.json')[key] : key;
    }
    if (shot.desktop === 'permissions') state.permissions = { notifications: 'Allow', microphone: 'Deny', clipboard: 'Default' };
    if (['updates','restart-update','rollback-update'].includes(shot.desktop)) {
      const rollback = shot.desktop === 'rollback-update';
      const restart = shot.desktop === 'restart-update';
      state.updates = { enabled: true, automatic: true, installed: true, app: restart ? 'ready' : 'available',
        appVersion: '0.6.3', engine: restart ? 'restart' : rollback ? 'rollback' : 'applied', engineVersion: '1.10.1' };
      if (!restart && !rollback) state.version = state.updates.engineVersion;
    }
    await page.evaluate('window.showDesktop(' + JSON.stringify(state) + ')');
    if (state.updates) await page.evaluate("document.getElementById('updates').open = true");
    if (shot.desktop === 'permissions') await page.evaluate("document.getElementById('permissions').open = true");
  } else {
    await page.go(BASE + '/api/meta');
    await page.evaluate(`try { localStorage.clear(); sessionStorage.clear(); ${shot.storage ? Object.entries(shot.storage).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('') : ''} } catch (e) {}`);
    dbg('open', shot.url || '/');
    if (shot.geminiPanel || shot.chromePanel) {
      // Render the same action popup as Chrome with a local, credential-free
      // snapshot. There is no extension service worker in this file: page.
      await page.go(require('node:url').pathToFileURL(path.resolve(__dirname,'../../chrome-extension/panel.html')).href);
      const gemini=!!shot.geminiPanel, which=shot.geminiPanel || shot.chromePanel;
      const state = gemini ? ({account:'ready',choose:'choose',review:'review'})[which] :
        ({account:'setup',choose:'choose',review:'review',connect:'enter',permissions:'paired'})[which];
      const active=['paired','ready','review'].includes(state);
      const ko=LANG==='ko';
      const names = gemini ? (ko?['가격 반올림 검토','결제 단계 확인']:['Review rounding','Check the checkout flow']) :
        (ko?['장바구니 검토','결제 단계 확인']:['Review the cart','Check the checkout flow']);
      const choices=names.map((title,i)=>({title,conv:['0424a0a2','8e4521b4'][i]}));
      const data={
        state,active,managed:active,setup:state==='setup',site:gemini || state==='setup'?'':'https://example.com',
        server:state==='enter'?'':'https://acc.example.com',registered:!['setup','enter'].includes(state),
        account:gemini || active,workspace:gemini && active,autoApprove:state==='ready',remember:state==='ready',
        choices:state==='choose'?choices:[],grants:{site:state==='paired',any:state==='paired'},
        current:gemini && state==='review'?choices[0]:null,conversation:active?names[0]:'',
        reviewId:state==='review'?'demo':null, pending:state==='review'?{type:'chrome_read',agent:'Codex',access:'ask'}:null,
        question:ko?'가격을 반올림할 때 어떤 경우를 확인하면 좋을까요?':'Which cases should I check when rounding a price?'
      };
      const list=active?[{id:'demo',label:gemini?'Gemini Web':'https://example.com',review:!!data.reviewId}]:[];
      const snapshot={id:'demo',kind:gemini?'gemini':'tab',here:!data.workspace,list,data};
      await page.evaluate(`(() => { lang.value=${JSON.stringify(LANG)}; draw(${JSON.stringify(snapshot)}); })()`);
    } else await page.go(resolveUrl(shot.url || '/'));
  }
  await sleep(shot.settle ?? (shot.desktop ? 300 : 2200));
  // the text cursor blinks, and the "↓ 맨 아래로" button follows the scrolling: neither belongs in a picture
  await page.evaluate(`(() => { const st = document.createElement('style'); st.textContent = '*{caret-color:transparent !important} #jump{display:none !important}'; document.head.appendChild(st); })()`);
  dbg('prep');
  await runPrep(page, shot.prep);
  dbg('clip');
  await sleep(250);
  const clip = await clipOf(page, shot);
  if (shot.clip && !clip) throw Error('clip element not found or outside the page: ' + JSON.stringify(shot.clip));
  dbg('clip', JSON.stringify(clip));
  // the picture must be in the run's language: English pictures show no Hangul (a failing picture is not written, unless
  // --lang-report asks for a survey)
  const problems = await checkLanguage(page, shot, clip);
  if (problems.length) {
    if (!LANG_REPORT) {
      if (shot.after) await runPrep(page, shot.after).catch(() => {});
      throw Error(`language check: ${problems.length} problem(s), picture not written\n      ${problems.join('\n      ')}`);
    }
    LANG_HITS.push({ shot: shot.name, problems });
    log(`  ! ${LANG}/${shot.name}: language check failed (written anyway: --lang-report)\n      ${problems.join('\n      ')}`);
  }
  const file = path.join(outDir(LANG), shot.name + '.png');
  const size = await page.shot(file, clip);
  log(`  ${LANG}/${shot.name}.png  ${Math.round(size / 1024)} KB${size > 400 * 1024 ? ' (over 400 KB)' : ''}`);
  if (shot.after) await runPrep(page, shot.after);
  return problems.length ? null : sha256(file);
}

// ---------- catalog.md (one per language) ----------
function loadEnglish() {
  const f = path.join(__dirname, 'shots.en.js');
  try { delete require.cache[require.resolve(f)]; return require(f) || {}; } catch (e) { log('  ! shots.en.js could not be read:', e.message); return {}; }
}
function writeCatalog(lang) {
  if (LANG !== lang || !SHOTS.length) useLang(lang);
  const esc = s => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, '<br>');
  const en = lang === 'en' ? loadEnglish() : null;
  const gaps = [];
  // the English words of a shot; a missing one falls back to the Korean and is reported
  const pick = (s, field, ko) => {
    if (!en) return ko;
    const v = en[s.name] && en[s.name][field];
    if (v) return v;
    if (ko) gaps.push(`${s.name}.${field}`);
    return ko;
  };
  const K = lang === 'en' ? {
    head: ['# Screenshots (docs/images/en)', '',
      '> `node scripts/docs-shots/capture.js` makes this table and the pictures together. Do not edit it by hand: edit `scripts/docs-shots/shots.js` (the shots) and `scripts/docs-shots/shots.en.js` (the English words).',
      '> Desktop pictures use the embedded window. Other pictures use a demo server driven by fake CLIs (an invented project `W:\\shop-cart`, computer name `DEMO-PC`), with the window in English. No real model was called and no real records were used.',
      '> Each picture is `dark/<name>.png` (the window has one theme; the folder keeps its old name).',
      '> "How it was made": **Real** = what the demo server drew · **Staged** = shown through the demo server\'s real path, but the situation itself was set up · **Intercepted** = part of what the page received was replaced.', '',
      '| File | Screen · state | How it was made |', '|---|---|---|'],
    pic: 'picture', real: 'Real', icpt: 'Intercepted: '
  } : {
    head: ['# 그림 목록 (docs/images/ko)', '',
      '> `node scripts/docs-shots/capture.js`가 이 표와 그림을 함께 다시 만듭니다. 손으로 고치지 말고 `scripts/docs-shots/shots.js`를 고치세요.',
      '> 데스크톱은 프로그램의 내장 화면을 찍었습니다. 나머지는 가짜 CLI를 쓰는 시연용 서버에서 찍었습니다(가상의 프로젝트 `W:\\shop-cart`, 컴퓨터 이름 `DEMO-PC`, 화면 언어 한국어). 실제 모델 호출이나 실제 기록은 없습니다.',
      '> 그림 파일은 `dark/<이름>.png`입니다(화면 테마는 하나이고, 폴더 이름은 예전 그대로입니다).',
      '> 「만든 방법」 칸: **실제** = 시연 서버가 실제로 그린 화면 · **재현** = 시연 서버의 실제 경로로 띄웠지만 그 상황 자체는 흉내 낸 것 · **가로채기** = 페이지가 받는 응답 일부를 바꿔 채운 것.', '',
      '| 파일 | 화면 · 상태 | 만든 방법 |', '|---|---|---|'],
    pic: '그림', real: '실제', icpt: '가로채기: '
  };
  const lines = [...K.head];
  for (const s of SHOTS) {
    const how = s.how ? pick(s, 'how', s.how) : (en && en[s.name] && en[s.name].how) || (s.intercept ? K.icpt + Object.keys(s.intercept).join(', ') : K.real);
    const files = `**${s.name}**<br>[${K.pic}](${THEME_DIR}/${s.name}.png)`;
    lines.push(`| ${files} | **${esc(pick(s, 'title', s.title))}** · ${s.width || 1366}px<br>${esc(pick(s, 'desc', s.desc))} | ${esc(how)} |`);
  }
  fs.mkdirSync(path.join(IMAGES, lang), { recursive: true });
  fs.writeFileSync(path.join(IMAGES, lang, 'catalog.md'), lines.join('\n') + '\n');
  log(`${lang}/catalog.md written (${SHOTS.length} shots)`);
  if (gaps.length) {
    const byShot = new Set(gaps.map(g => g.split('.')[0]));
    log(`  ! shots.en.js has no English for ${gaps.length} field(s) of ${byShot.size} shot(s); the Korean text stands in. First: ${gaps.slice(0, 6).join(', ')}${gaps.length > 6 ? ' …' : ''}`);
  }
}

// ---------- one language ----------
const want = s => !ONLY.length || ONLY.some(o => o.endsWith('*') ? s.name.startsWith(o.slice(0, -1)) : s.name === o);
async function shootAll(st) {
  const list = SHOTS.filter(want).map(s => ({ ...s }));
  // Reuse the same running demo for the two moments. When just the second
  // image is requested, start that demo here and always release it last.
  const older = list.find(s => s.name === 'chat-send-earlier');
  if (older) {
    const lead = list.find(s => s.name === 'chat-lead-running');
    const run = lead || SHOTS.find(s => s.name === 'chat-lead-running');
    if (!lead) older.prep = [...run.prep, ...older.prep];
    older.after = run.after;
    if (lead) delete lead.after;
  }
  // shots that need the waiting turns go last, so the earlier ones show a quiet window; then the late shots, which add a turn
  // to a demo conversation that no later shot should show; and the hashed-password shots after those (the server is restarted)
  const rank = s => (s.server === 'hash' ? 3 : s.late ? 2 : s.live ? 1 : 0);
  list.sort((a, b) => rank(a) - rank(b));
  fs.mkdirSync(outDir(LANG), { recursive: true });
  const page = await launch(LANG);
  const handler = shot => d => {
    if (d.method !== 'Fetch.requestPaused' || !shot || !shot.intercept) return;
    const key = Object.keys(shot.intercept).find(u => d.params.request.url.includes(u));
    if (!key) return page.send('Fetch.continueRequest', { requestId: d.params.requestId });
    page.send('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }], body: Buffer.from(JSON.stringify((shot.answers || shot.intercept)[key])).toString('base64') });
  };
  let current = null;
  page.listen(d => handler(current)(d));
  const failed = [], warned = [], passed = {}, dropped = new Set();
  try {
    for (const shot of list) {
      current = shot;
      log('shot', `${LANG}/${shot.name}`);
      const w0 = WARNS;
      try { const h = await shoot(page, st, shot); if (h) passed[shot.name] = h; else dropped.add(shot.name); } catch (e) { failed.push(shot.name); log('  ! failed:', e.message); }
      if (WARNS > w0 && !failed.includes(shot.name)) warned.push(shot.name);
    }
  } finally {
    await page.close();
    await stopLive(st).catch(() => {});
  }
  // the language record: the pictures that passed, by their hash; a picture that failed (and was written anyway with
  // --lang-report) loses its old entry, so docs:check names it
  writeLangRecord(LANG, passed, dropped, !ONLY.length);
  if (LANG_REPORT) {
    const f = path.join(IMAGES, LANG, 'lang-report.json');
    fs.writeFileSync(f, JSON.stringify({ lang: LANG, at: new Date().toISOString(), failed: LANG_HITS }, null, 1) + '\n');
    log(`language report: ${LANG_HITS.length} picture(s) failed the check → ${f}`);
  }
  // a full run owns its folders: a picture of a shot that is no longer in shots.js goes, and so does the old light theme's folder
  if (!ONLY.length) {
    const names = new Set(SHOTS.map(s => s.name + '.png'));
    for (const f of fs.readdirSync(outDir(LANG))) if (f.endsWith('.png') && !names.has(f)) { fs.unlinkSync(path.join(outDir(LANG), f)); log(`  removed ${LANG}/${THEME_DIR}/${f} (no longer in shots.js)`); }
    const light = path.join(IMAGES, LANG, 'light');
    if (fs.existsSync(light)) {
      for (const f of fs.readdirSync(light)) if (f.endsWith('.png')) { fs.unlinkSync(path.join(light, f)); log(`  removed ${LANG}/light/${f} (the window has one theme)`); }
      try { fs.rmdirSync(light); } catch (e) { log(`  ! ${LANG}/light is not empty; left as it is`); }
    }
  }
  if (U.missing.size) log(`  ! ${LANG}: UI text the steps looked for has no translation (the window shows it in Korean too): ${[...U.missing].join(' · ')}`);
  return { n: list.length, failed, warned };
}
function resetRun() {
  events.length = 0; for (const k of Object.keys(C)) delete C[k];
  live = { started: false, ids: [] }; hashMode = false; PROJECT = null; STATE = null; helperFiles = []; LANG_HITS = [];
  for (const k of Object.keys(JOBS)) delete JOBS[k];
  BROWSER_TAB = '';
}
async function runLang(lang) {
  resetRun();
  useLang(lang);
  log(`==== ${lang}: ${lang === 'en' ? 'English' : 'Korean'} window and demo ====`);
  if (!KEEP && ONLY.length && SHOTS.filter(want).length && SHOTS.filter(want).every(s => s.desktop)) {
    const result = await shootAll(null);
    writeCatalog(lang);
    return result;
  }
  setupDrive();
  const st = path.join(DRIVE + '\\', '_demo');
  STATE = st;
  PROJECT = path.join(DRIVE + '\\', 'shop-cart');
  log('demo drive', DRIVE, '→', ROOT);
  writeDemoFiles(st, PROJECT);
  await startServer(st, PROJECT);
  listen(); await sleep(400);
  await seed(st);
  const r = await shootAll(st);
  writeCatalog(lang);
  return r;
}

// ---------- main ----------
async function main() {
  const t0 = Date.now();
  if (argv.includes('--catalog-only')) { for (const l of LANGS) writeCatalog(l); return; }
  const results = [];
  if (REUSE) {
    // a demo server left running by an earlier `--keep` run: shoot again without seeding (quick while editing shots.js)
    const m = await getJ('/api/meta').catch(() => null);
    const bin = m && m.bins && m.bins.claude ? String(m.bins.claude) : '';
    if (!/\\_demo\\bin\\claude\.cjs$/i.test(bin)) throw Error('--reuse: no demo server of this tool answers on port ' + PORT);
    const st = path.dirname(path.dirname(bin));
    const saved = JSON.parse(fs.readFileSync(path.join(st, 'roots.json'), 'utf8'));
    const lang = saved.lang || 'ko';
    if (LANG_ARG && LANG_ARG !== 'all' && LANG_ARG !== lang) throw Error(`--reuse: the running demo server is in ${lang}, not ${LANG_ARG}`);
    resetRun(); useLang(lang);
    PROJECT = saved.project; Object.assign(C, saved.C); STATE = st;
    listen(); await sleep(300);
    results.push({ lang, ...(await shootAll(st)) });
    writeCatalog(lang);
  } else {
    if (await portBusy()) throw Error(`port ${PORT} is already in use: stop what runs there first`);
    for (let i = 0; i < LANGS.length; i++) {
      results.push({ lang: LANGS[i], ...(await runLang(LANGS[i])) });
      if (i < LANGS.length - 1) { cleanup(); for (let k = 0; k < 40 && await portBusy(); k++) await sleep(250); }
    }
  }
  for (const r of results) log(`done ${r.lang}: ${r.n - r.failed.length}/${r.n} shots${r.failed.length ? ' · failed: ' + r.failed.join(', ') : ''}${r.warned.length ? ' · with warnings: ' + r.warned.join(', ') : ''}`);
  log(`all done in ${Math.round((Date.now() - t0) / 1000)} s`);
  if (results.some(r => r.failed.length)) process.exitCode = 2;
  if (KEEP && !REUSE) { log(`--keep: the ${LANG} demo server stays at ${BASE} (Ctrl+C stops it and removes the demo drive)`); await new Promise(() => {}); }
}
function cleanup() { try { if (sse) sse.destroy(); } catch (e) { /* closed */ } sse = null; stopSite(); stopServer(); teardownDrive(); try { fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { /* locked: left in the temp folder */ } }
process.on('SIGINT', () => { if (!REUSE) cleanup(); process.exit(130); });
if (require.main === module) main().then(() => { if (REUSE) { try { sse && sse.destroy(); } catch (e) { /* closed */ } stopSite(); process.exit(process.exitCode || 0); } cleanup(); }, e => { console.error('error:', e.stack || e.message); if (!REUSE) cleanup(); else stopSite(); process.exitCode = 1; setTimeout(() => process.exit(1), 300); });
module.exports = { BASE, C, PORT };
