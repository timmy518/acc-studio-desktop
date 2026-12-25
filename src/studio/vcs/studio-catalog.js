'use strict';
// NAS Data Catalog & Version History, Project ID cross-device linking, GitHub Private Repo auto-push,
// and read-only Existing Project Organizer (separating Git code vs AI reference materials vs old backups).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { findBin } = require('../ops/studio-bins');
const { decodeUtf16 } = require('../ops/studio-gate');
const GIT_CONFIG = ['-c', 'core.hooksPath=', '-c', 'core.fsmonitor=false'];

function validateGitArg(value) {
  if (value != null && (typeof value !== 'string' || /^\s*-|[\0\r\n]/.test(value))) {
    throw Error('잘못된 Git 브랜치 또는 저장소 이름입니다.');
  }
}
const { T: tr } = require('../../server/i18n'); // tr: runAutoPush has a local T of its own (studio-tree)
// the secret patterns of the push checks: the merge gate's, plus two that only matter for what leaves the PC
function secretPatterns() {
  const { SECRET_PATTERNS } = require('../ops/studio-gate');
  return [
    ...SECRET_PATTERNS,
    { name: 'Slack/Stripe Token', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b|\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/ },
    { name: 'Env Secret Assignment', re: /(?:^|[\r\n])\s*(?:export\s+)?[A-Z0-9_]*?(?:API_KEY|APIKEY|SECRET_KEY|PASSWORD|PASSWD|AUTH_TOKEN|ACCESS_TOKEN|PRIVATE_KEY|CLIENT_SECRET|WEBHOOK_SECRET)\s*=\s*['"]?(?!\[REDACTED|<|your[_-]|example|placeholder|changeme)[^\s'"]{10,}['"]?/i }
  ];
}
const { findPersonal } = require('./public-scan');

// Who a commit credits (the owner and the turn's model, by name, with their GitHub accounts) lives in coauthors.js,
// which the commit-msg hook (scripts/install-git-hooks.js) runs as well.
const { AGENT_COAUTHORS, formatAgentCommitMessage, commitIdentity, parseOwner, ownerIdentity } = require('./coauthors');

