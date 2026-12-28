'use strict';

const REDACT_RULES = [
  { tag: 'PRIVATE_KEY', re: /-----BEGIN ((?:(?:ENCRYPTED|RSA|EC|DSA|OPENSSH) )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END \1-----|$)/g },
  { tag: 'AWS_KEY', re: /\bAKIA[0-9A-Z]{16,20}\b/g },
  { tag: 'GITHUB_TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { tag: 'API_KEY', re: /\bsk-(?:ant-api\d\d-|proj-)?[A-Za-z0-9_-]{24,}\b/g },
  { tag: 'GOOGLE_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { tag: 'TOKEN', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b|\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g },
  { tag: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g }
];

const BEARER_RE = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{20,})/gi;
const ENV_SECRET_RE = /((?:^|[\s,{'"\x60])(?:[A-Z0-9_]*?(?:API_KEY|APIKEY|SECRET_KEY|SECRET|PASSWORD|PASSWD|AUTH_TOKEN|ACCESS_TOKEN|PRIVATE_KEY|CLIENT_SECRET|WEBHOOK_SECRET|DATABASE_URL|DB_PASS))['"]?\s*[:=]\s*)(?:"((?:\\.|[^"\\])*)(?:"|$)|'((?:\\.|[^'\\])*)(?:'|$)|([^\s'",}\x60]+))/gi;
const PLACEHOLDER_RE = /^(?:\[REDACTED(?::[A-Z_]+)?\]|<[^>]+>|\*{4,}|\.{3,})$/i;

function redactSecrets(input) {
  let text = String(input || '');
  let count = 0;
  for (const rule of REDACT_RULES) {
    text = text.replace(rule.re, () => { count++; return `[REDACTED:${rule.tag}]`; });
  }
  text = text.replace(BEARER_RE, (full, prefix, val) => {
    if (PLACEHOLDER_RE.test(val)) return full;
    count++;
    return `${prefix}[REDACTED:BEARER]`;
  });
  text = text.replace(ENV_SECRET_RE, (full, prefix, doubleQuoted, singleQuoted, bare) => {
    const value = doubleQuoted ?? singleQuoted ?? bare;
    if (!value || PLACEHOLDER_RE.test(value)) return full;
    count++;
    const quote = doubleQuoted !== undefined ? '"' : singleQuoted !== undefined ? "'" : '';
    return prefix + quote + '[REDACTED:ENV_SECRET]' + quote;
  });
  return { text, count };
}
// The archive keeps what was written as it was (the user's decision, 2026-12-08: the CLIs keep the same text in their own
// session files). redactSecrets stays available for the places that still want it.
const verbatim = s => ({ text: String(s == null ? '' : s), count: 0 });

const AUTO_LABEL_RULES = [
  {
    label: 'constraint',
    re: /(?:절대|금지|하면\s*안|안\s*돼|안\s*됨|건드리지|수정하지\s*마|올리지\s*마|제외해|반드시|필수|유지해야|바꾸면\s*안|must\s+not|never\s+|do\s+not\s+|don't\s+|forbidden|constraint|prohibited)/i
  },
  {
    label: 'decision',
    re: /(?:결정|합의|채택|방식으로|구조로|기준으로|로\s*정하|로\s*가자|선택했|확정|decided|agreed|chosen|architecture\s+decision|we\s+will\s+use)/i
  },
  {
    label: 'bugfix',
    re: /(?:버그|오류|에러|실패|원인|고쳤|수정했|해결했|충돌|회귀|TypeError|AssertionError|EPERM|ENOENT|bug|fix(?:ed)?|root\s+cause|regression)/i
  },
  {
    label: 'requirement',
    re: /(?:요구사항|기능|구현해|만들어|충족|추가해|지원해야|가능하게|requirement|feature|implement|must\s+support)/i
  },
  {
    label: 'todo',
    re: /(?:남은\s*(?:일|과제|단계)|추후|나중에|미완료|TODO|FIXME|해야\s*할|다음\s*단계|follow[- ]?up|remaining)/i
  }
];

const FILE_MENTION_RE = /(?:^|[\s(`'"[\]/\\])([A-Za-z0-9_가-힣.-]+(?:\/[A-Za-z0-9_가-힣.-]+)*\.(?:js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|kt|cs|c|cc|cpp|h|hpp|sql|json|md|html|css|yml|yaml|toml|sh|ps1|cmd|sqlite|db|csv|parquet))\b/g;

function extractFileMentions(text) {
  const out = new Set();
  const s = String(text || '');
  FILE_MENTION_RE.lastIndex = 0;
  let m;
  while ((m = FILE_MENTION_RE.exec(s)) !== null) {
    const f = m[1].replace(/^\.\//, '');
    if (f.length >= 3 && f.length <= 180 && !/^v?\d+\.\d+/.test(f)) out.add(f);
    if (out.size >= 40) break;
  }
  return [...out];
}

function labelLines(text) {
  return String(text || '').split(/\r?\n/).map(line => line.trim()).filter(line => line.length >= 3);
}

function firstMatchingLine(lines, re) {
  for (const line of lines) {
    if (re.test(line)) return line.slice(0, 220);
  }
  return '';
}

// Once a normalized prefix fills the summary, the suffix cannot change it.
// Retry with the full text for long whitespace or Markdown runs.
function summaryPrefix(text, limit, stripMarkdown) {
  const raw = String(text || '');
  const normalize = s => (stripMarkdown ? s.replace(/[#*`]/g, '') : s).replace(/\s+/g, ' ').trim();
  const prefix = normalize(raw.slice(0, 512));
  return (prefix.length >= limit || raw.length <= 512 ? prefix : normalize(raw)).slice(0, limit);
}

function makeSummary(requestText, answerText, changedFiles) {
  const req = summaryPrefix(requestText, 110, false);
  const ans = summaryPrefix(answerText, 120, true);
  const filesPart = changedFiles && changedFiles.length ? ` [수정: ${changedFiles.slice(0, 4).join(', ')}${changedFiles.length > 4 ? ` 외 ${changedFiles.length - 4}` : ''}]` : '';
  return `${req}${filesPart}${ans ? ' → ' + ans : ''}`.slice(0, 280);
}

function extractAutoLabels({ requestText, answerText, toolsText, changedFiles, ok }) {
  const request = labelLines(requestText);
  const answer = labelLines(answerText);
  const labels = new Map();
  for (const rule of AUTO_LABEL_RULES) {
    const line = firstMatchingLine(request, rule.re) || firstMatchingLine(answer, rule.re);
    if (line) labels.set(rule.label, line);
  }
  if (changedFiles && changedFiles.length) {
    labels.set('code_change', `변경 파일 ${changedFiles.length}개: ${changedFiles.slice(0, 8).join(', ')}`);
  }
  if (ok === false) {
    const errLine = firstMatchingLine(toolsText ? labelLines(toolsText) : answer, /error|실패|오류|중단|exception/i) || '실행 실패·중단';
    labels.set('error', errLine);
  }
  return labels;
}

module.exports = { redactSecrets, verbatim, extractFileMentions, extractAutoLabels, makeSummary };
