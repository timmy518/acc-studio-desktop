'use strict';
// Antigravity (agy) <-> shared handoff log hook (2026-11-08).
// Usage (as a hook command, see ~/.gemini/config/hooks.json): node handoff-agy.js <session-start|pre-invocation|stop>
// The hook payload arrives as JSON on stdin; the reply goes to stdout as JSON (Antigravity requires JSON there).
//   stop           : appends this turn to the central log (./handoff/handoff.jsonl next to this script): the user's
//                    prompt (role "user") and the final answer (role "assistant"), agent "antigravity", read from the
//                    conversation transcript Antigravity names in the payload. Slash commands and empty turns are skipped.
//   session-start  : injects the other agents' recent answers (same project folder first, up to 12) as a system message.
//   pre-invocation : on the first model call of a turn, injects what the other agents added since this conversation
//                    last saw the log (up to 5); nothing when nothing is new. A prompt that asks about the other agents'
//                    work ("이어서", "클로드가 한 것" …) gets the fuller view again, as Claude and Codex do.
// Helper runs started by the unified chat set AGENTS_HANDOFF_SKIP=1: nothing is recorded or injected.
// If the NAS is unreachable the lines wait in the local temp folder and are merged on the next successful write.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const EVENT = process.argv[2] || 'stop';
const AGENT = 'antigravity';
const CENTRAL_DIR = process.env.AGENTS_HANDOFF_DIR || path.resolve(__dirname, '..', 'handoff');
const CENTRAL_FILE = path.join(CENTRAL_DIR, 'handoff.jsonl');
const STATE_DIR = path.join(CENTRAL_DIR, 'state');
const LOCAL_PENDING = path.join(process.env.AGENTS_HANDOFF_PENDING || path.join(os.tmpdir(), 'agents-handoff'), 'antigravity-pending.jsonl');
const HOST = os.hostname();
const MAX_STORE = 20000;   // stored answer text per entry
const MAX_PROMPT = 8000;   // stored user prompt per entry
const MAX_READ_BYTES = 2 * 1024 * 1024;
const CONTEXT_END = '<<<HANDOFF_CONTEXT_END>>>';
const BUDGET = { 'session-start': 9000, 'pre-invocation': 3600 };
const PER_ENTRY = { 'session-start': 1500, 'pre-invocation': 700 };
// A prompt with one of these words gets the fuller view (the same list handoff.js uses for Claude and Codex).
const KEYWORDS = /(gpt|codex|코덱스|claude|클로드|anti[-\s]?gravity|[안앤]티\s*그[래레라][비피]티|(^|[^a-z])agy([^a-z]|$)|gemini|제미나이|제미니|이어서|이어받|이어가|handoff|핸드오프|진행\s*상황|뭐\s*했|뭐\s*하|무엇을\s*했|어디까지|what did|pick up where|continue (the|from|where))/i;
const NAMED = { claude: /claude|클로드/i, codex: /gpt|codex|코덱스/i }; // as in handoff.js: a prompt that names one of them is shown that agent's records
// Project scope (2026-12-08, docs/en/design/records-by-conversation.md ④, shared with handoff.js). A failed load keeps the old selection.
let projectScope = null;
try { projectScope = require('./handoff-project'); } catch (e) { /* old selection */ }

