'use strict';
// The server and workers share a single sequence of pending cards. The caller checks
// the tool policy and request origin before asking a question or accepting an answer.
const os = require('node:os');
const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

function createApprovals({ jobs, getSettings, rootOf, saveSessions, broadcast, T }) {
  const approvals = new Map();
  let approvalSeq = 0;
  const nextId = () => `a${++approvalSeq}-${Date.now().toString(36)}`;

  // Keep the original tool event shape. The list and reconnect stream also include
  // the optional question fields, but never expose the resolver, timer or request ID.
  const toolView = a => ({
    id: a.id, jobId: a.jobId, agent: a.agent, tool: a.tool, summary: a.summary, input: a.input, created: a.created,
    ...(a.localOnly ? { localOnly: true } : {}),
  });
  const approvalView = a => ({ ...toolView(a), kind: a.kind || null, choices: a.choices || null });
  function pendingApprovals() { return [...approvals.values()].map(approvalView); }
  function approvalsOf(jobId) { return [...approvals.values()].filter(a => a.jobId === jobId); }

  // Keep both ends of long commands visible on the card.
  function approvalSummary(tool, input, max = 1600) {
    const i = input || {};
    const d = String(i.command || i.file_path || i.notebook_path || i.url || i.pattern || i.query || i.description || i.path ||
      (i.agent && i.instruction ? T`${i.agent}에게 위임: ${i.instruction}` : '') || i.instruction || i.message || '');
    if (d.length <= max) return d;
    const head = Math.floor(max * 0.7);
    return `${d.slice(0, head)}\n… ${T`(가운데 ${d.length - max}자 생략)`} …\n${d.slice(-(max - head))}`;
  }

  // Claude, Antigravity and their workers expect a tool decision with the original input.
  function askTool(job, tool, input) {
    const id = nextId();
    return new Promise(resolve => {
      const a = {
        id, jobId: job.id, agent: job.agent, tool, input: input || {},
        summary: approvalSummary(tool, input), created: new Date().toISOString(), resolve,
      };
      a.timer = setTimeout(() => approvalDecide(id, false, false, '대기 시간(10분)이 지나 거부되었습니다'), APPROVAL_TIMEOUT_MS);
      approvals.set(id, a);
      broadcast('approval.ask', toolView(a));
    });
  }

  // Callers supply their own summary and may set a shorter timeout. Cards with
  // choices resolve to a key. Without choices the caller receives a tool decision.
  function approvalAsk(job, card) {
    const id = nextId();
    return new Promise(resolve => {
      const a = {
        id, jobId: job.id, agent: job.agent, tool: String(card.tool || '승인'), input: card.input || {},
        summary: String(card.summary || ''), created: new Date().toISOString(), kind: card.kind || 'choice',
        choices: card.choices, requestId: card.requestId, resolve,
        localOnly: card.localOnly === true, rememberKey: card.rememberKey,
      };
      const wait = Math.min(Number(card.timeoutMs) || APPROVAL_TIMEOUT_MS, APPROVAL_TIMEOUT_MS);
      a.timer = setTimeout(() => approvalDecide(id, false, false, T`대기 시간(${Math.round(wait / 6000) / 10}분)이 지나 거부되었습니다`), wait);
      approvals.set(id, a);
      broadcast('approval.ask', approvalView(a));
    });
  }

  function approvalDecide(id, allow, remember, message, choice) {
    const a = approvals.get(id);
    if (!a) return false;
    if (a.choices) {
      // Older pages send a bare allow. It selects the first grant, but it cannot
      // answer a question whose options require an explicit choice.
      let answer;
      if (choice != null) answer = a.choices.find(x => x.key === choice);
      else if (allow) answer = a.kind === 'question' ? null : a.choices[0];
      else answer = a.choices.find(x => x.key === 'decline') || { key: 'decline', label: T('거부') };
      if (!answer) return false;
      approvals.delete(id);
      clearTimeout(a.timer);
      broadcast('approval.done', { id, allow: answer.key !== 'decline', jobId: a.jobId, label: (choice == null && message) || answer.label });
      a.resolve(answer.key);
      return true;
    }
    approvals.delete(id);
    clearTimeout(a.timer);
    if (allow && remember) {
      const job = jobs.get(a.jobId);
      if (job) (job.allowTools = job.allowTools || new Set()).add(a.rememberKey || a.tool);
    }
    broadcast('approval.done', { id, allow, jobId: a.jobId });
    a.resolve(allow ? { behavior: 'allow', updatedInput: a.input } : { behavior: 'deny', message: message || '사용자가 거부했습니다' });
    return true;
  }

  // Conversation grants live only in this server process. Settings can be shared
  // across PCs, so a persistent grant belongs to the host that received it.
  const codexAllowSession = new Map();
  const codexConvOf = job => job.root || (job.sessionId ? rootOf(job.sessionId) : job.id);
  const codexAllowHere = () => (getSettings().codexAllow || {})[os.hostname()] || {};
  function codexAllowed(job, key) {
    if (codexAllowHere()[key]) return 'always';
    return codexAllowSession.has(`${codexConvOf(job)}|${key}`) ? 'session' : null;
  }
  function codexAllow(job, key, scope, label) {
    const text = String(label || key).slice(0, 400);
    if (scope === 'always') {
      const settings = getSettings();
      const all = settings.codexAllow = settings.codexAllow || {};
      const host = os.hostname();
      (all[host] = all[host] || {})[key] = { label: text, at: new Date().toISOString() };
      saveSessions();
    } else {
      codexAllowSession.set(`${codexConvOf(job)}|${key}`, text);
    }
  }
  // The settings and conversation handlers save their changes as a single operation.
  function revokeCodex(key) { delete codexAllowHere()[key]; }
  function forgetCodexSessions(members) {
    for (const k of codexAllowSession.keys()) if (members.has(k.slice(0, k.indexOf('|')))) codexAllowSession.delete(k);
  }

  return {
    askTool, approvalAsk, approvalSummary, approvalDecide, pendingApprovals, approvalsOf,
    codexAllowed, codexAllow, revokeCodex, forgetCodexSessions,
  };
}

module.exports = { createApprovals };
