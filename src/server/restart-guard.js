'use strict';

const path = require('node:path');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const vm = require('node:vm');

// After the entry point, check the extracted modules in this order. The first failure is shown in the window.
const CHECKED_MODULES = Object.freeze([
  'prompts.js', 'usage.js', 'usage-rates.js', 'claude-limits.js', 'claude-cli.js',
  'codex-limits.js', 'agy-cli.js', 'subscription-limits.js', 'context-monitor.js',
  'approvals.js', 'user-prompts.js', 'job-queue.js', 'agent-command.js', 'window-settings.js',
  'conversation-purge.js', 'server-listeners.js', 'snapshot-git.js', 'file-scope.js',
  'work-stores.js', 'codex-adapter.js', 'cli-runtime.js', 'session-state.js', 'resource-budget.js',
  'turn-runner.js', 'cli-process.js', 'turn-recording.js', 'remote-turn.js',
  'turn-completion.js', 'usage-log.js', 'page-assets.js', 'window-http.js',
  'conversation-routes.js', 'project-routes.js', 'collaboration-routes.js', 'job-routes.js',
  'agent-routes.js', 'command-workers.js', 'window-status.js', 'history-routes.js', 'version-routes.js',
  'cluster-routes.js', 'cli-events.js', 'agy-acp.js', 'project-records.js',
  'conversation-messaging.js', 'window-access.js', 'snapshots.js', 'conversations.js',
  'schedules.js', 'turn-steps.js', 'debates.js', 'teams.js',
  'shared-log.js', 'turn-files.js', 'conversation-helpers.js', 'conversation-batches.js',
  'context-continuation.js', 'turn-search.js', 'auto-review.js', 'model-catalog.js', 'codex-models.js',
  'open-session.js', 'work-branch.js', 'restart-guard.js', 'model-choices.js',
  'server-generation.js', 'generation-router.js', 'window-events.js', 'generation-probe.js', 'window-generations.js',
  'server-timers.js', 'host-image.js', 'live-reload.js',
  'browser-pane.js', 'chrome-tab.js', 'chrome-channel.js', 'chrome-extension-zip.js', 'gemini-web.js', 'gemini-tools.js',
  'cli-profiles.js', 'cli-auth.js', 'ai-accounts.js',
  'agent-messages.js',
  'agent-settings.js',
  'chat-page.js',
  'claude-inbox.js',
  'claude-subagents.js',
  'cli-command.js',
  'codex-appserver.js',
  'codex-child-sessions.js',
  'context-usage.js',
  'conversation-delete.js',
  'conversation-services.js',
  'file-view.js',
  'i18n.js',
  'journal-signal.js',
  'kill-tree.js',
  'launch-guard.js',
  'login-limit.js',
  'pane-streams.js',
  'request-trust.js',
  'service-timing.js',
  'terminals.js',
  'token-files.js',
  'turn-end.js',
  'turn-step-store.js',
  'version-assets.js',
]);

const CHECKED_EXTERNAL = Object.freeze([
  'src/studio/ops/turn-search.js',
  'src/versions/file-journal.js',
  'src/versions/history-reader.js',
  'src/versions/history-worker.js',
  'src/versions/record-scope.js',
  'src/versions/snapshot-service.js',
  'src/versions/snapshot-tree.js',
  'src/versions/snapshot-worker.js',
  'src/versions/version-corrections.js',
  'src/versions/version-git.js',
  'src/versions/version-inputs.js',
  'src/versions/version-queries.js',
  'src/versions/version-records.js',
  'src/versions/work-diff.js',
  'src/versions/work-versions.js',
  'src/versions/worker-lanes.js',
  'src/studio/core/chunk-scan.js',
  'src/studio/core/chunk-wasm.js',
  'src/studio/core/studio-agent.js',
  'src/studio/core/studio-branch.js',
  'src/studio/core/studio-merge.js',
  'src/studio/core/studio-objects.js',
  'src/studio/core/studio-operations.js',
  'src/studio/core/studio-rewind.js',
  'src/studio/core/studio-routing.js',
  'src/studio/core/studio-runtime.js',
  'src/studio/core/studio-symbols.js',
  'src/studio/core/studio-tree.js',
  'src/studio/core/studio.js',
  'src/studio/ops/context-index-recovery.js',
  'src/studio/ops/context-index-search.js',
  'src/studio/ops/context-index-summary.js',
  'src/studio/ops/studio-bins.js',
  'src/studio/ops/studio-context-index.js',
  'src/studio/ops/studio-gate.js',
  'src/studio/ops/studio-gateway.js',
  'src/studio/ops/studio-ops-health.js',
  'src/studio/ops/studio-release.js',
  'src/studio/ops/studio-secrets.js',
  'src/studio/ops/studio-workflow.js',
  'src/studio/ops/turn-context.js',
  'src/studio/vcs/catalog-github.js',
  'src/studio/vcs/catalog-inbox.js',
  'src/studio/vcs/catalog-registry.js',
  'src/studio/vcs/coauthors.js',
  'src/studio/vcs/public-scan.js',
  'src/studio/vcs/studio-catalog.js',
  'src/studio/vcs/studio-dav.js',
  'src/studio/vcs/studio-git-http.js',
  'src/studio/vcs/studio-git.js',
  'src/studio/vcs/studio-jj.js',
  'src/backup/backup-automatic.js',
  'src/backup/backup-incremental.js',
  'src/backup/backup-inventory.js',
  'src/backup/backup-jj.js',
  'src/backup/backup-materials.js',
  'src/backup/backup-records.js',
  'src/backup/backup-state.js',
]);

