'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { T } = require('../server/i18n');

function canonicalFuturePath(file) {
  let parent = path.resolve(file);
  const names = [];
  while (!fs.existsSync(parent)) {
    names.unshift(path.basename(parent));
    const next = path.dirname(parent);
    if (next === parent) throw Error(T('백업 경로에 접근할 수 없습니다.'));
    parent = next;
  }
  return path.join(fs.realpathSync(parent), ...names);
}

// outputFile may be one path or a list (an incremental point is written to every backup location).
module.exports = function backupInventory(stageDir, outputFile, safeParts) {
  const entries = [], directories = [], names = new Set(), watches = new Map();
  const outs = [].concat(outputFile).filter(Boolean).map(canonicalFuturePath);
  const scratch = fs.realpathSync(stageDir);
  const stamp = st => [st.dev,st.ino,st.size,st.mode,st.mtimeNs,st.ctimeNs].join(':');
  function watch(file) {
    const st = fs.lstatSync(file,{bigint:true});
    const sig = stamp(st);
    if (watches.has(file) && watches.get(file) !== sig) throw Error(T('백업 중 원본 변경: {0}', file));
    watches.set(file,sig);
    return st;
  }
  function validateSources() {
    for (const [file,before] of watches) {
      if (stamp(fs.lstatSync(file,{bigint:true})) !== before) throw Error(T('백업 중 원본 변경: {0}', file));
    }
  }
  function reserve(name) {
    safeParts(name);
    const key = name.toLowerCase();
    if (names.has(key)) throw Error('중복 백업 경로: '+name);
    names.add(key);
  }
  function addFile(rel, source) {
    reserve(rel);
    const before = watch(source);
    if (!before.isFile()) throw Error(T('일반 파일만 백업할 수 있습니다: {0}', source));
    // SQLite/Dolt already snapshot to this private scratch area.
    const sub = path.relative(scratch,source);
    const staged = (!sub.startsWith('..'+path.sep) && !path.isAbsolute(sub)) ? source : path.join(stageDir,'file-'+entries.length);
    let size = Number(before.size);
    if (staged !== source) {
      fs.copyFileSync(source,staged,fs.constants.COPYFILE_EXCL);
      watch(source);
      size = fs.statSync(staged).size;
    }
    entries.push({path:rel,fullPath:staged,size,mode:Number(before.mode) & 0o777});
  }
  function addTree(rel, source, skipName) {
    if (!fs.lstatSync(source).isDirectory()) throw Error(T('백업 원본 폴더 확인 필요: {0}', source));
    const root = fs.realpathSync(source);
    for (const dest of [...outs,scratch]) {
      const sub = path.relative(root,dest);
      if (sub === '' || (!path.isAbsolute(sub) && sub !== '..' && !sub.startsWith('..'+path.sep))) {
        throw Error(T('백업 출력 및 임시 저장소는 원본 폴더 밖에 두세요: {0}', source));
      }
    }
    function visit(prefix,dir) {
      reserve(prefix);
      directories.push(prefix);
      watch(dir);
      for (const ent of fs.readdirSync(dir,{withFileTypes:true})) {
        if (skipName?.(ent.name)) continue;
        const full = path.join(dir,ent.name), name = prefix+'/'+ent.name;
        if (ent.isDirectory() && fs.lstatSync(full).isDirectory()) visit(name,full);
        else addFile(name,full);
      }
      watch(dir);
    }
    visit(rel,root);
  }
  return {entries,directories,addFile,addTree,validateSources,watch};
};
