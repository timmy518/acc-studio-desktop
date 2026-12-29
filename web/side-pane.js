'use strict';
/* The side pane: one panel of the right-hand column (#drawer) of web/chat.html, with a row of tabs.
   Like the column's other panels it is shown one at a time (chat.html panelSync); its tabs stay while another panel is open.
   It opens by itself when a file link or a changed file of an answer is clicked, and from 「도구 ▾ → 옆 패널」.
   Every tab belongs to one conversation, and the pane shows the tabs of the conversation on screen: picking another conversation
   hides this one's tabs (they stay open, a terminal goes on running) and brings back that one's, its last picked tab picked; the
   pane itself stays open or closed. The whole view and a new conversation not sent yet share a set of their own (conversation '').
   A tab joins the conversation open() names in opts.conv (a terminal's or a browser tab's own, a kept tab's), else the one on screen.
   The same file opened in two conversations is two tabs; a kind with oneTab (its tab stands for one thing on the server: a terminal,
   a browser tab) has one tab in all, in the conversation it belongs to. A tab of a conversation not on screen that asks for attention
   with open (a terminal or the browser waiting for the user) leaves the screen alone: the tab is marked, a toast names its
   conversation, SidePane.waiting(root) turns true (event sidepane:waiting; chat.html marks that row of the conversation list with
   「❯ 입력 대기」) and picking that conversation opens the pane on the tab.
   Tab kinds are registered; this file brings the 「파일」 kind. Another file can add a kind without changing this one:

     SidePane.register({
       type: 'terminal',                 // the kind's id (one word)
       icon: '❯',                        // shown before the tab's title
       title: args => 'Terminal',        // the tab's first title (tab.setTitle changes it later)
       key: args => args.id,             // tabs with the same key are one tab: open() again focuses it (default: JSON of args)
       localOnly: true,                  // the tab starts marked 「이 PC에서만 조작」 (tab.setLocalOnly changes it)
       oneTab: true,                     // optional: one tab per key in all conversations (the key names a thing on the server)
       mount(host, tab) {},              // build the tab into host (an empty div), once, when the tab is made
       update(host, tab, args) {},       // optional: open() was called again for this tab with new args (default: tab.args = args)
       show(host, tab) {},               // optional: the tab became visible (its panel shown and the tab picked)
       hide(host, tab) {},               // optional: the tab stopped being visible (another tab, another panel, panel closed)
       unmount(host, tab) {},            // optional: the tab is being closed for good
       newTab: { label: '새 터미널', hint: '…', args: () => ({}) },  // optional: an entry under 「새 탭」 of the pane's menu
       persist(tab) { return { args: tab.args, state: { cols: 80 } }; }  // optional: keep the tab over a reload (see below)
     });
     const tab = SidePane.open('terminal', { id: 't1' }, { focus: true, show: true });

   Keeping tabs over a reload (a refresh, or the page reloading itself for a new server version): the open tabs of each conversation
   are kept in this browser (localStorage agentchat.sidePane.tabs: { <conversation root, * for the shared set>: { tabs: [{ type, args,
   state }], active, shown, at } }, the last 30 conversations), each under the conversation it belongs to.
   When a conversation is picked (or the pane is shown) and that conversation has no tab of a keeping kind open (so also right after
   a reload, even when the terminal and browser tabs, which come back from the server by themselves, were opened first), its kept
   tabs are opened again (without focus; the kept picked tab is picked, and the pane shown if it was, the first time in a page) and
   each kind builds its tab as usual: it reads its content again. Only kinds with persist take part:
     persist: true                       keep tab.args as they are
     persist(tab) → { args, state } | null   what to keep (JSON only); args default to tab.args; null = do not keep this tab
   A tab made again this way has tab.restored = the state kept last time (undefined for a new tab), already set when mount runs.
   SidePane.persist() asks for a save after the kind's own kept state changed (opening, closing, picking, showing and hiding save
   by themselves). Kept tabs of a kind not registered yet wait: they are opened when that kind registers, if their conversation
   is the selected one. Event sidepane:restore ({ conv, tabs }) after a conversation's tabs were opened again.

   The tab object that mount and the other hooks get, and open() returns:
     tab.id, tab.type, tab.args, tab.host (the tab's div), tab.data ({} the kind may keep things in)
     tab.conv        the conversation the tab belongs to ('' = the shared set); tab.inView() is true while it is on screen
     tab.bar         a div above the host's content area for notes such as 「보기 전용」 (empty and hidden until used)
     tab.setTitle(text, tooltip)
     tab.setLocalOnly(on, note)   marks the tab 「PC」 and, when this window is not on this PC, shows note (or a default) in tab.bar
     tab.attention(message, { open })  marks the tab until it is looked at; open:true also shows the pane and picks the tab
                                       (for a terminal waiting for input); the message is shown as a toast. For a tab of a
                                       conversation not on screen see above (the conversation is marked, the pane left alone)
     tab.settle()    what the tab waited for is over (input given elsewhere, the terminal ended): its mark and the conversation's go
     tab.activate(), tab.close(), tab.isActive(), tab.visible()
   SidePane: register(kind), open(type, args, opts), show(), hide(), toggle(), isShown(), tabs() (every conversation's), active(),
     close(tabId), persist(), find(type, key), isLocal() (this window was opened on this PC: /api/meta local), parseRef(link text),
     openFile(path, opts), openChange(anchor) (an a[data-diff] of an answer card), waiting(root) (a tab of that conversation waits
     for the user while another conversation is on screen; '' = the shared set).
   Events on window (CustomEvent, detail { tab } unless noted): sidepane:open (a tab made), sidepane:close, sidepane:activate,
     sidepane:attention ({ tab, message }), sidepane:show and sidepane:hide (detail {}), sidepane:waiting ({ convs }: the
     conversations waiting(root) is true for changed).
   CSS (web/side-pane.css): #sidePanel.sp, .sp-grip, .sp-tabs, .sp-tab (aria-selected, .att, .sp-ti .sp-tt .sp-lo .sp-x), .sp-body,
     .sp-host (one per tab, hidden unless picked), .sp-bar, .sp-empty, .conv .spwait (the conversation list's 「입력 대기」);
     body classes sp-on (pane shown) and sp-wide (wide view);
     the width is the body's --sp-w (stored in localStorage agentchat.sidePane.width).
   The page's own helpers are used as they are: T, esc, md, copyText, toast, askYes, sideShow, closeMenus, state. */
