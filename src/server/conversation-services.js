'use strict';

const path = require('node:path');
const { createConversations, readHead } = require('./conversations');
const { timed, record } = require('./service-timing');

function openConversationServices({
  getSessions, getRunning, cache, STATE_DIR, USAGE_FILE, CODEX_SESSIONS, num, broadcast, kstDay,
  AGENTS, profileFolders, CLAUDE_PROJECTS, CODEX_INDEX, importHome, LOG, HELPER_FALLBACK, INTERNAL_DIR,
  norm, refresh, isDeleted, rootOf, claudeAppLinks, claudeModelName, convNameCache,
}) {
  // Conversation discovery shares the existing child-session indexes with usage and file views.
  const { ChildSessions, readWorkPage, tokenTotals: codexChildTotals } = require('./codex-child-sessions');
  const codexChildren = new ChildSessions();
  const claudeSubs = require('./claude-subagents');
  const claudeSubFiles = new claudeSubs.ClaudeSubagentFiles(CLAUDE_PROJECTS, { extra: () => profileFolders('claude').map(p => path.join(p, 'projects')) });
  const { createUsageLog, createChildUsageLog } = require('./usage-log');
  const { getUsageLog, recordUsage: appendUsage, codexModelOf } = createUsageLog({
    STATE_DIR, USAGE_FILE, CODEX_SESSIONS, readHead, num, broadcast,
  });
  const { capture: captureChildUsage, getChildUsage } = createChildUsageLog({
    STATE_DIR, getUsageLog, codexChildren, codexChildTotals, kstDay,
  });
  const discovery = createConversations({
    getSessions, getEntries: () => cache.entries,
    getRunning, getUsageLog, captureChildUsage,
    AGENTS, profileFolders, CLAUDE_PROJECTS, CODEX_SESSIONS, CODEX_INDEX,
    AGY_BRAIN: path.join(importHome, '.gemini', 'antigravity-cli', 'brain'),
    LOG, HELPER_FALLBACK, INTERNAL_DIR, norm, refresh, isDeleted, rootOf,
    claudeAppLinks, claudeModelName, codexChildren, claudeSubFiles, convNameCache,
  });

  // Coalesce first-window requests without caching the visible list itself.
  const before = performance.now();
  let warming = discovery.preload(importHome, claudeAppLinks).catch(() => false).finally(() => {
    warming = null;
    record('discovery.headers', performance.now() - before, true);
  });

  // Capture a finished Codex run even if its last window has closed. Share
  // discovery with the conversation list and coalesce simultaneous finishes.
  const refreshCodexChildren = timed('discovery.children', discovery.refreshCodexChildren);
  let childScanQueued = false;
  function queueChildScan() {
    if (childScanQueued) return;
    childScanQueued = true;
    setImmediate(async () => {
      if (warming) await warming;
      childScanQueued = false;
      refreshCodexChildren();
    });
  }
  if (getUsageLog().some(r => r.agent === 'codex' && r.session_id)) queueChildScan();
  function recordUsage(job, u) {
    appendUsage(job, u);
    if (u && job.agent === 'codex' && job.sessionId) queueChildScan();
  }
  return {
    claudeSubs, claudeSubFiles, getUsageLog, recordUsage, codexModelOf, getChildUsage, codexChildren, readWorkPage,
    conversationList: Object.assign(timed('discovery.list', discovery.conversationList), {
      sidebarState: discovery.conversationList.sidebarState,
      warming: () => warming,
    }),
    findConversation: timed('discovery.lookup', discovery.findConversation),
  };
}

module.exports = { openConversationServices };
