'use strict';
// Token-free test of deleting a conversation (POST /api/delete, conversation-purge.js deleteConversation / purgeDeleted).
// It starts a live-view.js as a second instance on port 47867 with fake CLIs (tests/shared-conversation: instance.js, fake-cli.js),
// with its own log, state, uploads and working folder in a temp folder. No model is called and the production server is not touched.
// Covered: refusals (missing header, unknown id, a queued turn, a running turn, a schedule or a team that names the conversation),
// the delete of a hidden conversation sent to two models (gone from the list and the entries, its lines gone from the log, its step
// files and turn records gone, its own attachment removed and a shared one kept, its folder pointer and project-map entry gone), the
// other conversation untouched, a second delete, a line another process appends between two deletes, a later record of a deleted
// session showing up as a new conversation without the old turns, and after a restart: still gone, and a delete cut short (a
// tombstone with its purge still pending) finished at start.
// Usage: node tests/conversation-delete/delete-test.js [path to a live-view.js]      Exit code 0 = all checks passed.
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
const WRAP = path.join(__dirname, '..', 'shared-conversation', 'instance.js');
const PORT = 47867;
const ST = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-delete-'));
const WORK = path.join(ST, 'work'); fs.mkdirSync(WORK, { recursive: true });
const LOG = path.join(ST, 'handoff.jsonl'), STATE = path.join(ST, 'state');
const fake = cfg => fs.writeFileSync(path.join(ST, 'fake.json'), JSON.stringify(cfg));
fake({ delay: { claude: 300, codex: 300, antigravity: 300 } });

let failed = 0; const out = [];
const check = (name, ok, detail) => { out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  <- ' + String(detail).slice(0, 600)}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (method, pth, body, headers) => new Promise(resolve => {
  const d = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: pth, method, timeout: 30000, headers: { 'Content-Type': 'application/json', ...(headers === undefined ? { 'X-Agent-Chat': '1' } : headers), ...(d ? { 'Content-Length': Buffer.byteLength(d) } : {}) } }, x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: x.statusCode, json: j, raw: s }); }); });
  r.on('error', e => resolve({ status: 0, error: e.code })); r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
  if (d) r.write(d); r.end();
});
const events = [];
function listen() {
  http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, res => {
    let buf = '';
    res.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (chunk.match(/^event: (.*)$/m) || [])[1]; const data = (chunk.match(/^data: (.*)$/m) || [])[1]; if (!ev) continue; try { events.push({ ev, d: JSON.parse(data) }); } catch (e) { /* skip */ } } });
    res.on('error', () => {});
  }).on('error', () => {});
}
const until = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 30000)) { const hit = await pred(); if (hit) return hit; await sleep(80); } return null; };
const doneOf = id => events.find(e => e.ev === 'job.done' && e.d.jobId === id);
const waitDone = ids => until(() => ids.every(doneOf), 30000);
const normp = p => String(p || '').split('\\').join('/').replace(/[/]+$/, '').toLowerCase();
const convs = async () => ((await call('GET', '/api/sessions?history=1')).json || {}).sessions || [];
const mineConvs = async () => (await convs()).filter(c => normp(c.cwd) === normp(WORK) || /^ext-|^crash-/.test(c.root)); // the list also holds this PC's own app sessions
const logText = () => { try { return fs.readFileSync(LOG, 'utf8'); } catch (e) { return ''; } };
const state = () => { try { return JSON.parse(fs.readFileSync(path.join(STATE, 'webchat-sessions.json'), 'utf8')); } catch (e) { return {}; } };
const stepsFile = id => path.join(STATE, 'steps', String(id).replace(/[^\w.-]+/g, '_').slice(0, 120) + '.jsonl');
const entriesOf = async id => ((await call('GET', '/api/entries?session=' + encodeURIComponent(id) + '&limit=5000')).json || {}).entries || [];
const toc = async conv => (await call('GET', '/api/turns?op=toc&limit=50&conv=' + encodeURIComponent(conv))).json || {};
async function send(agent, text, extra) {
  const r = await call('POST', '/api/send', { agent, text, cwd: WORK, mode: 'readonly', ...extra });
  if (!r.json || !r.json.jobId) check(`send to ${agent}`, false, JSON.stringify(r));
  return r.json && r.json.jobId;
}
async function upload(name, text) {
  const r = await call('POST', '/api/upload', { name, type: 'text/plain', data: Buffer.from(text).toString('base64') });
  return r.json || {};
}

