'use strict';
/* Terminal tabs of the side pane (web/side-pane.js), drawn with xterm.js (web/vendor/xterm, loaded the first time a tab opens).
   The server side is src/server/terminals.js; read its head for the routes and events. Two kinds of tab:
     terminal   a shell the user opened (「파일 ▾ → 새 탭 → 새 터미널」) or a command a model runs with its terminal tool.
                Typing, resizing and ending go to the server only from a window opened on this PC, or anywhere when ⚙ 「옆 패널 →
                다른 기기에서 터미널 입력 허용」 is on; elsewhere the tab says it is view only (tab.setLocalOnly).
                When a model asks the user to type (tool op ask_user) the pane opens on that tab with 「입력이 필요합니다」 (a terminal of
                a conversation not on screen marks that conversation in the list instead, see web/side-pane.js).
     termout    「실행 출력」: the live output of a command Codex runs in its turn, read only. It appears quietly in the tab row when the
                pane is open on its conversation, and opens from the command's row in the turn's steps (SideTerminal.openExec).
   Every tab belongs to its terminal's conversation (meta conv): a model's command gets its tab in its own conversation, shown when
   that conversation is on screen.
   The kinds are registered only when the server has a way to start a terminal (/api/terms on).
   chat.html hands its event stream over (window.pageEvents and SideTerminal.listen(es, reconnecting) in connectEvents).
   A tab opened again after the page reloads finds its terminal by id and shows the output the server kept.
   Page helpers used: T, toast, copyText, state, notify, beep. */
