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
const fs = require('fs');
const os = require('os');
const path = require('path');
const APP_ROOT = path.resolve(__dirname, '..', '..');
const CODE_ROOT = require('./host-image').bootRoot(APP_ROOT);
// Rebind this entry's CommonJS parameter only. Do not clear or replace
// require.cache. The unmodified installation is still the update source.
require = require('node:module').createRequire(path.join(CODE_ROOT, 'src/server/live-view.js'));
const { listenAddress, proxyOptions, startListeners } = require('./server-listeners');
const { spawn } = require('child_process');
const { createCliRuntime } = require('./cli-runtime');
const { CONTEXT_END, byLang } = require('./prompts');
const { num, kstDay } = require('./usage');
const { claudeModelName, createClaudeCli } = require('./claude-cli');
const { createSnapshots } = require('./snapshots');
const { readTail, stripContext } = require('./conversations');
const { timed } = require('./service-timing');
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
require('./host-image').installDefaults(APP_ROOT, CODE_ROOT);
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
const { createWindowEvents } = require('./window-events');
const { lanAddresses } = require('./window-status');
const jobs = new Map();
const windowEvents = createWindowEvents({ versions, jobs, journal: LOG });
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
const { AGENTS, NAME, asAgent, asMode, other, createModelChoices } = require('./model-choices');
const INTERNAL_DIR = /[\\/]OpenAI[\\/]Codex[\\/]/i;

