'use strict';
/* The side pane's 「브라우저」 tabs (a kind of web/side-pane.js). The server runs this PC's Chrome without a window
   (src/server/browser-pane.js); a tab here shows its picture and hands clicks, the wheel, keys, pasted text and finished Korean
   syllables back to it. The tabs live in the server: every window shows the same ones, a reload finds them again, and a tab the
   model opened (agentchat `browser`) appears here by itself.
   - Picture: an <img> on GET /api/browser/stream?tab= (JPEG frames). It is open only while the tab is visible and the window is
     not hidden, so a tab nobody looks at costs nothing.
   - Size: the page in Chrome is as big as the tab (ResizeObserver -> POST /api/browser/resize), so the picture is never scaled down.
   - Input goes through a hidden textarea that holds the focus: a key down with text, IME composition only when it ends
     (Input.insertText), paste as text, Ctrl+C / Ctrl+X copy the page's selection into this window's clipboard.
   - Control: windows opened on this PC, or every device when ⚙ 「옆 패널 → 다른 기기에서 브라우저 조작 허용」 is on; elsewhere the
     tab says 보기 전용 (tab.setLocalOnly) and sends nothing.
   - Conversation: a tab belongs to the conversation the server keeps for it (conv: the one the user opened it in, a model's turn's,
     a popup's opener's) and shows when that conversation is on screen (web/side-pane.js).
   Events read from the page's EventSource (chat.html hands it over in the agentchat:events event): browser.tabs, browser.state,
   browser.attention. CSS: web/side-browser.css (.sb-*). */
