'use strict';
// ACC Studio — Agent Chat & Code (formerly the unified chat window) — one browser page for Claude Code, Codex and Antigravity.
//   * Shows every turn both agents record in the shared handoff log on the NAS (live, ~2 s).
//   * Conversation picker: every Claude and Codex session (from the shared log and from each app's own
//     session files) is listed on the left; pick one to see only that conversation and to continue it.
//   * Cross-agent conversations: with a conversation selected you can switch the model. The other model
//     receives the conversation so far (both sides, from the shared log) and answers in a new session that
//     is linked to the same conversation, so Claude and Codex can take turns in one thread. Later turns
//     resume each model's own session and pass along what the other side said in between.
//   * Composer runs the real tools — Claude Code (`claude -p`) or Codex (`codex exec`) — under the user's
//     own subscription logins and streams progress back. A Claude session this page did not create is
//     continued as a fork (--fork-session) so a session open in the desktop app is never written to twice.
// Usage: node src/server/live-view.js [port] [--lan] [--proxy] [--tunnel-port=<n>]   (usually `npm start -- ...`, which runs bin/server.js)
//   port: the first number argument, else PORT, else 47862. Binds 127.0.0.1 unless --lan (or LIVE_VIEW_HOST=0.0.0.0);
//   --proxy (or LIVE_VIEW_PROXY=1): a reverse proxy is in front, read the visitor's address from its header;
//   --tunnel-port=<n> (or AGENTCHAT_TUNNEL_PORT): a second listener on 127.0.0.1:<n> for a tunnel on this PC, where every
//   request is another device. Who counts as this PC: src/server/request-trust.js. POSTs need a same-origin header.
//   Needs Node.js 24 or later (src/server/launch-guard.js). At start the API-key variables that make a CLI bill an API account
//   instead of the subscription login are removed from the environment, unless AGENTCHAT_ALLOW_API_KEYS=1.
// Env: AGENTS_HANDOFF_LOG (log path; default ./handoff/handoff.jsonl in the program folder), AGENTS_STATE_DIR,
//      LIVE_VIEW_HOST (bind address), CLAUDE_BIN / CODEX_BIN / AGY_BIN (executables),
//      AGENTS_DEFAULT_CWD (default working folder after the ⚙ setting; the user's home folder when neither is a folder),
//      AGY_PRINT=1 (run Antigravity in print mode instead of over ACP: no approval cards, no conversation tools).
//      The full list: docs/en/settings-env.md.
require('./launch-guard').checkNode(); // before anything that loads node:sqlite
const { listenAddress, proxyOptions, startListeners } = require('./server-listeners');
const fs = require('fs');
const os = require('os');
const path = require('path');
const APP_ROOT = path.resolve(__dirname, '..', '..');
const { spawn } = require('child_process');
const { createCliRuntime } = require('./cli-runtime');
const { createPrompts, CONTEXT_END, byLang, toolsHeadVer } = require('./prompts');
const { num, kstDay, createUsage } = require('./usage');
const { claudeModelName, createClaudeCli } = require('./claude-cli');
const { createSnapshots } = require('./snapshots');
const { createConversations, readHead, readTail, stripContext } = require('./conversations');
const i18n = require('./i18n'); // the UI language of the pages and of the server's own messages (settings.lang)
const { T } = i18n;

// Optional local Option-A deployment overlay (never committed to git; lets an in-place upgraded server
// keep chat history/hooks on NAS while storing SQLite WAL / jj / Dolt VCS state on fast local SSD).
try {
  const optAFile = path.join(APP_ROOT, 'option-a.local.json');
  if (fs.existsSync(optAFile)) {
    const cfg = JSON.parse(fs.readFileSync(optAFile, 'utf8'));
    if (cfg && typeof cfg === 'object' && cfg.env && typeof cfg.env === 'object') {
      for (const [k, v] of Object.entries(cfg.env)) {
        if (process.env[k] === undefined && v !== null && v !== undefined && String(v).length > 0) {
          process.env[k] = String(v);
        }
      }
    }
  }
} catch {}
require('./launch-guard').stripApiKeys(); // every launcher comes through here; the CLIs started later inherit what is left