(() => {
  if (!window.SidePane) return;
  const SP = window.SidePane;
  const pageState = () => (typeof state === 'object' && state ? state : null);
  const say = (msg, kind) => { if (typeof toast === 'function') toast(msg, kind); };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const button = (cls, text, title) => { const b = el('button', cls, text); b.type = 'button'; if (title) b.title = title; return b; };
  const currentConv = () => { const st = pageState(); return (st && st.sel && st.sel.root) || ''; };
  const currentCwd = () => { const st = pageState(); const f = document.getElementById('folder'); return (st && st.sel && st.sel.cwd) || (f && f.value) || ''; };
  const post = (p, b) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' }, body: JSON.stringify(b || {}) })
    .then(r => r.json().catch(() => ({ ok: false, error: T('서버에서 답을 받지 못했습니다. (HTTP {0})', r.status) })))
    .catch(() => ({ ok: false, error: T('서버에 연결하지 못했습니다.') }));
  const ST = { info: null, terms: new Map(), tabs: new Map(), client: Math.random().toString(36).slice(2, 10), kinds: false, lib: null };

  // ---- xterm.js, the first time a tab needs it ----
  function loadLib() {
    if (window.Terminal && window.FitAddon) return Promise.resolve(true);
    if (ST.lib) return ST.lib;
    const build = document.body?.dataset?.accBuild;
    const query = /^[0-9a-f]{10}$/i.test(build) ? '?acc=' + build : '';
    const href = '/vendor/xterm/xterm.css' + query;
    if (!document.querySelector('link[href="' + href + '"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.append(l); }
    const script = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src + query; s.onload = res; s.onerror = () => rej(Error(src)); document.head.append(s); });
    ST.lib = script('/vendor/xterm/xterm.js').then(() => script('/vendor/xterm/addon-fit.js')).then(() => !!(window.Terminal && window.FitAddon), e => { ST.lib = null; throw e; });
    return ST.lib;
  }
  // ---- colours: the theme's variables (web/chat-ui.css); the ANSI colours are the theme's own, the bright ones a step lighter ----
  function palette() {
    const cs = getComputedStyle(document.documentElement), v = n => cs.getPropertyValue(n).trim();
    const chan = c => { const m = /^#?([0-9a-f]{6})$/i.exec(c); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
    const hex = a => '#' + a.map(x => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');
    const mix = (a, b, t) => { const x = chan(a), y = chan(b); return x && y ? hex(x.map((c, i) => c + (y[i] - c) * t)) : a || b; };
    const bg = v('--bg'), text = v('--text'), bright = v('--bright') || text, acc = v('--accent');
    const base = { black: v('--panel2'), red: v('--danger'), green: acc, yellow: v('--warn'), blue: mix(v('--agy'), v('--codex'), 0.45), magenta: mix(v('--agy'), v('--danger'), 0.35), cyan: v('--codex'), white: text };
    const th = { background: bg, foreground: text, cursor: acc, cursorAccent: bg, selectionBackground: acc, selectionForeground: v('--on-accent') || bg, selectionInactiveBackground: v('--line2') || v('--line'),
      scrollbarSliderBackground: v('--line2') || v('--line'), scrollbarSliderHoverBackground: v('--muted'), scrollbarSliderActiveBackground: acc };
    for (const [k, c] of Object.entries(base)) { th[k] = c; th['bright' + k[0].toUpperCase() + k.slice(1)] = mix(c, bright, 0.3); }
    th.brightBlack = v('--muted'); th.brightWhite = bright;
    return { theme: th, face: v('--font') };
  }

  // ---- one tab ----
  const canType = d => !!(!d.closed && ST.info && ST.info.canInput && d.meta && d.meta.input && d.meta.status === 'running' && !d.gone);
  function statusOf(d) {
    const m = d.meta || {};
    if (d.gone) return { cls: 'end', text: d.goneWhy || T('이 터미널은 끝났습니다') };
    if (!m.id) return { cls: '', text: T('여는 중…') };
    const who = m.kind === 'exec' ? T('Codex가 실행한 명령 · 읽기 전용') : m.by === 'model' ? T('모델이 실행한 명령') : '';
    if (m.status === 'running') return { cls: 'run', text: [T('● 실행 중'), who].filter(Boolean).join(' · ') };
    const code = m.exitCode == null ? '' : T('종료 코드 {0}', m.exitCode);
    return { cls: m.exitCode ? 'fail' : 'end', text: [m.exitCode ? T('✕ 끝남') : T('■ 끝남'), code, m.error, who].filter(Boolean).join(' · ') };
  }
  function paint(tab) {
    const d = tab.data, m = d.meta || {}, s = statusOf(d);
    if (!d.ui) return;
    if (d.ui.stat.textContent !== s.text) d.ui.stat.textContent = s.text;
    if (d.ui.stat.className !== 'st-stat ' + s.cls) d.ui.stat.className = 'st-stat ' + s.cls;
    const cwd = m.cwd || '', tip = m.command ? m.command + '\n' + cwd : cwd;
    if (d.ui.where.textContent !== cwd) d.ui.where.textContent = cwd;
    if (d.ui.where.title !== tip) d.ui.where.title = tip;
    if (d.ui.kill.hidden !== !canType(d)) d.ui.kill.hidden = !canType(d);
    const ask = m.ask && m.status === 'running' && !d.gone ? m.ask : null;
    if (d.ui.ask.hidden !== !ask) d.ui.ask.hidden = !ask;
    if (ask) {
      if (d.ui.askText.textContent !== ask.message) d.ui.askText.textContent = ask.message;
      if (d.ui.done.hidden !== !canType(d)) d.ui.done.hidden = !canType(d);
      const hint = canType(d) ? T('아래 터미널을 눌러 입력하세요. 다 했으면 「입력 끝」을 누릅니다.') : T('이 기기에서는 입력할 수 없습니다. 이 PC에서 연 창에서 입력하세요.');
      if (d.ui.askNote.textContent !== hint) d.ui.askNote.textContent = hint;
    }
    const exec = m.kind === 'exec';
    if (m.id) {
      const title = exec ? T('실행 출력: {0}', m.title) : m.title || T('터미널');
      const tooltip = [m.command || m.title, m.cwd].filter(Boolean).join('\n');
      if (title !== d.title || tooltip !== d.tooltip) {
        tab.setTitle(title, tooltip);
        d.title = title; d.tooltip = tooltip;
      }
    }
    const local = !exec && !(ST.info && ST.info.remoteInput);
    const note = exec ? undefined : T('보기 전용 · 터미널 입력은 이 PC에서 연 창에서만 할 수 있습니다 (⚙ 설정 → 옆 패널에서 풀 수 있습니다)');
    if (d.local !== local || d.note !== note) {
      tab.setLocalOnly(local, note);
      d.local = local; d.note = note;
    }
    if (d.term && d.term.options.disableStdin !== !canType(d)) d.term.options.disableStdin = !canType(d);
  }
  const visible = tab => !tab.data.closed && !document.hidden && tab.visible();
  function fitNow(tab) {
    const d = tab.data;
    if (!visible(tab) || !d.term || !d.fit || !d.ui || !d.ui.screen.offsetParent) return;
    const m = d.meta || {};
    if (canType(d) || m.kind === 'exec' || !m.cols) { try { d.fit.fit(); } catch (e) { /* not laid out */ } }
    else if (d.term.cols !== m.cols || d.term.rows !== m.rows) d.term.resize(m.cols, m.rows); // view only: the size the shell has
    if (canType(d) && (d.term.cols !== m.cols || d.term.rows !== m.rows)) {
      clearTimeout(d.sizeT);
      d.sizeT = setTimeout(() => { if (!visible(tab) || !canType(d)) return; const m = d.meta, c = d.term.cols, r = d.term.rows; if (c === m.cols && r === m.rows) return; m.cols = c; m.rows = r; post('/api/term/resize', { id: m.id, cols: c, rows: r }); }, 200);
    }
  }
  // Keep the exact snapshot and deltas even if the server later evicts the
  // command. Drain large batches and interactive control sequences promptly.
  function output(tab, text) {
    const d = tab.data;
    if (d.failed || d.needSnapshot) return;
    d.pending += text;
    // A slow script download must not turn into an unlimited event buffer.
    if (d.starting && !d.term && d.pending.length > 512 * 1024) {
      d.pending = ''; d.needSnapshot = true; return;
    }
    if (canType(d) && /[\x1b\x9b]/.test(text)) d.interactive = true;
    if (!visible(tab) && d.pending.length < 65536 && !(canType(d) && d.interactive)) return;
    if (!d.term) { startTerminal(tab); return; }
    if (d.pending) { d.term.write(d.pending); d.pending = ''; }
  }
  function apply(tab, ev) {
    const d = tab.data;
    if (ev.seq <= d.have) return;
    const start = ev.seq - ev.data.length;
    if (start > d.have) { resync(tab); return; } // something was missed: read what the server kept
    output(tab, ev.data.slice(d.have - start));
    d.have = ev.seq;
  }
  async function resync(tab) {
    const d = tab.data;
    if (d.closed || d.gone || !d.meta || !d.meta.id) return;
    if (d.loading) { d.reload = true; return; }
    const initial = d.meta;
    d.loading = true; d.queue = [];
    let j = null;
    try { const r = await fetch('/api/term?id=' + encodeURIComponent(d.meta.id), { cache: 'no-store' }); j = await r.json().catch(() => null); if (r.status === 404) j = { gone: true }; } catch (e) { j = null; }
    d.loading = false;
    if (d.closed || d.gone) { d.queue = []; return; }
    const reload = d.reload;
    d.reload = false;
    if (!j) { d.queue = []; if (reload) resync(tab); return; }
    if (j.gone) { d.queue = []; gone(tab, T('서버가 다시 시작되었거나 터미널이 닫혀 이 터미널은 끝났습니다.')); return; }
    // A newer SSE update may have ended this terminal during the snapshot.
    if (d.meta === initial) {
      d.meta = Object.assign({}, d.meta, j); delete d.meta.text; ST.terms.set(j.id, d.meta);
    }
    d.term?.reset(); d.pending = ''; d.needSnapshot = false; d.have = j.seq || 0;
    let text = j.text || '', gap = false;
    for (const ev of d.queue) {
      if (ev.seq <= d.have) continue;
      const start = ev.seq - ev.data.length;
      if (start > d.have) { gap = true; break; }
      text += ev.data.slice(d.have - start);
      d.have = ev.seq;
      if (text.length >= 65536) { output(tab, text); text = ''; }
    }
    if (text) output(tab, text);
    d.queue = [];
    if (gap || reload) resync(tab);
    paint(tab); fitNow(tab);
  }
  function gone(tab, why) { const d = tab.data; d.gone = true; d.goneWhy = why; if (d.meta) d.meta.ask = null; paint(tab); }
  function sendInput(tab, s) {
    const d = tab.data;
    if (!canType(d)) return;
    d.inBuf = (d.inBuf || '') + s;
    if (d.inT) return;
    d.inT = setTimeout(() => {
      d.inT = null; const data = d.inBuf; d.inBuf = '';
      d.chain = (d.chain || Promise.resolve()).then(() => post('/api/term/input', { id: d.meta.id, data })).then(r => { if (r && r.ok === false && r.error) say(r.error, 'err'); });
    }, 8);
  }
  function build(host, tab) {
    const d = tab.data;
    host.classList.add('st-host');
    const head = el('div', 'st-head'), stat = el('span', 'st-stat'), where = el('span', 'st-where'), grow = el('span', 'grow');
    const kill = button('sm', T('■ 끝내기'), T('이 터미널의 프로그램을 끝냅니다'));
    const copy = button('sm', T('복사'), T('고른 글, 없으면 화면의 글을 복사합니다'));
    head.append(stat, where, grow, copy, kill);
    const ask = el('div', 'st-ask'), askHead = el('b', null, T('입력이 필요합니다')), askText = el('span', 'st-ask-msg'), askNote = el('span', 'st-ask-note');
    const done = button('sm go', T('입력 끝'), T('입력을 마쳤다고 모델에게 알립니다'));
    ask.append(askHead, askText, askNote, done); ask.hidden = true;
    const screen = el('div', 'st-screen');
    host.append(head, ask, screen);
    d.ui = { stat, where, kill, copy, ask, askText, askNote, done, screen };
    kill.onclick = async () => { if (!d.meta || !d.meta.id) return; const r = await post('/api/term/kill', { id: d.meta.id }); if (r.ok === false) say(r.error, 'err'); };
    done.onclick = async () => { if (!d.meta || !d.meta.id) return; const r = await post('/api/term/done', { id: d.meta.id }); if (r.ok === false) say(r.error, 'err'); };
    copy.onclick = () => {
      if (!d.term) return;
      let text = d.term.getSelection();
      if (!text) { const b = d.term.buffer.active, lines = []; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (l) lines.push(l.translateToString(true)); } text = lines.join('\n').replace(/\n+$/, ''); }
      copyText(text).then(ok => say(ok ? T('복사했습니다') : T('복사하지 못했습니다'), ok ? '' : 'err'));
    };
    screen.addEventListener('mousedown', () => { if (d.term) setTimeout(() => { if (visible(tab)) d.term.focus(); }, 0); });
    paint(tab);
  }
  function startTerminal(tab) {
    const d = tab.data;
    if (d.closed || d.term || d.starting || d.failed) return;
    d.starting = true;
    const screen = d.ui.screen, focused = document.activeElement;
    loadLib().then(() => {
      if (d.closed) return;
      const p = palette();
      const term = d.term = new window.Terminal({ theme: p.theme, fontFamily: p.face || undefined, fontSize: 13, lineHeight: 1.15, cursorBlink: false, scrollback: 5000, convertEol: false, allowProposedApi: false, disableStdin: !canType(d) });
      const fit = d.fit = new window.FitAddon.FitAddon();
      term.loadAddon(fit);
      term.open(screen);
      term.attachCustomKeyEventHandler(e => {
        if (e.type === 'keydown' && (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'c' || e.key === 'C') && term.hasSelection()) { copyText(term.getSelection()); term.clearSelection(); return false; }
        return true;
      });
      term.onData(s => sendInput(tab, s));
      d.ro = new ResizeObserver(() => {
        if (!visible(tab)) return;
        clearTimeout(d.fitT); d.fitT = setTimeout(() => fitNow(tab), 60);
      });
      if (d.needSnapshot) { d.needSnapshot = false; resync(tab); }
      if (visible(tab)) resume(tab, focused === document.activeElement && (focused === document.body || focused?.id === tab.id + '-tab'));
      else output(tab, '');
    }).catch(() => { if (d.closed) return; d.failed = true; d.pending = ''; screen.textContent = ''; screen.append(el('div', 'hint sp-pad', T('터미널 화면(xterm.js)을 불러오지 못했습니다.'))); });
  }
  function resume(tab, focus = false) {
    if (!visible(tab) || tab.data.failed) return;
    const d = tab.data;
    if (!d.term) return startTerminal(tab);
    d.ro.observe(d.ui.screen);
    fitNow(tab);
    output(tab, '');
    if (focus && canType(d)) d.term.focus();
  }
  function pause(tab) {
    const d = tab.data;
    clearTimeout(d.fitT); clearTimeout(d.sizeT);
    d.ro?.disconnect();
  }
  document.addEventListener('visibilitychange', () => {
    const tab = SP.active();
    if (tab?.type !== 'terminal' && tab?.type !== 'termout') return;
    if (document.hidden) pause(tab);
    else resume(tab);
  });
  async function mountTerminal(host, tab) {
    const d = tab.data; d.have = 0; d.queue = []; d.pending = '';
    const id = tab.args.id || '';
    d.meta = id ? (ST.terms.get(id) || { id }) : null;
    if (id) ST.tabs.set(id, tab);
    build(host, tab);
    if (id) return resync(tab);
    // a new shell, in this conversation's folder
    if (!(ST.info && ST.info.canInput)) { gone(tab, T('새 터미널은 이 PC에서 연 창에서만 열 수 있습니다.')); return; }
    const r = await post('/api/term/open', { conv: currentConv(), cwd: currentCwd(), cols: d.term ? d.term.cols : 100, rows: d.term ? d.term.rows : 30, client: ST.client });
    if (!r || r.ok === false) { gone(tab, (r && r.error) || T('터미널을 열지 못했습니다.')); return; }
    if (d.closed) {
      if (ST.info?.canInput && r.kind === 'shell') post('/api/term/close', { id: r.id });
      return;
    }
    d.meta = r; delete d.meta.text; ST.terms.set(r.id, r); ST.tabs.set(r.id, tab); tab.args.id = r.id;
    paint(tab); fitNow(tab);
    resync(tab);
    if (d.term && visible(tab)) d.term.focus();
  }
  function unmountTerminal(host, tab) {
    const d = tab.data; d.closed = true;
    if (d.meta?.kind === 'shell') clearTimeout(d.inT);
    pause(tab);
    d.queue = []; d.pending = '';
    if (d.term) { try { d.term.dispose(); } catch (e) { /* gone */ } }
    const m = d.meta;
    if (m && m.id) {
      if (ST.tabs.get(m.id) === tab) ST.tabs.delete(m.id);
      // closing the tab of the user's own shell ends it; a model's command goes on (it can be opened again from 「닫은 탭」)
      if (!d.gone && ST.info && ST.info.canInput && m.kind === 'shell') post('/api/term/close', { id: m.id });
    }
  }
  const kindBase = { mount: mountTerminal, unmount: unmountTerminal, oneTab: true, key: a => a.id || 'new-' + Date.now() + Math.random().toString(36).slice(2, 6),
    show(host, tab) { requestAnimationFrame(() => resume(tab, true)); },
    hide(host, tab) { pause(tab); } };
  function register() {
    SP.register(Object.assign({ type: 'terminal', icon: '❯', title: a => (a.id && ST.terms.get(a.id) && ST.terms.get(a.id).title) || T('터미널'), localOnly: true,
      newTab: ST.info && ST.info.canInput ? { label: T('새 터미널'), hint: T('이 대화의 작업 폴더에서 셸을 엽니다'), args: () => ({}) } : undefined }, kindBase));
    SP.register(Object.assign({ type: 'termout', icon: '▤', title: () => T('실행 출력') }, kindBase));
    ST.kinds = true;
  }
  const kindOf = m => (m.kind === 'exec' ? 'termout' : 'terminal');
  function openTab(m, opts) {
    if (!ST.kinds || !m || !m.id) return null;
    ST.terms.set(m.id, Object.assign({}, ST.terms.get(m.id) || {}, m));
    const have = ST.tabs.get(m.id);
    if (have) { if (opts && opts.focus) have.activate(); return have; }
    return SP.open(kindOf(m), { id: m.id }, Object.assign({ show: false, focus: false, conv: m.conv || '' }, opts || {})); // the tab belongs to the terminal's conversation
  }

  // ---- events from the server ----
  function onOpen(m) {
    ST.terms.set(m.id, m);
    if (ST.tabs.get(m.id)) return;
    if (m.kind === 'exec') { if (SP.isShown() && m.conv === currentConv()) openTab(m); return; } // Codex's own command: only into a pane open on its conversation
    if (m.by === 'user' && m.client === ST.client) return;           // this window opened it and has its tab
    openTab(m);                                                       // a tab of its conversation, shown when that conversation is on screen
  }
  function onUpdate(m) {
    ST.terms.set(m.id, Object.assign({}, ST.terms.get(m.id) || {}, m));
    const tab = ST.tabs.get(m.id); if (!tab) return;
    const d = tab.data, before = d.meta || {};
    d.meta = Object.assign({}, before, m);
    if (before.ask && !d.meta.ask) tab.settle(); // the request was answered (here or in another window): its marks go
    paint(tab);
    if (before.cols !== m.cols || before.rows !== m.rows) fitNow(tab);
  }
  function onOut(ev) {
    const tab = ST.tabs.get(ev.id); if (!tab) return;
    const d = tab.data;
    if (d.gone || d.failed) return;
    if (d.loading) { d.queue.push(ev); if (d.queue.length > 2000) d.queue.splice(0, d.queue.length - 2000); return; }
    apply(tab, ev);
  }
  function onAsk(ev) {
    const m = Object.assign({}, ST.terms.get(ev.id) || { id: ev.id, kind: 'run' }, { ask: { message: ev.message, at: new Date().toISOString() } });
    const tab = openTab(m, { show: true, focus: true });
    if (!tab) return;
    tab.data.meta = Object.assign({}, tab.data.meta || {}, m); paint(tab);
    tab.attention(T('입력이 필요합니다: {0}', ev.message), { open: true });
    try {
      if (typeof notify === 'object' && notify && notify.on) {
        if (typeof beep === 'function') beep();
        if (window.Notification && Notification.permission === 'granted' && document.hidden) new Notification(T('입력이 필요합니다'), { body: String(ev.message || '').slice(0, 120), silent: true });
      }
    } catch (e) { /* no notifications here */ }
  }
  function onClose(ev) { const tab = ST.tabs.get(ev.id); ST.terms.delete(ev.id); if (tab) { gone(tab, T('이 터미널은 닫혔습니다.')); tab.settle(); } }

  // ---- what the server has: on/off, who may type, the terminals that live ----
  async function refresh(restore) {
    let j = null;
    try { const r = await fetch('/api/terms', { cache: 'no-store' }); if (r.ok) j = await r.json(); } catch (e) { j = null; }
    if (!j) return null;
    const before = ST.info;
    ST.info = j;
    const row = document.getElementById('spTermRow'), box = document.getElementById('spRemoteTerm');
    if (row) row.style.display = j.on ? '' : 'none';
    if (SP.settingsHead) SP.settingsHead();
    if (box) { box.checked = !!j.remoteInput; box.disabled = !SP.isLocal(); box.title = SP.isLocal() ? '' : T('이 PC에서 연 창에서만 바꿀 수 있습니다'); }
    if (!j.on) return j;
    if (!ST.kinds || !before || before.canInput !== j.canInput) register();
    const ids = new Set((j.terms || []).map(m => m.id));
    for (const m of j.terms || []) {
      ST.terms.set(m.id, Object.assign({}, ST.terms.get(m.id) || {}, m));
      const tab = ST.tabs.get(m.id);
      if (tab) { const was = tab.data.meta || {}; tab.data.meta = Object.assign({}, was, m); if (was.ask && !m.ask) tab.settle(); paint(tab); if (restore === 'resync') resync(tab); }
      else if (restore && m.kind !== 'exec' && m.status === 'running') openTab(m, m.ask ? { show: true, focus: true } : {}); // back after a reload
      if (restore === true && m.ask && m.status === 'running') onAsk({ id: m.id, message: m.ask.message });
    }
    for (const [id, tab] of ST.tabs) if (!ids.has(id) && !tab.data.gone && tab.data.meta && tab.data.meta.id) { gone(tab, T('서버가 다시 시작되었거나 터미널이 닫혀 이 터미널은 끝났습니다.')); tab.settle(); }
    return j;
  }
  function listen(es, reconnecting) {
    if (!es || es.__term) return; es.__term = true;
    const on = (t, fn) => es.addEventListener(t, ev => { if (fn === onOut && !ST.tabs.size) return; try { fn(JSON.parse(ev.data)); } catch (e) { console.error(e); } });
    on('term.open', onOpen); on('term.update', onUpdate); on('term.out', onOut); on('term.ask', onAsk); on('term.close', onClose);
    es.addEventListener('meta.changed', () => { refresh(false); });
    if (reconnecting) refresh('resync');
  }
  // ⚙ 「옆 패널 → 다른 기기에서 터미널 입력 허용」 (same look and wording as the browser row in web/side-browser.js)
  function savedNote() { const s = document.getElementById('setSaved'); if (s) { s.textContent = T('저장됨'); setTimeout(() => { if (s.textContent === T('저장됨')) s.textContent = ''; }, 1800); } }
  { const box = document.getElementById('spRemoteTerm');
    if (box) box.addEventListener('change', async () => {
      const on = box.checked;
      if (on && !await askYes(T('다른 기기(휴대폰 등)에서도 이 PC의 터미널에 입력할 수 있게 할까요? 로그인한 기기라면 어디서든 이 PC에서 명령을 실행할 수 있게 됩니다.'), { ok: T('허용') })) { box.checked = false; return; }
      const r = await post('/api/setting', { sidePane: { remoteTerminal: on } });
      if (r && r.error) { say(r.error, 'err'); box.checked = !on; return; }
      savedNote();
      refresh(false);
    }); }

  // a command of a Codex turn (its step's id is Codex's item id): its output in a 「실행 출력」 tab
  function byItem(item) {
    const key = String(item);
    for (const m of ST.terms.values()) if (m.kind === 'exec' && m.item === key) return m;
    return null;
  }
  function openExec(item) {
    const m = byItem(item);
    if (!m) { say(T('이 명령의 출력이 서버에 남아 있지 않습니다.'), 'err'); return null; }
    return openTab(m, { show: true, focus: true });
  }
  // chat.html stepRow: a Codex command whose output the server keeps gets a button that opens it
  function decorate(row, s) {
    if (!ST.kinds || !s || s.kind !== 'tool' || s.tool !== 'command' || !s.id || !byItem(s.id)) return;
    const b = button('st-open', '▤', T('실행 출력을 옆 패널에서 봅니다'));
    b.setAttribute('aria-label', T('실행 출력'));
    b.onclick = ev => { ev.stopPropagation(); openExec(s.id); };
    row.append(b);
  }
  window.SideTerminal = { listen, refresh, openExec, decorate, has: id => ST.terms.has(id), info: () => ST.info };
  refresh(true).then(() => { if (window.pageEvents) listen(window.pageEvents, false); });
})();
