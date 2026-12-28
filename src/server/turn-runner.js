'use strict';

const { turns: turnTimes } = require('./service-timing');

const crypto = require('node:crypto');
const { needsCatalog, effortNames } = require('./model-choices');
const { T } = require('./i18n');

// A note can arrive before the page knows the request and model. The completion
// path also flushes these notes if setup ends before job.start.
function createTurnNotes(broadcast) {
  function preStartNote(job, note) {
    if (job.startSent) broadcast('job.note', { jobId: job.id, note });
    else (job.preNotes ||= []).push(note);
  }

  function flushPreNotes(job) {
    job.startSent = true;
    const notes = job.preNotes;
    job.preNotes = null;
    if (notes) for (const note of notes) broadcast('job.note', { jobId: job.id, note });
  }

  return { preStartNote, flushPreNotes };
}

const { promptSource } = require('./prompts');

function startEvent(job) {
  return {
    promptSource: job.promptSource,
    jobId: job.id, agent: job.agent, group: job.sendGroup || null, cwd: job.cwd, mode: job.mode,
    model: job.model || '', effort: job.effort || '', resumeId: job.resumeId, fork: !!job.fork,
    root: job.root || null, cross: !!job.crossFrom, instr: !!job.instr, review: !!job.review,
    ultracode: !!job.ultracode, forkFrom: job.forkFrom || null, relayFrom: job.relayFrom || null,
    relayBy: job.relayBy || null, role: job.roleName || '', team: job.teamRun || null,
    ...(job.command && { command: job.command }), ...(job.worker && { worker: job.worker }),
    delegateFrom: job.delegateFromAgent || null, text: job.text, startedAt: job.startedAt,
  };
}

