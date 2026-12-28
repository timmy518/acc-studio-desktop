'use strict';

const { treeKillOn } = require('./kill-tree');
const { T } = require('./i18n');

function createCliProcess({
  spawnModel, cleanChildEnv, PORT, jobKey, projEnv, turnTimeoutMs, timeoutLabel,
  handleLine, broadcast, finishJob, claudeFinal, claudeUsage,
}) {
  function finishOnClose(job, code, stderr) {
    if (job.status === 'done') return;
    if (job.claudeHeld && !job.timedOut && !job.stopped && !job.preempted) {
      return finishJob(job, claudeFinal(job));
    }

    const ok = code === 0 && !job.timedOut && !job.stopped;
    let error = null;
    if (job.timedOut) error = T`시간 초과(${timeoutLabel(job.limitMs)})로 중단`;
    else if (job.preempted) error = T('새 요청으로 전환되어 중단');
    else if (job.stopped) error = T('사용자가 중단');
    else if (code !== 0) error = T`종료 코드 ${code}. ${stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400)}`;
    // A Claude process can exit early after reporting partial usage.
    finishJob(job, {
      ok, error: ok ? null : error,
      ...(job.resAcc && job.resAcc.n ? { usage: claudeUsage(job, job.resAcc.last) } : {}),
    });
  }

  // Claude print, Codex exec and Antigravity print each run one child process per turn.
  function startCliProcess(job, bin, args, prompt) {
    let child;
    try {
      child = spawnModel(bin, args, {
        cwd: job.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        env: cleanChildEnv({
          AGENT_CHAT_PORT: String(PORT), AGENT_CHAT_JOB: job.id, AGENT_CHAT_KEY: jobKey(job),
          ...projEnv(job), ...job.accountEnv, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || '1800000',
        }),
      });
    } catch (e) {
      return finishJob(job, { ok: false, error: T`실행 실패: ${e.message}` });
    }
    job.child = treeKillOn(child);
    try {
      child.stdin.on('error', () => {});
      const input = job.agent === 'antigravity'
        ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
        : prompt;
      child.stdin.end(input);
    } catch { /* The process may already have closed its input. */ }

    const parts = [];
    let stderr = '';
    job.limitMs = turnTimeoutMs();
    const timer = job.limitMs > 0 ? setTimeout(() => {
      job.timedOut = true;
      try { child.kill(); } catch {}
    }, job.limitMs) : null;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', text => {
      // Scan each chunk once. Large JSON tool results can span hundreds of reads.
      let from = 0, i;
      while ((i = text.indexOf('\n', from)) >= 0) {
        let line = text.slice(from, i);
        if (parts.length) {
          parts.push(line);
          line = parts.join('');
          parts.length = 0;
        }
        from = i + 1;
        line = line.trim();
        if (line) handleLine(job, line);
      }
      if (from < text.length) parts.push(text.slice(from));
    });
    // In print mode agy only reports ignored or unavailable modes on stderr.
    // Wait for the line boundary even when the pipe splits the warning prefix.
    let warning = '';
    const reportWarning = line => {
      const text = line.trim();
      if (job.status !== 'done' && /^warning:/i.test(text)) {
        broadcast('job.note', { jobId: job.id, note: '⚠ agy ' + text.slice(0, 300) });
      }
    };
    child.stderr.on('data', text => {
      stderr = (stderr + text).slice(-20000);
      if (job.agent !== 'antigravity' || job.status === 'done') return;
      const lines = (warning + text).split(/\r?\n/);
      warning = lines.pop().trimStart().slice(0, 300);
      for (const line of lines) reportWarning(line);
    });
    child.on('error', e => {
      clearTimeout(timer);
      finishJob(job, { ok: false, error: T`실행 실패: ${e.message}` });
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (warning) reportWarning(warning);
      // A final line without a newline can itself finish the job.
      const tail = parts.join('').trim();
      parts.length = 0;
      if (tail) handleLine(job, tail);
      return finishOnClose(job, code, stderr);
    });
  }

  return { startCliProcess };
}

module.exports = { createCliProcess };