(() => {
  const byId = id => document.getElementById(id);
  const pageState = () => (typeof state === 'object' && state ? state : null);
  const say = (msg, kind) => { if (typeof toast === 'function') toast(msg, kind); };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const button = (cls, text, title) => { const b = el('button', cls, text); b.type = 'button'; if (title) b.title = title; return b; };
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } } };
  const W_KEY = 'agentchat.sidePane.width', WIDE_KEY = 'agentchat.sidePane.wide', WRAP_KEY = 'agentchat.sidePane.wrap', TABS_KEY = 'agentchat.sidePane.tabs', TABS_MAX = 30;
  const keptKey = conv => conv || '*'; // the shared set ('') is kept as *
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent('sidepane:' + name, { detail: detail || {} }));
  const kinds = new Map(), tabs = [], closed = [];
  let active = null, seq = 0, built = false, wasShown = false, viewOf = null; // viewOf: the conversation whose tabs the pane shows now

  // ---- paths ----
  const isAbs = p => /^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]/.test(p);
  function joinPath(base, p) {
    p = String(p || ''); base = String(base || '');
    const full = !base || isAbs(p) ? p : base.replace(/[\\/]+$/, '') + '/' + p;
    const win = /^[a-zA-Z]:/.test(full) || full.includes('\\'), unc = /^[\\/]{2}[^\\/]/.test(full);
    const parts = [];
    for (const x of full.split(/[\\/]+/)) { if (x === '.' || (x === '' && parts.length)) continue; if (x === '..' && parts.length > 1 && parts[parts.length - 1] !== '..') parts.pop(); else parts.push(x); }
    return (unc ? (win ? '\\\\' : '//') : '') + parts.join(win ? '\\' : '/');
  }
  const baseName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
  const dirName = p => { const s = String(p || ''), i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i > 0 ? s.slice(0, i) : ''; };
  const pathKey = p => joinPath('', p).replace(/\\/g, '/').toLowerCase();
  // a link target of an answer: a path, maybe with :12, :12-20, #L12 or #L12-L20 after it; web addresses and other schemes are not files
  function parseRef(raw) {
    let s = String(raw || '').trim();
    if (!s || /^(https?|mailto|data|javascript|vbscript|ftp|vscode|about|blob):/i.test(s)) return null;
    if (/^file:/i.test(s)) { s = s.replace(/^file:\/\/(localhost)?/i, ''); if (/^\/[a-zA-Z]:/.test(s)) s = s.slice(1); }
    else if (/^[a-zA-Z][\w+.-]+:(?!\d+(?::\d+)?(?:-\d+)?$)/.test(s) && !/^[a-zA-Z]:[\\/]/.test(s)) return null; /* app.js:3 is a file and a line, not a scheme */
    try { s = decodeURIComponent(s); } catch { /* keep it as written */ }
    let line = 0, end = 0, m;
    if ((m = /#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(s))) { line = +m[1]; end = +(m[2] || 0); s = s.slice(0, m.index); }
    else if ((m = /#[^\\/]*$/.exec(s))) s = s.slice(0, m.index);
    if (!line && (m = /:(\d+)(?::\d+)?(?:-(\d+))?$/.exec(s)) && m.index > 1) { line = +m[1]; end = +(m[2] || 0); s = s.slice(0, m.index); }
    s = s.trim();
    return s ? { path: s, line, end: end >= line ? end : 0 } : null;
  }
  const size = n => n < 1024 ? T('{0} B', n) : n < 1048576 ? T('{0} KB', (n / 1024).toFixed(1)) : T('{0} MB', (n / 1048576).toFixed(1));
  const isLocal = () => { const st = pageState(); return !!(st && st.meta && st.meta.local); };
  const currentConv = () => { const st = pageState(); return (st && st.sel && st.sel.root) || ''; };
  // the conversation a session id belongs to (a card of the whole view names its own session, not the conversation's root)
  const convRoot = id => { if (!id) return ''; const st = pageState(), c = st && Array.isArray(st.convs) ? st.convs.find(x => x.root === id || (x.members || []).includes(id)) : null; return c ? c.root : String(id); };
  // every tab belongs to one conversation ('' = the shared set of the whole view and of a new conversation not sent yet)
  const inView = t => t.conv === currentConv();
  const convName = root => { const st = pageState(), c = st && Array.isArray(st.convs) ? st.convs.find(x => x.root === root) : null; return (c && (c.name || c.title)) || String(root).slice(0, 8); };

  // ---- the panel ----
  const panel = () => byId('sidePanel');
  const isShown = () => { const p = panel(); return !!p && !!p.style.display && p.style.display !== 'none'; };
  let strip = null, body = null, empty = null, wideBtn = null;
  function build() {
    const p = panel();
    if (!p || built) return p;
    built = true;
    p.textContent = '';
    p.setAttribute('data-i18n', 'skip'); // file contents are never translated; the pane's own words go through T
    const grip = el('div', 'sp-grip'); grip.title = T('끌어서 폭을 바꿉니다 · 두 번 누르면 기본 폭');
    const head = el('div', 'ph'), title = el('b', null, T('옆 패널'));
    const mw = el('span', 'menuwrap'), mb = button('sm', T('파일 ▾'), T('이 대화에서 다룬 파일, 닫은 탭, 새 탭'));
    mb.id = 'sidePaneMenuBtn'; mb.dataset.menu = '';
    const menu = el('div', 'menu'); menu.id = 'sidePaneMenu';
    mw.append(mb, menu);
    wideBtn = button('sm', '⤢', T('넓게 보기 · 대화 영역을 덮습니다')); wideBtn.id = 'sidePaneWide';
    const close = button('sm', T('닫기'), T('옆 패널을 닫습니다. 열어 둔 탭은 남습니다')); close.id = 'sidePaneClose';
    head.append(title, mw, wideBtn, close);
    strip = el('div', 'sp-tabs'); strip.setAttribute('role', 'tablist'); strip.setAttribute('aria-label', T('옆 패널 탭'));
    body = el('div', 'sp-body');
    empty = el('div', 'sp-host sp-empty');
    body.append(empty);
    p.append(grip, head, strip, body);
    mb.addEventListener('click', () => fillMenu(menu)); // runs before the page's menu handler opens it
    wideBtn.onclick = () => setWide(!document.body.classList.contains('sp-wide'));
    close.onclick = hide;
    grip.addEventListener('pointerdown', ev => dragStart(ev, grip));
    grip.ondblclick = () => { store.set(W_KEY, null); document.body.style.removeProperty('--sp-w'); };
    strip.addEventListener('wheel', ev => { if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) { strip.scrollLeft += ev.deltaY; ev.preventDefault(); } }, { passive: false });
    new MutationObserver(sync).observe(p, { attributes: true, attributeFilter: ['style'] });
    setWide(store.get(WIDE_KEY) === '1', true);
    return p;
  }
  function sync() {
    const on = isShown();
    document.body.classList.toggle('sp-on', on);
    if (on === wasShown) return;
    wasShown = on;
    if (active) { const k = kinds.get(active.type); try { if (on) { looked(active); k.show && k.show(active.host, active.api); } else if (k.hide) k.hide(active.host, active.api); } catch (e) { console.error(e); } }
    if (on && !active) paintEmpty();
    emit(on ? 'show' : 'hide');
    persist();
  }
  function show() {
    const p = build();
    if (!p) return;
    ensureView();
    if (!isShown()) { restoreConv(currentConv()); p.style.display = 'flex'; }
    if (typeof sideShow === 'function') sideShow(false); // on a narrow screen the conversation list gives way
    sync();
  }
  function hide() {
    const p = panel();
    if (p) { p.style.display = 'none'; if (built) sync(); }
  }
  function setWide(on, quiet) {
    document.body.classList.toggle('sp-wide', !!on);
    if (wideBtn) { wideBtn.textContent = on ? '⤡' : '⤢'; wideBtn.title = on ? T('기본 폭으로 · 대화 영역이 다시 보입니다') : T('넓게 보기 · 대화 영역을 덮습니다'); wideBtn.setAttribute('aria-pressed', String(!!on)); }
    if (!quiet) store.set(WIDE_KEY, on ? '1' : null);
  }
  // the width: the border is dragged; the width is kept in this browser
  function clampW(w) { const vw = innerWidth, max = vw > 1180 ? vw - 300 - 360 : vw - 40; return Math.round(Math.max(320, Math.min(Math.max(320, max), w))); }
  function setWidth(w, save) { w = clampW(w); document.body.style.setProperty('--sp-w', w + 'px'); if (save) store.set(W_KEY, String(w)); return w; }
  function dragStart(ev, grip) {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const drawer = byId('drawer'), right = drawer ? drawer.getBoundingClientRect().right : innerWidth;
    let w = 0;
    try { grip.setPointerCapture(ev.pointerId); } catch { /* old browser */ }
    grip.classList.add('on'); document.body.classList.add('sp-drag');
    const move = e => { w = setWidth(right - e.clientX, false); };
    const up = () => { grip.removeEventListener('pointermove', move); grip.classList.remove('on'); document.body.classList.remove('sp-drag'); if (w) setWidth(w, true); };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  }
  { const w = Number(store.get(W_KEY)); if (w > 0) setWidth(w, false); }
  addEventListener('resize', () => { const w = Number(store.get(W_KEY)); if (w > 0) setWidth(w, false); });

  // ---- tabs ----
  function register(kind) {
    if (!kind || !/^[\w-]+$/.test(String(kind.type || '')) || typeof kind.mount !== 'function') throw Error('SidePane.register: a kind needs type and mount');
    kinds.set(kind.type, kind);
    const conv = currentConv(), wait = pending.get(conv);
    if (wait && wait.some(s => s.type === kind.type)) { pending.set(conv, wait.filter(s => s.type !== kind.type)); reopenKept(conv, wait.filter(s => s.type === kind.type), null); }
    return kind;
  }
  function keyOf(kind, args) { return kind.type + ':' + (kind.key ? String(kind.key(args)) : JSON.stringify(args || {})); }
  function find(type, key) { const k = type + ':' + key, t = tabs.find(x => x.key === k && inView(x)) || tabs.find(x => x.key === k); return t ? t.api : null; } // the one on screen first
  function open(type, args, opts) {
    opts = opts || {};
    const kind = kinds.get(type);
    if (!kind) throw Error('SidePane.open: unknown tab kind ' + type);
    if (kind.enabled && !kind.enabled()) return null;
    if (!build()) return null;
    ensureView();
    args = args || {};
    const key = keyOf(kind, args), conv = typeof opts.conv === 'string' ? convRoot(opts.conv) : currentConv();
    let tab = tabs.find(t => t.key === key && (kind.oneTab || t.conv === conv));
    if (tab) { try { if (kind.update) kind.update(tab.host, tab.api, args); else tab.args = tab.api.args = args; } catch (e) { console.error(e); } }
    else tab = makeTab(kind, key, args, opts, conv);
    if (inView(tab)) {
      if (opts.show !== false) show();
      if (opts.focus !== false || !active) activate(tab);
    } else if (opts.focus) tab.seen = ++seq; // another conversation's tab: picked first when that conversation is on screen
    persist();
    return tab.api;
  }
  function makeTab(kind, key, args, opts, conv) {
    const tab = { id: 'sp' + (++seq), type: kind.type, key, args, conv };
    const b = el('button', 'sp-tab'); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', 'false'); b.id = tab.id + '-tab';
    const ic = el('span', 'sp-ti', kind.icon || ''), tt = el('span', 'sp-tt'), lo = el('span', 'sp-lo', T('PC')), x = el('span', 'sp-x', '×');
    lo.hidden = true; lo.title = T('이 PC에서 연 창에서만 조작할 수 있습니다');
    x.setAttribute('role', 'button'); x.title = T('탭 닫기'); x.setAttribute('aria-label', T('탭 닫기'));
    b.append(ic, tt, lo, x);
    b.addEventListener('click', ev => { if (ev.target === x) { closeTab(tab); return; } activate(tab); });
    b.addEventListener('auxclick', ev => { if (ev.button === 1) { ev.preventDefault(); closeTab(tab); } });
    const host = el('div', 'sp-host'); host.hidden = true; host.id = tab.id; host.setAttribute('role', 'tabpanel'); host.setAttribute('aria-labelledby', b.id);
    const bar = el('div', 'sp-bar'); bar.hidden = true; host.append(bar);
    tab.el = b; tab.host = host;
    const api = tab.api = {
      id: tab.id, type: kind.type, args, host, bar, data: {},
      setTitle(text, tip) { tt.textContent = String(text || ''); b.title = String(tip || text || ''); },
      setLocalOnly(on, note) {
        tab.localOnly = !!on; lo.hidden = !on;
        const remote = on && !isLocal();
        bar.hidden = !remote; bar.textContent = remote ? (note || T('보기 전용 · 조작은 이 PC에서 연 창에서만 할 수 있습니다 (⚙ 설정에서 풀 수 있습니다)')) : '';
      },
      attention(message, o) {
        if (!(tab === active && isShown())) b.classList.add('att');
        if (inView(tab)) {
          if (o && o.open) { show(); activate(tab); }
          if (message) say(message);
        } else { // another conversation's tab: the screen stays; the tab is picked first, and opened, when its conversation is picked
          tab.seen = ++seq;
          if (o && o.open && !tab.wantOpen) { tab.wantOpen = true; marks(); }
          if (message) say(tab.conv ? T('「{0}」 대화의 옆 패널: {1}', convName(tab.conv), message) : T('전체 보기의 옆 패널: {0}', message));
        }
        emit('attention', { tab: api, message: message || '' });
      },
      settle() { b.classList.remove('att'); if (tab.wantOpen) { tab.wantOpen = false; marks(); } },
      activate() { activate(tab); if (inView(tab)) show(); },
      close() { closeTab(tab); },
      isActive() { return tab === active; },
      visible() { return tab === active && isShown(); },
      inView() { return inView(tab); }
    };
    Object.defineProperty(api, 'args', { get: () => tab.args, set: v => { tab.args = v; } });
    Object.defineProperty(api, 'conv', { get: () => tab.conv });
    if (opts && opts.restored !== undefined && opts.restored !== null) api.restored = opts.restored;
    api.setTitle(kind.title ? kind.title(args) : kind.type);
    if (kind.localOnly) api.setLocalOnly(true);
    strip.append(b); body.append(host);
    tabs.push(tab);
    b.hidden = !inView(tab);
    if (!b.hidden) strip.hidden = false;
    else if (tabs.length === 1) strip.hidden = true;
    try { kind.mount(host, api); } catch (e) { console.error(e); host.append(el('div', 'hint', T('이 탭을 그리지 못했습니다: {0}', e.message))); }
    emit('open', { tab: api });
    return tab;
  }
  function activate(tab) {
    if (!tab || !tabs.includes(tab)) return;
    if (!inView(tab)) { tab.seen = ++seq; persist(); return; } // another conversation's tab: the one picked when that conversation is on screen
    // A panel switch can hide us before its style observer runs.
    if (wasShown && !isShown()) sync();
    if (active && active !== tab) {
      active.el.setAttribute('aria-selected', 'false'); active.host.hidden = true;
      const k = kinds.get(active.type); if (k.hide && isShown()) try { k.hide(active.host, active.api); } catch (e) { console.error(e); }
    }
    const was = active; active = tab; tab.seen = ++seq;
    tab.el.setAttribute('aria-selected', 'true'); tab.host.hidden = false; empty.hidden = true;
    if (isShown()) looked(tab);
    tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (was !== tab && isShown()) { const k = kinds.get(tab.type); if (k.show) try { k.show(tab.host, tab.api); } catch (e) { console.error(e); } }
    emit('activate', { tab: tab.api });
    persist();
  }
  function closeTab(tab) {
    const i = tabs.indexOf(tab);
    if (i < 0) return;
    const k = kinds.get(tab.type);
    if (tab === active && k.hide && isShown()) try { k.hide(tab.host, tab.api); } catch (e) { console.error(e); }
    try { k.unmount && k.unmount(tab.host, tab.api); } catch (e) { console.error(e); }
    tabs.splice(i, 1); tab.el.remove(); tab.host.remove();
    closed.unshift({ type: tab.type, args: tab.args, title: tab.el.querySelector('.sp-tt').textContent, key: tab.key, conv: tab.conv });
    closed.splice(20);
    if (tab === active) { active = null; const next = tabs.slice(i).find(inView) || tabs.slice(0, i).reverse().find(inView); if (next) activate(next); else paintEmpty(); }
    if (tab.wantOpen) { tab.wantOpen = false; marks(); }
    paintStrip();
    emit('close', { tab: tab.api });
    persist();
  }
  function reopenClosed(c) { const i = closed.indexOf(c); if (i >= 0) closed.splice(i, 1); open(c.type, c.args); }

  // ---- the conversation on screen: its tabs in the tab row, the others' hidden (they stay open) ----
  function paintStrip() {
    if (!strip) return;
    let any = false;
    for (const t of tabs) { const here = inView(t); if (t.el.hidden === here) t.el.hidden = !here; if (here) any = true; }
    strip.hidden = !any;
  }
  function applyView() {
    const v = currentConv();
    if (!built) { viewOf = v; return; }
    if (viewOf === v) return;
    if (wasShown && !isShown()) sync();
    paintStrip();
    viewOf = v;
    if (active && active.conv !== v) {
      const was = active, k = kinds.get(was.type);
      was.el.setAttribute('aria-selected', 'false'); was.host.hidden = true; active = null;
      if (k.hide && isShown()) try { k.hide(was.host, was.api); } catch (e) { console.error(e); }
    }
    const pick = tabs.filter(inView).sort((a, b) => (b.seen || 0) - (a.seen || 0))[0];
    if (pick) activate(pick);
    else { empty.hidden = false; if (isShown()) paintEmpty(); } // a hidden pane paints its empty screen when it is shown (sync)
  }
  function ensureView() { if (built && viewOf !== currentConv()) applyView(); }
  // a tab looked at: its mark goes, and so does the wait it brought to its conversation's row
  function looked(tab) { tab.el.classList.remove('att'); if (tab.wantOpen) { tab.wantOpen = false; marks(); } }
  // the conversations with a tab that waits for the user while another conversation is on screen (chat.html marks their rows)
  let marked = '';
  function marks() {
    const list = [...new Set(tabs.filter(t => t.wantOpen).map(t => t.conv))].sort(), k = list.join('\n');
    if (k === marked) return;
    marked = k;
    emit('waiting', { convs: list });
  }
  const waiting = root => tabs.some(t => t.wantOpen && t.conv === String(root || ''));

  // ---- keeping the tabs of each conversation over a reload (localStorage TABS_KEY; see the head of this file) ----
  const owners = new Set(), pending = new Map(); // conversations whose kept tabs this page writes; kept tabs of kinds not registered yet
  let persistTimer = 0, restoring = false;
  const keeps = t => { const k = kinds.get(t.type); return !!(k && k.persist); }; // a tab of a kind that takes part in keeping
  function readKept() { try { const j = JSON.parse(store.get(TABS_KEY) || '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } }
  function keptOf(tab) {
    const k = kinds.get(tab.type);
    if (!k || !k.persist) return null;
    let r = null;
    try { r = k.persist === true ? { args: tab.args } : k.persist(tab.api); } catch (e) { console.error(e); }
    if (!r) return null;
    try { return JSON.parse(JSON.stringify({ type: tab.type, args: r.args === undefined ? tab.args : r.args, state: r.state === undefined ? null : r.state })); } catch { return null; }
  }
  function persistNow() {
    clearTimeout(persistTimer); persistTimer = 0;
    if (restoring) return;
    const all = readKept(), cur = currentConv(), now = Date.now();
    for (const t of tabs) if (keeps(t)) owners.add(t.conv); // a terminal or browser tab alone does not make this page forget a conversation's kept tabs
    for (const conv of owners) {
      const list = [], mine = [], key = keptKey(conv);
      for (const t of tabs) if (t.conv === conv) { const s = keptOf(t); if (s) { list.push(s); mine.push(t); } }
      for (const s of pending.get(conv) || []) list.push(s); // kept tabs of a kind that has not registered (yet) stay kept
      if (!list.length) { delete all[key]; continue; }
      const pick = mine.includes(active) ? active : mine.slice().sort((a, b) => (b.seen || 0) - (a.seen || 0))[0];
      all[key] = { tabs: list, active: Math.max(0, mine.indexOf(pick)), shown: conv === cur ? isShown() : !!(all[key] && all[key].shown), at: now };
    }
    for (const n of Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0)).slice(TABS_MAX)) delete all[n];
    store.set(TABS_KEY, Object.keys(all).length ? JSON.stringify(all) : null);
  }
  function persist() { if (!persistTimer && !restoring) persistTimer = setTimeout(persistNow, 150); }
  addEventListener('pagehide', () => { if (persistTimer) persistNow(); });
  // open kept tabs again: list = [{ type, args, state }]; pick = the index in list of the tab to pick, or null to leave the pick alone
  function reopenKept(conv, list, pick, shown) {
    if (!build()) return [];
    const made = [];
    restoring = true;
    try {
      for (const s of list) {
        if (!s || !kinds.has(s.type)) { made.push(null); continue; }
        try { made.push(open(s.type, s.args && typeof s.args === 'object' ? s.args : {}, { show: false, focus: false, restored: s.state, conv })); } catch (e) { console.error(e); made.push(null); }
      }
    } finally { restoring = false; }
    const at = pick == null ? null : made[pick] || made.find(Boolean);
    if (at) { const t = tabs.find(x => x.api === at); if (t) activate(t); }
    if (shown) show();
    persist();
    return made.filter(Boolean);
  }
  let restoredOnce = false; // whether the pane was shown comes back only with the first conversation whose tabs a page brings back
  function restoreConv(conv) {
    if (tabs.some(t => t.conv === conv && keeps(t))) return;
    const kept = readKept()[keptKey(conv)];
    if (!kept || !Array.isArray(kept.tabs) || !kept.tabs.length) return;
    const first = !restoredOnce; restoredOnce = true;
    owners.add(conv);
    const later = kept.tabs.filter(s => s && !kinds.has(s.type));
    if (later.length) pending.set(conv, later);
    const now = kept.tabs.map(s => (s && kinds.has(s.type) ? s : null));
    const made = reopenKept(conv, now, Number(kept.active) || 0, first && !!kept.shown);
    emit('restore', { conv, tabs: made });
  }
  // another conversation picked (chat.html selectConv, also the whole view and a new conversation): its tabs instead of the last
  // one's, its kept ones opened again, and a tab of it that waits for the user opened at once
  addEventListener('agentchat:select', () => {
    try {
      applyView();
      restoreConv(currentConv());
      const want = tabs.find(t => inView(t) && t.wantOpen);
      if (want) { activate(want); show(); }
    } catch (e) { console.error(e); }
  });

  // ---- the files this conversation worked on (the turn records, /api/files) ----
  async function discussedFiles(conv) {
    if (!conv) return [];
    const r = await fetch('/api/files?session=' + encodeURIComponent(conv), { cache: 'no-store' });
    if (!r.ok) throw Error('HTTP ' + r.status);
    const j = await r.json(), seen = new Map();
    for (const rec of (j.records || []).slice().reverse()) for (const f of rec.files || []) {
      if (!f || !f.path) continue;
      const abs = joinPath(rec.cwd || '', f.path), k = pathKey(abs);
      if (!seen.has(k)) seen.set(k, { path: abs, kind: f.kind || '', ts: rec.ts, cwd: rec.cwd || '', sid: rec.session_id || conv });
    }
    return [...seen.values()];
  }
  const openDiscussed = (f, conv) => open('file', { path: f.path, conv, cwd: f.cwd, view: 'diff', diff: { cwd: f.cwd, file: f.path, sid: f.sid } });
  function fileRow(f, conv) {
    const b = button('item sp-frow', null, f.path);
    b.append(el('b', null, baseName(f.path)), el('span', 'is', dirName(f.path) + (f.kind === 'delete' ? ' · ' + T('삭제됨') : '')));
    b.onclick = () => openDiscussed(f, conv);
    return b;
  }
  function paintEmpty() {
    if (!empty || !isShown()) return;
    const none = !active;
    empty.hidden = !none;
    if (!none) return;
    const conv = currentConv(), stamp = ++paintEmpty.n;
    empty.textContent = '';
    empty.append(el('div', 'hint', T('답 안의 파일 링크나 「바뀐 파일」을 누르면 여기에 탭으로 열립니다. 탭은 다른 패널을 열었다 돌아와도 남아 있습니다.')));
    empty.append(el('h3', null, T('이 대화에서 다룬 파일')));
    const list = el('div', 'sp-flist');
    empty.append(list);
    if (!conv) list.append(el('div', 'hint', T('대화를 고르면 그 대화의 턴이 고친 파일이 여기에 나옵니다.')));
    else {
      list.append(el('div', 'hint', T('불러오는 중…')));
      // open() may pick a tab just after showing the pane.
      const stale = () => stamp !== paintEmpty.n || active || !isShown() || currentConv() !== conv;
      Promise.resolve().then(() => stale() ? [] : discussedFiles(conv)).then(files => {
        if (stale()) return;
        list.textContent = '';
        if (!files.length) list.append(el('div', 'hint', T('이 대화의 턴 기록에 파일이 없습니다(이 창에서 보낸 턴만 기록됩니다).')));
        for (const f of files.slice(0, 200)) list.append(fileRow(f, conv));
      }).catch(() => { if (!stale()) { list.textContent = ''; list.append(el('div', 'hint', T('목록을 불러오지 못했습니다.'))); } });
    }
    empty.append(el('h3', null, T('경로로 열기')));
    const row = el('div', 'row act'), inp = el('input'); inp.type = 'text'; inp.className = 'sp-pathin';
    inp.placeholder = T('파일 경로 · 작업 폴더 기준의 상대 경로도 됩니다'); inp.setAttribute('aria-label', T('파일 경로'));
    const go = button('sm', T('열기'));
    const run = () => { const ref = parseRef(inp.value); if (!ref) return; const st = pageState(); open('file', { path: ref.path, line: ref.line, end: ref.end, conv, cwd: (st && st.sel && st.sel.cwd) || '' }); };
    go.onclick = run; inp.onkeydown = ev => { if (ev.key === 'Enter') run(); };
    row.append(inp, go);
    empty.append(row);
  }
  paintEmpty.n = 0;
  function fillMenu(menu) {
    menu.textContent = '';
    const conv = currentConv();
    const item = (text, small, run, title) => { const b = button('mi', null, title); const tx = el('span', 'tx', text); if (small) tx.append(el('small', null, small)); b.append(tx); b.onclick = run; menu.append(b); return b; };
    menu.append(el('div', 'mh', T('이 대화에서 다룬 파일')));
    const wait = el('div', 'mstatus', conv ? T('불러오는 중…') : T('대화를 고르면 나옵니다'));
    menu.append(wait);
    if (conv) discussedFiles(conv).then(files => {
      if (!wait.isConnected) return;
      if (!files.length) { wait.textContent = T('턴 기록에 파일이 없습니다'); return; }
      const frag = document.createDocumentFragment();
      for (const f of files.slice(0, 40)) { const b = button('mi', null, f.path); const tx = el('span', 'tx', baseName(f.path)); tx.append(el('small', null, dirName(f.path))); b.append(tx); b.onclick = () => openDiscussed(f, conv); frag.append(b); }
      wait.replaceWith(frag);
    }).catch(() => { wait.textContent = T('목록을 불러오지 못했습니다.'); });
    const enabled = k => !k?.enabled || k.enabled();
    const news = [...kinds.values()].filter(k => k.newTab && enabled(k));
    if (news.length) { menu.append(el('div', 'sep'), el('div', 'mh', T('새 탭'))); for (const k of news) item(k.newTab.label, k.newTab.hint || '', () => open(k.type, k.newTab.args ? k.newTab.args() : {})); }
    const mine = closed.filter(c => c.conv === conv && enabled(kinds.get(c.type))); // the menu speaks for the tabs on screen: this conversation's
    if (mine.length) { menu.append(el('div', 'sep'), el('div', 'mh', T('닫은 탭 다시 열기'))); for (const c of mine.slice(0, 5)) item(c.title || c.type, '', () => reopenClosed(c)); }
    if (tabs.some(inView)) { menu.append(el('div', 'sep')); item(T('탭 모두 닫기'), '', () => { for (const t of tabs.filter(inView)) closeTab(t); }); }
  }

  // ---- links in answers open files here ----
  document.addEventListener('click', ev => {
    const lk = ev.target.closest && ev.target.closest('.lk');
    if (!lk || ev.defaultPrevented || !kinds.has('file')) return;
    const ref = parseRef(lk.getAttribute('title') || lk.dataset.href || '');
    if (!ref) return;
    ev.preventDefault();
    const host = lk.closest('.sp-host[data-dir]'), st = pageState();
    let conv, cwd;
    if (host) { conv = host.dataset.conv || ''; cwd = host.dataset.dir || ''; } // a link inside a Markdown preview: next to that file
    else { const card = lk.closest('.card'); conv = (card && card.dataset.sid) || currentConv(); cwd = (st && st.sel && st.sel.cwd) || ''; }
    open('file', { path: ref.path, line: ref.line, end: ref.end, conv, cwd });
  });
  { const tb = byId('sidePaneBtn'); if (tb) tb.addEventListener('click', show); }

  // ---------------------------------------------------------------------------------------------------------------
  // The 「파일」 kind: a file's text with line numbers (and light highlighting), a Markdown preview, a picture, or a turn's change.
  const HL_MAX = 256 * 1024, MD_MAX = 512 * 1024, LINE_CAP = 50000, BLOCK = 200;
  const IMG_EXT = /\.(png|jpe?g|gif|webp|svg)$/i, MD_EXT = /\.(md|markdown|mdx)$/i;
  const LANG = { js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', json: 'js', jsonc: 'js', json5: 'js', jsonl: 'js',
    py: 'py', pyw: 'py', ps1: 'ps', psm1: 'ps', psd1: 'ps', sh: 'sh', bash: 'sh', zsh: 'sh', dockerfile: 'sh', css: 'css', scss: 'css', less: 'css',
    html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', xaml: 'html', csproj: 'html', md: 'md', markdown: 'md', mdx: 'md',
    c: 'c', h: 'c', cpp: 'c', cc: 'c', hpp: 'c', cs: 'c', java: 'c', kt: 'c', go: 'c', rs: 'c', swift: 'c', php: 'c',
    yml: 'conf', yaml: 'conf', toml: 'conf', ini: 'conf', cfg: 'conf', conf: 'conf', properties: 'conf', gitignore: 'conf', editorconfig: 'conf' };
  const langOf = name => { const n = String(name || '').toLowerCase(), m = /\.([\w]+)$/.exec(n); return LANG[m ? m[1] : n] || LANG[n.replace(/^\./, '')] || ''; };
  // a tiny highlighter: comments, strings, numbers and keywords only; one regex per language, scanned once
  const NUM = String.raw`\b(?:0[xX][\da-fA-F_]+|0[bBoO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[nLlUuFf]?)\b`;
  const WORD = String.raw`[A-Za-z_$][\w$]*`;
  const DQ = String.raw`"(?:[^"\\\n]|\\.)*"?`, SQ = String.raw`'(?:[^'\\\n]|\\.)*'?`;
  const kw = s => new Set(s.split(' '));
  const SPEC = {
    js: { rules: [['c', String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`], ['s', DQ + '|' + SQ + '|' + String.raw`\x60(?:[^\x60\\]|\\[\s\S])*\x60?`], ['n', NUM], ['w', WORD]],
      kw: kw('break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await of static get set true false null undefined NaN Infinity interface type enum implements private public protected readonly declare namespace abstract as from') },
    py: { rules: [['c', '#[^\\n]*'], ['s', String.raw`"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|` + DQ + '|' + SQ], ['n', NUM], ['w', String.raw`[A-Za-z_]\w*`]],
      kw: kw('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self match case') },
    ps: { rules: [['c', String.raw`<#[\s\S]*?(?:#>|$)|#[^\n]*`], ['s', String.raw`@"[\s\S]*?(?:\n"@|$)|@'[\s\S]*?(?:\n'@|$)|"(?:[^"\x60]|\x60[\s\S])*"?|'(?:[^']|'')*'?`], ['n', NUM], ['w', String.raw`\$?[A-Za-z_]\w*`]],
      kw: kw('begin break catch class continue data define do dynamicparam else elseif end exit filter finally for foreach from function if in param process return switch throw trap try until using var while workflow $true $false $null'), ci: true },
    sh: { rules: [['c', String.raw`(?<!\S)#[^\n]*`], ['s', String.raw`"(?:[^"\\]|\\[\s\S])*"?|'[^']*'?`], ['n', NUM], ['w', String.raw`[A-Za-z_]\w*`]],
      kw: kw('if then else elif fi case esac for select while until do done in function time return exit export local readonly declare set unset shift true false') },
    css: { rules: [['c', String.raw`\/\*[\s\S]*?(?:\*\/|$)`], ['s', DQ + '|' + SQ], ['n', String.raw`#[\da-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|ch|ex|s|ms|deg|turn|fr|pt|dpi)?\b|\B\.\d+`], ['k', String.raw`@[\w-]+|!important`]], kw: kw('') },
    html: { rules: [['c', String.raw`<!--[\s\S]*?(?:-->|$)`], ['k', String.raw`<\/?[A-Za-z][\w:.-]*|\/?>`], ['s', String.raw`"[^"\n]*"(?=[^<>]*>)|'[^'\n]*'(?=[^<>]*>)`], ['n', String.raw`&#?\w+;`]], kw: kw('') },
    md: { rules: [['c', String.raw`<!--[\s\S]*?(?:-->|(?![\s\S]))`], ['s', String.raw`^[ \t]*\x60\x60\x60[\s\S]*?(?:\n[ \t]*\x60\x60\x60[^\n]*|(?![\s\S]))|\x60[^\x60\n]+\x60`], ['k', String.raw`^#{1,6}[ \t][^\n]*`]], kw: kw(''), flags: 'gm' },
    c: { rules: [['c', String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`], ['k', String.raw`(?<![^\n])[ \t]*#[ \t]*\w+`], ['s', DQ + '|' + SQ], ['n', NUM], ['w', String.raw`[A-Za-z_]\w*`]],
      kw: kw('auto break case char const continue default do double else enum extern float for goto if int long return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected new delete this true false null nullptr namespace using template typename virtual override final package import interface extends implements fn let mut pub impl trait use mod match loop func go defer chan select type var map range string bool') },
    conf: { rules: [['c', String.raw`(?<!\S)[#;][^\n]*`], ['k', String.raw`^[ \t]*\[[^\]\n]*\]`], ['s', DQ + '|' + SQ], ['n', NUM], ['w', String.raw`[A-Za-z_]\w*`]], kw: kw('true false null yes no on off'), flags: 'gm' }
  };
  for (const s of Object.values(SPEC)) { s.re = new RegExp(s.rules.map(r => '(' + r[1] + ')').join('|'), s.flags || 'g'); s.cls = s.rules.map(r => r[0]); }
  // lines of HTML for text (\n line ends), or null for a language this does not know
  function highlight(text, lang) {
    const spec = SPEC[lang];
    if (!spec) return null;
    const re = spec.re, out = [];
    let line = '', last = 0, m;
    const put = (cls, s) => {
      const parts = s.split('\n');
      for (let i = 0; i < parts.length; i++) { if (i) { out.push(line); line = ''; } if (parts[i]) line += cls ? '<span class="t-' + cls + '">' + esc(parts[i]) + '</span>' : esc(parts[i]); }
    };
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (!m[0]) { re.lastIndex++; continue; }
      if (m.index > last) put('', text.slice(last, m.index));
      let cls = '';
      for (let g = 1; g < m.length; g++) if (m[g] !== undefined) { cls = spec.cls[g - 1]; break; }
      if (cls === 'w') cls = spec.kw.has(spec.ci ? m[0].toLowerCase() : m[0]) ? 'k' : '';
      put(cls, m[0]);
      last = re.lastIndex;
    }
    if (last < text.length) put('', text.slice(last));
    out.push(line);
    return out;
  }

  let diffLib = null;
  function loadDiffLib() { // the work record's diff view (web/code-diff.js), loaded the first time a change is shown
    if (window.WorkCodeDiff) return Promise.resolve(true);
    if (diffLib) return diffLib;
    const build = document.body?.dataset?.accBuild;
    const query = /^[0-9a-f]{10}$/i.test(build) ? '?acc=' + build : '';
    const href = '/code-diff.css' + query;
    if (!document.querySelector('link[href="' + href + '"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.append(l); }
    diffLib = new Promise(res => { const s = document.createElement('script'); s.src = '/code-diff.js' + query; s.onload = () => res(!!window.WorkCodeDiff); s.onerror = () => { diffLib = null; res(false); }; document.head.append(s); });
    return diffLib;
  }

  function fileTab(host, tab) {
    const st = tab.data;
    st.wrap = store.get(WRAP_KEY) === '1';
    const head = el('div', 'sp-fhead'), where = el('div', 'sp-fpath'), tools = el('div', 'sp-ftools');
    const seg = el('span', 'sp-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', T('보기'));
    const views = { diff: button('', T('변경'), T('이 턴이 바꾼 내용')), source: button('', T('원문'), T('줄 번호가 붙은 원문')), preview: button('', T('미리보기'), T('마크다운을 그려서 봅니다')) };
    for (const [k, b] of Object.entries(views)) { b.dataset.view = k; b.onclick = () => { st.view = k; render(); persist(); }; seg.append(b); }
    if (tab.restored && typeof tab.restored.view === 'string' && views[tab.restored.view]) st.view = tab.restored.view; /* the view it had before a reload */
    const wrapB = button('sm', T('줄 바꿈'), T('긴 줄을 창 폭에서 접습니다')), copyB = button('sm', T('복사'), T('내용 복사')), pathB = button('sm', T('경로 복사'), T('파일 경로 복사')), reB = button('sm', '⟳', T('새로 읽기'));
    reB.setAttribute('aria-label', T('새로 읽기'));
    tools.append(seg, el('span', 'grow'), wrapB, copyB, pathB, reB);
    head.append(where, tools);
    const notes = el('div', 'sp-notes'), view = el('div', 'sp-view');
    host.append(head, notes, view);
    host.dataset.conv = tab.args.conv || '';
    wrapB.onclick = () => { st.wrap = !st.wrap; store.set(WRAP_KEY, st.wrap ? '1' : null); const src = view.querySelector('.sp-src'); if (src) src.classList.toggle('wrap', st.wrap); wrapB.setAttribute('aria-pressed', String(st.wrap)); };
    copyB.onclick = () => { if (!st.data || st.data.kind !== 'text') return; copyText(st.data.text).then(ok => say(ok ? (st.data.truncated ? T('앞부분을 복사했습니다(파일이 커서 전체가 아닙니다)') : T('내용을 복사했습니다')) : T('복사하지 못했습니다'), ok ? '' : 'err')); };
    pathB.onclick = () => { const p = (st.data && st.data.path) || tab.args.path; copyText(p).then(ok => say(ok ? T('경로를 복사했습니다') : T('복사하지 못했습니다'), ok ? '' : 'err')); };
    reB.onclick = () => load(true);

    function paintWhere(p) {
      where.textContent = '';
      const d = dirName(p);
      if (d) where.append(el('span', null, d + (p.includes('\\') ? '\\' : '/')));
      where.append(el('b', null, baseName(p)));
      where.title = p;
    }
    paintWhere(joinPath(tab.args.cwd || '', tab.args.path));

    async function load(again) {
      const a = tab.args, q = new URLSearchParams({ conv: a.conv || '', path: a.path });
      if (a.cwd) q.set('cwd', a.cwd);
      if (st.reveal) q.set('reveal', '1');
      const keep = again ? view.scrollTop : 0, mine = st.loading = {};
      if (!st.data) { view.textContent = ''; view.append(el('div', 'hint', T('불러오는 중…'))); }
      let j = null;
      try { const r = await fetch('/api/file?' + q, { cache: 'no-store' }); j = await r.json().catch(() => null); if (!j) j = { ok: false, error: T('서버에서 답을 받지 못했습니다. (HTTP {0})', r.status) }; }
      catch { j = { ok: false, error: T('서버에 연결하지 못했습니다.') }; }
      if (mine !== st.loading || st.closed) return;
      st.data = j; st.rendered = '';
      if (j.ok) { tab.setTitle(j.name || baseName(a.path), j.path); paintWhere(j.path); host.dataset.dir = dirName(j.path); }
      if (!st.view) st.view = a.view === 'diff' && a.diff ? 'diff' : j.kind === 'text' && MD_EXT.test(j.name || '') && !a.line ? 'preview' : 'source';
      render();
      if (again) { if (st.pendingRender) st.keep = keep; else view.scrollTop = keep; }
    }
    st.load = load;

    function setNotes(list) { notes.textContent = ''; for (const n of list) if (n) notes.append(n instanceof Node ? n : el('div', 'hint', n)); }
    function render() {
      if (st.closed || !st.data) return;
      st.pendingRender = document.hidden || !tab.visible();
      if (st.pendingRender) return;
      const d = st.data || {}, a = tab.args, text = d.ok && d.kind === 'text';
      const can = { diff: !!a.diff, source: true, preview: text && MD_EXT.test(d.name || '') };
      if (!can[st.view]) st.view = 'source';
      views.source.textContent = text || !d.ok ? T('원문') : T('지금 파일');
      for (const [k, b] of Object.entries(views)) { b.hidden = !can[k]; b.setAttribute('aria-pressed', String(st.view === k)); }
      seg.hidden = Object.values(can).filter(Boolean).length < 2;
      const onSource = st.view === 'source' && text;
      wrapB.hidden = !onSource; wrapB.setAttribute('aria-pressed', String(st.wrap));
      copyB.hidden = !text || st.view === 'diff';
      if (st.view === 'diff') return renderDiff();
      if (!d.ok) return renderError(d);
      const info = [];
      if (d.truncated) info.push(T('큰 파일이라 앞부분 {0}만 보여 줍니다(전체 {1}).', size(d.shown), size(d.size)));
      if (text && d.encoding && d.encoding !== 'UTF-8') info.push(T('글자 인코딩: {0}', d.encoding));
      if (d.kind === 'image') return renderImage(d, info);
      if (d.kind === 'binary') {
        setNotes(info); view.textContent = '';
        const ext = (/\.([^.\\/]+)$/.exec(d.name || '') || [])[1];
        view.append(el('div', 'hint sp-pad', T('글자 파일이 아니라 내용을 보여 주지 않습니다. 크기 {0} · 종류 {1}', size(d.size), ext ? ext.toUpperCase() : T('알 수 없음'))));
        return;
      }
      if (st.view === 'preview') {
        if (d.text.length > MD_MAX) { info.push(T('미리보기에는 너무 커서 원문으로 보여 줍니다.')); st.view = 'source'; for (const [k, b] of Object.entries(views)) b.setAttribute('aria-pressed', String(st.view === k)); }
        else {
          setNotes(info); view.textContent = '';
          const box = el('div', 'body sp-md');
          box.innerHTML = md(d.text);
          view.append(box); view.scrollTop = 0; st.rendered = 'preview';
          return;
        }
      }
      renderSource(d, info);
    }
    function renderError(d) {
      setNotes([]); view.textContent = '';
      const box = el('div', 'sp-pad');
      box.append(el('div', 'hint', d.error || T('파일을 열지 못했습니다.')));
      if (d.secret && d.canReveal) {
        const b = button('sm', T('확인하고 열기'));
        b.onclick = async () => {
          if (!await askYes(T('비밀값(.env, 키, 토큰, 비밀번호 등)이 들어 있을 수 있는 파일입니다. 이 창에 내용을 띄울까요?\n{0}', d.path || tab.args.path), { ok: T('열기') })) return;
          st.reveal = true; load();
        };
        box.append(b);
      }
      view.append(box);
    }
    function renderImage(d, info) {
      if (d.tooBig) info.push(T('그림이 너무 커서({0}) 보여 주지 않습니다. 한도 {1}', size(d.size), size(d.limit || 0)));
      else info.push(T('{0} · {1}', d.mime, size(d.size)));
      setNotes(info); view.textContent = '';
      if (d.tooBig || !d.src) return;
      const box = el('div', 'sp-img'), img = new Image();
      img.alt = d.name || ''; img.decoding = 'async'; img.src = d.src;
      img.onerror = () => { box.textContent = ''; box.append(el('div', 'hint', T('그림을 그리지 못했습니다.'))); };
      img.onload = () => { const n = notes.querySelector('.hint'); if (n && img.naturalWidth) n.textContent = T('{0} · {1} · {2}×{3}', d.mime, size(d.size), img.naturalWidth, img.naturalHeight); };
      box.append(img); view.append(box);
    }
    function renderSource(d, info) {
      const text = d.text.replace(/\r\n?/g, '\n');
      let lines = null;
      const lang = langOf(d.name);
      if (lang && text.length <= HL_MAX) lines = highlight(text, lang);
      const plain = !lines;
      if (plain) lines = text.split('\n');
      if (lines.length > 1 && lines[lines.length - 1] === '' && text.endsWith('\n')) lines.pop();
      if (lang && text.length > HL_MAX) info.push(T('파일이 커서 색 구분 없이 보여 줍니다.'));
      const total = lines.length;
      if (total > LINE_CAP) { info.push(T('줄이 많아 앞 {0}줄만 보여 줍니다(전체 {1}줄).', LINE_CAP.toLocaleString(), total.toLocaleString())); lines.length = LINE_CAP; }
      if (plain) lines = lines.map(s => esc(s));
      setNotes(info);
      const parts = [];
      for (let i = 0; i < lines.length; i += BLOCK) {
        const n = Math.min(BLOCK, lines.length - i);
        parts.push('<div class="sp-blk" style="contain-intrinsic-size:auto ' + Math.round(n * 19.5) + 'px">');
        for (let k = i; k < i + n; k++) parts.push('<div class="sp-l"><span class="sp-n">' + (k + 1) + '</span><span class="sp-c">' + lines[k] + '</span></div>');
        parts.push('</div>');
      }
      view.textContent = '';
      const src = el('div', 'sp-src' + (st.wrap ? ' wrap' : '') + (lang && text.length <= HL_MAX ? ' hl-' + lang : ''));
      src.style.setProperty('--sp-gw', (String(lines.length).length + 1) + 'ch');
      const inner = el('div', 'sp-lines');
      inner.innerHTML = parts.join('');
      src.append(inner); view.append(src);
      st.rendered = 'source';
      if (tab.args.line) jump(tab.args.line, tab.args.end); else view.scrollTop = 0;
    }
    // go to a line (and mark it, or the range up to end)
    function jump(line, end) {
      const src = view.querySelector('.sp-src');
      if (!src || !line) return;
      for (const x of src.querySelectorAll('.sp-l.hl')) x.classList.remove('hl');
      const blocks = src.querySelectorAll('.sp-blk');
      const at = n => { const b = blocks[Math.floor((n - 1) / BLOCK)]; return b ? b.children[(n - 1) % BLOCK] : null; };
      const first = at(line);
      if (!first) return;
      for (let n = line; n <= Math.max(line, Math.min(end || line, line + 500)); n++) { const x = at(n); if (x) x.classList.add('hl'); }
      /* by the boxes on screen: a block with content-visibility is the line's offsetParent, so offsetTop would be inside the block */
      const go = () => {
        if (st.closed || !tab.visible() || st.jumped !== line || !first.isConnected) return;
        view.scrollTop = Math.max(0, view.scrollTop + first.getBoundingClientRect().top - view.getBoundingClientRect().top - Math.round(view.clientHeight / 3));
      };
      st.jumped = line;
      go(); requestAnimationFrame(() => { go(); requestAnimationFrame(go); });
    }
    async function renderDiff() {
      const a = tab.args, dd = a.diff || {};
      setNotes([]); view.textContent = '';
      view.append(el('div', 'hint sp-pad', T('변경을 불러오는 중…')));
      const key = JSON.stringify(dd), request = st.diffRequest = {};
      if (!st.diff || st.diffKey !== key) {
        const q = new URLSearchParams();
        if (dd.cwd) q.set('cwd', dd.cwd); if (dd.file) q.set('file', dd.file); if (dd.ver) q.set('version', dd.ver); if (dd.rel) q.set('rel', dd.rel); if (dd.sid) q.set('session', dd.sid);
        try {
          const [r] = await Promise.all([fetch('/api/diff?' + q, { cache: 'no-store' }).then(x => x.json()), loadDiffLib()]);
          if (st.closed || request !== st.diffRequest) return;
          st.diff = r; st.diffKey = key;
        } catch {
          if (st.closed || request !== st.diffRequest) return;
          st.diff = { error: T('변경을 불러오지 못했습니다.') }; st.diffKey = '';
        }
      }
      if (st.view !== 'diff') return;
      if (document.hidden || !tab.visible()) { st.pendingRender = true; return; }
      const j = st.diff;
      view.textContent = '';
      if (j.note || j.file) setNotes([[j.file, j.note].filter(Boolean).join(' · ')]);
      const box = el('div', 'code-diff-card sp-diff');
      if (j.diff) {
        const lines = String(j.diff).split('\n'), at = lines.findIndex(l => l.startsWith('@@'));
        const patch = (at >= 0 ? lines.slice(at) : lines).filter(l => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode)/.test(l)).join('\n');
        if (window.WorkCodeDiff && WorkCodeDiff.paintPatch) WorkCodeDiff.paintPatch(box, patch, false);
        else box.append(el('pre', null, patch));
      } else if (j.newFile) {
        box.append(el('div', 'hint', T('새 파일입니다.')));
        if (j.content) box.append(el('pre', null, j.content));
      } else box.append(el('div', 'hint sp-pad', j.error || T('표시할 변경이 없습니다.')));
      view.append(box);
      if (j.version) { const lk = el('a', 'sm sp-more', T('작업 기록에서 크게 보기 ↗')); lk.href = '/versions#' + encodeURIComponent(j.version); view.append(lk); }
    }
    st.render = render; st.jump = jump;
    st.resume = () => {
      if (st.closed || document.hidden || !tab.visible()) return;
      if (!st.loading) return load();
      if (st.pendingRender) {
        render();
        if (st.keep != null) { view.scrollTop = st.keep; delete st.keep; }
      } else if (tab.args.line && st.rendered === 'source') jump(tab.args.line, tab.args.end);
    };
  }

  register({
    type: 'file', icon: '❐',
    key: a => pathKey(joinPath(a.cwd || '', a.path)),
    title: a => baseName(a.path),
    mount: fileTab,
    // kept over a reload: where the file is, how it was opened and the view it had; a secret file is asked for again
    persist(tab) { const a = tab.args, k = { path: a.path, conv: a.conv || '', cwd: a.cwd || '', line: a.line || 0, end: a.end || 0 }; if (a.view) k.view = a.view; if (a.diff) k.diff = a.diff; return { args: k, state: { view: tab.data.view || '' } }; },
    update(host, tab, args) { // the same file again: a new line to go to, or a turn's change to show
      const st = tab.data, a = tab.args;
      if (args.conv && !a.conv) a.conv = args.conv;
      if (args.diff) { a.diff = args.diff; st.view = 'diff'; st.diff = null; st.diffRequest = null; }
      a.line = args.line || 0; a.end = args.end || 0;
      if (a.line && st.view !== 'source' && (!st.data || st.data.kind === 'text') && !args.diff) st.view = 'source';
      if (!st.data) return;
      if (args.diff || st.rendered !== st.view) st.render();
      else if (a.line) st.jump(a.line, a.end);
    },
    // Wait until restoration has picked its final tab before reading a file.
    show(host, tab) { if (tab.data.resume) queueMicrotask(tab.data.resume); },
    unmount(host, tab) { tab.data.closed = true; }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && active?.type === 'file') {
      const st = active.api.data;
      if (!st.loading || st.pendingRender) st.resume?.();
    }
  });

  // ⚙ 「옆 패널」: the heading shows while at least one of its rows (.sp-set, shown by the tab kinds that are on) is shown
  function settingsHead() {
    const h = document.getElementById('spHead');
    if (h) h.style.display = [...document.querySelectorAll('.sp-set')].some(r => r.style.display !== 'none') ? '' : 'none';
  }
  const SidePane = window.SidePane = {
    register, open, show, hide, find, parseRef, isLocal, persist, settingsHead, waiting,
    refreshMenu() {
      const menu = document.getElementById('sidePaneMenu');
      if (menu?.offsetWidth) fillMenu(menu);
    },
    toggle() { if (isShown()) hide(); else show(); },
    isShown,
    tabs: () => tabs.map(t => t.api),
    active: () => (active ? active.api : null),
    close(id) { const t = tabs.find(x => x.id === id); if (t) closeTab(t); },
    openFile(p, o) { const ref = parseRef(p) || { path: p }; return open('file', Object.assign({ path: ref.path, line: ref.line || 0, end: ref.end || 0, conv: currentConv() }, o || {})); },
    // a changed file of an answer card (a[data-diff] made by chat.html buildChangedFilesBar): its change, then its text
    openChange(a) {
      const d = a.dataset || {};
      if (!d.diff) return false;
      const conv = d.sid || currentConv();
      open('file', { path: d.diff, cwd: d.cwd || '', conv, view: 'diff', diff: { cwd: d.cwd || '', file: d.diff, ver: d.ver || '', rel: d.rel || '', sid: d.sid || '' } });
      return true;
    }
  };
  void SidePane;
})();
