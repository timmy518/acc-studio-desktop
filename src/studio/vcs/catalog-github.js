'use strict';
const { execFileSync } = require('node:child_process');
const { findBin } = require('../ops/studio-bins');

const DEFAULT_GH_LIST = process.env.AGENTCHAT_GH_LIST || 'AI-Agents';
const DEFAULT_GH_TOPIC = process.env.AGENTCHAT_GH_TOPIC || 'agent-managed';

function parseGithubSlug(input) {
  const s = String(input || '').trim();
  if (!s || s.startsWith('-')) return null;
  let m = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(s);
  if (m && !m[1].startsWith('-')) return `${m[1]}/${m[2]}`;
  m = /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(s);
  if (m && !m[1].startsWith('-')) return `${m[1]}/${m[2]}`;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s)) return s.replace(/\.git$/i, '');
  return null;
}

function defaultPrivateRepoName(projectId, name = '') {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const shortId = String(projectId || 'proj').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'proj';
  return base ? `agent-${base}-${shortId}` : `agent-proj-${shortId}`;
}

function ghGraphql(gh, query, vars = {}) {
  const args = ['api', 'graphql', '-f', 'query=' + query];
  for (const [k, v] of Object.entries(vars)) {
    if (Array.isArray(v)) {
      for (const item of v) args.push('-f', `${k}[]=${item}`);
    } else if (typeof v === 'boolean') {
      args.push('-F', `${k}=${v}`);
    } else if (v !== undefined && v !== null) {
      args.push('-f', `${k}=${String(v)}`);
    }
  }
  const raw = execFileSync(gh, args, { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  const parsed = JSON.parse(raw);
  if (parsed.errors && parsed.errors.length) {
    const err = new Error(parsed.errors.map(e => e.message).join('; '));
    err.graphqlErrors = parsed.errors;
    throw err;
  }
  return parsed.data;
}

// Inspect or create the dedicated GitHub Stars List (`AI-Agents`) for agent-worked repos
function ensureGithubList({ listName = DEFAULT_GH_LIST, description = 'ACC Studio 에이전트 작업 전용 레포지토리', create = true } = {}) {
  const gh = findBin('gh');
  if (!gh) return { ok: false, error: 'gh CLI가 설치되어 있지 않습니다.' };
  try {
    const data = ghGraphql(gh, 'query { viewer { login lists(first: 50) { nodes { id name slug isPrivate description items(first: 1) { totalCount } } } } }');
    const login = data.viewer.login;
    const topic = DEFAULT_GH_TOPIC;
    const topicUrl = `https://github.com/${login}?tab=repositories&q=topic:${encodeURIComponent(topic)}`;
    let list = (data.viewer.lists.nodes || []).find(l => l.name.toLowerCase() === String(listName).toLowerCase()) || null;
    let created = false;
    if (!list && create) {
      const mut = 'mutation($name: String!, $desc: String!, $priv: Boolean!) { createUserList(input: { name: $name, description: $desc, isPrivate: $priv }) { list { id name slug isPrivate description } } }';
      try {
        list = ghGraphql(gh, mut, { name: listName, desc: description, priv: true }).createUserList.list;
        created = true;
      } catch (e1) {
        const msg1 = String(e1.stderr || e1.message || '');
        if (/INSUFFICIENT_SCOPES|requires one of the following scopes.*user/i.test(msg1)) {
          return {
            ok: false,
            login,
            topic,
            topicUrl,
            needsScope: 'user',
            fixCommand: 'gh auth refresh -s user',
            error: 'GitHub 전용 리스트(Lists) 생성·추가에는 `user` 토큰 권한이 필요합니다. 터미널에서 `gh auth refresh -s user`를 1회 실행한 뒤 다시 시도하세요. (토픽 자동 부착은 지금 바로 동작합니다.)'
          };
        }
        // Fallback to public list if GitHub restricts private lists on this account
        list = ghGraphql(gh, mut, { name: listName, desc: description, priv: false }).createUserList.list;
        created = true;
      }
    }
    return {
      ok: true,
      login,
      topic,
      topicUrl,
      list,
      created,
      listUrl: list ? `https://github.com/stars/${login}/lists/${list.slug}` : null
    };
  } catch (e) {
    const msg = String(e.stderr || e.message || e);
    const needsUser = /INSUFFICIENT_SCOPES|requires one of the following scopes.*user/i.test(msg);
    return {
      ok: false,
      needsScope: needsUser ? 'user' : undefined,
      fixCommand: needsUser ? 'gh auth refresh -s user' : undefined,
      error: needsUser
        ? 'GitHub 전용 리스트(Lists) 생성·추가에는 `user` 권한이 필요합니다. 터미널에서 `gh auth refresh -s user`를 1회 실행해 주세요.'
        : msg.slice(0, 400)
    };
  }
}

// Automatically tag a GitHub repository with dedicated topic (`agent-managed`) and add to dedicated List (`AI-Agents`)
function tagGithubRepo(manager, repoOrUrl, { listName = DEFAULT_GH_LIST, topic = DEFAULT_GH_TOPIC } = {}) {
  const gh = findBin('gh');
  const slug = parseGithubSlug(repoOrUrl);
  if (!gh || !slug) return { ok: false, error: '유효한 GitHub 저장소(owner/repo) 또는 gh CLI가 필요합니다.' };
  const warnings = [];
  let topicAdded = false;
  let listAdded = false;
  let listUrl = null;
  const [owner, name] = slug.split('/');
  const topicUrl = `https://github.com/${owner}?tab=repositories&q=topic:${encodeURIComponent(topic)}`;

  // 1. Attach dedicated topic (`agent-managed`) — works immediately with existing `repo` scope!
  try {
    execFileSync(gh, ['repo', 'edit', slug, '--add-topic', topic], {
      encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe']
    });
    topicAdded = true;
  } catch (e) {
    warnings.push('토픽 부착 실패: ' + String(e.stderr || e.message || e).trim().slice(0, 200));
  }

  // 2. Ensure dedicated User List (`AI-Agents`) exists, star repo, and append to list (preserving existing lists)
  const ensured = manager.ensureGithubList({ listName, create: true });
  if (ensured.ok && ensured.list) {
    listUrl = ensured.listUrl;
    try {
      const repoData = ghGraphql(gh, 'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id viewerHasStarred } viewer { lists(first: 50) { nodes { id items(first: 100) { nodes { ... on Repository { id } } } } } } }', { owner, name });
      const repoId = repoData.repository?.id;
      if (repoId) {
        if (!repoData.repository.viewerHasStarred) {
          ghGraphql(gh, 'mutation($id: ID!) { addStar(input: { starrableId: $id }) { starrable { id } } }', { id: repoId });
        }
        const curIds = (repoData.viewer?.lists?.nodes || [])
          .filter(l => (l.items?.nodes || []).some(it => it && it.id === repoId))
          .map(l => l.id);
        const nextIds = [...new Set([...curIds, ensured.list.id])];
        ghGraphql(gh, 'mutation($itemId: ID!, $listIds: [ID!]!) { updateUserListsForItem(input: { itemId: $itemId, listIds: $listIds }) { lists { id name } } }', { itemId: repoId, listIds: nextIds });
        listAdded = true;
      }
    } catch (e) {
      const msg = String(e.stderr || e.message || e).trim();
      warnings.push(/INSUFFICIENT_SCOPES|user/i.test(msg)
        ? '전용 리스트 추가에는 `gh auth refresh -s user` 1회 권한 승인이 필요합니다.'
        : ('리스트 추가 실패: ' + msg.slice(0, 200)));
    }
  } else if (ensured.error) {
    warnings.push(ensured.error);
  }

  return {
    ok: topicAdded || listAdded,
    repo: slug,
    topic,
    topicAdded,
    topicUrl,
    listName,
    listAdded,
    listUrl,
    ...(ensured.needsScope ? { needsScope: ensured.needsScope, fixCommand: ensured.fixCommand } : {}),
    warnings
  };
}

module.exports = { parseGithubSlug, defaultPrivateRepoName, ensureGithubList, tagGithubRepo, DEFAULT_GH_LIST, DEFAULT_GH_TOPIC };