function loopIsAlive() {
  const loop = Number(process.env.AGENT_CHAT_LOOP_PID) || 0;
  if (!loop) return false;
  try {
    process.kill(loop, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function scheduleExit(busyReason) {
  console.log('페이지에서 다시 시작을 요청해 서버를 끕니다');
  // A late canary may still start a disk rollback after the restart
  // request was accepted. Never exit in the middle of that transaction.
  function whenIdle() {
    if (busyReason()) setTimeout(whenIdle, 500);
    else process.exit(0);
  }
  setTimeout(whenIdle, 500);
}

function createRestartGuard({ jobs, T, entry, appRoot }) {
  // A sequence may have no running turn between steps. Hold it through that gap.
  const underWay = new Map();
  const underWayRoot = new Map(); // Conversation deletion waits for work associated with its root.
  let underWaySeq = 0;

  function holdWork(why, root) {
    const key = ++underWaySeq;
    underWay.set(key, why);
    if (root) underWayRoot.set(key, root);
    return () => {
      underWay.delete(key);
      underWayRoot.delete(key);
    };
  }

  function later(ms, why, fn, root) {
    const release = holdWork(why, root);
    setTimeout(() => {
      release();
      fn();
    }, ms);
    return release;
  }

  function busyReason() {
    for (const j of jobs.values()) {
      if (j.status === 'running' || j.status === 'queued') return T('진행 중인 작업이 끝난 뒤 다시 시작하세요');
    }
    for (const why of underWay.values()) return why;
    return '';
  }

  function filesToCheck() {
    const outside = appRoot ? CHECKED_EXTERNAL.map(rel => path.join(appRoot, rel)) : [];
    return [entry, ...CHECKED_MODULES.map(name => path.join(path.dirname(entry), name)), ...outside];
  }
  function restartBlocker() {
    for (const file of filesToCheck()) {
      let result;
      try {
        result = childProcess.spawnSync(process.execPath, ['--check', file], {
          encoding: 'utf8', windowsHide: true, timeout: 30000,
        });
      } catch {
        continue;
      }
      if (result && !result.error && result.status !== 0) {
        const detail = String(result.stderr || '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 5).join(' ').slice(0, 400);
        return { forceable: false, error: T('저장된 {0} 에 문법 오류가 있어 다시 시작하지 않았습니다. 고친 뒤 다시 누르세요. {1}', path.basename(file), detail) };
      }
    }
    return loopBlocker();
  }

  function loopBlocker() {
    if (!loopIsAlive()) {
      return { forceable: true, error: T('자동 실행 루프가 돌고 있지 않아, 지금 끄면 서버가 다시 뜨지 않습니다. 시작 프로그램의 「acc-studio-autostart.vbs」로 루프를 먼저 띄운 뒤 다시 누르세요.') };
    }
    return null;
  }

  // These files are CommonJS. Compile their bodies with the same parameters,
  // without executing any application code. Read in small batches so other
  // requests can make progress even on a share. Report failures in file order.
  async function inspectSources() {
    const files = filesToCheck();
    for (let start = 0; start < files.length; start += 8) {
      const group = files.slice(start, start + 8);
      const reads = await Promise.allSettled(group.map(file => fs.readFile(file, 'utf8')));
      for (let i = 0; i < group.length; i++) {
        const filename = group[i];
        try {
          if (reads[i].status !== 'fulfilled') throw reads[i].reason;
          const source = reads[i].value.replace(/^\uFEFF/, '').replace(/^#![^\n]*/, '');
          vm.compileFunction(source, ['exports', 'require', 'module', '__filename', '__dirname'], { filename });
        } catch (error) {
          const detail = String(error.stack || error.message).split('\n').map(s => s.trim()).filter(Boolean).slice(0, 5).join(' ').slice(0, 400);
          return { forceable: false, error: T('저장된 {0} 에 문법 오류가 있어 다시 시작하지 않았습니다. 고친 뒤 다시 누르세요. {1}', path.basename(filename), detail) };
        }
      }
    }
    return loopBlocker();
  }
  let checking;
  function restartBlockerAsync() {
    return checking ||= inspectSources().finally(() => { checking = null; });
  }

  return { holdWork, later, busyReason, underWayRoot, restartBlocker, restartBlockerAsync, scheduleExit: () => scheduleExit(busyReason) };
}

module.exports = { CHECKED_MODULES, CHECKED_EXTERNAL, createRestartGuard };
