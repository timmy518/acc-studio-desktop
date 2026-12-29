'use strict';

const path = require('node:path');
const { timed, turns: turnTimes } = require('./service-timing');
const { T } = require('./i18n');
const { turnEnd } = require('./turn-end');

// At twice the target size, keep the most recent half. These maps have different timestamp fields.
function prune(map, stamp, keep = 500) {
  const keys = Object.keys(map);
  if (keys.length <= keep * 2) return;
  keys.sort((a, b) => String(stamp(map[a])).localeCompare(String(stamp(map[b]))));
  for (const key of keys.slice(0, keys.length - keep)) delete map[key];
}

function createTurnCompletion({
  userPrompts,
  accounts,
  command,
  sessions, skey, stripContext, markBranchSession, toolsHeadVer, linkSession, saveSessions,
  approvalsOf, approvalDecide, versions, AUTO_EXCLUDES, fileJournal, jobRoot,
  recordTurnFiles, recordTurnSteps, recordUsage, ctxFinish, turnCtx, tcToolOn,
  snapshotStore, saveSnapshots, flushPreNotes, broadcast, running, messenger, pump,
  maybeAutoReview, refresh, maybeAutoName, jobs, setTimer = setTimeout, releaseJob, onJobFault,
}) {
  // Keep the running slot and restart guard until the final file set is
  // available. A late CLI exit must not initiate a second completion.
  const finalizing = new WeakSet();
  const reported = new WeakSet();
  // Only signal a bad build for programming faults. Storage and transport
  // errors can occur under any generation, as can malformed persisted JSON.
  function isFault(error) {
    return error instanceof TypeError || error instanceof ReferenceError ||
      error instanceof RangeError || error?.code === 'ERR_ASSERTION';
  }

  function report(job, error) {
    console.error('Turn completion:', error?.message || error);
    if (!job || !onJobFault || reported.has(job) || !isFault(error)) return;
    reported.add(job);
    try { onJobFault(job, error); } catch (e) { console.error('Turn fault handler:', e); }
  }

  // Notifications and independent cleanup steps must not change the recorded outcome.
  function attempt(fn, job) {
    try { return fn(); } catch (e) { report(job, e); }
  }

  function closeApprovals(job, reason) {
    attempt(() => {
      for (const a of approvalsOf(job.id)) attempt(() => approvalDecide(a.id, false, false, reason), job);
    }, job);
  }

  const readChanges = id => versions.completionRecord?.(id) ?? versions.record(id);
  function rememberSession(job, ok) {
    const id = job.sessionId;
    if (!id) return;
    // Delegated work does not replace the folder's most recent conversation.
    if (job.kind !== 'delegate') {
      sessions.byFolder[skey(job.agent, job.cwd)] = { session_id: id, updated: job.finishedAt, cwd: job.cwd };
    }
    sessions.created[id] = job.finishedAt;
    if (!ok && job.kind !== 'delegate' && !job.studio) {
      // A turn with no answer may have no shared-log entry.
      const quiet = sessions.quiet || (sessions.quiet = {});
      if (!quiet[id]) {
        quiet[id] = {
          agent: job.agent, cwd: job.cwd || '', at: job.startedAt || job.finishedAt,
          request: stripContext(String(job.text || '')).trim().replace(/\s+/g, ' ').slice(0, 120),
        };
      }
      prune(quiet, row => row.at);
    }
    markBranchSession(job);
    if (ok && job.agentTools && !job.debateId) {
      const seen = sessions.toolsSeen || (sessions.toolsSeen = {});
      if (job.toolsHeadSent) {
        seen[id] = { v: toolsHeadVer(), n: 1, at: job.finishedAt };
      } else {
        const prev = seen[id] || (job.resumeId && seen[job.resumeId]);
        if (prev && prev.v === toolsHeadVer()) {
          seen[id] = { v: toolsHeadVer(), n: (prev.n || 1) + 1, at: job.finishedAt };
        }
      }
      prune(seen, row => (row && row.at) || '');
    }
    // The next turn picks up messages received since this one started.
    if (job.startedAt) {
      const starts = sessions.turnStart || (sessions.turnStart = {});
      starts[id] = job.startedAt;
      prune(starts, time => time);
    }
    linkSession(job);
    saveSessions();
  }

  const finishVersions = timed('turn.close', commitVersions);
  function commitVersions(job, ok, error, finalText, usage, prepared) {
    const result = () => ({
      ok, answer: finalText || job.text_out || '', error,
      model: job.modelSeen || usage?.model || job.model || null, usage: usage || null,
    });
    const cwdVersion = job.version;
    if (job.version) {
      try { versions.finish(job.version, job, result(), prepared); }
      catch (e) { report(job, e); job.versionError = e?.message || String(e); }
      if (job.versionError) {
        job.error = T('작업 버전 기록 불완전 · {0}{1}', job.versionError, job.error ? ' · ' + job.error : '');
        ok = false;
        job.ok = false;
      }
    }
    if (versions && job.watchedMeta) {
      const turnResult = result();
      const recorded = [];
      if (job.watchedBaselines?.length) {
        try {
          recorded.push(...versions.commitWatchedChanges(
            job.watchedBaselines, job, job.watchedMeta.config, job.watchedMeta.workflow, job.watchedMeta.prompt, turnResult, ...(prepared ? [prepared] : [])
          ));
        } catch (e) { console.error('등록 프로젝트 버전 기록 실패', e.message); }
      }
      if (process.env.WORK_DISABLE_TOUCHED !== '1' && (job.touchedBefore?.size || job.editedPaths?.length)) {
        try {
          recorded.push(...versions.commitTouchedEdits(
            job, job.watchedMeta.config, job.watchedMeta.workflow, job.watchedMeta.prompt, turnResult, AUTO_EXCLUDES
          ));
        } catch (e) { console.error('수정 파일 자동 버전 기록 실패', e.message); }
      }
      if (recorded.length) {
        job.watchedVersions = recorded;
        if (!job.version) job.version = recorded[0].version;
        attempt(() => broadcast('job.note', { jobId: job.id, note: T`턴별 변경 기록 · ${recorded.map(r => T`${r.projectName} (${r.changedFiles.length}개 파일)`).join(', ')}` }), job);
      }
    }
    attempt(() => versions?.watchEnd(job), job);
    if (job.fileJournal) {
      try {
        try {
          // A fallback version may belong to another folder. Its relative paths
          // cannot be resolved against this working folder's journal.
          if (cwdVersion) {
            const record = readChanges(cwdVersion);
            for (const change of record.final?.changes || []) {
              fileJournal.capture(job.fileJournal, change.file, 'finish');
            }
          }
        } finally {
          fileJournal.stop(job.fileJournal, job.sessionId || jobRoot(job));
        }
      } catch (e) {
        report(job, e);
        job.error = [job.error, T('파일 버전 종료 기록 실패 · {0}', e?.message || String(e))].filter(Boolean).join(' · ');
        ok = false;
        job.ok = false;
      }
    }
    return ok;
  }

  function finishContext(job, finalText, usage, record) {
    if (!turnCtx || !job.tc) return;
    try {
      if (tcToolOn(job) && job.sessionId) {
        const map = sessions.tcSessions || (sessions.tcSessions = {});
        map[job.sessionId] = job.finishedAt;
        prune(map, time => time, 1000);
        record(saveSessions);
      }
      turnCtx.finish(job, {
        ok: job.ok !== false, error: job.error || null, finalText: finalText || job.text_out || '',
        usage, ctxTokens: job.ctxTokens || 0, vcsId: job.version || null,
        files: (job.files || []).map(f => f && f.path).filter(Boolean), convRoot: jobRoot(job) || null,
      });
    } catch (e) { job.tc = null; report(job, e); }
  }

  function updateSnapshot(job) {
    if (!job.snapshot || !job.snapshot.id) return;
    const s = snapshotStore.list().find(x => x.id === job.snapshot.id);
    if (!s) return;
    s.sessionId = job.sessionId || s.sessionId || null;
    s.root = job.root || s.root || job.sessionId || null;
    saveSnapshots();
  }

  function completedVersions(job) {
    const done = Array.isArray(job.watchedVersions) ? [...job.watchedVersions] : [];
    if (versions && job.version && !done.some(v => v.version === job.version)) {
      try {
        const rec = readChanges(job.version);
        const changedFiles = (rec.final?.changes || []).map(c => c.file);
        if (changedFiles.length) {
          const reg = versions.getRegisteredProject(rec.project);
          done.unshift({
            version: job.version, project: rec.project,
            projectName: reg?.name || path.basename(rec.folder || '') || rec.project, folder: rec.folder, changedFiles,
          });
        }
      } catch {}
    }
    return done;
  }

  function finalizeTurn(job, result) {
    const work = attempt(() => versions?.prepareTurnSnapshots?.(job, 'finish'), job);
    if (!work) return publishTurn(job, result);
    return Promise.resolve(work).then(prepared => publishTurn(job, result, prepared), e => {
      report(job, e);
      return publishTurn(job, result);
    });
  }

  function publishTurn(job, { ok, error, finalText, usage, wasQueued, publishMessages, waitsClosed }, prepared) {
    job.status = 'done';
    job.ok = ok;
    job.error = error || null;
    job.finishedAt = new Date().toISOString();
    const answer = finalText || job.text_out || '';

    // Keep the original failure/stop reason and let later writers see each failed save.
    function record(fn, message) {
      try { return fn(); }
      catch (e) {
        job.ok = false;
        const detail = isFault(e) ? T('서버 내부 오류: {0}', e.name) : T('저장 실패: {0}', e?.message || String(e));
        job.error = [job.error, message || detail].filter(Boolean).join(' · ');
        job.end = turnEnd(job, false, wasQueued);
        report(job, e);
      }
    }

    try {
      if (!waitsClosed) attempt(() => userPrompts?.cancel(job), job);
      if (publishMessages) record(publishMessages);
      const mergedUsage = usage;
      if (job.worker) job.workerAnswer = answer;
      if (job.command) {
        const incomplete = job.ok && record(() => command.checkCompletion(job));
        if (incomplete) { job.ok = false; job.error = incomplete; }
        attempt(() => command.stopChildren(job), job);
      }
      record(() => accounts?.finish(job, finalText || job.text_out),
        T('계정 대화 기록을 저장하지 못했습니다. 저장 공간과 연결을 확인하세요.'));
      record(() => rememberSession(job, job.ok));
      if (!waitsClosed) {
        waitsClosed = true;
        closeApprovals(job, T('작업이 끝났습니다'));
      }

      record(() => finishVersions(job, job.ok, job.error, finalText, mergedUsage, prepared));
      job.end = turnEnd(job, job.ok, wasQueued);
      record(() => recordTurnFiles(job));
      record(() => recordTurnSteps(job));
      record(() => recordUsage(job, mergedUsage));
      record(() => ctxFinish(job, mergedUsage));
      finishContext(job, finalText, mergedUsage, record);
      record(() => updateSnapshot(job));

      const doneVersions = completedVersions(job);
      if (job.preNotes) attempt(() => flushPreNotes(job), job);
      turnTimes.published(job);
      attempt(() => broadcast('job.done', {
        jobId: job.id, agent: job.agent, ok: job.ok, end: job.end, error: job.error,
        sessionId: job.sessionId || null, root: job.root || null, forkedFrom: job.fork ? job.resumeId : null,
        finalText: answer, usage: mergedUsage || null, finishedAt: job.finishedAt,
        files: job.files || [], cwd: job.cwd, version: job.version || null, versions: doneVersions,
        snapshot: job.snapshot ? {
          id: job.snapshot.id || null, commit: job.snapshot.commit || null, skipped: job.snapshot.skipped || null,
        } : null,
      }), job);
    } catch (e) {
      job.ok = false;
      job.end = 'error';
      job.error ||= T('서버 내부 오류: {0}', e?.message || String(e));
      report(job, e);
    } finally {
      if (!waitsClosed) closeApprovals(job, T('작업이 끝났습니다'));
      attempt(() => {
        const active = running[job.agent];
        if (active.has(job)) active.delete(job);
      }, job);
      attempt(() => releaseJob?.(job));
      attempt(() => messenger.jobEnded(job, answer));
      attempt(pump);
    }
    if (!job.worker) attempt(() => maybeAutoReview(job));
    if (job.onDone) attempt(() => job.onDone(job, answer));
    // Give the hooks time to write the turn before choosing a name.
    if (!job.worker) setTimer(() => { refresh(); maybeAutoName(job).catch(() => {}); }, 4000);
    setTimer(() => jobs.delete(job.id), 10 * 60 * 1000);
  }

  function finishJob(job, { ok, error, finalText, usage } = {}, publishMessages) {
    // Both a result event and a process exit may arrive for this job.
    if (job.status === 'done' || finalizing.has(job)) return;
    finalizing.add(job);
    attempt(() => turnTimes.finish(job), job);
    if (job.claudeHoldTimer) {
      clearTimeout(job.claudeHoldTimer);
      job.claudeHoldTimer = null;
    }
    const wasQueued = job.status === 'queued' || job.status === 'new';
    return finalizeTurn(job, { ok, error, finalText, usage, wasQueued, publishMessages });
  }

  return { finishJob };
}

module.exports = { createTurnCompletion };
