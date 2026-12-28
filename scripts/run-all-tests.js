'use strict';
// Runs every test suite of the repository one after another and prints one line per suite.
//
//   npm run test:all                      all suites, in the order below
//   npm run test:all -- unit page         only these groups (unit, page, window, browser, tools)
//   npm run test:all -- shared work-branch   only suites whose name contains one of these words
//   npm run test:all -- --list            show the suites and the files left out, run nothing
//   npm run test:all -- --verbose         print each suite's whole output, not just the summary line
//
// Suites never run at the same time: most "window" suites start a real server (live-view.js) on a
// fixed port with the fake CLIs of tests/shared-conversation, and two of them at once fail each other.
// Exit code 0 only when every selected suite passed. No suite calls a real model.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const node = process.execPath;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const TIMEOUT_MS = 15 * 60 * 1000;

// [name, group, command line, { needs: programs without which the suite is skipped }]
//   unit    node:test files, no server (what `npm test` runs, plus the ones it leaves out)
//   page    the page script, checked without a browser or server
//   window  a second server instance on its own port, fake claude / codex / agy CLIs, temp profile
//   browser needs Google Chrome (CHROME_BIN or the default install path); fake APIs or isolated fake CLIs. SKIP without Chrome
//   tools   optional programs (jj, dolt, doltgres, python): most of these skip their own parts when a program is
//           missing; full-upgrade does not, so the runner skips it unless jj, dolt and python are all found
const t = f => [node, '--test', f];
const s = f => [node, f];
const SUITES = [
  ['npm test', 'unit', [npm, 'test']],
  ['low-memory', 'unit', [npm, 'run', 'test:low']],
  ['desktop/updates', 'unit', t('tests/desktop/updates-test.js')],
  ['desktop/update-integration', 'window', t('tests/desktop/update-integration.js')],
  ['desktop/update-panel', 'browser', s('tests/desktop/update-panel.cjs'), { needs: ['chrome'] }],
  ['attribution', 'unit', t('tests/attribution-test.js')],
  ['project-registry', 'unit', t('tests/project-registry-test.js')],
  ['records-migration', 'unit', t('tests/records-migration-test.js')],
  ['turn-context-links', 'unit', t('tests/turn-context-links-test.js')],
  ['hooks/handoff-project', 'unit', t('tests/hooks/handoff-project-test.js')],
  ['codex-child-sessions', 'unit', t('tests/codex-child-sessions-test.js')],
  ['conversation-delete/rewrite', 'unit', t('tests/conversation-delete/rewrite-test.js')],
  ['semantic-acceptance', 'unit', t('tests/semantic-acceptance.js')],
  ['studio-gateway', 'unit', t('tests/studio-gateway-test.js')],
  ['context-index', 'unit', t('tests/context-index-test.js')],
  ['backup-context-roundtrip', 'unit', t('tests/backup-context-roundtrip-test.js')],
  ['backup-materials', 'unit', t('tests/backup-materials-test.js')],
  ['page', 'page', s('tests/page/page-test.js')],
  ['page/poll-dedup', 'page', s('tests/page/poll-dedup-test.js')],
  ['preempt/ui', 'page', s('tests/preempt/ui-test.js')],
  ['work-versions', 'window', s('tests/work-versions-test.js')],
  ['shared-conversation', 'window', s('tests/shared-conversation/shared-test.js')],
  ['permissions/claude', 'window', s('tests/permissions/claude-test.js')],
  ['permissions/antigravity', 'window', s('tests/permissions/antigravity-test.js')],
  ['preempt', 'window', s('tests/preempt/preempt-test.js')],
  ['restart-busy', 'window', s('tests/restart-busy/restart-busy-test.js')],
  ['ai-accounts', 'window', s('tests/accounts/http-test.js')],
  ['live-reload', 'window', s('tests/live-reload/live-reload-test.js')],
  ['turn-end', 'window', s('tests/turn-end/turn-end-test.js')],
  ['server-guard', 'window', s('tests/server-guard/guard-test.js')],
  ['login-trust', 'window', s('tests/login-trust/login-trust-test.js')],
  ['file-view', 'window', s('tests/file-view/file-view-test.js')],
  ['terminal', 'window', s('tests/terminal/terminal-test.js')],
  ['browser-pane', 'window', s('tests/browser-pane/browser-pane-test.js')], // this PC's Chrome or Chromium; skips itself without one
  ['token-files', 'window', s('tests/token-files/server-test.js')],
  ['limits/claude', 'window', s('tests/limits/claude-limits-test.js')],
  ['claude-cli', 'window', s('tests/claude-cli/claude-cli-test.js')],
  ['usage-cost', 'window', s('tests/usage/usage-cost-test.js')],
  ['gemini-queue', 'window', s('tests/browser-pane/gemini-queue.js')],
  ['subagents', 'window', s('tests/subagents/subagents-test.js')],
  ['token-opt', 'window', s('tests/token-opt/token-opt-test.js')],
  ['work-branch', 'window', s('tests/work-branch/work-branch-test.js')],
  ['turn-context/window', 'window', s('tests/turn-context/window-test.js')],
  ['context-usage', 'window', s('tests/context-usage/context-usage-test.js')],
  ['projects-window', 'window', s('tests/projects/projects-window-test.js')],
  ['agent-messages', 'window', s('tests/agent-messages/agent-messages-test.js')],
  ['command-workers', 'window', s('tests/command-workers-window-test.js')],
  ['agent-settings', 'window', s('tests/agent-settings/agent-settings-test.js')],
  ['commit-credit', 'window', s('tests/commit-credit/commit-credit-window-test.js')],
  ['conversation-delete', 'window', s('tests/conversation-delete/delete-test.js')],
  ['debate', 'window', s('tests/debate/debate-test.js')],
  ['i18n', 'window', s('tests/i18n/i18n-test.js')],
  ['prompt-language', 'window', s('tests/prompt-language/prompt-language-test.js')],
  ['codex-appserver/fake', 'window', s('tests/codex-appserver/fake-test.js')],
  ['page/ai-accounts', 'browser', [...s('tests/accounts/http-test.js'), '--browser'], { needs: ['chrome'] }],
  ['page/attachment-upload', 'browser', s('tests/page/attachment-upload-test.cjs'), { needs: ['chrome'] }],
  ['page/conversation-routing', 'browser', s('tests/page/conversation-routing-test.cjs'), { needs: ['chrome'] }],
  ['page/studio-layout', 'browser', t('tests/page/studio-layout-test.js'), { needs: ['chrome'] }],
  ['page/user-prompts', 'browser', s('tests/page/user-prompts-test.cjs'), { needs: ['chrome'] }],
  ['page/live-cards', 'browser', s('tests/page/live-cards-test.cjs'), { needs: ['chrome'] }],
  ['page/composer-bar', 'browser', s('tests/page/composer-bar-test.cjs'), { needs: ['chrome'] }],
  ['page/context-usage', 'browser', s('tests/page/context-usage-page-test.cjs'), { needs: ['chrome'] }],
  ['page/side-pane', 'browser', s('tests/page/side-pane-test.cjs'), { needs: ['chrome'] }],
  ['page/side-terminal', 'browser', s('tests/page/side-terminal-test.cjs'), { needs: ['chrome'] }],
  ['page/side-browser', 'browser', s('tests/page/side-browser-test.cjs'), { needs: ['chrome'] }],
  ['backup-hardening', 'tools', t('tests/backup-hardening-test.js')],
  ['backup-jj', 'tools', t('tests/backup-jj-test.js')],
  ['studio-native', 'tools', t('tests/studio-native-test.js')],
  // Asserts that jj and dolt are installed (no skip of its own), and runs Python for one gate: skipped here without them.
  ['full-upgrade', 'tools', t('tests/full-upgrade-test.js'), { needs: ['jj', 'dolt', 'python'] }],
];

