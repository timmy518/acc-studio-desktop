'use strict';

const fs = require('fs');
const path = require('path');

function createConversationBatches({
  AGENTS, STATE_DIR, sessions, skey, rootOf, saveSessions, refresh, cache, norm, stripContext,
}) {
  // The page gives such a batch a token. With no conversation selected the batch goes on with the conversation that holds this
  // folder's last session of every model in it; when there is none (or "이어서" is off) the batch starts a conversation of its own:
  // each model starts a new session, the first session to exist becomes the root and the others are linked to it (linkSession).
  const sendBatches = new Map(); // token -> { id, at, conv (undefined until the batch's first request settles it), root }
  function sendBatch(token) {
    for (const [key, batch] of sendBatches) {
      if (Date.now() - batch.at > 6 * 3600 * 1000) sendBatches.delete(key);
    }
    let batch = sendBatches.get(token);
    if (!batch) {
      batch = { id: token, at: Date.now(), conv: undefined, root: null };
      sendBatches.set(token, batch);
    }
    return batch;
  }

  function forgetBatches(members) {
    for (const [token, batch] of sendBatches) {
      if (batch.root && members.has(batch.root)) sendBatches.delete(token);
    }
  }

  function sharedConversationOf(agents, cwd) {
    const list = [...new Set((Array.isArray(agents) ? agents : []).filter(a => AGENTS.includes(a)))];
    if (list.length < 2) return null;
    let root = null;
    for (const agent of list) {
      const entry = sessions.byFolder[skey(agent, cwd)];
      if (!entry || !entry.session_id) return null;
      const current = rootOf(entry.session_id);
      if (root && current !== root) return null;
      root = current;
    }
    return root;
  }

  // Putting one conversation into another (and taking a session back out) is written down, so it can be undone by hand.
  function mergeNote(rec) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.appendFileSync(path.join(STATE_DIR, 'merge-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n');
    } catch { /* the note is a convenience */ }
  }

  function linkConversations(from, into, by) {
    const source = rootOf(from), target = rootOf(into);
    if (!source || !target || source === target) return false;
    sessions.links[source] = target;
    if (!sessions.names[target] && sessions.names[source]) {
      sessions.names[target] = sessions.names[source];
      if (sessions.autoNamed[source]) sessions.autoNamed[target] = sessions.autoNamed[source];
    }
    if (sessions.pins[source] && !sessions.pins[target]) sessions.pins[target] = sessions.pins[source];
    saveSessions();
    mergeNote({ from: source, into: target, by });
    return true;
  }

  // Batches that were left as separate conversations before batches shared one: sessions of different models that this window
  // started with the same request, in the same folder, within two minutes. Hidden conversations and forks are left alone.
  const BATCH_WINDOW_MS = 120000;
  // the heads of requests the window or a model wrote (both languages: records keep the language they were written in)
  const AUTOMATED_HEAD = /^\[(위임|자동 검토|토론 모드|다른 대화의 모델이 보냄|사용자가 다른 대화에서 전달함|사용자 지시 전달|포크|알림|Delegated task|Auto review|Debate \d|Sent by a model of another conversation|Passed on by the user from another conversation|User instruction passed on|Fork\]|Note · )/;
  const sendKey = t => stripContext(String(t || '')).replace(/\n\((위 파일을 읽어 참고하라|Read the files above for reference)\.[^\n]*\)\s*$/, '').replace(/\s+/g, ' ').trim().slice(0, 500);
  function splitSends() {
    refresh();
    const first = new Map();
    for (const entry of cache.entries) {
      if (!entry.session_id || entry.role === 'note') continue;
      const previous = first.get(entry.session_id);
      if (!previous || String(entry.ts) < String(previous.ts)) first.set(entry.session_id, entry);
    }
    const usable = entry => {
      const root = rootOf(entry.session_id);
      if (entry.role !== 'user' || !AGENTS.includes(entry.agent) || !sessions.created[entry.session_id] ||
          sessions.hidden[root] || sessions.forks[root]) return false;
      // A split send is a direct user action. An AI task with identical text
      // is a separate conversation, and a human may quote an assignment header.
      const text = sendKey(entry.summary);
      return text.length >= 8 && (entry.promptSource ? entry.promptSource.kind === 'user' :
        !AUTOMATED_HEAD.test(text) && require('./prompts').legacySource(text) === 'user');
    };
    const requests = [...first.values()].filter(usable).sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const batches = [];
    const used = new Set();
    for (let i = 0; i < requests.length; i++) {
      const head = requests[i];
      if (used.has(head.session_id)) continue;
      const group = [head];
      for (let k = i + 1; k < requests.length; k++) {
        const next = requests[k];
        if (new Date(next.ts) - new Date(head.ts) > BATCH_WINDOW_MS) break;
        if (used.has(next.session_id) || norm(next.cwd) !== norm(head.cwd)
          || sendKey(next.summary) !== sendKey(head.summary) || group.some(entry => entry.agent === next.agent)) continue;
        group.push(next);
      }
      if (group.length < 2) continue;
      for (const entry of group) used.add(entry.session_id);
      const roots = [...new Set(group.map(entry => rootOf(entry.session_id)))];
      if (roots.length < 2) continue; // already one conversation
      batches.push({
        ts: head.ts, cwd: head.cwd || '', text: sendKey(head.summary).slice(0, 80),
        sessions: group.map(entry => ({ agent: entry.agent, session_id: entry.session_id, root: rootOf(entry.session_id) })),
        into: roots[0], from: roots.slice(1),
      });
    }
    return batches;
  }

  return { sendBatch, forgetBatches, sharedConversationOf, mergeNote, linkConversations, splitSends };
}

module.exports = { createConversationBatches };