(() => {
  if (!window.SidePane) return;
  const byId = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const button = (cls, text, title) => { const b = el('button', cls, text); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title); } return b; };
  const say = (msg, kind) => { if (typeof toast === 'function') toast(msg, kind); };
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
  const st = { info: null, map: new Map(), dismissed: new Set(), registered: false, seq: 0 };
  const control = () => !!(st.info && st.info.control);
  const remoteOk = () => !!(st.info && st.info.remote);
  const post = (op, body) => fetch('/api/browser/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify(body) })
    .then(r => r.json().catch(() => ({ ok: false, error: T('서버에서 답을 받지 못했습니다. (HTTP {0})', r.status) }))).catch(() => ({ ok: false, error: T('서버에 연결하지 못했습니다.') }));
  const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };

  // Only a signed-in page with control enabled advertises its selection.
  // This is a UI hint. The server authorizes every request independently.
  function shareSelection() {
    const d = document.documentElement.dataset;
    const c = typeof state === 'object' && state && state.sel;
    const root = c?.root && c.root !== '*' ? c.root : '';
    const conv = st.info?.chrome ? root : '', gemini = control() ? root : '';
    const title = conv || gemini ? String(c.name || c.title || '').slice(0, 100) : '';
    if (d.accChrome !== 'v1') d.accChrome = 'v1';
    if (d.accConversation !== conv) d.accConversation = conv;
    if (d.accGemini !== gemini) d.accGemini = gemini;
    if (d.accTitle !== title) d.accTitle = title;
  }
  window.addEventListener('agentchat:select', shareSelection);
  shareSelection();

  // ---- the server's tabs, mirrored ----
  let refreshId = 0;
  async function refresh() {
    const requestId = ++refreshId;
    let j = null;
    try { const r = await fetch('/api/browser/tabs', { cache: 'no-store' }); if (r.ok) j = await r.json(); } catch { /* offline */ }
    if (!j || refreshId !== requestId) return;
    const changed = !!j.chrome !== !!st.info?.chrome;
    st.info = j;
    shareSelection();
    settingRow();
    if (j.available) register();
    if (j.chrome && !st.chromeRegistered) registerChrome();
    for (const tab of SidePane.tabs()) if (tab.type === 'chrome') {
      if (!j.chrome) tab.close();
      else tab.setLocalOnly(!remoteOk());
    }
    if (changed) SidePane.refreshMenu();
    if (!j.available) return;
    mirror(j.tabs || []);
    for (const t of SidePane.tabs()) if (t.type === 'browser') paintControl(t);
  }
  function mirror(list) {
    const ids = new Set(list.map(s => s.id));
    for (const s of list) one(s);
    for (const [sid, tab] of [...st.map]) if (!ids.has(sid)) { st.map.delete(sid); tab.data.gone = true; tab.close(); }
  }
  function one(s) {
    let tab = st.map.get(s.id);
    if (!tab && s.req) { const t = SidePane.tabs().find(x => x.type === 'browser' && x.data.key === s.req && !x.data.sid); if (t) return adopt(t, s); }
    if (!tab) {
      if (st.dismissed.has(s.id) || !st.registered) return null;
      tab = SidePane.open('browser', { id: s.id, title: s.title || '' }, { show: false, focus: false, conv: s.conv || '' });
    }
    paint(tab, s);
    return tab;
  }
  function adopt(tab, state) {
    const d = tab.data;
    d.sid = state.id; st.map.set(d.sid, tab);
    // Use the server dimensions for the very first stream.
    paint(tab, state);
    if (tab.visible()) start(tab);
    return tab;
  }

  // ---- the kind ----
  function register() {
    if (st.registered) return;
    st.registered = true;
    SidePane.register({
      type: 'browser', icon: '◎',
      key: a => a.id, oneTab: true,
      title: a => a.title || T('새 탭'),
      localOnly: !remoteOk(),
      mount, show: start, hide: stop, unmount,
      update() { /* the same tab again: nothing to change */ },
      newTab: { label: T('새 브라우저 탭'), hint: T('이 PC의 {0} 브라우저로 웹 페이지를 엽니다', (st.info && st.info.name) || 'Chrome'), args: () => ({ id: 'new-' + Date.now().toString(36) + (++st.seq) }) }
    });
  }
  function registerChrome() {
    st.chromeRegistered = true;
    SidePane.register({
      type: 'chrome', icon: '◉', key: () => 'chrome', enabled: () => !!st.info?.chrome,
      title: () => T('Chrome 탭 연결'),
      newTab: { label: T('Chrome 탭 연결'), hint: T('로그인한 Chrome 탭 하나를 이 대화에 연결합니다') },
      mount: chromePanel,
      show(_host, tab) { tab.data.refresh?.(); },
      hide(_host, tab) { tab.data.pause?.(); },
      unmount(_host, tab) { tab.data.dispose?.(); }
    });
  }
  function chromePanel(host, tab) {
    tab.setLocalOnly(!remoteOk());
    const box = el('section', 'sb-chrome');
    host.append(box);
    if (!tab.conv || tab.conv === '*') {
      box.append(el('p', '', T('먼저 대화를 선택하세요.')));
      return;
    }
    const intro = el('p', '', T('자동·권한 무시는 바로 실행합니다. 안전 모드에서는 숫자가 뜬 확장 아이콘을 눌러 요청을 확인하세요. 읽기만·계획만은 글만 읽습니다.'));
    const download = el('a', 'sb-extension', T('Chrome 확장 다운로드 (.zip)'));
    download.href = '/api/browser/chrome-extension.zip';
    download.download = 'ACC-Studio-for-Chrome.zip';
    const steps = el('ol');
    steps.append(el('li', '', T('확장 파일을 풀고 chrome://extensions에서 개발자 모드 → 압축해제된 확장 프로그램 로드로 폴더를 선택하세요.')),
      el('li', '', T('처음 한 번, 로그인한 이 ACC 탭에서 확장 아이콘을 눌러 자동 연결을 켜고 주소를 허용하세요.')),
      el('li', '', T('공유할 HTTPS 탭에서 아이콘을 누르세요. 다른 연결이 보이면 ‘현재 탭 연결’을 고르고 대화를 선택하세요.')));
    const status = el('strong'), origin = el('div', 'sb-chrome-site');
    status.setAttribute('role', 'status');
    const field = el('input', 'sb-url');
    field.readOnly = true; field.autocomplete = 'off'; field.spellcheck = false;
    field.setAttribute('aria-label', T('일회용 연결 코드'));
    field.onclick = () => field.select();
    const create = button('sm sb-go', T('서버 PC용 코드 발급'));
    const copy = button('sm sb-go', T('코드 복사'));
    const stop = button('sm', T('연결 끊기'));
    const actions = el('div', 'sb-chrome-actions');
    actions.append(create, copy, stop);
    const info = el('p', 'sb-chrome-info');
    box.append(el('small', '', 'ACC STUDIO  /  CHROME'), el('h2', '', T('Chrome 탭 연결')), intro, download, steps, status, origin, info, field, actions);
    let current = '', disposed = false, busy = false, timer, queued, lastStatus;
    function readiness() {
      const d = document.documentElement.dataset;
      const ready = !current && !!st.info?.chrome && d.accReady === 'v1' && d.accConversation === tab.conv;
      if (ready !== box.classList.contains('is-ready')) {
        box.classList.toggle('is-ready', ready);
        create.classList.toggle('sb-go', !ready);
        if (ready) info.after(download);
        else steps.before(download);
      }
      if (!current) {
        status.textContent = ready ? T('자동 연결 준비됨') : T('연결 전');
        info.textContent = ready ? T('공유할 HTTPS 탭에서 확장 아이콘을 누르세요. 다른 연결이 보이면 목록에서 ‘현재 탭 연결’을 고르세요.') :
          T('서버 PC의 Chrome에는 일회용 코드로도 연결할 수 있습니다.');
      }
      steps.hidden = ready || !!current;
    }
    const readinessObserver = new MutationObserver(readiness);
    const visible = () => !disposed && !document.hidden && tab.visible();
    function paint(data) {
      const waiting = data.state === 'waiting', paired = data.state === 'connected';
      if (data.id !== current || !waiting) field.value = '';
      if (data.code) field.value = data.code;
      current = data.id || '';
      box.classList.toggle('is-linked', paired);
      download.hidden = paired;
      create.hidden = !!current;
      copy.hidden = field.hidden = !field.value;
      stop.hidden = !current;
      origin.textContent = data.origin || '';
      status.textContent = paired ? (data.pending ? T('Chrome 요청 처리 중') : data.account ? T('ACC 로그인으로 연결됨') : T('연결됨')) : waiting ? T('코드 입력 대기 중') : T('연결 전');
      info.textContent = paired && !data.managed ? T('현재 버전은 요청마다 확인합니다. 서버와 확장을 업데이트하고 새 코드로 연결하세요.') :
        paired && data.account ? T('ACC와 공유 탭을 열어 두세요. 팝업을 닫아도 연결됩니다. 대화를 바꾸거나 로그아웃하면 연결이 끝납니다.') :
        paired ? T('공유 탭을 열어 두세요. 팝업을 닫아도 연결됩니다. 주소가 바뀌거나 1시간이 지나면 연결이 끝납니다.') :
        waiting && !field.value ? T('이전에 발급한 코드가 없으면 연결을 끊고 다시 발급하세요.') :
        waiting ? T('코드는 5분 동안 한 번만 쓸 수 있습니다. 대화에 보내지 마세요.') :
        '';
      readiness();
    }
    async function update(op = 'chrome-status') {
      if (disposed || (op === 'chrome-status' && !visible())) return;
      if (busy) {
        if (op !== 'chrome-status') queued = { op, id: current };
        return;
      }
      clearTimeout(timer);
      busy = true;
      if (op !== 'chrome-status') create.disabled = stop.disabled = true;
      const r = await post(op, { conv: tab.conv, id: current });
      busy = false;
      if (disposed) {
        if (r.code && r.id && op === 'chrome-pair') post('chrome-close', { conv: tab.conv, id: r.id });
        return;
      }
      if (op !== 'chrome-status') create.disabled = stop.disabled = false;
      // Never cache the one-time code. Readiness has a separate observer.
      const key = r.ok && !r.code && op === 'chrome-status'
        ? JSON.stringify([r.id, r.state, r.origin, r.pending, r.account, r.managed]) : null;
      if (r.ok) { if (!key || key !== lastStatus) paint(r); }
      else if (r.code === 'view-only') { field.value = ''; tab.close(); refresh(); return; }
      else status.textContent = r.error || T('서버에 연결하지 못했습니다.');
      lastStatus = key;
      const action = queued;
      queued = null;
      if (action && action.id === current && r.ok) return update(action.op);
      if (visible()) timer = setTimeout(() => update(), 2000);
    }
    create.onclick = () => update('chrome-pair');
    stop.onclick = () => update('chrome-close');
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(field.value); say(T('코드를 복사했습니다.')); }
      catch { field.select(); say(T('선택한 코드를 직접 복사하세요.')); }
    };
    tab.data.refresh = () => {
      if (!visible()) return;
      readinessObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-acc-ready', 'data-acc-conversation'] });
      readiness();
      update();
    };
    tab.data.pause = () => {
      readinessObserver.disconnect();
      clearTimeout(timer);
    };
    tab.data.dispose = () => {
      disposed = true;
      tab.data.pause();
      field.value = '';
      if (current && st.info?.chrome) post('chrome-close', { conv: tab.conv, id: current });
    };
    paint({});
  }
  function mount(host, tab) {
    const d = tab.data;
    d.key = tab.args.id; d.sid = /^new-/.test(d.key) ? '' : d.key; d.queue = []; d.n = 0;
    if (d.sid) st.map.set(d.sid, tab);
    host.classList.add('sb-host');
    const bar = el('div', 'sb-bar');
    const back = button('sm sb-nav', '←', T('뒤로')), fwd = button('sm sb-nav', '→', T('앞으로')), re = button('sm sb-nav', '⟳', T('새로 고침'));
    const url = el('input', 'sb-url'); url.type = 'text'; url.setAttribute('inputmode', 'url'); url.setAttribute('autocomplete', 'off'); url.setAttribute('autocapitalize', 'off'); url.spellcheck = false;
    url.placeholder = T('주소를 넣고 Enter'); url.setAttribute('aria-label', T('주소'));
    bar.append(back, fwd, re, url);
    const notes = el('div', 'sb-notes');
    const screen = el('div', 'sb-screen');
    const img = new Image(); img.className = 'sb-img'; img.alt = ''; img.draggable = false; img.src = BLANK;
    const ime = el('textarea', 'sb-ime'); ime.setAttribute('aria-label', T('브라우저에 입력')); ime.setAttribute('autocomplete', 'off'); ime.setAttribute('autocapitalize', 'off'); ime.spellcheck = false; ime.rows = 1;
    const hint = el('div', 'sb-hint');
    screen.append(img, ime, hint);
    host.append(bar, notes, screen);
    Object.assign(d, { bar, back, fwd, re, url, notes, screen, img, ime, hint });
    back.onclick = () => nav(tab, 'back');
    fwd.onclick = () => nav(tab, 'forward');
    re.onclick = () => nav(tab, d.state && d.state.loading ? 'stop' : 'reload');
    url.onkeydown = ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); go(tab); } else if (ev.key === 'Escape') { url.value = (d.state && d.state.url) || ''; url.blur(); } };
    url.onfocus = () => url.select();
    img.onload = () => { if (!d.drawn && img.src !== BLANK) { d.drawn = true; paintHint(tab); } };
    img.onerror = () => {
      if (!d.streaming) return;
      stop(tab);
      if (tab.visible() && !document.hidden) d.retry = setTimeout(() => start(tab), 2000);
    };
    d.state = { id: d.sid, url: '', title: tab.args.title || '' };
    paintControl(tab);
  }
  function unmount(host, tab) {
    const d = tab.data;
    d.closed = true;
    stop(host, tab);
    clearTimeout(d.moveTimer); clearTimeout(d.wheelTimer);
    d.img.onload = d.img.onerror = null;
    if (d.sid && !d.gone) { st.map.delete(d.sid); if (control()) post('close', { tab: d.sid }); else st.dismissed.add(d.sid); }
  }

  // ---- the picture ----
  function start(host, tab) {
    tab = tab || host; const d = tab.data;
    if (d.streaming || d.closed || document.hidden || !tab.visible()) return;
    if (!d.ro) {
      pointer(tab); keys(tab);
      d.ro = new ResizeObserver(() => {
        if (!d.streaming || document.hidden || !tab.visible()) return;
        clearTimeout(d.rt); d.rt = setTimeout(() => resize(tab), 150);
      });
    }
    if (!d.sid) return;
    d.ro.observe(d.screen);
    clearTimeout(d.retry);
    d.streaming = true;
    const s = d.state || {}; d.streamW = s.w; d.streamH = s.h;
    d.img.src = '/api/browser/stream?tab=' + encodeURIComponent(d.sid) + '&n=' + (++d.n);
    resize(tab, true);
  }
  function stop(host, tab) {
    tab = tab || host; const d = tab.data;
    clearTimeout(d.retry); clearTimeout(d.rt);
    d.ro?.disconnect();
    if (!d.streaming) return;
    d.streaming = false;
    d.img.src = BLANK; // ends the stream; the server stops the screencast when nobody watches
  }
  document.addEventListener('visibilitychange', () => {
    const t = SidePane.active();
    if (t?.type === 'browser') { if (document.hidden) stop(t); else start(t); }
    if (t?.type === 'chrome') { if (document.hidden) t.data.pause?.(); else t.data.refresh?.(); }
  });
  function resize(tab, force) {
    const d = tab.data;
    if (document.hidden || d.closed || !d.sid || !control() || !tab.visible()) return;
    const r = d.screen.getBoundingClientRect();
    const w = Math.round(r.width), h = Math.round(r.height), dpr = Math.min(2, Math.max(1, Math.round((window.devicePixelRatio || 1) * 100) / 100));
    if (w < 50 || h < 50) return;
    const k = w + 'x' + h + '@' + dpr;
    if (!force && k === d.size) return;
    if (k === d.size && force && d.sizeSent && Date.now() - d.sizeSent < 1000) return;
    d.size = k; d.sizeSent = Date.now();
    post('resize', { tab: d.sid, w, h, dpr });
  }

  // ---- what the tab shows: the address, the buttons, notes ----
  function paint(tab, s) {
    const d = tab.data;
    d.state = Object.assign({}, d.state || {}, s);
    s = d.state;
    if (s.wait) d.waited = true; else if (d.waited) { d.waited = false; tab.settle(); } // the model's wait is over: its marks go
    const title = s.title || hostOf(s.url) || T('새 탭'), url = s.url || '';
    if (d.lastTitle !== title || d.lastUrl !== url) {
      tab.setTitle(title, url);
      d.lastTitle = title; d.lastUrl = url;
    }
    if (!d.url) return;
    if (document.activeElement !== d.url && d.url.value !== url) d.url.value = url;
    const back = !control() || !s.canBack, fwd = !control() || !s.canForward;
    if (d.back.disabled !== back) d.back.disabled = back;
    if (d.fwd.disabled !== fwd) d.fwd.disabled = fwd;
    const label = s.loading ? T('멈춤') : T('새로 고침');
    if (d.re.title !== label) {
      d.re.textContent = s.loading ? '✕' : '⟳';
      d.re.title = label; d.re.setAttribute('aria-label', label);
    }
    const disabled = !control() || !d.sid;
    if (d.re.disabled !== disabled) d.re.disabled = disabled;
    d.screen.classList.toggle('loading', !!s.loading);
    paintNotes(tab); paintHint(tab);
    // the page's size changed (this window or another one resized it): a browser keeps an <img> stream at its first picture's size
    if (d.streaming && s.w && s.h && (s.w !== d.streamW || s.h !== d.streamH)) { stop(tab); start(tab); }
  }
  function paintControl(tab) {
    const d = tab.data;
    tab.setLocalOnly(!remoteOk(), T('보기 전용 · 브라우저 조작은 이 PC에서 연 창에서만 할 수 있습니다 (이 PC의 ⚙ 설정 → 옆 패널에서 풀 수 있습니다)'));
    if (!d.url) return;
    d.url.readOnly = !control();
    d.screen.classList.toggle('ro', !control());
    d.ime.disabled = !control();
    paint(tab, {});
  }
  function paintHint(tab) {
    const d = tab.data, s = d.state || {};
    let text = '';
    if (!d.sid && !s.url) text = control() ? T('위의 칸에 주소를 넣으세요. 이 PC의 {0} 브라우저로 열리고, 로그인은 이 브라우저에 남습니다.', (st.info && st.info.name) || 'Chrome') : T('아직 연 페이지가 없습니다.');
    else if (s.crashed) text = T('페이지가 멈췄습니다. ⟳로 다시 불러오세요.');
    else if (s.sleeping && !d.drawn) text = T('브라우저를 깨우는 중…');
    else if (!d.drawn && d.streaming) text = T('화면을 불러오는 중…');
    if (d.hint.textContent !== text) d.hint.textContent = text;
    if (d.hint.hidden !== !text) d.hint.hidden = !text;
  }
  function paintNotes(tab) {
    const d = tab.data, s = d.state || {};
    // State events also carry unchanged dialogs. Keep the live prompt and its selection.
    const notice = s.notice && s.notice.at !== d.noticeSeen ? s.notice : null;
    if (!s.wait && !s.dialog && !notice && !d.notes.firstChild) { d.notesKey = ''; return; }
    const key = JSON.stringify([control(), s.wait, s.dialog, notice]);
    if (key === d.notesKey) return;
    d.notesKey = key;
    d.notes.textContent = '';
    if (s.wait) {
      const n = el('div', 'sb-note wait');
      n.append(el('span', 'tx', T('모델이 기다립니다: {0}', s.wait.message)));
      if (control()) { const b = button('sm sb-go', T('계속'), T('다 했으면 눌러서 모델에게 알립니다')); b.onclick = async () => { b.disabled = true; const r = await post('continue', { tab: d.sid }); if (r.ok === false) { b.disabled = false; say(r.error, 'err'); } }; n.append(b); }
      d.notes.append(n);
    }
    if (s.dialog) {
      const n = el('div', 'sb-note dlg'), kind = s.dialog.type;
      n.append(el('span', 'tx', (kind === 'beforeunload' ? T('페이지를 떠날까요?') : T('페이지의 질문: {0}', s.dialog.message))));
      if (control()) {
        let inp = null;
        if (kind === 'prompt') { inp = el('input', 'sb-dlgin'); inp.type = 'text'; inp.value = s.dialog.prompt || ''; inp.setAttribute('aria-label', T('답')); n.append(inp); }
        const ok = button('sm sb-go', T('확인')); ok.onclick = () => post('dialog', { tab: d.sid, accept: true, text: inp ? inp.value : undefined });
        n.append(ok);
        if (kind !== 'alert') { const no = button('sm', T('취소')); no.onclick = () => post('dialog', { tab: d.sid, accept: false }); n.append(no); }
      }
      d.notes.append(n);
    }
    if (notice) {
      const n = el('div', 'sb-note info');
      n.append(el('span', 'tx', s.notice.text));
      const x = button('sm sb-x', '×', T('닫기')); x.onclick = () => { d.noticeSeen = s.notice.at; paintNotes(tab); };
      n.append(x);
      d.notes.append(n);
    }
  }

  // ---- buttons and the address ----
  async function nav(tab, op) {
    const d = tab.data;
    if (!d.sid || !control()) return;
    const r = await post('nav', { tab: d.sid, op });
    if (r.ok === false) say(r.error || T('하지 못했습니다'), 'err');
  }
  async function go(tab) {
    const d = tab.data, v = d.url.value.trim();
    if (!v || !control()) return;
    const r = await post('open', d.sid ? { tab: d.sid, url: v } : { url: v, req: d.key, conv: tab.conv || '' });
    if (r.ok === false) { say(r.error || T('열지 못했습니다'), 'err'); return; }
    if (d.closed) { if (!d.sid && r.tab?.id && !st.map.has(r.tab.id) && control()) post('close', { tab: r.tab.id }); return; }
    if (!d.sid && r.tab && r.tab.id) adopt(tab, r.tab);
    if (r.error) say(T('페이지를 불러오지 못했습니다: {0}', r.error), 'err');
    d.url.blur();
    if (tab.visible() && !document.hidden) d.ime.focus({ preventScroll: true });
  }

  // ---- input ----
  function send(tab, ev) {
    const d = tab.data;
    if (!d.sid || !control()) return;
    if (d.moveTimer && !(ev.t === 'm' && ev.e === 'move')) { clearTimeout(d.moveTimer); d.moveTimer = null; d.queue.push(d.lastMove); } // a move waiting to go goes first, in order
    d.queue.push(ev);
    if (!d.busy) flush(tab);
  }
  async function flush(tab) {
    const d = tab.data;
    d.busy = true;
    while (d.queue.length && !d.closed && control()) {
      const events = d.queue.splice(0, 120);
      const r = await post('input', { tab: d.sid, events });
      if (r && r.ok === false) { d.queue.length = 0; if (r.code === 'view-only') refresh(); else if (r.error) say(r.error, 'err'); }
    }
    d.queue.length = 0;
    d.busy = false;
  }
  const mods = ev => (ev.altKey ? 1 : 0) | (ev.ctrlKey ? 2 : 0) | (ev.metaKey ? 4 : 0) | (ev.shiftKey ? 8 : 0);
  const BTN = ['left', 'middle', 'right', 'back', 'forward'];
  // where on the page a point of the picture is (0..1 of the page's width and height); the picture sits at the top left
  function at(tab, ev) {
    const d = tab.data, r = d.img.getBoundingClientRect(), s = d.state || {};
    const nw = d.img.naturalWidth > 1 ? d.img.naturalWidth : s.w || r.width, nh = d.img.naturalHeight > 1 ? d.img.naturalHeight : s.h || r.height;
    const sc = Math.min(r.width / nw, r.height / nh) || 1, w = nw * sc, h = nh * sc;
    const x = (ev.clientX - r.left) / w, y = (ev.clientY - r.top) / h;
    return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000, inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
  }
  function move(tab, p, ev, held) {
    const d = tab.data;
    d.lastMove = { t: 'm', e: 'move', x: p.x, y: p.y, b: held ? BTN[0] : 'none', bs: ev.buttons | 0, m: mods(ev) };
    if (!d.moveTimer) d.moveTimer = setTimeout(() => { d.moveTimer = null; if (d.lastMove) { d.queue.push(d.lastMove); if (!d.busy) flush(tab); } }, held ? 16 : 60);
  }
  function pointer(tab) {
    const d = tab.data, sc = d.screen;
    let touch = null;
    sc.addEventListener('pointerdown', ev => {
      if (!control() || !d.sid) return;
      d.ime.focus({ preventScroll: true });
      const p = at(tab, ev); if (!p.inside) return;
      ev.preventDefault();
      try { sc.setPointerCapture(ev.pointerId); } catch { /* old browser */ }
      if (ev.pointerType === 'touch') { touch = { x: ev.clientX, y: ev.clientY, p, scroll: false }; return; }
      const now = Date.now(), last = d.lastDown;
      const n = last && now - last.t < 450 && Math.abs(last.x - ev.clientX) < 6 && Math.abs(last.y - ev.clientY) < 6 && last.b === ev.button ? Math.min(3, last.n + 1) : 1;
      d.lastDown = { t: now, x: ev.clientX, y: ev.clientY, n, b: ev.button };
      send(tab, { t: 'm', e: 'down', x: p.x, y: p.y, b: BTN[ev.button] || 'left', bs: ev.buttons | 0, n, m: mods(ev) });
    });
    sc.addEventListener('pointermove', ev => {
      if (!control() || !d.sid) return;
      if (touch) { // a finger drags the page like a wheel; a tap clicks
        const dx = ev.clientX - touch.x, dy = ev.clientY - touch.y;
        if (!touch.scroll && Math.hypot(dx, dy) > 8) touch.scroll = true;
        if (touch.scroll) { const p = at(tab, ev); send(tab, { t: 'w', x: p.x, y: p.y, dx: -dx, dy: -dy }); touch.x = ev.clientX; touch.y = ev.clientY; }
        return;
      }
      const p = at(tab, ev); if (!p.inside) return;
      move(tab, p, ev, (ev.buttons & 1) === 1);
    });
    const up = ev => {
      if (!control() || !d.sid) return;
      if (touch) { const t = touch; touch = null; if (!t.scroll && ev.type === 'pointerup') { send(tab, { t: 'm', e: 'down', x: t.p.x, y: t.p.y, b: 'left', bs: 1, n: 1 }); send(tab, { t: 'm', e: 'up', x: t.p.x, y: t.p.y, b: 'left', bs: 0, n: 1 }); } return; }
      if (!d.lastDown) return;
      const p = at(tab, ev);
      send(tab, { t: 'm', e: 'up', x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)), b: BTN[ev.button] || 'left', bs: ev.buttons | 0, n: d.lastDown.n, m: mods(ev) });
    };
    sc.addEventListener('pointerup', up);
    sc.addEventListener('pointercancel', up);
    sc.addEventListener('contextmenu', ev => { if (control()) ev.preventDefault(); });
    sc.addEventListener('wheel', ev => {
      if (!control() || !d.sid) return;
      ev.preventDefault();
      const k = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? sc.clientHeight : 1;
      const w = d.wheel || (d.wheel = { dx: 0, dy: 0 });
      w.dx += ev.deltaX * k; w.dy += ev.deltaY * k; w.p = at(tab, ev); w.m = mods(ev);
      if (!d.wheelTimer) d.wheelTimer = setTimeout(() => { d.wheelTimer = null; const x = d.wheel; d.wheel = null; if (x) send(tab, { t: 'w', x: x.p.x, y: x.p.y, dx: x.dx, dy: x.dy, m: x.m }); }, 30);
    }, { passive: false });
  }
  function keys(tab) {
    const d = tab.data, ime = d.ime;
    const key = (e, ev, text) => send(tab, { t: 'k', e, key: ev.key, code: ev.code, kc: ev.keyCode, text: text || '', m: mods(ev), loc: ev.location, rep: !!ev.repeat });
    const press = (k, code, kc, text) => { send(tab, { t: 'k', e: 'down', key: k, code, kc, text: text || '' }); send(tab, { t: 'k', e: 'up', key: k, code, kc }); };
    ime.addEventListener('keydown', ev => {
      if (!control() || ev.isComposing || ev.keyCode === 229) return; // an IME at work: its text comes when the syllable is done
      const ctl = (ev.ctrlKey || ev.metaKey) && !ev.altKey;
      if (ctl && /^[vV]$/.test(ev.key)) return; // the paste event brings the text
      if (ctl && /^[cCxX]$/.test(ev.key)) { ev.preventDefault(); copy(tab, /x/i.test(ev.key)); return; }
      ev.preventDefault();
      const printable = ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
      key('down', ev, printable ? ev.key : ev.key === 'Enter' ? '\r' : '');
    });
    ime.addEventListener('keyup', ev => {
      if (!control() || ev.isComposing || ev.keyCode === 229) return;
      if ((ev.ctrlKey || ev.metaKey) && /^[vVcCxX]$/.test(ev.key)) return;
      ev.preventDefault();
      key('up', ev);
    });
    ime.addEventListener('compositionstart', () => d.screen.classList.add('composing'));
    ime.addEventListener('compositionend', ev => { d.screen.classList.remove('composing'); if (ev.data && control()) send(tab, { t: 'x', text: ev.data }); ime.value = ''; });
    ime.addEventListener('input', ev => { // keys an IME or a phone keyboard let through (keyCode 229)
      if (ev.isComposing || ev.inputType === 'insertCompositionText' || !control()) return;
      if (ev.inputType === 'insertText' && ev.data) send(tab, { t: 'x', text: ev.data });
      else if (ev.inputType === 'insertLineBreak') press('Enter', 'Enter', 13, '\r');
      else if (ev.inputType === 'deleteContentBackward') press('Backspace', 'Backspace', 8);
      ime.value = '';
    });
    ime.addEventListener('paste', ev => {
      if (!control()) return;
      ev.preventDefault();
      const text = ev.clipboardData ? ev.clipboardData.getData('text/plain') : '';
      if (text) send(tab, { t: 'x', text });
    });
  }
  async function copy(tab, cut) {
    const d = tab.data;
    const r = await post('copy', { tab: d.sid });
    if (!r.ok || !r.text) return;
    const ok = typeof copyText === 'function' ? await copyText(r.text) : false;
    say(ok ? T('복사했습니다') : T('복사하지 못했습니다'), ok ? '' : 'err');
    if (cut && ok) { send(tab, { t: 'k', e: 'down', key: 'Delete', code: 'Delete', kc: 46 }); send(tab, { t: 'k', e: 'up', key: 'Delete', code: 'Delete', kc: 46 }); }
  }

  // ---- events from the server ----
  function listen(es) {
    if (!es || es.__sideBrowser) return;
    es.__sideBrowser = true;
    es.addEventListener('browser.tabs', () => refresh());
    es.addEventListener('browser.state', ev => { let s; try { s = JSON.parse(ev.data); } catch { return; } if (st.info && st.info.available) one(s); });
    es.addEventListener('browser.attention', ev => {
      let a; try { a = JSON.parse(ev.data); } catch { return; }
      const tab = st.map.get(a.id) || null;
      if (!tab) { refresh().then(() => { const t = st.map.get(a.id); if (t) attention(t, a); }); return; }
      attention(tab, a);
    });
    refresh();
  }
  function attention(tab, a) {
    if (a.kind === 'wait') { tab.attention(a.message, { open: true }); return; }
    if (SidePane.isShown() && tab.inView()) { tab.activate(); if (a.message) say(a.message); }
    else tab.attention(a.message); // marked; for a tab of a conversation not on screen the toast also names that conversation
  }
  if (typeof state === 'object' && state && state.es) listen(state.es);
  window.addEventListener('agentchat:events', ev => listen(ev.detail));

  // ---- ⚙ 「옆 패널」: the switch for other devices ----
  function settingRow() {
    const row = byId('spBrowserRow'), box = byId('spRemoteBrowser');
    if (!row || !box) return;
    row.style.display = st.info && st.info.available ? '' : 'none';
    if (SidePane.settingsHead) SidePane.settingsHead();
    box.checked = remoteOk();
    const local = SidePane.isLocal();
    box.disabled = !local;
    box.title = local ? '' : T('이 PC에서 연 창에서만 바꿀 수 있습니다');
    if (!box.dataset.wired) {
      box.dataset.wired = '1';
      box.addEventListener('change', async () => {
        const on = box.checked;
        if (on && typeof askYes === 'function' && !await askYes(T('로그인한 다른 기기에서 이 PC의 브라우저를 조작하고 각 기기의 Chrome 탭을 연결할 수 있게 할까요? 브라우저의 로그인을 그대로 사용합니다. 공유할 탭은 확장에서 직접 선택합니다.'), { ok: T('허용') })) { box.checked = false; return; }
        const r = await fetch('/api/setting', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify({ sidePane: { remoteBrowser: on } }) }).then(x => x.json()).catch(() => ({ error: T('저장하지 못했습니다') }));
        if (r.error) { say(r.error, 'err'); box.checked = !on; return; }
        const s = byId('setSaved'); if (s) { s.textContent = T('저장됨'); setTimeout(() => { if (s.textContent === T('저장됨')) s.textContent = ''; }, 1800); }
        refresh();
      });
    }
  }
  { const p = byId('settingsPanel'); if (p) new MutationObserver(() => { if (p.style.display !== 'none') settingRow(); }).observe(p, { attributes: true, attributeFilter: ['style'] }); }

  window.SideBrowser = { refresh, listen, state: st };
  if (!(typeof state === 'object' && state && state.es)) refresh();
})();
