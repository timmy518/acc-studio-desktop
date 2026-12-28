'use strict';

const { selectorFor } = require('./shared-log');

// Run a short Claude call, name a conversation, or summarize its recorded turns.
function createConversationHelpers({
  accounts, helperDir, spawnModel, CLAUDE_BIN, cleanChildEnv, noteLimits, normalizeClaudeLimits, recordUsage, claudeUsage,
  getSessions, getEntries, rootOf, findConversation, refresh, stripContext, byLang, saveSessions, broadcast,
  membersOf, transcriptOf, holdWork, T, AGENTS, NAME,
}) {
  function askHaiku(prompt, timeoutMs, kind, root) {
    return new Promise(resolve => {
      const cwd = helperDir();
      let child;
      const helper = { agent: 'claude', root };
      try {
        accounts?.start(helper);
        child = spawnModel(CLAUDE_BIN, ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'haiku', '--effort', 'low', '--permission-mode', 'manual', '--max-turns', '1',
          '--disallowedTools', 'Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Read', 'Glob', 'Grep', 'Task'],
          { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: cleanChildEnv({ ...helper.accountEnv, AGENTS_HANDOFF_SKIP: '1' }) });
      } catch (e) { helper.releaseAccount?.(); return resolve(null); }
      const startedAt = new Date().toISOString();
      let buf = '', result = null;
      const onLine = line => {
        let o;
        try { o = JSON.parse(line); } catch (e) { return; }
        if (o.type === 'rate_limit_event' && o.rate_limit_info) {
          const id = helper.account?.id;
          if (id) noteLimits('claude', normalizeClaudeLimits(o.rate_limit_info, id), false, id);
          else noteLimits('claude', normalizeClaudeLimits(o.rate_limit_info));
        }
        else if (o.type === 'result') result = o;
      };
      const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } }, timeoutMs || 90000);
      child.stdout.on('data', d => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) onLine(line);
        }
      });
      child.stderr.on('data', () => {});
      child.on('error', () => { helper.releaseAccount?.(); clearTimeout(timer); resolve(null); });
      child.on('close', () => {
        helper.releaseAccount?.();
        clearTimeout(timer);
        if (buf.trim()) onLine(buf.trim());
        if (result) recordUsage({
          ...(helper.account && { account: helper.account }), agent: 'claude', model: 'haiku', effort: 'low', kind: kind || 'helper',
          startedAt, finishedAt: new Date().toISOString(), ok: !result.is_error,
          sessionId: result.session_id || null, cwd,
        }, claudeUsage({ model: 'haiku' }, result));
        resolve(result && !result.is_error && typeof result.result === 'string' ? result.result.trim() : null);
      });
      try { child.stdin.on('error', () => {}); child.stdin.end(prompt); } catch (e) { /* ignore */ }
    });
  }

  const naming = new Set();

  async function maybeAutoName(job) {
    if (!getSessions().settings.autoName || !job.ok || !job.sessionId || job.debateId) return;
    const root = rootOf(job.root || job.sessionId);
    if (getSessions().names[root] || naming.has(root)) return;
    let conv = findConversation(root);
    for (let i = 0; i < 4 && (!conv || conv.count < 2); i++) {
      // The hooks may still be writing this turn.
      await new Promise(r => setTimeout(r, 5000));
      refresh();
      conv = findConversation(root);
    }
    if (!conv || conv.count < 2) return;
    const members = new Set(conv.members);
    const entries = getEntries(), select = selectorFor?.(entries);
    let firstUser, firstAnswer;
    for (const e of select ? select(members) : entries) {
      if (!members.has(e.session_id) || e.role === 'note') continue;
      if (e.role === 'user') firstUser ||= e;
      else firstAnswer ||= e;
      if (firstUser && firstAnswer) break;
    }
    if (!firstUser || !firstAnswer) return;
    naming.add(root);
    try {
      // the title is in the window's language: a Korean noun phrase, or a short English one
      const u = stripContext(String(firstUser.summary)).slice(0, 600), a = String(firstAnswer.summary).slice(0, 600);
      const name = await askHaiku(byLang(`다음 대화에 붙일 제목을 한국어 명사구로 12자 이내로 지어라. 따옴표나 설명 없이 제목만 한 줄로 출력하라.\n\n사용자: ${u}\n답변: ${a}`,
        `Give the conversation below a title: an English noun phrase of at most 6 words. Output only the title, on one line, with no quotes or explanation.\n\nUser: ${u}\nAnswer: ${a}`), 60000, undefined, root);
      const clean = (name || '').split('\n')[0].replace(/^["'「『\[]+|["'」』\]]+$/g, '').trim().slice(0, byLang(30, 60));
      if (clean && !getSessions().names[root] && !getSessions().deleted[root]) {
        getSessions().names[root] = clean;
        getSessions().autoNamed[root] = new Date().toISOString();
        saveSessions();
        broadcast('conv.renamed', { root, name: clean, auto: true });
      }
    } finally { naming.delete(root); }
  }

  async function summarize(root) {
    const conv = findConversation(root);
    const members = membersOf(root);
    if (conv) for (const m of conv.members) members.add(m);
    const tr = transcriptOf(members);
    if (!tr.turns) return { error: T('요약할 기록이 없습니다') };
    const release = holdWork(T('대화 요약을 만드는 중입니다. 끝난 뒤 다시 시작하세요'), root);
    let text;
    try {
      text = await askHaiku(byLang(`다음은 사용자와 AI(${AGENTS.map(a => NAME[a]).join('·')})의 대화 기록이다. 한국어로 5줄 이내로 요약하라. 결정된 것, 만들어진 것, 남은 일을 구분해 적고, 추측은 하지 마라.`, `Below is the record of a conversation between the user and AI (${AGENTS.map(a => NAME[a]).join(', ')}). Summarize it in English in at most 5 lines. Keep what was decided, what was made and what is left apart, and do not guess.`) + `\n\n${tr.text}`, 120000, undefined, root);
    } finally {
      release();
    }
    if (!text) return { error: T('요약을 만들지 못했습니다(Claude 호출 실패)') };
    getSessions().summaries[root] = { ts: new Date().toISOString(), text };
    saveSessions();
    return { ok: true, root, summary: getSessions().summaries[root] };
  }

  return { askHaiku, maybeAutoName, summarize };
}

module.exports = { createConversationHelpers };