const backupModule = require('../backup/backup-automatic');
const backupConfig = backupModule.captureBackupConfig();
const address = listenAddress();
const { PORT, LAN } = address;
const LOG = process.env.AGENTS_HANDOFF_LOG || path.join(APP_ROOT, 'handoff', 'handoff.jsonl');
const STATE_DIR = process.env.AGENTS_STATE_DIR || path.join(path.dirname(LOG), 'state'); // AGENTS_STATE_DIR: a test instance can read the real log while keeping its own state
const UPLOAD_DIR = path.join(path.dirname(LOG), 'uploads');
const { openWorkStores, checkStudioProjects } = require('./work-stores');
const {
  versions, WORK_STATE_DIR, fileJournal, turnCtx, registry, convNameCache, shouldVersion, autoExcludes,
} = openWorkStores({ APP_ROOT, STATE_DIR, LOG, backupDir: backupConfig.directory, getSessions: () => sessions });
const { createProjectRecords } = require('./project-records');
// The agent workspace (studio) is for the models only: they reach it through work_branch / work_version. Its page and the page's
// API stay closed unless the server starts with WORK_STUDIO_UI=1 (the older test suites that drive the studio over HTTP set it).
const STUDIO_PAGE = process.env.WORK_STUDIO_UI === '1';
// Automatic backups (src/backup/backup-automatic.js): a folder on this PC by default, a NAS share or another disk as an
// added location. They include the chat records (shared log, conversation state, step records, uploads) besides the work DB.
const nasBackups = versions ? backupModule.automaticBackups(versions, backupConfig, { records: { log: LOG, stateDir: STATE_DIR, handoffDir: path.dirname(LOG) } }) : null;
const { createWindowEvents, createWindowStatus, lanAddresses } = require('./window-status');
const jobs = new Map();
const windowEvents = createWindowEvents({ versions, jobs });
const { broadcast } = windowEvents;
const cluster = new (require('../cluster/cluster-coordinator').ClusterCoordinator)({
  onChange: (ev, data) => {
    try { broadcast('cluster.' + ev, data); } catch {}
    if (ev === 'worker.register' || ev === 'worker.models') {
      try { syncWorkerModelsCache(); } catch {}
    }
  }
});
const remoteTaskJobs = new Map(); // cluster taskId -> live-view job (for real-time NDJSON stream relay)
if (versions) versions.studio.coordinator = cluster;
const USAGE_FILE = path.join(STATE_DIR, 'usage.jsonl');          // one line per finished turn: tokens, time, model
const LIMITS_FILE = path.join(STATE_DIR, 'usage-limits.json');   // the latest subscription-limit snapshot each tool reported
const HOME = os.homedir();
const profiles = require('./cli-profiles').createProfiles();
function profileFolders(agent) {
  if (process.env.WORK_ISOLATE_IMPORTS === '1') return [];
  try {
    return profiles.read().profiles.filter(r => r.agent === agent).map(r => path.join(profiles.dir, r.id));
  } catch { return []; }
}
const DEFAULT_CWD_ENV = (process.env.AGENTS_DEFAULT_CWD || '').trim(); // see defaultCwd(): ⚙ setting → this → the home folder
const importHome = (versions && process.env.WORK_ISOLATE_IMPORTS === '1') ? path.join(STATE_DIR, 'isolated-imports') : HOME;
const CLAUDE_PROJECTS = path.join(importHome, '.claude', 'projects');
const CODEX_SESSIONS = path.join(importHome, '.codex', 'sessions');
const CODEX_INDEX = path.join(importHome, '.codex', 'session_index.jsonl');
// Turn time limit: ⚙ 「턴 시간 제한」 (settings.turnTimeoutMin, in minutes; off unless chosen, the user's decision 2026-12-10). The stop
// button always works. AGENT_CHAT_JOB_TIMEOUT_MS is only the starting value of a server where nothing was chosen in ⚙ yet.
const ENV_TIMEOUT_MS = Math.max(0, Number(process.env.AGENT_CHAT_JOB_TIMEOUT_MS || 0));
const timeoutLabel = ms => (ms >= 60000 ? T`${Math.round(ms / 60000)}분` : T`${Math.max(1, Math.round((ms || 0) / 1000))}초`);
const { AGENTS, NAME, MODES, EFFORT_RE, asAgent, asMode, other, othersOf, createModelChoices } = require('./model-choices');
const INTERNAL_DIR = /[\\/]OpenAI[\\/]Codex[\\/]/i;

const {
  CLAUDE_BIN, CODEX_BIN, AGY_BIN, HELPER_FALLBACK, helperDir, APPROVAL_MCP, AGENTCHAT_MCP,
  spawnModel, cleanChildEnv, cleanChildOverrides, jobKey,
} = createCliRuntime({ HOME, LOG, APP_ROOT });

// ---------- access from other devices: loopback needs nothing; anything else needs the shared password cookie ----------
const { createWindowAccess, safeEq } = require('./window-access');
const tokenFiles = require('./token-files');
// Who counts as this PC (no password, PC-only actions) and which address a request comes from: src/server/request-trust.js.
// --proxy: a reverse proxy sits in front (NAS reverse proxy, cloudflared, …); the visitor's address is read from the header it
// writes when the connection comes from a trusted proxy address (AGENTCHAT_TRUSTED_PROXIES), and cookies are marked Secure
// when it spoke https. --tunnel-port=<n>: a tunnel on this PC forwards to 127.0.0.1:<n>; nothing arriving there is this PC.
const proxy = proxyOptions(PORT);
const { TRUST_PROXY, TUNNEL_PORT } = proxy;
const reqTrust = require('./request-trust').createRequestTrust({ proxy: TRUST_PROXY, tunnelPort: TUNNEL_PORT, trustedProxies: process.env.AGENTCHAT_TRUSTED_PROXIES, clientIpHeader: process.env.AGENTCHAT_CLIENT_IP_HEADER });
const isLoopback = reqTrust.isLocal;
const isHttps = reqTrust.isHttps;
const { json, readBody, isRestarting, createHandler } = require('./window-http').createWindowHttp();
const access = createWindowAccess({
  APP_ROOT, STATE_DIR, LAN, TRUST_PROXY, TUNNEL_PORT, reqTrust,
  themeVars: () => live.current.assets.themeVars(), json, readBody,
});
const { TOKEN_DIR, TOKEN_FILE, LOGIN_GLOBAL_LIMIT, authed } = access;

// ---------- model choices ----------
const { agyModels, refreshAgyModels, noteAgySessionModels, agyLimitsRefresh, resetAgy } = require('./agy-cli').createAgyCli({
  AGY_BIN, spawnModel, cleanChildEnv, helperDir, broadcast, noteLimits: (...args) => noteLimits(...args),
});
const { localCodex, refreshCodexModels, syncWorkerModelsCache, effectiveCodexModels, effectiveAgyModels, hasAgentAvailable, codexLevelUnion } = require('./model-catalog').createModelCatalog({
  HOME, STATE_DIR, CLAUDE_BIN, CODEX_BIN, AGY_BIN, cluster, agyModels, broadcast,
});

// The reader consults the current deletion timestamps on each rebuild.
const { LOG_DIR, LOG_BASE, cache, isDeleted, rebuild, refresh, rotateIfNeeded } = require('./shared-log').createSharedLog({
  LOG, T, getDeleted: () => sessions.deleted,
});
const timers = require('./server-timers');
timers.startLogRotation(rotateIfNeeded);

// Sessions are shared by all services and determine the window language.
const { sessions, saveSessions, norm, skey, rootOf, membersOf } =
  require('./session-state').createSessionState(STATE_DIR);