function createTurnRunner({
  accounts,
  command,
  running, broadcast, finishJob, flushPreNotes, sessions,
  setup: { refreshCodexModels, applyDefaults, resolveProject, effortModel, maybeStartFresh, prepareCross },
  records: { versions, shouldVersion, beginTurnRecords, prepareRecording, snapshotsOn, takeSnapshot },
  buildCommand, composePrompt, shouldUseWorker, runRemoteTurn, codexRunner, startCliProcess,
  antigravity: { agyCreditsOn, AGY_CREDITS_MSG, startAgyAcp, AGY_PRINT },
}) {
  async function launch(job, bin, args, prompt) {
    if (shouldUseWorker(job, bin)) {
      if (job.account && (job.account.id !== 'auto' || job.verifyAccount))
        return finishJob(job, { ok: false, error: T('이 계정을 사용할 수 없습니다. AI 계정 관리에서 로그인과 실행 PC를 확인하세요.') });
      return runRemoteTurn(job, prompt);
    }
    if (job.agent === 'codex' && codexRunner && sessions.settings.codexRunner !== 'exec') {
      job.runner = 'app-server';
      return codexRunner.run(job, prompt);
    }
    if (job.agent === 'antigravity') {
      if (job.verifyAccount) {
        try { await job.verifyAccount(); }
        catch (e) { return finishJob(job, { ok: false, error: e.message }); }
        if (job.status === 'done') return;
        if (job.stopped) return finishJob(job, { ok: false, error: T('사용자가 중단') });
      }
      if (agyCreditsOn() && process.env.AGY_ALLOW_CREDITS !== '1') {
        return finishJob(job, { ok: false, error: T(AGY_CREDITS_MSG) });
      }
      if (!job.agyPrint) return startAgyAcp(job, prompt);
      if (!AGY_PRINT) {
        broadcast('job.note', { jobId: job.id, note: T('agy 설정에 미리 허용해 둔 규칙이 있어, 이 읽기만·계획만 턴은 인쇄 모드로 실행합니다(쓰기와 명령은 거부 규칙으로 막고, 승인 카드와 창 도구는 없습니다).') });
      }
    }
    return startCliProcess(job, bin, args, prompt);
  }

  async function startJob(job) {
    turnTimes.start(job);
    // Reserve the queue slot before the first await, including on a cold catalog.
    job.promptSource = promptSource(job);
    running[job.agent].add(job);
    job.startedAt = new Date().toISOString();
    job.status = 'running';
    // Also close the queue race on upgrade: an old relay or free-standing
    // delegation cannot start later when a slot becomes available.
    if (job.promptSource.kind === 'peer' ||
        (job.promptSource.kind === 'delegate' && !job.worker && job.delegateFromAgent !== 'gemini')) {
      return finishJob(job, { ok: false, error: T('지휘 모드에서만 작업을 맡길 수 있습니다.') });
    }
    try { accounts?.start(job); } catch (e) { return finishJob(job, { ok: false, error: e.message }); }
    if (job.command || job.worker || job.agent === 'codex') {
      if (job.command || job.worker) await command.refreshModels(!!job.queuedWhy, job.worker?.agent);
      else await refreshCodexModels();
      if (job.status === 'done') return;
      if (job.stopped) return finishJob(job, { ok: false, error: T('사용자가 중단') });
    }

    if (!job.worker && !job.commandChoice) applyDefaults(job);
    resolveProject(job);
    if (versions) {
      try { job.studio = versions.studio.runtime.prepare(job); }
      catch (e) { return finishJob(job, { ok: false, error: e.message }); }
    }
    // A checkout can override both model and effort. Validate the final choice.
    if (!job.command && !job.worker && needsCatalog(job.effort)) {
      const model = effortModel(job.agent, job.model);
      if (!effortNames(model?.levels).includes(job.effort)) {
        return finishJob(job, { ok: false, error: job.effort === 'persistent' ?
          T('선택한 모델은 persistent 강도를 지원하지 않습니다.') : T('선택한 모델은 이 추론 강도를 지원하지 않습니다.') });
      }
      if (!job.model) job.model = model.slug;
    }
    if (versions && !job.studio && !job.command && !job.worker && !job.branchKey && shouldVersion(job.cwd)) {
      job.branchKey = crypto.randomBytes(24).toString('hex');
    }

    // A session rollover or a cross-model handoff may change which tools the command needs.
    maybeStartFresh(job);
    prepareCross(job);
    const { bin, args } = buildCommand(job);
    if (job.worker || job.command) {
      try {
        if (shouldUseWorker(job, bin)) throw Error(T('지휘 모드는 이 PC에서 실행할 수 있는 CLI가 필요합니다.'));
        command.prepare(job);
      } catch (e) { return finishJob(job, { ok: false, error: e.message }); }
    }
    const bodyPrompt = composePrompt(job);
    const probe = prepareRecording?.(bin);
    if (probe) await probe;
    if (job.status === 'done') return;
    if (job.stopped) return finishJob(job, { ok: false, error: T('사용자가 중단') });
    const scans = versions?.prepareTurnSnapshots?.(job, 'start', shouldVersion);
    const prepared = scans && await scans;
    if (job.status === 'done') return;
    if (job.stopped) return finishJob(job, { ok: false, error: job.preempted ? T('새 요청으로 전환되어 중단') : T('사용자가 중단') });
    const { prompt, error } = beginTurnRecords(job, bin, bodyPrompt, prepared);
    if (error) return finishJob(job, { ok: false, error });
    broadcast('job.start', startEvent(job));
    flushPreNotes(job);

    const useLegacyGitSnap = snapshotsOn();
    if (!job.studio && useLegacyGitSnap && (!job.debateId || job.debateTools === 'work') &&
        job.mode !== 'readonly' && job.mode !== 'plan') {
      try {
        const s = await takeSnapshot(job.cwd, {
          kind: 'turn', jobId: job.id, agent: job.agent, text: String(job.text).slice(0, 120),
          root: job.root || null, sessionId: job.resumeId || null,
        });
        job.snapshot = s;
        broadcast('job.note', {
          jobId: job.id,
          note: s.skipped
            ? T('스냅샷 없음: {0}', s.skipped)
            : T`턴 전 스냅샷 저장 ${s.commit.slice(0, 7)}${s.same ? T(' (직전 스냅샷과 같은 내용)') : ''}`
        });
      } catch { /* A missing snapshot must not prevent the turn from running. */ }
      if (job.stopped) {
        return finishJob(job, { ok: false, error: job.preempted ? T('새 요청으로 전환되어 중단') : T('사용자가 중단') });
      }
    }
    turnTimes.dispatch(job);
    return launch(job, bin, args, prompt);
  }

  return { startJob };
}

module.exports = { createTurnNotes, createTurnRunner };