let server = null, closed = null, log = '';
async function start() {
  log = '';
  server = spawn(process.execPath, [WRAP, FILE, String(PORT)], { cwd: os.homedir(), env: { ...process.env, SHARED_TEST_DIR: ST, AGENTCHAT_LANG: 'ko' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  closed = new Promise(r => server.on('close', r));
  const up = await until(() => new RegExp(':' + PORT).test(log), 20000);
  if (!up) return false;
  listen(); await sleep(400);
  return true;
}
async function stop() { try { server.kill(); } catch (e) { /* gone */ } await Promise.race([closed, sleep(5000)]); await sleep(300); }
async function finish() {
  await stop();
  try { fs.rmSync(ST, { recursive: true, force: true }); } catch (e) { /* left in the temp folder */ }
  console.log(out.join('\n'));
  console.log(failed ? `\n${failed} FAILED of ${out.length}` : `\nall ${out.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

(async () => {
  if ((await call('GET', '/api/meta')).status !== 0) { console.error(`port ${PORT} is already in use on this PC; stop whatever uses it and run again`); process.exit(2); }
  if (!await start()) { console.error('the test instance did not start:\n' + log.slice(-800)); await stop(); process.exit(2); }
  const meta = (await call('GET', '/api/meta')).json || {};
  if (!meta.bins || path.resolve(meta.bins.claude) !== path.join(ST, 'bin', 'claude.cjs')) { console.error('port is not serving this test instance'); await stop(); process.exit(2); }

  // ---- two conversations: A sent to two models (with attachments), B to one ----
  const own = await upload('own.txt', 'only conversation A uses this');
  const shared = await upload('shared.txt', 'A and B both use this');
  check('two files uploaded', !!own.path && !!shared.path && fs.existsSync(own.path) && fs.existsSync(shared.path), JSON.stringify([own, shared]));
  const group = 'g' + Date.now().toString(36);
  const att = [{ path: own.path, name: own.name, type: own.type }, { path: shared.path, name: shared.name, type: shared.type }];
  const a1 = await send('claude', '대화 A의 첫 요청', { resume: false, group, groupAgents: ['claude', 'codex'], attachments: att });
  const a2 = await send('codex', '대화 A의 첫 요청', { resume: false, group, groupAgents: ['claude', 'codex'], attachments: att });
  await waitDone([a1, a2]); await sleep(700);
  const b1 = await send('claude', '대화 B의 요청', { resume: false, attachments: [{ path: shared.path, name: shared.name, type: shared.type }] });
  await waitDone([b1]); await sleep(700);
  let list = await mineConvs();
  const A = list.find(c => c.members.length === 2) || { members: [] };
  const B = list.find(c => c.root !== A.root) || { members: [] };
  check('A is one conversation of two models and B another', list.length === 2 && A.agents && A.agents.length === 2 && B.members.length === 1, JSON.stringify(list.map(c => [c.root, c.agents, c.members])));
  const a3 = await send('claude', '대화 A의 두 번째 요청', { sessionId: A.root });
  await waitDone([a3]); await sleep(700);
  list = await mineConvs();
  const Aids = (list.find(c => c.root === A.root) || A).members;
  const Bbefore = list.find(c => c.root === B.root) || {};
  const tocA = await toc(A.root), tocB = await toc(B.root);
  const refA = tocA.lines && (tocA.lines[0] || '').match(/^v([0-9a-f]{8})/);
  check('before: A\'s ids are in the log, its steps files and turn records exist', Aids.every(id => logText().includes(id)) && Aids.every(id => fs.existsSync(stepsFile(id))) && tocA.lines && tocA.lines.length === 3 && !!refA, JSON.stringify({ Aids, toc: tocA.lines, steps: Aids.map(id => fs.existsSync(stepsFile(id))) }));
  check('before: B has its turn record', tocB.lines && tocB.lines.length === 1, JSON.stringify(tocB));

  // ---- refusals ----
  let r = await call('POST', '/api/delete', { root: A.root }, {});
  check('without the X-Agent-Chat header: refused', r.status === 403, JSON.stringify(r));
  r = await call('POST', '/api/delete', { root: 'no-such-conversation-123' });
  check('an unknown conversation: 404', r.status === 404, JSON.stringify(r));
  r = await call('POST', '/api/delete', { root: '../x' });
  check('a malformed id: 400', r.status === 400, JSON.stringify(r));
  // a queued turn of A: one Claude turn at a time, B's long turn runs first
  await call('POST', '/api/setting', { parallel: 1 });
  fake({ delay: { claude: 2500, codex: 300, antigravity: 300 } });
  const lines0 = logText();
  const bLong = await send('claude', '대화 B의 긴 요청', { sessionId: B.root });
  await until(() => events.find(e => e.ev === 'job.start' && e.d.jobId === bLong), 15000);
  const aQueued = await send('claude', '대화 A에서 기다리는 요청', { sessionId: A.root });
  const q = await until(() => events.find(e => e.ev === 'job.queued' && e.d.jobId === aQueued), 5000);
  r = await call('POST', '/api/delete', { root: A.root });
  check('a waiting (queued) turn: 409 with a reason, nothing removed', !!q && r.status === 409 && /진행 중이거나 기다리는 턴/.test((r.json || {}).error || '') && logText().startsWith(lines0) && !state().deleted?.[A.root], JSON.stringify([!!q, r]));
  await until(() => events.find(e => e.ev === 'job.start' && e.d.jobId === aQueued), 15000);
  r = await call('POST', '/api/delete', { root: A.members[1] || A.root }); // by a member's id: the same conversation
  check('a running turn: 409, nothing removed', r.status === 409 && Aids.every(id => logText().includes(id)) && !state().deleted?.[A.root], JSON.stringify(r));
  await waitDone([bLong, aQueued]); await sleep(700);
  fake({ delay: { claude: 300, codex: 300, antigravity: 300 } });
  await call('POST', '/api/setting', { parallel: 3 });
  // a team naming A
  const team = (await call('POST', '/api/team', { op: 'save', team: { name: '삭제 시험 팀', flow: 'parallel', merge: false, members: [{ root: A.root }, { root: B.root }] } })).json || {};
  r = await call('POST', '/api/delete', { root: A.root });
  check('a team naming the conversation: 409 naming the team', r.status === 409 && /삭제 시험 팀/.test((r.json || {}).error || ''), JSON.stringify(r));
  await call('POST', '/api/team', { op: 'delete', id: (team.team || {}).id });
  // a schedule that goes on in one conversation (C, made by its first run)
  const sch = ((await call('POST', '/api/schedule', { op: 'save', schedule: { kind: 'prompt', name: '삭제 시험 예약', time: '03:00', days: [], enabled: false, agent: 'claude', mode: 'readonly', conv: 'same', cwd: WORK, text: '예약된 요청' } })).json || {}).schedule || {};
  await call('POST', '/api/schedule', { op: 'run', id: sch.id });
  const ran = await until(() => events.find(e => e.ev === 'schedule.ran' && e.d.id === sch.id), 20000);
  const C = ran && ran.d.root;
  await sleep(700);
  r = await call('POST', '/api/delete', { root: C });
  check('a schedule that goes on in the conversation: 409 naming the schedule', !!C && r.status === 409 && /삭제 시험 예약/.test((r.json || {}).error || ''), JSON.stringify([C, r]));
  await call('POST', '/api/schedule', { op: 'delete', id: sch.id });

  // ---- delete A (hidden first: a hidden conversation can be deleted too) ----
  await call('POST', '/api/flag', { root: A.root, hidden: true });
  const extId = 'ext-' + Date.now().toString(36) + '-other-process';
  fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), agent: 'claude', host: 'OTHER', cwd: WORK, project: 'work', session_id: extId, role: 'user', summary: '다른 프로세스가 쓴 줄' }) + '\n');
  await sleep(50);
  const tocAll = await toc(A.root);
  // Conversation removal and the usage ledger have separate lifetimes.
  const usageFile = path.join(STATE, 'usage.jsonl');
  const turnRows = () => fs.readFileSync(usageFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    .filter(row => [a1, a2, a3].includes(row.jobId));
  const modelCounts = async () => {
    const report = (await call('GET', '/api/usage?period=all')).json;
    return report.models.map(m => [m.agent, m.model, !!m.sub, m.input, m.cached, m.cache_write, m.output]).sort();
  };
  const kept = turnRows(), counts = await modelCounts();
  check('the three turns in A have usage on both providers', kept.length === 3 &&
    ['claude', 'codex'].every(agent => kept.some(row => row.agent === agent) && counts.some(row => row[0] === agent)), 'missing usage');
  const evFrom = events.length;
  r = await call('POST', '/api/delete', { root: A.root });
  check('delete A: ok and complete', r.status === 200 && r.json && r.json.ok && r.json.complete === true && Aids.every(id => r.json.members.includes(id)), JSON.stringify(r));
  check('removing A keeps all three usage records', JSON.stringify(turnRows()) === JSON.stringify(kept), 'usage rows changed');
  const heard = await until(() => events.slice(evFrom).some(e => e.ev === 'conv.deleted' && e.d.root === A.root), 3000);
  check('…the other pages hear conv.deleted', !!heard, JSON.stringify([events.length, evFrom, events.slice(-5).map(e => e.ev)]));
  list = await mineConvs();
  check('…A is gone from the list (no member shows up as a conversation)', !list.some(c => Aids.includes(c.root) || c.members.some(m => Aids.includes(m))), JSON.stringify(list.map(c => c.root)));
  const Bnow = list.find(c => c.root === B.root) || {};
  check('…B is still there with all its records', Bnow.count === (Bbefore.count || 0) + 2 && Bnow.members.join() === B.members.join(), JSON.stringify([Bbefore.count, Bnow.count]));
  check('…A has no entries any more', (await entriesOf(A.root)).length === 0 && (await entriesOf(Aids[1])).length === 0, 'entries left');
  const lt = logText();
  check('…none of A\'s ids is in the log file any more; B\'s and the other process\'s lines are', Aids.every(id => !lt.includes(id)) && lt.includes(B.root) && lt.includes(extId), JSON.stringify(Aids.filter(id => lt.includes(id))));
  check('…A\'s steps files are gone, B\'s stays', Aids.every(id => !fs.existsSync(stepsFile(id))) && fs.existsSync(stepsFile(B.root)), JSON.stringify(Aids.map(id => fs.existsSync(stepsFile(id)))));
  const tocAfter = await toc(A.root), verAfter = await call('GET', '/api/turns?op=version&ref=' + (refA ? refA[0] : 'v0'));
  check('…A\'s turn records are gone (table of contents empty, its version unknown); B\'s remain', tocAll.lines && tocAll.lines.length >= 3 && (!tocAfter.lines || tocAfter.lines.length === 0) && verAfter.status !== 200 && ((await toc(B.root)).lines || []).length === 2, JSON.stringify([tocAfter, verAfter.status, verAfter.raw && verAfter.raw.slice(0, 120)]));
  check('…the file only A used is removed, the one B uses too is kept', !fs.existsSync(own.path) && fs.existsSync(shared.path), JSON.stringify([fs.existsSync(own.path), fs.existsSync(shared.path)]));
  const st = state();
  const pointers = Object.values(st.byFolder || {}).map(v => v && v.session_id);
  check('…state: tombstones for every id, no name/flag/link/folder pointer left, nothing pending', Aids.every(id => st.deleted && st.deleted[id]) && !Aids.some(id => (st.hidden || {})[id] || (st.names || {})[id] || (st.links || {})[id] || (st.created || {})[id] || pointers.includes(id)) && Array.isArray(st.deletePending) && st.deletePending.length === 0, JSON.stringify({ deleted: st.deleted, hidden: st.hidden, links: st.links, byFolder: st.byFolder, pending: st.deletePending }));
  let map = null; try { map = JSON.parse(fs.readFileSync(path.join(STATE, 'project-map.json'), 'utf8')); } catch (e) { map = null; }
  check('…the hooks\' project map no longer names A\'s sessions', !map || !Aids.some(id => (map.sessions || {})[id] || (map.convs || {})[id]), JSON.stringify(map && map.sessions));
  r = await call('GET', '/api/deleted?session=' + encodeURIComponent(A.root));
  check('…/api/deleted names it for the version pages', r.status === 200 && !!(r.json || {}).deleted, JSON.stringify(r));
  r = await call('POST', '/api/delete', { root: A.root });
  check('a second delete of A is harmless', r.status === 200 && r.json && r.json.ok && r.json.already === true, JSON.stringify(r));

  // ---- a line appended by another process between two deletes survives the second ----
  const ext2 = 'ext-' + Date.now().toString(36) + '-between';
  fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), agent: 'codex', host: 'OTHER', cwd: WORK, project: 'work', session_id: ext2, role: 'user', summary: '두 삭제 사이에 쓴 줄' }) + '\n');
  r = await call('POST', '/api/delete', { root: C });
  const lt2 = logText();
  check('delete C (its schedule removed first): ok, and the line appended in between survives', r.status === 200 && r.json && r.json.ok && !lt2.includes(C) && lt2.includes(ext2) && lt2.includes(extId), JSON.stringify(r));
  check('…the other process\'s records are still listed and readable', (await entriesOf(ext2)).length === 1 && (await entriesOf(extId)).length === 1, 'missing entries');

  // ---- a later record of a deleted session: a new conversation without the old turns ----
  await sleep(30);
  const later = Aids[0];
  const t1 = new Date().toISOString();
  fs.appendFileSync(LOG, JSON.stringify({ ts: t1, agent: 'claude', host: 'TEST', cwd: WORK, project: 'work', session_id: later, role: 'user', summary: '삭제 뒤 앱에서 이어 쓴 요청' }) + '\n' + JSON.stringify({ ts: new Date(Date.parse(t1) + 5).toISOString(), agent: 'claude', host: 'TEST', cwd: WORK, project: 'work', session_id: later, role: 'assistant', summary: '삭제 뒤의 답' }) + '\n');
  await sleep(100);
  list = await mineConvs();
  const again = list.find(c => c.root === later);
  const againEntries = await entriesOf(later);
  check('a turn on a deleted session after the delete is a new conversation holding only the new records', !!again && again.count === 2 && again.members.length === 1 && !again.hidden && againEntries.length === 2 && againEntries.every(e => String(e.ts) >= t1), JSON.stringify([again, againEntries.map(e => e.summary)]));

  // ---- restart: still gone; a delete cut short is finished at start ----
  await stop();
  const crash = 'crash-' + Date.now().toString(36) + '-session';
  const old = new Date(Date.now() - 60000).toISOString();
  fs.appendFileSync(LOG, JSON.stringify({ ts: old, agent: 'claude', host: 'TEST', cwd: WORK, project: 'work', session_id: crash, role: 'user', summary: '지우다 끊긴 대화' }) + '\n');
  const raw = state(); const at = new Date().toISOString();
  raw.deleted = { ...(raw.deleted || {}), [crash]: at }; raw.deletePending = [...(raw.deletePending || []), { root: crash, ids: [crash], at, uploads: [] }];
  fs.writeFileSync(path.join(STATE, 'webchat-sessions.json'), JSON.stringify(raw));
  if (!await start()) { check('the instance starts again', false, log.slice(-600)); return finish(); }
  list = await mineConvs();
  check('after a restart: A is still gone, B and the later conversation are there', !list.some(c => Aids.slice(1).includes(c.root)) && list.some(c => c.root === B.root) && (list.find(c => c.root === later) || {}).count === 2 && !list.some(c => c.root === crash), JSON.stringify(list.map(c => [c.root, c.count])));
  const purged = await until(() => !logText().includes(crash) && (state().deletePending || []).length === 0, 15000);
  check('…a delete cut short (tombstone written, purge pending) is finished at start', !!purged, JSON.stringify({ inLog: logText().includes(crash), pending: state().deletePending }));
  check('the same per-model token counts survive removal, restart and pending cleanup',
    JSON.stringify(turnRows()) === JSON.stringify(kept) && JSON.stringify(await modelCounts()) === JSON.stringify(counts), 'usage changed after restart');
  await finish();
})().catch(async e => { console.error('harness error', e); try { await stop(); } catch (x) { /* gone */ } process.exit(2); });
