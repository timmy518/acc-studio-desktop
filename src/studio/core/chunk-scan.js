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

function createScanner() {
  try {
    const code = Buffer.from(require('./chunk-wasm'), 'base64');
    const { memory, gear: address, data, next } =
      new WebAssembly.Instance(new WebAssembly.Module(code)).exports;
    const gear = gearTable();
    const view = new DataView(memory.buffer, address.value, gear.byteLength);
    for (let i = 0; i < gear.length; i++) view.setUint32(4 * i, gear[i], true);
    const buffer = Buffer.from(memory.buffer, data.value, 2 * chunkMax);
    return { buffer, next };
  } catch {
    // Some runtimes disable Wasm compilation. Same window size and cut rules.
    return { buffer: Buffer.allocUnsafe(2 * chunkMax), next: null };
  }
}

module.exports = { chunkMax, createScanner, nextJS };