const {
  CLAUDE_BIN, CODEX_BIN, AGY_BIN, HELPER_FALLBACK, helperDir, APPROVAL_MCP, AGENTCHAT_MCP,
  spawnModel, cleanChildEnv, cleanChildOverrides, jobKey,
} = createCliRuntime({ HOME, LOG, APP_ROOT: CODE_ROOT });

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
const restartState = { restarting: false };
const { json, readBody, isRestarting } = require('./window-http').createWindowHttp(restartState);
const access = createWindowAccess({
  APP_ROOT, STATE_DIR, LAN, TRUST_PROXY, TUNNEL_PORT, reqTrust,
  themeVars: () => live.windowAssets.themeVars(), json, readBody,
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
const { LOG_DIR, LOG_BASE, cache, isDeleted, rebuild, refresh: refreshLog, rotateIfNeeded } = require('./shared-log').createSharedLog({
  LOG, T, getDeleted: () => sessions.deleted,
});
const refresh = timed('journal.refresh', refreshLog);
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

const {
  claudeSubs, claudeSubFiles, getUsageLog, recordUsage, codexModelOf, getChildUsage, codexChildren, readWorkPage,
  conversationList, findConversation,
} = require('./conversation-services').openConversationServices({
  getSessions: () => sessions, getRunning: () => running, cache, STATE_DIR, USAGE_FILE, CODEX_SESSIONS,
  num, broadcast, kstDay, AGENTS, profileFolders, CLAUDE_PROJECTS, CODEX_INDEX, importHome,
  LOG, HELPER_FALLBACK, INTERNAL_DIR, norm, refresh, isDeleted, rootOf, claudeAppLinks, claudeModelName, convNameCache,
});

// Long-lived services resolve the current policy at the time of use.
// Jobs capture their own generation before the first asynchronous step.
const fmtTurn = (...args) => live.current.prompts.fmtTurn(...args);
const transcriptOf = (...args) => live.current.prompts.transcriptOf(...args);
const defaultCwd = (...args) => live.current.settings.defaultCwd(...args);
const claudeUsage = (...args) => live.current.reports.claudeUsage(...args);
const enqueue = job => live.current.queue.enqueue(job);
const pump = () => live.current.queue.pump();

const WEB_DIR = path.join(CODE_ROOT, 'web');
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
const { holdWork, later, busyReason, underWayRoot, restartBlockerAsync: restartBlocker, scheduleExit } =
  require('./restart-guard').createRestartGuard({ jobs, T, entry: __filename, appRoot: APP_ROOT });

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

// the window's commit settings for auto-push (studio/vcs/studio-catalog.js runAutoPush reads versions.commitCredit)
if (versions) versions.commitCredit = () => sessions.settings.commit || {};
// an auto-push that still failed after its retry is shown in every open window, not only kept in the push log
if (versions) versions.onAutoPushFail = x => broadcast('autopush.failed', { folder: x.folder || '', project: x.project || '', error: String(x.error || '').slice(0, 300), retried: !!x.retried });
const modelChoices = createModelChoices({
  claudeModelList: () => claudeModelList(), effectiveCodexModels, codexLevelUnion, effectiveAgyModels,
});
// ---------- one message sent to several models at once is one conversation ----------
const { sendBatch, forgetBatches, sharedConversationOf, mergeNote, linkConversations, splitSends } =
  require('./conversation-batches').createConversationBatches({
    AGENTS, STATE_DIR, sessions, skey, rootOf, saveSessions, refresh, cache, norm, stripContext,
  });

// The registry opens before conversation discovery. Session links also need the running jobs.
const {
  projEnv, resolveProject, markBranchSession, linkSession, convProjectOf, scheduleHookMap, writeHookMapNow, startProjectRecords, needsRecordSeed,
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
const AGY_PRINT = process.env.AGY_PRINT === '1';
const sequences = { team: 0, debate: 0 };
// A live update may arrive between two requests for the same file.
const uploadTransfers = new Map();
// This is the single owner of durable state, callbacks and external resources.
// A standby shares the host without re-running any boot or recovery code.
const geminiState = { links: new Map(), recent: new Map(), calls: new WeakMap(), account: null };
const host = Object.freeze({
  APP_ROOT, claudeModelName, stripContext, timed, i18n, T, PORT, LAN, LOG, STATE_DIR, UPLOAD_DIR, versions,
  fileJournal, turnCtx, registry, shouldVersion, STUDIO_PAGE, nasBackups, jobs, windowEvents, broadcast,
  cluster, remoteTaskJobs, HOME, DEFAULT_CWD_ENV, ENV_TIMEOUT_MS, timeoutLabel, AGENTS, NAME, asAgent, asMode,
  other, CLAUDE_BIN, CODEX_BIN, AGY_BIN, APPROVAL_MCP, AGENTCHAT_MCP, spawnModel, cleanChildEnv,
  cleanChildOverrides, jobKey, safeEq, isLoopback, isHttps, restartState, access, authed, noteAgySessionModels,
  agyLimitsRefresh, refreshCodexModels, effectiveCodexModels, hasAgentAvailable, cache, isDeleted, refresh,
  sessions, saveSessions, norm, skey, rootOf, membersOf, openElsewhere, claudeSubs, claudeSubFiles,
  getUsageLog, recordUsage, codexChildren, readWorkPage, conversationList, findConversation, enqueue, pump,
  WEB_DIR, queues, running, nextJobId, messaging, jobRoot, lastChoiceFor, attachToConversation, agentLimitsOf,
  messenger, resolveConversation, holdWork, later, busyReason, restartBlocker, scheduleExit, TURN_FILES,
  AUTO_EXCLUDES, fileScope, blockedDirs, terminals, browserPane, git, snapshotsOn, snapshotStore,
  saveSnapshots, takeSnapshot, restoreSnapshot, modelChoices, sendBatch, sharedConversationOf, mergeNote,
  linkConversations, splitSends, projEnv, resolveProject, markBranchSession, linkSession, convProjectOf,
  scheduleHookMap, usageInputs, noteLimits, limitLine, availability, modelsSummary, accounts, noteCodexLive,
  normalizeClaudeLimits, approvals, askTool, approvalAsk, approvalSummary, approvalDecide, pendingApprovals,
  approvalsOf, revokeCodex, claudeModelList, claudeCliState, claudeNoteModel, isClaudeUpdating, ctxLive,
  ctxCodex, ctxFinish, ctxView, maybeAutoName, summarize, debateService, debates, teamService, teamRuns,
  schedules, MISSED_CHOICES, deleteConversation, workRemoteOk, leadBins, leadAvailable, leadChoices,
  refreshLeadModels, AGY_PRINT, sequences, uploadTransfers, geminiState,
});
function buildGeneration(load, assets, live, initial, sourceHash) {
  return load('./server-generation').buildServer(load, host, assets, live, initial, sourceHash);
}
const live = require('./live-reload').createLiveReload({
  APP_ROOT, bootRoot: CODE_ROOT, installable: false, buildGeneration, holdWork, isRestarting,
  probe: require('./generation-probe').probeGeneration,
  rescueJob: require('./generation-router').createRescue({
    running, jobs, approvalsOf, approvalDecide, broadcast, pump, messenger, accounts, T,
  }),
});

// A fresh profile must finish assigning existing conversations before
// the first request. A previously migrated profile can listen immediately.
function listen() {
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
}
const indexReady = conversationList.warming?.();
if (indexReady && needsRecordSeed()) indexReady.then(listen);
else listen();
