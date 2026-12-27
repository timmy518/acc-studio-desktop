'use strict';
// Minimal MCP (stdio) server that lets Codex call the user's own Claude Code CLI.
// Tools: claude_sessions (list recent sessions), claude_ask (new session), claude_resume (continue a session).
// Every call runs the official `claude -p` binary signed in with the user's Claude subscription.
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn, execFileSync } = require('child_process');

const SERVER = { name: 'claude-bridge', version: '0.1.0' };
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const MODES = ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk'];
const MODEL = /^[A-Za-z0-9._:-]{1,80}$/;
const SESSION = /^[A-Za-z0-9._-]{1,128}$/;
const TOOL = /^[A-Za-z0-9_.*:()-]{1,120}$/;
const DEFAULT_TIMEOUT = 1500;

const log = (...a) => process.stderr.write('[claude-bridge] ' + a.join(' ') + '\n');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const ok = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

function findClaude() {
  const cands = [
    process.env.CLAUDE_BIN,
    path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
    path.join(process.env.APPDATA || '', 'npm', 'claude.cmd'),
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).toString().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (out.length) return out[0];
  } catch (e) { /* not found */ }
  return null;
}
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

function peek(fp) {
  let cwd = null, firstPrompt = null;
  try {
    const fd = fs.openSync(fp, 'r'); const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    for (const line of buf.toString('utf8', 0, n).split('\n')) {
      let o; try { o = JSON.parse(line); } catch (e) { continue; }
      if (!cwd && o.cwd) cwd = o.cwd;
      if (!firstPrompt && o.type === 'user' && o.message) {
        const c = o.message.content;
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x && x.type === 'text').map(x => x.text).join(' ') : '';
        const t = text.replace(/\s+/g, ' ').trim();
        if (t && !t.startsWith('<')) firstPrompt = t.slice(0, 200);
      }
      if (cwd && firstPrompt) break;
    }
  } catch (e) { /* unreadable */ }
  return { cwd, firstPrompt };
}

