'use strict';

const fs = require('fs');
const crypto = require('node:crypto');
const path = require('path');

function createOpenSession({
  importHome, HOME, CLAUDE_PROJECTS, CODEX_SESSIONS, CLAUDE_BIN, CODEX_BIN, AGY_BIN,
  NAME, T, rootOf, busyOf, spawn, spawnSync, tmpdir, externalEnv,
}) {
  // A batch file doubles percent signs. For cmd /c, pass such paths through
  // the environment so embedded %names% are not expanded a second time.
  const batchPath = value => value.replace(/%/g, '%%');
  function commandPath(value, key, env) {
    if (!value.includes('%')) return value;
    env[key] = value;
    return '%' + key + '%';
  }

  const CLAUDE_DATA = path.join(importHome, 'AppData', 'Local', 'Claude-Data');
  let appLinkCache = { at: 0, map: {} };
  let linksRead = false;
  claudeAppLinks.prime = (map, at) => {
    if (!linksRead && at > 0 && at <= Date.now()) appLinkCache = { at, map };
  };
  function claudeAppLinks() {
    linksRead = true;
    if (Date.now() - appLinkCache.at < 60000) return appLinkCache.map;
    const map = {};
    try {
      for (const app of fs.readdirSync(CLAUDE_DATA)) {
        const base = path.join(CLAUDE_DATA, app, 'claude-code-sessions');
        if (!fs.existsSync(base)) continue;
        function walk(dir, depth) {
          let entries;
          try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
          for (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              if (depth < 3) walk(file, depth + 1);
            } else if (/^local_.*\.json$/.test(entry.name)) {
              try {
                const item = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (item.cliSessionId && typeof item.sessionId === 'string' && /^[0-9a-zA-Z_-]{1,128}$/.test(item.sessionId)) {
                  map[item.cliSessionId] = {
                    link: `claude://claude.ai/epitaxy/${item.sessionId}`,
                    title: item.title || '', archived: !!item.isArchived,
                  };
                }
              } catch { /* Ignore unreadable or incomplete index entries. */ }
            }
          }
        }
        walk(base, 0);
      }
    } catch (e) { /* no app data */ }
    appLinkCache = { at: Date.now(), map };
    return map;
  }

  // A session made by this window (or a terminal) is not in the desktop app's list. `claude --desktop --resume <id>` is the documented
  // way to hand one over: the app registers it as local_<same id> on the same transcript file. The CLI refuses to run without a real
  // console, so `start` gives it one (minimized; it closes when the CLI exits). Resolves once the app's own index shows the session.
  const handOffs = new Map(); // session id -> a hand-over still waiting for the app; a second click shares it instead of starting another CLI
  function handOffToClaudeApp(sessionId, dir) {
    if (handOffs.has(sessionId)) return handOffs.get(sessionId);
    if (!fs.existsSync(CLAUDE_BIN)) return { ok: false, error: T('Claude CLI를 찾지 못해 앱으로 넘길 수 없습니다. 터미널로 여세요.') };
    let onDisk = false; // the app can only take over a session whose transcript is on this PC (the shared log also lists other PCs' turns)
    try { onDisk = fs.readdirSync(CLAUDE_PROJECTS).some(d => fs.existsSync(path.join(CLAUDE_PROJECTS, d, sessionId + '.jsonl'))); } catch (e) { /* no projects folder */ }
    if (!onDisk) return { ok: false, error: T('이 Claude 세션의 기록 파일이 이 PC에 없어 앱으로 넘길 수 없습니다(다른 PC에서 만든 대화이거나 기록이 지워졌습니다).') };
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!/^(CLAUDE|ANTHROPIC)/i.test(key)) env[key] = value;
    }
    try {
      const line = `start "" /min /d "${commandPath(dir, 'ACC_OPEN_DIR', env)}" "${commandPath(CLAUDE_BIN, 'ACC_OPEN_CLI', env)}" --desktop --resume ${sessionId}`;
      spawn('cmd.exe', ['/c', line], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
    } catch (e) { return { ok: false, error: T('Claude CLI를 실행하지 못했습니다: {0}', e.message) }; }
    const pending = new Promise(resolve => {
      const t0 = Date.now();
      const tick = () => {
        appLinkCache.at = 0; // re-read the app's index now, not the one-minute cache
        const l = claudeAppLinks()[sessionId];
        if (l) return resolve({ ok: true, how: T('Claude 앱으로 넘김'), link: l.link, handedOff: true });
        if (Date.now() - t0 > 20000) return resolve({ ok: false, error: T('Claude 앱에 넘기는 명령은 보냈지만 20초 안에 등록을 확인하지 못했습니다. 앱이 켜지는 중이거나 그 대화가 다른 터미널에서 열려 있을 수 있습니다. 잠시 뒤 다시 누르거나 터미널로 여세요. 작업 표시줄에 최소화된 claude 창이 남아 있으면 그 창에 실제 이유가 적혀 있습니다.') });
        setTimeout(tick, 700);
      };
      setTimeout(tick, 700);
    });
    handOffs.set(sessionId, pending);
    pending.then(() => handOffs.delete(sessionId));
    return pending;
  }

  let codexLinkOk = false;
  function codexLinkReady() { // is the codex:// scheme (the Codex desktop app) registered on this PC? Only a yes is remembered.
    if (codexLinkOk) return true;
    try { codexLinkOk = spawnSync('reg.exe', ['query', 'HKCR\\codex', '/ve'], { windowsHide: true, timeout: 8000 }).status === 0; } catch (e) { codexLinkOk = false; }
    return codexLinkOk;
  }

  function codexRolloutOnDisk(sessionId) { // is this Codex thread's session file on this PC?
    function walk(dir, depth) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (depth < 4 && walk(path.join(dir, entry.name), depth + 1)) return true;
        } else if (entry.name.includes(sessionId) && entry.name.endsWith('.jsonl')) {
          return true;
        }
      }
      return false;
    }
    return walk(CODEX_SESSIONS, 0);
  }

  function openElsewhere({ agent, sessionId, cwd, target }) {
    let env;
    try {
      const override = externalEnv?.(agent, sessionId, target);
      if (override) env = { ...process.env, ...override };
    } catch (e) { return { ok: false, error: e.message }; }
    let dir = HOME; // path.resolve() leaves the plain name of a folder that really exists, so nothing in it can break out of the quotes below
    try { if (cwd && fs.statSync(cwd).isDirectory()) dir = path.resolve(cwd); } catch (e) { /* keep HOME */ }
    let links = claudeAppLinks();
    if (target === 'app' && agent === 'claude' && !links[sessionId]) {
      appLinkCache.at = 0;
      links = claudeAppLinks();
    }
    if (target === 'app') {
      if (agent === 'claude' && links[sessionId]) {
        spawn('cmd.exe', ['/c', 'start', '', links[sessionId].link], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        return { ok: true, how: T('Claude 앱'), link: links[sessionId].link };
      }
      if (agent === 'antigravity') return { ok: false, error: T('Antigravity는 이 PC에 데스크톱 앱이 없습니다. 터미널로 여세요.') };
      // the apps take over a conversation as it is on disk: do not hand one over in the middle of a turn
      const busy = busyOf(rootOf(sessionId));
      if (busy.running.length || busy.queued.length) return { ok: false, error: T('이 대화는 지금 창에서 실행 중이거나 대기 중입니다. 끝난 뒤에 넘기세요.') };
      if (agent === 'claude') return handOffToClaudeApp(sessionId, dir);
      if (!codexLinkReady()) return { ok: false, error: T('Codex 데스크톱 앱이 이 PC에 등록되어 있지 않습니다(codex:// 링크 없음). 터미널로 여세요.') };
      if (!codexRolloutOnDisk(sessionId)) return { ok: false, error: T('이 Codex 스레드의 기록 파일이 이 PC에 없어 앱에서 열 수 없습니다(다른 PC에서 만든 대화이거나 기록이 지워졌습니다).') };
      try { spawn('cmd.exe', ['/c', 'start', '', `codex://threads/${sessionId}`], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } // documented link for a local thread
      catch (e) { return { ok: false, error: T('Codex 앱 링크를 열지 못했습니다: {0}', e.message) }; }
      return { ok: true, how: T('Codex 앱') };
    }
    // A small batch file avoids quoting problems; `start` gives it its own visible console (Windows Terminal when available).
    const bin = agent === 'claude' ? CLAUDE_BIN : agent === 'antigravity' ? AGY_BIN : CODEX_BIN;
    const verb = agent === 'claude' ? '--resume' : agent === 'antigravity' ? '--conversation' : 'resume';
    const tmp = path.join(tmpdir(), `agentchat-open-${crypto.randomUUID()}.cmd`);
    try {
      fs.writeFileSync(tmp, `@echo off\r\nsetlocal DisableDelayedExpansion\r\ntitle ${NAME[agent]} ${sessionId.slice(0, 8)}\r\ncd /d "${batchPath(dir)}"\r\n"${batchPath(bin)}" ${verb} ${sessionId}\r\n`, { flag: 'wx', mode: 0o600 });
      setTimeout(() => fs.unlink(tmp, () => {}), 15000).unref();
      const wt = findWt();
      // A trailing backslash would escape the closing quote in wt's argv.
      const wtDir = dir.endsWith('\\') ? dir + '.' : dir;
      if ([wt, wtDir, tmp].some(p => p?.includes('%'))) env ??= { ...process.env };
      const script = commandPath(tmp, 'ACC_OPEN_SCRIPT', env);
      const line = wt ? `start "" "${commandPath(wt, 'ACC_OPEN_WT', env)}" -d "${commandPath(wtDir, 'ACC_OPEN_DIR', env)}" cmd /k "${script}"` : `start "" cmd /k "${script}"`;
      spawn('cmd.exe', ['/c', line], { ...(env && { env }), windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return { ok: true, how: wt ? 'Windows Terminal' : T('명령 프롬프트'), cmd: `${path.basename(bin)} ${verb} ${sessionId}` };
    } catch (e) { return { ok: false, error: T('터미널을 열지 못했습니다: {0}', e.message) }; }
  }

  let wtPath;
  function findWt() {
    if (wtPath !== undefined) return wtPath;
    try {
      const result = spawnSync('where.exe', ['wt.exe'], { encoding: 'utf8', windowsHide: true });
      wtPath = (result.stdout || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || null;
    } catch { wtPath = null; }
    return wtPath;
  }

  return { claudeAppLinks, openElsewhere };
}

module.exports = { createOpenSession };
