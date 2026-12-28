/* How full each model's context is in the selected conversation, per company, the way Claude Code's /context puts it:
   「{p}% 사용 ({used} / {window} 토큰)」. GET /api/context-usage?root= gives one entry per company (src/server/context-usage.js).
   The composer's lower row (.cact) shows one small button (#ctxBtn): the percent of the model picked now, the highest of them under
   여러 모델, 「—」 with no value (a new conversation, no session of that model yet). It opens #ctxMenu: a row per company with the
   name, a bar with a tick at the new-session threshold (setting contextResetTokens: at or past it the next turn starts a new session),
   the line above, when it was measured, and 「추정」 where the value or the window is an estimate.
   The page calls ctxUsage.show() from updateSess (a conversation or model picked) and ctxUsage.listen(es) where it opens /api/events. */
(function () {
  'use strict';
  var AG = ['claude', 'codex', 'antigravity'];
  var cu = { root: null, data: null, seq: 0, timer: null };
  function el(id) { return document.getElementById(id); }
  function fmt(n) {
    n = Number(n) || 0;
    if (n < 1000) return String(n);
    if (n < 1e6) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
  }
  function rootNow() { return (state.sel && !state.fresh) ? state.sel.root : null; }
  function picked() { return state.agent === 'both' ? multiList() : [state.agent]; }
  function entryOf(a) { var d = cu.data; if (!d || d.root !== cu.root) return null; for (var i = 0; i < d.models.length; i++) if (d.models[i].agent === a) return d.models[i]; return null; }
  function line(e) { return T('{0}% 사용 ({1} / {2} 토큰)', e.percent, fmt(e.used), fmt(e.window)); }
  function when(ts) { if (!ts) return ''; try { return typeof kst === 'function' ? kst(ts) : new Date(ts).toLocaleString(); } catch (x) { return ''; } }
  function row(a) {
    var e = entryOf(a), reset = (cu.data && cu.data.resetTokens) || 0, name = NAME[a] || a;
    var has = e && e.used != null && e.window;
    var tick = has && reset > 0 && reset < e.window ? '<s style="left:' + (reset / e.window * 100).toFixed(2) + '%" title="' + esc(T('새 세션 기준 {0} 토큰', fmt(reset))) + '"></s>' : '';
    var side = has ? [e.estimated ? T('추정') : '', e.running ? T('진행 중') : '', when(e.at)].filter(Boolean).join(' · ') : '';
    return '<div class="lrow ctxr" data-a="' + a + '"><span><b class="who ' + a + '">' + esc(name) + '</b>' + (e && e.model ? ' <small>' + esc(e.model) + '</small>' : '') + '</span>' +
      '<span class="lv">' + esc(side) + '</span>' +
      '<span class="meter"><i class="' + a + '" style="width:' + (has ? Math.min(100, e.percent) : 0) + '%"></i>' + tick + '</span>' +
      '<span class="is">' + (has ? esc(line(e)) : '—') + '</span></div>';
  }
  var menu, menuHTML;
  function render() {
    var btn = el('ctxBtn'); if (!btn) return;
    var best = null, reset = (cu.data && cu.data.resetTokens) || 0, hot = false;
    picked().forEach(function (a) { var e = entryOf(a); if (e && e.used != null && e.percent != null && (!best || e.percent > best.percent)) best = e; if (e && e.used != null && reset > 0 && e.used >= reset) hot = true; });
    var pct = el('ctxPct'), bar = btn.querySelector('.meter i');
    var label = best ? best.percent + '%' : '—', width = (best ? Math.min(100, best.percent) : 0) + '%';
    if (pct.textContent !== label) pct.textContent = label;
    if (bar.style.width !== width) bar.style.width = width;
    btn.classList.toggle('hot', hot);
    var head = T('컨텍스트 사용률');
    var tip = best ? head + ' · ' + NAME[best.agent] + ' · ' + line(best) + (best.estimated ? ' · ' + T('추정') : '') : head + ' · —';
    if (hot) tip += '\n' + T('새 세션 기준({0} 토큰)을 넘어 다음 턴은 새 세션으로 이어갑니다', fmt(reset));
    if (btn.title !== tip) btn.title = tip;
    if (btn.getAttribute('aria-label') !== tip) btn.setAttribute('aria-label', tip);
    var shown = AG.filter(function (a) { return a !== 'antigravity' || !(state.meta && state.meta.agy === false); });
    var target = el('ctxMenu'), html = '<div class="mh">' + esc(head) + (reset > 0 ? ' <small>' + esc(T('눈금 = 새 세션 기준 {0} 토큰', fmt(reset))) + '</small>' : '') + '</div>' + shown.map(row).join('');
    if (menu !== target || html !== menuHTML) {
      target.innerHTML = html;
      menu = target; menuHTML = html;
    }
  }
  var pending = false;
  function load() {
    clearTimeout(cu.timer); cu.timer = null; pending = false;
    var root = rootNow(), seq = ++cu.seq; cu.root = root;
    if (!root) { cu.data = null; render(); return; }
    fetch('/api/context-usage?root=' + encodeURIComponent(root)).then(function (r) { return r.json(); }).then(function (j) {
      if (seq !== cu.seq || !j || !Array.isArray(j.models)) return;
      cu.data = j; render();
    }).catch(function () { /* the button keeps what it showed */ });
  }
  /* a conversation or a model was picked: ask again only when the conversation changed */
  function show() { if (rootNow() !== cu.root) load(); else render(); }
  function later() {
    pending = true;
    clearTimeout(cu.timer);
    if (!document.hidden) cu.timer = setTimeout(load, 300);
  }
  document.addEventListener('visibilitychange', function () {
    if (!pending) return;
    if (document.hidden) { clearTimeout(cu.timer); cu.timer = null; }
    else load();
  });
  function listen(es) {
    es.addEventListener('ctx.usage', function () { if (rootNow()) later(); });
    es.addEventListener('job.done', function () { if (rootNow()) later(); });
  }
  var b = el('ctxBtn'); if (b) b.addEventListener('click', function () { if (rootNow()) load(); });
  window.ctxUsage = { show: show, load: load, listen: listen, fmt: fmt, state: cu };
})();
