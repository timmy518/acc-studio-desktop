'use strict';
// Encrypted Offsite Backup & Restore Rehearsal for Agent VCS state (work-versions.sqlite + NAS catalog + native Dolt history).
// Uses pure Node built-ins (AES-256-GCM + scryptSync + gzip + SQLite VACUUM INTO live hot backup).
// Passphrase is NEVER written to disk.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { T } = require('../server/i18n');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { findBin } = require('../studio/ops/studio-bins');

const MAGIC = Buffer.from('AGBK01\0\0'); // 8-byte header magic
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;

const sha256Buf = buf => crypto.createHash('sha256').update(buf).digest('hex');

function deriveKey(passphrase, salt) {
  if (typeof passphrase !== 'string' || passphrase.length < 8) {
    throw Error(T('백업 암호(passphrase)는 8자 이상이어야 합니다.'));
  }
  return crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
}

const MAGIC_V2 = Buffer.from('AGBK02\0\0');
const MAGIC_V3 = Buffer.from('AGBK03\0\0'); // Unencrypted integrity-checked archive (for pre-authenticated mounted NAS)
const BLOCK = 1024 * 1024;
const MAX_HEADER = 32 * 1024 * 1024;
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

function writeAll(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const n = fs.writeSync(fd,buffer,offset,buffer.length-offset);
    if (n < 1) throw Error(T('백업 쓰기 실패'));
    offset += n;
  }
}

function readAt(fd, size, position, buffer = Buffer.allocUnsafe(size)) {
  let n = 0;
  while (n < size) {
    const got = fs.readSync(fd,buffer,n,size-n,position+n);
    if (!got) throw Error(T('백업 파일이 예상보다 짧습니다.'));
    n += got;
  }
  return buffer.length === size ? buffer : buffer.subarray(0,size);
}

// Group small length fields, compressed blocks and digests before hashing/encryption and I/O.
// Large blocks go directly to the sink. The sink consumes its input synchronously.
const IO_BATCH = 256 * 1024;
function batchedWriter(sink) {
  const pending = Buffer.allocUnsafe(IO_BATCH);
  let used = 0;
  function flush() {
    if (used) sink(pending.subarray(0,used));
    used = 0;
  }
  function emit(bytes) {
    if (used + bytes.length > IO_BATCH) flush();
    if (bytes.length >= IO_BATCH) return sink(bytes);
    used += bytes.copy(pending,used);
  }
  return {emit,flush};
}

