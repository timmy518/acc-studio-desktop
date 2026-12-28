'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

function validateGitArg(value) {
  if (value != null && (typeof value !== 'string' || /^\s*-|[\0\r\n]/.test(value))) {
    throw Error('잘못된 Git 브랜치 또는 저장소 이름입니다.');
  }
}

const sha256File = file => hashFile(file, Buffer.allocUnsafe(256 * 1024));

function hashFile(file, buf) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

// Pin the bytes before publishing a catalog version so a later overwrite can be restored.
function preserveCatalogAsset(dir, source, expectedHash, scratch) {
  const store = path.join(dir,'material-objects');
  fs.mkdirSync(store,{recursive:true});
  const target = path.join(store,expectedHash);
  if (fs.existsSync(target)) {
    if (!fs.lstatSync(target).isFile() || hashFile(target, scratch) !== expectedHash) throw Error('보관된 자료 해시가 다릅니다.');
    return;
  }
  const temp = path.join(store,'.asset-'+crypto.randomUUID());
  try {
    fs.copyFileSync(source,temp,fs.constants.COPYFILE_EXCL);
    if (hashFile(temp, scratch) !== expectedHash) throw Error('자료 버전을 발행하는 동안 원본이 바뀌었습니다.');
    // Concurrent publishers of the same digest have verified identical immutable bytes.
    fs.renameSync(temp,target);
  } finally { fs.rmSync(temp,{force:true}); }
}

const DATA_EXTS = new Set(['.csv', '.tsv', '.parquet', '.feather', '.arrow', '.xlsx', '.xls', '.pdf', '.docx', '.pptx', '.sqlite', '.sqlite3', '.db', '.duckdb', '.h5', '.hdf5', '.npy', '.npz', '.pkl', '.pickle', '.pt', '.pth', '.onnx', '.safetensors', '.bin', '.zip', '.tar', '.gz', '.7z', '.rar', '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.wav', '.mp3', '.stl', '.step', '.stp', '.obj', '.fbx', '.dwg', '.dxf']);
const OLD_NAME_RE = /(?:[_\-. ](?:old|bak|backup|prev|archive|copy|tmp|temp|v\d+(?:\.\d+)?)|\(\d+\)|복사본|이전|백업|구버전)(?:\.[^.]+)?$/i;
const SKIP_DIRS = new Set(['.git', '.jj', '.dolt', 'node_modules', '.venv', '__pycache__', '.next', 'dist', 'build', '.cache']);

// Index this snapshot only. Keep registry insertion order, including entries
// added earlier in this publish. Legacy IDs may themselves contain '@'.
function assetIndex(locations, projectId) {
  const project = projectId + ':';
  const buckets = new Map();
  function add(key) {
    if (!key.startsWith(project)) return;
    const at = key.indexOf('@', project.length);
    if (at < 0) return;
    const prefix = key.slice(0, at + 1);
    if (!buckets.has(prefix)) buckets.set(prefix, []);
    buckets.get(prefix).push(key);
  }
  for (const key of Object.keys(locations)) add(key);
  return {
    lookup(id) {
      const prefix = project + id + '@';
      const short = prefix.slice(0, prefix.indexOf('@', project.length) + 1);
      const keys = buckets.get(short) || [];
      return short === prefix ? keys : keys.filter(key => key.startsWith(prefix));
    },
    set(key, value) {
      if (!Object.hasOwn(locations, key)) add(key);
      locations[key] = value;
    }
  };
}

