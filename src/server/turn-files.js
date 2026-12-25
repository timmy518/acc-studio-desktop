'use strict';

const fs = require('fs');

// Track tool edits on the job and store each finished turn's file list.
function createTurnFiles({ TURN_FILES, AUTO_EXCLUDES, versions, fileJournal, versionEvent }) {
  function captureTouchedBefore(job, file) {
    if (versions && process.env.WORK_DISABLE_TOUCHED !== '1' && job && file) {
      try { versions.captureBeforeEdit(job, file, AUTO_EXCLUDES); } catch {}
    }
  }

  const fileKey = file => String(file).replace(/\\/g, '/').toLowerCase();
  const confirmedPath = (job, key) => job.editedPaths?.some(p => fileKey(p) === key);
  function discardUnconfirmed(job, file) {
    if (!job.files) return;
    const key = fileKey(file);
    if (confirmedPath(job, key)) return;
    for (const other of job.pendingFileEdits.values()) if (fileKey(other) === key) return;
    job.files = job.files.filter(f => fileKey(f.path) !== key);
  }

  function rememberToolFile(job, toolId, file) {
    captureTouchedBefore(job, file);
    // A displayed tool start also needs a result when all version stores are off.
    const listed = job.files?.some(f => fileKey(f.path) === fileKey(file));
    if ((listed || job.version || job.fileJournal || job.watchedBaselines?.length || job.touchedBefore?.size) && toolId && file) {
      const pending = (job.pendingFileEdits ||= new Map());
      const previous = pending.get(toolId);
      if (!previous) fileJournal?.capture(job.fileJournal, file, 'before');
      pending.set(toolId, file);
      if (previous) discardUnconfirmed(job, previous);
    }
  }

  function finishToolFile(job, toolId, ok) {
    const file = job.pendingFileEdits?.get(toolId);
    if (!file) return;
    job.pendingFileEdits.delete(toolId);
    if (!ok) discardUnconfirmed(job, file);
    fileJournal?.capture(job.fileJournal, file, ok ? 'tool' : 'finish');
    if (ok) {
      (job.editedPaths ||= []).push(file);
      versionEvent(job, 'file.edited', { path: file });
      try { versions?.watchClaim(job, file); } catch {}
    }
  }

  function addFile(job, file, kind, confirmed = false) {
    if (!file) return;
    if (confirmed) {
      fileJournal?.capture(job.fileJournal, file, 'tool');
      (job.editedPaths ||= []).push(file);
      versionEvent(job, 'file.edited', { path: file });
      try { versions?.watchClaim(job, file); } catch {}
    }
    const p = String(file).replace(/\\/g, '/');
    job.files = job.files || [];
    const prev = job.files.find(f => f.path.toLowerCase() === p.toLowerCase());
    if (prev) {
      if (kind === 'delete') prev.kind = 'delete';
      return;
    }
    job.files.push({ path: p, kind: kind || 'edit' });
  }

  function recordTurnFiles(job) {
    if (!job.files || !job.files.length) return;
    // A cancelled turn may end without a tool_result.
    const pending = new Set(Array.from(job.pendingFileEdits?.values() || [], fileKey));
    const files = job.files.filter(f => !pending.has(fileKey(f.path)) || confirmedPath(job, fileKey(f.path)));
    job.files = files;
    if (!files.length) return;
    try {
      fs.appendFileSync(TURN_FILES, JSON.stringify({
        ts: job.finishedAt, jobId: job.id, agent: job.agent,
        session_id: job.sessionId || null, root: job.root || null, cwd: job.cwd, files,
      }) + '\n');
    } catch (e) { /* ignore */ }
  }

  function turnFilesFor(sessionIds) {
    try {
      return fs.readFileSync(TURN_FILES, 'utf8').split('\n').filter(Boolean)
        .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
        .filter(r => r && sessionIds.has(r.session_id));
    } catch (e) { return []; }
  }

  return { captureTouchedBefore, rememberToolFile, finishToolFile, addFile, recordTurnFiles, turnFilesFor };
}

module.exports = { createTurnFiles };
