'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { blockedFolder } = require('./request-trust');
const { T } = require('./i18n');

function createProjectRoutes({
  json, readBody, APP_ROOT, registry, turnCtx, rootOf, conversationList, convProjectOf, scheduleHookMap,
  versions, shouldVersion, takeSnapshot, restoreSnapshot, git, isLoopback, fileView,
}) {
  const blocked = (req, folder) => blockedFolder(folder, isLoopback && !isLoopback(req), fileView, versions?.state);
  const denied = res => json(res, 403, { error: T('잘못된 파일 경로') });

  function match(req, url) {
    switch (url.pathname) {
      case '/api/projects':
      case '/api/conv-project':
      case '/api/project-folder': return projects;
    }
    if (req.method !== 'POST') return null;
    switch (url.pathname) {
      case '/api/snapshot': return snapshot;
      case '/api/restore': return restore;
      case '/api/gitinit': return gitInit;
      default: return null;
    }
  }

  async function snapshot(req, res) {
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    const input = String(b.cwd || '').trim();
    if (input && blocked(req, input)) return denied(res);
    const cwd = input && path.resolve(input);
    if (!cwd || !fs.existsSync(cwd)) return json(res, 400, { error: T('폴더가 없습니다') });
    if (shouldVersion(cwd)) { try { versions.manifest(cwd); } catch (e) { return json(res, 400, { error: e.message }); } }
    return json(res, 200, await takeSnapshot(cwd, { kind: 'manual', text: String(b.label || '수동 스냅샷').slice(0, 120) }));
  }

  async function restore(req, res) {
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    return json(res, 200, await restoreSnapshot(String(b.id || ''), !!b.dry));
  }

  async function gitInit(req, res) {
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    const input = String(b.cwd || '').trim();
    if (input && blocked(req, input)) return denied(res);
    const cwd = input && path.resolve(input);
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return json(res, 400, { error: T('폴더가 없습니다') });
    if (shouldVersion(cwd)) { try { versions.manifest(cwd); } catch (e) { return json(res, 400, { error: e.message }); } }
    if ((await git(['rev-parse', '--is-inside-work-tree'], { cwd })).code === 0) return json(res, 200, { ok: true, already: true });
    if (blocked(req, cwd)) return denied(res);
    const r = await git(['init', '-q'], { cwd });
    return json(res, r.code === 0 ? 200 : 500, r.code === 0 ? { ok: true } : { error: T('git init 실패: {0}', r.err.slice(0, 200)) });
  }

  function listProjects(res) {
    try {
      const memo = new Map();
      const conversations = conversationList(true).map(c => {
        const a = registry.convProject(c.root);
        return {
          root: c.root, name: c.name, cwd: c.cwd, hidden: !!c.hidden,
          project: a ? a.group_id : convProjectOf(null, c.cwd, memo),
          set_by: a ? a.set_by : null,
        };
      });
      const count = {};
      for (const c of conversations) if (c.project) count[c.project] = (count[c.project] || 0) + 1;
      const groups = registry.groups({ virtual: true }).map(g => ({ ...g, convCount: count[g.id] || 0 }));
      return json(res, 200, {
        groups,
        convs: registry.convs(),
        collisions: registry.claudeDirCollisions(),
        conversations,
        roles: require('../projects/project-registry').ROLES
      });
    } catch (e) { return json(res, 500, { error: e.message }); }
  }

  // A virtual group represents a registered folder. Preserve its paths when making it editable.
  function realGroup(req, id) {
    const g = registry.group(String(id || ''));
    if (!g) throw new Error(T('프로젝트가 없습니다: {0}', id));
    if (g.virtual) {
      if (g.paths.some(p => blocked(req, p.path))) return null;
      registry.upsertGroup({ id: g.id, name: g.name, meta: { lazy: 1 } });
      for (const p of g.paths) registry.addPath(g.id, p.path, p.role || 'main', p.registered_project || null);
    }
    return registry.group(g.id);
  }

  function assignConversation(res, b) {
    const root = b.root ? rootOf(String(b.root)) : ''; if (!root) return json(res, 400, { error: T('대화가 없습니다') });
    const group = b.group ? String(b.group) : null;
    const row = registry.setConvProject(root, group, 'user');
    if (group && turnCtx) {
      try { turnCtx.setProjectForConversation(root, group, { overwrite: true }); }
      catch { /* records keep their old value */ }
    }
    scheduleHookMap();
    return json(res, 200, { ok: true, conv: row });
  }

  function createFolder(req, res, b) {
    const g = registry.group(String(b.group || ''));
    if (!g) return json(res, 400, { error: T('프로젝트가 없습니다: {0}', b.group) });
    let name = String(b.name || '').trim();
    if (!name || name === '.' || name === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(name)) return json(res, 400, { error: T('폴더 이름에 쓸 수 없는 글자가 있습니다(\\ / : * ? " < > |)') });
    name = name.replace(/[. ]+$/, '').trim();
    if (!name || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(name)) return json(res, 400, { error: T('Windows에서 쓸 수 없는 폴더 이름입니다: {0}', name || String(b.name || '')) });
    if (name === '접속용 비밀번호') return denied(res);
    // Claude Code names its memory folder after the path with every non-ASCII letter turned into '-': a Hangul-only name gets an ASCII tail
    if (!/[A-Za-z0-9]/.test(name)) name += '-' + (/[A-Za-z0-9]/.test(g.id) ? g.id : crypto.createHash('sha1').update(g.id).digest('hex').slice(0, 6));
    let base = b.base ? String(b.base).trim() : '';
    if (!base) {
      const own = g.paths.find(p => p.role === 'main' || p.role === 'dev');
      const dev = own || registry.groups().flatMap(x => x.paths).find(p => p.role === 'dev');
      base = dev ? path.dirname(dev.path) : path.dirname(APP_ROOT);
    }
    if (blocked(req, base)) return denied(res);
    if (!path.isAbsolute(base)) return json(res, 400, { error: T('기준 폴더는 절대 경로여야 합니다') });
    base = path.resolve(base);
    try { if (!fs.statSync(base).isDirectory()) throw new Error('x'); } catch (e) { return json(res, 400, { error: T('기준 폴더가 없습니다: {0}', base) }); }
    const folder = path.join(base, name);
    if (blocked(req, folder)) return denied(res);
    if (fs.existsSync(folder)) return json(res, 409, { error: T('이미 있는 폴더입니다: {0}', folder) });
    if (!realGroup(req, b.group)) return denied(res);
    fs.mkdirSync(folder);
    registry.addPath(g.id, folder, 'main');
    scheduleHookMap();
    return json(res, 200, { ok: true, folder, group: g.id });
  }

  function updateProject(req, res, b) {
    const op = String(b.op || '');
    let result;
    if (op === 'upsertGroup') {
      let id = b.id ? String(b.id).trim() : '';
      const existing = id ? registry.group(id) : null;
      if (!id) { // a new project: an id from the name's ASCII letters, else a random one
        const slug = String(b.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
        id = slug && !registry.group(slug) ? slug : (slug ? slug + '-' : 'p-') + crypto.randomBytes(3).toString('hex');
      }
      result = registry.upsertGroup({
        id,
        name: b.name !== undefined ? b.name : existing?.name,
        parent: b.parent !== undefined ? (b.parent || null) : (existing?.parent || null),
        meta: b.meta !== undefined ? b.meta : undefined
      });
    } else if (op === 'removeGroup') result = registry.removeGroup(String(b.id || ''));
    else if (op === 'addPath') {
      const folder = String(b.folder || '').trim();
      if (folder && blocked(req, folder)) return denied(res);
      if (!folder || !path.isAbsolute(folder)) return json(res, 400, { error: T('폴더는 절대 경로로 적어 주세요') });
      const group = realGroup(req, b.group);
      if (!group) return denied(res);
      result = registry.addPath(group.id, path.resolve(folder), b.role || 'main', b.registered || null);
    } else if (op === 'removePath') result = registry.removePath(String(b.folder || ''));
    else return json(res, 400, { error: T('알 수 없는 작업: {0}', op) });
    scheduleHookMap();
    return json(res, 200, { ok: true, result });
  }

  async function projects(req, res, url) {
    if (!registry) return json(res, 503, { error: T('프로젝트 등록부를 쓸 수 없습니다') });
    if (req.method === 'GET' && url.pathname === '/api/projects') return listProjects(res);
    if (req.method !== 'POST') return json(res, 405, { error: T('POST만 받습니다') });
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    try {
      if (url.pathname === '/api/conv-project') return assignConversation(res, b);
      if (url.pathname === '/api/project-folder') return createFolder(req, res, b);
      return updateProject(req, res, b);
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  return { match };
}

module.exports = { createProjectRoutes };
