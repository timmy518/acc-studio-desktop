'use strict';
/* Terminals for the side pane (web/side-terminal.js): a shell the user types into, commands a model runs where the user can watch
   and type (the agentchat tool `terminal`), and the live output of the commands Codex runs in its turns (read only).

   Where the pseudo-terminal comes from (pickProvider), checked once at start:
     1. the npm package node-pty, when it is installed next to the server (an optional install; package.json does not list it);
     2. else `codex app-server`, when the Codex CLI is installed: its command/exec request runs one program in a PTY (tty:true) with
        write, resize and terminate requests and base64 output notifications. It is asked with sandboxPolicy dangerFullAccess, so the
        shell runs with the user's own rights like any terminal, and it starts no thread and no turn: no model is called and no limit
        is used (checked against codex-cli 0.172.0: `codex app-server generate-json-schema`, and a live run);
     3. else none: the feature is off, /api/meta and /api/terms say so and the page registers no terminal tab.
   AGENT_CHAT_TERMINAL_PROVIDER forces one: node-pty | codex | off | the path of a module that exports a provider (tests).

   A provider: { name, spawn({ file, args, cwd, env, cols, rows, command }) -> handle }, handle: { onData(fn(text)),
   onExit(fn({ exitCode, error })), write(text), resize(cols, rows), kill() }. command is what a model asked to run (fake providers
   may read it instead of file and args).

   Kinds of terminal:
     shell   the user's shell, opened from the pane (「새 터미널」), in the conversation's folder
     run     a command a model ran with the terminal tool; it ends with the command. While it runs a restart waits (holdWork)
     exec    the output of a command Codex ran in its turn (item/commandExecution/outputDelta); no process here, no input
   Every terminal keeps the last BUF characters of its output. Events on the window's event stream (/api/events):
     term.open {meta} · term.update {meta} · term.out {id, seq, data} (seq: characters written so far, data ends there) ·
     term.ask {id, conv, message} (a model asks the user to type) · term.close {id} (taken out of the list)
   HTTP (signing in is checked by live-view.js first; another site's request, Sec-Fetch-Site, is refused):
     GET  /api/terms[?conv=]        { on, provider, canInput, remoteInput, terms: [meta] }
     GET  /api/term?id=             { ok, ...meta, seq, text }   the kept output
     POST /api/term/open {conv, cwd, cols, rows, client} · /api/term/input {id, data} · /api/term/resize {id, cols, rows}
          /api/term/kill {id} · /api/term/done {id} (the user says the input a model asked for is done) · /api/term/close {id}
     Every POST needs the X-Agent-Chat header and a window opened on this PC (request-trust.js), or the setting
     sidePane.remoteTerminal (⚙ 「옆 패널」, off by default): typing into a terminal is running commands on this PC. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { records, TerminalHistory } = require('./pane-streams');
const { killTree } = require('./kill-tree');
const { T } = require('./i18n');
const { cliCommand } = require('./cli-command');
const { BILLING_ENV } = require('./launch-guard');

const WIN = process.platform === 'win32';
const BUF = Math.max(1, Math.floor(Number(process.env.AGENT_CHAT_TERM_BUFFER) || 256 * 1024));   // characters kept per terminal
const MAX_LIVE = Number(process.env.AGENT_CHAT_TERM_MAX) || 8;          // shells and model commands running at once
const MAX_KEPT = 30;                                                    // finished terminals and Codex outputs kept for reading
const TOOL_OUT = 12000;                                                 // characters of output one tool answer carries at most

// ---- the environment a shell gets: the server's, without what belongs to the server ----
// Kept on purpose: CLAUDE_CONFIG_DIR (a `claude auth login` typed here must sign in where the server's Claude runs).
const SERVER_ENV = /^(AGENT_CHAT_|AGENTCHAT_|AGENTS_|LIVE_VIEW_|WORK_BRANCH_KEY$|WORK_CAP$|(?:CLUSTER_TOKEN|CLUSTER_ROLE|BACKUP_PASSPHRASE|WORK_VERSION_STATE_DIR|WORK_VERSION_CONNECTIONS|CODEX_ACCESS_TOKEN|CODEX_AUTH_JSON)$|CLAUDE|ANTHROPIC)/i;
const KEEP_ENV = /^CLAUDE_CONFIG_DIR$/i;
const serverOnly = k => (SERVER_ENV.test(k) && !KEEP_ENV.test(k)) || BILLING_ENV.includes(k.toUpperCase());
function shellEnv(base) {
  const env = {};
  for (const [k, v] of Object.entries(base || process.env)) if (v !== undefined && !serverOnly(k)) env[k] = v;
  env.TERM = 'xterm-256color'; if (!WIN) env.COLORTERM = 'truecolor';
  return env;
}

// ---- the shell and the command line ----
function shellFor(command) {
  if (WIN) {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (fs.existsSync(ps)) {
      if (!command) return { file: ps, args: ['-NoLogo'], shell: 'powershell' };
      // the command's own exit code: a native program's, else 1 when the last statement failed
      const script = '$global:LASTEXITCODE = 0\n' + command + '\n$__ok = $?\nif ($LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $__ok) { exit 1 }';
      return { file: ps, args: ['-NoLogo', '-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], shell: 'powershell' };
    }
    const cmd = process.env.ComSpec || 'cmd.exe';
    return command ? { file: cmd, args: ['/d', '/s', '/c', command], shell: 'cmd' } : { file: cmd, args: [], shell: 'cmd' };
  }
  const sh = process.env.SHELL || '/bin/sh';
  return command ? { file: sh, args: ['-lc', command], shell: path.basename(sh) } : { file: sh, args: ['-l'], shell: path.basename(sh) };
}

// ---- providers ----
function nodePtyProvider(pty) {
  return {
    name: 'node-pty',
    spawn(o) {
      const p = pty.spawn(o.file, o.args, { name: 'xterm-256color', cols: o.cols, rows: o.rows, cwd: o.cwd, env: o.env });
      return {
        onData: fn => p.onData(fn),
        onExit: fn => p.onExit(e => fn({ exitCode: e && e.exitCode != null ? e.exitCode : null })),
        write: s => p.write(s), resize: (c, r) => { try { p.resize(c, r); } catch (e) { /* ended */ } }, kill: () => killTree(p.pid, () => { try { p.kill(); } catch (e) { /* ended */ } }) // the shell and what it started
      };
    }
  };
}

