'use strict';
// The documentation screenshots, declared one by one. capture.js reads this list; the catalogs are written from it.
// The list is a function of the run's language: ({ D, ui, uiRe }) => [shots]
//   D        the demo world's names and the texts of its conversations (world.js D), so a step finds the same card in either language
//   ui(k)    the window's own text for the Korean key k in the run's language (ui.js); uiRe(k, '^') a RegExp source for it
// A step never looks for a Korean word of the window directly: it uses a selector, D.m.* or ui().
// The title, desc and how here are the Korean catalog's (docs/images/ko/catalog.md); the English catalog takes its
// words from shots.en.js. The window has one theme (since 1.4.0): every shot is one picture, docs/images/<lang>/dark/<name>.png
// (the folder keeps its old name). capture.js refuses a shot that still has the old `themes` mark.
//   name     file name without .png (lowercase, <screen>-<what>); the docs use the same names
//   title    which screen, in a few words (catalog)          desc   what exactly is in the picture (catalog)
//   url      path on the demo server; @key is replaced by the root of the demo conversation of that key (capture.js seed())
//   width / height   page size (default 1366 × 860)
//   prep     steps before the shot: { click: selector, text? } · { waitFor: selector, text?, ms? } · { scroll: box, to: 'top'|'bottom'|selector, text?, offset? }
//            (text: the element contains it; re instead of text: a RegExp source its text matches)
//            · { eval: js } · { hover: selector } · { tap: selector } (a real mouse click) · { files: { sel, paths } } (an <input type=file>)
//            · { post: '/api/…', body } (straight to the demo server) · { send: { agent, text, conv, mode } } (a new turn)
//            · { files: { sel, paths } }: '@attach' in a path is the demo's attachment folder, '@project' the project folder
//            · { helpers: 'readme' } writes Codex helper sessions for that demo conversation, { helpers: null } removes them (capture.js)
//            · { pane: type, args, ready, readyJs, ms } opens a side pane tab of any registered kind through SidePane.open (web/side-pane.js),
//              '@conv' / '@cwd' in args being the selected conversation's root and folder, '@term:<shell|run|exec>' the newest running
//              terminal of that kind, '@browser' the tab of the last browserOpen; it waits for `ready` in the tab and for `readyJs`
//              (an expression, h = the tab's area) when given (sidePane() below)
//            · { send: { …, key } } remembers the turn; { stop: key } stops it, { release: name } lets a scenario's hold go on,
//              { waitJob: key } waits until it ended
//            · { waitTerm: { kind, text, ask } } waits for a terminal of the demo server · { termInput: text | [text…], kind?, gap? }
//              types into the newest running terminal of that kind (default shell) · { closeTerms: true } closes every terminal
//            · { browserOpen: '/' } opens the demo site (capture.js startSite) in a new tab of the server's browser · { browserClose: true }
//            · { wait: ms } alone just waits; every step waits `wait` ms afterwards (default 350)
//   after    steps after the shot (e.g. put a setting back)
//   clip     selector (several joined with |) whose box is cut out (with `pad`), [{ sel, text?, last? }], or { x, y, width, height };
//            none = the whole page. A clip that finds nothing fails the shot.
//   (nothing is drawn on a picture: no numbered badges, circles or outlines, the README's first picture included. The owner's
//            rule since 2026-12-10. The docs name the parts in words, and a part that needs to be seen gets a close-up shot of its
//            own. capture.js refuses a shot that still has `marks`.)
//   live     needs the turns that are still at work (running card, approval cards); these shots are taken last
//   late     adds a turn to a demo conversation that no other shot should show: taken after the live shots (whose waiting turns
//            are let go first) and before the hashed-password ones
//   server   'hash': taken after a restart of the demo server with a hashed password (login-auth.json); full runs only, after all others
//   intercept { '/api/path': json | async ({ getJ }) => json }  answers the page gets instead of the server's (a function is called
//            just before the shot, getJ(path) reads the demo server; the catalog marks those shots)
//   how      a note for the catalog's 「만든 방법」 column (재현 …)
const openTools = [{ click: '#toolsBtn' }];
const panel = btn => [{ click: '#toolsBtn' }, { click: btn, wait: 900 }];
// Use real window controls with deterministic, locally staged release states.
const invalidUpdate = '새 파일을 읽거나 검사하지 못해 기존 코드를 유지했습니다. 서버 로그를 확인하세요.';
const updateBanner = action => [{ eval: `(() => {
  ++updates.request;
  updates.checkedAt = Date.now();
  updates.version = ${JSON.stringify(action === 'window' ? '1.10.0' : '1.9.1')};
  updates.pending = ${action === 'refresh' ? 'null' : JSON.stringify({ action, version: action === 'window' ? '1.10.1' : '1.9.2' })};
  if (${action === 'refresh'}) {
    const current = updates.page;
    updates.page = '0000000000';
    checkPageBuild(current);
  }
  showUpdate();
  if (${action === 'retry'}) toast(I18N.lang === 'en'
    ? ${JSON.stringify(require('../../src/i18n/en.json')[invalidUpdate])} : ${JSON.stringify(invalidUpdate)}, 'err');
})()` }, { waitFor: '#updateNotice:not([hidden])' }];
const usagePanel = (custom = false) => [...panel('#usageBtn'), { eval: `(async () => {
  const limits = document.querySelector('#usageOverview .item'), comparison = document.querySelector('#usageCompare');
  if (!limits || !comparison.offsetHeight || limits.offsetTop >= comparison.offsetTop ||
      comparison.offsetTop >= document.querySelector('#usagePicker').offsetTop) throw Error('Usage overview is not first');
  if (${custom}) {
    const from = document.querySelector('#usageFrom');
    from.value = state.usage.days.at(-7).day;
    from.dispatchEvent(new Event('input'));
    document.querySelector('#usageApply').click();
    for (let n = 0; n < 100 && state.usage.range.span !== 7; n++) await new Promise(r => setTimeout(r, 50));
    if (state.usage.range.span !== 7 || document.querySelector('#usageDays').value !== 'custom') throw Error('Custom dates were not applied');
    document.querySelector('#usageDaily').open = true;
    const note = document.querySelector('#usagePlanner');
    if (!note) throw Error('Planner rate explanation missing');
    if (document.querySelector('#usagePanel').getBoundingClientRect().bottom > innerHeight)
      throw Error('The Usage panel extends below the capture area');
    const rows = [...note.nextElementSibling.querySelectorAll('tr')];
    for (const name of ['Orchestrator (Carbon)', 'Orchestrator (Neon)', 'Orchestrator (Argon)', 'claude-opus-5-6']) {
      const priced = rows.find(row => row.querySelector('th')?.textContent.includes(name) && !row.matches('.usub'));
      if (!priced?.lastElementChild.textContent.includes('$')) throw Error('Missing estimate for ' + name);
    }
    const sub = rows.find(row => row.matches('.usub') && row.querySelector('th')?.textContent.includes('claude-opus-5-6'));
    if (sub?.lastElementChild.textContent !== '$0.96') throw Error('Opus subagent estimate missing');
    const label = sub.querySelector('.usage-model-name');
    const range = document.createRange();
    range.selectNodeContents(label);
    if (range.getClientRects().length !== 1) throw Error('Opus model ID is split across lines');
  }
  const row = [...document.querySelectorAll('#usagePanel table.u tr')].find(tr => tr.querySelector('th')?.textContent.includes('gpt-6.3-astra'));
  if (!row || !row.lastElementChild.textContent.includes('$')) throw Error('Astra estimate missing from the usage panel');
})()` }];
// page scripts for shots that add projects for a moment: take their folders out and remove them again afterwards
const PJ = `const h = { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }; const P = b => fetch('/api/projects', { method: 'POST', headers: h, body: JSON.stringify(b) }).then(r => r.json());`;
const REMOVE_GROUPS = names => `(async () => { ${PJ} const d = await fetch('/api/projects').then(r => r.json());
  for (const g of (d.groups || []).filter(g => ${JSON.stringify(names)}.includes(g.name))) { for (const p of g.paths || []) await P({ op: 'removePath', folder: p.path }); await P({ op: 'removeGroup', id: g.id }); }
  return 'removed'; })()`;
// two projects whose folders Claude gives the same memory folder name (world.js D.clashFolders: Korean-only names of the same length in
// the Korean world, names that differ only in a space and a hyphen in the English one)
const CLASH = (groups, folders) => `(async () => { ${PJ} const drive = (document.querySelector('#folder').value || 'W:').slice(0, 2);
  const id = x => x.id || (x.result && x.result.id) || (x.group && x.group.id);
  const a = await P({ op: 'upsertGroup', name: ${JSON.stringify(groups[0])} }), b = await P({ op: 'upsertGroup', name: ${JSON.stringify(groups[1])} });
  await P({ op: 'addPath', group: id(a), folder: drive + '\\\\' + ${JSON.stringify(folders[0])}, role: 'main' }); await P({ op: 'addPath', group: id(b), folder: drive + '\\\\' + ${JSON.stringify(folders[1])}, role: 'main' });
  return 'added'; })()`;
// log in as another device (the shot's X-Forwarded-For header makes this page one) and log out again
const LOGIN_REMOTE = `fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify({ token: 'demo-password-1234' }) }).then(r => r.status)`;
const LOGOUT = `fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: '{}' }).then(r => r.status)`;

// The side pane (web/side-pane.js): the steps that open one tab in it, for every kind of tab. A file tab is { path, conv, cwd,
// view, diff } (paths relative to the conversation's folder); a kind added later (a terminal, a browser) passes its own args and a
// `ready` selector its tab shows once it is drawn, e.g. sidePane('terminal', { cwd: '@cwd' }, '.term-screen').
//   view: click one of the file tab's view buttons afterwards ('source' | 'preview' | 'diff')
const sidePane = (type, args, ready, { view, wait = 900, readyJs, ms = 10000 } = {}) => [
  { pane: type, args, ready, readyJs, ms, wait },
  ...(view ? [{ click: `#sidePanel .sp-host:not([hidden]) .sp-seg button[data-view="${view}"]`, wait: 900 }] : [])
];
const REMOTE_CHROME = { '/api/browser/tabs': async ({ getJ }) => ({ ...await getJ('/api/browser/tabs'), remote: true }) };
const FILE_READY = '.sp-src, .sp-md, .sp-img, .code-diff-card';
const paneFile = (p, o = {}) => sidePane('file', { path: p, conv: '@conv', cwd: '@cwd' }, FILE_READY, o);
// terminal tabs (web/side-terminal.js) draw with xterm.js; what they show is in its rows
const TERM_READY = '.st-screen .xterm-rows';
const termShows = t => `h.querySelector('.st-screen .xterm-rows').textContent.includes(${JSON.stringify(t)})`;
// a browser tab (web/side-browser.js) has drawn the page once the picture stream sends frames at the tab's own width and the page
// has its address and title
const BROWSER_DRAWN = title => `(() => { const im = h.querySelector('.sb-img'), sc = h.querySelector('.sb-screen'), u = h.querySelector('.sb-url'); const tab = [...SideBrowser.state.map.values()].find(t => t.visible()), s = (tab && tab.data.state) || {}; return im.naturalWidth > 1 && Math.abs(im.naturalWidth - Math.round(sc.getBoundingClientRect().width)) <= 2 && /localhost/.test(u.value) && s.title === ${JSON.stringify(title)} && !s.loading; })()`;

