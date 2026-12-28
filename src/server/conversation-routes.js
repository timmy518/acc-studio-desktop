'use strict';

const { T } = require('./i18n');

function createConversationRoutes({
  json, readBody, isLoopback, sessions, saveSessions, broadcast, rootOf, findConversation, skey, defaultCwd,
  AGENTS, asAgent, refreshCodexModels, applySetting, setInstructions, setConvFlags, setConvName,
  deleteConversation, openElsewhere, splitSends, linkConversations, mergeNote,
}) {
  function post(action) {
    return async (req, res) => {
      let body;
      try { body = JSON.parse(await readBody(req) || '{}'); }
      catch { return json(res, 400, { error: 'bad json' }); }
      return action(res, body, req);
    };
  }

  const actions = new Map([
    ['/api/instructions', post(instructions)], ['/api/setting', post(settings)],
    ['/api/open', open], ['/api/flag', post(flags)], ['/api/name', post(rename)],
    ['/api/delete', post(remove)], ['/api/link', post(link)], ['/api/reset', post(reset)],
  ]);

  function match(req, url) {
    if (url.pathname === '/api/split-sends') return batches;
    return req.method === 'POST' ? actions.get(url.pathname) || null : null;
  }

  function instructions(res, b) {
    const r = setInstructions(b);
    return json(res, r.error ? 400 : 200, r);
  }

  async function settings(res, b, req) {
    // Only the host may change remote access to the browser or terminal.
    if (b && b.sidePane && b.sidePane.remoteTerminal !== undefined && !isLoopback(req)) {
      return json(res, 403, { error: T('이 PC에서 연 창에서만 바꿀 수 있습니다') });
    }
    if (b && b.sidePane && typeof b.sidePane === 'object' && 'remoteBrowser' in b.sidePane && !isLoopback(req)) {
      return json(res, 403, { error: T('이 PC에서 연 창에서만 바꿀 수 있습니다') });
    }
    if (b.defaults?.codex) await refreshCodexModels();
    // Check after any asynchronous work so a stale installer or settings page
    // cannot replace a newer choice between reading the setting and saving it.
    if (b.ifParallel !== undefined && b.ifParallel !== (sessions.settings.parallel ?? 3)) {
      return json(res, 409, { error: T('동시 실행 설정이 변경되었습니다. 현재 값을 확인한 뒤 다시 시도하세요.') });
    }
    const r = applySetting(b); if (r.error) return json(res, 400, { error: r.error });
    return json(res, 200, { ok: true, settings: sessions.settings });
  }

  // Check the device before reading a request that opens a local application.
  async function open(req, res) {
    if (!isLoopback(req)) return json(res, 403, { error: T('이 PC의 창에서만 열 수 있습니다') });
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    const sessionId = String(b.sessionId || '');
    if (!/^[0-9a-f][0-9a-f-]{19,63}$/i.test(sessionId)) return json(res, 400, { error: 'session id' }); // a UUID; bounded so it can never overflow a command line
    return json(res, 200, await openElsewhere({
      agent: asAgent(b.agent),
      sessionId,
      cwd: String(b.cwd || ''),
      target: b.target === 'app' ? 'app' : 'terminal'
    })); // a hand-over to the Claude app answers once the app has registered the session
  }

  function flags(res, b) {
    const root = rootOf(String(b.root || ''));
    if (!root) return json(res, 400, { error: 'root required' });
    return json(res, 200, setConvFlags(root, b));
  }

  async function remove(res, b) {
    const id = String(b.root || ''); if (!/^[\w-]{8,80}$/.test(id)) return json(res, 400, { error: 'root required' });
    const r = await deleteConversation(rootOf(id));
    return json(res, r.status || 200, r);
  }

  function rename(res, b) {
    const root = rootOf(String(b.root || ''));
    if (!root) return json(res, 400, { error: 'root required' });
    return json(res, 200, setConvName(root, b.name));
  }

  // A read lists split batches. A POST joins them and notifies the page once.
  function batches(req, res) {
    const list = splitSends();
    if (req.method !== 'POST') return json(res, 200, { batches: list });
    let n = 0;
    for (const x of list) {
      for (const f of x.from) if (linkConversations(f, x.into, 'split-sends')) n++;
    }
    if (n) broadcast('conv.renamed', {});
    return json(res, 200, { ok: true, merged: n, batches: list });
  }

  function link(res, b) {
    const id = String(b.session || ''), into = String(b.into || '');
    if (!/^[\w-]{8,80}$/.test(id) || (into && !/^[\w-]{8,80}$/.test(into))) return json(res, 400, { error: 'session id' });
    if (!into) {
      if (!sessions.links[id]) return json(res, 200, { ok: true, changed: false });
      const was = sessions.links[id];
      delete sessions.links[id];
      saveSessions();
      mergeNote({ from: id, into: null, was, by: 'link' });
      broadcast('conv.renamed', {});
      return json(res, 200, { ok: true, changed: true });
    }
    if (!findConversation(rootOf(id)) || !findConversation(rootOf(into))) return json(res, 404, { error: T('그런 대화가 없습니다') });
    const changed = linkConversations(id, into, 'link');
    if (changed) broadcast('conv.renamed', {});
    return json(res, 200, { ok: true, changed, root: rootOf(into) });
  }

  // A new conversation only clears the selected models’ saved sessions for this folder.
  function reset(res, b) {
    const list = Array.isArray(b.agents) && b.agents.length ? b.agents.filter(a => AGENTS.includes(a)) : [asAgent(b.agent)];
    const cwd = String(b.cwd || defaultCwd());
    let changed = false;
    for (const agent of list) {
      const key = skey(agent, cwd);
      if (!Object.hasOwn(sessions.byFolder, key)) continue;
      delete sessions.byFolder[key];
      changed = true;
    }
    if (changed || saveSessions.pending) saveSessions();
    return json(res, 200, { ok: true });
  }

  return { match };
}

module.exports = { createConversationRoutes };
