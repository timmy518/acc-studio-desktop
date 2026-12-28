'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');
const os = require('node:os');
const crypto = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const store = require('../studio/core/studio-objects');
const { sensitive } = require('../versions/version-inputs');

const prefix = 'backup-materials/';
const defaultCatalog = 'nas-catalog/catalog-registry.json';
const projectId = /^[\w-]{1,100}$/;
const digest = /^[a-f0-9]{64}$/;

const reserved = new Set(['__proto__', 'constructor', 'prototype']);
function checkProjectId(id) {
  if (typeof id !== 'string' || !projectId.test(id) || reserved.has(id)) throw Error(T('잘못된 등록 프로젝트 식별자'));
}

function localPath(relative) {
  if (typeof relative !== 'string' || relative.split('/').some(s => !s || s === '.' || s === '..' ||
      /[\\:\x00-\x1f<>|"?*]|[ .]$/.test(s) || /^(?:con|nul|prn|aux|(?:lpt|com)[1-9])(?:\.|$)/i.test(s))) {
    throw Error(T('잘못된 자료 상대 경로'));
  }
  return relative.split('/');
}

// One scratch buffer per synchronous operation, never shared across backups.
function materialHasher() {
  let buffer;
  return file => {
    buffer ??= Buffer.allocUnsafe(256 * 1024);
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file,'r');
    try {
      let n;
      while ((n = fs.readSync(fd,buffer,0,buffer.length,null)) > 0) hash.update(buffer.subarray(0,n));
    } finally { fs.closeSync(fd); }
    return hash.digest('hex');
  };
}

function inside(root, file) {
  const r = path.relative(root,file);
  return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep);
}

