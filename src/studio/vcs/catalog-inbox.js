'use strict';
const T = require('../core/studio-tree');

// Limit each cat-file response well below the bridge's 64 MiB maxBuffer.
// A single larger blob is read alone. Never trust an incomplete batch.
function inboxFiles(listing, readBatch, put) {
  const files = Object.create(null);
  const batch = [];
  let total = 0, batchBytes = 0;

  function flush() {
    if (!batch.length) return;
    const data = readBatch(batch.map(item => item.oid).join('\n') + '\n');
    let start = 0;
    for (const { file, bytes, oid } of batch) {
      const nl = data.indexOf(10, start);
      const end = nl + 1 + bytes;
      if (nl < start || data.toString('latin1', start, nl) !== oid + ' blob ' + bytes || data[end] !== 10)
        throw Error('Git 객체 응답이 불완전합니다.');
      files[file] = put(data.subarray(nl + 1, end));
      start = end + 1;
    }
    if (start !== data.length) throw Error('Git 객체 응답이 불완전합니다.');
    batch.length = batchBytes = 0;
  }

  for (const line of listing.split('\0')) {
    if (!line) continue;
    const match = /^100644 blob ([a-f0-9]{40}) +(\d+)\t([\s\S]+)$/.exec(line);
    if (!match) throw Error('현재 Windows 저장 형식에서 실행 비트·링크·서브모듈을 보존할 수 없습니다. 가져오기를 중단합니다.');
    const file = T.rel(match[3]), bytes = Number(match[2]);
    total += bytes;
    if (bytes > 48 * 1024 * 1024 || total > 512 * 1024 * 1024) throw Error('Git 가져오기 한도를 넘었습니다.');
    if (batch.length >= 512 || batchBytes + bytes > 8 * 1024 * 1024) flush();
    batch.push({ file, bytes, oid: match[1] });
    batchBytes += bytes;
  }
  flush();
  return files;
}

module.exports = { inboxFiles };
