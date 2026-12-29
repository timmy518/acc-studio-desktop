'use strict';
// This document is compiled into the executable. Chat pages live in a separate
// control with web messaging and host objects disabled.
const el = id => document.getElementById(id);
const send = (action, fields = {}) => window.chrome?.webview?.postMessage({ action, ...fields });
const ports = { attach: 47862, own: 47863 };
const modes = ['own','attach','remote'];
let mode = 'own';
const address = s => s.remote ? s.remote.replace(/\/$/, '') : 'http://127.0.0.1:' + s.port;
const lang = window.I18N.lang;
// Progress and history messages usually change just one label.
const text = (id, value) => {
  const node = el(id);
  if (node.textContent !== value) node.textContent = value;
};
const permissionInfo = {
  notifications: [T('알림{#데스크톱}'), T('이 서버의 알림을 허용할까요?'), T('다른 창을 보고 있을 때 작업 결과나 입력 요청이 Windows 알림에 표시됩니다. 답변 일부가 포함될 수 있습니다.')],
  microphone: [T('마이크'), T('마이크 사용을 허용할까요?'), T('음성 입력을 위해 이 서버의 페이지에서 마이크를 사용할 수 있습니다.')],
  clipboard: [T('클립보드 읽기'), T('클립보드 읽기를 허용할까요?'), T('이 서버의 페이지에서 클립보드에 복사한 내용을 읽을 수 있습니다.')]
};
let activePrompt = null;
for (const [key, [label]] of Object.entries(permissionInfo)) {
  const row = document.createElement('div');
  const name = document.createElement('span'), state = document.createElement('span');
  const button = document.createElement('button');
  name.textContent = label;
  state.id = 'state-' + key;
  button.id = 'reset-' + key;
  button.textContent = T('초기화');
  button.setAttribute('aria-label', T('{0} 권한 초기화', label));
  button.onclick = () => send('resetPermission', { permission: key });
  row.append(name, state, button);
  el('permissionList').append(row);
}
for (const id of ['allow', 'deny', 'later'])
  el(id).onclick = () => { if (activePrompt) send(id, activePrompt); };
