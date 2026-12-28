'use strict';

// Track input tokens per session to detect sudden compaction drops across ALL 3 CLIs (including Antigravity!)
function observeUsage(index, { projectId, convRoot, sessionId, agent, usage }) {
  if (!sessionId || !usage) return null;
  const totalIn = (Number(usage.input) || 0) + (Number(usage.cached) || 0) + (Number(usage.cache_write) || 0);
  if (totalIn <= 0) return null;
  const key = `${agent}:${sessionId}`;
  const prev = index._statement('SELECT last_input_tokens, project_id, conv_root FROM context_token_track WHERE session_key=?').get(key);
  let detected = null;
  if (prev && prev.last_input_tokens >= 30000 && totalIn < prev.last_input_tokens * 0.55) {
    detected = index.markCompaction({
      projectId: projectId || prev.project_id || '__global__',
      convRoot: convRoot || prev.conv_root || null,
      sessionId,
      agent,
      reason: 'token_drop',
      lastInputTokens: prev.last_input_tokens,
      newInputTokens: totalIn
    });
  }
  index._statement(`
    INSERT INTO context_token_track(session_key, project_id, conv_root, last_input_tokens, turns, updated_at)
    VALUES(?,?,?,?,1,?)
    ON CONFLICT(session_key) DO UPDATE SET
      project_id=COALESCE(excluded.project_id, project_id),
      conv_root=COALESCE(excluded.conv_root, conv_root),
      last_input_tokens=excluded.last_input_tokens,
      turns=turns+1,
      updated_at=excluded.updated_at
  `).run(key, projectId || null, convRoot || null, totalIn, new Date().toISOString());
  return detected;
}

function markCompaction(index, { projectId, convRoot = null, sessionId = null, agent = null, reason = 'manual', lastInputTokens = null, newInputTokens = null }) {
  const info = index._statement(`
    INSERT INTO context_compactions(project_id, conv_root, session_id, agent, detected_at, reason, last_input_tokens, new_input_tokens, recovered_turn_run, injected_at)
    VALUES(?,?,?,?,?,?,?,?,NULL,NULL)
  `).run(projectId || '__global__', convRoot || null, sessionId || null, agent || null, new Date().toISOString(), reason, lastInputTokens, newInputTokens);
  return { id: Number(info.lastInsertRowid), reason, projectId, convRoot, sessionId };
}

function pendingCompaction(index, { projectId, convRoot = null, sessionId = null }) {
  return index._statement(`
    SELECT * FROM context_compactions
    WHERE recovered_turn_run IS NULL AND project_id = ?
      AND (session_id = ? OR (session_id IS NULL AND (conv_root = ? OR conv_root IS NULL)))
    ORDER BY id DESC LIMIT 1
  `).get(projectId, sessionId, convRoot) || null;
}

// Build concise, lossless-pointer recovery index when compaction was detected (or explicitly requested).
// Enforces a strict character/token budget (`maxChars`) and prioritizes active files + pinned rules to prevent compaction loops.
function buildRecoveryPrompt(index, { projectId, convRoot = null, sessionId = null, taskId = null, tipRevId = null, files = [], maxChars = 4000, runId = null, force = false, toolHint = 'context_index' }) {
  const pending = force ? { id: null, reason: 'manual' } : index.pendingCompaction({ projectId, convRoot, sessionId });
  if (!pending) return null;

  const requested = Number(maxChars);
  const budget = Math.min(16000, Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 4000));
  const lineage = tipRevId && projectId ? index._branchLineage(projectId, tipRevId, taskId) : null;
  const decisions = index._activeDecisions({ projectId, convRoot, taskId, tipRevId, files, limit: 20 }, lineage);
  const recentIndex = index._search({
    projectId, convRoot, taskId, tipRevId, preferredFiles: files, limit: 20,
    scope: tipRevId ? 'branch' : (convRoot ? 'conversation' : 'project')
  }, lineage, true);
  if (!decisions.length && !recentIndex.length) {
    if (pending.id && runId) {
      index._statement('UPDATE context_compactions SET recovered_turn_run=?, injected_at=? WHERE id=?').run(runId, new Date().toISOString(), pending.id);
    }
    return null;
  }

  const scopeNote = tipRevId ? ' · 분기 ' + String(tipRevId).slice(0, 8) : '';
  const header = '[압축(컴팩션) 컨텍스트 복구 인덱스' + scopeNote + ']';
  const footer = toolHint === 'work_version'
    ? '원문 조회: work_version의 get-context 또는 search-context.'
    : '원문 조회: context_index의 get 또는 search.';
  const lines = [];
  let remaining = budget - header.length - footer.length - 1;
  let includedDecisions = 0;
  let includedIndex = 0;
  let truncated = false;
  const append = (prefix, detail) => {
    if (remaining <= prefix.length + 1) { truncated = true; return false; }
    const available = remaining - prefix.length - 1;
    const line = prefix + (detail.length <= available ? detail : detail.slice(0, available - 1) + '…');
    if (detail.length > available) truncated = true;
    lines.push(line);
    remaining -= line.length + 1;
    return true;
  };
  const seen = new Set();
  for (const d of decisions) {
    const prefix = '- ' + (d.pinned ? '📌 ' : '') + (d.fileMatch ? '★ ' : '') + d.entry_uid + ' ';
    if (!append(prefix, String(d.reason || d.summary || '').slice(0, 220))) break;
    seen.add(d.entry_uid);
    includedDecisions++;
  }
  for (const item of recentIndex) {
    if (seen.has(item.entry_uid)) continue;
    if (!append('- ' + item.entry_uid + ' ', String(item.summary || '').slice(0, 160))) break;
    includedIndex++;
  }
  const fullText = [header, ...lines, footer].join('\n').slice(0, budget);

  if (pending.id && runId) {
    index._statement('UPDATE context_compactions SET recovered_turn_run=?, injected_at=? WHERE id=?').run(runId, new Date().toISOString(), pending.id);
  }

  return {
    compactionId: pending.id,
    reason: pending.reason,
    decisionsCount: includedDecisions,
    indexedCount: includedIndex,
    truncated,
    charCount: fullText.length,
    maxChars: budget,
    text: fullText
  };
}

module.exports = { observeUsage, markCompaction, pendingCompaction, buildRecoveryPrompt };
