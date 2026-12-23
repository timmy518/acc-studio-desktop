'use strict';
// Standalone Tailscale / LAN Compute & Agent Worker Agent.
// Run on any desktop/laptop PC so NAS Coordinator (or mobile thin client) can offload & fan out compute/agent tasks.
// Usage: node worker-agent.js --coordinator http://<nas-tailscale-ip>:47862 --token <cluster-token> [--name my-pc] [--max-jobs 2]
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { findBin } = require('../studio/ops/studio-bins');
const { createCodexModelList } = require('../server/codex-models');
const { probeTailscalePeers } = require('./cluster-coordinator');
const APPROVAL_MCP = path.resolve(__dirname, '..', '..', 'hooks', 'approval-mcp.js');

const execFileAsync = promisify(execFile);
const ALLOWED_COMPUTE_BINS = new Set(['node', 'python', 'py', 'pytest', 'git', 'jj', 'dolt']);

async function detectAgyModelsAsync() {
  const agy = process.env.AGY_BIN || findBin('agy');
  if (!agy) return [];
  try {
    const r = await execFileAsync(agy, ['models'], {
      encoding: 'utf8', windowsHide: true, timeout: 15000,
      env: { ...process.env, AGENTS_HANDOFF_SKIP: '1' }
    });
    return String(r.stdout || '').split(/\r?\n/)
      .map(l => l.split('\t'))
      .filter(p => p.length >= 2 && /^[a-z0-9._-]+$/i.test(p[0].trim()))
      .map(p => ({ slug: p[0].trim(), name: p[1].trim() }));
  } catch {
    return [];
  }
}

function extractStreamAnswer(agent, lines) {
  let textOut = '';
  let finalResult = '';
  for (const raw of lines) {
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (o._acp === 'update' && o.update && o.update.sessionUpdate === 'agent_message_chunk') {
      const t = o.update.content && o.update.content.type === 'text' ? String(o.update.content.text || '') : '';
      if (t) textOut += t;
      continue;
    }
    if (o._acp === 'result' && typeof o.finalText === 'string' && o.finalText.trim()) {
      finalResult = o.finalText.trim();
      continue;
    }
    if (o._cx === 'text' && typeof o.text === 'string' && o.text) {
      textOut += (textOut ? '\n\n' : '') + o.text;
      continue;
    }
    if (o._cx === 'result' && typeof o.finalText === 'string' && o.finalText.trim()) {
      finalResult = o.finalText.trim();
      continue;
    }
    if (agent === 'claude') {
      if (o.type === 'assistant' && o.message && Array.isArray(o.message.content)) {
        for (const c of o.message.content) {
          if (c && c.type === 'text' && c.text) textOut += (textOut ? '\n\n' : '') + c.text;
        }
      } else if (o.type === 'result' && typeof o.result === 'string' && o.result.trim()) {
        finalResult = o.result;
      }
    } else if (agent === 'antigravity') {
      if (o.event === 'step_update' && o.step_update && o.step_update.step_type === 'agent_response' && o.step_update.text_delta) {
        textOut += o.step_update.text_delta;
      } else if (o.event === 'result' && o.result && typeof o.result.response === 'string' && o.result.response.trim()) {
        finalResult = o.result.response.trim();
      }
    } else {
      if (o.type === 'item.completed' && o.item && o.item.type === 'agent_message' && o.item.text) {
        textOut += (textOut ? '\n\n' : '') + o.item.text;
      }
    }
  }
  return (finalResult || textOut).trim();
}