function showPermissions(s) {
  const request = s.asking ? permissionInfo[s.asking] : null;
  const changed = request && activePrompt?.number !== s.number;
  activePrompt = request ? { permission: s.asking, number: s.number } : null;
  el('permissionPrompt').hidden = !request;
  el('options').hidden = !!request;
  if (!s.connected || !s.panel) el('permissions').open = false;
  if (request) {
    text('title', request[1]);
    text('intro', T('이 연결과 포트에만 적용됩니다.'));
    text('permissionOrigin', address(s));
    text('permissionDetail', request[2]);
    if (changed) el('later').focus();
  }
  for (const key of Object.keys(permissionInfo)) {
    const value = s.permissions?.[key];
    text('state-' + key, value === 'Allow' ? T('허용') : value === 'Deny' ? T('차단') :
      value === 'Default' ? T('사용 시 확인') : '—');
    el('reset-' + key).disabled = !!s.pending || (value !== 'Allow' && value !== 'Deny');
  }
}
function select(value) {
  mode = value;
  const own = mode === 'own';
  const remote = mode === 'remote';
  for (const id of modes) el(id).setAttribute('aria-pressed', String(id === mode));
  el('localField').hidden = remote;
  el('remoteField').hidden = !remote;
  if (!remote) el('port').value = ports[mode];
  el('lanRow').hidden = !own;
  el('accountRow').hidden = !own;
  el('accountHint').hidden = !own || !el('account').checked;
  if (lastState) showUpdates(lastState);
  text('go', own ? T('시작하기') : T('연결하기'));
  text('hint', remote ? T('HTTPS 서버 주소나 대화 링크를 붙여 넣으세요. 비밀번호는 서버 로그인 화면에서 입력합니다.') :
    !own ? T('이 PC에서 실행 중인 ACC Studio의 포트 번호를 입력하세요.') :
    el('lan').checked ? T('다른 기기는 접속 비밀번호가 필요합니다. 신뢰하는 네트워크에서만 허용하세요.') :
      T('이 PC에서만 접속할 수 있습니다. 창을 닫으면 서버는 트레이에서 계속 실행됩니다.'));
}
let lastState;
function showUpdates(s) {
  const u = s.updates || { enabled: true, automatic: true, installed: true };
  const active = s.connected && s.own && !s.remote;
  const own = s.connected ? active : mode === 'own';
  const engine = active ? u.engine : null;
  const app = u.app;
  const engineNotice = ['available','restart','applied','dependencies','rollback'].includes(engine);
  const appNotice = ['available','ready'].includes(app);
  const busy = ['checking','downloading','verifying'].includes(app) || ['checking','downloading'].includes(engine);
  el('updates').hidden = !!s.asking;
  if (s.asking || !s.panel) el('updates').open = false;
  el('updates').classList.toggle('notice',engineNotice || appNotice);
  el('settingsBtn').classList.toggle('notice',engineNotice || appNotice);
  const engineStatus = {
    checking: T('확인 중…'), downloading: T('웹판 {0} 다운로드 및 검사 중…', u.engineVersion),
    available: T('웹판 {0} 사용 가능', u.engineVersion), restart: T('서버 {0} 준비 완료 · 재시작 필요', u.engineVersion),
    applied: T('서버 {0} 적용 완료', u.engineVersion), current: T('최신 버전'),
    dependencies: T('새 실행 환경이 필요합니다. Windows 앱 업데이트를 확인하세요.'),
    rollback: T('업데이트에 문제가 있어 이전 버전으로 돌아갔습니다.'),
    error: T('서버 업데이트 실패 · 현재 버전 유지 중'),
  }[engine];
  const appStatus = {
    checking: T('확인 중…'), downloading: T('다운로드 중 · {0}%', u.percent),
    verifying: T('파일 검사 중…'), available: T('앱 {0} 사용 가능', u.appVersion),
    ready: T('앱 {0} 다운로드 완료', u.appVersion), current: T('최신 버전'),
    error: T('앱 업데이트 실패 · 다시 확인하세요.'),
  }[app];
  text('updateSummary', !u.enabled ? T('자동 확인 꺼짐') : engineNotice ? engineStatus : appNotice ? appStatus :
    busy ? T('확인 중…') : own ? (u.automatic ? T('웹판 자동 적용 켜짐') : T('웹판 수동 적용')) : T('Windows 앱'));
  el('engineRow').hidden = el('autoRow').hidden = !own;
  text('engineUpdate', active ? engineStatus || s.version || '—' : T('독립 실행을 시작하면 확인합니다.'));
  el('updateAuto').checked = !!u.automatic;
  el('updateAuto').disabled = !!s.pending || !u.enabled;
  text('engineHelp', !u.enabled ? T('서버 시작 설정에서 GitHub 확인이 꺼져 있습니다.') :
    !own ? T('연결한 서버의 기능은 서버 PC에서 업데이트합니다.') :
    engine === 'restart' ? T('다음 시작 때 적용됩니다. 지금 다시 시작하면 열린 터미널과 브라우저 탭이 닫힙니다.') :
    engine === 'applied' ? T('대화창을 새로고침하면 새 화면이 표시됩니다.') :
    u.automatic ? T('호환되는 변경은 실행 중에 적용하고, 재시작이 필요한 변경은 다음 시작 때 적용합니다.') :
    T('지금 확인을 눌러 새 버전을 확인하고 직접 적용하세요.'));
  el('engineNotes').hidden = !active || !u.engineVersion || !engineNotice;
  el('engineAction').hidden = !['available','restart'].includes(engine);
  el('engineAction').disabled = !!(s.pending || s.offline || s.detached);
  text('engineAction', engine === 'restart' ? T('지금 다시 시작') : T('서버 업데이트'));
  text('appUpdate', 'vAPPVERSION' + (appStatus ? '  ·  ' + appStatus : ''));
  text('appHelp', u.installed ? T('설치 파일을 검사한 뒤 앱을 종료하고 설치 프로그램을 엽니다.') :
    T('검사한 ZIP을 새 폴더에 풀어 사용하세요. 기존 폴더는 유지됩니다.'));
  el('appNotes').hidden = el('appAction').hidden = !appNotice;
  text('appAction', app === 'ready' ? (u.installed ? T('종료 후 설치') : T('다운로드 폴더 열기')) :
    (u.installed ? T('설치 파일 받기') : T('ZIP 받기')));
  el('checkUpdates').disabled = !!(s.pending || busy || !u.enabled);
  el('appAction').onclick = () => send('updateApp', { updateKey: u.appKey });
  el('appNotes').onclick = () => send('updateAppNotes', { updateKey: u.appKey });
  el('engineNotes').onclick = () => send('updateEngineNotes', { updateKey: u.engineKey });
  el('engineAction').onclick = () => send(engine === 'restart' ? 'updateRestart' : 'updateEngine', { updateKey: u.engineKey });
}
el('checkUpdates').onclick = () => send('updateCheck');
el('updateAuto').onchange = () => send('updateAutomatic', { automatic: el('updateAuto').checked });
function show(s) {
  lastState = s;
  if (s.reset) {
    if (s.localPort) ports.attach = s.localPort;
    if (s.dedicatedPort) ports.own = s.dedicatedPort;
    if (!s.remote && s.port) ports[s.own ? 'own' : 'attach'] = s.port;
    el('remoteAddress').value = (s.remote || s.lastRemote || '').replace(/\/$/, '');
    el('auto').checked = !!s.auto;
    el('lan').checked = !!s.lan;
    el('account').checked = !!s.sessions;
    if (s.draft && !s.connected) {
      const d = s.draft;
      ports.attach = d.attachPort;
      ports.own = d.ownPort;
      el('remoteAddress').value = d.address || '';
      el('auto').checked = d.auto;
      el('lan').checked = d.lan;
      el('account').checked = d.sessions;
    }
    select((s.draft?.remote ?? s.remote) ? 'remote' : (s.draft?.own ?? s.own) ? 'own' : 'attach');
  }
  document.body.classList.toggle('strip', !s.panel);
  for (const id of ['nav','status','browserBtn','settingsBtn']) el(id).hidden = s.panel;
  for (const id of ['panel','foot','langBtn']) el(id).hidden = !s.panel;
  el('connection').hidden = !!s.connected;
  el('connected').hidden = !s.connected || !!s.asking;
  text('langBtn', lang === 'en' ? 'KO' : 'English');
  text('title', s.connected ? T('데스크톱 설정') : T('작업 공간 열기'));
  text('intro', s.connected ? T('현재 작업 공간의 연결 상태와 시작 옵션을 확인하세요.') :
    T('어디에서 작업을 실행할지 선택하세요.'));
  const remoteStatus = s.offline ? T('다시 연결하는 중…') : s.signedIn ? T('연결됨') : T('로그인 필요');
  text('kind', s.remote ? T('원격 서버') : s.own ? (s.sessions ? T('전용 서버 · CLI 세션 포함') : T('전용 서버')) : T('기존 로컬 서버'));
  text('endpoint', s.remote ? address(s) : '127.0.0.1:' + s.port);
  text('engineLabel', s.remote ? T('접속 상태') : T('서버 버전'));
  text('engine', s.remote ? remoteStatus : s.version || '—');
  text('resumeText', s.needsView ? T('작업 공간 다시 열기') : T('작업 공간으로 돌아가기'));
  el('permissions').hidden = !!s.needsView;
  text('explain', s.remote ? T('연결을 끊어도 서버의 작업과 이 PC의 로그인은 유지됩니다. 공용 PC에서는 먼저 대화창에서 로그아웃하세요.') :
    s.detached ? T('서버는 실행 중이지만 자동 복구가 중단됐습니다. 작업이 끝나면 전용 서버를 중지한 뒤 다시 시작하세요.') :
    s.own ? T('서버를 중지하면 열린 터미널과 브라우저 탭이 닫힙니다. 작업이 진행 중이면 중지하지 않습니다.') :
    T('연결을 끊거나 프로그램을 종료해도 기존 서버와 진행 중인 작업은 유지됩니다.'));
  text('disconnect', s.own ? T('전용 서버 중지') : T('연결 끊기'));
  text('statusText', s.remote ? (s.signedIn && !s.offline ? T('원격 서버') : remoteStatus) + '  ·  ' + address(s) :
    s.offline ? T('다시 연결하는 중…') : s.detached ? T('자동 복구 중단') :
    (s.own ? T('전용 서버') : T('기존 서버')) + '  ·  ' + (s.version || ''));
  el('status').title = el('statusText').textContent;
  el('status').classList.toggle('wait', !!s.offline || !!s.detached || (!!s.remote && !s.signedIn));
  el('backBtn').disabled = !s.back;
  el('forwardBtn').disabled = !s.forward;

  for (const i of document.querySelectorAll('main input, main button, #langBtn')) i.disabled = !!s.pending;
  showPermissions(s);
  showUpdates(s);
  el('message').hidden = !s.message;
  el('message').className = s.pending ? 'pending' : '';
  text('message', s.message || '');
}
window.chrome?.webview?.addEventListener('message', event => show(event.data));
window.showDesktop = show;
for (const id of modes) el(id).onclick = () => {
  if (mode !== 'remote') ports[mode] = el('port').value;
  select(id);
  el('message').hidden = true;
  if (id === 'remote') el('remoteAddress').focus();
};
el('port').oninput = () => { ports[mode] = el('port').value; };
el('lan').onchange = () => select(mode);
el('account').onchange = () => select(mode);
el('startup').onclick = () => {
  el('message').hidden = false;
  text('message', T('Windows 키와 R을 누르고 shell:startup을 여세요. 시작프로그램 폴더에 ACC Studio의 바로 가기를 복사하면 로그인 시 실행됩니다. 해제하려면 그 바로 가기만 삭제하세요.'));
};
el('langBtn').onclick = () => {
  if (mode !== 'remote') ports[mode] = el('port').value;
  send('langBtn', { draft: { attachPort: String(ports.attach), ownPort: String(ports.own), own: mode === 'own',
    remote: mode === 'remote', address: el('remoteAddress').value,
    lan: el('lan').checked, sessions: el('account').checked, auto: el('auto').checked } });
};
for (const id of ['backBtn','forwardBtn','refreshBtn','settingsBtn','browserBtn','resume','exit','disconnect'])
  el(id).onclick = () => send(id);
el('connection').onsubmit = event => {
  event.preventDefault();
  if (mode === 'remote') {
    const remote = el('remoteAddress').value.trim();
    send('connect', { remote, auto: el('auto').checked });
    return;
  }
  const port = Number(el('port').value);
  if (!/^\d{4,5}$/.test(el('port').value) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    el('message').hidden = false;
    text('message', T('포트는 1024부터 65535까지 입력하세요.'));
    return;
  }
  send('connect', { own: mode === 'own', port, lan: mode === 'own' && el('lan').checked,
    sessions: mode === 'own' && el('account').checked, auto: el('auto').checked });
};
show({ panel: true, reset: true, own: true, port: 47863, auto: true });