function out(obj) { process.stdout.write(JSON.stringify(obj)); }
function readInput() { let raw = ''; try { raw = fs.readFileSync(0, 'utf8'); } catch (e) { /* no stdin */ } try { return raw.trim() ? JSON.parse(raw) : {}; } catch (e) { return {}; } }
// never cut a surrogate pair in half: a lone half becomes an escape the CLI's JSON parser refuses, and the whole injection is lost
const clip = (s, n) => { s = String(s || ''); if (s.length <= n) return s; const c = s.charCodeAt(n - 1); return s.slice(0, c >= 0xD800 && c <= 0xDBFF ? n - 1 : n) + ' …'; };
const norm = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const expandHome = p => String(p || '').replace(/^~(?=[\\/]|$)/, os.homedir());
function readTailEntries() {
  try {
    const st = fs.statSync(CENTRAL_FILE); const fd = fs.openSync(CENTRAL_FILE, 'r');
    const n = Math.min(st.size, MAX_READ_BYTES); const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, st.size - n); fs.closeSync(fd);
    let t = b.toString('utf8'); if (n < st.size) t = t.slice(t.indexOf('\n') + 1);
    return t.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(e => e && e.ts);
  } catch (e) { return []; }
}
const stateFile = id => path.join(STATE_DIR, `antigravity-${String(id || 'nosession').replace(/[^\w.-]+/g, '_').slice(0, 120)}.json`);
function readState(id) { try { return JSON.parse(fs.readFileSync(stateFile(id), 'utf8')); } catch (e) { return {}; } }
function writeState(id, s) { try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(stateFile(id), JSON.stringify({ ...readState(id), ...s, updated: new Date().toISOString() })); } catch (e) { /* ignore */ } }
function drainPending() {
  try { if (!fs.existsSync(LOCAL_PENDING)) return; const t = fs.readFileSync(LOCAL_PENDING, 'utf8'); if (t.trim()) fs.appendFileSync(CENTRAL_FILE, t.endsWith('\n') ? t : t + '\n'); fs.unlinkSync(LOCAL_PENDING); } catch (e) { /* next time */ }
}
function appendCentral(lines) {
  try { fs.mkdirSync(CENTRAL_DIR, { recursive: true }); drainPending(); fs.appendFileSync(CENTRAL_FILE, lines.join('')); return true; }
  catch (e) { try { fs.mkdirSync(path.dirname(LOCAL_PENDING), { recursive: true }); fs.appendFileSync(LOCAL_PENDING, lines.join('')); } catch (e2) { /* lost */ } return false; }
}
// The real request: inside <USER_REQUEST>…</USER_REQUEST>, after any context the unified chat put in front of it.
// The server supplies authorship out of band. Hooks also run independently
// of the window. Never copy arbitrary names or fields into the conversation.
function promptSource(raw) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!value || !['user','forward','delegate','peer','review','team','debate','schedule','system'].includes(value.kind)) return;
    const source = { kind: value.kind };
    if (['claude','codex','antigravity','gemini'].includes(value.agent)) source.agent = value.agent;
    if (Number.isSafeInteger(value.number) && value.number > 0) source.number = value.number;
    return source;
  } catch { return undefined; }
}

function userText(raw) {
  let s = String(raw || ''); const m = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/); if (m) s = m[1];
  const i = s.lastIndexOf(CONTEXT_END); if (i >= 0) s = s.slice(i + CONTEXT_END.length);
  return s.trim();
}
function fmt(e, per) {
  const when = String(e.ts || '').replace('T', ' ').slice(0, 16);
  const where = (e.project || path.basename(String(e.cwd || '')) || '?') + (e._label ? ' ' + e._label : '');
  return `[${when} UTC] ${e.agent}${e.host ? '@' + e.host : ''} · ${where} · session ${e.session_id || '?'}\n${clip(e.summary, per)}`;
}
function fitBudget(entries, head, kind) {
  const blocks = []; let used = head.length;
  for (let i = entries.length - 1; i >= 0; i--) { const b = fmt(entries[i], PER_ENTRY[kind]); if (blocks.length && used + b.length + 2 > BUDGET[kind]) break; blocks.unshift(b); used += b.length + 2; }
  return blocks;
}