i18n.setLang(sessions.settings.lang || ''); // '' = automatic: AGENTCHAT_LANG, else this computer's language

// The list and the open action share the same desktop session index.
const { claudeAppLinks, openElsewhere } = require('./open-session').createOpenSession({
  importHome, HOME, CLAUDE_PROJECTS, CODEX_SESSIONS, CLAUDE_BIN, CODEX_BIN, AGY_BIN,
  externalEnv: (...args) => accounts.externalEnv(...args),
  NAME, T, rootOf, busyOf: root => busyOf(root), spawn, spawnSync: require('child_process').spawnSync, tmpdir: os.tmpdir,
});

// Conversation discovery shares the existing child-session indexes with usage and file views.
const { ChildSessions, readWorkPage, tokenTotals: codexChildTotals } = require('./codex-child-sessions');
const codexChildren = new ChildSessions();
const claudeSubs = require('./claude-subagents'); // Claude subagents: a turn's live record of them, its usage outside the main loop, their files
const claudeSubFiles = new claudeSubs.ClaudeSubagentFiles(CLAUDE_PROJECTS, { extra: () => profileFolders('claude').map(p => path.join(p, 'projects')) });
const { createUsageLog, createChildUsageLog } = require('./usage-log');
const { getUsageLog, recordUsage: appendUsage, codexModelOf } = createUsageLog({
  STATE_DIR, USAGE_FILE, CODEX_SESSIONS, readHead, num, broadcast,
});
const { capture: captureChildUsage, getChildUsage } = createChildUsageLog({
  STATE_DIR, getUsageLog, codexChildren, codexChildTotals, kstDay,
});
const { conversationList, findConversation, refreshCodexChildren } = createConversations({
  getSessions: () => sessions, getEntries: () => cache.entries,
  getRunning: () => running, getUsageLog, captureChildUsage,
  AGENTS, profileFolders, CLAUDE_PROJECTS, CODEX_SESSIONS, CODEX_INDEX,
  AGY_BRAIN: path.join(importHome, '.gemini', 'antigravity-cli', 'brain'),
  LOG, HELPER_FALLBACK, INTERNAL_DIR, norm, refresh, isDeleted, rootOf,
  claudeAppLinks, claudeModelName, codexChildren, claudeSubFiles, convNameCache,
});

// Capture a finished Codex run even if its last window has closed. Share
// discovery with the conversation list and coalesce simultaneous finishes.
let childScanQueued = false;
function queueChildScan() {
  if (childScanQueued) return;
  childScanQueued = true;
  setImmediate(() => {
    childScanQueued = false;
    refreshCodexChildren();
  });
}
if (getUsageLog().some(r => r.agent === 'codex' && r.session_id)) queueChildScan();
function recordUsage(job, u) {
  appendUsage(job, u);
  if (u && job.agent === 'codex' && job.sessionId) queueChildScan();
}

// Prompt composition reads the current state without owning a second copy.
const { fmtTurn, transcriptOf, instructionsFor, roleFor, composePrompt } = createPrompts({
  getSessions: () => sessions, getEntries: () => cache.entries,
  norm, rootOf, agentLimitsOf: () => agentLimitsOf(), NAME, AGENTS, othersOf,
});

const WEB_DIR = path.join(APP_ROOT, 'web');
timers.startWindowPings(windowEvents.ping);

// ---------- jobs ----------
const queues = { claude: [], codex: [], antigravity: [] };
const running = { claude: new Set(), codex: new Set(), antigravity: new Set() }; // jobs running right now, per model (several at once; see blockedBy)
let jobSeq = 0;
const nextJobId = () => `j${++jobSeq}-${Date.now().toString(36)}`;
const messaging = require('./conversation-messaging').createConversationMessaging({
  sessions, jobs, cache, LOG, getUsageLog, nextJobId,
  defaultCwd: () => defaultCwd(), enqueue: job => enqueue(job), broadcast, refresh,
  membersOf, rootOf, findConversation, conversationList, asAgent, stripContext, fmtTurn,
  byLang, T, NAME, CONTEXT_END, claudeInbox: require('./claude-inbox').createClaudeInbox(),
});
const {
  jobRoot, busyOf, lastAgentOf, lastChoiceFor, attachToConversation, agentLimitsOf,
  messenger, resolveConversation,
} = messaging;
const { holdWork, later, busyReason, underWayRoot, restartBlocker, scheduleExit } =
  require('./restart-guard').createRestartGuard({ jobs, T, entry: __filename });