// One `codex app-server` for all terminals, started when the first one opens and ended a minute after the last one.
function codexProvider(bin) {
  let conn = null, seq = 0, idle = null;
  const live = new Map(); // processId -> handle internals
  function connect() {
    if (conn) return conn;
    const env = shellEnv(process.env);
    const child = spawn(...cliCommand(bin, ['app-server']), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    const c = conn = { child, nextId: 1, pending: new Map(), ready: null, dead: false };
    const send = obj => { try { if (child.stdin.writable) child.stdin.write(JSON.stringify(obj) + '\n'); } catch (e) { /* gone */ } };
    c.request = (method, params) => new Promise((resolve, reject) => { if (c.dead) return reject(new Error('app-server ended')); const id = c.nextId++; c.pending.set(id, { resolve, reject }); send({ method, id, params }); });
    child.stdin.on('error', () => {});
    child.stderr.on('data', () => {}); // its log is not shown
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', records('\n', line => {
      let m; try { m = JSON.parse(line); } catch (e) { return; }
      if (m.id !== undefined && !m.method) { const p = c.pending.get(m.id); if (p) { c.pending.delete(m.id); if (m.error) p.reject(new Error((m.error && m.error.message) || 'error')); else p.resolve(m.result); } return; }
      if (m.id !== undefined && m.method) { send({ id: m.id, error: { code: -32601, message: 'not supported' } }); return; } // it asks nothing of a client that starts no turn
      if (m.method === 'command/exec/outputDelta' && m.params) { const h = live.get(m.params.processId); if (h) h.data(Buffer.from(String(m.params.deltaBase64 || ''), 'base64')); }
    }));
    const gone = why => {
      if (c.dead) return; c.dead = true; if (conn === c) conn = null;
      for (const p of c.pending.values()) p.reject(new Error(why)); c.pending.clear();
      for (const h of [...live.values()]) if (h.conn === c) h.exit(null, T('Codex app-server가 끝나 터미널이 닫혔습니다.'));
    };
    child.on('error', e => gone(e.message));
    child.on('close', () => gone('app-server ended'));
    c.ready = c.request('initialize', { clientInfo: { name: 'agent_chat_terminal', title: 'ACC Studio terminal', version: '1.0.0' }, capabilities: { experimentalApi: false, requestAttestation: false } })
      .then(() => { send({ method: 'initialized' }); });
    c.ready.catch(() => {});
    return c;
  }
  function settle() { clearTimeout(idle); if (!live.size && conn) { const c = conn; idle = setTimeout(() => { if (!live.size && conn === c) { try { c.child.stdin.end(); } catch (e) { /* gone */ } setTimeout(() => { try { c.child.kill(); } catch (e) { /* gone */ } }, 3000); } }, 60000); } }
  return {
    name: 'codex',
    spawn(o) {
      clearTimeout(idle);
      const c = connect(), pid = 'acc-t' + (++seq);
      const dec = new TextDecoder('utf-8');
      let onData = () => {}, onExit = () => {}, ended = false;
      const h = { conn: c,
        data(buf) { const s = dec.decode(buf, { stream: true }); if (s) onData(s); },
        exit(code, error) { if (ended) return; ended = true; live.delete(pid); settle(); const rest = dec.decode(); if (rest) onData(rest); onExit({ exitCode: code, error }); } };
      live.set(pid, h);
      // the variables the server keeps for itself are unset in the command's environment too (Codex adds its own to what it inherits)
      const unset = {}; for (const k of Object.keys(process.env)) if (serverOnly(k)) unset[k] = null;
      c.ready.then(() => c.request('command/exec', { command: [o.file, ...o.args], cwd: o.cwd, processId: pid, tty: true, size: { cols: o.cols, rows: o.rows },
        disableTimeout: true, disableOutputCap: true, sandboxPolicy: { type: 'dangerFullAccess' }, env: { ...unset, TERM: 'xterm-256color' } }))
        .then(r => h.exit(r && r.exitCode != null ? r.exitCode : null), e => h.exit(null, T('셸을 띄우지 못했습니다: {0}', e.message)));
      const after = (method, params) => { if (!ended) c.ready.then(() => c.request(method, { processId: pid, ...params })).catch(() => {}); };
      return {
        onData: fn => { onData = fn; }, onExit: fn => { onExit = fn; },
        write: s => after('command/exec/write', { deltaBase64: Buffer.from(String(s), 'utf8').toString('base64') }),
        resize: (cols, rows) => after('command/exec/resize', { size: { cols, rows } }),
        kill: () => after('command/exec/terminate', {})
      };
    },
    shutdown() { const c = conn; if (c) { try { c.child.kill(); } catch (e) { /* gone */ } } }
  };
}

