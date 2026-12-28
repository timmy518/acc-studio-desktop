'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { T } = require('./i18n');

const TIMEOUT_MS = 600000;

function createRemoteTurn({
  cluster, remoteTaskJobs, versions, fileJournal, NAME, PORT, LOG,
  jobRoot, rootOf, membersOf, transcriptOf, byLang, CONTEXT_END, refresh, broadcast, finishJob,
  findBin = bin => require('../studio/ops/studio-bins').findBin(bin),
  gitDir = (studio, project) => require('../studio/vcs/studio-git').dir(studio, project),
  materialize = (...args) => require('../studio/core/studio-tree').materialize(...args),
}) {
  function shouldUseWorker(job, bin) {
    if (process.env.CLUSTER_ROLE !== 'nas-coordinator') return false;
    const local = findBin(bin) || (path.isAbsolute(bin) && fs.existsSync(bin));
    return !local || !!job.preferCluster;
  }

  function withHistory(job, prompt) {
    if ((!job.resumeId && !job.root) || job.crossFrom) return prompt;
    try {
      refresh();
      const histRoot = job.root || rootOf(job.resumeId);
      const tr = transcriptOf(membersOf(histRoot));
      if (tr.text) {
        return `${byLang(`[이전 대화 기록 — 이 대화(${histRoot})의 최근 흐름]`, `[Earlier record — the latest exchanges of this conversation (${histRoot})]`)}\n${tr.text}\n${CONTEXT_END}\n${prompt}`;
      }
    } catch { /* The current request can run even if the history is unavailable. */ }
    return prompt;
  }

  function receiveBranch(job, pushedBranch) {
    try {
      const s = versions.studio;
      s.v.tx(() => s.git.inbox(s.task(job.studio.p, job.studio.task), pushedBranch));
      const updatedTree = s.rev(job.studio.p, s.task(job.studio.p, job.studio.task).tip).tree.files;
      materialize(versions, updatedTree, job.cwd);
    } catch (e) {
      broadcast('job.note', { jobId: job.id, note: T('⚠ 원격 워커 변경 반영 중 경고: {0}', e.message) });
    }
  }

  // The coordinator has no local CLI hook to append these two messages.
  function appendMessages(job, done, answer, workerTag) {
    try {
      const projName = path.basename(job.cwd || '') || 'default';
      const hostTag = done.assignedHost || done.assignedTo || os.hostname();
      const userRec = {
        ts: job.startedAt || new Date().toISOString(),
        agent: job.agent,
        role: 'user', promptSource: job.promptSource,
        session_id: job.sessionId,
        cwd: job.cwd,
        project: projName,
        host: hostTag,
        summary: String(job.text || '').slice(0, 12000)
      };
      const asstRec = {
        ts: new Date().toISOString(),
        agent: job.agent,
        role: 'assistant',
        session_id: job.sessionId,
        cwd: job.cwd,
        project: projName,
        host: hostTag,
        model: job.modelSeen || job.model || workerTag,
        summary: answer.slice(0, 24000)
      };
      fs.mkdirSync(path.dirname(LOG), { recursive: true });
      fs.appendFileSync(LOG, JSON.stringify(userRec) + '\n' + (answer ? JSON.stringify(asstRec) + '\n' : ''), 'utf8');
      refresh();
    } catch {}
  }

  function complete(job, done) {
    const term = job.remoteTerminal || null;
    const streamedText = String(job.text_out || '');
    const answer = String((term && term.finalText) || streamedText || done.result?.answer || done.result?.stdout || '');
    const ok = done.status === 'done' && (!term || term.ok !== false);
    const err = !ok ? ((term && term.error) || done.error || T('원격 워커 실행 실패')) : null;
    const workerTag = 'worker:' + (done.assignedHost || done.assignedTo || 'remote');
    job.text_out = answer;
    if (!job.modelSeen) job.modelSeen = workerTag;
    if (!streamedText && answer) broadcast('job.text', { jobId: job.id, text: answer });
    // Publish the transcript and its steps in the same event-loop turn.
    // A final snapshot may still be running on the coordinator.
    const publishMessages = ok ? () => appendMessages(job, done, answer, workerTag) : null;
    return finishJob(job, {
      ok,
      finalText: answer,
      error: err,
      usage: term ? term.usage : null
    }, publishMessages);
  }

  async function runRemoteTurn(job, prompt) {
    if (job.fileJournal) fileJournal.gap(job.fileJournal, '', '원격 워커 디스크의 개별 쓰기는 확인할 수 없음');
    const eligible = cluster.onlineWorkers().filter(w => w.agents.includes(job.agent));
    if (!eligible.length) {
      return finishJob(job, { ok: false, error: T`현재 '${job.agent}' 모델을 실행할 온라인 PC 워커가 연결되어 있지 않습니다. PC에서 워커(npm run worker 또는 node bin/worker.js)를 실행하면 NAS와 자동 연결됩니다.` });
    }
    try {
      // Keep one session on the coordinator even if later turns go to another PC.
      if (!job.sessionId) job.sessionId = job.resumeId || crypto.randomUUID();
      broadcast('job.session', { jobId: job.id, agent: job.agent, sessionId: job.sessionId, root: jobRoot(job) || job.sessionId });
      const workerPrompt = withHistory(job, prompt);

      const readOnly = job.mode === 'readonly' || job.mode === 'plan';
      let repoUrl = null, branch = null, pushBranch = null;
      if (job.studio && versions) {
        const s = versions.studio;
        for (let tries = 0; tries < 40 && s.git.busy.has(job.studio.p); tries++) await new Promise(r => setTimeout(r, 100));
        await s.git.publish(job.studio.p, false);
        const advBase = (process.env.CLUSTER_ADVERTISE_URL || ('http://127.0.0.1:' + PORT)).replace(/\/+$/, '');
        repoUrl = advBase + '/work-git/' + path.basename(gitDir(s, job.studio.p));
        branch = 'tasks/' + job.studio.task;
        if (!readOnly) pushBranch = 'turn-' + String(job.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      }
      broadcast('job.note', { jobId: job.id, note: T`NAS 코디네이터 → 원격 PC 워커로 ${NAME[job.agent] || job.agent} 실행 위임 중…` });
      const ct = cluster.enqueueTask({
        kind: 'agent',
        label: 'chat:' + job.agent,
        projectId: job.studio?.p || (versions ? (versions.manifest(job.cwd)?.project_id || null) : null),
        repoUrl,
        requireAgent: job.agent,
        payload: {
          agent: job.agent, prompt: workerPrompt, mode: job.mode, model: job.model || '',
          effort: job.effort || '', nasCwd: job.cwd, stream: true, branch, pushBranch, timeoutMs: TIMEOUT_MS,
        },
      });
      // The streaming and approval routes need the job only while the task is outstanding.
      remoteTaskJobs.set(ct.taskId, job);
      let done;
      try {
        done = await cluster.waitTask(ct.taskId, TIMEOUT_MS);
      } finally {
        remoteTaskJobs.delete(ct.taskId);
      }
      if (done.status === 'done' && done.result?.pushedBranch != null) {
        // The worker returns the short name. Studio prefixes refs/heads/inbox/ itself.
        if (!pushBranch || done.result.pushedBranch !== pushBranch) throw Error('Unexpected worker branch');
        receiveBranch(job, pushBranch);
      }
      return complete(job, done);
    } catch (e) {
      return finishJob(job, { ok: false, error: T('원격 워커 위임 실패: {0}', e.message) });
    }
  }

  return { shouldUseWorker, runRemoteTurn };
}

module.exports = { createRemoteTurn };