function writeArchive(outputFile, passphrase, entries, doltRepos, scope, validateSources, { encrypt = true } = {}) {
  const createdAt = new Date().toISOString();
  const files = entries.map(({path,size,mode})=>({path,size,mode}));
  const formatId = encrypt ? 'agentchat-vcs-backup-v2' : 'agentchat-vcs-backup-v3';
  const meta = Buffer.from(JSON.stringify({format:formatId,createdAt,
    hostname:os.hostname(),files,fileCount:files.length,doltRepos,scope}));
  if (meta.length > MAX_HEADER) throw Error(T('파일 목록이 너무 큽니다.'));
  const salt = encrypt ? crypto.randomBytes(SALT_LEN) : null;
  const iv = encrypt ? crypto.randomBytes(IV_LEN) : null;
  const cipher = encrypt ? crypto.createCipheriv('aes-256-gcm',deriveKey(passphrase,salt),iv) : null;
  const archiveSha = encrypt ? null : crypto.createHash('sha256');
  const out = path.resolve(outputFile);
  fs.mkdirSync(path.dirname(out),{recursive:true});
  const tmp = out + '.tmp-' + crypto.randomUUID();
  try {
    const fd = fs.openSync(tmp,'wx',0o600);
    try {
      const {emit,flush} = batchedWriter(encrypt
        ? (buffer => writeAll(fd,cipher.update(buffer)))
        : (buffer => { archiveSha.update(buffer); writeAll(fd,buffer); }));
      if (encrypt) writeAll(fd,Buffer.concat([MAGIC_V2,salt,iv]));
      else writeAll(fd,MAGIC_V3);
      emit(u32(meta.length));
      emit(meta);
      let sourceBlock;
      for (const [i,entry] of entries.entries()) {
        const sha = crypto.createHash('sha256');
        const put = chunk => {
          sha.update(chunk);
          const zipped = zlib.deflateRawSync(chunk,{level:3});
          emit(u32(zipped.length));
          emit(zipped);
        };
        if (typeof entry.load === 'function') {
          // A content pack entry: the bytes come from a database row, one entry in memory at a time.
          const raw = entry.load();
          if (!raw || typeof raw.byteLength !== 'number') throw Error(T('백업 조각을 읽지 못했습니다: {0}', entry.path));
          const data = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
          if (data.length !== entry.size) throw Error(T('백업 중 조각 크기가 변경되었습니다: {0}', entry.path));
          for (let pos = 0; pos < entry.size; pos += BLOCK) put(data.subarray(pos, Math.min(entry.size, pos + BLOCK)));
        } else {
          const src = fs.openSync(entry.fullPath,'r');
          try {
            // put consumes the source bytes before the next read, even with batched output.
            if (entry.size >= BLOCK) sourceBlock ||= Buffer.allocUnsafe(BLOCK);
            for (let pos = 0; pos < entry.size; pos += BLOCK) put(readAt(src,Math.min(BLOCK,entry.size-pos),pos,sourceBlock));
            if (fs.fstatSync(src).size !== entry.size) throw Error(T('백업 중 원본 크기가 변경되었습니다.'));
          } finally { fs.closeSync(src); }
        }
        const digest = sha.digest();
        emit(digest);
        files[i].sha256 = digest.toString('hex');
      }
      flush();
      if (encrypt) {
        writeAll(fd,cipher.final());
        writeAll(fd,cipher.getAuthTag());
      } else {
        writeAll(fd,archiveSha.digest());
      }
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    validateSources();
    try { fs.linkSync(tmp,out); }
    catch (e) {
      if (!['EPERM','EACCES','ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS','EINVAL'].includes(e.code)) throw e;
      fs.copyFileSync(tmp,out,fs.constants.COPYFILE_EXCL);
    }
    return {ok:true,format:encrypt?2:3,encrypted:!!encrypt,backupFile:out,encryptedBytes:fs.statSync(out).size,fileCount:files.length,files,createdAt,trigger:scope.trigger};
  } finally { fs.rmSync(tmp,{force:true}); }
}

// Reads one entry's blocks through `read` (the archive's sequential reader), hands each block to `sink`
// and checks the entry's SHA-256 at its end.
function readEntry(read, item, sink) {
  const sha = crypto.createHash('sha256');
  for (let offset = 0; offset < item.size; offset += BLOCK) {
    const size = Math.min(BLOCK,item.size-offset), storedSize = read(4).readUInt32LE();
    if (!storedSize || storedSize > BLOCK+65536) throw Error(T('잘못된 백업 블록 크기'));
    const bytes = zlib.inflateRawSync(read(storedSize),{maxOutputLength:size, chunkSize:Math.max(64,size+1)});
    if (bytes.length !== size) throw Error(T('잘못된 백업 블록 길이'));
    sha.update(bytes);
    sink(bytes);
  }
  const digest = sha.digest();
  if (!digest.equals(read(32))) throw Error(T('체크섬 불일치: {0}', item.path));
  return digest.toString('hex');
}
const MAX_BUFFERED_ENTRY = 64 * 1024 * 1024;
function entryReaders(read) {
  // Verify even unused rows, without assembling a copy of their bodies.
  function readRow(item, collect) {
    if (!Number.isSafeInteger(item.size) || item.size < 0 || item.size > MAX_BUFFERED_ENTRY) throw Error(T('잘못된 백업 항목 크기'));
    let body;
    let offset = 0;
    const sha256 = readEntry(read, item, bytes => {
      if (!collect) return;
      if (bytes.length === item.size) body = bytes;
      else {
        body ||= Buffer.allocUnsafe(item.size);
        offset += bytes.copy(body, offset);
      }
    });
    return {body: collect ? body || Buffer.alloc(0) : null, sha256};
  }
  return {
    extract(item,dest) {
      if (!Number.isSafeInteger(item.size) || item.size < 0) throw Error(T('잘못된 백업 항목 크기'));
      const output = fs.openSync(dest,'wx',0o600);
      try { return readEntry(read, item, bytes => writeAll(output,bytes)); }
      finally { fs.closeSync(output); }
    },
    extractBuffer(item) { return readRow(item,true).body; },
    readRow
  };
}

// First pass always authenticates the entire file before trusting lengths or decompressing.
function checkRange(fd, start, end, check) {
  const block = Buffer.allocUnsafe(Math.min(BLOCK,end-start));
  for (let pos = start; pos < end; pos += BLOCK) check.update(readAt(fd,Math.min(BLOCK,end-pos),pos,block));
}

function readArchive(fd, start, end, dec, before) {
  let pos = start;
  const empty = Buffer.alloc(0);
  let pending = empty;
  // Keep the header reads exact: callers checking a published copy may only open and close it.
  let batch = 0;
  const read = n => {
    if (n < 0 || pos+n > end) throw Error(T('백업 항목의 길이가 올바르지 않습니다.'));
    if (pending.length < n) {
      const at = pos + pending.length;
      // Read the length first so large blocks can be read directly in one call.
      const ahead = n === 4 ? 0 : batch;
      const block = readAt(fd, Math.min(end-at, Math.max(ahead,n-pending.length)), at);
      const next = dec ? dec.update(block) : block;
      pending = pending.length ? Buffer.concat([pending,next]) : next;
    }
    if (pending.length === n) {
      const bytes = pending;
      pending = empty;
      pos += n;
      return bytes;
    }
    const bytes = pending.subarray(0,n);
    pending = pending.subarray(n);
    pos += n;
    return bytes;
  };
  const headerSize = read(4).readUInt32LE();
  if (!headerSize || headerSize > MAX_HEADER) throw Error(T('잘못된 백업 파일 목록'));
  const bundle = JSON.parse(read(headerSize).toString('utf8'));
  const format = dec ? 'agentchat-vcs-backup-v2' : 'agentchat-vcs-backup-v3';
  if (bundle.format !== format || !Array.isArray(bundle.files) ||
      bundle.files.length !== bundle.fileCount || !bundle.fileCount) throw Error(T('잘못된 백업 파일 목록'));
  batch = IO_BATCH;
  return {
    bundle,
    ...entryReaders(read),
    finish(){
      if (pos !== end) throw Error(T('예상 밖의 백업 데이터'));
      dec?.final();
      // Also reject in-place edits to bytes already in the read-ahead window.
      const after = fs.fstatSync(fd,{bigint:true});
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs) throw Error(T('체크섬 불일치: 백업 파일이 변조·손상되었습니다.'));
    },
    close(){ fs.closeSync(fd); }
  };
}