function binThere(bin) {
  if (!bin) return false;
  if (path.isAbsolute(bin)) return fs.existsSync(bin);
  try { const r = spawnSync(WIN ? 'where' : 'which', [bin], { windowsHide: true, timeout: 4000 }); return r.status === 0; } catch (e) { return false; }
}
// -> { provider, why }   provider null: the feature is off
function pickProvider({ codexBin, forced = process.env.AGENT_CHAT_TERMINAL_PROVIDER, appRoot } = {}) {
  const f = String(forced || '').trim();
  if (f === 'off') return { provider: null, why: 'off' };
  if (/\.c?js$/i.test(f)) { try { return { provider: require(path.resolve(f)), why: 'forced' }; } catch (e) { return { provider: null, why: 'provider module: ' + e.message }; } }
  if (!f || f === 'node-pty') {
    try { return { provider: nodePtyProvider(require(require.resolve('node-pty', { paths: [appRoot || process.cwd(), __dirname] }))), why: 'node-pty' }; }
    catch (e) { if (f === 'node-pty') return { provider: null, why: 'node-pty: ' + e.message }; }
  }
  if ((!f || f === 'codex') && binThere(codexBin)) return { provider: codexProvider(codexBin), why: 'codex' };
  return { provider: null, why: 'none' };
}

