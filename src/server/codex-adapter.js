'use strict';

const { T } = require('./i18n');

// codex-appserver.js owns the JSON-RPC protocol. Only this adapter needs to
// know how the window records an event and which services it notifies.
function createCodexAdapter({
  launch: { CODEX_BIN, PORT, IMAGE_TYPES, turnTimeoutMs, codexToolArgs, cleanChildOverrides, jobKey, projEnv },
  broadcast, linkSession, shouldVersion, onMissingRollout, codexTool, ctxCodex, noteCodexLive, finishJob,
  records: { versionEvent, markCompaction },
  steps: { stepText, stepThink },
  files: { captureTouchedBefore, addFile },
  fileJournal, terminals, userPrompts,
  approvals: { approvalAsk, approvalsOf, approvalDecide, codexAllowed, codexAllow },
}) {
  function spawnEnv(job) {
    return cleanChildOverrides({
      AGENT_CHAT_PORT: String(PORT), AGENT_CHAT_JOB: job.id, AGENT_CHAT_KEY: jobKey(job),
      ...projEnv(job), ...job.accountEnv, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || '1800000',
    });
  }

  function onSession(job, id, thread, settings) {
    if (settings?.model) job.modelSeen = settings.model;
    versionEvent(job, 'agent.ready', settings || {});
    job.sessionId = id;
    linkSession(job);
    broadcast('job.session', { jobId: job.id, sessionId: id });
  }

  function onTool(job, tool) {
    if (tool.name === 'command' && tool.id) {
      if (tool.started) terminals.execStart(job, tool.id, tool.input?.command || tool.detail);
      else terminals.execEnd(job, tool.id, tool.exitCode, tool.output);
    }
    codexTool(job, tool);
  }

  function cancelAsk(job, requestId) {
    userPrompts?.cancel(job, requestId);
    for (const card of approvalsOf(job.id)) {
      if (card.requestId === requestId) {
        approvalDecide(card.id, false, false, T('Codex가 요청을 거두었습니다'));
      }
    }
  }

  return {
    bin: CODEX_BIN,
    clientInfo: { name: 'agent_chat', title: 'Agent Chat', version: '1.0.0' },
    timeoutMs: job => (job.limitMs = turnTimeoutMs()),
    spawnArgs: job => codexToolArgs(job),
    spawnEnv,
    imagesOf: job => (job.attachments || []).filter(a => a && a.path && IMAGE_TYPES.test(a.type)).map(a => a.path),
    onSession, onMissingRollout,
    onText(job, text) {
      broadcast('job.text', { jobId: job.id, text });
      stepText(job, text);
    },
    onTool,
    onAsync: userPrompts?.asynchronous,
    requestInput: userPrompts?.ask,
    onThink: (job, text) => stepThink(job, text),
    onExecOutput: (job, itemId, delta) => terminals.execOutput(job, itemId, delta),
    onNote: (job, note) => broadcast('job.note', { jobId: job.id, note }),
    onCompaction(job, reason) {
      if (!job.studio && !shouldVersion(job.cwd)) return;
      markCompaction(job, 'codex', reason);
    },
    onFileStart(job, file) {
      captureTouchedBefore(job, file);
      fileJournal?.capture(job.fileJournal, file, 'before');
    },
    onFile: (job, file, kind) => addFile(job, file, kind, true),
    onContext: (job, c) => ctxCodex(job, c),
    onLimits: (rl, job) => job?.account ? noteCodexLive(rl, job.account.id) : noteCodexLive(rl),
    ask: (job, card) => approvalAsk(job, card),
    cancelAsk,
    recall: (job, key) => codexAllowed(job, key),
    remember: (job, key, scope, label) => codexAllow(job, key, scope, label),
    finish(job, result) {
      terminals.jobEnded(job);
      finishJob(job, result);
    },
  };
}

module.exports = { createCodexAdapter };
