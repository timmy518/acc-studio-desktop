'use strict';
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { allowRelay } = require('./central-protocol');
const { createCliRuntime } = require('../server/cli-runtime');
const { createAgentCommand } = require('../server/agent-command');
const { createAgyAcp, createAgyPolicy, AGY_CREDITS_MSG } = require('../server/agy-acp');
const { T } = require('../server/i18n');
const noop = () => {};
const key = () => randomBytes(24).toString('base64url');
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;

// A separate short-lived loopback port and unguessable local key per job.
// Only this parent has the cluster credential or the NAS execution claim.
async function bridge(job, details, call) {
  const server = http.createServer(async (req, res) => {
    const respond = (code, result) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
    };
    const route = req.url;
    const valid = route === '/api/studio-agent' ? req.headers['x-work-cap'] === job.studio?.cap :
      req.headers['x-agent-key'] === job.key && (route !== '/api/work-branch' || req.headers['x-work-key'] === job.branchKey);
    if (req.method !== 'POST' || req.headers.origin || req.headers['x-agent-chat'] !== '1' || !valid ||
        !allowRelay(route, details) || job.stopped) return respond(403, { error: 'Inactive tool' });
    try {
      const data = [];
      for await (const part of req) data.push(part);
      const body = JSON.parse(Buffer.concat(data).toString('utf8'));
      return respond(200, await call('relay', { route, body }));
    } catch (e) { return respond(502, { error: e.message }); }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
}

async function runTurn({ task, workerId, accountEnv = {}, check, call, emitLine, flush, register, executor }) {
  const { agent, mode, model, effort, timeoutMs } = task.payload;
  const { cwd, attachments, prompt, fallback } = check;
  const details = task.central;
  const job = {
    id: details.jobId, key: key(), cwd, attachments, text: prompt, agent, mode, model, effort, text_out: '',
    command: details.command, worker: details.worker, fork: details.fork, resumeId: details.resume || null,
    studio: details.studio ? { cap: key() } : null, branchKey: details.branch ? key() : null,
    status: 'running', ultracode: details.ultracode,
  };
  const local = await bridge(job, details, call);
  const PORT = local.port;
  const launch = createCliRuntime({ HOME: os.homedir(), APP_ROOT: path.resolve(__dirname, '../..'), LOG: path.join(check.dir, 'log') });
  const projEnv = () => ({ ...accountEnv, AGENTS_HANDOFF_SKIP: '1', AGENT_CHAT_REMOTE: '1' });
  const agy = createAgyPolicy({ HOME: os.homedir(), AGY_PRINT: false });
  const commands = createAgentCommand({
    ...launch, IMAGE_TYPES, PORT, projEnv, agyPrintFor: agy.agyPrintFor,
    shouldVersion: () => details.branch, tcToolOn: () => details.context, settingsToolOn: () => details.settings,
    termToolOn: () => false, browserToolOn: () => details.settings === true && details.chrome === true && 'chrome',
  });
  const emit = o => emitLine(JSON.stringify(o));
  const approval = async payload => {
    await flush();
    return call('approval', payload);
  };
  const inbox = require('../server/claude-inbox').createClaudeInbox({ sessionsDir: accountEnv.CLAUDE_CONFIG_DIR && path.join(accountEnv.CLAUDE_CONFIG_DIR, 'sessions') });
  const steer = text => {
    if (job.child?.steer) return job.child.steer(text);
    if (agent === 'claude' && job.child?.pid) return inbox.post(job.child.pid, job.sessionId || '', text);
    return { ok: false, error: T('실행 중인 작업이 아닙니다.') };
  };
  register({ stop: () => { job.stopped = true; job.child?.kill?.(); }, steer });
  try {
    if (job.stopped) throw Error(T('사용자가 중단'));
    if (executor) {
      const r = await executor({ agent, mode, model, effort, cwd, prompt, task, workerId, emitLine, requestApproval: approval,
        attachments, job, port: PORT, register });
      return { ...r, ok: r?.ok !== false, nativeSession: r?.nativeSession || job.sessionId, answer: r?.answer ?? r?.stdout ?? '' };
    }
    const { bin, args } = commands.buildCommand(job);
    const result = await new Promise((resolve, reject) => {
      const finishJob = (j, r) => { j.status = 'done'; resolve(r); };
      const broadcast = (event, data) => { if (event === 'job.note') emit({ _cx: 'note', note: data.note }); };
      const shared = { ...launch, PORT, projEnv, turnTimeoutMs: () => timeoutMs, timeoutLabel: ms => Math.ceil(ms / 60000) + ' min', broadcast, finishJob };
      if (agent === 'codex') {
        require('../server/codex-appserver').createCodexAppServer({
          bin, clientInfo: { name: 'agent_chat', title: 'ACC Studio Worker', version: '1.0.0' }, timeoutMs,
          spawnArgs: commands.codexToolArgs, spawnEnv: () => launch.cleanChildOverrides(projEnv()),
          onMissingRollout(j) { j.resumeId = null; return fallback; },
          onSession(j, id, thread, settings) { j.sessionId = id; emit({ _cx: 'session', model: settings?.model || '' }); },
          onText: (j, text) => emit({ _cx: 'text', text }), onThink: (j, text) => emit({ _cx: 'think', text }),
          onTool: (j, t) => emit({ _cx: 'tool', t }), onNote: (j, note) => emit({ _cx: 'note', note }),
          onFile: (j, file, kind) => emit({ _cx: 'file', file, kind }), onLimits: lim => emit({ _cx: 'limits', lim }),
          ask: (j, card) => approval({ kind: 'codex-card', card }).then(r => r.choice || 'decline', () => 'decline'),
          cancelAsk: (j, requestId) => emit({ _cx: 'cancelAsk', requestId }), finish: finishJob,
        }).run(job, prompt);
      } else if (agent === 'antigravity' && !job.agyPrint) {
        if (agy.agyCreditsOn() && process.env.AGY_ALLOW_CREDITS !== '1') return reject(Error(T(AGY_CREDITS_MSG)));
        createAgyAcp({
          launch: { ...shared, IMAGE_TYPES },
          session: { agyMcpServers: commands.agyMcpServers, agyCreditsOn: agy.agyCreditsOn, agyLimitsRefresh: noop,
            noteAgySessionModels: noop, agyUsage: (j, u) => u, linkSession: j => emit({ _acp: 'init', model: j.model }) },
          turn: { ...shared, versionEvent: noop, versionToolResult: noop },
          approvals: { approvalsOf: () => [], approvalDecide: noop, validAttachment: a => attachments.some(f => f.path === a.path),
            askTool: (j, tool, input) => approval({ kind: 'agy', tool, input }).catch(() => ({ behavior: 'deny' })) },
          files: { captureTouchedBefore: noop, rememberToolFile: noop, finishToolFile: noop, addFile: noop },
          steps: { stepThinkChunk: noop, stepText: noop, genericStepOf: name => ({ label: name }), stepTool: noop, stepEnd: noop },
          onUpdate: (j, update) => emit({ _acp: 'update', update }),
        }).startAgyAcp(job, prompt);
      } else {
        require('../server/cli-process').createCliProcess({ ...shared,
          handleLine(j, line) {
            emitLine(line);
            try {
              const o = JSON.parse(line);
              if (o.session_id || o.conversation_id) j.sessionId = o.session_id || o.conversation_id;
              if (o.type === 'result' && typeof o.result === 'string') j.text_out = o.result;
            } catch {}
          },
        }).startCliProcess(job, bin, args, prompt);
      }
    });
    if (agent === 'codex') emit({ _cx: 'result', ...result });
    if (agent === 'antigravity' && !job.agyPrint) emit({ _acp: 'result', ...result });
    return { ok: result.ok && !job.stopped, answer: result.finalText || job.text_out || '', error: result.error,
      nativeSession: job.sessionId || null, usage: agent === 'codex' ? result.usage : null };
  } finally { local.close(); }
}

module.exports = { runTurn };
