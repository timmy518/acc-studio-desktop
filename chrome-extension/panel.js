'use strict';

// Shared by the tab and Gemini review panes. Preserve tabs and line breaks.
function previewText(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '\ufffd');
}
function parse(value) {
  const m = /^ACC1:([1-9]\d{0,4}):([a-zA-Z0-9_-]{43})$/.exec(value);
  if (m && Number(m[1]) <= 65535) return { port: m[1], token: m[2] };
}
function drawTab(d,mount) {
  const $=selector=>document.querySelector(selector);
  const {setup,account,managed,server,site,conversation,pending,grants,ended:closed}=d;
  const code=el('code'), form=$('form'), stop=el('stop');
  const state=d.state;
  if (closed || d.active) code.value='';
  el('site').textContent=site || '';
  el('conversation').textContent=conversation || '';
  const labels = {
    setup: [T('로그인한 ACC에 자동 연결', 'Connect through your ACC login'),
      T('아래 주소가 내 ACC인지 확인한 뒤 Chrome에서 이 사이트를 허용하세요. 이후에는 공유할 탭에서 아이콘을 누르면 됩니다.', 'Check your ACC address below, then allow this site in Chrome. After setup, click the icon on the tab you want to share.')],
    conflict: [T('다른 ACC 주소가 등록되어 있습니다', 'Another ACC address is registered'),
      T('주소를 바꾸려면 기존 ACC 탭에서 확장 아이콘을 누르고 이 주소 자동 연결을 해제하세요.', 'To change addresses, open the extension on the registered ACC tab and choose Forget this ACC address.')],
    enabled: [T('자동 연결이 켜졌습니다', 'Auto-connect is on'),
      T('ACC에서 대화를 선택하고 팝업을 닫으세요. 같은 Chrome에서 공유할 HTTPS 탭의 확장 아이콘을 누르면 코드 없이 연결됩니다.', 'Choose a conversation in ACC and close the popup. Click the extension icon on the HTTPS tab you want to share in the same Chrome profile. No code is needed.')],
    blocked: [T('ACC 로그인을 확인하세요', 'Check your ACC login'),
      T('ACC에 로그인하고 서버 PC의 설정에서 다른 기기의 브라우저 조작을 허용한 뒤 ACC 탭에서 다시 시도하세요.', 'Sign in to ACC and allow browser control from other devices on the server PC. Then try again from the ACC tab.')],
    denied: [T('사이트 권한이 필요합니다', 'Site permission is needed'),
      T('자동 연결을 사용하려면 아래 ACC 주소를 허용하세요.', 'Allow the ACC address below to use auto-connect.')],
    retained: [T('자동 연결을 해제했습니다', 'Auto-connect is off'),
      T('Chrome에 남은 사이트 권한은 확장 프로그램 관리에서 확인하세요.', 'Review any remaining site access in Manage extensions in Chrome.')],
    forgotten: [T('자동 연결을 해제했습니다', 'Auto-connect is off')],
    searching: [T('로그인한 ACC에서 대화를 찾고 있습니다', 'Finding your ACC conversation')],
    missing: [T('연결할 대화를 열어 주세요', 'Open a conversation in ACC'),
      T('같은 Chrome 프로필에서 아래 주소에 로그인하고 대화를 선택한 뒤 다시 찾으세요. 다른 기기에서는 서버 PC의 브라우저 조작 허용도 필요합니다.', 'Sign in at the address below in this Chrome profile, choose a conversation and check again. On another device, enable remote browser control on the server PC first.')],
    choose: [T('연결할 대화를 선택하세요', 'Choose a conversation'),
      T('여러 ACC 탭에 대화가 열려 있습니다. 이 탭을 공유할 대화 하나를 고르세요.', 'Several ACC conversations are open. Select one to share this tab with.')],
    occupied: [T('이미 연결된 대화입니다', 'Conversation in use'),
      T('ACC에서 기존 연결이나 대기 중인 코드를 해제한 뒤 다시 시도하세요.', 'Disconnect the existing tab or cancel its pending code in ACC, then try again.')],
    loading: [T('탭을 확인하고 있습니다', 'Checking the tab')],
    busy: [T('이미 사용 중인 탭입니다', 'This tab is in use'),
      T('기존 연결을 끊은 뒤 다시 시도하세요.', 'Disconnect the existing session and try again.')],
    invalid: [T('연결할 탭을 열어 주세요', 'Choose a tab to connect'),
      T('일반 Chrome 창에서 HTTPS 사이트를 열고 로딩이 끝나면 확장 아이콘을 다시 누르세요.', 'Open an HTTPS site in a regular Chrome window. Click the extension icon when the page finishes loading.')],
    enter: [T('이 탭 연결', 'Connect this tab'),
      T('코드 없이 쓰려면 로그인한 ACC 탭에서 확장 아이콘을 눌러 자동 연결을 켜세요. 서버 PC에서는 옆 패널의 Chrome 탭 연결에서 발급한 코드도 쓸 수 있습니다.', 'For code-free access, click the icon in your signed-in ACC tab and enable auto-connect. On the server PC you can also use a code from Connect a Chrome tab in the side pane.')],
    bad: [T('연결 코드 확인', 'Check the code'), T('ACC1로 시작하는 코드를 끝까지 붙여 넣으세요.', 'Paste the full code starting with ACC1.')],
    connecting: [T('연결 중…', 'Connecting…')],
    paired: [T('연결됨', 'Connected'),
      managed
        ? T('팝업을 닫아도 연결됩니다. 승인 요청은 아이콘에 숫자로 표시됩니다.', 'Close the popup and stay connected. A number on the icon shows pending requests.')
        : T('서버를 업데이트하기 전까지는 이 창에서 요청을 확인하세요.', 'Review requests here until the server is updated.')],
    review: [T('이 요청을 허용할까요?', 'Allow this request?'),
      managed
        ? T('한 번만 허용하거나, 읽기·클릭·입력을 허용할 범위를 고르세요. 항상 허용은 직접 연결한 탭에만 적용됩니다.', 'Allow once or choose when to allow reading, clicking and typing. Saved choices apply only to tabs you connect.')
        : T('선택한 탭과 대화를 확인하세요.', 'Check the site and conversation.')],
    storage: [T('허용을 저장하지 못했습니다', 'Could not save permissions'), T('저장 공간을 확인하세요. 요청을 실행하지 않았습니다.', 'Check storage. The request was not run.')],
    working: [T('처리 중…', 'Working…')],
    failed: [T('탭을 확인하세요', 'Check the tab'), T('상태가 바뀌었거나 동작을 확인하지 못했습니다. 자동으로 재시도하지 않습니다.', 'The page changed or the result is uncertain. There is no automatic retry.')],
    timeout: [T('요청이 종료되었습니다', 'Request ended'), T('대기 시간이 지났거나 요청이 취소되었습니다.', 'The request expired or was cancelled.')],
    rejected: [T('연결할 수 없습니다', 'Could not connect'), T('이 PC에서 ACC Studio를 확인하고 새 코드로 다시 연결하세요.', 'Check ACC Studio on this computer and try again with a new code.')],
    offline: [T('연결 종료', 'Disconnected'), account
      ? T('ACC 로그인과 선택한 대화를 확인하세요. 진행 중이던 동작은 탭에서 확인한 후 아이콘을 다시 누르세요.', 'Check your ACC login and selected conversation. Verify any pending action on the tab before clicking the icon again.')
      : T('진행 중이던 동작은 탭에서 확인하세요. 다시 연결하려면 새 코드를 받고 확장 아이콘을 누르세요.', 'Check the tab for pending actions. To reconnect, get a new code and click the icon again.')]
  };

  const [title, detail] = labels[state];
  $('#title').textContent = title;
  $('#detail').textContent = detail || '';
  const pairing = parse(code.value);
  drawProfile();
  $('#accountSource').hidden = closed || !account;
  $('#accountSource').textContent = account && !closed ? 'ACC · ' + server : '';
  form.hidden = !['enter', 'bad', 'missing'].includes(state);
  $('label').textContent = T('일회용 연결 코드 · 5분간 유효', 'One-time code · valid for 5 minutes');
  $('#connect').disabled = !pairing;
  $('#connect').textContent = T('연결', 'Connect') + (pairing ? ' · 127.0.0.1:' + pairing.port : '');
  $('#review').hidden = state !== 'review';
  const verbs = {
    chrome_read: T('본문과 조작 가능한 항목 읽기', 'Read page text and available controls'),
    chrome_click: T('누르기', 'Click'),
    chrome_fill: T('빈 칸에 입력', 'Fill an empty field')
  };
  $('#operation').textContent = pending ? previewText(pending.agent) + ' · ' + verbs[pending.type] : '';
  $('#target').textContent = previewText(pending?.target);
  $('#text').textContent = previewText(pending?.text);
  $('#text').hidden = !pending?.text;
  $('#allow').textContent = T('한 번 허용', 'Allow once');
  $('#reject').textContent = T('거절', 'Deny');
  $('#remember').hidden = !managed || pending?.access !== 'ask';
  $('#turn').textContent = T('이번 턴에 허용', 'Allow for this turn');
  $('#allowSite').textContent = T('이 사이트에서 항상 허용', 'Always allow on this site');
  $('#always').textContent = T('항상 허용', 'Always allow');
  showGrants();
  stop.hidden = !closed && !d.active && !setup;
  stop.textContent = closed || setup ? T('팝업 닫기', 'Close popup') : T('연결 끊기', 'Disconnect');
  $('#note').hidden = closed || setup;
  $('#note').textContent = T('자동·권한 무시 모드에서는 모델이 바로 읽고 클릭하고 입력할 수 있습니다. 주소가 바뀌거나 1시간이 지나면 연결이 끝납니다.', 'Auto and Bypass can read, click and type immediately. Sharing ends after an hour or when the address changes.');

  function showGrants() {
    const {all,site,turn,any}=grants || {};
    $('#grants').hidden = closed || setup || (!turn && !any);
    $('#grantInfo').textContent = all ? T('직접 연결한 모든 사이트에서 항상 허용합니다.', 'Always allowed on all sites you connect.')
      : site ? T('이 사이트에서 항상 허용합니다.', 'Always allowed on this site.')
      : turn ? T('이 연결에서 턴별 허용을 사용 중입니다.', 'A turn has permission on this connection.')
      : T('다른 사이트에 저장된 허용이 있습니다.', 'Other sites have saved permissions.');
    $('#forgetSite').hidden = all || !site;
    $('#forgetSite').textContent = T('이 사이트 허용 취소', 'Revoke for this site');
    $('#forgetAll').textContent = T('모든 허용 초기화', 'Clear all permissions');
  }
  function drawProfile() {
    const setup = ['setup', 'enabled', 'blocked', 'denied'].includes(state);
    const missing = ['missing', 'choose'].includes(state);
    $('#profileBox').hidden = !setup && !missing;
    $('#server').textContent = server;
    $('#enable').hidden = !['setup', 'denied'].includes(state);
    $('#enable').textContent = T('이 기기에서 자동 연결 켜기', 'Enable auto-connect on this device');
    $('#forget').hidden = !server || !d.registered;
    $('#forget').textContent = T('이 주소 자동 연결 해제', 'Forget this ACC address');
    $('#retry').hidden = !missing;
    $('#retry').textContent = T('다시 찾기', 'Check again');
    $('#openAcc').hidden = state !== 'missing';
    $('#openAcc').textContent = T('ACC 열기', 'Open ACC');
    $('#choices').replaceChildren();
    if (state === 'choose') for (const [index,row] of d.choices.entries()) {
      const btn = document.createElement('button');
      btn.textContent = (row.title || T('대화', 'Conversation')).slice(0, 100) + ' · ' + row.conv.slice(0, 8);
      btn.onclick = () => send('choose',{index,search:d.search});
      $('#choices').append(btn);
    }
  }
  code.oninput=()=>{
    const pair=parse(code.value);
    el('connect').disabled=!pair;
    el('connect').textContent=T('연결','Connect')+(pair?' · 127.0.0.1:'+pair.port:'');
    const [title,detail]=labels[code.value && !pair ? 'bad':state];
    el('title').textContent=title;
    el('detail').textContent=detail || '';
  };
  form.onsubmit=e=>{
    e.preventDefault();
    if (parse(code.value) && !form.hidden) {
      send('pair',{value:code.value});
      code.value='';
      el('connect').disabled=true;
    }
  };
  if (mount && !form.hidden) code.focus();
  stop.onclick=()=>closed || setup ? window.close() : send('end');
  for (const id of ['reject','allow','turn','allowSite','always','forgetSite','forgetAll','forget','retry'])
    el(id).onclick=()=>send(id);
  el('openAcc').onclick=()=>{
    if (server && profile.saved()===server) chrome.tabs.create({url:server+'/'});
  };
  el('enable').onclick=async()=>{
    if (closed || !['setup','denied'].includes(state)) return;
    const button=el('enable'), current=model.id;
    button.disabled=true;
    send('armProfile');
    try {
      const u=new URL(server);
      const ok=await chrome.permissions.request({origins:[u.protocol+'//'+u.hostname+'/*']});
      if (model.id===current) send(ok?'profileGranted':'denied');
    } catch { if (model.id===current) send('denied'); }
    finally { button.disabled=false; }
  };
}
