'use strict';

const $ = s => document.querySelector(s);
const code = $('#code'), form = $('form'), lang = $('#lang'), stop = $('#stop');
const [tab, documentId, name] = location.hash.slice(1).split('/');
history.replaceState(null, '', location.pathname);
const tabId = Number(tab);
const uuid = s => typeof s === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
let state = 'loading', closed = false, paired = false, ws, channel, timer, pending, expiry;
const T = (ko, en) => lang.value === 'ko' ? ko : en;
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
      T('이 창과 Chrome 탭을 열어 두세요. 모델이 요청하면 여기에서 확인하세요.', 'Keep this window and the tab open. Review model requests here.')],
    review: [T('이 요청을 허용할까요?', 'Allow this request?'),
      T('선택한 탭과 대화를 확인하세요. 입력한 글은 사이트가 바로 처리할 수 있습니다.', 'Check the site and conversation. A site may process text as soon as it is entered.')],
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
  stop.hidden = !closed && !ws;
  stop.textContent = closed ? T('창 닫기', 'Close window') : T('연결 끊기', 'Disconnect');
  $('#note').hidden = closed;
  $('#note').textContent = T('허용한 내용은 이 대화의 모델에 전달됩니다. 민감한 정보가 있는 탭은 연결하지 마세요. 주소가 바뀌거나 1시간이 지나면 연결이 끝납니다.', 'Approved content goes to the model in this conversation. Avoid sensitive pages. Changing the address or reaching one hour ends the connection.');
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
  const text = type === 'chrome_fill' ? msg.text : '';
  pending = { type, id, ref, agent: String(agent).slice(0, 32), text, until };
  expiry = setTimeout(() => cancel('timeout'), Math.min(90000, until - Date.now()));
  // The page does not get proposed text until approval.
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
$('#allow').onclick = () => {
  if (state !== 'review' || !pending || pending.sent) return;
  if (ws.readyState !== WebSocket.OPEN) return end();
  if (Date.now() >= pending.until) return cancel('timeout');
  pending.sent = true;
  render('working');
  channel.postMessage({ type: 'allow', id: pending.id, text: pending.text });
};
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
      send({ type: 'hello', token: pairing.token, origin: $('#site').textContent });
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