const sha256File = file => {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(256 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
};

// Pin the bytes before publishing a catalog version so a later overwrite can be restored.
function preserveCatalogAsset(dir, source, expectedHash) {
  const store = path.join(dir,'material-objects');
  fs.mkdirSync(store,{recursive:true});
  const target = path.join(store,expectedHash);
  if (fs.existsSync(target)) {
    if (!fs.lstatSync(target).isFile() || sha256File(target) !== expectedHash) throw Error('보관된 자료 해시가 다릅니다.');
    return;
  }
  const temp = path.join(store,'.asset-'+crypto.randomUUID());
  try {
    fs.copyFileSync(source,temp,fs.constants.COPYFILE_EXCL);
    if (sha256File(temp) !== expectedHash) throw Error('자료 버전을 발행하는 동안 원본이 바뀌었습니다.');
    // Concurrent publishers of the same digest have verified identical immutable bytes.
    fs.renameSync(temp,target);
  } finally { fs.rmSync(temp,{force:true}); }
}

const DATA_EXTS = new Set(['.csv', '.tsv', '.parquet', '.feather', '.arrow', '.xlsx', '.xls', '.pdf', '.docx', '.pptx', '.sqlite', '.sqlite3', '.db', '.duckdb', '.h5', '.hdf5', '.npy', '.npz', '.pkl', '.pickle', '.pt', '.pth', '.onnx', '.safetensors', '.bin', '.zip', '.tar', '.gz', '.7z', '.rar', '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.wav', '.mp3', '.stl', '.step', '.stp', '.obj', '.fbx', '.dwg', '.dxf']);
const OLD_NAME_RE = /(?:[_\-. ](?:old|bak|backup|prev|archive|copy|tmp|temp|v\d+(?:\.\d+)?)|\(\d+\)|복사본|이전|백업|구버전)(?:\.[^.]+)?$/i;
const SKIP_DIRS = new Set(['.git', '.jj', '.dolt', 'node_modules', '.venv', '__pycache__', '.next', 'dist', 'build', '.cache']);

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

class CatalogManager {
  constructor(stateDir, customDir = null) {
    this.dir = customDir || process.env.NAS_CATALOG_DIR || path.join(stateDir, 'nas-catalog');
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'catalog-registry.json');
  }

  load() {
    if (!fs.existsSync(this.file)) return { version: 1, projects: {}, assetLocations: {} };
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch { return { version: 1, projects: {}, assetLocations: {} }; }
  }

  save(data) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp-' + crypto.randomUUID().slice(0, 8);
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, this.file);
    return data;
  }

  // Register or link a project_id across devices (different local paths on desktop/laptop/NAS)
  linkProject(projectId, { name, folder, materialsDir, githubRepo, autoPush, hostname = os.hostname() } = {}) {
    if (!projectId || !/^[\w-]{1,100}$/.test(projectId)) throw Error('유효한 project_id를 입력하세요.');
    validateGitArg(githubRepo);
    const db = this.load();
    const cur = db.projects[projectId] || {
      project_id: projectId,
      name: name || projectId,
      github_repo: null,
      auto_push: false,
      device_paths: {},
      materials_paths: {},
      catalogs: [],
      latest_catalog: null,
      created_at: new Date().toISOString()
    };
    if (name) cur.name = name;
    if (folder) cur.device_paths[hostname] = path.resolve(folder);
    if (materialsDir) cur.materials_paths[hostname] = path.resolve(materialsDir);
    if (githubRepo !== undefined) cur.github_repo = githubRepo || null;
    if (autoPush !== undefined) cur.auto_push = !!autoPush;
    cur.updated_at = new Date().toISOString();
    db.projects[projectId] = cur;
    this.save(db);
    return cur;
  }

  // Publish (or reuse) a catalog_version for a project's data assets.
  // Reuses existing version if exact asset hashes haven't changed; updates location registry if only moved.
  publishCatalog(projectId, { assets = [], materialsDir = null, label = '', hostname = os.hostname() } = {}) {
    const db = this.load();
    const proj = db.projects[projectId] || this.linkProject(projectId, { materialsDir, hostname });
    const resolved = [];

    for (const a of assets) {
      if (!a || !a.id) throw Error('자료 항목에 id가 필요합니다.');
      const fullPath = a.fullPath || (materialsDir ? path.resolve(materialsDir, a.path) : path.resolve(a.path));
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) throw Error('자료 파일을 찾을 수 없습니다: ' + fullPath);
      const stat = fs.statSync(fullPath);
      const hash = sha256File(fullPath);
      preserveCatalogAsset(this.dir, fullPath, hash);

      // Check existing versions of this asset_id for identical hash (file moved vs content changed)
      const prevVersions = Object.entries(db.assetLocations)
        .filter(([k]) => k.startsWith(projectId + ':' + a.id + '@'))
        .map(([, v]) => v);
      const sameContent = prevVersions.find(v => v.sha256 === hash);
      let assetVersion;
      if (sameContent) {
        assetVersion = sameContent.version;
        // File content unchanged -> update location registry only (don't mint duplicate version!)
        db.assetLocations[`${projectId}:${a.id}@${assetVersion}`] = {
          ...sameContent,
          location: fullPath,
          hostname,
          relPath: a.path || path.basename(fullPath),
          updated_at: new Date().toISOString()
        };
      } else {
        const nextNum = prevVersions.length + 1;
        assetVersion = a.version || ('v' + nextNum);
        if (db.assetLocations[projectId + ':' + a.id + '@' + assetVersion]) throw Error('이미 다른 내용을 가리키는 자료 버전입니다: '+assetVersion);
        db.assetLocations[`${projectId}:${a.id}@${assetVersion}`] = {
          project_id: projectId,
          asset_id: a.id,
          version: assetVersion,
          sha256: hash,
          size: stat.size,
          location: fullPath,
          relPath: a.path || path.basename(fullPath),
          hostname,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
      }
      resolved.push({ asset_id: a.id, version: assetVersion, sha256: hash, size: stat.size, path: a.path || path.basename(fullPath) });
    }

    resolved.sort((x, y) => x.asset_id.localeCompare(y.asset_id));
    const sig = crypto.createHash('sha256').update(JSON.stringify(resolved.map(r => [r.asset_id, r.version, r.sha256]))).digest('hex');

    // Reuse existing catalog version if identical asset set!
    const existing = proj.catalogs.find(c => c.signature === sig);
    if (existing) {
      proj.latest_catalog = existing.catalog_version;
      db.projects[projectId] = proj;
      this.save(db);
      return { reused: true, catalog: existing, project: proj };
    }

    const catalogVersion = 'cat-' + (proj.catalogs.length + 1);
    const entry = {
      catalog_version: catalogVersion,
      label: label || `자료 목록 ${proj.catalogs.length + 1}`,
      signature: sig,
      assets: resolved,
      created_at: new Date().toISOString()
    };
    proj.catalogs.push(entry);
    proj.latest_catalog = catalogVersion;
    proj.updated_at = new Date().toISOString();
    db.projects[projectId] = proj;
    this.save(db);
    return { reused: false, catalog: entry, project: proj };
  }

  getCatalog(projectId, catalogVersion = null) {
    const db = this.load();
    const proj = db.projects[projectId];
    if (!proj) return null;
    const ver = catalogVersion || proj.latest_catalog;
    const cat = proj.catalogs.find(c => c.catalog_version === ver) || null;
    if (!cat) return { project: proj, catalog: null, assets: [] };
    const assets = cat.assets.map(a => ({
      ...a,
      registry: db.assetLocations[`${projectId}:${a.asset_id}@${a.version}`] || null
    }));
    return { project: proj, catalog: cat, assets };
  }

  listProjects() {
    const db = this.load();
    return Object.values(db.projects);
  }

  // The staged content of the given paths (what the next commit would hold), checked with the same patterns as the history scan below.
  scanStagedSecrets(folder, paths) {
    const list = (paths || []).filter(p => p && !/[\r\n]/.test(p));
    if (!list.length) return [];
    const git = findBin('git') || 'git';
    const data = execFileSync(git, [...GIT_CONFIG, '--no-replace-objects', 'cat-file', '--batch'], { cwd: folder, windowsHide: true, timeout: 60000, maxBuffer: 256 * 1024 * 1024,
      input: list.map(p => ':' + p).join('\n') + '\n', stdio: ['pipe', 'pipe', 'pipe'] });
    const findings = [], patterns = secretPatterns();
    let at = 0;
    for (const p of list) {
      const nl = data.indexOf(10, at); if (nl < 0) break;
      const head = data.toString('utf8', at, nl);
      if (/ missing$/.test(head)) { at = nl + 1; continue; } // a deletion: nothing to read
      const size = Number(head.split(' ')[2]) || 0, end = nl + 1 + size;
      const body = data.subarray(nl + 1, end);
      const text = decodeUtf16(body) ?? (body.subarray(0, 8192).includes(0) ? null : body.toString('latin1'));
      if (text !== null) {
        const hit = patterns.find(pat => pat.re.test(text));
        if (hit) findings.push({ path: p, type: hit.name });
      }
      at = end + 1;
    }
    return findings;
  }
  // Scan ALL reachable Git blobs in HEAD's commit history (including secrets later deleted in HEAD) before remote push!
  scanGitHistorySecrets(folder, ref = 'HEAD') {
    if (!folder || !fs.existsSync(folder)) throw Error('검사할 Git 폴더가 존재하지 않습니다.');
    const git = findBin('git') || 'git';
    const dir = fs.realpathSync(folder);
    const EXTRA_PATTERNS = secretPatterns();
    const options = { cwd: dir, windowsHide: true, timeout: 60000, maxBuffer: 32 * 1024 * 1024 };
    const gitRead = (args, input) => execFileSync(git, [...GIT_CONFIG, '--no-replace-objects', ...args],
      { ...options, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const commit = gitRead(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']);
    if (gitRead(['rev-parse', '--is-shallow-repository']) === 'true') throw Error('전체 커밋 이력이 필요합니다.');
    const objects = new Map();
    for (const line of gitRead(['rev-list', '--objects', commit]).split(/\r?\n/)) {
      const match = /^([a-f0-9]{40,64})(?: (.*))?$/.exec(line);
      if (!match) throw Error('Git 이력 목록을 읽을 수 없습니다.');
      objects.set(match[1], match[2] || '');
    }
    const metadata = gitRead(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'],
      [...objects.keys()].join('\n') + '\n');
    const findings = [];
    let scannedBlobs = 0;
    const detect = bytes => {
      const utf16 = decodeUtf16(bytes);
      const raw = bytes.toString('latin1');
      return EXTRA_PATTERNS.find(pat => pat.re.test(raw) || (utf16 !== null && pat.re.test(utf16)));
    };
    let batch = [], batchBytes = 0;
    function flush() {
      if (!batch.length) return;
      const data = execFileSync(git, [...GIT_CONFIG, '--no-replace-objects', 'cat-file', '--batch'], {
        ...options, input: batch.map(o => o.oid).join('\n') + '\n', stdio: ['pipe','pipe','pipe']
      });
      let at = 0;
      for (const {oid,type,size} of batch) {
        const newline = data.indexOf(10, at);
        const end = newline + 1 + size;
        if (newline < at || data.toString('ascii', at, newline) !== [oid,type,size].join(' ') || data[end] !== 10)
          throw Error('Git 객체 응답이 불완전합니다.');
        const hit = detect(data.subarray(newline + 1, end));
        if (type === 'blob') scannedBlobs++;
        if (hit && findings.length < 25) findings.push({oid,path:objects.get(oid) || '(commit)',type:hit.name});
        at = end + 1;
      }
      batch = []; batchBytes = 0;
    }
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-git-scan-'));
    const spool = path.join(temp, 'object');
    try {
      for (const line of metadata.split(/\r?\n/)) {
        const [oid, type, size] = line.split(' ');
        if (!['tree', 'blob', 'commit'].includes(type)) throw Error('Git 객체를 읽을 수 없습니다.');
        if (type === 'tree') continue;
        let hit;
        if (Number(size) <= 2 * 1024 * 1024) {
          if (batchBytes + Number(size) > 8 * 1024 * 1024 || batch.length >= 512) flush();
          if (findings.length >= 25) break;
          batch.push({oid,type,size:Number(size)});
          batchBytes += Number(size);
          continue;
        } else {
          const fd = fs.openSync(spool, 'w+', 0o600);
          try {
            execFileSync(git, [...GIT_CONFIG, '--no-replace-objects', 'cat-file', type, oid], { ...options, stdio: ['ignore', fd, 'pipe'] });
            const buf = Buffer.alloc(256 * 1024);
            let offset = 0, overlap = Buffer.alloc(0);
            while (!hit && offset < Number(size)) {
              const n = fs.readSync(fd, buf, 0, buf.length, offset);
              if (!n) throw Error('Git 객체가 중간에 끊겼습니다.');
              const window = Buffer.concat([overlap, buf.subarray(0, n)]);
              hit = detect(window);
              offset += n;
              // Keep 4096 UTF-16 units, starting on an even byte even after a short read.
              overlap = window.subarray(-8192 - (offset % 2));
            }
          } finally { fs.closeSync(fd); }
        }
        if (type === 'blob') scannedBlobs++;
        if (hit) {
          findings.push({ oid, path: objects.get(oid) || '(commit)', type: hit.name });
          if (findings.length >= 25) break;
        }
      }
      if (findings.length < 25) flush();
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
    return { ok: findings.length === 0, scannedBlobs, findings };
  }

  // Before a push to a PUBLIC repository: what the push publishes must not carry personal details or a way into the
  // author's network. Rules in public-scan.js: e-mail addresses (the agents' co-author addresses and addresses that belong
  // to no person aside), user-profile paths of a named account (USER and the like aside), LAN, Tailscale and public IP
  // addresses, DDNS and remote-access host names, and the project's forbidden words (registered_projects.meta.publicDeny).
  // Read: every commit the target does not have yet (the lines each adds, its message, author and committer), so text
  // added and removed again between two pushes still counts. remote: the target is asked for its branch tip; a target
  // without the branch (a new repository) or with a tip this clone lacks gets the whole history read. Without a remote,
  // or when the target cannot be asked and it is origin, the origin tracking branch stands in for the target.
  scanPublicPush(folder, head, branch = 'main', deny = [], remote = null) {
    validateGitArg(head);
    validateGitArg(branch);
    validateGitArg(remote);
    const git = findBin('git') || 'git';
    const dir = fs.realpathSync(folder);
    const run = (args, env) => spawnSync(git, [...GIT_CONFIG, '--no-replace-objects', '-c', 'core.quotePath=false', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 512 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) });
    const tracked = () => { const r = run(['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}^{commit}`]); return r.status === 0 ? r.stdout.trim() : null; };
    let base = null;
    if (remote) {
      const ls = run(['ls-remote', '--', remote, `refs/heads/${branch}`], { GIT_TERMINAL_PROMPT: '0' });
      if (ls.status === 0) {
        const tip = (/^([0-9a-f]{40,64})\s/m.exec(ls.stdout) || [])[1] || null;
        if (tip && run(['cat-file', '-e', `${tip}^{commit}`]).status === 0) base = tip;
      } else if (String(run(['remote', 'get-url', 'origin']).stdout || '').trim() === remote) {
        base = tracked(); // a network hiccup must not turn into a whole-history check of what origin already has
      }
    } else base = tracked();
    const range = base ? [`${base}..${head}`] : [head];
    const patches = run(['log', '-p', '--no-color', '--no-ext-diff', '--text', '-U0', '--diff-merges=first-parent', '--format=%x00%h', ...range, '--']);
    const messages = run(['log', '--format=%x00%h%x01%an <%ae>%x01%cn <%ce>%x01%B', ...range, '--']);
    if (patches.status !== 0 || messages.status !== 0) throw Error(tr('공개 푸시 검사: 변경 내용을 읽지 못했습니다.'));
    const agentMails = new Set(Object.values(AGENT_COAUTHORS).map(a => a.email));
    const rules = { deny, mailOk: m => agentMails.has(m.toLowerCase()) }; // noreply, git@host and reserved domains: public-scan.js
    const findings = [], seen = new Set();
    const add = (list, file, commit) => {
      for (const f of list) {
        const key = `${f.type}|${f.value}|${file}`;
        if (seen.has(key) || findings.length >= 50) continue;
        seen.add(key);
        findings.push({ ...f, file, commit });
      }
    };
    let commit = '', file = '';
    for (const line of patches.stdout.split(/\r?\n/)) {
      if (findings.length >= 50) break;
      if (line.startsWith('\0')) { commit = line.slice(1); file = ''; continue; }
      if (line.startsWith('+++ ')) { file = line.slice(4).replace(/^b\//, ''); continue; }
      if (line.startsWith('+')) add(findPersonal(line.slice(1), rules), file, commit);
    }
    const records = messages.stdout.split('\0').filter(r => r.trim());
    for (const rec of records) {
      const [hash, ...who] = rec.split('\x01');
      add(findPersonal(who.join('\n'), rules), '(commit message)', hash.trim());
    }
    return { ok: !findings.length, base, commits: records.length, findings };
  }

  // Write .agentchat-project.json linking project_id + catalog_version, commit & push to GitHub private repo (or local bare remote)
  // paths: null = commit the whole working tree (manual sync); array = commit only these folder-relative paths (turn auto-push).
  // ownerAuthors: the owner authors the commit even when one agent took part (changes no turn can be named for).
  // credit: the window's commit settings { author: 'model'|'owner', credit: false leaves the models out, owner: 'Name <email>' }.
  syncGitRemote(projectId, { folder, remoteUrl = null, githubRepo = null, createPrivate = false, requirePrivate = false, branch = 'main', commitMessage = '', catalogVersion = null, agents = [], paths = null, publicDeny = [], ownerAuthors = false, credit = null } = {}) {
    validateGitArg(branch);
    validateGitArg(remoteUrl);
    validateGitArg(githubRepo);
    if (!folder || !fs.existsSync(folder)) throw Error('동기화할 프로젝트 폴더가 존재하지 않습니다.');
    const git = findBin('git') || 'git';
    const gh = findBin('gh');
    const dir = fs.realpathSync(folder);
    const runGit = (args, input) => execFileSync(git, [...GIT_CONFIG, ...args], {
      cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 45000, maxBuffer: 16 * 1024 * 1024,
      ...(input === undefined ? { stdio: ['ignore', 'pipe', 'pipe'] } : { input, stdio: ['pipe', 'pipe', 'pipe'] })
    }).trim();
    // NUL-separated listing without trimming (file names may start or end with spaces)
    const listGit = (args, input) => {
      const res = spawnSync(git, [...GIT_CONFIG, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 45000, maxBuffer: 64 * 1024 * 1024, input: input ?? '' });
      return { status: res.status, list: String(res.stdout || '').split('\0').filter(Boolean) };
    };

    if (!fs.existsSync(path.join(dir, '.git'))) {
      runGit(['init', '-b', branch]);
      runGit(['config', 'user.name', 'Work Versions']);
      runGit(['config', 'user.email', 'studio@localhost']);
    }

    const existingProj = this.load().projects?.[projectId] || null;
    if (!remoteUrl && !githubRepo && createPrivate && gh) {
      githubRepo = existingProj?.github_repo || defaultPrivateRepoName(projectId, existingProj?.name || path.basename(dir));
      validateGitArg(githubRepo);
    }
    const proj = this.linkProject(projectId, { folder: dir, githubRepo: githubRepo || undefined });
    const ver = catalogVersion || proj.latest_catalog || null;

    // Stamp project_id + catalog_version inside the repo so any device cloning this commit knows the exact NAS catalog!
    // Rewritten only when one of these three fields changes; a timestamp-only rewrite would make a commit out of nothing.
    const LINK_NAME = '.agentchat-project.json';
    const linkFile = path.join(dir, LINK_NAME);
    const linkPayload = {
      project_id: projectId,
      catalog_version: ver,
      github_repo: githubRepo || proj.github_repo || null
    };
    let prevLink = null;
    try { prevLink = JSON.parse(fs.readFileSync(linkFile, 'utf8').replace(/^\uFEFF/, '')); } catch {}
    const linkChanged = !prevLink || typeof prevLink !== 'object' || Object.keys(linkPayload).some(k => (prevLink[k] ?? null) !== linkPayload[k]);
    if (linkChanged) fs.writeFileSync(linkFile, JSON.stringify({ ...linkPayload, updated_at: new Date().toISOString() }, null, 2) + '\n', 'utf8');

    let commitPaths = null; // paths mode: what goes into the commit
    let status = '';
    if (Array.isArray(paths)) {
      let wanted = [...new Set(paths.filter(p => typeof p === 'string' && p && !p.includes('\0'))
        .map(p => p.split('\\').join('/').replace(/^\.\//, ''))
        .filter(p => !path.isAbsolute(p) && !/^[a-zA-Z]:/.test(p) && !p.split('/').some(s => s === '..' || s === '.git')))];
      if (wanted.length && linkChanged && !wanted.includes(LINK_NAME)) wanted.push(LINK_NAME);
      if (wanted.length) {
        const indexed = new Set(listGit(['-c', 'core.quotePath=false', 'ls-files', '-z', '--cached']).list);
        const headTree = new Set(listGit(['-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', '--name-only', 'HEAD']).list);
        if (process.platform === 'win32') {
          // Windows: a tool may report `Src/a.js` for git's `src/a.js`. Literal pathspecs are case-sensitive, so map each
          // path to the index's (or HEAD's, or a staged deletion's / rename's) casing, and a new file to its on-disk casing.
          const known = new Map();
          const status = spawnSync(git, [...GIT_CONFIG, '-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '--untracked-files=no'], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 45000, maxBuffer: 64 * 1024 * 1024 });
          const parts = String(status.stdout || '').split('\0'), fromStatus = [];
          for (let i = 0; i < parts.length; i++) {
            const e = parts[i];
            if (e.length < 4) continue;
            fromStatus.push(e.slice(3));
            if (/^[RC]/.test(e)) fromStatus.push(parts[++i] || '');
          }
          for (const p of [...indexed, ...headTree, ...fromStatus]) if (p && !known.has(p.toLowerCase())) known.set(p.toLowerCase(), p);
          let nativeRoot = dir;
          try { nativeRoot = fs.realpathSync.native(dir); } catch {}
          wanted = [...new Set(wanted.map(p => {
            if (indexed.has(p) || headTree.has(p)) return p;
            const hit = known.get(p.toLowerCase());
            if (hit) return hit;
            try {
              const rel = path.relative(nativeRoot, fs.realpathSync.native(path.join(dir, ...p.split('/'))));
              if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
            } catch {}
            return p;
          }))];
        }
        const present = wanted.filter(p => { try { const st = fs.lstatSync(path.join(dir, ...p.split('/'))); return st.isFile() || st.isSymbolicLink(); } catch { return false; } });
        const untracked = present.filter(p => !indexed.has(p));
        // check-ignore takes plain paths (no pathspec magic): with --literal-pathspecs git refuses it outright, which left every
        // ignored file in `git add` and made the whole auto-push fail
        const ignored = new Set(untracked.length ? listGit(['check-ignore', '-z', '--stdin'], untracked.join('\0') + '\0').list : []);
        // add: tracked paths (changed or deleted) and new files git does not ignore
        const toAdd = wanted.filter(p => indexed.has(p) || (present.includes(p) && !ignored.has(p)));
        if (toAdd.length) runGit(['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], toAdd.join('\0'));
        // commit: added paths plus deletions already staged (in HEAD, gone from the index)
        const candidates = [...new Set([...toAdd, ...wanted.filter(p => headTree.has(p) && !indexed.has(p))])];
        const staged = new Set(listGit(['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--no-renames', '-z']).list);
        commitPaths = candidates.filter(p => staged.has(p));
        status = commitPaths.length ? 'paths' : '';
      } else commitPaths = [];
    } else {
      runGit(['add', '-A']);
      status = runGit(['status', '--porcelain']);
    }
    let committed = false;
    if (status) {
      // The secret check comes before the commit: a found secret leaves no local commit behind that would block every later push.
      // What was staged for this commit is unstaged again, and the files stay as they are in the folder.
      const staged = commitPaths || listGit(['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--no-renames', '-z']).list;
      const found = this.scanStagedSecrets(dir, staged);
      if (found.length) {
        try { runGit(['--literal-pathspecs', 'reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], staged.join('\0')); } catch { /* the message below still stops the push */ }
        throw Error('푸시 차단: 커밋할 파일에 비밀값으로 보이는 것이 있어 커밋하지 않았다 — ' + found.slice(0, 5).map(f => `${f.type} @ ${f.path}`).join('; ') + '. 파일에서 지우면 다음 턴에 다시 올라간다.');
      }
      const baseMsg = commitMessage || `sync(${projectId.slice(0, 8)}): catalog ${ver || 'none'}`;
      const pref = credit && typeof credit === 'object' ? credit : {};
      const { name: authorName, email: authorEmail } = parseOwner(pref.owner) || ownerIdentity(runGit); // never an agent identity
      const credited = pref.credit === false ? [] : agents;
      const who = ownerAuthors ? { author: null, extra: [] } : commitIdentity(credited, authorName, authorEmail, { author: pref.author });
      const msg = formatAgentCommitMessage(baseMsg, credited, who.extra);
      const identity = ['-c', `user.name=${authorName}`, '-c', `user.email=${authorEmail}`];
      const author = who.author ? ['--author', who.author] : [];
      if (commitPaths) {
        // --only: the commit holds exactly these paths, whatever else other turns left staged or half-edited
        runGit([...identity, '--literal-pathspecs', 'commit', ...author, '-m', msg, '--only', '--pathspec-from-file=-', '--pathspec-file-nul'], commitPaths.join('\0'));
      } else {
        runGit([...identity, 'commit', ...author, '-m', msg]);
      }
      committed = true;
    }
    let head = null;
    try { head = runGit(['rev-parse', '--verify', 'HEAD']); } catch {}
    if (!head) return { ok: true, project_id: projectId, catalog_version: ver, head: null, committed: false, pushed: false, createdPrivateRepo: false, remote: null, branch, ...(commitPaths ? { paths: commitPaths } : {}) };

    let targetRemote = remoteUrl;
    let createdPrivateRepo = false;
    let verifiedPrivate = false; // direct URLs and unverified targets also need the public scan
    if (!targetRemote && githubRepo) {
      if (/^(https?:\/\/|git@|file:\/\/)/.test(githubRepo) || fs.existsSync(githubRepo)) {
        targetRemote = githubRepo;
      } else if (createPrivate && gh) {
        // Create private repo on GitHub via authenticated gh CLI if it doesn't exist yet; enforce private if requirePrivate
        let exists = false;
        try {
          const vis = execFileSync(gh, ['repo', 'view', githubRepo, '--json', 'isPrivate', '--jq', '.isPrivate'], {
            cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe']
          }).trim();
          exists = true;
          verifiedPrivate = vis === 'true';
          if (requirePrivate && !verifiedPrivate) {
            const blocked = Error(tr('자동 푸시 차단: 대상 GitHub 저장소가 공개(public) 상태입니다. 비공개(private) 저장소에만 자동 푸시합니다. 공개 저장소에도 보내려면 /cluster의 프로젝트에서 「공개 저장소에도 푸시」를 허용하세요.'));
            blocked.autoPushBlocked = true; // marked, not matched by text: the message follows the UI language
            throw blocked;
          }
        } catch (e) {
          if (e && e.autoPushBlocked) throw e;
        }
        if (!exists) {
          execFileSync(gh, ['repo', 'create', githubRepo, '--private', '--confirm'], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 25000, stdio: ['ignore', 'pipe', 'pipe'] });
          createdPrivateRepo = true;
        }
        targetRemote = `https://github.com/${githubRepo.includes('/') ? githubRepo : ''}`;
        if (!githubRepo.includes('/')) {
          const user = execFileSync(gh, ['api', 'user', '--jq', '.login'], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim();
          targetRemote = `https://github.com/${user}/${githubRepo}.git`;
        } else if (!targetRemote.endsWith('.git')) {
          targetRemote += '.git';
        }
      } else {
        targetRemote = githubRepo.startsWith('https://') ? githubRepo : `https://github.com/${githubRepo}.git`;
      }
    }

    let pushed = false;
    let historyScan = null;
    let publicScan = null;
    if (targetRemote) {
      {
        historyScan = this.scanGitHistorySecrets(dir, head);
        if (!historyScan.ok) {
          const detail = historyScan.findings.slice(0, 5).map(f => `${f.type} @ ${f.path} (${f.commit || f.oid.slice(0, 8)})`).join('; ');
          throw Error('푸시 차단: Git 커밋 히스토리에서 비밀값 의심 항목이 발견되었습니다 — ' + detail);
        }
      }
      if (!verifiedPrivate && !/^(?:https?|ssh|git):\/\/|^git@/i.test(targetRemote)) {
        let localTarget = targetRemote;
        if (/^file:\/\//i.test(targetRemote)) {
          try { localTarget = require('node:url').fileURLToPath(targetRemote); } catch { localTarget = ''; }
        }
        if (localTarget && !/^(?:\\\\|\/\/)(?!\?[\\/])/.test(localTarget) && fs.existsSync(localTarget)) {
          verifiedPrivate = true;
        }
      }
      if (!verifiedPrivate) {
        publicScan = this.scanPublicPush(dir, head, branch, publicDeny, targetRemote);
        if (!publicScan.ok) {
          const detail = publicScan.findings.slice(0, 5).map(f => `${f.type} "${f.value}" @ ${f.file}${f.commit ? ` (${f.commit})` : ''}`).join('; ');
          throw Error(tr('푸시 차단: 공개 저장소로 보낼 내용에 개인정보로 보이는 것이 있습니다 — {0}', detail));
        }
      }
      try { runGit(['remote', 'set-url', 'origin', targetRemote]); }
      catch { runGit(['remote', 'add', 'origin', targetRemote]); }
      runGit(['-c', 'push.followTags=false', 'push', 'origin', head + ':refs/heads/' + branch]);
      // Keep upstream tracking for an attached checkout; push the immutable scanned commit.
      const localBranch = runGit(['branch', '--show-current']);
      if (localBranch) runGit(['branch', '--set-upstream-to=origin/' + branch, localBranch]);
      pushed = true;
    }

    // Automatically attach dedicated topic (`agent-managed`) and add to GitHub User List (`AI-Agents`)
    let githubTag = null;
    const slug = parseGithubSlug(targetRemote) || parseGithubSlug(githubRepo);
    if (pushed && slug && gh) {
      githubTag = this.tagGithubRepo(slug, {
        listName: process.env.AGENTCHAT_GH_LIST || DEFAULT_GH_LIST,
        topic: process.env.AGENTCHAT_GH_TOPIC || DEFAULT_GH_TOPIC
      });
    }

    return { ok: true, project_id: projectId, catalog_version: ver, head, committed, pushed, createdPrivateRepo, remote: targetRemote || null, branch, ...(commitPaths ? { paths: commitPaths } : {}), ...(historyScan ? { historyScan } : {}), ...(publicScan ? { publicScan } : {}), ...(githubTag ? { githubTag } : {}) };
  }

  ensureAutoPushTable(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS auto_push_log (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        run_id TEXT,
        rev_id TEXT,
        remote TEXT,
        branch TEXT,
        head TEXT,
        ok INTEGER NOT NULL,
        pushed INTEGER NOT NULL,
        skipped INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS auto_push_proj ON auto_push_log(project_id, at DESC);
    `);
  }

  // paths: the run's own folder-relative files; only they are committed (null keeps the whole-tree sync used by Studio merges).
  runAutoPush(versions, { projectId, folder = null, runId = null, revId = null, treeFiles = null, reason = '', agents = null, paths = null, ownerAuthors = false } = {}) {
    if (!versions || !projectId) return { skipped: true, reason: 'no_project' };
    if (process.env.AGENTCHAT_DISABLE_AUTO_PUSH === '1') return { skipped: true, reason: 'disabled_by_env' };
    const reg = versions.getRegisteredProject(projectId);
    if (!reg || !reg.auto_push) return { skipped: true, reason: 'auto_push_off' };
    this.ensureAutoPushTable(versions.db);

    const logId = crypto.randomUUID();
    const at = new Date().toISOString();
    const targetFolder = folder || reg.folder;
    const record = (fields) => {
      try {
        versions.db.prepare(`
          INSERT INTO auto_push_log(id, project_id, run_id, rev_id, remote, branch, head, ok, pushed, skipped, error, at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(logId, projectId, runId || null, revId || null, fields.remote || reg.github_repo || null, fields.branch || 'main', fields.head || null, fields.ok ? 1 : 0, fields.pushed ? 1 : 0, fields.skipped ? 1 : 0, fields.error || null, at);
      } catch {}
    };

    try {
      if (!targetFolder || !fs.existsSync(targetFolder)) {
        throw Error('자동 푸시 대상 프로젝트 폴더가 없습니다: ' + (targetFolder || ''));
      }
      const git = findBin('git') || 'git';
      // When triggered from a Studio main merge, materialize merged files ONLY if targetFolder has no uncommitted edits
      if (treeFiles && fs.existsSync(path.join(targetFolder, '.git'))) {
        const dirty = execFileSync(git, [...GIT_CONFIG, 'status', '--porcelain'], { cwd: targetFolder, encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
        if (dirty) {
          const msg = '로컬 프로젝트 폴더에 미커밋 변경이 있어 병합 자동 푸시를 보류했습니다.';
          record({ ok: true, pushed: false, skipped: true, error: msg });
          return { ok: true, pushed: false, skipped: true, error: msg };
        }
        const T = require('../core/studio-tree');
        // Remove tracked files deleted in merge, write updated/added files
        const expected = new Set(Object.keys(treeFiles).map(k => k.toLowerCase()));
        const tracked = execFileSync(git, [...GIT_CONFIG, 'ls-files'], { cwd: targetFolder, encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim().split(/\r?\n/).filter(Boolean);
        for (const relPath of tracked) {
          if (relPath === '.agentchat-project.json') continue;
          if (!expected.has(relPath.toLowerCase())) {
            try { fs.rmSync(path.join(targetFolder, ...relPath.split('/')), { force: true }); } catch {}
          }
        }
        for (const [relPath, hash] of Object.entries(treeFiles)) {
          const dest = path.join(targetFolder, ...T.rel(relPath).split('/'));
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const data = versions.object(hash);
          if (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(data)) fs.writeFileSync(dest, data);
        }
      }

      let resolvedAgents = Array.isArray(agents) ? [...agents] : (agents ? [agents] : []);
      if (!resolvedAgents.length && runId) {
        try {
          const run = versions.db.prepare("SELECT json_extract(initial,'$.agent') a, json_extract(final,'$.model') m FROM runs WHERE id=?").get(runId);
          if (run?.a) resolvedAgents.push({ agent: run.a, model: run.m || null });
          const editors = versions.db.prepare("SELECT DISTINCT json_extract(body,'$.agent') a FROM events WHERE run=? AND type='file.edited'").all(runId);
          for (const e of editors) if (e.a) resolvedAgents.push(e.a);
        } catch {}
      }
      // a GitHub URL is handed over as owner/name, so gh checks whether the repository is public before the push
      const targetRepo = parseGithubSlug(reg.github_repo) || reg.github_repo || defaultPrivateRepoName(projectId, reg.name || path.basename(targetFolder));
      const res = this.syncGitRemote(projectId, {
        folder: targetFolder,
        githubRepo: targetRepo,
        createPrivate: true,
        requirePrivate: !(reg.meta && reg.meta.allowPublicPush), // a project may allow its public repository (/cluster)
        publicDeny: (reg.meta && reg.meta.publicDeny) || [],
        agents: resolvedAgents,
        ownerAuthors: !!ownerAuthors,
        credit: typeof versions.commitCredit === 'function' ? versions.commitCredit() : null, // ⚙ 커밋 표기
        paths: Array.isArray(paths) ? paths : null,
        commitMessage: reason || `auto-push(${projectId.slice(0, 8)}): ${runId ? runId.slice(0, 8) : (revId ? revId.slice(0, 8) : 'sync')}`
      });
      if (!reg.github_repo && targetRepo) {
        try { versions.db.prepare('UPDATE registered_projects SET github_repo=? WHERE project_id=?').run(targetRepo, projectId); } catch {}
      }
      record({ ok: true, pushed: !!res.pushed, skipped: false, remote: res.remote, branch: res.branch, head: res.head });
      return { ...res, logId };
    } catch (e) {
      const err = String(e.message || e).slice(0, 600);
      record({ ok: false, pushed: false, skipped: false, error: err });
      return { ok: false, pushed: false, error: err, logId };
    }
  }

  autoPushStatus(versions, projectId = null) {
    this.ensureAutoPushTable(versions.db);
    const recent = projectId
      ? versions.db.prepare('SELECT * FROM auto_push_log WHERE project_id=? ORDER BY at DESC, rowid DESC LIMIT 30').all(projectId)
      : versions.db.prepare('SELECT * FROM auto_push_log ORDER BY at DESC, rowid DESC LIMIT 30').all();
    const enabledProjects = versions.listRegisteredProjects().filter(p => p.auto_push).map(p => ({
      project_id: p.project_id, name: p.name, github_repo: p.github_repo, folder: p.folder
    }));
    return { ok: true, enabledProjects, recent };
  }

  // Inspect or create the dedicated GitHub Stars List (`AI-Agents`) for agent-worked repos
  ensureGithubList({ listName = DEFAULT_GH_LIST, description = 'ACC Studio 에이전트 작업 전용 레포지토리', create = true } = {}) {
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
  tagGithubRepo(repoOrUrl, { listName = DEFAULT_GH_LIST, topic = DEFAULT_GH_TOPIC } = {}) {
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
    const ensured = this.ensureGithubList({ listName, create: true });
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

  // Read-only analyzer for existing projects: classifies code/Git vs AI reference materials vs suspected old backups.
  analyzeProject(folder, { largeThresholdBytes = 5 * 1024 * 1024, maxFiles = 20000 } = {}) {
    if (!folder || !fs.existsSync(folder)) throw Error('분석할 프로젝트 폴더가 존재하지 않습니다.');
    const real = fs.realpathSync(folder);
    const codeGit = [], materials = [], suspectedOld = [], duplicates = [];
    const byHash = new Map();
    let totalBytes = 0, count = 0, truncated = false;

    function walk(dir, prefix = '') {
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of ents) {
        if (SKIP_DIRS.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        const rel = prefix ? prefix + '/' + ent.name : ent.name;
        if (ent.isDirectory()) { walk(full, rel); continue; }
        if (!ent.isFile()) continue;
        if (++count > maxFiles) { truncated = true; return; }
        let stat;
        try { stat = fs.statSync(full); } catch { continue; }
        totalBytes += stat.size;
        const ext = path.extname(ent.name).toLowerCase();
        const item = { path: rel, size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() };

        // Hash files <= 64 MiB for duplicate detection
        if (stat.size > 0 && stat.size <= 64 * 1024 * 1024) {
          try {
            const h = sha256File(full);
            item.sha256 = h;
            if (byHash.has(h)) duplicates.push({ path: rel, duplicateOf: byHash.get(h), size: stat.size });
            else byHash.set(h, rel);
          } catch { /* ignore */ }
        }

        if (OLD_NAME_RE.test(ent.name)) {
          suspectedOld.push({ ...item, reason: '파일명 패턴(구버전/백업/복사본 추정)' });
        } else if (stat.size >= largeThresholdBytes || DATA_EXTS.has(ext)) {
          materials.push({ ...item, reason: stat.size >= largeThresholdBytes ? `대용량(${(stat.size / 1048576).toFixed(1)} MiB)` : `자료/바이너리 확장자(${ext})` });
        } else {
          codeGit.push(item);
        }
      }
    }
    walk(real);

    const sumBytes = arr => arr.reduce((a, x) => a + x.size, 0);
    return {
      folder: real,
      readOnlyPreview: true,
      truncated,
      summary: {
        totalFiles: count,
        totalBytes,
        codeGitFiles: codeGit.length,
        codeGitBytes: sumBytes(codeGit),
        materialsFiles: materials.length,
        materialsBytes: sumBytes(materials),
        suspectedOldFiles: suspectedOld.length,
        suspectedOldBytes: sumBytes(suspectedOld),
        exactDuplicateFiles: duplicates.length,
        duplicateBytes: sumBytes(duplicates)
      },
      codeGit: codeGit.slice(0, 500),
      materials: materials.slice(0, 500),
      suspectedOld: suspectedOld.slice(0, 500),
      duplicates: duplicates.slice(0, 500),
      suggestedLayout: {
        gitRepo: real,
        materialsLibrary: `<NAS>/materials/<project_id>/`,
        gitignoreAdditions: [...new Set(materials.map(m => m.path.includes('/') ? m.path.split('/')[0] + '/' : '*' + path.extname(m.path)))].slice(0, 30)
      }
    };
  }
}

module.exports = { CatalogManager, sha256File, parseGithubSlug, AGENT_COAUTHORS, formatAgentCommitMessage, commitIdentity, ownerIdentity, DEFAULT_GH_LIST, DEFAULT_GH_TOPIC };
