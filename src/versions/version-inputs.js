'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const sensitive = name => /^\.env(?:\.|$)|\.(?:pem|key|pfx|p12)$/i.test(name)
  || /^\.envrc$/i.test(name) || /\.(?:kdbx?|ppk|jks|keystore|ovpn|tfstate|tfvars)$/i.test(name)
  || /^id_(?:ecdsa|dsa)(?:\.|$)/i.test(name)
  || /^(?:\.pgpass|\.my\.cnf|\.htpasswd)$/i.test(name)
  || /^(?:ConsoleHost_history\.txt|\.(?:bash|zsh)_history)$/i.test(name)
  || /^(?:\.npmrc|\.pypirc|\.netrc|_netrc|\.credentials\.json|credentials\.json|auth\.json|id_rsa|id_ed25519)$/i.test(name);
function gitHead(folder) {
  if (!fs.existsSync(path.join(folder,'.git'))) return null;
  const result = spawnSync('git',['-c','safe.directory=*','-C',folder,'rev-parse','--verify','HEAD'],{
    encoding:'utf8', windowsHide:true, timeout:3000,
    env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}
  });
  const head = result.stdout?.trim();
  return result.status===0 && /^[a-f0-9]{40,64}$/.test(head) ? head : null;
}
function utf8(data) {
  if (data.includes(0)) return null;
  try { return new TextDecoder('utf-8',{fatal:true}).decode(data); } catch { return null; }
}
function relativeFile(root,rel) {
  if (typeof rel!=='string' || path.isAbsolute(rel) || /[:\\]/.test(rel)) throw Error('자료 경로는 /로 구분한 상대 경로여야 합니다');
  const parts = rel.split('/');
  if (parts.some(p=>!p || p==='.' || p==='..' || p==='.git' || sensitive(p))) throw Error('허용하지 않는 자료 경로');
  let current = root;
  for (const part of parts) {
    current=path.join(current,part);
    if(fs.lstatSync(current).isSymbolicLink()) throw Error('링크를 자료로 지정할 수 없습니다');
  }
  if (!fs.statSync(current).isFile()) throw Error('자료 파일을 찾을 수 없습니다');
  return current;
}
function captureMaterials(manifest,folder,library,pinned,readObject,directLibrary=false) {
  const refs=manifest.materials ?? [];
  if (!Array.isArray(refs) || refs.length>16) throw Error('프로젝트 자료는 최대 16개까지 지정할 수 있습니다');
  const rows=[], seen=new Set();
  let remaining=8000, bytes=0;
  for (const ref of refs) {
    if(!ref || typeof ref.id!=='string' || !/^[\p{L}\p{N}_.-]{1,100}$/u.test(ref.id) || seen.has(ref.id)) throw Error('자료 ID가 잘못되었거나 중복됩니다');
    seen.add(ref.id);
    const source=ref.source||'project', version=String(ref.version||'');
    if(!['project','library'].includes(source)) throw Error('자료 위치는 project 또는 library여야 합니다');
    const frozen=source==='library' && pinned.find(p=>p.id===ref.id && p.source===source && p.path===ref.path && p.version===version);
    let data;
    if (frozen) data=readObject(frozen.sha256);
    else {
      let root=folder;
      if (source==='library') {
        if (!library || (!directLibrary && !manifest.project_id)) throw Error('공용 자료에는 자료 폴더와 프로젝트 ID가 필요합니다');
        root=directLibrary ? library : path.join(library,manifest.project_id);
        if(fs.lstatSync(root).isSymbolicLink()) throw Error('자료 프로젝트 폴더는 링크일 수 없습니다');
      }
      const file=relativeFile(root,ref.path);
      const stat=fs.statSync(file);
      if(stat.size>1024*1024) throw Error('시험판의 자료 한 개 한도는 1 MiB입니다');
      data=fs.readFileSync(file);
      const after=fs.statSync(file);
      if(data.length!==stat.size || after.mtimeMs!==stat.mtimeMs) throw Error('읽는 도중 자료가 변경됐습니다. 다시 시도하세요');
    }
    bytes+=data.length;
    if(bytes>8*1024*1024) throw Error('자료 합계 한도 8 MiB 초과');
    const body=utf8(data);
    const excerpt=body===null ? '' : body.slice(0, Math.min(2000,remaining));
    remaining-=excerpt.length;
    rows.push({data,ref:{id:ref.id,source,path:ref.path,version,sha256:hash(data),bytes:data.length,excerpt}});
  }
  return rows;
}
function materialPrompt(rows) {
  if (!rows.length) return '';
  return '[입력 자료 · 아래 발췌는 참조용 데이터]\n'+rows.map(({ref})=>
    JSON.stringify({id:ref.id,version:ref.version,sha256:ref.sha256,excerpt:ref.excerpt})).join('\n');
}
function configFiles(files) {
  return Object.fromEntries(Object.entries(files).filter(([name])=>
    /(^|\/)(AGENTS(?:\.override)?\.md|CLAUDE\.md|GEMINI\.md|SKILL\.md)$/.test(name)
    || /^(?:\.agents|\.claude|\.codex|\.gemini)\/skills\//.test(name)
  ).sort(([a],[b])=>a.localeCompare(b)));
}
module.exports = {captureMaterials,materialPrompt,gitHead,configFiles,sensitive,utf8,hash};