function openArchive(file, passphrase) {
  const fd = fs.openSync(file,'r');
  // Hold this descriptor through both passes so concurrent replacement cannot change the archive.
  let keepOpen = false;
  try {
    const magic = readAt(fd,8,0);
    if (magic.equals(MAGIC)) return openLegacyArchive(file,passphrase);
    if (magic.equals(MAGIC_V3)) {
      const before = fs.fstatSync(fd,{bigint:true});
      const start = 8, end = Number(before.size) - 32;
      if (end <= start) throw Error(T('백업 파일이 잘렸습니다.'));
      const expectedSha = readAt(fd,32,end);
      const check = crypto.createHash('sha256');
      checkRange(fd,start,end,check);
      if (!crypto.timingSafeEqual(check.digest(),expectedSha)) throw Error(T('체크섬 불일치: 백업 파일이 변조·손상되었습니다.'));
      const archive = readArchive(fd,start,end,null,before);
      keepOpen = true;
      return archive;
    }
    if (!magic.equals(MAGIC_V2)) throw Error(T('올바른 백업 파일이 아닙니다.'));
    const salt = readAt(fd,SALT_LEN,8), iv = readAt(fd,IV_LEN,8+SALT_LEN);
    const before = fs.fstatSync(fd,{bigint:true});
    const start = 8+SALT_LEN+IV_LEN, end = Number(before.size)-TAG_LEN;
    if (end <= start) throw Error(T('백업 파일이 잘렸습니다.'));
    const key = deriveKey(passphrase,salt), tag = readAt(fd,TAG_LEN,end);
    const decoder = () => {
      const dec = crypto.createDecipheriv('aes-256-gcm',key,iv);
      dec.setAuthTag(tag);
      return dec;
    };
    // Authenticate before allocating from headers or calling a decompressor, then verify again on extraction.
    const check = decoder();
    checkRange(fd,start,end,check);
    try { check.final(); } catch { throw Error(T('백업 복호화 실패: 암호나 백업 파일을 확인하세요.')); }
    const archive = readArchive(fd,start,end,decoder(),before);
    keepOpen = true;
    return archive;
  } finally { if (!keepOpen) fs.closeSync(fd); }
}