function table(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function captureMaterials({stateDir, sqliteFile, catalogDir, libraryDir, areaDir, stageDir, outputFile, addTree, addFile, watch = () => {}}) {
  const db = new DatabaseSync(sqliteFile,{readOnly:true});
  const roots = [], catalogs = new Map(), objects = new Map(), host = os.hostname();
  const fileHash = materialHasher();
  const manifest = {version:1, library:null, projects:[], catalogs:[], projectInputs:[]};
  // Older inventory callbacks copy every file. For those, register directories
  // from an empty template and pass only public material files to addFile.
  let empty;
  function addMaterialsTree(target, dir) {
    watch(dir);
    empty ||= fs.mkdtempSync(path.join(stageDir, 'empty-materials-'));
    addTree(target, empty);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (sensitive(entry.name)) continue;
      const full = path.join(dir, entry.name), rel = target + '/' + entry.name;
      const st = fs.lstatSync(full);
      if (st.isDirectory()) addMaterialsTree(rel, full);
      else if (st.isFile()) addFile(rel, full);
      else throw Error(T('자료 링크는 백업할 수 없습니다: {0}', rel));
    }
    watch(dir);
  }
  const assignTree = (source, name) => {
    if (fs.lstatSync(source).isSymbolicLink() || !fs.statSync(source).isDirectory()) throw Error(T('자료 폴더를 확인하세요: {0}', source));
    const real = fs.realpathSync(source);
    if (inside(real, path.resolve(outputFile)) || inside(real,stageDir)) throw Error(T('자료 폴더 바깥에 백업 파일·임시 폴더를 두세요: {0}', source));
    const parent = roots.find(r => inside(r.real, real));
    if (parent) return [parent.name, path.relative(parent.real,real).split(path.sep).join('/')].filter(Boolean).join('/');
    const target = prefix + (name || ('roots/' + roots.length));
    if (addTree.length >= 3) addTree(target, real, sensitive);
    else addMaterialsTree(target, real);
    roots.push({real,name:target});
    return target;
  };

  function addCatalog(dir, primary) {
    const absolute = fs.realpathSync(dir);
    const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
    if (catalogs.has(key)) return catalogs.get(key);
    const rel = primary ? defaultCatalog : prefix + 'catalogs/' + catalogs.size + '/catalog-registry.json';
    const source = path.join(absolute,'catalog-registry.json');
    let registry = {};
    if (fs.existsSync(source)) {
      const stage = primary && fs.existsSync(path.join(stageDir,'catalog-registry.json')) ?
        path.join(stageDir,'catalog-registry.json') : path.join(stageDir,'materials-registry-' + catalogs.size + '.json');
      watch(source);
      if (!fs.existsSync(stage)) fs.copyFileSync(source,stage);
      watch(source);
      registry = JSON.parse(fs.readFileSync(stage,'utf8'));
      if (!primary) addFile(rel,stage);
    }
    const entry = {relative:rel,roots:[],assets:[],present:fs.existsSync(source)};
    catalogs.set(key, {entry,registry,dir:absolute});
    manifest.catalogs.push(entry);
    return catalogs.get(key);
  }

  const catalogAssets = (registry, entry, dir) => {
    const byKey = new Map(Object.entries(registry.assetLocations || {}));
    for (const [id, proj] of Object.entries(registry.projects || {})) {
      for (const version of proj.catalogs || []) {
        for (const a of version.assets || []) {
          const key = id + ':' + a.asset_id + '@' + a.version;
          const known = byKey.get(key);
          if (known && known.sha256 !== a.sha256) throw Error(T('같은 자료 버전의 해시가 일치하지 않습니다: {0}', key));
          if (!known) byKey.set(key, {...a,project_id:id,asset_id:a.asset_id,relPath:a.path});
        }
      }
    }
    for (const [key, a] of byKey) {
      if ([a.relPath, a.location].some(file => typeof file === 'string' && file.split(/[\\/]/).some(sensitive))) continue;
      if (!digest.test(a.sha256)) throw Error(T('등록 자료 해시 오류: {0}', key));
      let relative = objects.get(a.sha256);
      if (!relative) {
        const root = registry.projects?.[a.project_id]?.materials_paths?.[host];
        const local = root && a.relPath && path.resolve(root,a.relPath);
        const sources = [path.join(dir,'material-objects',a.sha256), a.location, local && inside(root,local) ? local : null].filter(Boolean);
        for (const filename of sources) {
          if (!fs.existsSync(filename) || !fs.lstatSync(filename).isFile()) continue;
          const real = fs.realpathSync(filename);
          if (fileHash(real) !== a.sha256) continue;
          const tree = roots.find(r=>inside(r.real,real));
          relative = tree ? tree.name+'/'+path.relative(tree.real,real).split(path.sep).join('/') : prefix+'versions/'+a.sha256;
          if (!tree) {
            const staged = path.join(stageDir,'material-'+a.sha256);
            fs.copyFileSync(real,staged,fs.constants.COPYFILE_EXCL);
            if (fileHash(staged) !== a.sha256) throw Error(T('복사 중 자료가 변경되었습니다: {0}', key));
            addFile(relative,staged);
          }
          break;
        }
        if (!relative) {
          const packed = table(db,'object_parts') && db.prepare('SELECT 1 FROM object_parts WHERE hash=?').get(a.sha256);
          const inline = table(db,'objects') && db.prepare('SELECT 1 FROM objects WHERE hash=?').get(a.sha256);
          if (!packed && !inline) throw Error(T('원본 자료 버전을 찾을 수 없어 백업할 수 없습니다: {0} ({1})', key, a.sha256));
          relative = prefix+'versions/'+a.sha256;
          const file = path.join(stageDir,'material-'+a.sha256);
          if (!packed && !table(db,'object_parts')) {
            fs.writeFileSync(file,db.prepare('SELECT body FROM objects WHERE hash=?').get(a.sha256).body,{flag:'wx'});
          } else store.restore(db,a.sha256,file);
          if (fileHash(file) !== a.sha256) throw Error(T('저장된 자료 해시 불일치: {0}', key));
          addFile(relative,file);
        }
        objects.set(a.sha256,relative);
      }
      entry.assets.push({key,relative,sha256:a.sha256, ...(Object.hasOwn(registry.assetLocations || {},key) ? {} : {record:a})});
    }
  };

  try {
    const importedLibrary = path.join(stateDir,'backup-materials','library');
    const haveImported = fs.existsSync(importedLibrary);
    if (haveImported && libraryDir && path.relative(fs.realpathSync(importedLibrary),fs.realpathSync(libraryDir)) !== '') {
      throw Error(T('복원한 공용 자료와 활성 자료 경로가 다릅니다. 자료를 한 경로로 통합한 뒤 백업하세요.'));
    }
    const library = libraryDir || (haveImported ? importedLibrary : null);
    if (library) manifest.library = assignTree(library,'library');
    const defDir = catalogDir || path.join(stateDir,'nas-catalog');
    if (fs.existsSync(defDir) || catalogDir) addCatalog(defDir,true);
    const rows = table(db,'registered_projects') ? db.prepare('SELECT project_id,folder,materials_dir,nas_catalog_dir FROM registered_projects').all() : [];
    const projectFolders = new Set(), byFolder = new Map();
    const folderKey = folder => process.platform === 'win32' ? folder.toLowerCase() : folder;
    for (const r of rows) {
      checkProjectId(r.project_id);
      const p = {id:r.project_id};
      if (r.materials_dir) p.tree = assignTree(r.materials_dir);
      else if (manifest.library && fs.existsSync(path.join(library,r.project_id))) p.tree = manifest.library + '/' + r.project_id;
      if (r.nas_catalog_dir) p.catalog = addCatalog(r.nas_catalog_dir,false).entry.relative;
      manifest.projects.push(p);
      const folder = path.resolve(r.folder);
      projectFolders.add(folder);
      const key = folderKey(folder);
      if (!byFolder.has(key)) byFolder.set(key, r); // First registration wins as in Array.find.
    }
    for (const {entry,registry} of catalogs.values()) {
      for (const [id,p] of Object.entries(registry.projects || {})) {
        const source = p.materials_paths?.[host];
        if (source) entry.roots.push({id,tree:assignTree(source)});
      }
    }
    for (const {entry,registry,dir} of catalogs.values()) catalogAssets(registry,entry,dir);
    const area = areaDir;
    if (area) for (const e of fs.readdirSync(area,{withFileTypes:true})) if (e.isDirectory()) projectFolders.add(path.join(area,e.name));
    // Imported project data stays portable even before the code checkout is rebuilt on this device.
    const restoredIndex = path.join(stateDir,'backup-materials','project-inputs.json');
    const archivedProjects = new Map();
    if (fs.existsSync(restoredIndex)) {
      for (const row of JSON.parse(fs.readFileSync(restoredIndex,'utf8'))) {
        if (!/^backup-materials\/project-inputs\/[0-9]+$/.test(row.relative)) throw Error(T('잘못된 복원 프로젝트 자료 목록'));
        archivedProjects.set(path.resolve(row.folder),row);
        projectFolders.add(path.resolve(row.folder));
      }
    }
    for (const folder of projectFolders) {
      const source = path.join(folder,'work-context.json');
      const registered = byFolder.get(folderKey(path.resolve(folder)));
      let conf, root = folder;
      if (fs.existsSync(source)) {
        if (!fs.lstatSync(source).isFile()) throw Error(T('프로젝트 자료 선언 파일이 일반 파일이 아닙니다.'));
        watch(source);
        conf = JSON.parse(fs.readFileSync(source,'utf8').replace(/^\uFEFF/,''));
        watch(source);
      } else if (!fs.existsSync(folder)) {
        const previous = archivedProjects.get(folder);
        if (!previous) throw Error(T('프로젝트 내부 자료 확인에 필요한 등록 폴더가 없습니다: {0}', folder));
        root = path.join(stateDir,...localPath(previous.relative));
        conf = {project_id:previous.projectId, materials:previous.files.map(file=>({path:file}))};
      } else conf = {};
      const refs = (conf.materials || []).filter(r=>(r.source || 'project') === 'project');
      if (!refs.length && !registered && !archivedProjects.has(folder)) continue;
      const slot = prefix+'project-inputs/'+manifest.projectInputs.length;
      const paths = new Set();
      for (const r of refs) {
        const parts = localPath(r.path);
        if (parts.some(sensitive)) continue;
        let file = root;
        for (const s of parts) {
          file = path.join(file,s);
          if (fs.lstatSync(file).isSymbolicLink()) throw Error(T('자료 링크는 백업할 수 없습니다: {0}', r.path));
        }
        if (!fs.statSync(file).isFile()) throw Error(T('프로젝트 자료 파일을 찾을 수 없습니다: {0}', r.path));
        if (!paths.has(r.path)) addFile(slot+'/'+r.path,file);
        paths.add(r.path);
      }
      manifest.projectInputs.push({folder, projectId:conf.project_id || registered?.project_id || null, relative:slot, files:[...paths]});
    }
    return manifest;
  } finally { db.close(); }
}