function runAgyAcp(bin, { cwd, prompt, mode, model, timeoutMs, emitLine, requestApproval }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['acp'], {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AGENTS_HANDOFF_SKIP: '1' }
    });
    let buf = '', stderr = '', seq = 0, live = false, ended = false, dead = false, textOut = '', denied = '';
    const waiting = new Map();
    const send = o => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch {} };
    const gone = () => dead || child.exitCode !== null || child.signalCode !== null;
    const call = (method, params) => new Promise((res, rej) => {
      if (gone()) return rej(Error('Antigravity가 이미 종료되었습니다'));
      const id = ++seq;
      waiting.set(id, { resolve: res, reject: rej });
      send({ jsonrpc: '2.0', id, method, params });
    });
    const close = () => {
      if (ended) return;
      ended = true;
      try { child.stdin.end(); } catch {}
      setTimeout(() => { try { child.kill(); } catch {} }, 3000).unref();
    };
    const timer = setTimeout(() => {
      close();
      reject(Error('원격 Antigravity 실행 시간 초과'));
    }, timeoutMs);

    const handlePerm = async (p) => {
      const tc = p.toolCall || {};
      const args = tc.rawInput || tc.args || {};
      const opt = re => { const o = (p.options || []).find(x => re.test(String(x.kind || ''))); return o ? o.optionId : null; };
      const yes = () => opt(/^allow_once$/) || opt(/^allow/);
      const no = () => opt(/^reject_once$/) || opt(/^reject/);
      const name = String(tc.name || tc.kind || 'tool');
      const kind = String(tc.kind || '');
      const file = String(args.Path || args.AbsolutePath || args.TargetFile || ((tc.locations || [])[0] || {}).path || '');
      const target = String(args.CommandLine || file || args.Url || args.Query || tc.title || '').slice(0, 300);
      const writes = /^(edit|delete|move|execute|switch_mode)$/.test(kind);
      if (mode === 'readonly' || mode === 'plan') {
        if (writes) { denied = `${name} ${target}`.trim(); return no(); }
        return yes();
      }
      if (mode === 'bypass') return yes(); // 권한 무시: nothing is asked
      if (/^(read|search|fetch|list)$/.test(kind) && !args.CommandLine) return yes();
      if (typeof requestApproval === 'function') {
        const input = { ...args };
        if (!input.description && tc.title) input.description = tc.title;
        if (args.CommandLine) input.command = args.CommandLine;
        if (file) input.file_path = file;
        if (args.Url) input.url = args.Url;
        const ans = await requestApproval(name, input).catch(() => ({ behavior: 'deny' }));
        if (ans && ans.behavior === 'allow') return yes();
        denied = `${name} ${target}`.trim();
        return no();
      }
      denied = `${name} ${target}`.trim();
      return no();
    };

    child.stdin.on('error', () => {});
    child.stderr.on('data', d => { stderr = (stderr + d.toString('utf8')).slice(-20000); });
    child.stdout.on('data', d => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.method && m.id !== undefined) {
          if (m.method === 'session/request_permission') {
            handlePerm(m.params || {}).catch(() => null).then(optionId => {
              send({ jsonrpc: '2.0', id: m.id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
            });
          } else {
            send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported' } });
          }
        } else if (m.method === 'session/update' && live) {
          const u = (m.params && m.params.update) || {};
          if (u.sessionUpdate === 'agent_message_chunk' && u.content && u.content.type === 'text') {
            textOut += String(u.content.text || '');
          }
          if (emitLine) emitLine(JSON.stringify({ _acp: 'update', update: u }));
        } else if (m.id !== undefined) {
          const w = waiting.get(m.id);
          if (w) {
            waiting.delete(m.id);
            if (m.error) w.reject(Error(String(m.error.message || 'ACP 오류')));
            else w.resolve(m.result || {});
          }
        }
      }
    });
    child.on('error', e => { dead = true; for (const w of waiting.values()) w.reject(e); waiting.clear(); });
    child.on('close', code => { dead = true; for (const w of waiting.values()) w.reject(Error(`Antigravity가 종료되었습니다(${code}). ${stderr.trim().slice(-300)}`)); waiting.clear(); });

    (async () => {
      await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'agent-chat-worker', version: '1' } });
      const s = await call('session/new', { cwd, mcpServers: [] });
      const sid = s && s.sessionId;
      if (!sid) throw Error('Antigravity 세션을 만들지 못했습니다');
      if (model) await call('session/set_model', { sessionId: sid, modelId: model });
      const acpMode = mode === 'plan' ? 'plan' : mode === 'readonly' ? 'default' : mode === 'auto' ? 'auto' : 'accept-edits';
      try { await call('session/set_mode', { sessionId: sid, modeId: acpMode }); }
      catch (e) { if (acpMode !== 'auto') throw e; await call('session/set_mode', { sessionId: sid, modeId: 'accept-edits' }); } // no auto mode on this account: asks as safe
      const usedModel = model || (s.models && s.models.currentModelId) || '';
      if (emitLine) emitLine(JSON.stringify({ _acp: 'init', model: usedModel }));
      live = true;
      const r = await call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: prompt }] });
      const u = (r && r.usage) || {};
      const usage = {
        input_tokens: Number(u.inputTokens) || 0,
        cache_read_tokens: Number(u.cachedReadTokens) || 0,
        output_tokens: Number(u.outputTokens) || 0
      };
      const stop = (r && r.stopReason) || 'end_turn';
      const blocked = !textOut.trim() && !!denied;
      const ok = stop !== 'cancelled' && stop !== 'refusal' && !blocked;
      const err = ok ? null : (blocked ? `답변 없이 끝났습니다. 거부된 요청: ${denied}` : `Antigravity가 답변을 거부했습니다(${stop})`);
      if (emitLine) emitLine(JSON.stringify({ _acp: 'result', ok, error: err, finalText: textOut.trim(), usage }));
      clearTimeout(timer);
      close();
      if (!ok) return resolve({ ok: false, answer: textOut.trim(), stderr, error: err });
      resolve({ ok: true, answer: textOut.trim(), stderr });
    })().catch(e => {
      clearTimeout(timer);
      close();
      reject(e);
    });
  });
}

