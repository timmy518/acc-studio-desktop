'use strict';

const { parallelSetting } = require('./window-settings');
const { promptSource } = require('./prompts');

// The server owns the job collections. Stop handlers may replace an agent's queue,
// and startJob registers a running job synchronously before its first await.
function createJobQueue({
  accounts,
  AGENTS, jobs, running, queues, jobRoot, getSettings, isClaudeUpdating, startJob,
  approvalsOf, approvalDecide, broadcast, T,
}) {
  function sameConversation(a, b) {
    // A work_branch turn runs in its own copy and still counts toward the agent limit.
    // Command workers own their sessions, including workers of the same provider.
    if (a.branchOf || b.branchOf || a.worker || b.worker) return false;
    if (a.group && a.group === b.group) return true;
    const root = jobRoot(a);
    return !!root && root === jobRoot(b);
  }

  function blockedBy(job) {
    if (job.agent === 'claude' && isClaudeUpdating()) return 'update';
    const active = running[job.agent];
    const limit = parallelSetting(getSettings().parallel);
    let same = 0;
    for (const r of active) if (sameConversation(job, r)) same++;
    // A lowered limit can still block this job even if its own earlier turn
    // exits. In that case stopping that turn would buy no capacity.
    if (limit !== 'unlimited' && active.size - same >= limit) return 'limit';
    return same ? 'lane' : null;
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
        if (job.status !== 'queued') { q.splice(i, 1); continue; }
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
    return [...running[job.agent]].filter(r => r !== job && sameConversation(job, r));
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
