'use strict';

// Serialized by chrome.scripting after a toolbar click. This is the only code
// on the Gemini page. No ACC URL, login, selector or transcript is passed in.
function installGeminiTab(name, nonce, workspace = false) {
  const route = () => location.origin === 'https://gemini.google.com' &&
    /^\/(?:u\/\d+\/)?app(?:\/[a-zA-Z0-9_-]+)?\/?$/.test(location.pathname);
  if (window !== top || !route() || globalThis.accGeminiSelection?.nonce !== nonce ||
      globalThis.accGeminiSelection.href !== location.href) return 'invalid';
  const sameUser = globalThis.accGeminiSelection.sameUser;
  if (workspace && !sameUser?.()) return 'login';
  const accountRoute = new URL(location.href).searchParams.get('authuser');
  if (globalThis.accStudioTab) return 'busy';
  globalThis.accStudioTab = true;
  let path = location.pathname, port, task, closed = false;
  const untilAttach = setTimeout(close, 12000);
  const visible = el => !!el && el.isConnected && !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
  const all = (scope, selector) => Array.from(scope.querySelectorAll(selector)).filter(visible);
  const only = els => els.length === 1 ? els[0] : null;
  const clean = value => String(value || '').replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  const composer = 'input-area-v2, input-area, .input-area, .input-area-container, .input-area-container-v2';
  const blocked = () => all(document,
    '[role="dialog"][aria-modal="true"],dialog[open],button[aria-label^="Stop response" i],' +
    'button[aria-label^="Stop generating" i],button[aria-label*="응답 중지"],button[aria-label*="생성 중지"],' +
    'button[aria-label*="回答を停止"],button[aria-label*="生成を停止"],' +
    'button[data-test-id="stop-button"],button.stop-button,.stop-icon').length > 0;
  function signedOut() {
    return all(document, 'a[href*="accounts.google.com/ServiceLogin"],a[aria-label="Sign in" i],' +
      'button[aria-label="Sign in" i],a[aria-label="로그인"],button[aria-label="로그인"],' +
      'a[aria-label="ログイン"],button[aria-label="ログイン"],[data-test-id="sign-in-button"]')
      .some(el => !el.closest('model-response,user-query'));
  }
  if (signedOut()) { close(); return 'login'; }
  function editor() {
    const el = only(all(document, 'rich-textarea .ql-editor[contenteditable="true"],' +
      'rich-textarea [role="textbox"][contenteditable="true"],input-area-v2 textarea,' +
      '.input-area textarea,textarea[data-test-id="prompt-input"]'));
    if (!el || el.closest('model-response,user-query,[aria-disabled="true"],[role="dialog"]') ||
        el.matches(':disabled,[readonly]') || el.querySelector('img,video,[contenteditable="false"]')) return null;
    return el;
  }
  if (!editor() || blocked()) { close(); return 'unavailable'; }
  const value = el => el.tagName === 'TEXTAREA' ? el.value : el.innerText;
  function hasUploads(el) {
    const scope = el.closest('input-area-v2, input-area') || el.closest(composer) || document;
    return !!scope.querySelector('input[type="file"]') && [...scope.querySelectorAll('input[type="file"]')].some(i => i.files.length) ||
      all(scope, 'file-preview,upload-file-chip,attachment-chip,.attachment-chip,.attachment-preview,.file-preview,' +
        '.uploaded-file,.upload-file-chip,.upload-preview,.file-chip,.thumbnail-container,uploaded-file,inline-image,' +
        'img[src^="blob:"],img[src^="data:image/"],[data-test-id*="attachment-chip"],[data-test-id*="file-preview"],' +
        '[data-test-id="upload-preview"],[data-test-id*="file-chip"],[aria-label^="Remove attachment" i],' +
        '[aria-label^="Remove file" i],[aria-label*="첨부파일 삭제"],[aria-label*="파일 삭제"],' +
        '[aria-label*="添付ファイルを削除"],[aria-label*="ファイルを削除"]').length > 0;
  }
  function sendButton(el) {
    const candidates = all(document,
      'button.send-button,button[data-test-id="send-button"],.send-button-container button,' +
      'button[aria-label="Send message" i],button[aria-label="메시지 보내기"],button[aria-label="보내기"],' +
      'button[aria-label="プロンプトを送信"],button[aria-label="メッセージを送信"],button[aria-label="送信"]');
    return only(candidates.filter(b => !b.matches(':disabled,[aria-disabled="true"]') &&
      !b.closest('model-response,user-query,[role="dialog"]') &&
      !/stop|cancel|microphone|중지|취소|마이크|停止|キャンセル|マイク/i.test(b.getAttribute('aria-label') || '') &&
      (!b.closest('input-area-v2') || b.closest('input-area-v2').contains(el))));
  }
  function valid() {
    if (workspace && !sameUser?.() || !route() || new URL(location.href).searchParams.get('authuser') !== accountRoute || signedOut()) return false;
    if (location.pathname === path) return true;
    // A blank chat gets one conversation ID on its first send. Never follow
    // the user to a different conversation, account or new blank chat.
    if (task?.clicked && /\/app\/?$/.test(path) && location.pathname.startsWith(path.replace(/\/$/, '') + '/') &&
        !/\/app\/?$/.test(location.pathname)) {
      path = location.pathname;
      return true;
    }
    return false;
  }
  function moved() { if (!valid()) close(); }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(untilAttach);
    if (task) clearInterval(task.timer);
    task = null;
    delete globalThis.accStudioTab;
    chrome.runtime.onConnect.removeListener(join);
    navigation.removeEventListener('currententrychange', moved);
    removeEventListener('pagehide', close);
    port?.disconnect();
  }
  function finish(code, answer) {
    const id = task.id;
    clearInterval(task.timer);
    task = null;
    port.postMessage(answer ? { type: 'answer', id, answer, path:location.pathname } : { type: 'failed', id, code });
  }
  const queries = () => all(document, 'user-query,[data-test-id="user-query"]').filter(
    q => !q.parentElement?.closest('user-query,[data-test-id="user-query"]'));
  const responses = () => all(document, 'model-response,[data-test-id="model-response"]').filter(
    r => !r.parentElement?.closest('model-response,[data-test-id="model-response"]'));
  const after = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  function collect() {
    const t = task;
    if (!t || !t.clicked) return;
    if (!valid()) return close();
    if (Date.now() - t.started > 280000) return finish('expired');
    const newQuestions = queries().filter(q => !t.questions.has(q));
    if (newQuestions.length > 1) return finish('changed');
    const q = newQuestions[0];
    if (!q) return;
    const qText = q.querySelector('.query-text,[data-test-id="query-text"],.user-query-text') || q;
    if (clean(qText.innerText) !== clean(t.prompt)) return;
    const candidates = responses().filter(r => !t.responses.has(r) && after(q, r));
    if (candidates.length > 1) return finish('changed');
    const response = candidates[0];
    if (!response || blocked() || response.matches('[aria-busy="true"],.streaming') ||
        response.querySelector('.result-streaming,.streaming,[aria-busy="true"]')) {
      t.stable = 0;
      return;
    }
    // Some layouts include a second message-content for the thinking panel.
    // Never collect that panel, a code sample or an ambiguous set of replies.
    const outside = 'model-thoughts,thoughts-container,.thoughts-container,.thinking-panel,thinking-panel,' +
      '[data-test-id*="thought"],[data-test-id*="thinking"],code-block,pre,message-actions';
    let body;
    for (const selector of ['message-content .markdown', '[data-test-id="response-content"]',
      '.model-response-text', 'message-content', '.markdown']) {
      const found = all(response, selector).filter(el => !el.closest(outside) && !el.querySelector('model-thoughts,.thoughts-container,.thinking-panel,thinking-panel'));
      if (found.length > 1) return;
      if (found.length === 1) { body = found[0]; break; }
    }
    if (!body) return;
    const answer = body.innerText.trim();
    if (!answer) return;
    if (answer.length > 160000) return finish('long');
    if (answer !== t.last || !t.stable) { t.last = answer; t.stable = Date.now(); return; }
    // A pause in generation alone is insufficient. Wait for the response's
    // own completed actions, outside code blocks, and a stable answer.
    const controls = all(response, 'copy-button button,button[aria-label*="Copy" i],button[aria-label*="복사"],' +
      'button[aria-label*="コピー"],button[data-test-id="copy-button"],button[data-test-id="thumb-up-button"],' +
      'button[aria-label*="Good response" i],button[aria-label*="좋은 답변"],button[aria-label*="高く評価"],' +
      'button[aria-label*="良い回答"],button:has(mat-icon[fonticon="content_copy"]),button:has(mat-icon[fonticon="thumb_up"])');
    if (controls.some(b => !body.contains(b) && !b.closest('code-block,pre') && !b.disabled) &&
        Date.now() - t.stable >= 1800) finish(null, answer);
  }
  async function prepare(t) {
    const el = editor();
    if (!el || blocked()) return finish('unavailable');
    if (clean(value(el)) || hasUploads(el)) return finish('draft');
    el.focus({ preventScroll: true });
    if (document.activeElement !== el || editor() !== el || clean(value(el))) return finish('changed');
    t.el = el;
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, t.prompt);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: t.prompt }));
    } else {
      const range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(el); range.collapse(false);
      selection.removeAllRanges(); selection.addRange(range);
      document.execCommand('insertText', false, t.prompt);
    }
    for (let i = 0; i < 25; i++) {
      await new Promise(r => setTimeout(r, 150));
      if (task !== t || closed) return;
      if (!valid()) return close();
      if (editor() !== el || hasUploads(el) || blocked()) return finish('changed');
      if (clean(value(el)) === clean(t.prompt) && sendButton(el)) {
        t.preview = value(el);
        t.prepared = true;
        port.postMessage({ type: 'prepared', id: t.id });
        return;
      }
    }
    finish('unavailable');
  }
  function send(t) {
    if (!valid() || !t.prepared || t.clicked || editor() !== t.el || blocked() || hasUploads(t.el) ||
        value(t.el) !== t.preview || clean(value(t.el)) !== clean(t.prompt) || Date.now() - t.started > 30000) return finish('changed');
    const button = sendButton(t.el);
    if (!button) return finish('unavailable');
    t.questions = new Set(queries());
    t.responses = new Set(responses());
    if (workspace && /\/app\/?$/.test(path) && (t.questions.size || t.responses.size)) return finish('changed');
    t.clicked = true;
    // One dispatch, even when the page goes offline before acknowledging it.
    button.click();
    if (!closed && task === t) t.timer = setInterval(() => {
      try { collect(); } catch { if (task === t) finish('uncertain'); }
    }, 500);
  }
  function join(p) {
    if (p.name !== name || p.sender?.id !== chrome.runtime.id || port || closed) return;
    port = p;
    clearTimeout(untilAttach);
    chrome.runtime.onConnect.removeListener(join);
    p.onDisconnect.addListener(close);
    p.onMessage.addListener(async msg => {
      if (!valid()) return close();
      try {
        if (msg.type === 'pulse') return collect();
        if (msg.type === 'prepare' && !task && typeof msg.question === 'string' && msg.question.trim() &&
            msg.question.length <= 32000) {
          task = { id: msg.id, prompt: msg.question, started: Date.now() };
          await prepare(task);
        } else if (msg.type === 'send' && task?.id === msg.id && !task.clicked) send(task);
      } catch { if (task?.id === msg.id) finish('uncertain'); }
    });
    p.postMessage({ type: 'attached' });
  }
  chrome.runtime.onConnect.addListener(join);
  navigation.addEventListener('currententrychange', moved);
  addEventListener('pagehide', close);
  return 'ok';
}