const input = readInput();
if (process.env.AGENTS_HANDOFF_SKIP === '1') { out({}); process.exit(0); }
const convId = input.conversationId || null;
const cwd = (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) || input.cwd || process.cwd();
// Messages the other models put into this running window turn (agent-messages.js in the unified chat): before each later model call the
// hook asks the window what waits for this turn and hands it to the model. Only window turns carry AGENT_CHAT_PORT; the conversation id
// finds the turn should the job id not be passed on to hooks.
function windowInbox(done) {
  const port = Number(process.env.AGENT_CHAT_PORT || 0);
  if (!port) return done('');
  let fin = false;
  const end = t => { if (fin) return; fin = true; clearTimeout(timer); done(t || ''); };
  const timer = setTimeout(() => end(''), 2000);
  try {
    const data = JSON.stringify({ jobId: process.env.AGENT_CHAT_JOB || '', conversationId: convId || '' });
    const req = require('http').request({ host: '127.0.0.1', port, path: '/api/agent/hook_inbox', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'X-Agent-Chat': '1', 'X-Agent-Key': process.env.AGENT_CHAT_KEY || '' } }, res => {
      let s = ''; res.on('data', d => { s += d; }); res.on('end', () => { try { end(String(JSON.parse(s).text || '')); } catch (e) { end(''); } });
    });
    req.on('error', () => end(''));
    req.end(data);
  } catch (e) { end(''); }
}
// PreInvocation fires before every model call; past the first call of a turn (invocationNum 0) only the window's messages are handed on
// (decided here, before git is started).
if (EVENT === 'pre-invocation' && Number(input.invocationNum) > 0) { windowInbox(t => { out(t ? { injectSteps: [{ ephemeralMessage: t }] } : {}); process.exit(0); }); return; }
// The folder is recorded as given (the conversation is resumed there); the project name is the repository's, as handoff.js records it for Claude and Codex.
function gitRoot(dir) {
  try { const o = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true }).toString().trim(); if (o) return path.normalize(o); } catch (e) { /* not a git repository */ }
  return dir;
}
const root = gitRoot(cwd);
const project = path.basename(root);

if (EVENT === 'stop') {
  let steps = [];
  try { steps = fs.readFileSync(expandHome(input.transcriptPath), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean); } catch (e) { /* no transcript */ }
  let lastUser = -1; for (let i = steps.length - 1; i >= 0; i--) if (steps[i].type === 'USER_INPUT') { lastUser = i; break; }
  const prompt = userText(lastUser >= 0 ? steps[lastUser].content : (input.lastUserInput || ''));
  const answers = steps.slice(lastUser + 1).filter(s => s.type === 'PLANNER_RESPONSE' && String(s.content || '').trim());
  const answer = answers.length ? String(answers[answers.length - 1].content) : '';
  const key = `${lastUser}:${steps.length}`;
  const st = readState(convId);
  // a bare slash command (/usage) is not a turn; text that merely starts with a slash is
  if (!prompt || !answer || st.lastRecorded === key || /^[/][A-Za-z0-9_:-]+$/.test(prompt)) { out({}); process.exit(0); }
  // `project` stays the folder basename; conversation root and project group id go in `conv` / `project_id` when the window set them.
  const base = { agent: AGENT, host: HOST, session_id: convId, cwd, project, model: input.modelName || '' };
  if (process.env.AGENT_CHAT_CONV) base.conv = process.env.AGENT_CHAT_CONV;
  if (process.env.AGENT_CHAT_PROJECT) base.project_id = process.env.AGENT_CHAT_PROJECT;
  const uts = steps[lastUser] && steps[lastUser].created_at ? new Date(steps[lastUser].created_at).toISOString() : new Date(Date.now() - 1000).toISOString();
  appendCentral([
    JSON.stringify({ ts: uts, ...base, role: 'user', promptSource: promptSource(process.env.AGENT_CHAT_PROMPT_SOURCE), summary: clip(prompt, MAX_PROMPT) }) + '\n',
    JSON.stringify({ ts: new Date().toISOString(), ...base, role: 'assistant', summary: clip(answer, MAX_STORE) }) + '\n',
  ]);
  writeState(convId, { lastRecorded: key });
  out({}); process.exit(0);
}