// ---------- files touched by a turn ----------
const TURN_FILES = path.join(path.dirname(LOG), 'turn-files.jsonl');
const AUTO_EXCLUDES = autoExcludes({ TOKEN_DIR, TOKEN_FILE, tokenFiles });
if (versions) versions.autoExcludes = AUTO_EXCLUDES;
const { createFileScope } = require('./file-scope');
const fileScope = createFileScope({
  paths: { APP_ROOT, STATE_DIR, WORK_STATE_DIR, TOKEN_DIR, TOKEN_FILE, tokenFiles },
  rootOf, membersOf, refresh, cache, jobs, jobRoot, turnFilesFor: (...args) => live.current.turnFilesFor(...args), versions, registry,
});
// Keep previews, diffs and model tools on the same list of private paths.
const blockedDirs = [...new Set([...fileScope.never(), backupConfig.directory, profiles.dir].filter(Boolean))];
const fileView = require('./file-view').createFileView({
  isLocal: req => isLoopback(req),
  scope: fileScope.scope, never: () => blockedDirs,
  maxText: Number(process.env.AGENTCHAT_FILE_VIEW_MAX_TEXT) || undefined, // tests make the limits small
  maxImage: Number(process.env.AGENTCHAT_FILE_VIEW_MAX_IMAGE) || undefined
});
// ---- the side pane's terminals (src/server/terminals.js): the user's shell, commands a model runs with its terminal tool, Codex's own command output ----
const terminals = require('./terminals').createTerminals({
  provider: require('./terminals').pickProvider({ codexBin: CODEX_BIN, appRoot: APP_ROOT }).provider,
  broadcast: (type, data) => broadcast(type, data), isLocal: req => isLoopback(req),
  remoteInput: () => !!(sessions.settings.sidePane && sessions.settings.sidePane.remoteTerminal === true), // ⚙ 옆 패널 → 다른 기기에서 터미널 입력 허용
  holdWork: why => holdWork(why), defaultCwd: () => defaultCwd(), approve: (job, card) => approvalAsk(job, card), jobRoot: j => jobRoot(j),
  note: (job, note) => broadcast('job.note', { jobId: job.id, note })
});
// The side pane's browser (src/server/browser-pane.js): this PC's Chrome without a window, shown in a 「브라우저」 tab and
// driven from windows opened on this PC (or every signed-in device with ⚙ sidePane.remoteBrowser). Its profile is <state>/browser-profile-chrome.
const browserPane = require('./browser-pane').createBrowserPane({
  chromeLogin: access.chromeLogin, authed,
  conversation: root => {
    const c = findConversation(root);
    if (c) return c.name || c.root;
    // A first turn gets its root before its first entry reaches the history log.
    for (const j of jobs.values()) if (j.status === 'running' && jobRoot(j) === root) return root;
    return null;
  },
  stateDir: STATE_DIR, port: PORT, tunnelPort: TUNNEL_PORT, isLocal: req => isLoopback(req), lang: () => i18n.current(), log: m => console.log(m),
  allowRemote: () => !!(sessions.settings.sidePane && sessions.settings.sidePane.remoteBrowser), broadcast: (ev, data) => broadcast(ev, data)
});
process.on('exit', () => browserPane.close());
const { git, snapshotsOn, activeJobs } = require('./snapshot-git').createSnapshotGit({
  spawn, versions, sessions, jobs,
});
const snapshotStore = createSnapshots({ stateDir: STATE_DIR, git, T, activeJobs, norm, holdWork, rootOf, broadcast });
const { saveSnapshots, takeSnapshot, restoreSnapshot, pruneSnapshots } = snapshotStore;
timers.scheduleSnapshotCleanup(pruneSnapshots);

// The page and the settings tool use the same setters. Queues, approvals and schedules
// are initialized later, so their callbacks resolve the current handler at call time.
const {
  turnTimeoutMs, effortModel, supportsEffort, defaultsOf, defaultCwd, applyDefaults,
  applySetting, setInstructions, setConvRole, setConvReview, setConvFlags, setConvName,
} = require('./window-settings').createWindowSettings({
  getSessions: () => sessions, saveSessions, norm, broadcast, T, i18n,
  invalidatePageBuild: () => live.current.assets.invalidatePageBuild(),
  pump: () => pump(), isMissedChoice: value => MISSED_CHOICES.includes(value),
  revokeCodex: id => revokeCodex(id), onBrowserSettingChanged: () => browserPane.settingChanged(),
  effectiveCodexModels, claudeModels: () => claudeModelList(), AGENTS, MODES, EFFORT_RE, HOME, DEFAULT_CWD_ENV, ENV_TIMEOUT_MS,
});
// the window's commit settings for auto-push (studio/vcs/studio-catalog.js runAutoPush reads versions.commitCredit)
if (versions) versions.commitCredit = () => sessions.settings.commit || {};
// an auto-push that still failed after its retry is shown in every open window, not only kept in the push log
if (versions) versions.onAutoPushFail = x => broadcast('autopush.failed', { folder: x.folder || '', project: x.project || '', error: String(x.error || '').slice(0, 300), retried: !!x.retried });
const modelChoices = createModelChoices({
  claudeModelList: () => claudeModelList(), effectiveCodexModels, codexLevelUnion, effectiveAgyModels,
});
// The models' settings tool (agentchat `settings`): the keys above, described, checked and applied by agent-settings.js.
const agentSettings = require('./agent-settings').createAgentSettings({
  get sessions() { return sessions; }, saveSessions: () => saveSessions(), norm, defaultsOf, applySetting, setInstructions, setConvRole, setConvReview, setConvFlags, setConvName,
  models: modelChoices,
  contextResetLimit: () => live.current.contextResetLimit(), snapshotsOn: () => snapshotsOn(), turnTimeoutMin: () => Math.round(turnTimeoutMs() / 60000),
  isDir: p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } },
  resolveConversation: (ref, mine) => resolveConversation(ref, null, mine), findConversation: root => findConversation(root),
});
// ---------- one message sent to several models at once is one conversation ----------
const { sendBatch, forgetBatches, sharedConversationOf, mergeNote, linkConversations, splitSends } =
  require('./conversation-batches').createConversationBatches({
    AGENTS, STATE_DIR, sessions, skey, rootOf, saveSessions, refresh, cache, norm, stripContext,
  });

// The registry opens before conversation discovery. Session links also need the running jobs.
const {
  projEnv, resolveProject, markBranchSession, linkSession, convProjectOf, scheduleHookMap, writeHookMapNow, startProjectRecords,
} = createProjectRecords({
  registry, versions, STATE_DIR, turnCtx, sessions, jobs, fileJournal, jobRoot, rootOf, norm, rememberAccount: job => accounts.remember(job),
  getClaudeIds: () => getClaudeIds(), saveSessions, broadcast, conversationList,
});