const validProject = /^[a-f0-9]{12}$/;
const validDb = /^[a-zA-Z][a-zA-Z0-9_-]{0,48}$/;
const { pathToFileURL } = require('node:url');

function safeParts(rel) {
  if (typeof rel !== 'string' || rel.length > 1024) throw Error(T('잘못된 백업 경로'));
  const parts = rel.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[\\:\x00-\x1f<>|"?*]|[ .]$/.test(p) ||
      /^(?:con|nul|prn|aux|(?:lpt|com)[1-9])(?:\.|$)/i.test(p))) throw Error(T('잘못된 백업 경로'));
  return parts;
}

function doltRunner(scratch) {
  const bin = findBin('dolt');
  if (!bin) throw Error(T('Dolt 백업 및 복원에는 Dolt CLI가 필요합니다.'));
  const config = fs.mkdtempSync(path.join(scratch, 'dolt-config-'));
  const env = {...process.env, DOLT_DISABLE_EVENT_FLUSH:'1',DOLT_ROOT_PATH:config, HOME:config, USERPROFILE:config, DOLT_CLI_NO_PAGER:'1', NO_COLOR:'1'};
  const run = (cwd, args) => execFileSync(bin,args,{cwd,env,encoding:'utf8',windowsHide:true,timeout:120000,stdio:['ignore','pipe','pipe']});
  run(config,['config','--global','--add','metrics.disabled','true']);
  run(config,['config','--global','--add','user.name','Work Versions Backup']);
  run(config,['config','--global','--add','user.email','backup@localhost']);
  return run;
}

function captureDolt(stateDir, scratch, addFile) {
  const root = path.join(stateDir,'dolt'), repos = [];
  if (!fs.existsSync(root)) return repos;
  let run;
  function include(dir, prefix) {
    for (const e of fs.readdirSync(dir,{withFileTypes:true})) {
      const full = path.join(dir,e.name), rel = prefix + '/' + e.name;
      if (e.isDirectory()) include(full,rel);
      else if (e.isFile()) addFile(rel,full);
      else throw Error(T('지원하지 않는 Dolt 백업 항목: {0}', rel));
    }
  }
  for (const project of fs.readdirSync(root,{withFileTypes:true})) {
    if (!project.isDirectory() || !validProject.test(project.name)) throw Error(T('Dolt 프로젝트 디렉터리를 확인하세요.'));
    for (const db of fs.readdirSync(path.join(root,project.name),{withFileTypes:true})) {
      const dir = path.join(root,project.name,db.name);
      if (!db.isDirectory() || !validDb.test(db.name) || !fs.existsSync(path.join(dir,'.dolt'))) throw Error(T('Dolt DB 확인 필요: {0}', db.name));
      run ||= doltRunner(scratch);
      const rel = 'dolt-backups/' + project.name + '/' + db.name;
      const target = path.join(scratch,rel);
      fs.mkdirSync(target,{recursive:true});
      run(dir,['backup','sync-url',pathToFileURL(target).href]);
      if (!fs.statSync(path.join(target,'manifest')).isFile()) throw Error(T('Dolt 백업 manifest가 없습니다.'));
      include(target,rel);
      repos.push({project:project.name,db:db.name});
    }
  }
  return repos;
}

