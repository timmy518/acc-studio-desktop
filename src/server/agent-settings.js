'use strict';
// Window settings for the models: the agentchat tool `settings` (hooks/agentchat-mcp.js -> POST /api/agent/settings).
// The values the ⚙ panel, the fixed-instruction panel and a conversation's menu change, read and changed by key, so a model told
// "Codex 기본 모델을 바꿔줘" does not have to hunt for API routes (the user's request, 2026-12-09).
// - Allowed values are the ones the screen can show (the screen is the spec): a value the screen cannot display is refused.
// - Permission, the same rule as work_branch: read-only and plan turns only read; safe turns ask an approval card for each change;
//   auto turns change at once, except keys marked `ask`, which change what later prompts carry or how turns may act (the default
//   permission, the Codex runner, fixed instructions, role and review prompts, the delegation limits); remote input still needs a local grant for a remote turn.
//   The caller (live-view.js) asks; this module only describes, checks and applies.
// - Changes go through the same functions as the page's routes, so a value set here is exactly what the page would have stored.

const { T } = require('./i18n');
const { PARALLEL_CHOICES, parallelSetting } = require('./window-settings');
const { parseOwner } = require('../studio/vcs/coauthors');
const AGENTS = ['claude', 'codex', 'antigravity'];
const AGENT_NAME = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const MODE_NAME = { safe: '안전 · 명령은 물어봄', auto: '자동 · 위험한 것만 검토', bypass: '권한 무시 · 아무것도 묻지 않음', readonly: '읽기만', plan: '계획만' };
const { MODEL_TOKEN } = require('./model-choices');
const REVIEW_MODEL_RE = /^[a-z0-9.\-]{0,40}$/i;     // what /api/review keeps for a reviewer's model

// Areas the tool does not change: they are lists of things (or live in the browser) and stay on the screen.
const NOT_COVERED = [
  '예약·다이제스트 (도구 ▾ → 예약)', '팀 (도구 ▾ → 팀)', '토론 시작 (입력줄 옵션)', '프로젝트 등록·지정 (도구 ▾ → 프로젝트)',
  '자동 백업·암호 금고 (도구 ▾ → 자동 백업)', 'Codex 「항상 허용」 목록 (⚙ → Codex)', '완료 알림·입력줄에서 고른 모델 (각 브라우저에 저장)',
];