function runCliWithStdin(bin, args, { cwd, stdinText, timeoutMs, onLine, extraEnv }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AGENTS_HANDOFF_SKIP: '1', ...(extraEnv || {}) }
    });
    let stdout = '', stderr = '', lineBuf = '', killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill(); } catch {}
    }, timeoutMs);
    child.stdout.on('data', d => {
      const s = d.toString('utf8');
      stdout += s;
      if (stdout.length > 16 * 1024 * 1024) stdout = stdout.slice(-16 * 1024 * 1024);
      if (onLine) {
        lineBuf += s;
        let idx;
        while ((idx = lineBuf.indexOf('\n')) >= 0) {
          const ln = lineBuf.slice(0, idx).trim();
          lineBuf = lineBuf.slice(idx + 1);
          if (ln) try { onLine(ln); } catch {}
        }
      }
    });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); if (stderr.length > 2 * 1024 * 1024) stderr = stderr.slice(-2 * 1024 * 1024); });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      if (onLine && lineBuf.trim()) {
        try { onLine(lineBuf.trim()); } catch {}
        lineBuf = '';
      }
      if (killed) return reject(Error('원격 에이전트 실행 시간 초과'));
      if (code !== 0 && !stdout.trim()) return reject(Error((stderr || `종료 코드 ${code}`).trim().slice(0, 600)));
      resolve({ stdout, stderr, code });
    });
    try {
      child.stdin.on('error', () => {});
      if (stdinText != null) child.stdin.end(String(stdinText));
      else child.stdin.end();
    } catch {}
  });
}

function detectCapabilities() {
  const agents = [];
  for (const [name, bin] of [['claude', 'claude'], ['codex', 'codex'], ['antigravity', 'agy']]) {
    if ((name === 'codex' && process.env.CODEX_BIN) || findBin(bin)) agents.push(name);
  }
  const tools = [];
  for (const t of ['git', 'jj', 'dolt', 'gh', 'python', 'node', 'tailscale']) {
    if (findBin(t)) tools.push(t);
  }
  const ts = probeTailscalePeers();
  const tailscaleIp = ts.self?.ips?.[0] || '';
  return {
    hostname: os.hostname(),
    platform: process.platform + '/' + process.arch,
    cpus: os.cpus().length,
    memTotalMb: Math.round(os.totalmem() / 1048576),
    memFreeMb: Math.round(os.freemem() / 1048576),
    tailscaleIp,
    agents,
    tools
  };
}

