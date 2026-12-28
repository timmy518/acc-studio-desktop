'use strict';

// User-facing messages have no authority over tools or other turns. Keep the
// resolver on the originating job so a live update and reconnect can find it
// without ever serializing a CLI handle or looking up the "latest" session.
const { randomUUID } = require('node:crypto');
const { byLang } = require('./prompts');

const active = job => job?.status === 'running' && !job.stopped && !job.timedOut &&
  !job.pendingTierSwitch && !job.switchingTier;
const text = (value, max) => typeof value === 'string' && value.length <= max ? value.trim() : '';
const MAX_PENDING = 16;

function questionsOf(input) {
  if (!Array.isArray(input) || !input.length || input.length > 12) return null;
  const out = [];
  for (const q of input) {
    if (!q || q.isSecret) return null;
    const title = text(q.title ?? q.question, 4000);
    const raw = q.options ?? [];
    if (!title || !Array.isArray(raw) || raw.length > 50) return null;
    const options = [];
    for (const o of raw) {
      const value = typeof o === 'string' ? o : o?.label;
      if (!text(value, 2000)) return null;
      options.push({ label: value, description: text(o?.description, 2000) });
    }
    out.push({ title, header: text(q.header, 200), options, multiple: q.multiSelect === true,
      custom: !options.length || q.isOther !== false });
  }
  return out;
}

// Only indices into the immutable server copy or an explicit free-form answer
// are accepted. An empty submission, bare allow, or default never selects one.
function answersOf(questions, input) {
  if (!Array.isArray(input) || input.length !== questions.length) return null;
  const out = [];
  for (const [i, q] of questions.entries()) {
    const a = input[i];
    if (!a || typeof a !== 'object') return null;
    if (q.custom && text(a.text, 2000) && a.indices == null) {
      out.push([a.text.trim()]);
      continue;
    }
    const keys = a.indices;
    if (a.text != null || !Array.isArray(keys) || !keys.length || (!q.multiple && keys.length !== 1) ||
        new Set(keys).size !== keys.length || keys.some(k => !Number.isInteger(k) || k < 0 || k >= q.options.length)) return null;
    out.push(keys.map(k => q.options[k].label));
  }
  return out;
}

function createUserPrompts({ broadcast, steps, jobRoot, findConversation }) {
  function close(job, item, state, answer) {
    if (!job.userPrompts?.delete(item.view.id)) return;
    clearTimeout(item.timer);
    item.resolve?.(answer || null);
    broadcast('user.prompt.done', { id: item.view.id, jobId: job.id, state });
  }

  function cancel(job, requestId) {
    for (const item of job.userPrompts?.values() || []) {
      if (requestId === undefined || requestId === item.requestId) close(job, item, 'expired');
    }
  }

  function open(job, message, questions, { resolve, submit, requestId, timeout, record, asynchronous } = {}) {
    if (!active(job)) return null;
    if (!job.userPrompts) Object.defineProperty(job, 'userPrompts', { value: new Map() });
    const pending = job.userPrompts;
    if (pending.size >= MAX_PENDING) {
      const oldest = [...pending.values()].find(p => p.view.kind === 'notice');
      if (!oldest) return null;
      close(job, oldest, 'expired');
    }
    const root = jobRoot?.(job) || job.root || job.sessionId || '';
    const view = { id: randomUUID(), jobId: job.id, agent: job.agent, root,
      conversation: (root && findConversation?.(root)?.name) || '',
      ...(job.worker?.number && { worker: job.worker.number }),
      created: new Date().toISOString(), kind: questions ? 'question' : 'notice',
      message, questions, waiting: !!resolve && !asynchronous };
    const item = { view, resolve, submit, requestId };
    pending.set(view.id, item);
    if (timeout) {
      item.timer = setTimeout(() => close(job, item, 'expired'), timeout);
      item.timer.unref?.();
    }
    if (record && steps) {
      const detail = questions ? questions.map(q => [q.title, ...q.options.map(o => '• ' + o.label)].join('\n')).join('\n\n') : message;
      try {
        steps.stepFlush(job);
        steps.stepAdd(job, { kind: 'say', label: questions ? byLang('사용자에게 질문', 'Question for you') : byLang('알림', 'Notice'), detail });
      } catch { /* A journal failure must not leave a question invisible. */ }
    }
    broadcast('user.prompt', view);
    return view;
  }

  function notice(job, message, record = true) {
    const body = text(message, 20000);
    return body && open(job, body, null, { record });
  }

  // Native asynchronous messages never hold up the CLI. The closure verifies
  // the exact originating turn once more just before issuing turn/steer.
  function asynchronous(job, item, submit) {
    if (!item.questions?.length) return notice(job, item.text);
    if (Array.isArray(item.questions) && item.questions.some(q => q?.isSecret)) return null;
    const questions = questionsOf(item.questions);
    if (!questions || !submit) {
      const titles = Array.isArray(item.questions) ? item.questions.map(q => text(q?.title, 4000)).filter(Boolean) : [];
      return notice(job, item.text || titles.join('\n'));
    }
    const message = text(item.text, 20000);
    return open(job, message, questions, { record: true, submit });
  }

  // Native request/response and MCP tools receive their answers directly.
  // They must never also inject a follow-up into the model's inbox.
  function ask(job, input, { requestId, timeout = 600000, record = true, asynchronous = false } = {}) {
    const questions = questionsOf(input);
    if (!questions) return Promise.resolve(null);
    return new Promise(resolve => {
      if (!open(job, '', questions, { resolve, requestId, record, timeout, asynchronous })) resolve(null);
    });
  }

  async function claude(job, input) {
    const questions = input?.questions;
    if (!Array.isArray(questions) || !questions.length || questions.some(q => !text(q?.question, 4000)) ||
        new Set(questions.map(q => q.question)).size !== questions.length) return { behavior: 'deny' };
    const result = await ask(job, questions.map(q => ({ ...q, title: q.question })));
    if (!result || !active(job)) return { behavior: 'deny', message: byLang('답변하지 않았습니다.', 'No answer was given.') };
    const answers = Object.fromEntries(questions.map((q, i) => [q.question, result[i].join(', ')]));
    return { behavior: 'allow', updatedInput: { ...input, answers } };
  }

  function list(jobs) {
    const pending = [];
    for (const job of jobs.values()) {
      if (active(job) && job.userPrompts) for (const item of job.userPrompts.values()) pending.push(item.view);
    }
    return pending;
  }

  async function decide(job, body) {
    const item = job?.userPrompts?.get(body.id);
    if (!item || !active(job)) return { status: 410, state: 'expired' };
    if (item.sending) return { status: 409, state: 'sending' };
    if (body.dismiss === true) {
      close(job, item, 'dismissed');
      return { status: 200, state: 'dismissed' };
    }
    const answers = item.view.questions && answersOf(item.view.questions, body.answers);
    if (!answers) return { status: 400, state: 'invalid' };
    item.sending = true;
    if (item.submit) {
      // A timeout may mean the CLI got the message. Never retry it silently.
      let result;
      try { result = await item.submit(answers, body.answers); } catch { /* transport closed */ }
      if (!result?.ok) {
        close(job, item, 'unconfirmed');
        return { status: 502, state: 'unconfirmed' };
      }
    }
    close(job, item, 'answered', answers);
    return { status: 200, state: 'answered' };
  }
  return { notice, asynchronous, ask, claude, list, decide, cancel };
}

module.exports = { createUserPrompts, questionsOf, answersOf };
