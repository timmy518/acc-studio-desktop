'use strict';

const $ = s => document.querySelector(s);
const code = $('#code'), form = $('form'), lang = $('#lang'), stop = $('#stop');
const [tab, documentId, name] = location.hash.slice(1).split('/');
history.replaceState(null, '', location.pathname);
const tabId = Number(tab);
const uuid = s => typeof s === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
let state = 'loading', closed = false, paired = false, managed = false, ws, channel, timer, pending, expiry;
const T = (ko, en) => lang.value === 'ko' ? ko : en;
// Only extension pages in this Chrome profile share these choices. Do not
// persist the page path, conversation, code, model requests or turn handles.
const grantsKey = 'acc.tab.allow.';
const allKey = grantsKey + '*';
const turns = new Set();
const siteKey = () => grantsKey + $('#site').textContent;
function granted(key) {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}
function savedKeys() {
  try { return Object.keys(localStorage).filter(k => k.startsWith(grantsKey)); } catch { return []; }
}
function showGrants() {
  const all = granted(allKey), site = granted(siteKey());
  $('#grants').hidden = closed || (!turns.size && !savedKeys().length);
  $('#grantInfo').textContent = all ? T('직접 연결한 모든 사이트에서 항상 허용합니다.', 'Always allowed on all sites you connect.')
    : site ? T('이 사이트에서 항상 허용합니다.', 'Always allowed on this site.')
    : turns.size ? T('이 연결에서 턴별 허용을 사용 중입니다.', 'A turn has permission on this connection.')
    : T('다른 사이트에 저장된 허용이 있습니다.', 'Other sites have saved permissions.');
  $('#forgetSite').hidden = all || !site;
  $('#forgetSite').textContent = T('이 사이트 허용 취소', 'Revoke for this site');
  $('#forgetAll').textContent = T('모든 허용 초기화', 'Clear all permissions');
}
function parse(value) {
  const m = /^ACC1:([1-9]\d{0,4}):([a-zA-Z0-9_-]{43})$/.exec(value);
  if (m && Number(m[1]) <= 65535) return { port: m[1], token: m[2] };
}
function render(next = state) {
  state = next;
  document.documentElement.lang = lang.value;
  lang.setAttribute('aria-label', T('언어', 'Language'));
  const labels = {
    loading: [T('탭을 확인하고 있습니다', 'Checking the tab')],
    busy: [T('이미 연결 창이 있습니다', 'This tab already has a window'),
      T('먼저 연 확장 창을 사용하거나 닫은 뒤 다시 시도하세요.', 'Use the first window or close it and try again.')],
    invalid: [T('연결할 탭을 열어 주세요', 'Choose a tab to connect'),
      T('일반 Chrome 창에서 HTTPS 사이트를 열고 로딩이 끝나면 확장 아이콘을 다시 누르세요.', 'Open an HTTPS site in a regular Chrome window. Click the extension icon when the page finishes loading.')],
    enter: [T('이 탭 연결', 'Connect this tab'),
      T('ACC Studio에서 대화를 선택하고 옆 패널의 파일 메뉴에서 Chrome 탭 연결을 여세요. 직접 발급한 코드만 사용하세요.', 'Choose a conversation in ACC Studio. In the side pane, open Files → Connect a Chrome tab. Use only a code you generated.')],
    bad: [T('연결 코드 확인', 'Check the code'), T('ACC1로 시작하는 코드를 끝까지 붙여 넣으세요.', 'Paste the full code starting with ACC1.')],
    connecting: [T('연결 중…', 'Connecting…')],
    paired: [T('연결됨', 'Connected'),
      managed
        ? T('이 창과 탭을 열어 두세요. 자동·권한 무시는 바로 실행합니다. 안전 모드는 여기서 고른 허용 범위를 따릅니다.', 'Keep this window and tab open. Auto and Bypass run immediately. Safe uses the permissions you choose here.')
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
    offline: [T('연결 종료', 'Disconnected'), T('진행 중이던 동작은 탭에서 확인하세요. 다시 연결하려면 새 코드를 받고 확장 아이콘을 누르세요.', 'Check the tab for pending actions. To reconnect, get a new code and click the icon again.')]
  };
  const [title, detail] = labels[state];
  $('#title').textContent = title;
  $('#detail').textContent = detail || '';
  const pairing = parse(code.value);
  form.hidden = !['enter', 'bad'].includes(state);
  $('label').textContent = T('일회용 연결 코드 · 5분간 유효', 'One-time code · valid for 5 minutes');
  $('#connect').disabled = !pairing;
  $('#connect').textContent = T('연결', 'Connect') + (pairing ? ' · 127.0.0.1:' + pairing.port : '');
  $('#review').hidden = state !== 'review';
  const verbs = {
    chrome_read: T('본문과 조작 가능한 항목 읽기', 'Read page text and available controls'),
    chrome_click: T('누르기', 'Click'),
    chrome_fill: T('빈 칸에 입력', 'Fill an empty field')
  };
  $('#operation').textContent = pending ? pending.agent + ' · ' + verbs[pending.type] : '';
  $('#target').textContent = pending?.target || '';
  $('#text').textContent = pending?.text || '';
  $('#text').hidden = !pending?.text;
  $('#allow').textContent = T('한 번 허용', 'Allow once');
  $('#reject').textContent = T('거절', 'Deny');
  $('#remember').hidden = !managed || pending?.access !== 'ask';
  $('#turn').textContent = T('이번 턴에 허용', 'Allow for this turn');
  $('#allowSite').textContent = T('이 사이트에서 항상 허용', 'Always allow on this site');
  $('#always').textContent = T('항상 허용', 'Always allow');
  showGrants();
  stop.hidden = !closed && !ws;
  stop.textContent = closed ? T('창 닫기', 'Close window') : T('연결 끊기', 'Disconnect');
  $('#note').hidden = closed;
  $('#note').textContent = T('연결하면 ACC Studio의 권한에 따라 모델이 이 탭에서 바로 읽고 클릭하고 입력할 수 있습니다. 민감한 탭은 연결하지 마세요. 주소가 바뀌거나 1시간이 지나면 연결이 끝납니다.', 'ACC Studio may allow a model to read, click and type in this signed-in tab without further prompts. Avoid sensitive pages. The connection ends after an hour or when the address changes.');
}
function end(reason = 'offline') {
  if (closed) return;
  closed = true;
  clearTimeout(timer);
  clearTimeout(expiry);
  pending = null;
  code.value = '';
  $('#conversation').textContent = '';
  $('#site').textContent = '';
  channel?.disconnect();
  ws?.close();
  render(reason);
}
function send(data) {
  if (closed || ws.readyState !== WebSocket.OPEN) return end();
  ws.send(JSON.stringify(data));
}
function cancel(next) {
  clearTimeout(expiry);
  if (pending) channel.postMessage({ type: 'cancel', id: pending.id });
  pending = null;
  if (!closed) render(next);
}
function receive(msg) {
  if (!paired) {
    if (msg?.type !== 'paired' || typeof msg.title !== 'string' || !Number.isFinite(msg.expires)) return end('rejected');
    paired = true;
    managed = msg.permissions === 'acc-v1';
    clearTimeout(timer);
    timer = setTimeout(() => end(), Math.min(3600000, msg.expires - Date.now()));
    $('#conversation').textContent = msg.title.slice(0, 100);
    return render('paired');
  }
  if (!uuid(msg?.id)) return end();
  if (msg.type === 'cancel') {
    if (pending?.id === msg.id) cancel('timeout');
    return;
  }
  const { type, id, ref, until, agent } = msg;
  if (pending || !['chrome_read', 'chrome_fill', 'chrome_click'].includes(type) ||
      !Number.isFinite(until) || (type !== 'chrome_read' && !uuid(ref)) ||
      (type === 'chrome_fill' && (typeof msg.text !== 'string' || !msg.text || msg.text.length > 4000))) return end();
  if (managed && (!uuid(msg.turn) || !['control', 'read', 'ask'].includes(msg.access) ||
      (msg.access === 'read' && type !== 'chrome_read'))) return end();
  const text = type === 'chrome_fill' ? msg.text : '';
  pending = { type, id, ref, access: msg.access, turn: msg.turn, agent: String(agent).slice(0, 32), text, until };
  expiry = setTimeout(() => cancel('timeout'), Math.min(90000, until - Date.now()));
  // Validate the reference against the current document before passing any text.
  channel.postMessage({ type: 'preview', op: type, id, ref, until });
}
function fromTab(msg) {
  if (closed) return;
  if (state === 'loading' && msg.type === 'attached') {
    clearTimeout(timer);
    $('#site').textContent = msg.origin;
    render('enter');
    code.focus();
    return;
  }
  if (!pending || pending.id !== msg.id) return;
  if (msg.type === 'preview' && !pending.sent) {
    if (managed && (pending.access !== 'ask' || turns.has(pending.turn) || granted(allKey) || granted(siteKey()))) return perform();
    pending.target = [msg.label, msg.destination].filter(Boolean).join('\n');
    render('review');
    $('#reject').focus();
    return;
  }
  const ok = pending.sent && msg.type === 'result';
  send(ok ? msg : { type: 'error', id: pending.id });
  cancel(ok ? 'paired' : 'failed');
}
lang.value = navigator.language.startsWith('ko') ? 'ko' : 'en';
lang.onchange = () => render();
code.oninput = () => render(code.value && !parse(code.value) ? 'bad' : 'enter');
stop.onclick = () => closed ? window.close() : end();
$('#reject').onclick = () => {
  if (state !== 'review' || !pending) return;
  send({ type: 'error', id: pending.id });
  cancel('paired');
};
$('#allow').onclick = () => { if (state === 'review') perform(); };
for (const scope of ['turn', 'allowSite', 'always']) {
  $('#' + scope).onclick = () => {
    if (state === 'review' && managed && pending?.access === 'ask') perform(scope);
  };
}
$('#forgetSite').onclick = () => {
  try { localStorage.removeItem(siteKey()); } finally { showGrants(); }
};
$('#forgetAll').onclick = () => {
  turns.clear();
  try { for (const k of savedKeys()) localStorage.removeItem(k); } finally { showGrants(); }
};
addEventListener('storage', showGrants);
function perform(scope) {
  if (!pending || pending.sent) return;
  if (ws.readyState !== WebSocket.OPEN) return end();
  if (Date.now() >= pending.until) return cancel('timeout');
  if (scope === 'turn') turns.add(pending.turn);
  if (scope === 'allowSite' || scope === 'always') {
    try { localStorage.setItem(scope === 'always' ? allKey : siteKey(), '1'); }
    catch {
      send({ type: 'error', id: pending.id });
      return cancel('storage');
    }
  }
  pending.sent = true;
  render('working');
  channel.postMessage({ type: 'allow', id: pending.id, text: pending.text });
}
form.onsubmit = e => {
  e.preventDefault();
  const pairing = parse(code.value);
  if (!pairing || ws || closed || form.hidden) return;
  code.value = '';
  try {
    ws = new WebSocket('ws://127.0.0.1:' + pairing.port + '/tab');
    render('connecting');
    timer = setTimeout(() => end('rejected'), 10000);
    ws.onopen = () => {
      send({ type: 'hello', permissions: 'acc-v1', token: pairing.token, origin: $('#site').textContent });
      pairing.token = '';
    };
    ws.onmessage = event => {
      if (closed) return;
      try { receive(JSON.parse(event.data)); } catch { end(); }
    };
    ws.onclose = ws.onerror = () => end(paired ? 'offline' : 'rejected');
  } catch { end('rejected'); }
};
addEventListener('pagehide', () => end());
render();
if (!Number.isSafeInteger(tabId) || tabId <= 0 || !documentId || !/^[a-zA-Z0-9_-]{1,128}$/.test(documentId) || !uuid(name)) {
  end(tab === 'busy' ? 'busy' : 'invalid');
} else {
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (id === tabId && (change.status === 'loading' || change.url !== undefined || change.discarded)) end();
  });
  chrome.tabs.onRemoved.addListener(id => { if (id === tabId) end(); });
  chrome.tabs.onReplaced.addListener((_, id) => { if (id === tabId) end(); });
  timer = setTimeout(() => end('invalid'), 12000);
  try {
    channel = chrome.tabs.connect(tabId, { documentId, name });
    channel.onDisconnect.addListener(() => { void chrome.runtime.lastError; end(); });
    channel.onMessage.addListener(fromTab);
  } catch { end('invalid'); }
}
