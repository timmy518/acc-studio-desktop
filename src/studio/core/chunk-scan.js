'use strict';
const crypto = require('node:crypto');
const chunkMin = 64 * 1024, chunkMax = 512 * 1024;

// Keep the original work-v1 gear table for both engines.
let table;
function gearTable() {
  return table ??= Uint32Array.from({ length: 256 }, (_, i) =>
    crypto.hash('sha256', 'work-v1:' + i, 'buffer').readUInt32LE(0));
}

function nextJS(bytes, start, limit) {
  if (limit - start < chunkMin) return limit;
  // Earlier bytes cannot influence the low 17 bits at the first possible cut.
  const gear = gearTable();
  let i = start + chunkMin - 17, roll = 0;
  for (; i < start + chunkMin - 1; i++) roll = ((roll << 1) + gear[bytes[i]]) | 0;
  for (; i < limit; i++) {
    roll = ((roll << 1) + gear[bytes[i]]) | 0;
    if (!(roll & 0x1ffff)) return i + 1;
  }
  return limit;
}

// Keep these checks in sync with scripts/chunk/scan.c. A passing chunk may
// use stored DEFLATE blocks. Both paths are read with the same inflateRaw.
function jsDetector(buffer) {
  const recent = new Uint32Array(32768), counts = new Uint16Array(256);
  return function incompressible(start, limit, bytes = buffer) {
    if (limit - start < chunkMin) return false;
    const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    recent.fill(0);
    for (let i = start; i < limit;) {
      const n = Math.min(limit - i, 16384);
      const end = i + n, stop = Math.min(end, limit - 3);
      let triples = 0, quads = 0;
      counts.fill(0);
      while (i < stop) {
        const check = Math.min(i + 1024, stop);
        for (; i < check; i++) {
          const word = words.getUint32(i, true);
          counts[word & 255]++;
          const slot = Math.imul(word & 0xffffff, 0x9e3779b1) >>> 17;
          const diff = recent[slot] ^ word;
          recent[slot] = word;
          triples += (diff & 0xffffff) === 0;
          quads += diff === 0;
        }
        if (quads > 4 || triples > 60) return false;
      }
      for (; i < end; i++) counts[bytes[i]]++;
      let sum = 0, missing = 0;
      for (let j = 0; j < 256; j++) {
        if (n === 16384 && counts[j] < 24) return false;
        missing += counts[j] === 0;
        sum += counts[j] * counts[j];
      }
      if (missing * n > 28672 || sum * 256 > n * (n + 380)) return false;
    }
    return true;
  };
}

function createScanner() {
  try {
    const code = Buffer.from(require('./chunk-wasm'), 'base64');
    const { memory, gear: address, data, next, incompressible } =
      new WebAssembly.Instance(new WebAssembly.Module(code)).exports;
    const gear = gearTable();
    const view = new DataView(memory.buffer, address.value, gear.byteLength);
    for (let i = 0; i < gear.length; i++) view.setUint32(4 * i, gear[i], true);
    const buffer = Buffer.from(memory.buffer, data.value, 2 * chunkMax);
    return { buffer, next, incompressible: incompressible || jsDetector(buffer) };
  } catch {
    // Some runtimes disable Wasm compilation. Same window size and cut rules.
    const buffer = Buffer.allocUnsafe(2 * chunkMax);
    // With the interpreter alone a full JS probe costs more than level 1.
    const jitless = process.execArgv.includes('--jitless') ||
      /(?:^|\s)--jitless(?:\s|$)/.test(process.env.NODE_OPTIONS || '');
    return { buffer, next: null, incompressible: jitless ? () => false : jsDetector(buffer) };
  }
}

module.exports = { chunkMax, createScanner, nextJS };