if (EVENT === 'session-start' || EVENT === 'pre-invocation') {
  const st = readState(convId); const since = st.last_ts || '';
  const all = readTailEntries(); const newest = all.reduce((m, e) => (String(e.ts) > m ? String(e.ts) : m), since); // lines can arrive out of time order
  // the other agents' answers only: what the user typed to them is not their record
  let list = all.filter(e => e.agent !== AGENT && e.role !== 'user' && !(convId && e.session_id === convId));
  // Known current project: its family's records only (unknown-project ones from this folder), labelled; else the folder selection with names.
  let sc = null;
  try { sc = projectScope ? projectScope.scope(STATE_DIR, list, { sessionId: convId, dirs: [cwd, root] }) : null; } catch (e) { sc = null; }
  if (sc) list = sc.scoped || sc.labelled;
  const same = sc && sc.scoped ? list : list.filter(e => norm(e.cwd) === norm(cwd) || norm(e.cwd) === norm(root) || (e.project && project && e.project === project));
  const pool = same.length ? same : list;
  const asked = userText(input.lastUserInput);
  // lastUserInput is the coming prompt only at PreInvocation: there, a prompt that names an agent is shown that agent's records
  const named = EVENT === 'pre-invocation' ? Object.keys(NAMED).filter(a => NAMED[a].test(asked)) : [];
  const narrowed = named.length ? pool.filter(e => named.includes(e.agent)) : [];
  const about = narrowed.length ? named.join() : ''; // whose records the fuller view holds ('' = every other agent's)
  // A conversation that has never seen the log (no marker yet) gets the fuller "recent records" view, and so does a prompt that
  // asks about the other agents' work; other turns get only what is new. full_ts and full_about keep that view from being repeated
  // unchanged (the view narrowed to a named agent is a different one: the first prompt after SessionStart still gets it).
  // A note the chat server itself sends to carry a turn on ("(자동 안내) …") is not the user asking.
  const wantsAll = !/^\((자동 안내|Automatic notice)\)/.test(asked) && KEYWORDS.test(asked) && (st.full_ts !== newest || (st.full_about || '') !== about);
  const kind = (EVENT === 'pre-invocation' && since && !wantsAll) ? 'pre-invocation' : 'session-start';
  let head, extra = [];
  if (kind === 'pre-invocation') {
    list = list.filter(e => String(e.ts) > since).slice(-5);
    head = '# 다른 에이전트(Claude Code·Codex)가 그 사이 새로 남긴 기록\n공유 기록(NAS)에 이 대화가 마지막으로 본 뒤 추가된 항목이다(폴더·컴퓨터 이름 표시, 긴 답변은 앞부분만). 사용자의 요청과 관련 있을 때만 참고하고, 관련 없으면 먼저 언급하지 마라. 사용자가 이 기록에 대해 물으면 있는 그대로 알려 줘라.';
  } else {
    const fresh = EVENT === 'pre-invocation' && since ? list.filter(e => String(e.ts) > since).slice(-5) : []; // new since the last look, whatever the folder
    list = (narrowed.length ? narrowed : pool).slice(-12);
    extra = fresh.filter(e => !list.includes(e)); // new, but not in this view (another folder, another agent)
    head = `# 다른 에이전트(Claude Code·Codex)의 최근 작업 기록\nClaude Code·Codex·Antigravity가 턴마다 남기는 공유 기록(NAS)이다. ${sc && sc.scoped ? `아래는 이 프로젝트(${sc.currentName})와 연관 프로젝트에서 남긴 기록이다. 다른 프로젝트 이름이 붙은 항목은 연관 프로젝트의 것이고, 「(프로젝트 미확인)」은 같은 폴더에서 남았지만 프로젝트가 확인되지 않은 것이다.` : same.length ? '아래는 이 프로젝트 폴더에서 남긴 기록이다.' :'이 폴더의 기록은 없어서 최근 기록 전체(다른 폴더 포함)를 보여준다.'} 긴 답변은 앞부분만 실려 있다. 사용자가 "이어서"나 "클로드가/코덱스가 한 것"을 말하면 이 기록을 바탕으로 이어서 진행하고, 이 기록에 대해 물으면 있는 그대로 알려 줘라.`;
  }
  writeState(convId, kind === 'session-start' ? { last_ts: newest, full_ts: newest, full_about: about } : { last_ts: newest });
  if (!list.length) { out({}); process.exit(0); }
  // What is new but not in the fuller view follows it in the short form, inside the same budget: neither skipped nor crowding the view out.
  const more = extra.length ? '\n\n## 그 밖에 이 대화가 마지막으로 본 뒤 새로 남은 기록\n다른 폴더의 것일 수 있다. 사용자가 말하는 작업과 맞을 때만 참고하라.\n\n' + fitBudget(extra, '', 'pre-invocation').join('\n\n') : '';
  const blocks = fitBudget(list, head + more, kind);
  // ephemeralMessage (a plain string) is the injection shape Antigravity accepts for these events.
  out({ injectSteps: [{ ephemeralMessage: head + '\n\n' + blocks.join('\n\n') + more }] });
  process.exit(0);
}
out({});