function createAgentSettings(d) {
  const S = () => d.sessions.settings;
  const ins = () => S().instructions || {};
  const folderIns = c => (c.conv && c.conv.cwd && (ins().folders || {})[d.norm(c.conv.cwd)]) || null;
  const keys = [];
  const add = k => keys.push({ scope: 'window', applies: '바로', ...k });

  // ---- model lists: the same ones the ⚙ panel offers; an empty list (tool not installed) means any well-formed name ----
  const slugOf = x => (x && typeof x === 'object' ? String(x.slug != null ? x.slug : x.id || '') : String(x || ''));
  function modelChoices(a) {
    const m = d.models() || {};
    const list = (m[a] || []).map(slugOf);
    if (!list.filter(Boolean).length) return null;
    return [...new Set(['', ...list])];
  }
  function modelLabels(a) {
    const out = { '': '도구 기본값' };
    for (const x of ((d.models() || {})[a] || [])) if (x && typeof x === 'object' && x.slug) out[x.slug] = x.name || x.slug;
    return out;
  }
  // Use the same effective model as the composer and settings panel.
  function effortChoices(a, model) {
    const m = d.models() || {};
    const slug = model || (d.defaultsOf()[a] || {}).model;
    const hit = (m[a] || []).find(row => slug ? row.slug === slug : a === 'claude' ? !row.slug : row.isDefault);
    if (Array.isArray(hit?.levels)) return ['', ...hit.levels];
    if (a === 'claude') return ['', ...(m.claudeEfforts || [])];
    return ['', ...(m.codexLevels || []).filter(level => level !== 'persistent')];
  }

  // ---- window settings (⚙) ----
  for (const a of AGENTS) {
    add({ key: `defaults.${a}.model`, label: `${AGENT_NAME[a]} 기본 모델`, type: 'enum', choices: () => modelChoices(a), labels: () => modelLabels(a), free: MODEL_TOKEN,
      applies: '모델을 「기본」으로 둔 다음 요청부터', note: '예약·자동 검토·팀·위임 중 모델을 따로 정하지 않은 것에도 쓰인다',
      get: () => (d.defaultsOf()[a] || {}).model || '', set: v => d.applySetting({ defaults: { [a]: { model: v } } }) });
    if (a !== 'antigravity') add({ key: `defaults.${a}.effort`, label: `${AGENT_NAME[a]} 기본 강도`, type: 'enum', choices: () => effortChoices(a), labels: () => ({ '': '도구 기본값' }),
      applies: '강도를 「기본」으로 둔 다음 요청부터', get: () => (d.defaultsOf()[a] || {}).effort || '', set: v => d.applySetting({ defaults: { [a]: { effort: v } } }) });
  }
  add({ key: 'defaults.agent', label: '창을 처음 열었을 때 받는 모델', type: 'enum', choices: () => ['claude', 'codex', 'antigravity', 'both'], labels: () => ({ claude: 'Claude', codex: 'GPT (Codex)', antigravity: 'Antigravity', both: '여러 모델' }),
    applies: '창을 새로 열 때부터', get: () => d.defaultsOf().agent || 'claude', set: v => d.applySetting({ defaults: { agent: v } }) });
  add({ key: 'defaults.mode', label: '창을 처음 열었을 때 권한', type: 'enum', choices: () => ['safe', 'auto', 'bypass', 'readonly', 'plan'], labels: () => MODE_NAME, ask: true,
    applies: '창을 새로 열 때부터', get: () => d.defaultsOf().mode || 'safe', set: v => d.applySetting({ defaults: { mode: v } }) });
  add({ key: 'defaults.cwd', label: '창을 처음 열었을 때 작업 폴더', type: 'folder', applies: '창을 새로 열 때부터', note: '비우면 서버에 정해진 폴더',
    get: () => d.defaultsOf().cwd || '', set: v => d.applySetting({ defaults: { cwd: v } }) });
  add({ key: 'autoName', label: '이름 없는 새 대화에 제목 붙이기', type: 'bool', note: '대화당 Haiku 호출 1번', applies: '다음 새 대화부터',
    get: () => !!S().autoName, set: v => d.applySetting({ autoName: v }) });
  add({ key: 'lang', label: '화면 언어', type: 'enum', choices: () => ['', 'ko', 'en'], labels: () => ({ '': '자동 (서버 컴퓨터의 언어)', ko: '한국어', en: 'English' }), applies: '바로 (열린 창에는 새로고침 안내가 뜸)',
    note: '모든 기기의 화면과 서버 안내 문구의 언어. 모델에게 보내는 글과 대화 내용은 바뀌지 않는다', get: () => S().lang || '', set: v => d.applySetting({ lang: v }) });
  add({ key: 'parallel', label: '모델별 동시 실행', type: 'enum', choices: () => PARALLEL_CHOICES, labels: () => ({ unlimited: '무제한' }), note: '같은 대화·세션의 요청은 순서대로 실행',
    get: () => parallelSetting(S().parallel), set: v => d.applySetting({ parallel: v }) });
  add({ key: 'turnTimeoutMin', label: '턴 시간 제한', type: 'enum', choices: () => [0, 30, 60, 120, 180, 360, 720, 1440],
    labels: () => ({ 0: '끔', 30: '30분', 60: '1시간', 120: '2시간', 180: '3시간', 360: '6시간', 720: '12시간', 1440: '24시간' }), applies: '다음 턴부터',
    note: '한 턴이 이 시간을 넘으면 중단한다. 끔(기본)이면 제한 없이 중단 단추로만 멈춘다', get: () => d.turnTimeoutMin(), set: v => d.applySetting({ turnTimeoutMin: Number(v) }) });
  add({ key: 'missedRuns', label: '놓친 예약 실행', type: 'enum', choices: () => ['skip', '1h', '3h', '6h', '12h', '24h', 'always'],
    labels: () => ({ skip: '건너뜀', '1h': '1시간 안이면 실행', '3h': '3시간 안이면 실행', '6h': '6시간 안이면 실행', '12h': '12시간 안이면 실행', '24h': '24시간 안이면 실행', always: '늦어도 실행 (제한 없음)' }), applies: '바로',
    note: '서버가 꺼져 있어 예정 시각을 놓친 예약을, 서버가 다시 켜졌을 때 이 시간 안이면 한 번 실행한다. 예약마다 따로 정한 값이 있으면 그것을 따른다',
    get: () => S().missedRuns || 'skip', set: v => d.applySetting({ missedRuns: v }) });
  add({ key: 'contextResetTokens', label: '새 세션 기준', type: 'enum', choices: () => [0, 100000, 200000, 400000, 600000],
    labels: () => ({ 0: '끔', 100000: '10만 토큰', 200000: '20만 토큰', 400000: '40만 토큰', 600000: '60만 토큰' }), applies: '다음 턴부터',
    note: '이어가던 세션의 컨텍스트가 이보다 크면 같은 대화 안에서 새 세션으로 시작한다', get: () => d.contextResetLimit(), set: v => d.applySetting({ contextResetTokens: Number(v) }) });
  add({ key: 'snapshots', ask: v => !v, label: '턴 전 자동 스냅샷', type: 'bool', applies: '다음 턴부터', note: '파일을 바꿀 수 있는 권한의 턴 전에 작업 폴더를 git 트리로 저장',
    get: () => d.snapshotsOn(), set: v => d.applySetting({ snapshots: v }) });
  add({ key: 'codexRunner', label: 'Codex가 승인을 물을 때', type: 'enum', choices: () => ['appserver', 'exec'], labels: () => ({ appserver: '이 창의 카드로 받기', exec: '묻지 않고 거부 (예전 방식)' }), ask: true,
    applies: '다음 Codex 턴부터', get: () => (S().codexRunner === 'exec' ? 'exec' : 'appserver'), set: v => d.applySetting({ codexRunner: v }) });
  add({ key: 'reviewPrompt', label: '자동 검토 지시문', type: 'text', max: 2000, ask: true, applies: '다음 자동 검토부터', note: '비우면 기본 지시문. {who}는 검토받는 모델 이름',
    get: () => S().reviewPrompt || '', set: v => d.applySetting({ reviewPrompt: v }) });

  // ---- commits (studio/vcs/coauthors.js): who a commit credits, each user's own choice and the same for every model ----
  const C = () => S().commit || {};
  add({ key: 'commit.author', label: '커밋 작성자', type: 'enum', choices: () => ['owner', 'model'], labels: () => ({ owner: '사용자 (모델은 공동 작성자)', model: '모델 (사용자는 커미터·공동 작성자)' }), ask: true,
    applies: '다음 커밋부터', note: '기본은 사용자: 사용자가 작성자이고 그 턴의 모델이 뒤에 공동 작성자로 붙는다. 모든 모델과 자동 푸시·직접 커밋에 똑같이 적용(직접 커밋은 commit-msg 훅이 순서를 지키게 한다). 모델로 해도 여러 모델이나 출처 불명 커밋은 사용자가 작성자',
    get: () => (C().author === 'model' ? 'model' : 'owner'), set: v => d.applySetting({ commit: { author: v } }) });
  add({ key: 'commit.credit', label: '커밋에 모델을 공동 작성자로 적기', type: 'bool', ask: true, applies: '다음 커밋부터', note: '끄면 커밋에 모델을 적지 않고 사용자만 남긴다(자동 푸시와 commit-msg 훅 모두)',
    get: () => C().credit !== false, set: v => d.applySetting({ commit: { credit: v } }) });
  add({ key: 'commit.owner', label: '커밋 주인', type: 'text', max: 200, ask: true, applies: '다음 커밋부터', note: '「이름 <이메일>」. 비우면 저장소의 git 설정(user.name·user.email). 공개 저장소의 커밋에 이 이름과 주소가 올라간다',
    check: v => (!v || parseOwner(v) ? null : '「이름 <이메일>」 모양이어야 하고, 모델의 주소는 쓸 수 없다'),
    get: () => C().owner || '', set: v => d.applySetting({ commit: { owner: v } }) });
  for (const [k, label, max] of [['depth', '모델 간 위임 단계 제한', 20], ['perTurn', '턴당 묻기·보내기·맡기기 횟수', 100], ['reserve5h', '맡기지 않을 5시간 남은 한도 %', 100], ['reserveWeek', '맡기지 않을 주간 남은 한도 %', 100]]) {
    add({ key: 'agentLimits.' + k, label, type: 'int', min: 0, max, ask: true, note: '0이면 제한 없음(기본)', applies: '다음 요청부터',
      get: () => Number((S().agentLimits || {})[k]) || 0, set: v => d.applySetting({ agentLimits: { [k]: v } }) });
  }
  // ---- the side pane (⚙ 「옆 패널」): its terminal and browser tabs, driven from other devices or from this PC only ----
  add({ key: 'sidePane.remoteTerminal', label: '다른 기기에서 터미널 입력 허용', type: 'bool', ask: true, applies: '바로',
    note: '끄면(기본) 다른 기기는 옆 패널의 터미널을 보기만 한다. 켜면 로그인한 어느 기기에서나 이 PC의 터미널에 입력(명령 실행)할 수 있다',
    get: () => !!(S().sidePane && S().sidePane.remoteTerminal === true), set: v => d.applySetting({ sidePane: { remoteTerminal: v } }) });
  add({ key: 'sidePane.remoteBrowser', label: '다른 기기에서 브라우저 조작 허용', type: 'bool', ask: true, applies: '바로',
    note: '끄면(기본) 다른 기기는 옆 패널의 브라우저를 보기만 한다. 켜면 로그인한 기기에서 이 PC의 전용 브라우저를 조작하고 각 기기의 Chrome 탭을 직접 연결하고 끊을 수 있다. 끄면 원격 창에서 발급한 코드와 연결은 종료된다',
    get: () => !!(S().sidePane && S().sidePane.remoteBrowser === true), set: v => d.applySetting({ sidePane: { remoteBrowser: v } }) });
  const globalIns = () => ins().global || null;
  add({ key: 'instructions.global', label: '모든 대화 고정 지시', type: 'text', max: 4000, ask: true, applies: '다음 턴부터', note: '모든 대화의 모든 턴 앞에 붙는다. 비우면 지운다',
    get: () => (globalIns() || {}).text || '', set: v => { const g = globalIns() || {}; return d.setInstructions({ scope: 'global', text: v, on: g.on !== false, apply: g.apply || 'both' }); } });
  add({ key: 'instructions.global.on', label: '모든 대화 고정 지시 켜기', type: 'bool', ask: true, applies: '다음 턴부터',
    get: () => !!(globalIns() && globalIns().text && globalIns().on !== false),
    set: v => { const g = globalIns(); if (!g || !g.text) return { error: '모든 대화 고정 지시가 비어 있다. instructions.global부터 정하라' }; return d.setInstructions({ scope: 'global', text: g.text, on: v, apply: g.apply || 'both' }); } });
  add({ key: 'instructions.global.apply', label: '모든 대화 고정 지시를 받는 모델', type: 'enum', choices: () => ['both', ...AGENTS], labels: () => ({ both: '모든 모델', ...AGENT_NAME }), ask: true, applies: '다음 턴부터',
    get: () => (globalIns() || {}).apply || 'both',
    set: v => { const g = globalIns(); if (!g || !g.text) return { error: '모든 대화 고정 지시가 비어 있다. instructions.global부터 정하라' }; return d.setInstructions({ scope: 'global', text: g.text, on: g.on !== false, apply: v }); } });

  // ---- one conversation's settings (conversation = name or id; this turn's conversation when left out) ----
  const conv = k => add({ scope: 'conversation', ...k });
  conv({ key: 'conversation.name', label: '대화 이름', type: 'text', max: 80, note: '비우면 자동 제목', get: c => d.sessions.names[c.root] || '', set: (v, c) => d.setConvName(c.root, v) });
  conv({ key: 'conversation.pinned', label: '대화를 목록 위에 고정', type: 'bool', get: c => !!d.sessions.pins[c.root], set: (v, c) => d.setConvFlags(c.root, { pinned: v }) });
  conv({ key: 'conversation.hidden', label: '대화 숨기기', type: 'bool', get: c => !!d.sessions.hidden[c.root], set: (v, c) => d.setConvFlags(c.root, { hidden: v }) });
  const role = c => d.sessions.roles[c.root] || {};
  conv({ key: 'conversation.role.name', label: '대화 역할 이름', type: 'text', max: 40, ask: true, applies: '다음 턴부터', get: c => role(c).name || '', set: (v, c) => d.setConvRole(c.root, { name: v, prompt: role(c).prompt || '' }) });
  conv({ key: 'conversation.role.prompt', label: '대화 역할 지시', type: 'text', max: 2000, ask: true, applies: '다음 턴부터', note: '이 대화의 턴마다 붙는다',
    get: c => role(c).prompt || '', set: (v, c) => d.setConvRole(c.root, { name: role(c).name || '', prompt: v }) });
  const needCwd = c => (c.conv && c.conv.cwd ? null : { error: '이 대화의 작업 폴더를 알 수 없다' });
  conv({ key: 'conversation.instructions', label: '이 대화 폴더의 고정 지시', type: 'text', max: 4000, ask: true, applies: '다음 턴부터', note: '이 대화의 작업 폴더에서 도는 모든 턴에 붙는다. 비우면 지운다',
    get: c => (folderIns(c) || {}).text || '',
    set: (v, c) => { const e = needCwd(c); if (e) return e; const f = folderIns(c) || {}; return d.setInstructions({ scope: 'folder', cwd: c.conv.cwd, text: v, on: f.on !== false, apply: f.apply || 'both', remove: !v }); } });
  conv({ key: 'conversation.instructions.on', label: '이 대화 폴더의 고정 지시 켜기', type: 'bool', ask: true, applies: '다음 턴부터', get: c => !!(folderIns(c) && folderIns(c).on !== false),
    set: (v, c) => { const f = folderIns(c); if (!f || !f.text) return { error: '이 폴더의 고정 지시가 비어 있다. conversation.instructions부터 정하라' }; return d.setInstructions({ scope: 'folder', cwd: c.conv.cwd, text: f.text, on: v, apply: f.apply || 'both' }); } });
  conv({ key: 'conversation.instructions.apply', label: '이 대화 폴더의 고정 지시를 받는 모델', type: 'enum', choices: () => ['both', ...AGENTS], labels: () => ({ both: '모든 모델', ...AGENT_NAME }), ask: true, applies: '다음 턴부터',
    get: c => (folderIns(c) || {}).apply || 'both',
    set: (v, c) => { const f = folderIns(c); if (!f || !f.text) return { error: '이 폴더의 고정 지시가 비어 있다. conversation.instructions부터 정하라' }; return d.setInstructions({ scope: 'folder', cwd: c.conv.cwd, text: f.text, on: f.on !== false, apply: v }); } });
  const review = c => d.sessions.review[c.root] || null;
  const reviewBody = (r, patch) => ({ mode: r.mode, perm: r.perm || 'readonly', models: { ...(r.models || {}) }, efforts: { ...(r.efforts || {}) }, ...patch });
  conv({ key: 'conversation.review', ask: (v, c) => v !== 'off' && review(c)?.perm === 'safe', label: '자동 검토', type: 'enum', choices: () => ['off', 'codex', 'claude', 'antigravity', 'both'],
    labels: () => ({ off: '끔', codex: 'Codex가 검토', claude: 'Claude가 검토', antigravity: 'Antigravity가 검토', both: 'Claude·Codex가 서로 검토' }), applies: '다음 답부터', note: '답마다 검토 모델이 1턴 더 돈다(그 모델 한도 소모)',
    get: c => (review(c) || {}).mode || 'off', set: (v, c) => d.setConvReview(c.root, reviewBody(review(c) || {}, { mode: v })) });
  conv({ key: 'conversation.review.perm', ask: v => v === 'safe', label: '자동 검토 권한', type: 'enum', choices: () => ['readonly', 'safe'], labels: () => ({ readonly: '읽기만', safe: '안전' }), applies: '다음 답부터',
    get: c => (review(c) || {}).perm || 'readonly',
    set: (v, c) => { const r = review(c); if (!r) return { error: '자동 검토가 꺼져 있다. conversation.review부터 켜라' }; return d.setConvReview(c.root, reviewBody(r, { perm: v })); } });
  for (const a of AGENTS) {
    conv({ key: `conversation.review.${a}.model`, label: `자동 검토 ${AGENT_NAME[a]} 모델`, type: 'enum', choices: () => { const l = modelChoices(a); return l && l.filter(v => REVIEW_MODEL_RE.test(v)); }, labels: () => modelLabels(a), free: REVIEW_MODEL_RE, applies: '다음 답부터', note: '비우면 ⚙ 기본 모델',
      get: c => ((review(c) || {}).models || {})[a] || '',
      set: (v, c) => { const r = review(c); if (!r) return { error: '자동 검토가 꺼져 있다. conversation.review부터 켜라' }; return d.setConvReview(c.root, reviewBody(r, { models: { ...(r.models || {}), [a]: v } })); } });
    if (a !== 'antigravity') conv({ key: `conversation.review.${a}.effort`, label: `자동 검토 ${AGENT_NAME[a]} 강도`, type: 'enum', choices: c => effortChoices(a, review(c)?.models?.[a]), labels: () => ({ '': '⚙ 기본 강도' }), applies: '다음 답부터',
      get: c => ((review(c) || {}).efforts || {})[a] || '',
      set: (v, c) => { const r = review(c); if (!r) return { error: '자동 검토가 꺼져 있다. conversation.review부터 켜라' }; return d.setConvReview(c.root, reviewBody(r, { efforts: { ...(r.efforts || {}), [a]: v } })); } });
  }

  // ---- reading, checking, applying ----
  const find = key => keys.find(k => k.key === String(key || '').trim());
  function labelOf(k, v) { const l = k.labels ? k.labels() : null; return l && l[v] != null ? String(l[v]) : null; }
  // tr: T for the approval card the user reads; the answers to the models keep the Korean (String leaves it as it is)
  function show(k, v, tr = String) {
    if (k.type === 'bool') return v ? tr('켜짐') : tr('꺼짐');
    if (k.type === 'folder') return v || tr('(서버에 정해진 폴더)');
    if (k.type === 'text') return v ? (v.length > 120 ? v.slice(0, 120) + '…' : v) : tr('(비어 있음)');
    if (k.type === 'int') return v ? String(v) : tr('0 (제한 없음)');
    const l = labelOf(k, v);
    return l != null ? (String(v) === '' ? tr(l) : `${tr(l)} (${v})`) : String(v);
  }
  function allowed(k, c) {
    if (k.type === 'bool') return 'true | false';
    if (k.type === 'int') return `${k.min}~${k.max} 정수`;
    if (k.type === 'text') return `${k.max}자 이하 글`;
    if (k.type === 'folder') return '있는 폴더의 절대 경로 또는 빈 값';
    const list = k.choices(c);
    if (!list) return '모델 이름';
    return list.map(v => { const l = labelOf(k, v); return String(v) === '' ? `""(${l || '빈 값'})` : l && l !== String(v) ? `${v}(${l})` : String(v); }).join(' | ');
  }
  // conversation: a name or id; this turn's conversation when left out
  function convCtx(ref, ctx) {
    if (ref) { const r = d.resolveConversation(ref, ctx.myRoot); if (r.error) return { error: r.error }; return { root: r.conv.root, conv: r.conv }; }
    if (!ctx.myRoot) return { error: 'conversation을 정하라(이 턴의 대화를 알 수 없다)' };
    return { root: ctx.myRoot, conv: d.findConversation(ctx.myRoot) || { root: ctx.myRoot, name: '', cwd: ctx.myCwd || '' } };
  }
  const needsApproval = (k, value, c) => typeof k.ask === 'function' ? k.ask(value, c) : !!k.ask;
  function describe(k, c, full) {
    const v = k.get(c || {});
    const ask = typeof k.ask === 'function'
      ? (k.type === 'bool' ? [!v] : k.choices(c)).some(value => value !== v && needsApproval(k, value, c))
      : !!k.ask;
    return { key: k.key, label: k.label, value: v, shown: show(k, v), allowed: allowed(k, c), applies: k.applies, ...(ask ? { ask: true } : {}), ...(full && k.note ? { note: k.note } : {}), ...(full && k.type === 'text' ? { full: v } : {}) };
  }
  function list({ query = '', conversation = '', myRoot = '', myCwd = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const c = convCtx(conversation, { myRoot, myCwd });
    const hit = k => !q || (k.key + ' ' + k.label + ' ' + (k.note || '')).toLowerCase().includes(q);
    const win = keys.filter(k => k.scope === 'window' && hit(k)).map(k => describe(k));
    const per = c.error ? [] : keys.filter(k => k.scope === 'conversation' && hit(k)).map(k => describe(k, c));
    return {
      rule: '사용자가 시킨 설정만 바꿔라. 읽기 전용·계획 턴은 조회만, 안전은 변경마다 사용자 승인, 자동은 바로 바뀐다(ask=true는 자동에서도 승인). 권한 무시도 원격 턴에서 다른 기기의 터미널 입력·브라우저 조작을 켤 때는 이 PC의 승인이 필요하다.',
      window: win, conversation: c.error ? { error: c.error } : { id: c.root, name: (c.conv && c.conv.name) || '', settings: per },
      not_covered: NOT_COVERED,
    };
  }
  function get(key, { conversation = '', myRoot = '', myCwd = '' } = {}) {
    const k = find(key); if (!k) return { error: `없는 설정: ${key}. list로 키를 확인하라` };
    if (k.scope !== 'conversation') return describe(k, null, true);
    const c = convCtx(conversation, { myRoot, myCwd }); if (c.error) return { error: c.error };
    return { conversation: { id: c.root, name: (c.conv && c.conv.name) || '' }, ...describe(k, c, true) };
  }
  function parse(k, raw, c) {
    if (k.type === 'bool') {
      if (typeof raw === 'boolean') return { v: raw };
      const s = String(raw == null ? '' : raw).trim().toLowerCase();
      if (['true', '1', 'on', 'yes', '켜', '켬', '켜기', '켜짐'].includes(s)) return { v: true };
      if (['false', '0', 'off', 'no', '꺼', '끔', '끄기', '꺼짐'].includes(s)) return { v: false };
      return { error: `${k.key}는 true 또는 false다` };
    }
    if (k.type === 'int') {
      const s = String(raw == null ? '' : raw).trim(); const n = s === '' ? 0 : Number(s);
      if (!Number.isInteger(n) || n < k.min || n > k.max) return { error: `${k.key}는 ${k.min}~${k.max} 정수다(${k.note || ''})` };
      return { v: n };
    }
    if (k.type === 'text') {
      const t = String(raw == null ? '' : raw).trim();
      if (t.length > k.max) return { error: `${k.key}는 ${k.max}자 이하다(받은 글 ${t.length}자)` };
      const bad = k.check ? k.check(t) : null; // a format the screen refuses too: refused before any approval card
      if (bad) return { error: `${k.key}: ${bad}` };
      return { v: t };
    }
    if (k.type === 'folder') {
      const s = String(raw == null ? '' : raw).trim();
      if (s && !d.isDir(s)) return { error: `폴더가 없다: ${s}` };
      return { v: s };
    }
    const s = String(raw == null ? '' : raw).trim(); const list = k.choices(c);
    if (!list) return k.free && (!s || k.free.test(s)) ? { v: s } : { error: `${k.key}: 모델 이름 형식이 아니다` };
    let hit = list.find(v => String(v) === s);
    if (hit === undefined) hit = list.find(v => String(v).toLowerCase() === s.toLowerCase());
    if (hit === undefined && k.labels) { const l = k.labels(); hit = list.find(v => l[v] != null && String(l[v]).toLowerCase() === s.toLowerCase()); }
    if (hit === undefined) return { error: `${k.key}에 쓸 수 있는 값: ${allowed(k, c)}` };
    return { v: hit };
  }
  // A change, checked but not applied: the caller asks the user first when it has to, then calls apply().
  function plan(key, raw, { conversation = '', myRoot = '', myCwd = '' } = {}) {
    const k = find(key); if (!k) return { error: `없는 설정: ${key}. list로 키를 확인하라` };
    let c = null;
    if (k.scope === 'conversation') { c = convCtx(conversation, { myRoot, myCwd }); if (c.error) return { error: c.error }; }
    const p = parse(k, raw, c); if (p.error) return { error: p.error };
    const before = k.get(c || {}), after = p.v;
    const where = c ? T`대화 '${(c.conv && c.conv.name) || c.root.slice(0, 8)}'의 ` : '';
    const summary = [`${where}${T(k.label)} (${k.key})`, k.type === 'text' ? T`지금: ${show(k, before, T)}` : `${show(k, before, T)} → ${show(k, after, T)}`,
      k.type === 'text' ? T`바꿀 내용: ${after || T('(지움)')}` : '', T`적용: ${T(k.applies)}`].filter(Boolean).join('\n');
    return {
      key: k.key, label: k.label, scope: k.scope, conversation: c ? { id: c.root, name: (c.conv && c.conv.name) || '' } : undefined,
      before, after, same: String(before) === String(after), ask: needsApproval(k, after, c), applies: k.applies, summary,
      shown: { before: show(k, before), after: show(k, after) },
      apply: () => { const r = k.set(after, c || {}); if (r && r.error) return { error: r.error }; return { ok: true, value: k.get(c || {}) }; },
    };
  }
  return { list, get, plan, keys: () => keys.map(k => k.key) };
}

module.exports = { createAgentSettings, NOT_COVERED };
