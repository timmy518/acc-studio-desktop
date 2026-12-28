'use strict';

const path = require('node:path');
const childProcess = require('node:child_process');

// After the entry point, check the extracted modules in this order. The first failure is shown in the window.
const CHECKED_MODULES = Object.freeze([
  'prompts.js', 'usage.js', 'usage-rates.js', 'claude-limits.js', 'claude-cli.js',
  'codex-limits.js', 'agy-cli.js', 'subscription-limits.js', 'context-monitor.js',
  'approvals.js', 'user-prompts.js', 'job-queue.js', 'agent-command.js', 'window-settings.js',
  'conversation-purge.js', 'server-listeners.js', 'snapshot-git.js', 'file-scope.js',
  'work-stores.js', 'codex-adapter.js', 'cli-runtime.js', 'session-state.js',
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
  'server-timers.js', 'live-reload.js',
  'browser-pane.js', 'chrome-tab.js', 'chrome-channel.js', 'chrome-extension-zip.js', 'gemini-web.js', 'gemini-tools.js',
  'cli-profiles.js', 'cli-auth.js', 'ai-accounts.js',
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

function scheduleExit() {
  console.log('페이지에서 다시 시작을 요청해 서버를 끕니다');
  setTimeout(() => process.exit(0), 500);
}

function createRestartGuard({ jobs, T, entry }) {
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

  function restartBlocker() {
    for (const file of [entry, ...CHECKED_MODULES.map(name => path.join(__dirname, name))]) {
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
    if (!loopIsAlive()) {
      return { forceable: true, error: T('자동 실행 루프가 돌고 있지 않아, 지금 끄면 서버가 다시 뜨지 않습니다. 시작 프로그램의 「acc-studio-autostart.vbs」로 루프를 먼저 띄운 뒤 다시 누르세요.') };
    }
    return null;
  }

  return { holdWork, later, busyReason, underWayRoot, restartBlocker, scheduleExit };
}

module.exports = { CHECKED_MODULES, createRestartGuard };