function createWorker(opts = {}) {
  const profiles = opts.profiles || require('../server/cli-profiles').createProfiles();
  const coordinator = String(opts.coordinator || process.env.CLUSTER_COORDINATOR || 'http://127.0.0.1:47862').replace(/\/+$/, '');
  const token = String(opts.token || process.env.CLUSTER_TOKEN || '');
  const workerId = opts.workerId || ('w-' + os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '') + '-' + crypto.randomBytes(3).toString('hex'));
  const rawMax = opts.maxJobs;
  const maxJobs = (rawMax === undefined || rawMax === null || rawMax === '' || rawMax === 0 || rawMax === '0' || rawMax === 'unlimited')
    ? 0
    : Math.min(Math.max(Number(rawMax) || 0, 0), 256);
  const workDir = opts.workDir || path.join(os.tmpdir(), 'agentchat-worker-' + workerId);
  const customExecutor = typeof opts.executor === 'function' ? opts.executor : null;
  const customAgentExecutor = typeof opts.agentExecutor === 'function' ? opts.agentExecutor : null;

  let running = false;
  let registered = false;
  const routeChoice = opts.serverId ? require('./server-choice').serverChoice([coordinator, ...(opts.alternatives || [])], opts.serverId) : null;
  let chromeBridge;
  if (opts.chromeTabs && (!routeChoice || !token)) throw Error('Chrome tabs require a verified NAS and worker token');
  const centralDir = opts.centralDir || path.join(workDir, 'central');
  const diskFree = () => {
    try { const s = fs.statfsSync(fs.existsSync(centralDir) ? centralDir : os.tmpdir()); return s.bavail * s.bsize; }
    catch { return 0; }
  };
  const central = require('./central-worker').centralWorker({
    api, home: centralDir, workerId, opts, running: () => running,
    studio: require('./worker-studio').studioWorker({ coordinator, token, safeBranch, routeChoice }),
  });
  let activeJobs = 0;
  let hbTimer = null;
  let approvalBridge = null;
  let approvalBridgePort = 0;
  const activeTaskFlushers = new Map(); // taskId -> flushStream()
  let cachedCaps = null;
  let cachedModels = opts.models ? { ...opts.models } : { codex: [], antigravity: [] };
  let agyProbed = !!opts.models;
  const codexCatalog = opts.models || customAgentExecutor ? null : createCodexModelList({
    bin: process.env.CODEX_BIN || findBin('codex'),
  });

  async function ensureApprovalBridge() {
    if (approvalBridge && approvalBridgePort) return approvalBridgePort;
    approvalBridge = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/api/approval/ask') {
        res.writeHead(404); return res.end('{"behavior":"deny"}');
      }
      let body = '';
      for await (const ch of req) body += ch;
      let b = {};
      try { b = JSON.parse(body || '{}'); } catch {}
      const taskId = String(b.jobId || '');
      try {
        const fl = activeTaskFlushers.get(taskId);
        if (fl) await fl();
        const ans = await api('/api/cluster/approval', {
          taskId,
          workerId,
          kind: 'claude',
          tool: String(b.tool_name || 'tool'),
          input: b.input && typeof b.input === 'object' ? b.input : {},
          tool_use_id: b.tool_use_id || null
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(ans || { behavior: 'deny' }));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ behavior: 'deny', message: '원격 승인 요청 실패: ' + (e && e.message || '') }));
      }
    });
    await new Promise((resolve, reject) => {
      approvalBridge.once('error', reject);
      approvalBridge.listen(0, '127.0.0.1', () => {
        approvalBridgePort = approvalBridge.address().port;
        approvalBridge.unref();
        resolve();
      });
    });
    return approvalBridgePort;
  }

  // The cluster token goes only to the coordinator itself: a repository anywhere else gets no token header.
  function gitAuthFor(url) {
    if (!token) return [];
    try { if (new URL(url).origin !== new URL(coordinator).origin) return []; } catch { return []; }
    return ['-c', 'http.extraHeader=X-Cluster-Token: ' + token];
  }
  // A task's branch name is only ever a branch name (no option, no "..", no control characters)
  function safeBranch(b) {
    const s = String(b || '').trim();
    if (!s) return '';
    if (!/^[A-Za-z0-9._\/-]{1,200}$/.test(s) || s.startsWith('-') || s.includes('..') || s.endsWith('/') || s.endsWith('.lock')) throw Error('브랜치 이름이 올바르지 않습니다: ' + s.slice(0, 80));
    return s;
  }
  function resolveRepoUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    if (s.startsWith('/')) return coordinator + s;
    if (!/^https?:\/\//i.test(s)) throw Error('저장소 주소는 http(s) 주소나 조정자의 경로만 쓸 수 있습니다.'); // no file://, ext:: or an option in place of a URL
    try {
      const u = new URL(s);
      const c = new URL(coordinator);
      const isLoop = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
      const coordIsLoop = c.hostname === '127.0.0.1' || c.hostname === 'localhost' || c.hostname === '::1';
      if (isLoop && !coordIsLoop) {
        return c.origin + u.pathname + u.search;
      }
    } catch {}
    return s;
  }

  async function api(route, body) {
    const endpoint = routeChoice ? await routeChoice.get() : coordinator;
    const res = await fetch(endpoint + route, {
      redirect: 'error',
      signal: AbortSignal.timeout(route === '/api/cluster/chrome' ? 20000 : /\/(relay|approval|packet)$/.test(route) ? 1800000 : 65000),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Agent-Chat': '1',
        'X-Cluster-Token': token
      },
      body: JSON.stringify(body)
    }).catch(e => { routeChoice?.failed(endpoint); throw e; });
    if (res.status >= 500 || res.status === 423) routeChoice?.failed(endpoint);
    const text = await res.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch {
      routeChoice?.failed(endpoint);
      throw Object.assign(Error('Invalid coordinator response (HTTP ' + res.status + ')'), { status: res.ok ? 502 : res.status });
    }
    if (!res.ok) throw Object.assign(Error(parsed.error || ('HTTP ' + res.status)), { status: res.status });
    return parsed;
  }

  async function executeTask(task) {
    if (customExecutor) return customExecutor(task, { workerId, workDir });

    const p = task.payload || {};
    if (task.kind === 'compute') {
      fs.mkdirSync(workDir, { recursive: true });
      let cwd = workDir;
      // If repoUrl provided, clone/fetch into an isolated temp directory on this worker
      if (task.repoUrl) {
        cwd = fs.mkdtempSync(path.join(workDir, 'job-'));
        const git = findBin('git') || 'git';
        const repoUrl = resolveRepoUrl(task.repoUrl);
        const gitAuth = gitAuthFor(repoUrl);
        await execFileAsync(git, [...gitAuth, 'clone', '--depth', '1', '--', repoUrl, cwd], { windowsHide: true, timeout: 60000 });
      }
      try {
        if (p.script && (p.runtime === 'node' || p.runtime === 'python')) {
          const ext = p.runtime === 'python' ? '.py' : '.js';
          const scriptPath = path.join(cwd, '_cluster_job_' + task.taskId + ext);
          fs.writeFileSync(scriptPath, String(p.script), 'utf8');
          const bin = p.runtime === 'python' ? (findBin('python') || findBin('py') || 'python') : process.execPath;
          const r = await execFileAsync(bin, [scriptPath], {
            cwd, encoding: 'utf8', windowsHide: true, timeout: Math.min(Number(p.timeoutMs) || 60000, 300000), maxBuffer: 8 * 1024 * 1024
          });
          try { fs.unlinkSync(scriptPath); } catch { /* ignore */ }
          return { ok: true, result: { stdout: r.stdout, stderr: r.stderr, workerId, hostname: opts.hostname || os.hostname() } };
        }
        if (p.bin) {
          const baseBin = path.basename(String(p.bin)).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
          if (!ALLOWED_COMPUTE_BINS.has(baseBin)) throw Error('허용되지 않은 원격 실행기: ' + p.bin);
          const resolved = baseBin === 'node' ? process.execPath : (findBin(baseBin) || p.bin);
          const args = Array.isArray(p.args) ? p.args.map(String) : [];
          const r = await execFileAsync(resolved, args, {
            cwd, encoding: 'utf8', windowsHide: true, timeout: Math.min(Number(p.timeoutMs) || 60000, 300000), maxBuffer: 8 * 1024 * 1024
          });
          return { ok: true, result: { stdout: r.stdout, stderr: r.stderr, workerId, hostname: opts.hostname || os.hostname() } };
        }
        throw Error('compute 작업에 script 또는 bin을 지정하세요.');
      } finally {
        if (task.repoUrl && cwd !== workDir) fs.rmSync(cwd, { recursive: true, force: true });
      }
    }

    if (task.kind === 'agent') {
      const agent = String(p.agent || task.requireAgent || 'codex');
      if (!['claude', 'codex', 'antigravity'].includes(agent)) throw Error('지원하지 않는 원격 모델: ' + agent);
      const prompt = String(p.prompt || '');
      const mode = String(p.mode || 'safe');
      const model = String(p.model || '').trim();
      const effort = String(p.effort || '').trim();
      const timeoutMs = Math.min(Math.max(Number(p.timeoutMs) || 240000, 5000), 900000);
      fs.mkdirSync(workDir, { recursive: true });
      let cwd = workDir;
      let tempClone = false;
      let pushAuth = [];
      const git = findBin('git') || 'git';
      if (task.repoUrl) {
        const repoUrl = resolveRepoUrl(task.repoUrl);
        const branch = safeBranch(p.branch);
        cwd = fs.mkdtempSync(path.join(workDir, 'agent-job-'));
        tempClone = true;
        const gitAuth = gitAuthFor(repoUrl); pushAuth = gitAuth;
        await execFileAsync(git, [...gitAuth, 'clone', '--depth', '1', ...(branch ? ['-b', branch] : []), '--', repoUrl, cwd], {
          windowsHide: true, timeout: 60000
        });
      } else if (task.projectId && opts.projectPaths && opts.projectPaths[task.projectId] && fs.existsSync(opts.projectPaths[task.projectId])) {
        cwd = opts.projectPaths[task.projectId];
      } else if (p.nasCwd && opts.nasDataRoot && typeof p.nasCwd === 'string' && p.nasCwd.startsWith('/data/')) {
        // a /data/… folder of the NAS, mapped into this worker's copy of it: never outside that copy (a ".." in the path)
        const root = path.resolve(opts.nasDataRoot);
        const mapped = path.resolve(root, p.nasCwd.slice('/data/'.length).replace(/\//g, path.sep));
        const inside = mapped === root || mapped.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
        if (inside && fs.existsSync(mapped) && fs.statSync(mapped).isDirectory()) cwd = mapped;
      }
      try {
        let answer = '', stderr = '';
        const wantStream = p.stream === true;
        const streamedLines = [];
        let pendingLines = [];
        let flushTimer = null;
        let flushChain = Promise.resolve();
        const flushStream = () => {
          if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
          if (!pendingLines.length) return flushChain;
          const batch = pendingLines;
          pendingLines = [];
          flushChain = flushChain.then(() =>
            api('/api/cluster/stream', { taskId: task.taskId, workerId, lines: batch }).catch(() => {})
          );
          return flushChain;
        };
        const emitLine = wantStream ? (ln) => {
          const s = String(ln || '').trim();
          if (!s) return;
          streamedLines.push(s);
          pendingLines.push(s);
          if (pendingLines.length >= 10) flushStream();
          else if (!flushTimer) flushTimer = setTimeout(flushStream, 150);
        } : null;

        if (emitLine) activeTaskFlushers.set(task.taskId, flushStream);
        try {
        if (customAgentExecutor) {
          const requestApproval = async (payload) => {
            if (emitLine) await flushStream();
            return api('/api/cluster/approval', { taskId: task.taskId, workerId, ...payload });
          };
          const r = await customAgentExecutor({ agent, prompt, mode, model, effort, cwd, task, workerId, emitLine, requestApproval });
          if (emitLine) await flushStream();
          if (r && r.ok === false) throw Error(r.error || '원격 에이전트 실행 실패');
          answer = String(r?.answer ?? r?.stdout ?? (streamedLines.length ? extractStreamAnswer(agent, streamedLines) : ''));
          stderr = String(r?.stderr || '');
        } else {
          let bin, args, useStdin = false, stdinText = prompt, extraEnv = null;
          if (agent === 'claude') {
            bin = process.env.CLAUDE_BIN || findBin('claude');
            if (!bin) throw Error('이 워커에 claude CLI가 설치되어 있지 않습니다.');
            args = wantStream ? ['-p', '--output-format', 'stream-json', '--verbose'] : ['-p', '--output-format', 'text'];
            if (mode === 'plan') args.push('--permission-mode', 'plan');
            else if (mode === 'readonly') args.push('--permission-mode', 'manual', '--disallowedTools', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell');
            else if (mode === 'auto') args.push('--permission-mode', 'auto'); // Claude Code's own auto mode, as in the window
            else if (mode === 'bypass') args.push('--permission-mode', 'bypassPermissions');
            else args.push('--permission-mode', wantStream && fs.existsSync(APPROVAL_MCP) ? 'manual' : 'acceptEdits');
            if (model) args.push('--model', model);
            if (effort) args.push('--effort', effort);
            if (wantStream && (mode === 'safe' || mode === 'auto') && fs.existsSync(APPROVAL_MCP)) {
              const bridgePort = await ensureApprovalBridge();
              args.push('--mcp-config', JSON.stringify({ mcpServers: { approvals: { command: process.execPath, args: [APPROVAL_MCP] } } }));
              args.push('--permission-prompt-tool', 'mcp__approvals__ask');
              extraEnv = { AGENT_CHAT_PORT: String(bridgePort), AGENT_CHAT_JOB: task.taskId };
            }
            useStdin = true;
          } else if (agent === 'codex') {
            bin = process.env.CODEX_BIN || findBin('codex');
            if (!bin) throw Error('이 워커에 codex CLI가 설치되어 있지 않습니다.');
            if (wantStream) {
              const codexApp = require('../server/codex-appserver').createCodexAppServer({
                bin,
                clientInfo: { name: 'agent_chat', title: 'Agent Chat Worker', version: '1.0.0' },
                timeoutMs,
                spawnEnv: () => ({ AGENTS_HANDOFF_SKIP: '1' }),
                onSession: (j, id, thread, settings) => { emitLine(JSON.stringify({ _cx: 'session', model: settings?.model || '' })); },
                onText: (j, text) => { emitLine(JSON.stringify({ _cx: 'text', text })); },
                onThink: (j, text) => { emitLine(JSON.stringify({ _cx: 'think', text })); },
                onTool: (j, t) => { emitLine(JSON.stringify({ _cx: 'tool', t })); },
                onNote: (j, note) => { emitLine(JSON.stringify({ _cx: 'note', note })); },
                onFile: (j, file, kind) => { emitLine(JSON.stringify({ _cx: 'file', file, kind })); },
                onLimits: lim => { emitLine(JSON.stringify({ _cx: 'limits', lim })); },
                ask: async (j, card) => {
                  await flushStream();
                  const r = await api('/api/cluster/approval', { taskId: task.taskId, workerId, kind: 'codex-card', card }).catch(() => ({ choice: 'decline' }));
                  return (r && typeof r.choice === 'string') ? r.choice : 'decline';
                },
                cancelAsk: (j, requestId) => { emitLine(JSON.stringify({ _cx: 'cancelAsk', requestId })); },
                finish: (j, res) => { j._done(res); }
              });
              const cxRes = await new Promise((resolve) => {
                const cxJob = { id: task.taskId, cwd, mode, model, effort, text_out: '', _done: resolve };
                codexApp.run(cxJob, prompt);
              });
              emitLine(JSON.stringify({ _cx: 'result', ok: !!cxRes.ok, error: cxRes.error || null, finalText: cxRes.finalText || '', usage: cxRes.usage || null }));
              await flushStream();
              if (!cxRes.ok) throw Error(cxRes.error || '원격 Codex 실행 실패');
              answer = cxRes.finalText || extractStreamAnswer(agent, streamedLines);
              bin = null;
            } else {
              args = ['exec', '--skip-git-repo-check', ...(mode === 'bypass' ? ['--dangerously-bypass-approvals-and-sandbox'] : mode === 'auto' ? ['--approve-for-me'] : ['--sandbox', (mode === 'readonly' || mode === 'plan') ? 'read-only' : 'workspace-write'])];
              if (model) args.push('-m', model);
              if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
              args.push('-C', cwd, '-');
              useStdin = true;
            }
          } else {
            bin = process.env.AGY_BIN || findBin('agy');
            if (!bin) throw Error('이 워커에 agy CLI가 설치되어 있지 않습니다.');
            if (wantStream) {
              const acpRes = await runAgyAcp(bin, {
                cwd, prompt, mode, model, timeoutMs, emitLine,
                requestApproval: async (tool, input) => {
                  await flushStream();
                  return api('/api/cluster/approval', { taskId: task.taskId, workerId, kind: 'agy', tool, input });
                }
              });
              if (emitLine) await flushStream();
              if (!acpRes.ok) throw Error(acpRes.error || '원격 Antigravity 실행 실패');
              answer = acpRes.answer || extractStreamAnswer(agent, streamedLines);
              stderr = (acpRes.stderr || '').trim();
              bin = null;
            } else {
              args = ['--output-format', 'text', '--disable-slash-commands', '--mode', 'accept-edits'];
              const only = {};
              if (process.env.AGY_ALLOW_CREDITS !== '1') only.useG1Credits = false;
              if (mode === 'readonly' || mode === 'plan') only.permissions = { deny: ['write_file(*)', 'command(*)'] };
              if (Object.keys(only).length) args.push('--settings', JSON.stringify(only));
              if (model) args.push('--model', model);
              if (effort && !/-(low|medium|high|xhigh|max)$/i.test(model)) args.push('--effort', effort);
              args.push('-p', prompt);
            }
          }
          if (bin) {
            const r = useStdin
              ? await runCliWithStdin(bin, args, { cwd, stdinText, timeoutMs, onLine: emitLine, extraEnv })
              : await execFileAsync(bin, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, AGENTS_HANDOFF_SKIP: '1' } });
            if (emitLine) await flushStream();
            answer = wantStream ? extractStreamAnswer(agent, streamedLines) : (r.stdout || '').trim();
            stderr = (r.stderr || '').trim();
          }
        }
        } finally {
          activeTaskFlushers.delete(task.taskId);
        }

        let changedFiles = [];
        let pushedBranch = null;
        let commit = null;
        if (tempClone && fs.existsSync(path.join(cwd, '.git'))) {
          const st = (await execFileAsync(git, ['status', '--porcelain'], { cwd, encoding: 'utf8', windowsHide: true })).stdout.trim();
          if (st) {
            changedFiles = st.split(/\r?\n/).filter(Boolean).map(l => l.slice(3).trim());
            if (p.pushBranch && mode !== 'readonly' && mode !== 'plan') {
              const safeBranch = String(p.pushBranch).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 75);
              const gitAuth = pushAuth; // the same as for the clone: the token only towards the coordinator
              await execFileAsync(git, ['add', '-A'], { cwd, windowsHide: true });
              await execFileAsync(git, ['-c', 'user.name=Worker Agent', '-c', 'user.email=worker@localhost', 'commit', '-m', `worker(${agent}): ${task.label || task.taskId}`], { cwd, windowsHide: true });
              commit = (await execFileAsync(git, ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true })).stdout.trim();
              await execFileAsync(git, [...gitAuth, 'push', 'origin', `HEAD:refs/heads/inbox/${safeBranch}`], { cwd, windowsHide: true, timeout: 60000 });
              pushedBranch = safeBranch;
            }
          }
        }
        return {
          ok: true,
          result: { answer, stderr, agent, changedFiles, pushedBranch, commit, workerId, hostname: opts.hostname || os.hostname() }
        };
      } finally {
        if (tempClone && cwd !== workDir) fs.rmSync(cwd, { recursive: true, force: true });
      }
    }

    throw Error('이 워커가 처리할 수 없는 작업 유형: ' + task.kind);
  }

  async function registerOnce(isReconnect = false) {
    if (!cachedCaps) cachedCaps = detectCapabilities();
    if (codexCatalog) cachedModels.codex = await codexCatalog.refresh();
    const registration = await api('/api/cluster/register', {
      ...(chromeBridge && { chrome: chromeBridge.registration }),
      ...cachedCaps, ...((opts.serverId || opts.profiles) && { profiles: profiles.advertise() }), protocol: 1, bindings: Object.keys(opts.bindings || {}),
      overlapping: require('./workspace-files').overlappingBindings(opts.bindings || {}),
      diskFree: diskFree(), cacheBytes: opts.cacheBytes ?? 2 * 1024 ** 3,
      hostname: opts.hostname || cachedCaps.hostname,
      agents: opts.agents || cachedCaps.agents,
      tools: opts.tools || cachedCaps.tools,
      models: cachedModels,
      workerId,
      maxJobs,
      activeJobs,
      projectPaths: opts.projectPaths || {}
    });
    if (opts.serverId && registration.central?.id !== opts.serverId) throw Error('Different NAS server');
    registered = true;
    if (registration.central) central.recover();
    if (isReconnect && typeof opts.onReconnect === 'function') {
      try { opts.onReconnect({ workerId, coordinator }); } catch {}
    }
    if (!agyProbed && !customAgentExecutor && (opts.agents || cachedCaps.agents).includes('antigravity')) {
      agyProbed = true;
      detectAgyModelsAsync().then(agyList => {
        if (!running || !agyList.length) return;
        cachedModels.antigravity = agyList;
        api('/api/cluster/heartbeat', {
          workerId,
          memFreeMb: Math.round(os.freemem() / 1048576),
          activeJobs,
          models: cachedModels
        }).catch(() => {});
      }).catch(() => { agyProbed = false; });
    }
  }

  async function loop() {
    const baseDelay = Math.max(150, Number(opts.reconnectMs) || 1500);
    let backoff = baseDelay;
    while (running) {
      try {
        if (!registered) {
          await registerOnce(true);
          backoff = baseDelay;
        }
        if (maxJobs > 0 && activeJobs >= maxJobs) {
          await new Promise(r => setTimeout(r, 300));
          continue;
        }
        const resp = await api('/api/cluster/poll', { workerId, waitMs: opts.pollMs || 8000, active: central.active() });
        backoff = baseDelay;
        const task = resp.task;
        if (!task) continue;
        activeJobs++;
        if (task.central) {
          central.run(task).finally(() => { activeJobs = Math.max(0, activeJobs - 1); });
          continue;
        }
        executeTask(task)
          .then(out => api('/api/cluster/complete', { taskId: task.taskId, workerId, ok: !!out.ok, result: out.result || null, error: out.error || null }))
          .catch(e => api('/api/cluster/complete', { taskId: task.taskId, workerId, ok: false, error: e.message }).catch(() => {}))
          .finally(() => { activeJobs = Math.max(0, activeJobs - 1); });
      } catch (e) {
        if (!running) break;
        const msg = String(e && e.message || '');
        if (e.status === 404 || e.status === 423 || /등록되지 않은|미등록|HTTP 404|HTTP 5\d\d|fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket/i.test(msg)) {
          registered = false;
        }
        await new Promise(r => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, Math.max(baseDelay, 5000));
      }
    }
  }

  async function start(startOpts = {}) {
    if (opts.chromeTabs) chromeBridge = await require('./worker-chrome').startChromeBridge({ api, workerId });
    running = true;
    const retryForever = !!(startOpts.retryForever || opts.retryForever);
    try {
      await registerOnce(false);
    } catch (e) {
      if (!retryForever) {
        chromeBridge?.close();
        running = false;
        throw e;
      }
      registered = false;
      if (typeof opts.onWaiting === 'function') {
        try { opts.onWaiting(e); } catch {}
      }
    }
    hbTimer = setInterval(async () => {
      if (!registered) return;
      const models = codexCatalog ? await codexCatalog.refresh() : cachedModels.codex;
      if (!running || !registered) return;
      const changed = models !== cachedModels.codex;
      if (changed) cachedModels.codex = models;
      api('/api/cluster/heartbeat', {
        ...((opts.serverId || opts.profiles) && { profiles: profiles.advertise() }), ...(changed ? { models: cachedModels } : {}), diskFree: diskFree(),
        workerId,
        memFreeMb: Math.round(os.freemem() / 1048576),
        activeJobs
      }).catch(e => {
        const msg = String(e && e.message || '');
        if (/등록되지 않은|미등록|HTTP 404|fetch failed|ECONNREFUSED|ECONNRESET/i.test(msg)) {
          registered = false;
        }
      });
    }, opts.heartbeatMs || 10000);
    hbTimer.unref();
    loop();
    return { workerId, coordinator, connected: registered };
  }

  async function stop() {
    chromeBridge?.close();
    running = false;
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
    if (approvalBridge) { try { approvalBridge.close(); } catch {} approvalBridge = null; approvalBridgePort = 0; }
    try { await api('/api/cluster/unregister', { workerId }); } catch { /* ignore */ }
  }

  return { workerId, start, stop };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const w = createWorker({
    coordinator: get('--coordinator'),
    token: get('--token'),
    hostname: get('--name'),
    maxJobs: get('--max-jobs') !== undefined ? Number(get('--max-jobs')) : 0
  });
  w.start().then(info => {
    console.log(`[worker-agent] connected as ${info.workerId} -> ${info.coordinator}`);
  }).catch(e => {
    console.error('[worker-agent] failed:', e.message);
    process.exit(1);
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => w.stop().finally(() => process.exit(0)));
}

module.exports = { createWorker, detectCapabilities };
