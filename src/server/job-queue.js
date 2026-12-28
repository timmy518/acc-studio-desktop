'use strict';

const { turns: turnTimes } = require('./service-timing');

const { parallelSetting } = require('./window-settings');
const { promptSource } = require('./prompts');

// The server owns the job collections. Stop handlers may replace an agent's queue,
// and startJob registers a running job synchronously before its first await.
function createJobQueue({
  accounts,
  AGENTS, jobs, running, queues, jobRoot, getSettings, isClaudeUpdating, startJob,
  approvalsOf, approvalDecide, broadcast, T,
}) {
  // Branches and command workers own their sessions but still take a slot.
  // Resolve links once per decision. A start or stop can change them before
  // the very next queued job, so don't keep a cross-job root index.
  function sameConversation(job, root, other) {
    if (other.branchOf || other.worker) return false;
    return (job.group && job.group === other.group) || (!!root && root === jobRoot(other));
  }

  function blockedBy(job) {
    if (job.agent === 'claude' && isClaudeUpdating()) return 'update';
    const active = running[job.agent];
    if (!active.size) return null;
    const limit = parallelSetting(getSettings().parallel);
    const full = limit !== 'unlimited' && active.size >= limit;
    if (job.branchOf || job.worker) return full ? 'limit' : null;
    const root = jobRoot(job);
    if (!root && !job.group) return full ? 'limit' : null;

    // After a limit decrease, stopping all matches must still free a slot.
    // Stop scanning as soon as either outcome is certain.
    let same = 0, other = 0;
    for (const r of active) {
      if (sameConversation(job, root, r)) {
        same++;
        if (!full || active.size - same < limit) return 'lane';
      } else {
        other++;
        if (full && other >= limit) return 'limit';
      }
    }
    return null;
  }

  // When a page reconnects, report the current reason if it has changed since enqueue.
  function queuedView(job, position, reason = blockedBy(job) || job.queuedWhy || null) {
    return {
      ...(job.command && { command: job.command }), ...(job.worker && { worker: job.worker }),
      promptSource: job.promptSource,
      jobId: job.id, agent: job.agent, group: job.sendGroup || null, position, reason,
      cwd: job.cwd, text: job.text, root: jobRoot(job) || null, model: job.model || '', effort: job.effort || '',
    };
  }

  function enqueue(job) {
    // Queued and cancelled-before-start jobs also have a sender. Derive it
    // before any view, hook or completed-job writer can observe this job.
    job.promptSource = promptSource(job);
    accounts?.pin(job);
    jobs.set(job.id, job);
    const why = blockedBy(job);
    if (!why) return startJob(job);
    turnTimes.queue(job);
    job.status = 'queued';
    job.queuedWhy = why;
    job.lastQueueReason = why;
    const position = queues[job.agent].push(job);
    job.queuedPosition = position;
    broadcast('job.queued', queuedView(job, position, why));
  }

  function pump() {
    for (const agent of AGENTS) {
      const q = queues[agent];
      // A blocked conversation must not hold up unrelated work later in the queue.
      for (let i = 0; i < q.length;) {
        const job = q[i];
        if (job.status !== 'queued') {
          let end = i + 1;
          while (end < q.length && q[end].status !== 'queued') end++;
          q.splice(i, end - i);
          continue;
        }
        const reason = blockedBy(job);
        if (reason) {
          // A lane can clear while the model is still at capacity, or vice versa.
          // Keep every open window in sync with the reconnect snapshot.
          if (job.lastQueueReason !== reason || job.queuedPosition !== i + 1) {
            job.lastQueueReason = reason;
            job.queuedPosition = i + 1;
            broadcast('job.queued', queuedView(job, i + 1, reason));
          }
          i++;
          continue;
        }
        q.splice(i, 1);
        startJob(job);
      }
    }
  }

  function preemptTargets(job) {
    const targets = [];
    if (job.branchOf || job.worker) return targets;
    const root = jobRoot(job);
    for (const r of running[job.agent]) {
      if (r !== job && sameConversation(job, root, r)) targets.push(r);
    }
    return targets;
  }

  function preemptJob(job) {
    if (!job) return { ok: false, error: T('작업을 찾을 수 없습니다') };
    if (job.status !== 'queued') return { ok: true, already: job.status, stopped: [] };
    const reason = blockedBy(job);
    if (reason === 'update') {
      return { ok: false, error: T('Claude CLI 업데이트가 끝나면 자동으로 시작합니다.') };
    }
    if (reason === 'limit') {
      return { ok: false, error: T('이 모델의 동시 작업 수 한도에 도달했습니다. 실행 중인 작업이 끝나면 자동으로 시작합니다.') };
    }
    if (!reason) {
      pump();
      return { ok: true, stopped: [], started: job.status === 'running' };
    }
    const targets = preemptTargets(job);

    // Prioritize the selected request. The old turn's exit will run pump again.
    const q = queues[job.agent];
    const qi = q.indexOf(job);
    if (qi > 0) { q.splice(qi, 1); q.unshift(job); }
    const stopped = targets.map(r => r.id);
    let requested = false;
    for (const r of targets) {
      if (r.preempted) continue;
      requested = true;
      r.stopped = true;
      r.preempted = true;
      for (const a of approvalsOf(r.id)) approvalDecide(a.id, false, false, T('새 요청으로 전환되어 중단되었습니다'));
      broadcast('job.note', { jobId: r.id, note: T('새 요청으로 전환하기 위해 이전 작업을 중단합니다') });
      try { if (r.child) r.child.kill(); } catch (e) { /* already gone */ }
    }
    if (requested) broadcast('job.note', { jobId: job.id, note: T('이전 작업을 중단하는 중입니다. 종료되는 대로 바로 시작합니다') });
    return { ok: true, stopped };
  }

  return { enqueue, pump, blockedBy, queuedView, preemptJob };
}

module.exports = { createJobQueue };
