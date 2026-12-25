'use strict';

const REVIEW_DEFAULT = '방금 {who}가 한 아래 답변을 검토하라. 틀린 점, 빠진 점, 더 나은 방법을 구체적으로 짚고, 맞는 부분은 짧게 확인만 하라. 필요하면 파일을 직접 읽어 확인하되 파일을 고치지는 마라. 한국어로 답하라.';
const REVIEW_DEFAULT_EN = 'Review the answer below that {who} just gave. Point out concretely what is wrong, what is missing and what would be better, and only briefly confirm what is right. Read files yourself to check where needed, but do not change any file. Answer in English.';

function createAutoReview({
  sessions, rootOf, AGENTS, NAME, byLang, CONTEXT_END, lastChoiceFor,
  nextJobId, broadcast, T, later, refresh, attachToConversation, enqueue,
}) {
  const reviewDefault = () => byLang(REVIEW_DEFAULT, REVIEW_DEFAULT_EN); // the review panel shows it too (/api/meta reviewDefault)
  function maybeAutoReview(job) {
    if (!job.ok || job.review || job.debateId || job.kind === 'team' || job.kind === 'schedule' || job.branchOf || !job.sessionId) return;
    const root = rootOf(job.root || job.sessionId);
    const cfg = sessions.review[root];
    if (!cfg || !cfg.mode || cfg.mode === 'off') return;
    // mode = the reviewing model's name (it reviews every answer that is not its own); 'both' = Claude and Codex review each other
    // (an Antigravity answer is left alone in that mode: it is neither of the two)
    let reviewer = cfg.mode;
    if (reviewer === 'both') {
      if (job.agent === 'claude') reviewer = 'codex';
      else if (job.agent === 'codex') reviewer = 'claude';
      else return;
    } else if (!AGENTS.includes(reviewer) || reviewer === job.agent) {
      return;
    }
    const answer = String(job.text_out || '').trim();
    if (!answer) return;
    const tpl = String(sessions.settings.reviewPrompt || reviewDefault()).replace(/\{who\}/g, NAME[job.agent]);
    const text = byLang(`--- ${NAME[job.agent]}의 답변 ---`, `--- ${NAME[job.agent]}'s answer ---`) + `\n${answer.slice(0, 8000)}\n${byLang('--- 끝 ---', '--- End ---')}\n${CONTEXT_END}\n${byLang('[자동 검토]', '[Auto review]')} ${tpl}`;
    const choice = lastChoiceFor(root, reviewer);
    const review = {
      id: nextJobId(), agent: reviewer, text, cwd: job.cwd, mode: cfg.perm === 'safe' ? 'safe' : 'readonly',
      model: (cfg.models && cfg.models[reviewer]) || choice.model,
      effort: (cfg.efforts && cfg.efforts[reviewer]) || choice.effort,
      attachments: [], resumeId: null, fork: false, status: 'new', createdAt: new Date().toISOString(),
      review: true, kind: 'review', reviewOf: job.id,
    };
    broadcast('job.note', { jobId: job.id, note: T`${NAME[reviewer]}의 자동 검토가 잠시 뒤 시작됩니다` });
    later(5000, T('자동 검토가 곧 시작됩니다. 끝난 뒤 다시 시작하세요'), () => {
      try {
        refresh();
        attachToConversation(review, root, false);
        enqueue(review);
      } catch { /* best-effort review */ }
    }, root); // after the hooks have written this answer
  }

  return { reviewDefault, maybeAutoReview };
}

module.exports = { createAutoReview };