function listSessions(limit, cwdFilter) {
  const items = [];
  if (!fs.existsSync(PROJECTS_DIR)) return items;
  for (const proj of fs.readdirSync(PROJECTS_DIR)) {
    const pdir = path.join(PROJECTS_DIR, proj);
    let files; try { files = fs.readdirSync(pdir).filter(f => f.endsWith('.jsonl')); } catch (e) { continue; }
    for (const f of files) {
      const fp = path.join(pdir, f);
      let st; try { st = fs.statSync(fp); } catch (e) { continue; }
      items.push({ fp, id: f.replace(/\.jsonl$/, ''), mtime: st.mtimeMs, size: st.size });
    }
  }
  items.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const it of items) {
    const meta = peek(it.fp);
    if (!meta.cwd && !meta.firstPrompt) continue;
    if (cwdFilter && norm(meta.cwd) !== norm(cwdFilter)) continue;
    out.push({ session_id: it.id, cwd: meta.cwd, updated: new Date(it.mtime).toISOString(), first_prompt: meta.firstPrompt, size_kb: Math.round(it.size / 1024) });
    if (out.length >= limit) break;
  }
  return out;
}
function findSessionCwd(id) {
  const hit = listSessions(500).find(s => s.session_id === id);
  return hit ? hit.cwd : null;
}
const q = (s) => /[\s"()]/.test(s) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s);

// Validate every argument before constructing a command line. The prompt stays on stdin.
function validArg(value, pattern) {
  return typeof value === 'string' && !value.startsWith('-') && pattern.test(value);
}
function invalidOption(o) {
  if (o.permission_mode !== undefined && !MODES.includes(o.permission_mode)) return 'permission_mode';
  if (o.model !== undefined && !validArg(o.model, MODEL)) return 'model';
  if (o.resume !== undefined && !validArg(o.resume, SESSION)) return 'resume';
  if (o.max_turns !== undefined && (!Number.isSafeInteger(o.max_turns) || o.max_turns < 1)) return 'max_turns';
  if (o.allowed_tools !== undefined) {
    if (!Array.isArray(o.allowed_tools)) return 'allowed_tools';
    for (const tool of o.allowed_tools) {
      if (!validArg(tool, TOOL)) return 'allowed_tools';
      if (o.permission_mode !== 'auto') {
        const name = tool.split(/[(:]/, 1)[0].toLowerCase();
        if (path.matchesGlob('bash', name) || path.matchesGlob('powershell', name)) return 'allowed_tools';
      }
    }
  }
}

function runClaude(o) {
  return new Promise((resolve) => {
    const invalid = invalidOption(o);
    if (invalid) return resolve({ isError: true, text: '허용되지 않는 인수입니다. ' + invalid });
    const bin = findClaude();
    if (!bin) return resolve({ isError: true, text: 'claude 실행 파일을 찾지 못했습니다. Claude Code CLI를 설치하고 `claude auth login`으로 로그인하세요.' });
    const mode = (o.permission_mode === 'default' ? 'manual' : o.permission_mode) || 'acceptEdits';
    const args = ['-p', '--output-format', 'json', '--permission-mode', mode];
    if (o.resume) args.push('--resume', o.resume);
    if (o.max_turns) args.push('--max-turns', String(o.max_turns));
    if (o.model) args.push('--model', o.model);
    if (o.allowed_tools?.length) args.push('--allowedTools', ...o.allowed_tools);
    const workdir = o.cwd && fs.existsSync(o.cwd) ? o.cwd : os.homedir();
    const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
    const isCmd = /\.(cmd|bat)$/i.test(bin);
    if (isCmd && /["%!\r\n]/.test(bin)) return resolve({ isError: true, text: '허용되지 않는 Claude 실행 경로입니다.' });
    const child = isCmd
      ? spawn('cmd.exe', ['/d', '/s', '/c', '""' + bin + '" ' + args.map(q).join(' ') + '"'], { cwd: workdir, env, windowsVerbatimArguments: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn(bin, args, { cwd: workdir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timeoutSec = Math.min(Math.max(Number(o.timeout_sec) || DEFAULT_TIMEOUT, 30), 3000);
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } }, timeoutSec * 1000);
    child.on('error', e => { clearTimeout(timer); resolve({ isError: true, text: 'claude 실행 실패: ' + e.message }); });
    child.on('close', code => {
      clearTimeout(timer);
      let parsed = null; try { parsed = JSON.parse(out); } catch (e) { /* not json */ }
      if (Array.isArray(parsed)) parsed = parsed.find(m => m && m.type === 'result') || parsed[parsed.length - 1];
      if (parsed && typeof parsed === 'object') {
        const text = String(parsed.result || '');
        const turns = parsed.num_turns != null ? parsed.num_turns : '?';
        const secs = Math.round((parsed.duration_ms || 0) / 1000);
        const foot = '\n\n---\nclaude session_id: ' + (parsed.session_id || '?') + ' · turns: ' + turns + ' · ' + secs + 's · cwd: ' + workdir + (parsed.is_error ? ' · ERROR' : '');
        return resolve({ isError: !!parsed.is_error, text: text + foot });
      }
      resolve({ isError: code !== 0, text: ((out || '') + (err ? '\n[stderr]\n' + err : '')).trim() || ('claude 종료 코드 ' + code) });
    });
    child.stdin.end(String(o.prompt || ''));
  });
}

// Only the Lead service can start another ACC model. This standalone bridge
// must not start or resume an independent Claude session inside a window turn.
const inWindow = !!(process.env.AGENT_CHAT_JOB || process.env.AGENT_CHAT_KEY || process.env.AGENT_CHAT_PIPE);
const TOOLS = [
  { name: 'claude_sessions', annotations: { title: 'Claude 세션 목록', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: 'Claude Code의 최근 세션 목록(session_id, 작업 폴더, 첫 프롬프트, 마지막 수정 시각). claude_resume에 넘길 ID를 고를 때 쓴다.',
    inputSchema: { type: 'object', properties: {
      limit: { type: 'integer', minimum: 1, maximum: 50, description: '기본 10' },
      cwd: { type: 'string', description: '이 폴더에서 진행된 세션만 보기(절대경로)' } } } },
  { name: 'claude_ask', annotations: { title: 'Claude에게 새 작업 맡기기', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Claude Code를 새 세션으로 실행해 질문하거나 작업을 맡긴다. 사용자의 Claude 구독 한도를 쓴다. 결과 끝에 session_id가 붙으며, 이어가려면 claude_resume에 그 ID를 넘긴다.',
    inputSchema: { type: 'object', required: ['prompt'], properties: {
      prompt: { type: 'string' },
      cwd: { type: 'string', description: '작업 폴더(절대경로). 생략하면 홈 폴더' },
      permission_mode: { type: 'string', enum: MODES, description: 'acceptEdits=파일 편집 허용(기본), default=수동 승인, plan=계획만, auto=자동 검토' },
      allowed_tools: { type: 'array', items: { type: 'string' }, description: '추가 허용 도구 패턴. Bash와 PowerShell은 auto에서만 허용' },
      max_turns: { type: 'integer', description: '최대 에이전트 턴 수' },
      model: { type: 'string', description: '모델 별칭(sonnet, opus 등). 생략 시 사용자 기본값' },
      timeout_sec: { type: 'integer', description: '기본 1500, 최대 3000' } } } },
  { name: 'claude_resume', annotations: { title: 'Claude 세션 이어서 실행', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: '기존 Claude Code 세션을 전체 맥락째 이어서 실행한다. session_id는 claude_sessions 또는 프로젝트의 .agents/handoff.jsonl에서 얻는다.',
    inputSchema: { type: 'object', required: ['session_id', 'prompt'], properties: {
      session_id: { type: 'string' }, prompt: { type: 'string' },
      cwd: { type: 'string', description: '생략하면 그 세션이 쓰던 폴더를 자동으로 찾는다' },
      permission_mode: { type: 'string', enum: MODES }, allowed_tools: { type: 'array', items: { type: 'string' } },
      max_turns: { type: 'integer' }, timeout_sec: { type: 'integer' } } } },
];

async function callTool(name, a) {
  if (inWindow && name !== 'claude_sessions') return { isError: true, text: 'Only a user-started Lead turn can assign work through command_workers.' };
  a = a || {};
  if (name === 'claude_sessions') {
    const list = listSessions(Math.min(Math.max(Number(a.limit) || 10, 1), 50), a.cwd);
    return { isError: false, text: list.length ? JSON.stringify(list, null, 2) : 'Claude Code 세션이 없습니다.' };
  }
  if (name === 'claude_ask') return runClaude(a);
  if (name === 'claude_resume') {
    if (!validArg(a.session_id, SESSION)) return { isError: true, text: '허용되지 않는 인수입니다. session_id' };
    const cwd = a.cwd || findSessionCwd(a.session_id);
    return runClaude({ ...a, cwd, resume: a.session_id });
  }
  return { isError: true, text: 'unknown tool: ' + name };
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  line = line.trim(); if (!line) return;
  let msg; try { msg = JSON.parse(line); } catch (e) { return fail(null, -32700, 'parse error'); }
  const { id, method, params } = msg;
  try {
    if (method === 'initialize') {
      const v = params && params.protocolVersion;
      return ok(id, { protocolVersion: SUPPORTED.includes(v) ? v : SUPPORTED[0], capabilities: { tools: {} }, serverInfo: SERVER,
        instructions: inWindow ? "Session lookup only. Starting or resuming Claude tasks is unavailable." : "Tools run the user's own Claude Code (claude -p) under their Claude subscription. Use claude_sessions to find a session, claude_resume to continue it, claude_ask for a fresh one." });
    }
    if (typeof method === 'string' && method.startsWith('notifications/')) return;
    if (method === 'ping') return ok(id, {});
    if (method === 'tools/list') return ok(id, { tools: inWindow ? TOOLS.slice(0, 1).map(t => ({ ...t, description: 'List recent Claude Code sessions.' })) : TOOLS });
    if (method === 'resources/list') return ok(id, { resources: [] });
    if (method === 'prompts/list') return ok(id, { prompts: [] });
    if (method === 'tools/call') {
      const r = await callTool(params && params.name, params && params.arguments);
      return ok(id, { content: [{ type: 'text', text: r.text }], isError: !!r.isError });
    }
    if (id !== undefined) return fail(id, -32601, 'method not found: ' + method);
  } catch (e) {
    log('error', (e && e.stack) || e);
    if (id !== undefined) fail(id, -32603, String((e && e.message) || e));
  }
});
rl.on('close', () => process.exit(0));