// ---- output for a model: the terminal's control sequences taken out ----
function plainText(s) {
  s = String(s || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')           // OSC (window title …)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, m => (/^\x1b\[\d*;?\d*H$/.test(m) ? '\n' : '')) // CSI; a cursor jump starts a line
    .replace(/\x1b[()][\w]|\x1b[@-Z\\-_=>]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  // a carriage return without a new line writes over the line: keep what came last
  return s.split('\n').map(l => { const parts = l.replace(/\r+$/, '').split('\r'); return parts[parts.length - 1]; }).join('\n').replace(/\n{3,}/g, '\n\n');
}
function tail(s, n) {
  let cut = Math.max(0, s.length - n);
  if (cut && /[\udc00-\udfff]/.test(s[cut])) cut++;
  return { text: s.slice(cut), cut };
}

/* o.provider (pickProvider().provider or null), o.broadcast(type, data), o.isLocal(req), o.remoteInput() -> bool (the setting),
   o.holdWork(why) -> release, o.defaultCwd() -> folder, o.approve(job, card) -> Promise<{behavior}>, o.jobRoot(job), o.note(job, text) */
function createTerminals(o) {
  const provider = o.provider || null;
  const terms = new Map(); // id -> record
  let seq = 0;
  const now = () => new Date().toISOString();
  const meta = t => ({ id: t.id, kind: t.kind, by: t.by, conv: t.conv || '', cwd: t.cwd || '', title: t.title, command: t.command || '', agent: t.agent || '', jobId: t.jobId || '',
    status: t.status, exitCode: t.exitCode, error: t.error || '', startedAt: t.startedAt, endedAt: t.endedAt || null, cols: t.cols, rows: t.rows, client: t.client || '',
    ask: t.ask ? { message: t.ask.message, at: t.ask.at } : null, input: t.kind !== 'exec', provider: t.provider || '', item: t.item || '' });
  const changed = t => o.broadcast('term.update', meta(t));

  // ---- output: kept, and sent in batches (one event per terminal at most every 30 ms) ----
  function put(t, s) {
    if (!s || t.removed) return;
    t.seq += s.length;
    t.lastOut = Date.now();
    t.pend += s;
    if (t.pend.length > 65536) flush(t); else if (!t.flushT) t.flushT = setTimeout(() => flush(t), 30);
    for (const w of t.waiters) w.onData && w.onData();
  }
  function flush(t) {
    clearTimeout(t.flushT); t.flushT = null;
    if (!t.pend) return;
    const data = t.pend;
    t.history.append(data); t.pend = '';
    o.broadcast('term.out', { id: t.id, seq: t.seq, data });
  }
  function kept(t) { return t.history.read(t.pend); }

  function prune() {
    const done = [...terms.values()].filter(t => t.status !== 'running').sort((a, b) => String(a.endedAt || a.startedAt).localeCompare(String(b.endedAt || b.startedAt)));
    while (done.length > MAX_KEPT) { const t = done.shift(); terms.delete(t.id); o.broadcast('term.close', { id: t.id }); }
  }
  function ended(t, code, error) {
    if (t.status !== 'running') return;
    clearTimeout(t.killT);
    flush(t);
    t.status = 'exited'; t.exitCode = code == null ? null : code; t.error = error || ''; t.endedAt = now(); t.handle = null;
    if (t.release) { t.release(); t.release = null; }
    t.ask = null;
    if (!t.removed) changed(t);
    for (const w of [...t.waiters]) w.onExit && w.onExit();
    prune();
  }

  function liveCount() { return [...terms.values()].filter(t => t.status === 'running' && t.kind !== 'exec').length; }
  function start({ kind, by, conv, cwd, cols, rows, command, title, agent, jobId, client }) {
    if (!provider) return { error: T('이 PC에는 터미널을 띄울 방법이 없습니다(node-pty나 Codex CLI가 필요합니다).') };
    if (liveCount() >= MAX_LIVE) return { error: T('터미널은 한 번에 {0}개까지 열 수 있습니다. 쓰지 않는 터미널을 끝낸 뒤 다시 하세요.', MAX_LIVE) };
    let dir = String(cwd || '').trim();
    try { if (!dir || !fs.statSync(dir).isDirectory()) dir = ''; } catch (e) { dir = ''; }
    if (!dir) dir = o.defaultCwd();
    cols = Math.min(Math.max(Math.round(Number(cols)) || 100, 20), 400); rows = Math.min(Math.max(Math.round(Number(rows)) || 30, 5), 200);
    const sh = shellFor(command || '');
    const id = 't' + (++seq) + '-' + Date.now().toString(36);
    const t = { id, kind, by, conv: conv || '', cwd: dir, cols, rows, command: command || '', agent: agent || '', jobId: jobId || '', client: client || '',
      title: title || (command ? String(command).replace(/\s+/g, ' ').slice(0, 60) : sh.shell), status: 'running', exitCode: null, startedAt: now(),
      history: new TerminalHistory(BUF), get buf() { return kept(this); }, seq: 0, pend: '', flushT: null, waiters: new Set(), modelSeq: 0, provider: provider.name, ask: null, lastOut: 0, lastInput: 0, entered: 0 };
    let h;
    try { h = provider.spawn({ file: sh.file, args: sh.args, cwd: dir, env: shellEnv(process.env), cols, rows, command: command || '' }); }
    catch (e) { return { error: T('셸을 띄우지 못했습니다: {0}', e.message) }; }
    t.handle = h;
    terms.set(id, t);
    h.onData(s => put(t, s));
    h.onExit(e => ended(t, e && e.exitCode, e && e.error));
    if (kind === 'run') t.release = o.holdWork(T('모델이 터미널에서 실행한 명령이 아직 끝나지 않았습니다({0}). 끝나거나 옆 패널에서 끝낸 뒤 다시 시작하세요', t.title));
    o.broadcast('term.open', meta(t));
    return { term: t };
  }
  function write(t, data) { if (t.status !== 'running' || !t.handle) return false; t.handle.write(String(data)); return true; }
  function kill(t) {
    if (t.status !== 'running' || !t.handle) return;
    const h = t.handle;
    h.kill();
    if (t.status === 'running' && !t.killT) {
      t.killT = setTimeout(() => { if (t.handle === h) ended(t, null, T('끝냈습니다')); }, 3000);
    }
  }
  function remove(t) {
    flush(t); t.removed = true; terms.delete(t.id);
    kill(t);
    o.broadcast('term.close', { id: t.id });
  }

  // ---- Codex's own commands (read only): started, output, finished ----
  const execId = (jobId, itemId) => 'x-' + String(jobId).replace(/[^\w-]/g, '').slice(0, 40) + '-' + String(itemId).replace(/[^\w-]/g, '').slice(0, 60);
  function execStart(job, itemId, command) {
    if (!itemId) return;
    const id = execId(job.id, itemId);
    if (terms.has(id)) return;
    const t = { id, item: String(itemId), kind: 'exec', by: 'codex', conv: o.jobRoot(job) || '', cwd: job.cwd || '', cols: 0, rows: 0, command: String(command || ''), agent: job.agent, jobId: job.id,
      title: String(command || 'command').replace(/\s+/g, ' ').slice(0, 60), status: 'running', exitCode: null, startedAt: now(), history: new TerminalHistory(BUF), get buf() { return kept(this); }, seq: 0, pend: '', flushT: null,
      waiters: new Set(), modelSeq: 0, provider: 'codex', ask: null, lastOut: 0 };
    terms.set(id, t);
    o.broadcast('term.open', meta(t));
    prune();
  }
  function execOutput(job, itemId, delta) {
    const t = terms.get(execId(job.id, itemId));
    if (!t || t.status !== 'running' || !delta) return;
    let text = String(delta);
    if (text.includes('\n')) {
      // When CR and LF arrive separately the previous delta already supplied the CR.
      text = t.lastCR && text.startsWith('\n') ? '\n' + text.slice(1).replace(/\r?\n/g, '\r\n') : text.replace(/\r?\n/g, '\r\n');
    }
    t.lastCR = text.endsWith('\r');
    put(t, text);
  }
  function execEnd(job, itemId, exitCode, output) {
    const id = execId(job.id, itemId); let t = terms.get(id);
    if (!t) { execStart(job, itemId, ''); t = terms.get(id); if (!t) return; }
    if (!t.seq && output) put(t, String(output).replace(/\r?\n/g, '\r\n')); // nothing came live (an older Codex): the final output
    ended(t, exitCode == null ? null : exitCode, '');
  }
  // a turn ended: its Codex commands that never said they finished are finished now
  function jobEnded(job) { for (const t of terms.values()) if (t.kind === 'exec' && t.jobId === job.id && t.status === 'running') ended(t, null, ''); }

  // ---- a conversation was deleted: its terminals end and leave the list ----
  function dropConversation(ids) { const set = new Set([...(ids || [])].map(String)); for (const t of [...terms.values()]) if (t.conv && set.has(t.conv)) remove(t); }
  function shutdown() {
    for (const t of terms.values()) {
      if (t.handle) { try { t.handle.kill(); } catch (e) { /* gone */ } }
      flush(t);
    }
    if (provider && provider.shutdown) provider.shutdown();
  }
  process.once('exit', shutdown);

  // ---- waiting (tool calls) ----
  function waitFor(t, ms, { untilExit = true, askDone = false } = {}) {
    return new Promise(resolve => {
      let timer = null, quiet = null;
      const w = {};
      const finish = why => { clearTimeout(timer); clearTimeout(quiet); t.waiters.delete(w); resolve(why); };
      w.onExit = () => finish('exit');
      w.onDone = () => finish('done');
      // after the user pressed Enter, the command has gone on once its output has been quiet for a while
      w.onData = () => { if (askDone && t.entered) { clearTimeout(quiet); quiet = setTimeout(() => finish('input'), 4000); } };
      w.onEnter = () => { if (askDone) { clearTimeout(quiet); quiet = setTimeout(() => finish('input'), 4000); } };
      if (t.status !== 'running') return resolve('exit');
      t.waiters.add(w);
      timer = setTimeout(() => finish('timeout'), ms);
      void untilExit;
    });
  }
  function report(t, extra) {
    const unread = t.history.read(t.pend, t.seq - t.modelSeq);
    const split = t.status === 'running' && /[\ud800-\udbff]$/.test(unread);
    const fresh = plainText(split ? unread.slice(0, -1) : unread);
    t.modelSeq = split ? t.seq - 1 : t.seq;
    const out = tail(fresh.replace(/^\n+/, '').replace(/\s+$/, ''), TOOL_OUT);
    return { id: t.id, status: t.status === 'running' ? 'running' : 'exited', ...(t.status !== 'running' ? { exit_code: t.exitCode, ...(t.error ? { error: t.error } : {}) } : {}),
      output: out.text, ...(out.cut ? { output_cut: `앞 ${out.cut}자 생략` } : {}), title: t.title, cwd: t.cwd, ...(extra || {}) };
  }

  // ---- the model's tool: POST /api/agent/terminal (live-view.js hands the running job) ----
  async function tool(me, b) {
    if (!provider) return { error: '이 PC에서는 터미널 기능이 꺼져 있다(node-pty나 Codex CLI가 없다).' };
    if (!me || me.status !== 'running') return { error: '실행 중인 턴에서만 쓸 수 있다' };
    const op = String(b.op || 'list'), root = o.jobRoot(me) || '';
    const readOnly = me.mode === 'readonly' || me.mode === 'plan';
    const mine = () => { const t = terms.get(String(b.id || '')); return t && t.kind !== 'exec' && t.conv === root ? t : null; };
    const maxWait = Number(b.max_wait) > 0 ? Math.max(10, Number(b.max_wait) - 10) : 1500;
    const secs = (v, d, max) => Math.min(Math.max(Number(v) || d, 1), max, maxWait) * 1000;
    if (op === 'list') return { terminals: [...terms.values()].filter(t => t.kind !== 'exec' && t.conv === root).map(t => ({ id: t.id, by: t.by, title: t.title, status: t.status === 'running' ? 'running' : 'exited', exit_code: t.exitCode, cwd: t.cwd })) };
    if (op === 'read') { const t = mine(); if (!t) return { error: '이 대화의 터미널 id가 아니다. list로 확인하라' }; return report(t); }
    if (readOnly) return { error: '이 턴은 읽기 전용(읽기만/계획만) 권한이라 터미널에서 실행·입력할 수 없다. read·list는 된다.' };
    const ask = async (summary, input) => {
      // a command here runs outside every program's sandbox and reviewer: 안전 and 자동 ask, only 권한 무시 runs it at once
      if (me.mode === 'bypass' || (me.allowTools && me.allowTools.has('터미널 실행'))) return null;
      const ans = await o.approve(me, { tool: '터미널 실행', summary, input, timeoutMs: Number(b.max_wait) > 0 ? Math.max(20, Number(b.max_wait) - 10) * 1000 : undefined });
      if (!ans || ans.behavior !== 'allow') return { ok: false, error: '사용자가 터미널 실행을 허용하지 않았다' + (ans && ans.message ? ` (${ans.message})` : '') + '. 실행하지 않았다고 그대로 보고하라.' };
      if (me.status !== 'running') return { ok: false, error: '턴이 끝나 실행하지 않았다.' };
      return null;
    };
    if (op === 'run') {
      const command = String(b.command || '').trim();
      if (!command) return { error: 'command가 비어 있다' };
      if (command.length > 8000) return { error: 'command가 너무 길다(8000자 이하)' };
      let cwd = String(b.cwd || me.cwd || '').trim();
      try { if (!fs.statSync(cwd).isDirectory()) return { error: `폴더가 없다: ${cwd}` }; } catch (e) { return { error: `폴더가 없다: ${cwd}` }; }
      const no = await ask(T('명령: {0}\n폴더: {1}', command, cwd), { command, cwd });
      if (no) return no;
      const r = start({ kind: 'run', by: 'model', conv: root, cwd, cols: 120, rows: 30, command, agent: me.agent, jobId: me.id });
      if (r.error) return { error: r.error };
      o.note(me, T('터미널에서 실행: {0}', command.length > 160 ? command.slice(0, 160) + '…' : command));
      await waitFor(r.term, secs(b.timeout_sec, 10, 120));
      return report(r.term, r.term.status === 'running' ? { note: '아직 실행 중. 사용자가 옆 패널에서 보고 있다. wait로 기다리고, 사용자가 직접 입력해야 하면 ask_user.' } : {});
    }
    const t = mine();
    if (!t) return { error: '이 대화의 터미널 id가 아니다. list로 확인하라' };
    if (op === 'wait') { await waitFor(t, secs(b.timeout_sec, 60, 600)); return report(t, t.status === 'running' ? { note: '아직 실행 중' } : {}); }
    if (op === 'write') {
      if (t.status !== 'running') return report(t, { error: '이미 끝난 터미널이다' });
      const text = String(b.text == null ? '' : b.text);
      if (!text) return { error: 'text가 비어 있다' };
      const no = await ask(T('터미널 「{0}」에 입력: {1}', t.title, text.length > 300 ? text.slice(0, 300) + '…' : text), { id: t.id, text });
      if (no) return no;
      write(t, text.replace(/\r?\n/g, '\r'));
      await new Promise(r => setTimeout(r, 1500));
      return report(t);
    }
    if (op === 'kill') {
      const no = await ask(T('터미널 「{0}」을 끝냅니다', t.title), { id: t.id });
      if (no) return no;
      kill(t); await waitFor(t, 4000);
      return report(t);
    }
    if (op === 'ask_user') {
      if (t.status !== 'running') return report(t, { error: '이미 끝난 터미널이다' });
      const message = String(b.message || '').trim().slice(0, 500) || T('터미널에 입력이 필요합니다');
      t.ask = { message, at: now(), jobId: me.id }; t.entered = 0;
      changed(t);
      o.broadcast('term.ask', { id: t.id, conv: t.conv, message, title: t.title, agent: me.agent });
      const why = await waitFor(t, secs(b.timeout_sec, 300, 1500), { askDone: true });
      if (why === 'timeout') return report(t, { waiting: true, note: '사용자가 아직 입력하지 않았다(안내는 화면에 남아 있다). 다시 ask_user로 기다리거나 read로 확인하라.' });
      if (t.ask) { t.ask = null; changed(t); }
      return report(t, { user: why === 'exit' ? '명령이 끝났다' : why === 'done' ? '사용자가 입력을 마쳤다고 눌렀다' : '사용자가 입력했고 명령이 진행됐다' });
    }
    return { error: 'op는 run·read·wait·write·kill·ask_user·list 중 하나다' };
  }

  // ---- HTTP ----
  const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(obj)); };
  const readJson = req => new Promise(resolve => {
    const decoder = new StringDecoder('utf8');
    let s = '', over = false;
    req.on('data', d => {
      if (over) return;
      s += decoder.write(d);
      if (s.length > 1024 * 1024) { over = true; resolve(null); }
    });
    req.on('end', () => {
      if (over) return;
      s += decoder.end();
      try { resolve(s.length > 1024 * 1024 ? null : JSON.parse(s || '{}')); } catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
  const canInput = req => !!(o.isLocal(req) || o.remoteInput());
  function denyInput(res) {
    send(res, 403, { ok: false, code: 'local-only', error: T('터미널 조작은 이 PC에서 연 창에서만 할 수 있습니다(⚙ 설정 → 옆 패널에서 다른 기기에도 허용할 수 있습니다).') });
    return true;
  }
  function info(req) { return { on: !!provider, provider: provider ? provider.name : '', canInput: !!provider && canInput(req), remoteInput: !!o.remoteInput(), max: MAX_LIVE }; }
  async function handle(req, res, url) {
    const p = url.pathname;
    if (p !== '/api/terms' && p !== '/api/term' && !p.startsWith('/api/term/')) return false;
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site === 'cross-site' || site === 'same-site') { send(res, 403, { ok: false, error: T('다른 사이트에서 온 요청은 받지 않습니다.') }); return true; }
    if (req.method === 'GET' && p === '/api/terms') {
      const conv = url.searchParams.get('conv');
      const list = [...terms.values()].filter(t => !conv || t.conv === conv).map(meta);
      send(res, 200, { ...info(req), terms: list }); return true;
    }
    if (req.method === 'GET' && p === '/api/term') {
      const t = terms.get(String(url.searchParams.get('id') || ''));
      if (!t) { send(res, 404, { ok: false, error: T('그런 터미널이 없습니다(끝났거나 서버가 다시 시작되었습니다).') }); return true; }
      flush(t); const text = kept(t);
      send(res, 200, { ok: true, ...meta(t), seq: t.seq, text }); return true;
    }
    if (req.method !== 'POST') { send(res, 405, { ok: false, error: T('지원하지 않는 요청') }); return true; }
    if (req.headers['x-agent-chat'] !== '1') { send(res, 403, { ok: false, error: T('요청 헤더가 필요합니다') }); return true; }
    if (!provider) { send(res, 409, { ok: false, error: T('이 PC에는 터미널을 띄울 방법이 없습니다(node-pty나 Codex CLI가 필요합니다).') }); return true; }
    if (!canInput(req)) return denyInput(res);
    const b = await readJson(req);
    // Remote control may have been revoked while the request body arrived.
    if (!canInput(req)) return denyInput(res);
    if (!b) { send(res, 400, { ok: false, error: 'bad json' }); return true; }
    if (p === '/api/term/open') {
      const r = start({ kind: 'shell', by: 'user', conv: String(b.conv || ''), cwd: b.cwd, cols: b.cols, rows: b.rows, client: String(b.client || '').slice(0, 40) });
      if (r.error) send(res, 409, { ok: false, error: r.error }); else send(res, 200, { ok: true, ...meta(r.term), seq: 0, text: '' });
      return true;
    }
    const t = terms.get(String(b.id || ''));
    if (!t) { send(res, 404, { ok: false, error: T('그런 터미널이 없습니다(끝났거나 서버가 다시 시작되었습니다).') }); return true; }
    if (p === '/api/term/close') { remove(t); send(res, 200, { ok: true }); return true; }
    if (t.kind === 'exec') { send(res, 409, { ok: false, error: T('Codex가 실행한 명령의 출력은 볼 수만 있습니다.') }); return true; }
    if (p === '/api/term/input') {
      const data = String(b.data == null ? '' : b.data);
      if (data.length > 65536) { send(res, 413, { ok: false, error: T('한 번에 보내는 글이 너무 깁니다.') }); return true; }
      if (!write(t, data)) { send(res, 409, { ok: false, error: T('이미 끝난 터미널입니다.') }); return true; }
      t.lastInput = Date.now();
      if (/[\r\n]/.test(data) && t.ask) { t.entered++; for (const w of t.waiters) w.onEnter && w.onEnter(); }
      send(res, 200, { ok: true }); return true;
    }
    if (p === '/api/term/resize') {
      const cols = Math.min(Math.max(Math.round(Number(b.cols)) || 0, 20), 400), rows = Math.min(Math.max(Math.round(Number(b.rows)) || 0, 5), 200);
      if (t.status === 'running' && t.handle && (cols !== t.cols || rows !== t.rows)) { t.cols = cols; t.rows = rows; t.handle.resize(cols, rows); changed(t); } // view-only windows draw at the shell's size
      send(res, 200, { ok: true, cols: t.cols, rows: t.rows }); return true;
    }
    if (p === '/api/term/kill') { kill(t); send(res, 200, { ok: true }); return true; }
    if (p === '/api/term/done') { if (t.ask) { t.ask = null; changed(t); } for (const w of [...t.waiters]) w.onDone && w.onDone(); send(res, 200, { ok: true }); return true; }
    send(res, 404, { ok: false, error: T('지원하지 않는 요청') });
    return true;
  }

  return { handle, tool, info, execStart, execOutput, execEnd, jobEnded, dropConversation, shutdown, on: !!provider, providerName: provider ? provider.name : '',
    list: () => [...terms.values()].map(meta), get: id => terms.get(id) || null };
}

module.exports = { createTerminals, pickProvider, shellEnv, shellFor, plainText, serverOnly };
