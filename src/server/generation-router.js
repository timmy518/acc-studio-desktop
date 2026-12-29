'use strict';

const { HANDLER_FAULT } = require('./generation-probe');

// One scheduler and one public listener. Routes can change while waiting in
// the queue. Once a turn starts, re-entry (including isolation changes),
// remote events, tool calls and completion must use its original owner.
function createRouter(current, onFailure, rescueJob, currentScreen) {
  const abandoned = new WeakSet();
  const owners = new WeakMap();
  const counts = new Map();
  const ownerOf = job => owners.get(job)?.handlers;
  function releaseJob(job) {
    const generation = owners.get(job);
    if (!generation) return;
    owners.delete(job);
    const left = counts.get(generation) - 1;
    if (left) counts.set(generation, left);
    else counts.delete(generation);
  }
  // The application can fail before it reaches its own finally block. The
  // permanent host can drain a failed slot without replaying the model,
  // opening a second version record or calling a different turn writer.
  function finishJob(job, ...args) {
    if (abandoned.has(job)) return;
    const owner = owners.get(job);
    const generation = owner || current();
    function failed(error) {
      if (abandoned.has(job)) return;
      onFailure(generation);
      if (owner && owner !== owners.get(job)) return; // Already released.
      abandoned.add(job);
      if (!rescueJob) { releaseJob(job); return; }
      return Promise.resolve().then(() => rescueJob(job, error, generation.handlers))
        .catch(e => console.error('Emergency cleanup:', e.message))
        .finally(() => releaseJob(job));
    }
    try {
      const result = generation.handlers.finishJob(job, ...args);
      return result?.then ? Promise.resolve(result).catch(failed) : result;
    } catch (error) { return failed(error); }
  }

  function startJob(job) {
    let generation = owners.get(job);
    if (!generation) {
      generation = current();
      owners.set(job, generation);
      counts.set(generation, (counts.get(generation) || 0) + 1);
    }
    function failed(error) {
      // Never replay a model call. Ordinary refusals, quotas and cancellations
      // are completed by the runner and do not reach this exception path.
      onFailure(generation);
      if (job.status === 'done') return;
      return finishJob(job, { ok: false, error: String(error?.message || error) });
    }
    try {
      const result = generation.handlers.startJob(job); // reserve the slot before yielding
      return result?.then ? Promise.resolve(result).catch(failed) : result;
    } catch (error) { return failed(error); }
  }

  function handleRequest(req, res) {
    const generation = current();
    const screen = req?.method === 'GET' && ['/', '/index.html', '/i18n.js', '/chat-ui.js'].includes(req.url)
      ? currentScreen?.() : undefined;
    function failed(error) {
      onFailure(generation, screen);
      if (!res) throw error;
      if (!res.headersSent) res.writeHead(500, { 'Cache-Control': 'no-store' });
      if (!res.writableEnded) res.end();
    }
    try {
      const result = generation.handlers.handleRequest(req, res);
      function completed(value) {
        if (value === HANDLER_FAULT) onFailure(generation, screen);
        else return value;
      }
      return result?.then ? Promise.resolve(result).then(completed, failed) : completed(result);
    } catch (error) { return failed(error); }
  }

  return {
    dispatch: {
      handleRequest, startJob, ownerOf, releaseJob,
      onJobFault(job) {
        const generation = owners.get(job);
        if (generation) onFailure(generation);
      },
      finishJob,
      handleLine(job, ...args) { return (ownerOf(job) || current().handlers).handleLine(job, ...args); },
    },
    draining() {
      const active = current();
      let jobs = 0;
      for (const [generation, count] of counts) if (generation !== active) jobs += count;
      return jobs;
    },
  };
}

function createRescue({ running, jobs, approvalsOf, approvalDecide, broadcast, pump,
  sandboxRuntime, messenger, accounts, T }) {
  return async function rescue(job, error, handlers) {
    console.error('Turn handler failed:', error?.message || error);
    const done = job.status === 'done';
    const attempt = fn => { try { return fn(); } catch (e) { console.error('Turn cleanup:', e.message); } };
    const child = job.child;
    job.execGen = (job.execGen || 0) + 1;
    // Real CLI children own their slot until exit. Adapter handles expose
    // their own cancellation method but no process events.
    if (child && child.exitCode == null && !child.signalCode) {
      const stopped = child.pid && child.once && new Promise(resolve => child.once('close', resolve));
      attempt(() => child.kill?.());
      if (stopped) await stopped;
    }
    if (job.claudeHoldTimer) clearTimeout(job.claudeHoldTimer);
    job.status = 'done';
    job.switchingTier = false;
    job.ok = false;
    job.error ||= T('서버 내부 오류: {0}', error?.name || 'Error');
    job.end = 'error';
    job.finishedAt ||= new Date().toISOString();
    attempt(() => handlers.cancelPrompts?.(job));
    for (const item of attempt(() => approvalsOf(job.id)) || []) {
      attempt(() => approvalDecide(item.id, false, false, T('작업이 끝났습니다')));
    }
    try { if (job.sandbox) await sandboxRuntime?.finishTurn(job); }
    catch (e) { console.error('Turn isolation cleanup:', e.message); }
    const answer = job.text_out || '';
    if (!done) {
      attempt(() => accounts?.finish(job, answer));
      attempt(() => broadcast('job.done', { jobId: job.id, agent: job.agent, ok: false, error: job.error,
        end: job.end, finalText: answer, root: job.root || null, finishedAt: job.finishedAt }));
      attempt(() => messenger.jobEnded(job, answer));
      attempt(() => job.onDone?.(job, answer));
    }
    running[job.agent]?.delete(job);
    setTimeout(() => jobs.delete(job.id), 10 * 60 * 1000).unref();
    pump();
  };
}

module.exports = { createRouter, createRescue };