function restoreMaterials({targetDir, destination, manifest}) {
  if (!manifest) return;
  if (manifest.version !== 1) throw Error(T('지원하지 않는 자료 백업 형식'));
  for (const p of manifest.projects) checkProjectId(p.id);
  for (const p of manifest.projectInputs) if (p.projectId != null) checkProjectId(p.projectId);
  for (const c of manifest.catalogs) {
    for (const root of c.roots) checkProjectId(root.id);
    for (const a of c.assets) {
      if (typeof a.key !== 'string' || reserved.has(a.key)) throw Error(T('잘못된 복원 프로젝트 자료 목록'));
      if (a.record?.project_id != null) checkProjectId(a.record.project_id);
    }
  }
  const finalDir = destination || targetDir;
  function located(rel, root=targetDir) {
    if (rel !== defaultCatalog && !rel?.startsWith(prefix)) throw Error(T('잘못된 자료 복원 경로'));
    return path.join(root,...localPath(rel));
  }
  const final = rel=>located(rel,finalDir);
  const fileHash = materialHasher();
  const host = os.hostname(), checked = new Set();
  for (const c of manifest.catalogs) {
    let registry = {};
    if (c.present) registry = JSON.parse(fs.readFileSync(located(c.relative),'utf8'));
    else fs.mkdirSync(path.dirname(located(c.relative)),{recursive:true});
    for (const id of Object.keys(registry.projects || {})) checkProjectId(id);
    for (const [key, asset] of Object.entries(registry.assetLocations || {})) {
      if (reserved.has(key)) throw Error(T('잘못된 복원 프로젝트 자료 목록'));
      if (asset?.project_id != null) checkProjectId(asset.project_id);
    }
    for (const {id,tree} of c.roots) {
      if (!Object.hasOwn(registry.projects || {}, id)) throw Error(T('잘못된 등록 프로젝트 식별자'));
      if (!fs.statSync(located(tree)).isDirectory()) throw Error(T('복원 자료 폴더 확인 실패'));
      registry.projects[id].materials_paths[host] = final(tree);
    }
    for (const a of c.assets) {
      const file = located(a.relative), check = a.relative + ':' + a.sha256;
      if (!checked.has(check) && fileHash(file) !== a.sha256) throw Error(T('복원한 자료 버전 해시 불일치: {0}', a.key));
      checked.add(check);
      registry.assetLocations ||= {};
      const record = Object.hasOwn(registry.assetLocations, a.key) ? registry.assetLocations[a.key] : a.record;
      registry.assetLocations[a.key] = {...record,hostname:host,location:final(a.relative)};
    }
    if (c.roots.length || c.assets.length) fs.writeFileSync(located(c.relative),JSON.stringify(registry,null,2)+'\n','utf8');
  }
  if (manifest.projects.length) {
    const db = new DatabaseSync(path.join(targetDir,'work-versions.sqlite'));
    try {
      db.exec('BEGIN');
      let updateTree, updateCatalog;
      for (const p of manifest.projects) {
        if (p.tree) {
          if (!fs.statSync(located(p.tree)).isDirectory()) throw Error(T('등록 자료 복원 폴더 누락'));
          updateTree ??= db.prepare('UPDATE registered_projects SET materials_dir=? WHERE project_id=?');
          updateTree.run(final(p.tree),p.id);
        }
        if (p.catalog) {
          updateCatalog ??= db.prepare('UPDATE registered_projects SET nas_catalog_dir=? WHERE project_id=?');
          updateCatalog.run(path.dirname(final(p.catalog)),p.id);
        }
      }
      db.exec('COMMIT');
    } finally { db.close(); }
  }
  const inputs = manifest.projectInputs.map(p=>({...p,restoredFrom:final(p.relative)}));
  if (inputs.length) {
    fs.mkdirSync(path.join(targetDir,'backup-materials'),{recursive:true});
    fs.writeFileSync(path.join(targetDir,'backup-materials','project-inputs.json'),JSON.stringify(inputs,null,2)+'\n',{flag:'wx'});
  }
  return {projectInputs:inputs, library:manifest.library ? final(manifest.library) : null};
}

module.exports = {captureMaterials,restoreMaterials};