// Usage reports share the same entries as conversation discovery and message forwarding.
const usageInputs = {
  getUsageLog, getClaudeIds: () => getClaudeIds(),
  claudeModelName, asAgent, getChildUsage, claudeSubs, codexModelOf,
  getLimitsReport: root => Object.fromEntries(AGENTS.map(agent => {
     const id = accounts.limitFor(agent, root);
     if (id !== 'auto') return [agent, limitView(limits[agent + ':' + id]) || null];
     if (agent === 'codex') return [agent, limitView(codexLimitsFromRollouts())];
     if (agent === 'claude') {
       claudeLimitsRefresh();
       return [agent, limitView(limits.claude, { refresh: claudeLimitState() })];
     }
     agyLimitsRefresh();
     return [agent, limitView(limits.antigravity)];
   })),
};
const { claudeUsage, codexUsage, agyUsage } = createUsage(usageInputs);
const { limits, noteLimits, epochIso, limitView, limitLine, availability, modelsSummary } = require('./subscription-limits').createSubscriptionLimits({
  accountOf: (agent, root) => accounts.limitFor(agent, root),
  STATE_DIR, LIMITS_FILE, broadcast, T, AGENTS, running, getSettings: () => sessions.settings, agentLimitsOf, hasAgentAvailable,
});
const accounts = require('./ai-accounts').createAccounts({
  broadcast, profiles, STATE_DIR, LOG, jobs, sessions, jobRoot, membersOf, rootOf, saveSessions, refresh,
  limits, noteLimits, limitView, holdWork, spawnModel, cleanChildEnv, resetAgy,
  bins: { claude: CLAUDE_BIN, codex: CODEX_BIN, antigravity: AGY_BIN },
});
const { noteCodexLive, codexLimitsFromRollouts } = require('./codex-limits').createCodexLimits({
  CODEX_SESSIONS, readTail, num, epochIso, limits, noteLimits, T,
});
const { normalizeClaudeLimits, claudeLimitsRefresh, claudeLimitState, CLAUDE_LIMIT_IDLE } = require('./claude-limits').createClaudeLimits({
  CLAUDE_BIN, CLAUDE_STATE_JSON: path.join(process.env.CLAUDE_CONFIG_DIR || HOME, '.claude.json'),
  LIMITS_FILE, limits, epochIso, isRestarting,
  spawnModel, helperDir, cleanChildEnv, noteLimits, recordUsage, claudeUsage, T,
});
timers.startClaudeLimits(claudeLimitsRefresh, CLAUDE_LIMIT_IDLE);
// Tool policy and request validation stay with the callers.
const approvals = require('./approvals').createApprovals({
  jobs, getSettings: () => sessions.settings, rootOf, saveSessions, broadcast, T,
});
const {
  askTool, approvalAsk, approvalSummary, approvalDecide, pendingApprovals, approvalsOf,
  revokeCodex, forgetCodexSessions,
} = approvals;
// The CLI reports update state when a job is checked and calls pump when the update ends.
const { enqueue, pump, queuedView, preemptJob } = require('./job-queue').createJobQueue({
  accounts, AGENTS, jobs, running, queues, jobRoot, getSettings: () => sessions.settings,
  isClaudeUpdating: () => isClaudeUpdating(), startJob: job => live.startJob(job),
  approvalsOf, approvalDecide, broadcast, T,
});
// Claude CLI discovery and automatic updates share the live queue and restart state.
const {
  localClaude, claudeModelList, claudeCliState, claudeNoteModel, claudeProbe, claudeUpdate,
  getClaudeIds, isClaudeUpdating, CLAUDE_PROBE_RETRY,
} = createClaudeCli({
  STATE_DIR, CLAUDE_BIN, spawnModel, cleanChildEnv, helperDir, recordUsage, claudeUsage,
  broadcast, isRestarting, claudeLimitState, busyReason, holdWork, pump, T,
});
const { probeStart, updateCheck, updateStart } = timers.claudeTiming();
timers.repeatAfter(claudeProbe, probeStart, CLAUDE_PROBE_RETRY);
// The context reset setting is read at request time, after context-continuation is initialized.
const { ctxLive, ctxCodex, ctxFinish, ctxView } = require('./context-monitor').createContextMonitor({
  file: path.join(STATE_DIR, 'context-windows.json'), jobs, jobRoot, turnCtx,
  contextResetLimit: () => live.current.contextResetLimit(), findConversation, broadcast,
  CLAUDE_BIN, isRestarting, helperDir, spawnModel, cleanChildEnv, recordUsage, claudeUsage,
});
timers.repeatAfter(claudeUpdate, updateStart, updateCheck);
timers.primeAntigravity({ AGY_BIN, agyModels, agyLimitsRefresh });
const { askHaiku, maybeAutoName, summarize } = require('./conversation-helpers').createConversationHelpers({
  accounts, helperDir, spawnModel, CLAUDE_BIN, cleanChildEnv, noteLimits, normalizeClaudeLimits, recordUsage, claudeUsage,
  getSessions: () => sessions, getEntries: () => cache.entries, rootOf, findConversation, refresh, stripContext, byLang, saveSessions, broadcast,
  membersOf, transcriptOf, holdWork, T, AGENTS, NAME,
});
// Keep branch jobs on the same ID sequence and queue as other turns.
const { workBranch } = require('./work-branch').createWorkBranch({
  versions, T, NAME, broadcast, hasAgentAvailable, availability, agentLimitsOf, jobRoot, lastChoiceFor,
  EFFORT_RE, findConversation, byLang, CONTEXT_END, attachToConversation, enqueue, approvalAsk,
  nextJobId,
});

const { reviewDefault, maybeAutoReview } = require('./auto-review').createAutoReview({
  sessions, rootOf, AGENTS, NAME, byLang, CONTEXT_END, lastChoiceFor,
  nextJobId,
  broadcast, T, later, refresh, attachToConversation, enqueue,
});