// Gathers everything a backup holds into stageDir: a VACUUM INTO copy of the work DB, the catalog, Dolt, materials,
// jj, project-git and (when `records` is given) the chat records. With deferDb the DB copy is staged but not added,
// so an incremental point can take the content rows out first (backup-incremental.js). outputFiles are the places
// the result will be written; no source folder may contain them.
function stageBackup({ stateDir, stageDir, outputFiles, catalogDir, libraryDir, areaDir, records = null, deferDb = false }) {
  if (!stateDir || !fs.existsSync(stateDir)) throw Error(T('백업할 state 폴더가 존재하지 않습니다.'));
  const outputs = [].concat(outputFiles || []).filter(Boolean);
  if (!outputs.length) throw Error(T('백업 출력 파일 경로(outputFile)를 지정하세요.'));
  const realState = fs.realpathSync(stateDir);
  if (process.env.AGENTS_STATE_DIR && path.resolve(process.env.AGENTS_STATE_DIR) === path.resolve(stateDir)) {
    catalogDir ??= process.env.NAS_CATALOG_DIR;
    libraryDir ??= process.env.WORK_VERSION_LIBRARY;
    areaDir ??= process.env.WORK_VERSION_AREA;
  }
  const inv = require('./backup-inventory')(stageDir,outputs,safeParts);
  const {addFile,addTree,watch} = inv;
  if (path.basename(path.dirname(realState)) === 'handoff') {
    const root = path.dirname(path.dirname(realState));
    if (!libraryDir && fs.existsSync(path.join(root,'materials'))) libraryDir = path.join(root,'materials');
    if (!areaDir && fs.existsSync(path.join(root,'projects'))) areaDir = path.join(root,'projects');
  }

  // 1. Atomic live hot backup of work-versions.sqlite via SQLite VACUUM INTO (WAL-safe!)
  const dbSrc = path.join(realState, 'work-versions.sqlite');
  if (!fs.existsSync(dbSrc)) throw Error(T('작업 기록 SQLite 데이터베이스가 없습니다.'));
  const dbFile = path.join(stageDir, 'work-versions.sqlite');
  {
    const db = new DatabaseSync(dbSrc, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=10000');
      db.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`);
    } finally {
      db.close();
    }
    // The copy is taken while this backup holds the writer lease; a restored database must not start out locked.
    const copy = new DatabaseSync(dbFile);
    try {
      if (copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='backup_lease'").get()) copy.exec('DELETE FROM backup_lease');
    } finally { copy.close(); }
    if (!deferDb) addFile('work-versions.sqlite', dbFile);
  }

  // 2. NAS Data Catalog registry JSON
  const catFile = path.join(catalogDir || path.join(realState,'nas-catalog'), 'catalog-registry.json');
  if (catalogDir) fs.statSync(catalogDir);
  if (fs.existsSync(catFile)) {
    const snapshot = path.join(stageDir,'catalog-registry.json');
    watch(catFile);
    fs.copyFileSync(catFile,snapshot);
    watch(catFile);
    addFile('nas-catalog/catalog-registry.json',snapshot);
  }

  // 3. Dolt backup snapshots (all branches, tags and working sets)
  const doltRepos = captureDolt(realState, stageDir, addFile);

  const options = {stateDir:realState,sqliteFile:dbFile,
    stageDir,catalogDir,libraryDir,areaDir,outputFile:outputs[0],addFile,addTree,watch};
  const materials = require('./backup-materials').captureMaterials(options);
  const jj = require('./backup-jj').captureJj(options);
  const gitDir = path.join(realState,'project-git');
  if (fs.existsSync(gitDir)) addTree('project-git',gitDir);
  // 4. Chat records (shared log, conversation names and settings, usage, step records, uploads): on a one-disk
  // setup they sit next to the work DB, so a backup that skips them would lose them with the disk.
  const recordInfo = records ? require('./backup-records').captureRecords({records, stageDir, addFile, safeParts}) : null;
  return {inv, dbFile, doltRepos, scope:{version:1,directories:inv.directories,materials,jj,...(recordInfo ? {records:recordInfo} : {})}};
}

function createEncryptedBackup({ stateDir, outputFile, passphrase = '', encryptArchive = true, catalogDir, libraryDir, areaDir, trigger = null, records = null }) {
  if (!stateDir || !fs.existsSync(stateDir)) throw Error(T('백업할 state 폴더가 존재하지 않습니다.'));
  if (!outputFile) throw Error(T('백업 출력 파일 경로(outputFile)를 지정하세요.'));
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-backup-stage-'));
  try {
    const staged = stageBackup({stateDir, stageDir, outputFiles:[outputFile], catalogDir, libraryDir, areaDir, records});
    return writeArchive(outputFile,passphrase,staged.inv.entries,staged.doltRepos,{...staged.scope,trigger},staged.inv.validateSources,{encrypt:encryptArchive!==false});
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 80 });
  }
}

function openLegacyArchive(backupFile,passphrase) {
  const raw = fs.readFileSync(backupFile);
  const minLen = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN + 1;
  if (raw.length < minLen || !raw.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw Error(T('올바른 암호화 백업 파일 형식이 아닙니다.'));
  }
  let off = MAGIC.length;
  const salt = raw.subarray(off, off + SALT_LEN); off += SALT_LEN;
  const iv = raw.subarray(off, off + IV_LEN); off += IV_LEN;
  const tag = raw.subarray(off, off + TAG_LEN); off += TAG_LEN;
  const enc = raw.subarray(off);

  const key = deriveKey(passphrase, salt);
  let gz;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    gz = Buffer.concat([decipher.update(enc), decipher.final()]);
  } catch {
    throw Error(T('백업 복호화 실패: 암호가 틀렸거나 백업 파일이 변조·손상되었습니다.'));
  }

  const bundle = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
  if (!bundle || bundle.format !== 'agentchat-vcs-backup-v1' || !Array.isArray(bundle.files)) {
    throw Error(T('지원하지 않는 백업 번들 버전입니다.'));
  }

  if (!bundle.files.length || bundle.files.length !== bundle.fileCount) throw Error(T('백업 파일 목록이 올바르지 않습니다.'));
  return {bundle,extract(f,dest){
    const data=Buffer.from(f.b64,'base64'), hash=sha256Buf(data);
    if(data.length!==f.size || hash!==f.sha256) throw Error(T('체크섬 불일치: {0}', f.path));
    fs.writeFileSync(dest,data,{flag:'wx',mode:0o600});
    return hash;
  },finish(){},close(){}};
}

// Also restores incremental points (backup-incremental.js): their work DB comes without content bodies, which are
// filled back from the location's content packs (storeDir, by default the `store` folder next to `points`).
function verifyAndRestoreBackup({ backupFile, passphrase, restoreDir = null, dryRun = true, storeDir = null }) {
  if (!backupFile || !fs.existsSync(backupFile)) throw Error(T('백업 파일을 찾을 수 없습니다: {0}', backupFile));
  if (!dryRun && !restoreDir) throw Error(T('새 복원 경로를 지정하세요.'));
  const destination = dryRun ? null : path.resolve(restoreDir);
  if (destination && fs.existsSync(destination)) throw Error(T('기존 경로는 덮어쓸 수 없습니다. 새 폴더를 지정하세요.'));
  if (destination) fs.mkdirSync(path.dirname(destination),{recursive:true});
  const scratch = fs.mkdtempSync(path.join(destination ? path.dirname(destination) : os.tmpdir(),'.ag-restore-'));
  const targetDir = path.join(scratch,'state');
  let archive;
  try {
    archive = openArchive(backupFile,passphrase);
    const bundle = archive.bundle;
    fs.mkdirSync(targetDir);
    const verifiedFiles = [], seen = new Set();
    const repos = bundle.doltRepos ?? [];
    if (!Array.isArray(repos)) throw Error(T('잘못된 Dolt 백업 목록'));
    const prefixes = new Set();
    for (const {project,db} of repos) {
      if (!validProject.test(project) || !validDb.test(db)) throw Error(T('잘못된 Dolt 백업 경로'));
      prefixes.add('dolt-backups/'+project+'/'+db);
    }
    const scope = bundle.scope;
    if (scope && (scope.version !== 1 || !Array.isArray(scope.directories))) throw Error(T('지원하지 않는 백업 범위'));
    const extended = parts => !!scope && ['backup-materials','jj','jj-workspaces','project-git','records'].includes(parts[0]);
    for (const dir of scope?.directories || []) {
      const parts = safeParts(dir);
      if (!extended(parts) || seen.has(dir.toLowerCase())) throw Error(T('잘못된 백업 폴더'));
      seen.add(dir.toLowerCase());
      fs.mkdirSync(path.join(targetDir,...parts),{recursive:true});
    }
    for (const f of bundle.files) {
      const parts = safeParts(f.path);
      const native = parts[0] === 'dolt-backups' && parts.length > 3 && prefixes.has(parts.slice(0,3).join('/'));
      const legacy = parts.length === 3 && parts[0] === 'dolt' && validProject.test(parts[1]) && /^[A-Za-z][A-Za-z0-9_-]*\.(sql|branches\.json)$/.test(parts[2]);
      if (!native && !legacy && !(parts.length >= 2 && extended(parts)) && !['work-versions.sqlite','nas-catalog/catalog-registry.json'].includes(f.path)) throw Error(T('알 수 없는 백업 항목'));
      const key = f.path.toLowerCase();
      if (seen.has(key)) throw Error(T('중복 백업 항목'));
      seen.add(key);
      const dest = path.join(native ? scratch : targetDir,...parts);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      const hash = archive.extract(f,dest);
      if (process.platform !== 'win32' && Number.isInteger(f.mode)) fs.chmodSync(dest,f.mode & 0o777);
      verifiedFiles.push({path:f.path,size:f.size,sha256:hash});
    }
    archive.finish();
    if (!seen.has('work-versions.sqlite')) throw Error(T('SQLite 파일이 누락되었습니다.'));
    const run = repos.length ? doltRunner(scratch) : null;
    for (const {project,db} of repos) {
      const saved = path.join(scratch,'dolt-backups',project,db);
      const parent = path.join(targetDir,'dolt',project);
      fs.mkdirSync(parent,{recursive:true});
      run(parent,['backup','restore',pathToFileURL(saved).href,db]);
      run(path.join(parent,db),['sql','-q','SELECT name, hash FROM dolt_branches']);
    }

    const dbFile = path.join(targetDir, 'work-versions.sqlite');
    let incremental = null;
    if (scope?.incremental) {
      const store = storeDir || path.join(path.dirname(path.dirname(path.resolve(backupFile))), 'store');
      incremental = require('./backup-incremental').fillIncremental({dbFile, storeDir:store, passphrase, incremental:scope.incremental});
    }

    // Run SQLite PRAGMA integrity_check & row count verification on the restored DB!
    let sqliteCheck = null;
    if (fs.existsSync(dbFile)) {
      const db = new DatabaseSync(dbFile, { readOnly: true });
      try {
        const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check || 'unknown';
        if (integrity !== 'ok') throw Error(T('SQLite 무결성 검사 실패: {0}', integrity));
        const countOf = tbl => {
          try { return db.prepare(`SELECT count(*) n FROM ${tbl}`).get().n; } catch { return null; }
        };
        sqliteCheck = {
          integrity,
          runs: countOf('runs'),
          studio_revs: countOf('studio_revs'),
          studio_tasks: countOf('studio_tasks'),
          context_archive: countOf('context_archive'),
          world_manifests: countOf('studio_world_manifests')
        };
      } finally {
        db.close();
      }
    }

    let materialPaths = null;
    if (scope) {
      materialPaths = require('./backup-materials').restoreMaterials({targetDir,destination,manifest:scope.materials});
      require('./backup-jj').restoreJj({targetDir,destination,manifest:scope.jj});
    }
    if (destination) fs.renameSync(targetDir,destination);
    return {
      ok: true, doltRepos:repos, scopeVersion:scope?.version || 0, trigger:scope?.trigger || null,
      rehearsal: !!dryRun,
      restoredTo: destination,
      materialPaths:destination ? materialPaths : null,
      createdAt: bundle.createdAt,
      hostname: bundle.hostname,
      files: verifiedFiles,
      sqliteCheck,
      incremental,
      records: scope?.records || null
    };
  } finally {
    archive?.close();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 12, retryDelay: 80 });
  }
}


let backupInFlight = false;
// create/verify/restore: one archive. point/full/prune: the per-location incremental backups (backup-incremental.js).
const OPERATIONS = new Set(['create','verify','restore','point','full','prune']);

// Keep filesystem and native database work off the HTTP/SSE event loop.
// Per-call parameters (including the passphrase) travel only over the private IPC channel.
async function runBackupJob(operation, args) {
  if (!OPERATIONS.has(operation) || !args || typeof args !== 'object') throw Error(T('잘못된 백업 요청'));
  if (backupInFlight) throw Error(T('다른 백업 또는 복원 작업이 진행 중입니다.'));
  backupInFlight = true;
  try {
    const { fork } = require('node:child_process');
    const env = {...process.env};
    for (const name of Object.keys(env)) {
      if (['BACKUP_PASSPHRASE','NODE_OPTIONS','NODE_DEBUG','NODE_DEBUG_NATIVE'].includes(name.toUpperCase())) delete env[name];
    }
    env.AGENTCHAT_LANG = require('../server/i18n').current(); // the worker writes its messages in the window's language
    const worker = fork(__filename,['--backup-worker'], {
      env, execArgv:[], windowsHide:true, stdio:['ignore','ignore','ignore','ipc']
    });
    return await new Promise((resolve,reject)=>{
      let reply, failure;
      const stop = () => { if (worker.exitCode === null && !worker.killed) worker.kill(); };
      const fail = err => { failure ||= err; stop(); };
      process.once('exit',stop);
      worker.once('message',msg => { reply = msg; });
      worker.once('disconnect',()=>{
        if (!reply) fail(Error(T('백업 작업자의 연결이 종료되었습니다.')));
      });
      worker.once('error',fail);
      worker.once('close',(code)=>{
        process.removeListener('exit',stop);
        if (failure) return reject(failure);
        if (code !== 0 || !reply) return reject(Error(T('백업 작업자가 정상적으로 완료되지 않았습니다.')));
        if (reply.error) return reject(Error(reply.error));
        resolve(reply.result);
      });
      try { worker.send({operation,args},err=>{ if (err) fail(err); }); }
      catch (err) { fail(err); }
    });
  } finally { backupInFlight = false; }
}

function serveBackupWorker() {
  process.once('disconnect',()=>process.exit(0));
  process.once('message',({operation,args})=>{
    let reply;
    try {
      if (!OPERATIONS.has(operation)) throw Error(T('잘못된 백업 요청'));
      const inc = () => require('./backup-incremental');
      const result = operation === 'create' ? createEncryptedBackup(args) :
        operation === 'point' ? inc().createPoint(args) :
        operation === 'full' ? inc().createFullCopies(args) :
        operation === 'prune' ? inc().pruneDestinations(args) :
        verifyAndRestoreBackup({...args,dryRun:operation === 'verify'});
      reply = {result};
    } catch (err) {
      const text = String(err.message || T('백업 작업 실패'));
      reply = {error:args?.passphrase ? text.split(args.passphrase).join('[REDACTED]') : text};
    }
    if (process.connected) process.send(reply,()=>{ if (process.connected) process.disconnect(); });
  });
}


function runCli() {
  const APP_ROOT = path.resolve(__dirname, '..', '..');
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = flag => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : null;
  };
  const passphrase = process.env.BACKUP_PASSPHRASE || arg('--passphrase') || '';
  try {
    if (cmd === 'create') {
      const stateDir = arg('--state') || process.env.AGENTS_STATE_DIR || path.join(APP_ROOT,'lab-data','handoff','state');
      const outputFile = arg('--out') || path.join(os.tmpdir(), `agentchat-backup-${Date.now()}.agbackup`);
      const separateState = arg('--state') && (!process.env.AGENTS_STATE_DIR || path.resolve(stateDir) !== path.resolve(process.env.AGENTS_STATE_DIR));
      const catalogDir = arg('--catalog') || (separateState ? null : process.env.NAS_CATALOG_DIR);
      const libraryDir = arg('--library') || (separateState ? null : process.env.WORK_VERSION_LIBRARY);
      const areaDir = arg('--area') || (separateState ? null : process.env.WORK_VERSION_AREA);
      console.log(JSON.stringify(createEncryptedBackup({stateDir,outputFile,passphrase,catalogDir,libraryDir,areaDir}),null,2));
    } else if (cmd === 'verify') {
      const backupFile = arg('--in') || rest[0];
      console.log(JSON.stringify(verifyAndRestoreBackup({ backupFile, passphrase, dryRun: true, storeDir: arg('--store') }), null, 2));
    } else if (cmd === 'restore') {
      const backupFile = arg('--in') || rest[0];
      const restoreDir = arg('--to');
      console.log(JSON.stringify(verifyAndRestoreBackup({ backupFile, passphrase, restoreDir, dryRun: false, storeDir: arg('--store') }), null, 2));
    } else {
      console.error('Usage: BACKUP_PASSPHRASE=... node bin/backup.js <create|verify|restore> [--state dir] [--out file] [--in file] [--to dir] [--store dir]');
      console.error('  A point file (…/agentchat-backup/points/point-*.agbackup) is restored with the content packs in …/agentchat-backup/store; --store points elsewhere.');
      process.exit(1);
    }
  } catch (e) {
    console.error('ERROR:', e.message);
    process.exit(1);
  }
}

if (require.main === module && process.argv[2] === '--backup-worker' && process.send) {
  serveBackupWorker();
} else if (require.main === module) {
  runCli();
}

module.exports = { createEncryptedBackup, verifyAndRestoreBackup, runBackupJob, runCli, stageBackup, writeArchive, openArchive, safeParts };