// A suite whose programs are missing is reported as SKIP (not a failure). jj, dolt, python are looked up the way
// the product looks them up (PATH and the usual user install folders); Chrome at CHROME_BIN or its default path.
function missing(needs) {
  const { findBin } = require(path.join(ROOT, 'src', 'studio', 'ops', 'studio-bins'));
  return (needs || []).filter(name => {
    if (name !== 'chrome') return !findBin(name);
    const chrome = process.env.CHROME_BIN || (process.platform === 'win32'
      ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe')
      : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null);
    return !(chrome && fs.existsSync(chrome));
  });
}

// Files under tests/ that are not suites, or that this runner leaves out on purpose (the files stay).
const LEFT_OUT = {
  'tests/desktop/release-fixture.cjs': 'helper: serves desktop update fixtures in an isolated worker',
  'tests/desktop/ReleaseTest.cs': 'Windows download verification, compiled by npm run desktop:test',
  'tests/browser-pane/toolbar.js': 'helper: drives the Chrome toolbar popup for npm run test:chrome',
  'tests/browser-pane/chrome-extension.js': 'npm run test:chrome with disposable Chrome for Testing',
  'tests/browser-pane/gemini-web.js': 'npm run test:chrome with an intercepted Gemini tab',
  'tests/browser-pane/gemini-restart.js': 'npm run test:chrome with a private test profile across four browser starts',
  'tests/shared-conversation/fake-cli.js': 'helper: the fake claude / codex / agy CLI the window suites start',
  'tests/shared-conversation/instance.js': 'helper: starts a test server instance',
  'tests/shared-conversation/agent-key.js': 'helper: reads the fake CLI turn keys for window suites',
  'tests/subagents/stream-background.json': 'fixture: background tool events replayed by subagents',
  'tests/subagents/stream-foreground.json': 'fixture: foreground tool events replayed by subagents',
  'tests/codex-appserver/fake/app-server': 'helper: the scripted stand-in for `codex app-server`',
  'tests/terminal/fake-pty.js': 'helper: the fake pseudo-terminal the terminal suites give the server (AGENT_CHAT_TERMINAL_PROVIDER)',
  'tests/page/preview.js': 'tool, not a test: serves a live-view.js page with real data for a manual look',
  'tests/page/read-page.js': 'helper: reads the page script out of live-view.js',
  'tests/setup-env.js': 'helper: loaded before the `npm test` files, fixes the language the tests compare (Korean)',
  'tests/studio-scale.js': 'measurement, not a pass/fail test: writer contention and fork timings, machine-dependent',
};

function listFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') listFiles(p, out); } else out.push(path.relative(ROOT, p).split(path.sep).join('/'));
  }
  return out;
}

// Every file under tests/ should be either in a suite, in `npm test`, or in LEFT_OUT; report the rest.
function unlisted() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const inNpmTest = new Set((pkg.scripts.test.match(/tests\/[^\s&|]+/g) || []));
  const inSuites = new Set(SUITES.flatMap(([, , cmd]) => cmd.filter(a => /^tests\//.test(a))));
  const fake = 'tests/codex-appserver/fake/';
  return listFiles(path.join(ROOT, 'tests')).filter(f => !inNpmTest.has(f) && !inSuites.has(f) && !LEFT_OUT[f] && !f.startsWith(fake));
}

function summary(out) {
  const lines = out.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const nt = {};
  for (const l of lines) { const m = /^ℹ (tests|pass|fail|skipped) (\d+)/.exec(l); if (m) nt[m[1]] = (nt[m[1]] || 0) + Number(m[2]); }
  if (nt.tests != null) return `${nt.pass || 0}/${nt.tests} passed` + (nt.fail ? `, ${nt.fail} failed` : '') + (nt.skipped ? `, ${nt.skipped} skipped` : '');
  const tail = lines.filter(l => /passed|failed|FAIL|all .*checks|^ok\b|✖|Error/i.test(l)).slice(-2).join(' | ');
  return (tail || lines.slice(-1)[0] || '').slice(0, 300);
}

function main() {
  const argv = process.argv.slice(2);
  const verbose = argv.includes('--verbose');
  const words = argv.filter(a => !a.startsWith('--'));
  const groups = new Set(SUITES.map(x => x[1]));
  const picked = SUITES.filter(([name, group]) => !words.length || words.some(w => w === group || name.includes(w)));

  if (argv.includes('--list')) {
    for (const [name, group, cmd, opts] of SUITES) console.log(`${group.padEnd(8)} ${name.padEnd(28)} ${cmd.slice(1).join(' ')}${opts && opts.needs ? `   (needs ${opts.needs.join(', ')})` : ''}`);
    console.log('\nleft out:');
    for (const [f, why] of Object.entries(LEFT_OUT)) console.log(`  ${f}  — ${why}`);
    const rest = unlisted();
    if (rest.length) console.log('\nnot in any suite yet (add them to SUITES or LEFT_OUT):\n  ' + rest.join('\n  '));
    return 0;
  }
  if (!picked.length) { console.error(`no suite matches ${words.join(' ')} (groups: ${[...groups].join(', ')}; --list shows the names)`); return 2; }

  const rest = unlisted();
  if (rest.length && !words.length) console.log(`note: ${rest.length} file(s) under tests/ are in no suite: ${rest.join(', ')}\n`);

  const results = [];
  const t0 = Date.now();
  for (const [name, group, cmd, opts] of picked) {
    const gone = missing(opts && opts.needs);
    if (gone.length) {
      results.push({ name, group, ok: true, skipped: true, secs: 0 });
      console.log(`SKIP ${name.padEnd(28)} ${group.padEnd(8)}         not installed: ${gone.join(', ')}`);
      continue;
    }
    const started = Date.now();
    if (process.stdout.isTTY) process.stdout.write(`…    ${name}\r`);
    const r = spawnSync(cmd[0], cmd.slice(1), {
      cwd: ROOT, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
      // the suites compare the server's Korean messages; without this an English system would run them in English
      env: { ...process.env, AGENTCHAT_LANG: process.env.AGENTCHAT_LANG || 'ko' },
      shell: /\.cmd$/i.test(cmd[0]),
    });
    const out = (r.stdout || '') + '\n' + (r.stderr || '') + (r.error ? '\n' + r.error.message : '');
    const ok = r.status === 0;
    const secs = (Date.now() - started) / 1000;
    results.push({ name, group, ok, secs });
    const why = r.signal ? ` (stopped: ${r.signal}${secs * 1000 >= TIMEOUT_MS ? ', timed out' : ''})` : '';
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(28)} ${group.padEnd(8)} ${secs.toFixed(1).padStart(6)}s  ${summary(out)}${why}`);
    if (verbose || !ok) console.log(out.split(/\r?\n/).filter(Boolean).slice(verbose ? 0 : -40).map(l => '     │ ' + l).join('\n'));
  }
  const failed = results.filter(x => !x.ok), skipped = results.filter(x => x.skipped);
  const ran = results.length - skipped.length;
  const total = (Date.now() - t0) / 1000;
  console.log(`\n${ran - failed.length}/${ran} suites passed in ${total.toFixed(0)}s` + (skipped.length ? `, ${skipped.length} skipped (${skipped.map(x => x.name).join(', ')})` : '') + (failed.length ? ` — failed: ${failed.map(x => x.name).join(', ')}` : ''));
  return failed.length ? 1 : 0;
}

process.exitCode = main();