// These long-lived services can finish a job after a new generation has taken over.
const finishJob = (job, result) => live.finishJob(job, result);
const debateService = require('./debates').createDebates({
  getSessions: () => sessions, getJobs: () => jobs, getQueues: () => queues,
  nextJobId,
  T, byLang, NAME, other, membersOf, findConversation, attachToConversation,
  saveSessions, broadcast, enqueue, later, finishJob,
});
const { debates } = debateService;
const teamService = require('./teams').createTeams({
  getSessions: () => sessions, getJobs: () => jobs, getQueues: () => queues,
  nextJobId,
  T, byLang, NAME, AGENTS, findConversation, lastAgentOf, lastChoiceFor, defaultCwd,
  attachToConversation, broadcast, enqueue, later, finishJob,
});
const { teamRuns } = teamService;

// ---------- schedules: run a prompt at set times (Korean time), plus a daily digest of the shared log written by Haiku ----------
const schedules = require('./schedules').createSchedules({
  getSessions: () => sessions, getCache: () => cache, isRestarting,
  nextJobId,
  LOG, T, byLang, asAgent, asMode, attachToConversation, saveSessions,
  broadcast, enqueue, kstDay, refresh, conversationList, holdWork, askHaiku, AGENTS, NAME,
});
const { MISSED_CHOICES, tickSchedules } = schedules;
timers.startScheduleChecks(tickSchedules);

// ---------- conversation deletion (POST /api/delete) ----------
const { deleteConversation, purgePending } = require('./conversation-purge').createConversationPurge({
  accounts, sessions, jobs, debates, teamRuns, underWayRoot, cache, convNameCache, terminals, turnCtx, registry,
  rootOf, jobRoot, membersOf, pendingApprovals, conversationList, forgetCodexSessions, forgetBatches,
  saveSessions, rebuild, refresh, broadcast, holdWork, isDeleted, stepsFile: id => live.current.stepsFile(id), writeHookMapNow, T,
  LOG, LOG_DIR, LOG_BASE, TURN_FILES, UPLOAD_DIR,
});
timers.schedulePendingCleanup(sessions, purgePending);

function workRemoteOk(req) { return isLoopback(req) || process.env.WORK_ALLOW_REMOTE === '1'; }
// Command workers use the local MCP connection for their entire lifetime.
const leadBins = { claude: CLAUDE_BIN, codex: CODEX_BIN, antigravity: AGY_BIN };
function leadAvailable(agent) {
  const bin = leadBins[agent];
  return !!(bin && (fs.existsSync(bin) || (!path.isAbsolute(bin) && require('../studio/ops/studio-bins').findBin(bin))));
}
// A local lead cannot run a NAS fallback or a model reported by another PC.
const leadChoices = createModelChoices({
  claudeModelList: localClaude.current, effectiveCodexModels: localCodex.current,
  codexLevelUnion: () => [], effectiveAgyModels: () => leadAvailable('antigravity') ? agyModels() : [],
});
async function refreshLeadModels(force = false, only) {
  const needs = a => (!only || only === a) && leadAvailable(a);
  await Promise.all([
    needs('claude') && !isClaudeUpdating() && localClaude.refresh(force),
    needs('codex') && localCodex.refresh(force),
    needs('antigravity') && refreshAgyModels(force),
  ]);
}
const windowStatus = createWindowStatus({
  json, windowEvents, AGENTS, LOG, LAN, PORT, sessions, norm, defaultCwd, instructionsFor,
  cache, refresh, running, queues, jobRoot, queuedView, pendingApprovals, busyReason,
  bins: leadBins, leadAvailable,
  refreshCodexModels, modelChoices, claudeCliState, hasAgentAvailable,
  access, terminals, browserPane, reviewDefault, turnTimeoutMs,
});

const AGY_PRINT = process.env.AGY_PRINT === '1';
const sequences = { team: 0, debate: 0 };
// A live update may arrive between two requests for the same file.
const uploadTransfers = new Map();
const live = require('./live-reload').createLiveReload({ APP_ROOT, buildGeneration, holdWork, isRestarting });