// a card of the demo conversation that contains text t (the open card's section with a summary that matches re)
const cardWith = (sel, t) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.includes(${JSON.stringify(t)}))`;
const sectionOf = (card, re) => `[...${card}.querySelectorAll('details.record-section')].find(x => new RegExp(${JSON.stringify(re)}).test(x.querySelector('summary').textContent))`;

module.exports = ({ lang, D, ui, uiRe }) => {
// /cluster with no workers and no gh login (the project shots are about the registration list below)
const QUIET_CLUSTER = { coordinator: { hostname: 'DEMO-PC', role: 'coordinator', platform: 'win32', cpus: 8, memFreeMb: 9120, memTotalMb: 16384 }, onlineWorkers: 0, totalCpus: 8, totalMemFreeMb: 9120, capabilities: {}, tailscale: { available: false }, workers: [], tasks: [] };
const gwQ = lang === 'en' ? 'Which cases should I check when rounding a price?' : '가격을 반올림할 때 어떤 경우를 확인하면 좋을까요?';
const gwA = lang === 'en' ? 'Try values just below, at and above the midpoint. For two decimal places, compare 1.234, 1.235 and 1.236.' :
  '반올림 경계 바로 앞과 경계값, 바로 뒤를 비교하세요. 소수 둘째 자리까지 표시한다면 1.234, 1.235, 1.236을 확인하면 됩니다.';
const gwReady = { '/api/gemini-web': { ok: true, state: 'ready', link: 'sample', mine: true, account: true } };
const gwCheck = state => ({ '/api/gemini-web': { ...gwReady['/api/gemini-web'], state, sender:true,
  id:'sample-request', actionId:'sample-action', style:'tools', mode:'safe', folder:'checkout',
  proposal: { tool:'edit', path:'tests/rounding.js', before:'check(1.235, 1.24);',
    after:'check(1.234, 1.23);\ncheck(1.235, 1.24);\ncheck(1.236, 1.24);' },
  result: lang === 'en' ? 'Saved · tests/rounding.js · 184 bytes\n\nAdded cases for 1.234, 1.235 and 1.236.' :
    '파일 저장 완료 · tests/rounding.js · 184 bytes\n\n1.234, 1.235, 1.236 세 경우를 추가했습니다.' } });
const gwLead = `(() => {
  const el = id => document.getElementById(id);
  el('gwStyle').value = 'lead';
  for (const box of el('gwPeers').querySelectorAll('input')) box.checked = box.value !== 'antigravity';
  el('gwShare').checked = true;
  el('gwContext').value = ${JSON.stringify(lang === 'en' ? 'Checkout · Price rounding\n\nUser · Round the unit price to two decimal places.\nGPT · I will check the midpoint first.' :
    '결제 · 가격 반올림\n\n사용자 · 단가를 소수점 둘째 자리까지 표시해 주세요.\nGPT · 먼저 경곗값을 확인하겠습니다.')};
  el('gwStyle').dispatchEvent(new Event('change'));
})()`;
const gwFill = `document.querySelector('#gwQuestion').value = ${JSON.stringify(gwQ)}; document.querySelector('#gwQuestion').dispatchEvent(new Event('input'))`;
const gwPaste = `document.querySelector('#gwReply').value = ${JSON.stringify(gwA)}; document.querySelector('#gwReply').dispatchEvent(new Event('input'))`;
const gwPrep = [{ click: '#agGeminiWeb' }, { waitFor: '#gwDialog[data-link="ready"]' }, { eval: gwFill }];
const gwCard = `(() => {
  const card = GeminiWeb.card({ role: 'note', agent: 'codex', ts: '2026-05-28T06:45:00.000Z', session_id: state.sel.root,
    summary: ${JSON.stringify(gwQ + gwA)}, geminiWeb: { start: 0, length: ${gwQ.length}, answer: ${gwQ.length} } });
  document.querySelector('#list').append(card); card.scrollIntoView({block:'center'});
})()`;
const NO_GH = { ok: false, error: lang === 'en' ? 'gh CLI is not logged in' : 'gh CLI 로그인 안 됨' };
const leadSetup = (auto, start = false) => [
  { click: '#agClaude' }, { click: '#optMenu > button' }, { click: '#leadBtn' },
  { waitFor: '#leadDialog[open] .leadScroll:not([hidden]) #leadChoice select', ms: 18000 },
  { eval: `(() => {
    const change = (e,v) => { e.value=v; e.dispatchEvent(new Event('change')); };
    const pick = (row, a, m, e) => {
      change(row.querySelector('[data-key="agent"]'),a);
      change(row.querySelector('[data-key="model"]'),m);
      change(row.querySelector('[data-key="effort"]'),e);
    };
    const box = document.querySelector('#leadDialog');
    box.querySelector('[value="${auto?'auto':'manual'}"]').click();
    pick(box.querySelector('#leadChoice'),'claude','opus','high');
    if (!${auto}) {
      const roster=box.querySelector('#leadRoster');
      while(roster.children.length>1)roster.lastElementChild.querySelector('[data-remove]').click();
      pick(roster.firstElementChild,'codex','gpt-6.3-astra','high');
      roster.firstElementChild.querySelector('input').value=${JSON.stringify(lang==='en'?'Coupon rules':'쿠폰 규칙 검토')};
      roster.querySelector('[data-copy]').click();
      change(roster.lastElementChild.querySelector('[data-key="effort"]'),'medium');
      roster.lastElementChild.querySelector('input').value=${JSON.stringify(lang==='en'?'Rounding':'반올림 시험')};
    }
    box.querySelector('.leadScroll').scrollTop=0;
  })()` },
  ...(start ? [{ click: '#leadApply' }, { eval: `(() => {
    const field=document.querySelector('#text'); field.value=${JSON.stringify(D.REQ.command)}; field.dispatchEvent(new Event('input'));
    const body=agentBody('claude', field.value), plan=body.command;
    if (body.model!=='opus'||body.effort!=='high'||plan?.mode!=='${auto?'auto':'manual'}')throw Error('Lead choice did not reach the request');
    if (${auto} ? !!plan.workers : plan.workers?.length!==2 || !plan.workers.every((w,i)=>w.agent==='codex'&&
      w.model==='gpt-6.3-astra'&&w.effort===(i?'medium':'high')&&w.role))throw Error('Worker choices did not reach the request');
  })()` }] : []),
];
const queueRequest = lang === 'en' ? 'Check what shoppers see when they add an out-of-stock item to the cart.' : '품절 상품을 장바구니에 담으면 어떤 안내가 나오는지 확인해 줘.';
// Use the real settings control. capture.js seeds four slots for its other live examples.
const chooseParallel = `async value => {
  const select = document.querySelector('#parallel');
  if (value === 'unlimited' && !select.getClientRects().length) throw Error('Concurrency settings did not open');
  select.value = String(value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
  for (let i = 0; select.disabled && i < 100; i++) await new Promise(r => setTimeout(r, 50));
  if (select.disabled || select.value !== String(value) || state.meta.settings.parallel !== value)
    throw Error('Could not save the demo concurrency setting: ' + value);
}`;
// the demo's real project list, with auto-push on, public pushes allowed and two forbidden words (an intercept answer may be a
// function: capture.js calls it with { getJ } just before the shot)
const DENY = [lang === 'en' ? 'Jane Roe' : '홍길동', 'home.example.net'];
const PUSH_ON = async ({ getJ }) => {
  const r = await getJ('/api/work-versions/projects');
  for (const p of r.projects || []) if (p.name === 'shop-cart') Object.assign(p, { auto_push: 1, github_repo: 'demo-user/shop-cart', meta: { ...(p.meta || {}), allowPublicPush: true, publicDeny: DENY } });
  return r;
};
// the last auto-push record of shop-cart, seven minutes ago
const pushLog = rec => async ({ getJ }) => {
  const p = ((await getJ('/api/work-versions/projects')).projects || []).find(x => x.name === 'shop-cart') || {};
  return { ok: true, enabledProjects: [{ project_id: p.project_id, name: p.name, github_repo: 'demo-user/shop-cart', folder: p.folder }],
    recent: [{ project_id: p.project_id, at: new Date(Date.now() - 7 * 60e3).toISOString(), skipped: 0, remote: 'origin', branch: 'main', ...rec }] };
};
return [
  { name: 'desktop-updates', title: '데스크톱 · 웹판 자동 적용과 앱 업데이트', desktop: 'updates', width: 1024, height: 1000,
    desc: '독립 실행 서버에 적용된 웹판 버전을 확인하고 Windows 앱 설치 파일을 받습니다.', how: '데스크톱 설정에서 업데이트를 펼친 예시' },
  { name: 'desktop-update-restart', title: '데스크톱 · 다음 시작 때 적용', desktop: 'restart-update', width: 1024, height: 1000,
    desc: '준비된 서버를 다시 시작하거나 다운로드한 앱을 설치합니다.', how: '재시작과 설치를 기다리는 예시' },
  { name: 'desktop-update-rollback', title: '데스크톱 · 업데이트 복구', desktop: 'rollback-update', width: 1024, height: 1000,
    desc: '새 서버를 적용하거나 기동한 뒤 문제가 생겨 이전 버전으로 돌아갔을 때의 안내입니다.', how: '독립 실행 서버 복구 예시' },
  { name: 'desktop-setup', title: '데스크톱 · Windows 설치', desktop: 'setup',
    desc: '현재 계정에 설치할 구성 요소와 설치 위치를 확인합니다.', how: '실제 설치 창에서 WebView2가 필요한 경우를 표시' },
  { name: 'desktop-setup-ready', title: '데스크톱 · 설치 완료', desktop: 'setup-ready',
    desc: '설치를 마친 뒤 프로그램을 바로 실행할 수 있습니다.', how: '실제 설치 창의 완료 화면' },
  { name: 'desktop-connect', title: '데스크톱 · 기존 로컬 서버 연결', desktop: 'attach', width: 1024, height: 740,
    desc: '기존 서버의 포트와 다음 실행 때 자동으로 연결할지 선택합니다.', how: '실제 프로그램에 내장하는 한국어 연결 화면' },
  { name: 'desktop-start', title: '데스크톱 · 독립 실행', desktop: 'own', width: 1024, height: 740,
    desc: '내장 서버를 시작합니다. 기본 접속 범위는 이 PC입니다.', how: '처음 실행할 때의 한국어 연결 화면' },
  { name: 'desktop-remote', title: '데스크톱 · 원격 서버 연결', desktop: 'remote', width: 1024, height: 740,
    desc: '다른 PC에서 실행 중인 서버의 HTTPS 주소를 입력합니다.', how: '원격 서버 연결을 선택하고 예시 주소를 입력한 화면' },
  { name: 'desktop-remote-bar', title: '데스크톱 · 원격 로그인 주소', desktop: 'remote-bar', width: 1120, height: 40,
    desc: '비밀번호를 입력하기 전에 도구 모음에서 접속 주소를 확인합니다.', how: '로그인 전의 도구 모음에 예시 주소를 표시' },
  { name: 'desktop-remote-connected', title: '데스크톱 · 원격 연결 상태', desktop: 'remote-connected', width: 1024, height: 740,
    desc: '로그인한 서버의 주소와 상태를 확인하고 연결을 끊을 수 있습니다.', how: '시연용 원격 연결 정보가 있는 데스크톱 설정' },
  { name: 'desktop-account', title: '데스크톱 · CLI 세션 표시', desktop: 'own', width: 1024, height: 740, accountSessions: true,
    desc: 'Windows 계정의 세션을 전용 서버에 표시할 때 볼 수 있는 사람을 확인합니다.', how: '전용 서버에서 CLI 세션 표시를 선택' },
  { name: 'desktop-connected', title: '데스크톱 · 연결 상태', desktop: 'connected', width: 1024, height: 740,
    desc: '기존 서버와 연결된 상태에서 주소와 서버 버전을 봅니다.', how: '시연용 연결 정보를 사용한 내장 설정 화면' },
  { name: 'desktop-consent', title: '데스크톱 · 알림 요청', desktop: 'consent', width: 1024, height: 740,
    desc: '알림을 허용하기 전에 요청한 서버와 표시 내용을 확인합니다.', how: '데스크톱 권한 화면에 알림 요청을 표시' },
  { name: 'desktop-permissions', title: '데스크톱 · 서버별 권한', desktop: 'permissions', width: 1024, height: 880,
    desc: '현재 서버의 알림, 마이크, 클립보드 읽기 권한을 각각 초기화할 수 있습니다.', how: '데스크톱 설정에서 이 서버의 권한을 펼친 화면' },
  { name: 'desktop-retry', title: '데스크톱 · 작업 공간 다시 열기', desktop: 'retry', width: 1024, height: 740,
    desc: '연결은 유지한 채 데이터 폴더 문제를 해결하고 창을 다시 엽니다.', how: '연결 후 창을 열지 못했을 때의 데스크톱 설정' },
  { name: 'desktop-recovery', title: '데스크톱 · 자동 복구 중단 안내', desktop: 'detached', width: 1024, height: 740,
    desc: '전용 서버는 실행 중이고 자동 복구만 중단됐을 때의 안내입니다.', how: '서버의 관리 프로세스가 종료된 상태를 표시' },
  { name: 'desktop-bar', title: '데스크톱 · 도구 모음', desktop: 'bar', width: 1120, height: 40,
    desc: '뒤로, 앞으로, 새로고침, 연결 상태, 브라우저에서 열기, 데스크톱 설정입니다.', how: '시연용 연결 정보를 사용한 내장 도구 모음' },
  // ---------------- 대화창 ----------------
  { name: 'chat-overview', title: '대화창 전체', url: '/#c=@fix',
    desc: '대화 「장바구니 합계 버그 수정」을 고르고 사용량 패널을 연 모습. 왼쪽 대화 목록, 가운데 대화, 아래 입력줄, 오른쪽 서랍 패널.',
    prep: [{ scroll: '#scroll', to: 'bottom' }, ...usagePanel()] },
  { name: 'chat-update-pending', title: '상단 업데이트 안내 · 무중단 적용', url: '/', clip: 'header|#updateNotice', pad: 0,
    prep: updateBanner('apply'), desc: '서버 PC에 복사한 버전이 실행 중인 버전과 다를 때 두 버전을 보여 줍니다. 무중단 적용을 누르면 확인한 뒤 새 파일을 검사합니다.' },
  { name: 'chat-update-window', title: '상단 업데이트 안내 · 화면만 적용', url: '/', clip: 'header|#updateNotice', pad: 0,
    prep: updateBanner('window'), desc: '서버를 다시 시작해야 할 때도 호환되는 화면을 먼저 적용할 수 있습니다. 확인 후 새로고침하면 새 화면이 보이고 서버 변경은 다시 시작할 때 반영됩니다.' },
  { name: 'chat-update-restart', title: '상단 업데이트 안내 · 서버 다시 시작', url: '/', clip: 'header|#updateNotice', pad: 0,
    prep: updateBanner('restart'), desc: '실행 중에 교체할 수 없는 파일이 바뀌면 작업을 마친 뒤 서버를 다시 시작하도록 안내합니다.' },
  { name: 'chat-update-retry', title: '상단 업데이트 안내 · 적용 실패', url: '/', clip: 'header|#updateNotice|#toasts', pad: 0,
    prep: updateBanner('retry'), desc: '파일 검사에 실패하면 기존 코드로 작업을 계속합니다. 오류는 버튼 아래에 보이고, 새 파일을 확인한 뒤 다시 적용할 수 있습니다.' },
  { name: 'chat-update-ready', title: '상단 업데이트 안내 · 새로고침', url: '/', clip: 'header|#updateNotice', pad: 0,
    prep: updateBanner('refresh'), desc: '서버가 새 버전을 적용하면 열린 창에서 새로고침할 수 있습니다. 쓰던 글과 선택한 대화는 유지됩니다.' },
  { name: 'chat-limits', title: '위쪽 줄 · 구독 한도 표시', url: '/', clip: '#limitBadge', pad: 6,
    desc: '모델마다 5시간 창과 주간 창의 사용률을 보여 주는 한도 표시. 시연 값(Claude 42%·18% 등)은 미리 넣어 둔 것입니다.', how: '재현: 한도 값은 시연용 파일(usage-limits.json)에 미리 넣음' },
  { name: 'chat-menu-tools', title: '「도구 ▾」 메뉴', url: '/', prep: openTools, clip: '#toolsBtn|#toolsBtn + .menu', pad: 6,
    desc: '위쪽 줄의 「도구 ▾」를 연 모습. 작업 기록·다기기 클러스터·자동 백업 화면으로 가는 링크와 옆 패널·사용량·AI 계정 관리·예약·팀·프로젝트·Codex 승인·접속 패널, 맨 아래 연결 상태.' },
  { name: 'chat-menu-filter', title: '「필터」 메뉴', url: '/', prep: [{ click: '#filterBtn' }], clip: 'header .search|#filterBtn + .menu', pad: 6,
    desc: '위쪽 줄의 「필터」를 연 모습. 보이는 항목(모델별 답변, 사용자 입력)과 전체 보기에서 폴더·컴퓨터로 좁히는 선택.' },
  { name: 'chat-conv-list', title: '대화 목록', url: '/#c=@fix', clip: '#side', pad: 0, live: true,
    desc: '왼쪽 대화 목록. 「고정」 묶음(⤒), 「오늘」 묶음, 모델 꼬리표, 폴더·시각·기록 수, 「교차 대화」·「이 창에서 만듦」 표시, 역할. 답을 만드는 중인 대화에는 움직이는 점이 붙습니다.' },
  { name: 'chat-conv-list-search', title: '대화 목록 · 찾기와 숨긴 대화', url: '/', clip: '#side .side-head|#convs .conv.all|#convs .conv:not(.all)', pad: 6,
    prep: [{ click: '#showHidden' }, { eval: `(() => { const i = document.querySelector('#convSearch'); i.value = ${JSON.stringify(D.search)}; i.dispatchEvent(new Event('input')); })()` }],
    desc: '「대화 찾기」에 「메모」를 넣고 「숨긴 대화」를 켠 모습. 숨긴 대화가 「(숨김)」 표시와 함께 보입니다.' },
  { name: 'chat-conv-menu', title: '대화 목록 · 항목의 ⋮ 메뉴', url: '/', prep: [{ hover: '#convs .conv:nth-child(3)' }, { tap: '#convs .conv:nth-child(3) button[data-cmenu]' }],
    clip: '#convs .conv:nth-child(3)|.conv-pop-menu', pad: 6,
    desc: '대화 항목 위에 마우스를 올리면 나오는 ✎·⤒·⊖·⋮ 단추와, ⋮를 눌러 연 메뉴(작업 기록, 턴별 변경 이력, 이름 바꾸기, 고정 해제(이 줄은 고정된 대화), 숨기기, 맨 아래 구분선 아래의 「대화 삭제」).' },
  // the helper sessions exist only for these two shots (written just before, removed after: capture.js writeHelpers)
  { name: 'chat-child-sessions', title: '대화 목록 · 보조 세션', url: '/#c=@readme',
    prep: [{ helpers: 'readme', wait: 600 }, { eval: 'location.reload()', wait: 3500 }, { click: '#convs .child-sessions > summary' }, { click: '#convs .child-sessions button[data-child]', text: D.helpers.a.name, wait: 1500 }],
    after: [{ helpers: null }],
    clip: [{ sel: '#convs .conv', text: D.names.readme }, { sel: '#convs .child-sessions' }], pad: 6,
    desc: '대화 「README 설치 안내」 줄 아래의 「보조 세션 3개」를 펼친 모습. Codex가 이 대화에서 스스로 띄운 세션이 한 줄씩 나오고, 보조 세션이 띄운 세션(시험-실행)은 들여 써집니다. 작업 로그를 연 줄(설치절-검토)은 고른 대화처럼 표시됩니다.',
    how: '재현: 보조 세션의 Codex 세션 파일(rollout)을 시연 홈 폴더에 찍기 직전에 만들고 찍은 뒤 지움' },
  { name: 'chat-child-log', title: '보조 세션 작업 로그 패널', url: '/#c=@readme', height: 1300,
    prep: [{ helpers: 'readme', wait: 600 }, { eval: 'location.reload()', wait: 3500 }, { click: '#convs .child-sessions > summary' }, { click: '#convs .child-sessions button[data-child]', text: D.helpers.a.name, wait: 600 },
      { waitFor: '#childPanel .step', ms: 8000 }, { wait: 800 }],
    after: [{ helpers: null }],
    clip: '#childPanel', pad: 0,
    desc: '보조 세션 「설치절-검토」를 눌러 연 오른쪽 패널. 머리의 「설치절-검토 · 작업 로그」와 「닫기」, 안내 「README 설치 안내의 보조 세션」, 그 아래 「Codex 하위 스레드 · gpt-6.2-sol」과 그 스레드의 누적 토큰(「토큰 · 입력 … · 캐시 읽기 … · 출력 …」), 답변 카드의 작업 과정과 같은 단계 줄(작업 시작, 위임받은 작업, 에이전트 메시지, 도구 호출, 명령 실행과 종료 코드(실패는 ✕), 에이전트 간 메시지, 최종 답변, 작업 완료)과 줄마다 시각, 맨 아래 「작업 기록 N건」과 「새로고침」. 열려 있는 동안 5초마다 다시 읽습니다.',
    how: '재현: 보조 세션의 Codex 세션 파일(rollout)을 시연 홈 폴더에 찍기 직전에 만들고 찍은 뒤 지움' },
  { name: 'chat-banner', title: '고른 대화의 줄', url: '/#c=@fix', clip: '#banner', pad: 4,
    desc: '대화를 고르면 대화 영역 위에 뜨는 줄. 모델 꼬리표와 이름, 폴더·세션 수·첫 요청, 자동 검토 선택, 「대화 메뉴 ▾」, 「전체 보기」.' },
  // the menu is taller than its own limit (560 px) for a conversation of two models and scrolls; the limit is lifted for the shot
  { name: 'chat-banner-menu', title: '「대화 메뉴 ▾」', url: '/#c=@fix', height: 1100, prep: [{ click: '#banner .menuwrap > button[data-menu]' }, { eval: `document.querySelector('#banner .menuwrap .menu').style.maxHeight = 'none'` }],
    how: '재현: 이 대화에서는 메뉴가 높이 제한(560px)보다 길어 안에서 스크롤되므로, 찍을 때만 제한을 풀어 항목 전체를 한 번에 찍음',
    clip: '#banner|#banner .menuwrap .menu', pad: 6,
    desc: '고른 대화 줄의 「대화 메뉴 ▾」를 연 모습. 이름 바꾸기, 작업 기록, 고정, 숨기기, 내보내기(.md), 요약, 스냅샷, 검토 설정, 포크, 전달, 역할, 프로젝트, 「다른 곳에서 열기」(터미널·앱), 맨 아래 구분선 아래의 「대화 삭제」.' },
  { name: 'chat-gemini-web', title: 'Gemini Web · Chrome 연결 안내', url: '/#c=@fix', height: 1080,
    prep: [{ click: '#agGeminiWeb' }, { waitFor: '#gwSetup[open]' }], clip: '#gwDialog', pad: 6,
    desc: 'Chrome에 ACC 주소를 등록하고 모든 대화 또는 한 대화만 연결하는 순서와 확장 프로그램 ZIP.' },
  { name: 'chat-gemini-ready', title: 'Gemini Web · 질문 보내기', url: '/#c=@fix',
    intercept: { '/api/gemini-web': {...gwReady['/api/gemini-web'],autoApprove:true} }, prep: gwPrep, clip: '#gwDialog', pad: 6,
    desc: '다른 기기·모델의 질문 자동 승인 상태를 확인하고 작업 방식과 공유할 맥락을 고릅니다.' },
  { name: 'chat-gemini-lead', title: 'Gemini Web · 협업 모델과 맥락 선택', url: '/#c=@fix', height: 1080,
    intercept: gwReady, prep: [...gwPrep, { eval: gwLead }], clip: '#gwDialog', pad: 6,
    desc: 'Gemini 지휘를 고른 뒤 함께할 모델을 선택하고 전송할 대화 내용을 편집합니다.', how: '예시 대화로 채운 맥락 미리보기' },
  { name: 'chat-gemini-proposal', title: 'Gemini Web · 도구 요청 확인', url: '/#c=@fix',
    intercept: gwCheck('proposal'), prep: [{ click: '#agGeminiWeb' }, { waitFor: '#gwDialog[data-link="proposal"]' }],
    clip: '#gwDialog', pad: 6, desc: '프로젝트 폴더, 대상 파일과 변경 내용을 확인하고 한 번만 허용하거나 거절합니다.' },
  { name: 'chat-gemini-result', title: 'Gemini Web · 공유할 결과 편집', url: '/#c=@fix',
    intercept: gwCheck('result'), prep: [{ click: '#agGeminiWeb' }, { waitFor: '#gwDialog[data-link="result"]' }],
    clip: '#gwDialog', pad: 6, desc: '필요한 내용만 편집해 Gemini에 보내거나 원래 결과를 ACC에만 기록합니다.' },
  { name: 'chat-gemini-mobile', title: 'Gemini Web · 휴대폰에서 질문 보내기', url: '/#c=@fix',
    intercept: { '/api/gemini-web': {...gwReady['/api/gemini-web'],mine:false,autoApprove:true} }, prep: gwPrep, width: 390, height: 844,
    desc: '자동 승인이 켜져 있으면 로그인한 휴대폰에서 직접 보낸 질문이 Chrome에서 추가 확인 없이 전송됩니다.' },
  { name: 'chat-gemini-manual', title: 'Gemini Web · 직접 기록', url: '/#c=@fix', height: 1040,
    prep: [{ click: '#agGeminiWeb' }, { waitFor: '#gwSetup[open]' }, { click: '#gwSetup summary' },
      { click: '#gwManual summary' }, { eval: gwFill + '; ' + gwPaste }], clip: '#gwDialog', pad: 6,
    desc: '연결 없이도 질문을 복사하고, Gemini에서 받은 답변을 붙여넣어 기록할 수 있습니다.', how: '실제 입력창에 예시 질문과 답변 입력' },
  { name: 'chat-gemini-answer', title: '대화 기록 · Gemini Web 답변', url: '/#c=@fix',
    prep: [{ eval: gwCard }], clip: '.gw-card', pad: 6,
    desc: '한 쌍의 질문과 답변이 출처와 함께 표시됩니다. 답변을 복사하거나 다른 모델의 초안으로 가져올 수 있습니다.', how: '실제 카드에 예시 질문과 답변 표시' },
  { name: 'chrome-gemini-choose', title: 'Chrome 확장 · Gemini에 연결할 대화', geminiPanel: 'choose', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '계정 연결 전에 자동 재연결과 다른 기기·모델의 질문 자동 승인을 각각 선택합니다. 대화 하나만 연결할 수도 있습니다.', how: '실제 확장 창에 예시 대화 표시' },
  { name: 'chrome-gemini-account', title: 'Chrome 확장 · 모든 ACC 대화 연결', geminiPanel: 'account', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '연결 중에 다른 기기·모델의 질문 자동 승인을 켜거나 끄고, 저장한 대화 연결을 지우거나 연결을 끊습니다.', how: '실제 확장 창에 예시 서버 표시' },
  { name: 'chrome-gemini-review', title: 'Chrome 확장 · Gemini에 보낼 질문 확인', geminiPanel: 'review', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '다른 ACC 로그인에서 온 질문을 검토하고 이번 질문만 전송하거나 거절합니다.', how: '실제 확장 창에 예시 질문 표시' },
  { name: 'chat-composer', title: '입력줄', url: '/#c=@fix', clip: '#composer', pad: 0,
    desc: '입력줄. 위쪽 두 줄: 첫 줄은 받는 모델 탭(Claude·GPT (Codex)·Antigravity·Gemini Web·여러 모델)과 권한 선택·「옵션 ▾」, 둘째 줄은 모델·강도 선택과 「↯ 울트라코드」 단추(Claude일 때). 그 아래 보낼 대화, 입력칸과 ＋ 첨부·⇢ 다른 대화로·◉ 음성 입력·컨텍스트 사용률(%)·보내기, 맨 아래 폴더 줄(⌂ 작업 폴더, 이어서, 세션, 새 대화, 지시문). (「권한·폴더 ▾」 단추는 휴대폰 폭에서만 나옵니다.)' },
  { name: 'chat-composer-options', title: '입력줄 · 「옵션 ▾」', url: '/#c=@fix', prep: [{ click: '#optMenu > button' }],
    clip: '#composer|#optMenu.open .menu', pad: 0, desc: '「옵션 ▾」를 연 모습. 스냅샷, 지휘 모드와 토론 모드. (울트라코드는 이 메뉴가 아니라 둘째 줄의 「↯ 울트라코드」 단추입니다.)' },
  { name: 'chat-lead-manual', title: '지휘 모드 · 직접 지정', url: '/#c=@fix', height: 960,
    prep: leadSetup(false), clip: '#leadDialog', pad: 1, desc: '지휘 모델은 Claude, 두 하위 작업은 같은 GPT 모델에 서로 다른 강도와 역할을 지정합니다.' },
  { name: 'chat-lead-auto', title: '지휘 모드 · 자동 선택', url: '/#c=@fix',
    prep: leadSetup(true), clip: '#leadDialog', pad: 1, desc: '지휘 모델이 각 작업의 난이도에 맞게 하위 모델과 강도를 고르는 설정입니다.' },
  { name: 'chat-lead-unavailable', title: '지휘 모드 · 저장한 모델이나 강도가 사라진 경우', url: '/#c=@fix', height: 960,
    storage: { 'agentchat.model.claude': 'opus', 'agentchat.effort.claude': 'high',
      'agentchat.leadRoster': JSON.stringify({ mode: 'manual', workers: [
        { agent: 'codex', model: 'gpt-legacy', effort: 'medium', role: lang==='en'?'Coupon rules':'쿠폰 규칙 검토' },
        { agent: 'codex', model: 'gpt-6.3-astra', effort: 'legacy', role: lang==='en'?'Rounding':'반올림 시험' },
      ] }) },
    prep: [{ click: '#agClaude' }, { click: '#optMenu > button' }, { click: '#leadBtn' },
      { waitFor: '#leadError:not(:empty)' }, { eval: `(() => {
        if(!document.querySelector('#leadApply').disabled || document.querySelectorAll('#leadRoster [aria-invalid="true"]').length!==2)
          throw Error('Missing model or effort must be marked unavailable');
      })()` }],
    clip: '#leadDialog', pad: 1, desc: '저장한 모델 또는 강도가 사라지면 해당 항목을 표시하고 다시 선택할 때까지 적용을 막습니다.' },
  { name: 'chat-lead-mobile', title: '휴대폰 · 지휘 모드', url: '/#c=@fix', width: 390, height: 844,
    prep: [{ click: '#cfgToggle' }, ...leadSetup(false), { eval: `(() => {
      const scroll=document.querySelector('#leadDialog .leadScroll');
      if(scroll.scrollWidth>scroll.clientWidth+1 || scroll.scrollHeight>scroll.clientHeight+1)
        throw Error('Lead dialog clipped at 390x844: '+[scroll.clientWidth,scroll.scrollWidth,scroll.clientHeight,scroll.scrollHeight].join('/'));
    })()` }], clip: '#leadDialog', pad: 1, desc: '휴대폰에서 같은 모델에 서로 다른 역할과 강도를 지정합니다.' },
  { name: 'chat-lead-composer', title: '지휘 모드 · 전송 전 확인', url: '/#c=@fix',
    prep: leadSetup(false,true), clip: '#composer', pad: 0, desc: '전송 전 지휘 모델과 하위 인원을 확인하고 변경하거나 지휘를 끌 수 있습니다.' },
  { name: 'chat-lead-running', title: '지휘 모드 · 자동 배정', url: '/#c=@fix', late: true, height: 1560,
    prep: [{ post: '/api/setting', body: { codexRunner: 'appserver' } }, ...leadSetup(true,true), { click: '#go' },
      { waitFor: '#live .who[data-worker="2"]', ms: 30000 },
      { waitFor: '#live .send-row[data-channel="guidance"][data-inbox-job] + .send-row[data-channel="answer"][data-outbox-receipt]', ms: 32000 },
      { waitFor: '#live .send-row[data-channel="guidance"][data-outbox-receipt] + .send-row[data-channel="answer"][data-inbox-job]', ms: 12000, wait: 500 },
      { eval: `(() => {
        const label = el => el.querySelector('.who')?.textContent || '';
        const direct = document.querySelector('#live .card.user[data-origin="user"]');
        const children = [...document.querySelectorAll('#live .card.user[data-origin="delegate"]')];
        if (!direct || !/^(사용자|User) → /.test(label(direct)) || children.length!==2 ||
            children.some(el=>!/^(AI 위임|AI assignment) · Claude #[12] → /.test(label(el)))) throw Error('Wrong live prompt sender');
        const rows = [...document.querySelectorAll('#live .send-row')];
        if (document.querySelectorAll('#live .send-pair').length !== 2 || rows.length !== 4 || rows.some(row => row.closest('.live-activity') || !row.querySelector('.send-tag')) ||
            rows.filter(row => row.querySelector('.send-text').textContent === ${JSON.stringify(D.relay.guidance)}).length !== 2 ||
            rows.filter(row => row.querySelector('.send-text').textContent === ${JSON.stringify(D.relay.answer)}).length !== 2 ||
            document.querySelector('#live').textContent.includes('↩')) throw Error('Wrong Send pair');
      })()` },
      { scroll: '#scroll', to: 'bottom', wait: 400 },
      { eval: "(() => { const live=document.querySelector('#live').getBoundingClientRect(), view=document.querySelector('#scroll').getBoundingClientRect(); if(live.top<view.top||live.bottom>view.bottom+1) throw Error('Clipped job cards'); })()" }],
    clip: '#live', pad: 2, desc: '두 작업의 모델, 강도, 난이도와 선택 이유가 보입니다. 지휘 모델과 첫 작업자 양쪽에서 추가 지시와 답변이 한 쌍으로 보입니다.',
    after: [{ release: 'lead-step' }, { release: 'lead-demo', wait: 8000 }, { post: '/api/setting', body: { codexRunner: 'exec' } }, { eval: 'location.reload()', wait: 2600 },
      { waitFor: '#list .commandJob', text: lang==='en'?'Rounding tests':'반올림 시험', ms: 20000 },
      { eval: `(() => { const rows=[...document.querySelectorAll('#list .commandJob')];
        if (![...document.querySelectorAll('#list .card.user[data-origin="delegate"] .who')].some(e=>/Claude #2 → /.test(e.textContent)))throw Error('Wrong saved prompt sender');
        if (rows.length < 3 || !rows.some(e=>e.textContent.includes('gpt-6-luna')&&e.textContent.includes('medium')) || !document.querySelector('#leadBar').hidden)throw Error('Lead history or reset failed'); })()` }] },
  { name: 'chat-send-earlier', title: '작업 과정에 들어간 문답', url: '/#c=@fix', late: true, height: 1560,
    prep: [{ release: 'lead-step' },
      { waitFor: '#live .card.live .steps.open .sl .send-pair + .step + .step', ms: 15000, wait: 600 },
      { scroll: '#scroll', to: '#live .card.live:has(.sl .send-pair)', offset: 35, wait: 400 },
      { eval: "(() => { const el=document.querySelector('#live .card.live:has(.sl .send-pair)'); if (!el || el.querySelector('.tools .send-row') || el.querySelectorAll('.sl .send-pair > .send-row').length!==2) throw Error('Expected a single exchange before the next step'); })()" }],
    clip: '#live .card.live:has(.sl .send-pair)', pad: 2,
    desc: '작업자가 다음 명령을 시작하면 카드 아래의 추가 지시와 답변이 그 명령 위에 함께 표시됩니다.' },
  { name: 'chat-composer-multi', title: '입력줄 · 여러 모델', url: '/#c=@rounding', prep: [{ click: '#agBoth', wait: 600 }], clip: '#composer', pad: 0,
    desc: '「여러 모델」을 누른 모습. 첫 줄의 모델 탭을 눌러 받는 모델을 넣고 빼고(고른 탭에 √), 둘째 줄에는 고른 모델마다 「■ 모델 · 강도 ▾」 단추(■는 그 모델의 색)와 Claude 단추 뒤의 「↯ 울트라코드」가 나옵니다. 보낼 대화 안내도 여러 모델로 바뀝니다.' },
  { name: 'chat-composer-multi-menu', title: '입력줄 · 여러 모델의 모델 단추 메뉴', url: '/#c=@rounding', storage: { 'agentchat.multi': '["claude","codex","antigravity"]', 'agentchat.model.codex': 'gpt-6.3-astra', 'agentchat.effort.codex': 'persistent' },
    prep: [{ click: '#agBoth', wait: 700 }, { click: '#multiPick .mpw[data-a="codex"] > button.mpb', wait: 500 },
      { eval: `(() => { const values = [...document.querySelectorAll('#multiPick .mpw[data-a="codex"] select')].map(el => el.value);
        if (!values.includes('gpt-6.3-astra') || !values.includes('persistent')) throw Error('Codex model or effort missing from the screenshot'); })()` }],
    clip: '#composer|#multiPick .mpw.open .menu', pad: 0,
    desc: '「여러 모델」에 Claude·Codex·Antigravity 셋을 넣고, Codex의 「■ 모델 · 강도 ▾」 단추(GPT-6.3-Astra · persistent)를 눌러 연 메뉴. 메뉴 머리의 회사 이름(Codex)과 그 모델의 「모델」·「강도」 선택. 고른 값이 단추 글자가 됩니다.' },
  { name: 'chat-context-usage', title: '입력줄 · 컨텍스트 사용률', url: '/#c=@rounding', settle: 3000,
    prep: [{ waitFor: '#ctxPct', re: '\\d+%', ms: 10000 }, { click: '#ctxBtn', wait: 900 }, { waitFor: '#ctxMenu', re: 'Antigravity', ms: 6000 }],
    clip: '#composer|#ctxWrap.open .menu', pad: 0,
    desc: '입력칸 아래의 컨텍스트 사용률 단추(지금 고른 모델 세션의 %)를 눌러 펼친 모습. 대화 「반올림 정책 의견 모으기」의 회사별 줄(Claude, Codex, Antigravity): 이름, 모델, 막대와 새 세션 기준 눈금, 「N% 사용 (쓴 토큰 / 창 크기 토큰)」, 잰 시각, 추정치에는 「추정」.',
    how: '재현: 턴마다 쓴 컨텍스트 크기는 가짜 CLI가 보고한 시연 값. Claude 창 크기는 가짜 CLI의 `claude -p /context` 답(1M), Codex는 시연이 exec 방식이라 알림이 없어 표의 값(추정), Antigravity는 늘 추정' },
  { name: 'chat-composer-attach', title: '입력줄 · 첨부한 파일', url: '/#c=@fix',
    prep: [{ files: { sel: '#fileIn', paths: ['@attach\\' + D.attach.png, '@attach\\' + D.attach.csv] }, wait: 1500 }, { eval: `(() => { const t = document.querySelector('#text'); t.value = ${JSON.stringify(D.composerText)}; t.dispatchEvent(new Event('input')); })()` },
      // Pause a real file transfer halfway so both languages capture the same progress.
      { eval: `(() => {
        const send = window.fetch.bind(window);
        window.fetch = async (url, opts) => {
          if (url === '/api/upload/chunk' && opts.headers['X-Upload-Offset'] === String(16 * 1024 * 1024)) {
            window.fetch = send;
            await new Promise(resolve => { window.resumeFile = resolve; });
          }
          return send(url, opts);
        };
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(32 * 1024 * 1024)], 'archive.bin'));
        document.querySelector('#composer').dispatchEvent(new DragEvent('drop', { dataTransfer: dt }));
      })()` }, { waitFor: '#chips .fileProgress', re: '50%', ms: 15000 }],
    after: [{ eval: 'window.resumeFile?.()', wait: 800 }],
    clip: '#composer', pad: 0, desc: '그림과 CSV 파일은 첨부가 끝났고, archive.bin(32 MiB)은 절반을 올렸습니다. 진행률 옆의 ×를 누르면 해당 파일의 업로드를 취소합니다.' },
  { name: 'chat-new', title: '새 대화', url: '/', prep: [{ click: '#newChat', wait: 800 }],
    desc: '「＋ 새 대화」를 누른 모습. 대화 영역에 새 대화 안내가 나오고, 폴더 줄에 새 대화의 프로젝트 선택(「프로젝트: … ▾」)이 나옵니다.' },
  { name: 'chat-new-project', title: '새 대화 · 프로젝트 고르기와 폴더 경고', url: '/',
    prep: [{ post: '/api/projects', body: { op: 'upsertGroup', name: D.adminGroup } }, { eval: 'location.reload()', wait: 3000 }, { click: '#newChat', wait: 1200 }, { click: '#projNew button[data-menu]' },
      { click: '#projNew button[data-np]', text: D.adminGroup, wait: 700 }],
    after: [{ eval: REMOVE_GROUPS([D.adminGroup]) }],
    clip: '#composer', pad: 4,
    desc: '새 대화에서 폴더 줄의 「… ▾」로 다른 프로젝트(관리자 도구)를 고른 모습. 다른 프로젝트(쇼핑몰 서비스)의 대화가 이미 쓰는 폴더라 아래에 「⚠ 이 폴더는 다른 프로젝트(…)의 대화 N개도 씁니다…」 경고와 「새 폴더 만들기」가 나옵니다. (열린 메뉴는 화면이 곧 다시 그려져 그림에 남지 않습니다.)',
    how: '재현: 비교용 프로젝트 「관리자 도구」를 찍기 직전에 만들고 찍은 뒤 지움' },
  { name: 'chat-mode-list', title: '입력줄 · 「권한」 선택지', url: '/#c=@fix',
    prep: [{ eval: `(() => { const s = document.querySelector('#mode'); s.size = s.options.length; s.style.height = 'auto'; s.style.overflow = 'hidden'; s.selectedIndex = 0; })()`, wait: 500 }],
    clip: '#composer', pad: 0,
    desc: '입력줄 「권한」 칸의 네 가지 선택지: 안전 · 명령은 물어봄, 자동 · 묻지 않고 실행, 읽기만, 계획만.',
    how: '재현: 펼친 선택 목록은 화면 그림에 나오지 않아, 같은 선택 상자를 목록 모양(size=4)으로 바꿔 찍음' },

  // ---------------- 카드 ----------------
  { name: 'chat-card-user', title: '요청 카드', url: '/#c=@fix', prep: [{ scroll: '#scroll', to: '#list .card.user', text: D.m.fixUser, offset: 90 }],
    clip: [{ sel: '#list .card.user', text: D.m.fixUser }], pad: 6, desc: '사용자가 보낸 요청 카드. 보낸 사람 → 받은 모델, 시각, 내용 복사(⧉)와 ⋯ 메뉴.' },
  { name: 'chat-card-answer-menu', title: '답변 카드와 ⋯ 메뉴', url: '/#c=@outdated', height: 1000,
    prep: [{ scroll: '#scroll', to: '#list .card.antigravity:not(.user)', offset: 90 }, { click: '#list .card.antigravity:not(.user) .meta .menuwrap > button.more' }],
    clip: [{ sel: '#list .card.antigravity:not(.user)' }, { sel: '#list .card .menuwrap.open .menu' }], pad: 6,
    desc: '대화 「의존성 점검」의 Antigravity 답변 카드(표가 든 답)와 ⋯ 메뉴: Claude에게·Codex에게 검토시키기, 세션 ID 복사, 터미널로, 바뀐 파일, 되돌리기, 여기서 포크, 다른 대화로, 같은 요청 다시 넣기, 작업 기록. (「이 대화 선택」은 전체 보기에서만 나옵니다.)' },
  { name: 'chat-steps-closed', title: '「작업 과정」 접힘', url: '/#c=@fix', prep: [{ scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.fixAnswer, offset: 90 }],
    clip: [{ sel: '#list .card.claude:not(.user)', text: D.m.fixAnswer }], pad: 6, desc: '답변 카드 위쪽의 「▶ 작업 과정 · N단계 · 걸린 시간」 줄(접힌 상태)과 아래 「바뀐 파일」 줄.' },
  { name: 'chat-steps-open', title: '「작업 과정」 펼침', url: '/#c=@fix',
    prep: [{ scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.fixAnswer, offset: 90 }, { eval: `(() => { const c = [...document.querySelectorAll('#list .card.claude:not(.user)')].find(x => x.textContent.includes(${JSON.stringify(D.m.fixAnswer)})); c.querySelector('.steps .sh').click(); })()`, wait: 1500 }, { scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.fixAnswer, offset: 90 }],
    clip: [{ sel: '#list .card.claude:not(.user)', text: D.m.fixAnswer }], pad: 6,
    desc: '「작업 과정」을 펼친 모습. 생각(✻), 찾기(⌕), 읽기(▤), 명령(❯, 실패는 ✕), 중간 발언(❝), 수정(✎)이 차례로 한 줄씩 나옵니다. 줄을 누르면 전체 내용이 펼쳐집니다.' },
  { name: 'chat-steps-pages', title: '「작업 과정」 · 500단계 이후', url: '/#c=@docs', height: 1050,
    prep: [{ eval: `[...document.querySelectorAll('#list .card.claude:not(.user)')].find(c => c.textContent.includes('500')).querySelector('.steps .sh').click()` },
      { waitFor: '#list .steps.open .step-pages select' },
      { click: '#list .steps.open .step-pages button:last-of-type', wait: 500 },
      { waitFor: '#list .steps.open [data-n="500"]' },
      { eval: `(() => { if (document.querySelector('#list .steps.open .step-pages select').value !== '500' || document.querySelectorAll('#list .steps.open .step').length !== 3) throw Error('Expected steps 501–503'); })()` },
      { scroll: '#scroll', to: '#list .steps.open' }],
    clip: '#list .steps.open', pad: 8,
    desc: '503단계가 있는 답변에서 마지막 세 단계를 펼친 모습. 범위를 고르거나 단추를 눌러 다른 단계로 이동합니다.' },
  // a Claude subagent (1.6.0): its row in the steps with Claude Code's figures, opened to its own steps; the turn is added to
  // 「장바구니 합계 버그 수정」, so it is taken late, and the two shots after it (its helper log, the usage panel) use the same turn
  { name: 'chat-steps-subagent', title: '「작업 과정」 · 하위 에이전트', url: '/#c=@fix', height: 1100, late: true,
    prep: [{ send: { agent: 'claude', text: D.REQ.agents, conv: 'fix', mode: 'safe', key: 'agents' } },
      { waitFor: '#list .card.claude:not(.user)', text: D.m.agentsAnswer, ms: 30000, wait: 1500 },
      { eval: `[...document.querySelectorAll('#list .card.claude:not(.user)')].find(x => x.textContent.includes(${JSON.stringify(D.m.agentsAnswer)})).querySelector('.steps .sh').click()`, wait: 1500 },
      { eval: `[...document.querySelectorAll('#list .card.claude:not(.user)')].find(x => x.textContent.includes(${JSON.stringify(D.m.agentsAnswer)})).querySelector('.steps .step.agent').click()`, wait: 900 },
      { scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.agentsAnswer, offset: 90 }],
    clip: [{ sel: '#list .card.claude:not(.user)', text: D.m.agentsAnswer }], pad: 6,
    desc: '하위 에이전트를 쓴 Claude 턴의 「작업 과정」을 펼치고 하위 에이전트 줄을 연 모습. 머리 줄은 이 턴이 직접 한 단계만 셉니다(생각 1 · 하위 에이전트 1). 하위 에이전트 줄(⑂ 「하위 에이전트 · 테스트가 없는 함수 찾기」) 끝에 Claude Code가 보고한 값(완료 · 걸린 시간 · 도구 3회 · 토큰)이 붙고, 그 아래로 하위 에이전트가 한 단계(중간 발언, 내용 검색, 파일 읽기 두 번, 찾은 결과)가 점선 안쪽에 들여 써집니다. 답변 아래 사용량 줄에는 「하위 에이전트 등 입력 … · 출력 …」이 붙습니다.',
    how: '재현: 가짜 Claude가 Claude Code 2.1.341과 같은 하위 에이전트 이벤트(task_started·task_progress·task_notification, parent_tool_use_id가 붙은 하위 에이전트 메시지, 결과의 모델별 사용량)를 냄' },
  { name: 'chat-child-log-claude', title: '보조 세션 · Claude 하위 에이전트의 작업 로그', url: '/#c=@fix', height: 1300, late: true,
    prep: [{ eval: 'location.reload()', wait: 3500 }, { click: '#convs .child-sessions > summary' }, { click: '#convs .child-sessions button[data-agent="claude"]', wait: 600 },
      { waitFor: '#childPanel .step', ms: 8000 }, { wait: 800 }],
    after: [{ claudeSubagents: false }],
    clip: '#childPanel', pad: 0,
    desc: '대화 「장바구니 합계 버그 수정」의 보조 세션 목록에서 Claude 하위 에이전트 「테스트가 없는 함수 찾기」를 연 오른쪽 패널. 안내 「장바구니 합계 버그 수정의 보조 세션」 아래에 누가 무엇을 썼는지(Claude 하위 에이전트 · Explore · Haiku 5.5 · 완료 · 걸린 시간 · 도구 3회)와 모든 호출을 더한 토큰(입력 · 캐시 읽기 · 캐시 쓰기 · 출력 · 호출 수)이 나오고, 그 아래로 위임받은 작업, 중간 발언, 내용 검색, 파일 읽기, 찾은 결과가 시각과 함께 한 줄씩 나옵니다.',
    how: '재현: 가짜 Claude가 하위 에이전트의 기록을 Claude Code처럼 시연 홈 폴더의 .claude\\projects\\…\\subagents에 남김(찍은 뒤 지움)' },
  // since 1.4.0 a changed file opens in the side pane (it used to unfold under the card)
  { name: 'chat-changed-files-diff', title: '「바뀐 파일」을 눌러 옆 패널에 연 변경', url: '/#c=@fix',
    prep: [{ scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.fixAnswer, offset: 90 },
      { eval: `[...document.querySelectorAll('#list .card.claude:not(.user)')].find(x => x.textContent.includes(${JSON.stringify(D.m.fixAnswer)})).querySelector('.turn-files-bar a[data-diff]').click()`, wait: 600 },
      { waitFor: '#sidePanel .sp-host:not([hidden]) .code-diff-card', ms: 10000, wait: 900 },
      { scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.fixAnswer, offset: 90 }],
    desc: '답변 카드의 「바뀐 파일」에서 cart.js를 누른 모습. 오른쪽 옆 패널에 cart.js 탭이 열리고 그 턴의 변경(지운 줄·넣은 줄)이 나옵니다. 탭의 「원문」을 누르면 지금 파일이 보이고, 「작업 기록에서 크게 보기 ↗」로 작업 기록 화면이 열립니다.' },
  { name: 'chat-card-files-menu', title: '답변 카드 · 「바뀐 파일」 줄과 ⋯ 메뉴', url: '/#c=@fix', height: 1000,
    prep: [{ scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.fixAnswer, offset: 90 }, { eval: `(() => { const c = [...document.querySelectorAll('#list .card.claude:not(.user)')].find(x => x.textContent.includes(${JSON.stringify(D.m.fixAnswer)})); c.querySelector('.meta .menuwrap > button.more').click(); })()`, wait: 500 }],
    clip: [{ sel: '#list .card.claude:not(.user)', text: D.m.fixAnswer }, { sel: '#list .card .menuwrap.open .menu' }], pad: 6,
    desc: '파일을 바꾼 Claude 답변 카드(장바구니 합계 수정). 카드 아래 「바뀐 파일: cart.js」 줄과 끝의 「작업 기록 ↗」, 오른쪽 위 ⋯ 메뉴를 연 모습(맨 아래 「작업 기록」).' },
  { name: 'chat-live-approval', title: '실행 중인 턴의 작업 과정과 승인 카드', url: '/', live: true,
    height: 1000,
    // the turn's conversation is not in the list while its first turn runs, so the other conversations' live cards are hidden instead
    // (what choosing that conversation would show)
    how: '재현: 다른 대화의 진행 카드를 숨겨 이 턴의 카드만 남김(그 대화를 고른 화면과 같은 모양)',
    prep: [{ waitFor: '#live .card.approval', text: 'npm run coverage', ms: 10000 },
      { eval: `[...document.querySelector('#live').children].forEach(e => { if (!e.textContent.includes(${JSON.stringify(D.m.coverage)}) && !e.textContent.includes('npm run coverage')) e.style.display = 'none'; })`, wait: 400 },
      { eval: `[...document.querySelectorAll('#live .card.live.hassteps')].find(x => x.textContent.includes(${JSON.stringify(D.m.coverageThink)}))?.querySelector('.steps')?.classList.add('open')`, wait: 600 },
      { scroll: '#scroll', to: '#live .card.user', text: D.m.coverage, offset: 16 }],
    clip: [{ sel: '#live .card.user', text: D.m.coverage }, { sel: '#live .card.live.hassteps', text: D.m.coverageThink }, { sel: '#live .card.approval', text: 'npm run coverage' }], pad: 6,
    desc: '권한 「안전」으로 도는 Claude 턴(커버리지 리포트 만들기)이 명령을 실행하려는 순간. 같은 턴의 승인 카드(허용 · 이 작업에서 같은 도구 계속 허용 · 거부), 요청 카드, 그 아래 진행 카드(「진행 중」과 펼친 작업 과정의 생각 한 줄). 승인을 기다리는 중에 창을 새로 연 모습이라 승인 카드가 맨 위에 있습니다(창을 열어 둔 채였다면 진행 카드 아래에 붙습니다).' },
  { name: 'chat-note-received', title: '다른 대화에서 온 AI 메모', url: '/#c=@readme', prep: [{ scroll: '#scroll', to: 'bottom' }],
    clip: [{ sel: '#list .send-row', text: 'CHANGELOG' }], pad: 6,
    desc: '다른 대화의 Claude가 남긴 AI 메모입니다. 작업 중인 모델이 없으면 대화에 한 줄로 남고 다음 턴에서 읽습니다.' },
  { name: 'chat-card-running', title: '실행 중인 카드', url: '/#c=@fix', live: true, prep: [{ waitFor: '#live .card.live.hassteps', ms: 10000 }, { wait: 1500 }, { eval: `document.querySelector('#live .card.live.hassteps .steps')?.classList.add('open')`, wait: 600 }, { scroll: '#scroll', to: '#live .card.live.hassteps', offset: 90 }],
    clip: [{ sel: '#live .card.live.hassteps' }], pad: 6,
    desc: '답을 만드는 중인 Claude 카드. 「Claude · 진행 중 N초」, 폴더, 지시문, 「중단」 단추, 펼친 「작업 중」 단계 목록과 중간 발언.' },
  // startLive holds all four Claude slots. The fifth request waits until we lift the limit after the shot.
  { name: 'chat-queue-limit', title: '동시 실행 한도로 대기 중인 새 대화', url: '/', live: true, height: 620,
    prep: [
      { eval: `(async () => {
        setAgent('claude');
        await document.querySelector('#newSess').onclick();
        if (!state.fresh || state.sel) throw Error('Expected a fresh conversation');
        const field = document.querySelector('#text');
        field.value = ${JSON.stringify(queueRequest)};
        field.dispatchEvent(new Event('input'));
        await send(false);
      })()` },
      { waitFor: '#live .card.live button[data-parallel]', text: ui('동시 실행 설정'), ms: 8000, wait: 4600 },
      { eval: `(() => {
        const id = [...state.freshJobs][0], job = state.jobs[id], card = document.getElementById('live-' + id), go = document.querySelector('#go');
        if (job?.status !== 'queued' || job.reason !== 'limit' || !card?.querySelector('button[data-parallel]') ||
            !card.querySelector('.js').textContent.includes(waitMessage('limit')) || card.querySelector('button[data-preempt]') ||
            !go.disabled || go.textContent !== ${JSON.stringify(ui('대기 중'))}) throw Error('Expected a capacity queue with automatic start');
      })()` },
      { scroll: '#scroll', to: 'bottom' }],
    clip: [{ sel: '#live .card.user', text: queueRequest }, '#live .card.live:has(button[data-parallel])', '#composer .in'], pad: 6,
    after: [{ click: '#live .card.live button[data-parallel]' },
      { eval: `(async () => {
        const choose = ${chooseParallel};
        const request = state.jobs[[...state.freshJobs][0]];
        if (request?.status !== 'queued' || request.reason !== 'limit') throw Error('Expected a queued request');
        try {
          await choose('unlimited');
          for (let i = 0; request.status !== 'done' && i < 150; i++) await new Promise(r => setTimeout(r, 50));
          if (request.status !== 'done' || !request.ok) throw Error('The fifth demo request did not finish after lifting the limit');
        } finally { await choose(4); }
      })()` }],
    desc: '다른 대화에서 Claude의 동시 실행 한도를 채운 동안 새 대화로 보낸 요청. 카드에 대기 순서와 자동 시작 안내, 「동시 실행 설정」 단추가 보이고 입력란 옆에는 「대기 중」이 표시됩니다.',
    how: '모의 Claude 작업 네 개가 실행 중일 때 새 대화에서 다섯 번째 요청을 보냅니다. 촬영한 뒤 카드의 「동시 실행 설정」에서 「무제한」을 골라 대기 요청이 완료되는지 확인하고 한도를 복원합니다.' },
  // the failed turn of conversation 5 (seed); an ended card is drawn under its request from the step record (#list [data-endjob])
  { name: 'chat-card-failed', title: '실패한 카드', url: '/#c=@deploy',
    prep: [{ waitFor: '#list .card.ended.failed', ms: 10000 }, { eval: `document.querySelector('#list .card.ended.failed .steps .sh')?.click()`, wait: 900 }, { scroll: '#scroll', to: 'bottom' }],
    clip: [{ sel: '#list .card.user', text: D.m.deploy, last: true }, { sel: '#list .card.ended.failed' }], pad: 6,
    desc: '실패한 Codex 턴의 요청과 카드. 카드는 요청 바로 아래 시간 순서의 자리에 놓이고, 「Codex」 뒤에 빨간 「✕ 실패」, 펼친 작업 과정의 실패한 명령(✕ 명령 실행 … exit 1), 맨 아래 ⚠ 오류 문구가 나옵니다. 카드 왼쪽 선이 빨갛습니다.' },
  // a turn stopped with 「중단」 while it worked (seed: conversation 6, POST /api/stop after its first sentence)
  { name: 'chat-card-stopped', title: '중지된 카드', url: '/#c=@csv',
    prep: [{ waitFor: '#list .card.ended.stopped', ms: 10000 }, { eval: `document.querySelector('#list .card.ended.stopped .steps .sh')?.click()`, wait: 900 }, { scroll: '#scroll', to: 'bottom' }],
    clip: [{ sel: '#list .card.user', text: D.m.csvStop, last: true }, { sel: '#list .card.ended.stopped' }], pad: 6,
    desc: '작업 중에 「중단」으로 멈춘 Claude 턴의 요청과 카드. 「Claude」 뒤 회색 「■ 중지됨」, 펼친 작업 과정(생각, 파일 읽기), 멈추기 전까지 받은 답, 맨 아래 중지 이유(사용자가 중단). 카드 왼쪽 선은 흐린 회색이고, 새로고침해도 요청 바로 아래 같은 자리에 같은 모양으로 다시 그려집니다.',
    how: '실제(가짜 CLI가 답 일부를 보낸 뒤 /api/stop으로 멈춘 턴)' },
  { name: 'chat-approval-command', title: '명령 승인 카드', url: '/', live: true, prep: [{ waitFor: '#live .card.approval', text: 'npm run coverage', ms: 10000 }, { scroll: '#scroll', to: '#live .card.approval', text: 'npm run coverage', offset: 16 }],
    clip: [{ sel: '#live .card.approval', text: 'npm run coverage' }], pad: 6,
    desc: '권한 「안전」인 Claude 턴이 명령을 실행하려 할 때 뜨는 승인 카드. ⚠ 승인 요청 · Claude, 도구 Bash, 실행할 명령, 「전체 입력 보기」, 허용 · 이 작업에서 같은 도구 계속 허용 · 거부.' },
  { name: 'chat-approval-settings', title: '「설정 변경」 승인 카드', url: '/', live: true, prep: [{ waitFor: '#live .card.approval', text: ui('설정 변경'), ms: 10000 }, { scroll: '#scroll', to: '#live .card.approval', text: ui('설정 변경'), offset: 16 }],
    clip: [{ sel: '#live .card.approval', text: ui('설정 변경') }], pad: 6, desc: '모델이 창의 설정(여기서는 새 세션 기준 20만 → 40만 토큰)을 바꾸려 할 때 뜨는 승인 카드.' },
  { name: 'chat-approval-merge', title: '「분기 합치기」 승인 카드', url: '/', live: true, prep: [{ waitFor: '#live .card.approval', text: ui('분기 합치기'), ms: 10000 }, { scroll: '#scroll', to: '#live .card.approval', text: ui('분기 합치기'), offset: 16 }],
    clip: [{ sel: '#live .card.approval', text: ui('분기 합치기') }], pad: 6, how: '재현: 실제 분기 없이 같은 승인 경로(/api/approval/ask)로 같은 문구의 카드를 띄움',
    desc: '모델이 작업 분기(work_branch)를 프로젝트 폴더에 합치려 할 때 뜨는 승인 카드. 합칠 분기, 바뀌는 파일, 시험·보안·설정 파일 포함 여부.' },
  { name: 'chat-notes', title: '대화에 남긴 AI 메모', url: '/#c=@rounding',
    prep: [{ scroll: '#scroll', to: '#list .card.user', text: D.m.rounding2, offset: 90 },
      { eval: "if (document.querySelectorAll('#list .send-group:not([open]) [data-channel=note]').length!==2) throw Error('Missing the folded note pair')" }],
    clip: [{ sel: '#list .card.user', text: D.m.rounding2 }, { sel: '#list .cmp', text: 'ROUNDING' }, '#list .send-group:has([data-channel="note"])'], pad: 6,
    desc: 'Codex가 연달아 보낸 AI 메모 두 건이 한 줄로 접혀 있습니다. Send를 누르면 두 메모를 읽을 수 있습니다.' },
  // taller than the default: the English answers are longer and would run under the composer
  { name: 'chat-multi-answers', title: '여러 모델 답 나란히', url: '/#c=@rounding', height: 1000, prep: [{ scroll: '#scroll', to: 'top' }],
    clip: [{ sel: '#list .card.user', text: D.m.rounding }, { sel: '#list .cmp' }], pad: 6, desc: '한 요청을 세 모델에 함께 보낸 결과. 요청 카드는 하나(사용자 → Claude · Codex · Antigravity)이고 답은 「같은 요청에 대한 답 3개」로 나란히 놓입니다. 「☰ 위아래로 보기」로 바꿀 수 있습니다.' },
  { name: 'chat-delegation', title: '위임 요청과 결과', url: '/#c=@fix', height: 1280, prep: [
      { eval: `(() => {
        const tags = [...document.querySelectorAll('#list .card.user .who')].map(el=>el.textContent);
        if (!tags.some(t=>/^(AI 위임|AI assignment) · Claude #1 → Codex$/.test(t)) ||
            !tags.some(t=>/^(사용자|User) → Codex$/.test(t))) throw Error('Missing sender on saved requests to Codex');
      })()` },
      { scroll: '#scroll', to: '#list .card.user', text: ui('AI 위임 · {0} #{1}', 'Claude', 1), offset: 90 }],
    clip: [{ sel: '#list .card.user', text: ui('AI 위임 · {0} #{1}', 'Claude', 1) }, { sel: '#list .card.codex:not(.user)', text: D.m.codexReview }, { sel: '#list .card.claude:not(.user)', text: D.m.reviewSum }, { sel: '#list .card.user[data-origin="user"]', text: ui('사용자') + ' → Codex' }], pad: 6,
    desc: 'Codex가 받은 두 요청입니다. Claude가 맡긴 첫 작업에는 「AI 위임 · Claude #1 → Codex」가, 사용자가 직접 보낸 후속 질문에는 「사용자 → Codex」가 표시됩니다.' },
  { name: 'chat-send-folded', title: '끝난 대화에서 접힌 Send 내역', url: '/#c=@fix', height: 1180,
    prep: [{ scroll: '#scroll', to: '#list .send-group', offset: 110 },
      { waitFor: '#list .send-group:not([open]) > summary' }],
    clip: ['#list .card.user[data-origin="delegate"]', '#list .send-group', { sel: '#list .card.codex:not(.user)', text: D.m.codexReview }], pad: 6,
    desc: '질문과 답변 한 쌍, 지시와 답변 두 쌍이 한 줄로 접혀 있습니다.' },
  ...[false, true].map(mobile => ({
    name: mobile ? 'chat-send-mobile' : 'chat-relay', title: mobile ? '휴대폰에서 Send 내역 펼치기' : '지시와 질문에 연결된 답변',
    url: '/#c=@fix', width: mobile ? 390 : 1366, height: mobile ? 960 : 1280,
    prep: [{ click: '#list .send-group > summary', wait: 180 },
      { scroll: '#scroll', to: '#list .send-group[open]', offset: 60 },
      { eval: "(() => { const pairs=[...document.querySelectorAll('#list .send-group[open] .send-pair')]; if(pairs.length!==3 || pairs.some((p,i)=>p.children.length!==2 || p.lastElementChild.dataset.channel!=='answer'|| [...p.children].some(r=>r._source.number!==13+i))) throw Error('Expected three matched Send pairs'); })()" }],
    clip: '#list .send-group[open]', pad: 5,
    desc: '지시나 질문 바로 아래에 같은 번호의 답변이 들여쓰기와 연결선으로 표시됩니다.' })),
  ...[false, true].map(mobile => ({
    name: mobile ? 'chat-user-choice-mobile' : 'chat-user-choice',
    title: mobile ? '휴대폰에서 답변 선택' : '진행 중인 턴의 Send 메시지와 사용자 알림, 답변 요청',
    url: '/#c=@fix', late: true, width: mobile ? 390 : 1366, height: mobile ? 844 : 1080,
    prep: [{ post: '/api/setting', body: { codexRunner: 'appserver' } },
      { send: { agent: 'codex', text: D.REQ.userChoice, conv: 'fix', mode: 'safe', key: 'user-choice' } },
      { waitFor: '#promptTray .question .up-option', ms: 15000 },
      { send: { agent: 'claude', text: D.REQ.sendTip, conv: 'docs', mode: 'auto', key: 'send-tip' } },
      { waitJob: 'send-tip' }, { waitFor: '#live .live .send-row[data-channel="note"]', ms: 15000 },
      ...(mobile ? [{ click: '#promptTray .up-close', wait: 300 }] : []),
      { scroll: '#scroll', to: 'bottom' }, { wait: 300 }],
    after: [{ click:'#promptTray .up-option', wait:400 }, { release: 'user-choice' }, { waitJob: 'user-choice' },
      { post: '/api/setting', body: { codexRunner: 'exec' } }],
    clip: mobile ? ['#live .live .send-row', '#promptTray'] : ['#live .card.live:has(.send-row)', '#promptTray'], pad: mobile ? 1 : 3,
    desc: mobile ? '선택지를 터치해 답하거나 직접 입력할 수 있습니다.' :
      'Claude의 메모는 실행 중인 Codex 카드 아래에 표시됩니다. Codex가 사용자에게 보낸 알림과 보고서 형식을 묻는 선택창은 입력창 위에 있습니다.',
  })),
  { name: 'chat-review', title: '자동 검토 턴', url: '/#c=@readme', prep: [{ scroll: '#scroll', to: 'bottom' }],
    clip: [{ sel: '#list .card.user', text: ui('자동 검토') }, { sel: '#list .card.claude:not(.user)', text: D.m.reviewed }], pad: 6, desc: '「자동 검토 → Claude」 요청 카드와 Claude의 검토 답. 이 대화는 고른 대화 줄에서 「자동 검토: Claude가 검토」로 켜 두어 Codex 답이 끝날 때마다 검토 턴이 붙습니다.' },

  // ---------------- 서랍 패널 ----------------
  { name: 'chat-panel-settings', title: '⚙ 설정 패널', url: '/', clip: '#drawer > .panel', pad: 0, height: 2900,
    prep: [{ click: '#settingsBtn', wait: 800 }, { eval: `(${chooseParallel})('unlimited')` }],
    after: [{ eval: `(${chooseParallel})(4)` }],
    desc: '⚙ 설정에서 화면 언어, AI 계정 관리, 모델별 기본값, 창을 처음 열었을 때(받는 모델·권한·작업 폴더), 동작(제목 붙이기·동시 실행 「무제한」 선택·새 세션 기준), 모델 간 전달·위임 제한, 커밋 표기(작성자·모델을 공동 작성자로 적기·커밋 주인), 옆 패널(다른 기기에서 터미널 입력·브라우저 조작 허용), 이 기기(턴이 끝나면 소리와 알림으로 알리기). 「이 기기」만 이 브라우저에 저장되고 나머지는 서버에 저장됩니다. (화면 테마는 하나라 고르는 칸이 없습니다.)' },
  { name: 'chat-panel-accounts', title: '⚙ 설정 · AI 계정 관리', url: '/#c=@fix', height: 1810, clip: '#accountsPanel', pad: 0,
    prep: [{ click: '#settingsBtn', wait: 500 }, { click: '#accountsBtn' },
      { waitFor: '#accountList .acct-row', text: ui('로그인됨'), ms: 14000, wait: 350 }],
    desc: '실행 PC의 CLI 로그인과 잔여 한도, 대화별 계정 선택. Antigravity에서는 저장한 별칭을 선택한 뒤 Google에서 다시 로그인합니다.' },
  { name: 'chat-panel-settings-lang', title: '⚙ 설정 · 화면 언어', url: '/', prep: [{ click: '#settingsBtn', wait: 800 }], height: 1200,
    clip: [{ sel: '#settingsPanel > h3', text: ui('화면 언어 · Language') }, { sel: '#settingsPanel > .row:has(#langSel)' }], pad: 8,
    desc: '⚙ 설정 맨 위 「화면 언어 · Language」 줄. 자동 · Auto(서버가 도는 컴퓨터의 언어), 한국어, English. 서버에 저장되어 모든 기기에 적용되고, 화면과 서버 안내만 바뀌며 모델에게 보내는 글과 대화 내용은 그대로입니다.' },
  { name: 'chat-panel-settings-commit', title: '⚙ 설정 · 커밋 표기', url: '/', prep: [{ click: '#settingsBtn', wait: 800 }], height: 2300,
    clip: [{ sel: '#settingsPanel > h3', text: ui('커밋 표기') }, { sel: '#settingsPanel > .row:has(#cmOwner)' }], pad: 8,
    desc: '⚙ 설정의 「커밋 표기」 묶음. 작성자(사용자 — 모델은 공동 작성자 / 모델 — 사용자는 커미터·공동 작성자), 「모델을 공동 작성자로 적기」, 커밋 주인(비우면 저장소의 git 설정)과 각 설명.' },
  // the rows show once the page knows the server can start a terminal (/api/terms) and has Chrome or Chromium (/api/browser/tabs)
  { name: 'chat-panel-settings-side-pane', title: '⚙ 설정 · 옆 패널', url: '/', height: 2300,
    prep: [{ click: '#settingsBtn', wait: 800 }, { waitFor: '#spTermRow', ms: 8000, wait: 0 }, { waitFor: '#spBrowserRow', ms: 8000 }],
    clip: [{ sel: '#settingsPanel > h3', text: ui('옆 패널') }, { sel: '#spTermRow' }, { sel: '#spBrowserRow' }], pad: 8,
    desc: '⚙ 설정의 「옆 패널」 묶음. 「다른 기기에서 터미널 입력 허용」과 「다른 기기에서 브라우저 조작 허용」(둘 다 기본 꺼짐)과 각 설명. 켤 때 한 번 묻고, 이 PC에서 연 창에서만 바꿀 수 있습니다. 이 PC에 터미널을 띄울 방법(node-pty나 Codex CLI)이 없으면 터미널 줄이, Chrome도 Chromium도 없으면 브라우저 줄이 나오지 않습니다.' },
  // Keep the usage panel and its close-up on the same set of demo turns.
  { name: 'chat-panel-usage', title: '사용량 패널', url: '/', prep: usagePanel(true), clip: '#drawer > .panel', pad: 0, height: 4600, late: true,
    desc: '맨 위에 도구별 구독 한도와 사용률, 오늘·최근 7일·전체 비교표, 최근 7일 API 환산액이 보입니다. 그 아래에서 한국 시간 기준 7일을 직접 선택해 토큰과 환산액을 일별·모델별로 확인한 모습입니다.' },
  { name: 'chat-usage-models', title: '사용량 · 모델별 API 환산액', url: '/', prep: usagePanel(true), height: 4600, late: true,
    clip: [{ sel: '#usageReport h3:has(+ #usagePlanner)' }, { sel: '#usagePlanner + .tw' }], pad: 8,
    desc: 'Orchestrator는 기획 모델별로 환산합니다. Opus 5.6 본 대화와 하위 작업은 두 줄로 나누어 보여 줍니다.' },
  { name: 'chat-panel-schedule', title: '예약 패널', url: '/', prep: panel('#schedBtn'), clip: '#drawer > .panel', pad: 0, height: 1300,
    desc: '예약: 정한 시각에 지시를 실행하는 예약(시연: 평일 09:00 「아침 테스트 점검」)과 하루 한 번 다이제스트.' },
  { name: 'chat-panel-team', title: '팀 패널', url: '/', prep: panel('#teamBtn'), clip: '#drawer > .panel', pad: 0, height: 1300,
    desc: '팀: 역할을 가진 여러 대화에 한 작업을 나눠 맡기는 팀(시연: 「구현과 검토」, 차례로 진행).' },
  { name: 'chat-panel-projects', title: '프로젝트 패널', url: '/#c=@fix', prep: [{ click: '#toolsBtn' }, { click: '#projBtn', wait: 1200 }], clip: '#drawer > .panel', pad: 0, height: 1200,
    desc: '대화 「장바구니 합계 버그 수정」을 고른 채 연 프로젝트. 「선택한 대화」의 프로젝트 지정(지정 안 됨 · 폴더 기준: 쇼핑몰 서비스, 「지정」), 프로젝트 목록(시연: 「쇼핑몰 서비스」에 주 폴더 W:\\shop-cart와 문서 폴더 W:\\shop-docs, 「이름」·「상위」·「폴더 추가」·「삭제」·「빼기」), 「새 프로젝트」.' },
  { name: 'chat-panel-projects-all', title: '프로젝트 패널 · 대화를 고르지 않음', url: '/', prep: [{ click: '#toolsBtn' }, { click: '#projBtn', wait: 1200 }], clip: '#drawer > .panel', pad: 0, height: 1200,
    desc: '대화를 고르지 않고 연 프로젝트. 안내 글, 「프로젝트 N개」 목록(시연: 「쇼핑몰 서비스」의 이름·id·대화 수와 「이름」·「상위」·「폴더 추가」·「삭제」, 폴더 줄 「⌂ 경로 · 역할」(버전을 추적하는 폴더면 「· 버전 추적」이 붙음)과 「빼기」), 맨 아래 「새 프로젝트」.' },
  { name: 'chat-panel-projects-clash', title: '프로젝트 패널 · 메모리 폴더 경고', url: '/',
    prep: [{ eval: CLASH(D.clashGroups, D.clashFolders), wait: 600 }, { click: '#toolsBtn' }, { click: '#projBtn', wait: 1200 }],
    after: [{ eval: REMOVE_GROUPS(D.clashGroups) }],
    clip: [{ sel: '#drawer > .panel .ph' }, { sel: '#drawer > .panel .hint', text: D.clashFolders[0] }], pad: 6,
    desc: '서로 다른 프로젝트(주문 관리, 결제 관리)의 폴더 W:\\주문서와 W:\\결제창이 같은 Claude 메모리 폴더 이름이 될 때 패널 위쪽에 뜨는 「⚠ Claude 메모리 폴더가 겹칩니다: …」 경고.',
    how: '재현: 한글 이름 폴더를 가진 프로젝트 둘을 찍기 직전에 만들고 찍은 뒤 지움' },
  { name: 'chat-panel-codex', title: 'Codex 승인 패널', url: '/',
    // the demo runs Codex in exec mode (its fake CLI does not speak app-server); the panel is shown with the default the window ships with
    prep: [{ post: '/api/setting', body: { codexRunner: 'appserver' } }, { eval: 'location.reload()', wait: 2500 }, ...panel('#codexBtn')], after: [{ post: '/api/setting', body: { codexRunner: 'exec' } }], clip: '#drawer > .panel', pad: 0, height: 1000,
    desc: 'Codex 승인: Codex가 승인을 물을 때 카드로 받을지(이 창의 카드로 받기)와 설명, 「항상 허용한 항목」 목록(시연: 「Computer Use · Google Chrome」 하나)과 「허용 취소」.',
    how: '재현: 「항상 허용」 항목 하나는 시연 설정 파일(webchat-sessions.json)에 미리 넣음' },
  { name: 'chat-panel-access', title: '접속 패널', url: '/', prep: panel('#accessBtn'), clip: '#drawer > .panel', pad: 0, height: 1000,
    desc: '다른 기기 접속(평문 비밀번호 방식, 프록시 모드로 띄운 서버): 다른 기기가 넣을 비밀번호(시연 값)와 「복사」, 로그인된 기기 수, 비밀번호 파일 위치(프로그램 폴더의 access\\password.txt. 시연에서는 W:\\acc-studio\\access\\password.txt), 외부 프록시 모드 안내, 「비밀번호 새로 만들기 (모든 기기 로그아웃)」, 「무중단 적용」, 「화면만 적용」, 「서버 다시 시작」. (--lan으로 띄우면 같은 네트워크 주소 줄이 더 나옵니다.)', how: '실제(비밀번호는 시연 값, 비밀번호 폴더는 시연 드라이브의 W:\\acc-studio\\access)' },
  { name: 'chat-panel-instructions', title: '고정 지시문 패널', url: '/#c=@fix', prep: [{ click: '#instrBtn', wait: 900 }], clip: '#drawer > .panel', pad: 0, height: 1200,
    desc: '지시문: 모든 요청 앞에 붙는 전역 지시문과 이 폴더의 지시문, 적용할 모델.' },
  { name: 'chat-panel-snapshots', title: '스냅샷 패널', url: '/#c=@fix', prep: [{ click: '#optMenu > button' }, { click: '#snapBtn', wait: 1200 }], clip: '#drawer > .panel', pad: 0, height: 1200,
    desc: '스냅샷: 이 폴더에서 턴을 시작하기 전에 저장한 상태 목록과 되돌리기.' },
  { name: 'chat-panel-review', title: '자동 검토 설정 패널', url: '/#c=@readme', prep: [{ click: '#banner .menuwrap > button[data-menu]' }, { click: '#reviewCfg', wait: 900 }], clip: '#drawer > .panel', pad: 0, height: 1200,
    desc: '「검토 설정」: 이 대화의 자동 검토 모델·권한·모델 선택과 검토 지시문.' },
  { name: 'chat-panel-relay', title: '다른 대화로 보내기 패널', url: '/#c=@fix', prep: [{ click: '#relayBtn', wait: 900 }], clip: '#drawer > .panel', pad: 0, height: 1000,
    desc: '다른 대화로: 입력한 지시(와 고른 답)를 다른 대화에 새 턴으로 보내는 패널.' },
  { name: 'chat-panel-role', title: '역할', url: '/#c=@fix', prep: [{ click: '#banner .menuwrap > button[data-menu]' }, { click: '#roleSel', wait: 900 }], clip: '#drawer > .panel', pad: 0, height: 1000,
    desc: '「역할」: 이 대화의 역할 이름과 역할 지시문(팀 협업에 쓰임).' },
  { name: 'chat-debate', title: '토론 모드 줄', url: '/#c=@rounding', prep: [{ click: '#optMenu > button' }, { click: '#debateBtn', wait: 600 }], clip: '#composer', pad: 0,
    desc: '「옵션 ▾ → 토론 모드」를 켠 입력줄. 먼저 말할 모델, 상대, 왕복 횟수, 방식(반박·검증/협력·보완), 도구(말로만/읽기 허용/작업 허용), 토론 시작.' },
  { name: 'chat-dialog-confirm', title: '확인 대화상자', url: '/#c=@fix',
    prep: [{ click: '#toolsBtn' }, { click: '#projBtn', wait: 1200 }, { eval: `(() => { const s = document.querySelector('#projAssign'); if (s) { s.selectedIndex = s.options.length - 1; } document.querySelector('#projAssignGo')?.click(); })()`, wait: 700 }],
    clip: '.ask .askb', pad: 10, desc: '등록·지정처럼 되돌리기 번거로운 일을 하기 전에 한 번 더 묻는 창(여기서는 대화의 프로젝트 지정). 「취소」·「계속」.' },
  { name: 'chat-dialog-text', title: '글 입력 대화상자', url: '/#c=@fix', prep: [{ click: '#convs .conv.sel button[data-rename]', wait: 700 }],
    clip: '.ask .askb', pad: 10, desc: '이름 바꾸기처럼 글을 받는 창. 입력칸, 「취소」·「확인」(Enter로도 확인).' },
  // opened and never confirmed: the next shot starts from a fresh page
  { name: 'chat-dialog-delete', title: '대화 삭제 확인 창', url: '/#c=@fix', height: 1100, prep: [{ click: '#banner .menuwrap > button[data-menu]' }, { click: '#delSel', wait: 700 }],
    clip: '.ask .askb', pad: 10,
    desc: '「대화 메뉴 ▾」(또는 대화 줄의 ⋮)에서 「대화 삭제」를 누르면 뜨는 창. 「「장바구니 합계 버그 수정」 대화를 삭제할까요?」, 지우는 것(이 창에 남은 요청·답변·작업 과정·턴 기록·첨부 파일, 되돌릴 수 없음)과 남는 것(각 CLI가 보관하는 세션 파일, 프로젝트의 파일 버전 기록), 「취소」와 빨간 「삭제」.' },

  // ---------------- 옆 패널 (web/side-pane.js) ----------------
  // The tabs are opened as a click on a file link would open them (sidePane / paneFile above). The terminal shots run on the
  // demo server's scripted terminal (demo-pty.js, pty.json from world.js); the browser shot opens the demo site (capture.js
  // startSite) in the Chrome instance the demo server starts. Each closes what it opened afterwards, so no other shot shows those tabs.
  { name: 'side-pane-file', title: '옆 패널 · 파일 원문', url: '/#c=@fix', height: 620, prep: paneFile('src/cart.js'), clip: '#sidePanel', pad: 0,
    desc: '대화 「장바구니 합계 버그 수정」에서 src/cart.js를 옆 패널에 연 모습. 머리의 「옆 패널」·「파일 ▾」·⤢ 넓게 보기·「닫기」, 탭 줄(❐ cart.js), 파일 경로, 「줄 바꿈」·「복사」·「경로 복사」·⟳ 새로 읽기, 줄 번호가 붙은 원문(주석·문자열·숫자·예약어를 색으로 구분). 이 턴들이 고친 두 줄(수량을 곱하는 합계, 0원 하한)이 들어 있습니다.' },
  { name: 'side-pane-preview', title: '옆 패널 · 마크다운 미리보기', url: '/#c=@fix', height: 620, prep: paneFile('docs/rounding.md'), clip: '#sidePanel', pad: 0,
    desc: '프로젝트의 설계 메모 docs/rounding.md를 연 모습. 마크다운 파일은 「미리보기」로 열려 제목·목록·표·코드 블록이 그려지고, 「원문」으로 바꾸면 줄 번호가 붙은 글이 나옵니다. 미리보기 안의 파일 링크(src/cart.js)를 누르면 그 파일이 새 탭으로 열립니다.' },
  { name: 'side-pane-diff', title: '옆 패널 · 그 턴의 변경', url: '/#c=@fix', height: 600,
    prep: [{ scroll: '#scroll', to: '#list .card.claude:not(.user)', text: D.m.couponAnswer, offset: 90 },
      { eval: `[...document.querySelectorAll('#list .card.claude:not(.user)')].find(x => x.textContent.includes(${JSON.stringify(D.m.couponAnswer)})).querySelector('.turn-files-bar a[data-diff]').click()`, wait: 600 },
      { waitFor: '#sidePanel .sp-host:not([hidden]) .code-diff-card', ms: 10000, wait: 900 }],
    clip: '#sidePanel', pad: 0,
    desc: '쿠폰 테스트를 더한 턴의 답변 카드에서 「바뀐 파일」의 cart.js를 눌러 연 탭. 「변경」(그 턴이 바꾼 줄: 지운 줄과 넣은 줄, 줄 번호)과 「지금 파일」을 오가는 단추, 맨 아래 「작업 기록에서 크게 보기 ↗」.' },
  { name: 'side-pane-mobile', title: '옆 패널 · 휴대폰 폭', url: '/#c=@fix', width: 375, height: 760, prep: paneFile('src/cart.js'),
    desc: '휴대폰 폭(375px)에서 src/cart.js를 연 옆 패널. 화면 전체를 덮고, 「닫기」로 대화로 돌아갑니다. 긴 줄은 옆으로 스크롤되거나 「줄 바꿈」으로 접힙니다.' },
  { name: 'side-pane-terminal', title: '옆 패널 · 터미널', url: '/#c=@fix', height: 640,
    prep: [...sidePane('terminal', {}, TERM_READY, { wait: 300 }),
      { waitTerm: { kind: 'shell', text: 'PS ' }, wait: 300 },
      { termInput: ['git status -s\r', 'npm test\r'], gap: 900 },
      { waitTerm: { kind: 'shell', text: D.term.shellDone }, wait: 300 },
      { waitFor: '#sidePanel .sp-host:not([hidden]) .xterm-rows', text: D.term.shellDone, ms: 8000, wait: 900 }],
    after: [{ closeTerms: true }],
    clip: '#sidePanel', pad: 0,
    desc: '「파일 ▾ → 새 탭 → 새 터미널」로 연 터미널 탭(대화 「장바구니 합계 버그 수정」). 탭 이름은 셸 이름(powershell)이고, 머리에 「● 실행 중」과 작업 폴더(W:\\shop-cart), 「복사」·「■ 끝내기」가 있습니다. 화면은 이 대화의 작업 폴더에서 열린 셸로, 사용자가 git status -s와 npm test를 친 결과(바뀐 파일 네 개, 테스트 5개 통과)가 보입니다.',
    how: '재현: 셸 대신 정해진 출력을 내는 가짜 터미널(demo-pty.js)로 띄우고, 친 글은 서버의 터미널 입력 경로(/api/term/input)로 보냄' },
  { name: 'side-pane-terminal-ask', title: '옆 패널 · 터미널 입력 요청', url: '/#c=@fix', height: 640, late: true,
    prep: [{ send: { agent: 'claude', text: D.REQ.termAsk, conv: 'fix', mode: 'bypass', key: 'termask' } },
      { waitTerm: { kind: 'run', text: D.term.push, ask: true }, ms: 20000 },
      { waitFor: '#sidePanel .sp-host:not([hidden]) .st-ask', ms: 10000 },
      // the 「입력이 필요합니다: …」 toast the ask raised (4.5 s) is gone before the shot
      { waitFor: '#sidePanel .sp-host:not([hidden]) .xterm-rows', text: D.term.push, ms: 8000, wait: 4800 }],
    after: [{ stop: 'termask' }, { closeTerms: true }],
    clip: '#sidePanel', pad: 0,
    desc: 'Claude가 창의 터미널 도구로 실행한 git push가 사용자 이름을 묻는 장면. 모델이 사용자에게 입력을 맡기자(ask_user) 옆 패널이 저절로 열리고 그 탭이 앞으로 나왔습니다. 머리에 「● 실행 중 · 모델이 실행한 명령」, 그 아래 「입력이 필요합니다」와 모델의 안내문, 「아래 터미널을 눌러 입력하세요. 다 했으면 「입력 끝」을 누릅니다.」와 「입력 끝」 단추. 화면에는 git의 Username 프롬프트가 보입니다.',
    how: '재현: 가짜 Claude의 권한 무시 턴이 터미널 도구(/api/agent/terminal의 run과 ask_user)를 실제 경로로 부름. 터미널은 정해진 출력을 내는 가짜 터미널(demo-pty.js)' },
  { name: 'side-pane-waiting', title: '옆 패널 · 다른 대화의 입력 대기', url: '/#c=@readme', height: 1000, late: true,
    prep: [{ send: { agent: 'claude', text: D.REQ.termAsk, conv: 'fix', mode: 'bypass', key: 'termwait' } },
      { waitTerm: { kind: 'run', text: D.term.push, ask: true }, ms: 20000 },
      { waitFor: '#convs .conv .spwait', ms: 10000, wait: 900 }],
    after: [{ stop: 'termwait' }, { closeTerms: true }],
    clip: '#side', pad: 0,
    desc: '대화 「README 설치 안내」를 보고 있는 동안, 다른 대화 「장바구니 합계 버그 수정」에서 Claude가 창의 터미널 도구로 실행한 git push가 사용자 입력을 기다리는 장면. 옆 패널은 지금 대화의 것이라 그대로 두고, 왼쪽 목록의 그 대화 줄에 「❯ 입력 대기」가 붙었습니다(턴이 아직 돌고 있어 움직이는 점도 붙어 있습니다). 그 줄을 누르면 그 대화로 바뀌면서 옆 패널이 열리고 기다리는 터미널 탭이 앞으로 옵니다.',
    how: '재현: 가짜 Claude의 권한 무시 턴이 터미널 도구(/api/agent/terminal의 run과 ask_user)를 실제 경로로 부름. 터미널은 정해진 출력을 내는 가짜 터미널(demo-pty.js)' },
  { name: 'side-pane-terminal-output', title: '옆 패널 · Codex 실행 출력', url: '/#c=@readme', height: 640, late: true,
    prep: [{ post: '/api/setting', body: { codexRunner: 'appserver' } },
      { send: { agent: 'codex', text: D.REQ.termOut, conv: 'readme', mode: 'bypass', key: 'termout' } },
      { waitTerm: { kind: 'exec', text: D.term.execLast }, ms: 20000 },
      ...sidePane('termout', { id: '@term:exec' }, TERM_READY, { readyJs: termShows(D.term.execLast) })],
    after: [{ release: 'termout' }, { waitJob: 'termout' }, { post: '/api/setting', body: { codexRunner: 'exec' } }],
    clip: '#sidePanel', pad: 0,
    desc: '대화 「README 설치 안내」에서 Codex가 실행하고 있는 npm test의 출력을 연 「실행 출력: …」 탭. 머리에 「● 실행 중 · Codex가 실행한 명령 · 읽기 전용」이 있고, 화면에는 지금까지 온 출력(테스트 이름이 한 줄씩)이 보이며 입력은 받지 않습니다. 작업 과정의 그 명령 줄에 생기는 ▤ 단추로 엽니다.',
    how: '재현: app-server 방식(codexRunner appserver)으로 돈 가짜 Codex가 명령 출력을 조각으로 보내는 동안 찍음' },
  { name: 'chrome-account', title: 'Chrome 확장 · 자동 연결 설정', chromePanel: 'account', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '로그인한 ACC 주소를 확인하고 이 Chrome 프로필에서 자동 연결을 켭니다.', how: '실제 확장 화면에 예시 주소 표시' },
  { name: 'chrome-choose', title: 'Chrome 확장 · 대화 선택', chromePanel: 'choose', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '같은 주소에서 여러 대화가 열려 있을 때 공유할 대화 하나를 고릅니다.', how: '실제 확장 화면에 예시 대화 표시' },
  { name: 'chrome-connect', title: 'Chrome 확장 · 탭 연결', chromePanel: 'connect', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '확장 아이콘을 누른 탭의 사이트와 코드 입력란.', how: '실제 확장 화면에 예시 사이트 표시' },
  { name: 'chrome-review', title: 'Chrome 확장 · 요청 확인', chromePanel: 'review', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '안전 모드에서 한 번, 이번 턴, 이 사이트 또는 항상 허용을 고르거나 거절하는 화면.', how: '실제 확장 화면에 모의 요청 표시' },
  { name: 'chrome-permissions', title: 'Chrome 확장 · 저장한 허용 취소', chromePanel: 'permissions', width: 410, height: 920, clip: 'body', pad: 0, settle: 200,
    desc: '연결한 사이트의 허용을 취소하거나 저장한 허용을 모두 지울 수 있습니다.', how: '실제 확장 화면에 예시 사이트 표시' },
  { name: 'side-pane-chrome-menu', title: '옆 패널 · 새 탭 메뉴', url: '/#c=@fix', height: 990,
    prep: [{ waitFor: '#banner .bn', ms: 10000 }, ...paneFile('src/cart.js'), { click: '#sidePaneMenuBtn', wait: 850 }],
    clip: '#sidePaneMenuBtn|#sidePaneMenu', pad: 6,
    desc: '「파일 ▾」 메뉴의 「새 탭」에서 새 브라우저 탭을 열거나 로그인한 Chrome 탭을 연결합니다.' },
  { name: 'side-pane-chrome-linked', title: '옆 패널 · ACC 로그인으로 연결됨', url: '/#c=@fix', height: 605,
    intercept: { ...REMOTE_CHROME, '/api/browser/chrome-status': { ok: true, state: 'connected', id: 'demo', account: true, managed: true, origin: 'https://example.com' } },
    prep: [{ waitFor: '#banner .bn', ms: 10000 }, ...sidePane('chrome', {}, '.sb-chrome.is-linked')],
    clip: '#sidePanel', pad: 0,
    desc: '이 대화에 공유한 사이트를 확인하고 연결을 끊을 수 있습니다.', how: '원격 조작이 켜진 상태와 예시 사이트 연결을 재현' },
  { name: 'side-pane-chrome-ready', title: '옆 패널 · Chrome 자동 연결 준비', url: '/#c=@fix', height: 605,
    intercept: REMOTE_CHROME,
    prep: [{ waitFor: '#banner .bn', ms: 10000 }, { eval: "document.documentElement.dataset.accReady='v1'" },
      ...sidePane('chrome', {}, '.sb-chrome.is-ready')],
    clip: '#sidePanel', pad: 0,
    desc: 'ACC 로그인과 확장 등록을 확인하고 탭 선택을 기다립니다.', how: '원격 조작이 켜진 상태와 확장의 준비 신호를 재현하고 실제 탭은 공유하지 않음' },
  { name: 'side-pane-chrome', title: '옆 패널 · Chrome 탭 연결', url: '/#c=@fix', height: 810,
    prep: [{ waitFor: '#banner .bn', ms: 10000 }, ...sidePane('chrome', {}, '.sb-chrome-actions')],
    clip: '#sidePanel', pad: 0,
    desc: '확장 다운로드, ACC 로그인으로 연결하는 방법과 서버 PC용 일회용 코드 발급 버튼입니다.', how: '실제 연결 화면. 코드는 발급하지 않음' },
  { name: 'side-pane-browser', title: '옆 패널 · 브라우저', url: '/#c=@fix', height: 780,
    // the tab belongs to the conversation on screen, so the selection from the address has to be there before it opens
    prep: [{ waitFor: '#banner .bn', ms: 10000 }, { browserOpen: '/', wait: 800 },
      ...sidePane('browser', { id: '@browser' }, '.sb-img', { readyJs: BROWSER_DRAWN(D.term.site), ms: 20000, wait: 1500 })],
    after: [{ browserClose: true }],
    clip: '#sidePanel', pad: 0,
    desc: '「파일 ▾ → 새 탭 → 새 브라우저 탭」의 브라우저 탭에 시연 프로젝트의 개발 서버 미리보기(http://localhost:5173/, 장바구니 페이지)를 연 모습. 탭 이름은 페이지 제목이고, 위에 ←·→·⟳ 단추와 주소창, 아래에 서버가 이 PC의 Chrome으로 그린 페이지 화면이 있습니다. 이 화면을 눌러 클릭·스크롤·입력합니다.',
    how: '실제(서버가 띄운 Chrome이 그린 화면. 페이지는 그림 도구가 이 PC 안에서 낸 시연 페이지)' },

  // ---------------- 휴대폰 · 로그인 ----------------
  { name: 'chat-mobile', title: '휴대폰 폭 대화창', url: '/#c=@fix', width: 375, height: 760, prep: [{ scroll: '#scroll', to: 'bottom' }],
    desc: '폭 375px. 대화 목록은 ☰로 여닫습니다. 입력줄은 모델 탭 줄과 모델 줄(모델·강도·↯ 울트라코드, 좁아서 「↯」만)이 보이고, 권한·옵션과 폴더 줄은 「권한·폴더 ▾」 뒤에 접혀 있습니다.' },
  { name: 'chat-mobile-config', title: '휴대폰 폭 · 「권한·폴더 ▾」', url: '/#c=@fix', width: 375, height: 760, prep: [{ scroll: '#scroll', to: 'bottom' }, { click: '#cfgToggle', wait: 600 }],
    desc: '휴대폰 폭에서 「권한·폴더 ▾」를 눌러 권한·「옵션 ▾」 줄과 폴더 줄을 펼친 모습.' },
  { name: 'chat-mobile-list', title: '휴대폰 폭 · 대화 목록', url: '/#c=@fix', width: 375, height: 760, prep: [{ click: '#sideToggle', wait: 600 }],
    desc: '휴대폰 폭에서 ☰를 눌러 대화 목록을 연 모습.' },
  { name: 'chat-mobile-panel', title: '휴대폰 폭 · 패널', url: '/', width: 375, height: 760, prep: [{ click: '#settingsBtn', wait: 800 }],
    desc: '휴대폰 폭에서 ⚙ 설정 패널을 연 모습. 패널이 화면 전체를 덮습니다.' },
  { name: 'login', title: '로그인 화면', url: '/login', headers: { 'X-Forwarded-For': '203.0.113.7' }, width: 1366, height: 700, clip: '.box', pad: 40,
    desc: '이 PC가 아닌 기기에서 처음 열 때 나오는 비밀번호 화면(평문 비밀번호 방식, 대화창과 같은 테마). 「비밀번호」 칸, 그 아래 비밀번호 파일을 알려 주는 안내 줄, 「들어가기」. 기본 배치에서 안내 줄은 「비밀번호: 프로그램 폴더의 access\\password.txt 첫 줄」이고, 시연처럼 비밀번호 폴더(LIVE_VIEW_TOKEN_DIR)가 프로그램 폴더 밖이면 끝의 폴더 이름만 보입니다(「비밀번호: 서버 PC의 …\\acc-studio\\access\\password.txt 첫 줄」). 로그인 전 화면이라 전체 경로는 보이지 않습니다.', how: '실제(다른 기기에서 온 요청처럼 보이도록 X-Forwarded-For 헤더를 붙여 엶. 비밀번호 폴더는 시연 드라이브의 W:\\acc-studio\\access)' },
  { name: 'login-hash', title: '로그인 화면 · 해시 방식', url: '/login', server: 'hash', headers: { 'X-Forwarded-For': '203.0.113.7' }, width: 1366, height: 700, clip: '.box', pad: 40,
    desc: '해시 비밀번호 방식(login-auth.json)으로 뜬 서버의 로그인 화면. 「접속 비밀번호」 칸, 「들어가기」, 그 아래 「비밀번호를 잊으셨나요? 복구 코드로 재설정」.',
    how: '실제(시연 비밀번호를 해시로 저장하고 서버를 다시 띄운 뒤, X-Forwarded-For 헤더를 붙여 엶)' },
  { name: 'chat-panel-access-hash', title: '접속 패널 · 해시 방식', url: '/', server: 'hash', prep: panel('#accessBtn'), clip: '#drawer > .panel', pad: 0, height: 1100,
    desc: '해시 비밀번호 방식의 「접속 보안 · 비밀번호 / 복구 코드」 패널. 인증 방식, 로그인된 기기 수, 비상 복구 코드 등록 여부, 「다른 기기 모두 로그아웃」, 이 PC에서만 보이는 「무중단 적용」, 「화면만 적용」, 비밀번호 변경 칸, 복구 코드 새로 발급 칸.',
    how: '실제(시연 비밀번호를 해시로 저장하고 서버를 다시 띄움)' },

  // ---------------- 작업 기록 (/versions) ----------------
  { name: 'versions-overview', title: '작업 기록 · 대화별 통합 기록', url: '/versions#c=@fix', settle: 3500,
    desc: '작업 기록 화면의 기본 보기(대화별 통합 기록)에서 「장바구니 합계 버그 수정」을 고른 모습.' },
  { name: 'versions-turn-card', title: '작업 기록 · 턴 카드', url: '/versions#c=@fix', settle: 3500,
    prep: [{ eval: `(() => { const c = [...document.querySelectorAll('#activityFeed .card')].find(x => x.textContent.includes(${JSON.stringify(D.m.fixReq)})); c.querySelector('details.record-section').open = true; })()` }, { scroll: '#scroll', to: '#activityFeed .card', text: D.m.fixReq }],
    clip: [{ sel: '#activityFeed .card', text: D.m.fixReq }], pad: 6,
    desc: '턴 카드 하나. 모델, 결과(성공), 바뀐 프로젝트와 파일 수(shop-cart · 1), 시각, 요청 글, 펼친 「응답 보기」, 「변경 Diff」, 「수행 단계 N개」.' },
  { name: 'versions-steps', title: '작업 기록 · 「수행 단계」', url: '/versions#c=@fix', settle: 3500, height: 1300,
    prep: [{ eval: `(() => { const c = [...document.querySelectorAll('#activityFeed .card')].find(x => x.textContent.includes(${JSON.stringify(D.m.fixReq)})); const d = [...c.querySelectorAll('details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("수행 단계 {0}개", '^'))}).test(x.querySelector('summary').textContent)); d.open = true; })()`, wait: 2500 },
      { scroll: '#scroll', to: '#activityFeed details.record-section[open]' }],
    clip: '#activityFeed details.record-section[open]', pad: 8,
    desc: '「수행 단계」를 펼친 모습. 도구 호출마다 명령창 모양 상자에 넘긴 입력(위)과 돌려받은 결과(아래)가 나옵니다. 실패한 명령은 빨간 테두리와 「실패」, 수정은 지운 줄(-)과 넣은 줄(+), 생각·중간 발언은 글로 나옵니다.' },
  { name: 'versions-diff', title: '작업 기록 · 코드 전후 비교', url: '/versions#c=@fix', settle: 3500, height: 1200,
    prep: [{ eval: `(() => { const c = [...document.querySelectorAll('#activityFeed .card')].find(x => x.textContent.includes(${JSON.stringify(D.m.couponReq)})); const d = [...c.querySelectorAll('details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("변경 Diff · {0}"))}).test(x.querySelector('summary').textContent)); d.open = true; })()`, wait: 2500 },
      { scroll: '#scroll', to: '#activityFeed details.record-section[open]' }],
    clip: '#activityFeed details.record-section[open]', pad: 8,
    desc: '턴 카드의 「변경 Diff」를 펼친 모습. 위에 「버전 상세 열기」·「시작 전 분기」·「종료 후 분기」, 아래에 바뀐 파일 목록과 파일별 전후 비교(추가 줄 초록, 삭제 줄 빨강).' },
  { name: 'versions-fork-done', title: '작업 기록 · 분기한 결과', url: '/versions#c=@fix', settle: 3500, height: 1000,
    prep: [{ eval: `(() => { const c = [...document.querySelectorAll('#activityFeed .card')].find(x => x.textContent.includes(${JSON.stringify(D.m.couponReq)})); const d = [...c.querySelectorAll('details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("변경 Diff · {0}"))}).test(x.querySelector('summary').textContent)); d.open = true; })()`, wait: 2500 },
      { click: '#activityFeed details.record-section[open] .record-actions button', text: ui('시작 전 분기'), wait: 4000 },
      { scroll: '#scroll', to: '#activityFeed details.record-section[open]', offset: 20 }],
    clip: '#activityFeed details.record-section[open] summary|#activityFeed details.record-section[open] .record-actions|#activityFeed details.record-section[open] .inline-diff-host > p', pad: 8,
    desc: '「변경 Diff」의 「시작 전 분기」를 누른 뒤. 그 턴을 시작하기 전 파일 상태가 새 폴더에 복원되고 「복원 완료 · (폴더)」와 「복원 폴더에서 대화 열기」 링크가 나옵니다.' },
  { name: 'versions-feed', title: '작업 기록 · 턴 거르기 줄과 턴 카드', url: '/versions#c=@fix', settle: 3500, height: 1500,
    clip: [{ sel: '.conv-head-bar' }, { sel: '#turnFilterBar' }, { sel: '#activityFeed .card', text: D.m.couponReq }], pad: 8,
    desc: '대화 「장바구니 합계 버그 수정」을 연 오른쪽 본문 위쪽. 대화 이름과 「대화창 열기」, 턴 거르기 줄(「전체 턴」·「코드 변경 턴만」·프로젝트 단추), 그 아래 턴 카드 세 장(새 턴이 위). 맨 아래 카드는 「변경 Diff」와 「수행 단계 N개」가 접힌 채입니다.' },
  { name: 'versions-conv-rows', title: '작업 기록 · 대화 줄 확대', url: '/versions#c=@fix', settle: 3500,
    clip: [{ sel: '#list .conv', text: D.names.docs }, { sel: '#list .conv', text: D.names.csv }], pad: 6,
    desc: '왼쪽 대화 목록의 일부. 「CSV 내보내기 초안」은 등록한 프로젝트 shop-cart를 고친 대화로 프로젝트 이름표가 실선, 「변경 기록 정리」는 등록하지 않은 폴더(W:\\shop-docs)를 고친 대화로 이름표가 점선(자동 추적)입니다. 줄마다 대화 이름, 모델 이름표, 「변경 N턴」, 마지막 시각.' },
  { name: 'versions-steps-pages', title: '작업 기록 · 501–503단계', url: '/versions#c=@docs', settle: 3500, height: 1250,
    prep: [{ eval: `(() => { const c = [...document.querySelectorAll('#activityFeed .card')].find(x => x.textContent.includes(${JSON.stringify(D.REQ.manySteps)})); const d = [...c.querySelectorAll('details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("수행 단계 {0}개", '^'))}).test(x.querySelector('summary').textContent)); d.open = true; })()` },
      { waitFor: '#activityFeed details[open] .step-list li[data-step="1"]' },
      { click: '#activityFeed details[open] .step-pages button:last-of-type' },
      { waitFor: '#activityFeed details[open] li[data-step="501"] .term-out' },
      { eval: `(() => { const rows = document.querySelectorAll('#activityFeed details[open] .step-list li'); if (rows.length !== 3 || !rows[0].querySelector('.term-out').textContent.includes('500/500') || !rows[1].textContent.includes('npm test')) throw Error('Wrong tool results after step 500'); })()` },
      { scroll: '#scroll', to: '#activityFeed details.record-section[open]' }],
    clip: '#activityFeed details.record-section[open]', pad: 8,
    after: [{ eval: `(() => { const s = document.querySelector('#activityFeed details[open] .step-pages select'); s.value = '200'; s.dispatchEvent(new Event('change')); })()` },
      { waitFor: '#activityFeed li[data-step="201"] .term-out' },
      { eval: `(() => { const r = document.querySelectorAll('#activityFeed details[open] .step-list li'); if (r.length !== 100 || !r[0].textContent.includes('cart-201.json') || !r[99].textContent.includes('cart-300.json')) throw Error('Wrong middle page'); r[90].scrollIntoView(); })()` },
      { click: '#activityFeed details[open] .step-pages button:first-of-type' },
      { waitFor: '#activityFeed li[data-step="101"] .term-out' },
      { eval: `(() => { const r = document.querySelector('#activityFeed li[data-step="101"]'); if (!r.textContent.includes('cart-101.json') || r.getBoundingClientRect().top < 0) throw Error('Page start is out of view'); })()` }],
    desc: '503단계 중 마지막 세 명령의 입력과 결과. 다른 범위를 선택하면 해당 페이지를 불러옵니다.' },
  { name: 'versions-steps-long', title: '작업 기록 · 출력이 긴 명령', url: '/versions#c=@docs', settle: 3500, height: 1300,
    prep: [{ eval: `(() => { const c = [...document.querySelectorAll('#activityFeed .card')].find(x => x.textContent.includes(${JSON.stringify(D.m.changelogReq)})); const d = [...c.querySelectorAll('details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("수행 단계 {0}개", '^'))}).test(x.querySelector('summary').textContent)); d.open = true; })()`, wait: 2500 },
      { scroll: '#scroll', to: '#activityFeed details.record-section[open]' }],
    clip: [{ sel: '#activityFeed details.record-section[open] li', text: 'git -C' }], pad: 8,
    after: [{ click: '#activityFeed details[open] .term-foot button' },
      { waitFor: '#activityFeed details[open] .term-out.full' },
      { eval: `(() => { const text = document.querySelector('#activityFeed details[open] .term-out.full').textContent; if (text.length <= 3000 || text.trim().split('\\n').length !== 120) throw Error('Incomplete command output'); })()` }],
    desc: '「수행 단계」에서 출력이 3,000자를 넘는 명령(git log 120줄). 입력 상자 아래 출력은 앞쪽과 뒤쪽 일부만 보이고, 맨 아래에 「길어서 앞뒤 일부만 보입니다 · 결과 N줄」과 「전체 보기」가 나옵니다.' },
  { name: 'versions-conv-list', title: '작업 기록 · 대화 목록과 거르기', url: '/versions#c=@fix', settle: 3500, clip: '#side', pad: 0,
    prep: [{ click: '#changedOnlyToggle', wait: 900 }],
    desc: '왼쪽 대화 목록에서 「코드 변경 있는 대화만」을 켠 모습. 대화마다 모델 꼬리표, 「변경 N턴」, 프로젝트, 마지막 시각.' },
  { name: 'versions-timeline', title: '작업 기록 · 프로젝트별 타임라인', url: '/versions?view=versions', settle: 3500, prep: [{ click: '#list button.conv', text: D.m.fixReq, wait: 1800 }],
    desc: '「프로젝트별 타임라인」 보기에서 턴 「장바구니 합계가 수량을 반영하지 않는 것 같아요…」를 고른 모습. 왼쪽은 파일을 바꾼 턴 목록, 오른쪽은 그 턴의 작업 폴더 줄, 요청, 결과(실행 이력 21개), 코드 변경(cart.js 한 줄 수정), 아래 「작업 버전」의 시작.' },
  { name: 'versions-code-diff', title: '작업 기록 · 「코드 변경」 카드(통합 보기)', url: '/versions?view=versions', settle: 3500, height: 1300,
    storage: { 'agentchat.diff-layout': 'unified' },
    prep: [{ click: '#list button.conv', text: D.m.couponReq, wait: 2500 }, { scroll: '#scroll', to: '#item .code-diff-card', offset: 12 }],
    clip: '#item .code-diff-card', pad: 6,
    desc: '타임라인 상세(쿠폰 테스트 턴)의 「코드 변경」 카드. 위에 「비교 기준」(이 작업 시작 → 종료), 바뀐 파일 목록(수정·추가 표시, +N −N, 편집을 보고한 모델 이름표), 고른 파일의 통합 보기(이전·이후 줄 번호, 삭제 줄 빨강, 추가 줄 초록, 바뀐 단어 강조)와 「통합 보기」·「나란히 보기」·「원문」 단추.' },
  { name: 'versions-code-split', title: '작업 기록 · 나란히 보기', url: '/versions?view=versions', settle: 3500, height: 1300,
    storage: { 'agentchat.diff-layout': 'unified' },
    prep: [{ click: '#list button.conv', text: D.m.couponReq, wait: 2500 }, { click: '#item .code-diff-card .diff-switches button[data-mode="split"]', wait: 1200 }, { scroll: '#scroll', to: '#item .code-diff-card .patch-file', offset: 12 }],
    clip: '#item .code-diff-card .patch-file', pad: 6,
    desc: '같은 파일을 「나란히 보기」로 바꾼 모습. 왼쪽이 변경 전, 오른쪽이 변경 후입니다.' },
  { name: 'versions-code-source', title: '작업 기록 · 원문', url: '/versions?view=versions', settle: 3500, height: 1300,
    storage: { 'agentchat.diff-layout': 'unified' },
    prep: [{ click: '#list button.conv', text: D.m.couponReq, wait: 2500 }, { click: '#item .code-diff-card .diff-switches button[data-mode="source"]', wait: 1200 }, { scroll: '#scroll', to: '#item .code-diff-card .patch-file', offset: 12 }],
    clip: '#item .code-diff-card .patch-file', pad: 6,
    desc: '같은 파일을 「원문」으로 바꾼 모습. 「이 작업 시작」과 「이 작업 종료」 두 열에 파일 전체가 나오고, 열마다 크기·줄바꿈 방식이 표시됩니다.' },
  { name: 'versions-correction', title: '작업 기록 · 잘못 연결된 버전 정정', url: '/versions?view=versions#@corrected', settle: 3500,
    clip: '#item .correction', pad: 10,
    desc: '대화에서 분리한 버전의 예전 링크를 열면 원본 앞에 정정 안내와 폴더가 표시됩니다.' },
  { name: 'versions-reviewed', title: '작업 기록 · 확인한 변경 목록 복원', url: '/versions?view=versions#@reviewed', settle: 3500,
    clip: '#item .reviewed', pad: 10,
    desc: '변경 목록을 복원한 버전에는 확인에 사용한 Git 커밋 번호가 표시됩니다.' },
  { name: 'versions-register', title: '작업 기록 · 등록하지 않은 폴더의 버전', url: '/versions?view=versions', settle: 3500,
    prep: [{ click: '#list button.conv', text: 'CHANGELOG', wait: 2500 }],
    clip: '#item .banner', pad: 8,
    desc: '등록하지 않은 폴더(W:\\shop-docs)에서 파일을 바꾼 턴의 버전 상세 맨 위 띠. 폴더 이름과 경로, 「이 대화 통합 기록」, 「＋ 이 폴더 프로젝트 등록 (로컬 전용)」. (누르면 뜨는 확인 창은 브라우저 기본 창이라 그림에 없습니다.)' },
  { name: 'versions-version-fork', title: '작업 기록 · 「작업 버전」에서 분기한 뒤', url: '/versions?view=versions', settle: 3500, height: 1300,
    prep: [{ click: '#list button.conv', text: D.m.fixReq, wait: 1800 }, { click: '#item section.card:last-of-type button', text: ui('{0} 파일로 분기', ui('종료 후')), wait: 4000 }, { scroll: '#scroll', to: '#item h2', text: ui('작업 버전'), offset: 90 }],
    clip: '#item section.card:last-of-type', pad: 6,
    desc: '「작업 버전」 카드에서 「종료 후 파일로 분기」를 누른 뒤. 단추 아래에 「복원 완료 · (복원한 폴더)」와 「복원 폴더에서 대화 열기」 링크가 나옵니다.' },
  { name: 'chat-fork-folder', title: '복원 폴더에서 연 대화창', url: '/versions?view=versions', settle: 3500,
    prep: [{ click: '#list button.conv', text: D.m.fixReq, wait: 1800 }, { click: '#item section.card:last-of-type button', text: ui('{0} 파일로 분기', ui('종료 후')), wait: 4000 },
      { eval: `(() => { const a = document.querySelector('#item a[href^="/?workFolder="]'); if (!a) return 'no link'; location.href = a.href; return a.href; })()`, wait: 4000 }],
    desc: '「복원 폴더에서 대화 열기」를 누른 직후의 대화창. 대화를 고르지 않은 새 대화 상태이고, 작업 폴더 칸에 복원한 폴더가 들어가 있으며 「이어서」는 꺼져 있습니다.' },
  { name: 'versions-history', title: '작업 기록 · 「실행 이력」', url: '/versions?view=versions', settle: 3500, height: 1400,
    prep: [{ click: '#list button.conv', text: D.m.fixReq, wait: 1800 }, { eval: `(() => { const d = [...document.querySelectorAll('#item details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("실행 이력 ({0}", '^'))}).test(x.querySelector('summary').textContent)); d.open = true; })()`, wait: 500 }, { scroll: '#scroll', to: '#item details.record-section[open]', offset: 70 }],
    clip: '#item details.record-section[open]', pad: 8,
    desc: '타임라인 상세(장바구니 합계 수정 턴)의 「실행 이력」을 펼친 모습. 작업 시작, 실행 알림(턴 전 스냅샷, 모델), 실행 환경, 세션 연결, 도구 단계(run/done/fail)와 그 입력, 도구 결과(검색 결과, 읽은 파일 내용, 실패한 테스트 출력)가 시각 순서로 나옵니다.' },
  { name: 'versions-version-card', title: '작업 기록 · 「작업 버전」과 분기', url: '/versions?view=versions', settle: 3500, height: 1300,
    prep: [{ click: '#list button.conv', text: D.m.fixReq, wait: 1800 }, { scroll: '#scroll', to: '#item h2', text: ui('작업 버전'), offset: 90 }],
    clip: '#item section.card:last-of-type', pad: 6,
    desc: '타임라인 상세 아래쪽 「작업 버전」 카드. 「시작 전 파일로 분기」·「종료 후 파일로 분기」 단추, 사용 자료, 모델에 전달한 맥락, 에이전트 구성, 워크플로 정의, 구성 버전 편집 및 새 분기에 적용, 프로젝트와 버전 식별자, 후속 작업과 복원 폴더.' },
  { name: 'versions-context', title: '작업 기록 · 「모델에 전달한 맥락」', url: '/versions?view=versions', settle: 3500, height: 1300,
    prep: [{ click: '#list button.conv', text: D.m.fixReq, wait: 1800 }, { eval: `(() => { const d = [...document.querySelectorAll('#item details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("모델에 전달한 맥락", '^'))}).test(x.querySelector('summary').textContent)); d.open = true; })()`, wait: 500 }, { scroll: '#scroll', to: '#item details.record-section[open]', offset: 70 }],
    clip: '#item details.record-section[open]', pad: 8,
    desc: '「모델에 전달한 맥락」을 펼친 모습. 그 턴에 실제로 보낸 프롬프트 전문(고정 지시문, 이전 대화 맥락, 요청)과 첨부.' },
  { name: 'versions-config', title: '작업 기록 · 「에이전트 구성」', url: '/versions?view=versions', settle: 3500, height: 1300,
    prep: [{ click: '#list button.conv', text: D.m.fixReq, wait: 1800 }, { eval: `(() => { const d = [...document.querySelectorAll('#item details.record-section')].find(x => new RegExp(${JSON.stringify(uiRe("에이전트 구성", '^'))}).test(x.querySelector('summary').textContent)); d.open = true; })()`, wait: 500 }, { scroll: '#scroll', to: '#item details.record-section[open]', offset: 70 }],
    clip: '#item details.record-section[open]', pad: 8,
    desc: '「에이전트 구성」을 펼친 모습. 모델·강도·권한 등 턴을 시작할 때의 설정과, 실행기가 알려 온 모델.' },

  // ---------------- 백업 · 클러스터 ----------------
  { name: 'backup-overview', title: '자동 백업 화면', url: '/backup', settle: 2500,
    desc: '자동 백업 · 암호 금고 화면(시연 서버에서 백업을 몇 번 만든 뒤).' },
  { name: 'backup-settings', title: '자동 백업 · 설정 바꾸기', url: '/backup', settle: 2500, height: 1700, prep: [{ eval: `document.querySelector('details').open = true` }],
    clip: 'details', pad: 8, desc: '「설정 바꾸기」를 펼친 모습. 이 PC(폴더에 백업 켜기·폴더), 추가 위치(NAS·외장 디스크 폴더, NAS 로그인 계정·암호), 보존 규칙(최근 시점 개수, 하루 1개씩 남길 날 수, 전체 백업 주기·개수), 암호화(백업 파일 암호화·암호), 「설정 저장」·「자동 백업 끄기」.' },
  { name: 'backup-run-done', title: '자동 백업 · 「지금 즉시 백업+검증」 뒤', url: '/backup', settle: 2500, height: 1000,
    prep: [{ click: '#backupRunNow' }, { waitFor: '#healthResult', text: ui('백업과 복원 검사를 마쳤습니다.'), ms: 60000 }, { wait: 600 }],
    clip: [{ sel: 'h2', text: ui('자동 백업') }, { sel: '#healthResult' }], pad: 10,
    desc: '「지금 즉시 백업+검증」을 누른 뒤의 상태 상자. 맨 위에 백업과 복원 검사를 마쳤다는 줄과 위치별 결과, 그 아래 평소의 상태(저장 위치, 되돌릴 시점 수, 보존 규칙, 최근 작업).' },
  { name: 'backup-remote', title: '자동 백업 · 다른 기기에서 연 창', url: '/login', settle: 1500, headers: { 'X-Forwarded-For': '203.0.113.7' },
    prep: [{ eval: LOGIN_REMOTE, wait: 600 }, { eval: `location.href = '/backup'`, wait: 3500 }, { click: '#backupRunNow', wait: 1500 }],
    after: [{ eval: LOGOUT }],
    clip: 'main', pad: 0, height: 700,
    desc: '다른 기기(로그인한 휴대폰 등)에서 /backup을 열고 단추를 누른 모습. 「이 설정은 이 PC에서 연 창(http://localhost:서버 포트)에서만 보고 바꿀 수 있습니다. …」 안내가 나오고 상태는 비어 있습니다. 주소의 포트는 서버가 실제로 쓰는 포트입니다(그림은 시연 서버의 47881).',
    how: '실제(X-Forwarded-For 헤더를 붙여 다른 기기로 보이게 하고 시연 비밀번호로 로그인했다가 찍은 뒤 로그아웃)' },
  { name: 'cluster-overview', title: '다기기 클러스터 화면', url: '/cluster', settle: 2500, height: 1100,
    desc: '다기기 클러스터 · NAS · 프로젝트 화면. 시연에서는 워커 기기 1대와 Tailscale 피어를 가로채기로 채웠습니다.',
    intercept: {
      '/api/cluster/status': { coordinator: { hostname: 'DEMO-PC', role: 'coordinator', platform: 'win32', cpus: 8, memFreeMb: 9120, memTotalMb: 16384 }, onlineWorkers: 1, totalCpus: 12, totalMemFreeMb: 14300,
        capabilities: { git: { installed: true, version: '2.47.1' }, jj: { installed: false }, dolt: { installed: false } },
        tailscale: { available: true, self: { hostname: 'demo-pc', ips: ['198.51.100.10'] }, peers: [{ hostname: 'demo-laptop', ips: ['198.51.100.11'], os: 'windows', online: true }, { hostname: 'demo-nas', ips: ['198.51.100.12'], os: 'linux', online: true }] },
        clusterTokenConfigured: true, // seen as from another device: the token slot stays <CLUSTER_TOKEN> and the note says to put it in
        workers: [{ status: 'online', hostname: 'demo-laptop', workerId: 'w-7f3a', platform: 'win32', tailscaleIp: '198.51.100.11', cpus: 4, memFreeMb: 5180, activeJobs: 0, maxJobs: 4, agents: ['claude', 'codex'], tools: ['git', 'node'] }],
        tasks: [{ status: 'done', label: 'fanout part-1', assignedHost: 'demo-laptop', createdAt: '2026-12-09T05:40:00.000Z' }] },
      '/api/work-versions/github-list': { ok: true, login: 'demo-user', topic: 'agent-managed', list: null }
    },
    how: '가로채기: /api/cluster/status(코디네이터·엔진·Tailscale·워커), /api/work-versions/github-list(GitHub 계정)' },
  { name: 'cluster-projects', title: '다기기 클러스터 · 프로젝트 등록', url: '/cluster', settle: 2500, height: 1600,
    intercept: { '/api/cluster/status': QUIET_CLUSTER, '/api/work-versions/github-list': NO_GH },
    how: '가로채기: /api/cluster/status, /api/work-versions/github-list (프로젝트 목록은 실제)',
    clip: 'main section:nth-of-type(3)', pad: 6,
    desc: '「실제 프로젝트 등록」 영역. 폴더·이름·project_id·자료 폴더·GitHub 저장소 입력과 아래 등록 목록(시연: shop-cart). 프로젝트마다 「GitHub 자동 푸시: 꺼짐」·「켜기」, 「공개 저장소에도 푸시: 막음 (비공개 저장소에만 푸시)」·「허용」, 「등록 해제」.' },
  // the auto-push rows: the demo server must never push, so the page is given a project that has it on and a last push record
  { name: 'cluster-project-autopush', title: '다기기 클러스터 · 프로젝트의 자동 푸시', url: '/cluster', settle: 2500, height: 1600,
    intercept: { '/api/cluster/status': QUIET_CLUSTER, '/api/work-versions/github-list': NO_GH, '/api/work-versions/projects': PUSH_ON, '/api/work-versions/autopush/status': pushLog({ ok: 1, pushed: 1 }) },
    how: '가로채기: /api/work-versions/projects(자동 푸시 켜짐·공개 저장소 허용·금지어), /api/work-versions/autopush/status(마지막 푸시 기록), /api/cluster/status, /api/work-versions/github-list. 시연 서버는 실제로 푸시하지 않음',
    clip: [{ sel: '#projList article', text: 'shop-cart' }], pad: 8,
    desc: '등록 목록의 프로젝트 줄(shop-cart). 「GitHub 자동 푸시: 켜짐」·「끄기」, 「공개 저장소에도 푸시: 허용」·「막기」, 허용했을 때만 나오는 금지어 칸과 「금지어 저장」, 「마지막 자동 푸시: 성공 · 시각」, 「등록 해제」. (켜기·허용을 누를 때 뜨는 확인 창은 브라우저 기본 창이라 그림에 없습니다.)' },
  { name: 'cluster-project-autopush-blocked', title: '다기기 클러스터 · 공개 푸시 검사에 막힌 자동 푸시', url: '/cluster', settle: 2500, height: 1600,
    intercept: { '/api/cluster/status': QUIET_CLUSTER, '/api/work-versions/github-list': NO_GH, '/api/work-versions/projects': PUSH_ON,
      '/api/work-versions/autopush/status': pushLog({ ok: 0, pushed: 0, error: ui('푸시 차단: 공개 저장소로 보낼 내용에 개인정보로 보이는 것이 있습니다 — {0}', `forbidden word "${DENY[1]}" @ docs/deploy.md (4e1b9c2); forbidden word "${DENY[0]}" @ src/config.js (4e1b9c2)`) }) },
    how: '가로채기: /api/work-versions/autopush/status(공개 푸시 검사에 막힌 기록, 문구는 서버가 쓰는 그대로), /api/work-versions/projects, /api/cluster/status, /api/work-versions/github-list. 시연 서버는 실제로 푸시하지 않음',
    clip: [{ sel: '#projList article', text: 'shop-cart' }], pad: 8,
    desc: '같은 프로젝트 줄에서 마지막 자동 푸시가 공개 푸시 검사에 막힌 모습. 「마지막 자동 푸시: 실패 · 시각 · 푸시 차단: 공개 저장소로 보낼 내용에 개인정보로 보이는 것이 있습니다 — …」 뒤에 걸린 항목(종류 "값" @ 파일 (커밋))이 최대 5개 나옵니다. 여기서는 금지어 두 개.' }
]; };