class CatalogRegistry {
  constructor(stateDir, customDir = null) {
    this.dir = customDir || process.env.NAS_CATALOG_DIR || path.join(stateDir, 'nas-catalog');
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'catalog-registry.json');
  }

  load() {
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
    let index, scratch;

    for (const a of assets) {
      if (!a || !a.id) throw Error('자료 항목에 id가 필요합니다.');
      const fullPath = a.fullPath || (materialsDir ? path.resolve(materialsDir, a.path) : path.resolve(a.path));
      const stat = fs.existsSync(fullPath) && fs.statSync(fullPath);
      if (!stat || !stat.isFile()) throw Error('자료 파일을 찾을 수 없습니다: ' + fullPath);
      scratch ??= Buffer.allocUnsafe(256 * 1024);
      const hash = hashFile(fullPath, scratch);
      preserveCatalogAsset(this.dir, fullPath, hash, scratch);

      // Check existing versions of this asset_id for identical hash (file moved vs content changed)
      index ??= assetIndex(db.assetLocations, projectId);
      const prevVersions = index.lookup(a.id);
      const sameKey = prevVersions.find(key => db.assetLocations[key].sha256 === hash);
      const sameContent = sameKey && db.assetLocations[sameKey];
      let assetVersion;
      if (sameContent) {
        assetVersion = sameContent.version;
        // File content unchanged -> update location registry only (don't mint duplicate version!)
        index.set(`${projectId}:${a.id}@${assetVersion}`, {
          ...sameContent,
          location: fullPath,
          hostname,
          relPath: a.path || path.basename(fullPath),
          updated_at: new Date().toISOString()
        });
      } else {
        const nextNum = prevVersions.length + 1;
        assetVersion = a.version || ('v' + nextNum);
        if (db.assetLocations[projectId + ':' + a.id + '@' + assetVersion]) throw Error('이미 다른 내용을 가리키는 자료 버전입니다: '+assetVersion);
        index.set(`${projectId}:${a.id}@${assetVersion}`, {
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
        });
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

  // Read-only analyzer for existing projects: classifies code/Git vs AI reference materials vs suspected old backups.
  analyzeProject(folder, { largeThresholdBytes = 5 * 1024 * 1024, maxFiles = 20000 } = {}) {
    if (!folder || !fs.existsSync(folder)) throw Error('분석할 프로젝트 폴더가 존재하지 않습니다.');
    const real = fs.realpathSync(folder);
    // Count every result, but only retain the entries shown in the preview.
    function group() {
      return {
        count: 0, bytes: 0, items: [],
        preview(size) {
          this.count++;
          this.bytes += size;
          return this.items.length < 500;
        }
      };
    }
    const codeGit = group(), materials = group(), suspectedOld = group(), duplicates = group();
    const additions = new Set();
    const byHash = new Map();
    let totalBytes = 0, count = 0, truncated = false;

    let scratch;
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
        let hash;

        // Hash files <= 64 MiB for duplicate detection
        if (stat.size > 0 && stat.size <= 64 * 1024 * 1024) {
          try {
            scratch ??= Buffer.allocUnsafe(256 * 1024);
            hash = hashFile(full, scratch);
            const first = byHash.get(hash);
            if (first === undefined) byHash.set(hash, rel);
            else if (duplicates.preview(stat.size)) duplicates.items.push({ path: rel, duplicateOf: first, size: stat.size });
          } catch { /* ignore */ }
        }

        const group = OLD_NAME_RE.test(ent.name) ? suspectedOld :
          stat.size >= largeThresholdBytes || DATA_EXTS.has(ext) ? materials : codeGit;
        if (group === materials && additions.size < 30) {
          const slash = rel.indexOf('/');
          additions.add(slash < 0 ? '*' + path.extname(rel) : rel.slice(0, slash + 1));
        }
        if (!group.preview(stat.size)) continue;
        const item = { path: rel, size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() };
        if (hash) item.sha256 = hash;
        if (group === suspectedOld) item.reason = '파일명 패턴(구버전/백업/복사본 추정)';
        if (group === materials) item.reason = stat.size >= largeThresholdBytes ? `대용량(${(stat.size / 1048576).toFixed(1)} MiB)` : `자료/바이너리 확장자(${ext})`;
        group.items.push(item);
      }
    }
    walk(real);

    return {
      folder: real,
      readOnlyPreview: true,
      truncated,
      summary: {
        totalFiles: count,
        totalBytes,
        codeGitFiles: codeGit.count,
        codeGitBytes: codeGit.bytes,
        materialsFiles: materials.count,
        materialsBytes: materials.bytes,
        suspectedOldFiles: suspectedOld.count,
        suspectedOldBytes: suspectedOld.bytes,
        exactDuplicateFiles: duplicates.count,
        duplicateBytes: duplicates.bytes
      },
      codeGit: codeGit.items,
      materials: materials.items,
      suspectedOld: suspectedOld.items,
      duplicates: duplicates.items,
      suggestedLayout: {
        gitRepo: real,
        materialsLibrary: `<NAS>/materials/<project_id>/`,
        gitignoreAdditions: [...additions]
      }
    };
  }
}

module.exports = { CatalogRegistry, sha256File, validateGitArg };