// Only per-request and per-turn factories belong here. The host above owns all
// listeners, timers, mutable collections, credentials and database handles.
// At startup require is the ordinary loader. A live update uses a private copy
// of this exact set of modules, without evicting modules held by active work.
function buildGeneration(require, assets, live, initial) {
  const { createJobRoutes, createUploads } = require('./job-routes');
  const { createAgentRoutes, settingsToolOn, hiddenConversations } = require('./agent-routes');
  const uploads = createUploads(UPLOAD_DIR, { transfers: uploadTransfers, holdWork });
  const { validAttachment } = uploads;
  // the terminal tool goes to the same turns as the settings tool, and only when this PC can start a terminal
  function termToolOn(job) { return terminals.on && settingsToolOn(job); }
  const { createCliRecords, createCliEvents, toolSummary } = require('./cli-events');
  const cliRecords = createCliRecords({ versions, turnCtx });
  const { versionEvent, versionToolResult } = cliRecords;
  const turnFiles = require('./turn-files').createTurnFiles({
    TURN_FILES, AUTO_EXCLUDES, versions, fileJournal, versionEvent,
  });
  const { recordTurnFiles, turnFilesFor } = turnFiles;
  // the models' browser tool goes where the settings tool goes (turns the user sent), when this PC has a browser
  const browserToolOn = job => browserPane.available && settingsToolOn(job);
  const turnSteps = require('./turn-steps').createTurnSteps({
    STATE_DIR, getTurnCtx: () => turnCtx, getVersions: () => versions,
    broadcast, claudeSubs, claudeModelName, claudeSubFiles, jobRoot, toolSummary, versionToolResult, T,
  });
  const { stepsFile, recordTurnSteps } = turnSteps;
  const userPrompts = require('./user-prompts').createUserPrompts({ broadcast, steps: turnSteps, jobRoot, findConversation });
  const { createAgyPolicy, createAgyAcp, AGY_CREDITS_MSG } = require('./agy-acp');
  const { agyPrintFor, agyCreditsOn } = createAgyPolicy({ HOME, AGY_PRINT });

  const { createTurnNotes, createTurnRunner } = require('./turn-runner');
  const { preStartNote, flushPreNotes } = createTurnNotes(broadcast);
  const { tcToolOn, contextResetLimit, maybeStartFresh, prepareCross, turnQuery } =
    require('./context-continuation').createContextContinuation({
      turnCtx, sessions, rootOf, membersOf, findConversation, preStartNote, T, transcriptOf, cache, byLang, NAME,
      getHiddenConvs: root => hiddenConversations(conversationList, root),
      hasAgentChatMcp: () => fs.existsSync(AGENTCHAT_MCP),
    });
  const command = require('./command-workers').createCommand({
    jobs, queues, running, getSettings: () => sessions.settings, nextJobId, enqueue,
    finishJob: live.finishJob, modelChoices: leadChoices, hasAgentAvailable: leadAvailable, availability, broadcast, messaging,
    refreshModels: refreshLeadModels, applyDefaults,
  });
  const { finishJob } = require('./turn-completion').createTurnCompletion({
    accounts, command, userPrompts,
    sessions, skey, stripContext, markBranchSession, toolsHeadVer, linkSession, saveSessions,
    approvalsOf, approvalDecide, versions, AUTO_EXCLUDES, fileJournal, jobRoot,
    recordTurnFiles, recordTurnSteps, recordUsage, ctxFinish, turnCtx, tcToolOn,
    snapshotStore, saveSnapshots, flushPreNotes, broadcast, running, messenger, pump,
    maybeAutoReview, refresh, maybeAutoName, jobs,
  });

  const { shouldUseWorker, runRemoteTurn } = require('./remote-turn').createRemoteTurn({
    cluster, remoteTaskJobs, versions, fileJournal, NAME, PORT, LOG,
    jobRoot, rootOf, membersOf, transcriptOf, byLang, CONTEXT_END, refresh, broadcast, finishJob,
  });

  // ---------- conversation tools for the models (agentchat-mcp.js): look at other conversations, hand work over, leave notes ----------
  const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;
  const { buildCommand, codexToolArgs, agyMcpServers } = require('./agent-command').createAgentCommand({
    CLAUDE_BIN, AGY_BIN, CODEX_BIN, APPROVAL_MCP, AGENTCHAT_MCP, PORT, IMAGE_TYPES,
    jobKey, projEnv, shouldVersion, tcToolOn, settingsToolOn, termToolOn, browserToolOn, agyPrintFor,
  });
  const { startAgyAcp, agyUpdate } = createAgyAcp({
    launch: { AGY_BIN, PORT, IMAGE_TYPES, spawnModel, cleanChildEnv, jobKey, projEnv },
    session: { agyMcpServers, agyCreditsOn, agyLimitsRefresh, noteAgySessionModels, agyUsage, linkSession },
    turn: { broadcast, finishJob, turnTimeoutMs, timeoutLabel, versionEvent, versionToolResult },
    approvals: { approvalsOf, approvalDecide, askTool, validAttachment },
    files: turnFiles, steps: turnSteps,
  });
  const { handleLine, codexTool, claudeFinal } = createCliEvents({
    userPrompts, broadcast, finishJob, linkSession, timeoutLabel, ctxLive, claudeSubs, claudeNoteModel, agyUpdate,
    records: cliRecords, steps: turnSteps, files: turnFiles, fileJournal,
    usage: { claudeUsage, agyUsage, codexUsage },
    limits: { agyLimitsRefresh, noteCodexLive, noteLimits, normalizeClaudeLimits, limitLine },
    approvals: { approvalsOf, approvalDecide },
  });
  const { startCliProcess } = require('./cli-process').createCliProcess({
    spawnModel, cleanChildEnv, PORT, jobKey, projEnv, turnTimeoutMs, timeoutLabel,
    handleLine, broadcast, finishJob, claudeFinal, claudeUsage,
  });

  // App-server is optional. Both turn recording and launch use the actual runner.
  const codexAdapter = require('./codex-adapter').createCodexAdapter({
    launch: { CODEX_BIN, PORT, IMAGE_TYPES, turnTimeoutMs, codexToolArgs, cleanChildOverrides, jobKey, projEnv },
    broadcast, linkSession, shouldVersion, codexTool, ctxCodex, noteCodexLive, finishJob,
    onMissingRollout: (job, prompt) => recoverCodexResume(job, prompt),
    records: cliRecords, steps: turnSteps, files: turnFiles, fileJournal, terminals, approvals, userPrompts,
  });
  let codexRunner = null;
  try {
    codexRunner = require('./codex-appserver.js').createCodexAppServer(codexAdapter);
  } catch (e) {
    if (!initial) throw e;
    console.error('codex-appserver.js를 읽지 못했습니다. Codex는 exec 방식으로 실행합니다:', e.message);
  }

  const { beginTurnRecords, recoverCodexResume } = require('./turn-recording').createTurnRecording({
    versions, shouldVersion, sessions, teamRuns, debates, codexRunner, fileJournal, turnCtx,
    APP_ROOT, AUTO_EXCLUDES, roleFor, instructionsFor, toolsHeadVer, byLang, jobRoot, preStartNote,
    membersOf, transcriptOf, composePrompt, jobs,
    getHiddenConvs: root => hiddenConversations(conversationList, root),
  });
  const { startJob } = createTurnRunner({
    accounts, command,
    running, broadcast, finishJob, flushPreNotes, sessions,
    setup: { refreshCodexModels, applyDefaults, resolveProject, effortModel, maybeStartFresh, prepareCross },
    records: { versions, shouldVersion, beginTurnRecords, snapshotsOn, takeSnapshot },
    buildCommand, composePrompt, shouldUseWorker, runRemoteTurn, codexRunner, startCliProcess,
    antigravity: { agyCreditsOn, AGY_CREDITS_MSG, startAgyAcp, AGY_PRINT },
  });

  const { PAGE, pageAssets, i18nScript } = assets;
  // The ledger and active turns stay with the host. Each new report uses this
  // generation's validated rates, even for usage recorded before the update.
  const { usageReport, accountUsage } = createUsage({ ...usageInputs, rates: require('./usage-rates').createRates() });
  const clusterRoutes = require('./cluster-routes').createClusterRoutes({
    cluster, versions, remoteTaskJobs, WEB_DIR, isLoopback, workRemoteOk, json, readBody,
    handleLine: live.handleLine, broadcast, approvalAsk, approvalSummary, askTool, userPrompts,
  });

  const versionRoutes = require('./version-routes').createVersionRoutes({
    WEB_DIR, PORT, STUDIO_PAGE, versions, fileJournal, nasBackups, cluster,
    workRemoteOk, isLoopback, fileView, authed, isHttps, json, readBody, holdWork,
    membersOf, rootOf, jobs, nextJobId, enqueue,
  });

  const historyRoutes = require('./history-routes').createHistoryRoutes({
    json, readBody, pageBuild: live.pageBuild, NAME, norm, workRemoteOk, isLoopback, fileView,
    conversations: { sessions, rootOf, membersOf, findConversation, conversationList, summarize },
    log: { cache, refresh, isDeleted, getUsageLog, usageReport, turnQuery, ctxView },
    children: { claudeSubFiles, claudeModelName, codexChildren, readWorkPage },
    steps: turnSteps, jobs, jobRoot, versions, fileJournal, turnFilesFor, snapshotStore, snapshotsOn, git,
  });
  const geminiWeb = require('./gemini-web').createGeminiWeb({
    json, readBody, isLoopback, isHttps, chromeLogin: access.chromeLogin, browserPane,
    remoteAllowed: () => !!sessions.settings.sidePane?.remoteBrowser,
    findConversation, cache, refresh, broadcast, LOG,
    extensionZip: require('./chrome-extension-zip').extensionZip,
    workspace: {
      blocked: [APP_ROOT, path.dirname(LOG), ...blockedDirs],
      attachToConversation, lastChoiceFor, agentLimitsOf, nextJobId, enqueue, queues,
      finishJob: live.finishJob, hasAgentAvailable, availability, turnQuery, turnsOf: messaging.turnsOf,
    },
  });
  const agentRoutes = createAgentRoutes({
    command, geminiWeb, blockedDirs,
    json, readBody, safeEq, isLoopback, validAttachment, broadcast, versions, workBranch, turnQuery,
    jobs, queues, nextJobId, enqueue, finishJob: live.finishJob, refresh, findConversation, conversationList,
    approvals, messaging, userPrompts,
    models: { AGENTS, NAME, EFFORT_RE, availability, modelsSummary, hasAgentAvailable, refreshCodexModels },
    tools: { termToolOn, terminals, agentSettings, browserToolOn, browserPane },
  });

  const jobRoutes = createJobRoutes({
    command, isLoopback,
    json, readBody, broadcast, uploads, jobs, queues, nextJobId, enqueue, preemptJob, finishJob: live.finishJob,
    conversations: { sessions, skey, cache, refresh, rootOf, membersOf, findConversation, sendBatch, sharedConversationOf },
    messaging,
    models: { AGENTS, asAgent, asMode, EFFORT_RE, refreshCodexModels, supportsEffort, defaultsOf },
    folders: { defaultCwd, norm, versions, shouldVersion, registry },
  });

  const collaborationRoutes = require('./collaboration-routes').createCollaborationRoutes({
    json, readBody, sessions, saveSessions, rootOf, refresh, findConversation, defaultCwd,
    AGENTS, asAgent, other, asMode, EFFORT_RE, setConvRole, setConvReview,
    schedules, teams: teamService, debates: debateService, sequences,
  });

  const projectRoutes = require('./project-routes').createProjectRoutes({
    json, readBody, APP_ROOT, registry, turnCtx, rootOf, conversationList, convProjectOf, scheduleHookMap,
    versions, shouldVersion, takeSnapshot, restoreSnapshot, git, isLoopback, fileView,
  });

  const conversationRoutes = require('./conversation-routes').createConversationRoutes({
    json, readBody, isLoopback, sessions, saveSessions, broadcast, rootOf, findConversation, skey, defaultCwd,
    AGENTS, asAgent, refreshCodexModels, applySetting, setInstructions, setConvFlags, setConvName,
    deleteConversation, openElsewhere, splitSends, linkConversations, mergeNote,
  });

  const handleRequest = createHandler({
    accounts: (req, res) => accounts.handle(req, res, { readBody, json, isLoopback, findConversation, usage: accountUsage }),
    access, isLoopback, busyReason, restartBlocker, scheduleExit, live,
    pageAssets, i18nScript, PAGE, fileView, terminals, browserPane,
    clusterRoutes, versionRoutes, historyRoutes, windowStatus, agentRoutes,
    jobRoutes, collaborationRoutes, projectRoutes, conversationRoutes,
  });

  if (!initial && typeof codexRunner?.run !== 'function') throw new Error('Missing Codex runner');
  return { startJob, finishJob, handleLine, handleRequest, stepsFile, turnFilesFor, contextResetLimit, assets };
}

startListeners({
  address, proxy, handleRequest: live.handleRequest, reqTrust, lanAddresses,
  startup: { LOG, CLAUDE_BIN, CODEX_BIN, AGY_BIN, AGY_PRINT, defaultCwd, TOKEN_FILE, LOGIN_GLOBAL_LIMIT },
  onReady() {
    // A local desktop supervisor can subscribe before starting the server.
    // No update path, code or release source is accepted over HTTP.
    require('node:diagnostics_channel').channel('acc-studio.server.ready').publish({ live });
    if (versions) setImmediate(() => checkStudioProjects(versions, cluster));
    void startProjectRecords();
  },
});
