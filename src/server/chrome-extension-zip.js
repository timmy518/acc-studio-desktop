'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { crc32 } = require('node:zlib');

// A tiny, stored ZIP of the shipping extension. Never enumerate a user's
// installation folder or include preferences, account data or other files.
const files = ['manifest.json', 'worker.js', 'profile.js', 'panel.html', 'panel.css', 'panel.js',
  'popup.js', 'gemini-session.js', 'tab-session.js', 'gemini.js', 'gemini-tab.js', 'gemini-workspace.js', 'gemini.css',
  'icon16.png', 'icon32.png', 'icon48.png', 'icon128.png', '_locales/ko/messages.json', '_locales/en/messages.json'];
const bytes = (size, value) => { const b = Buffer.alloc(size); b.writeUIntLE(value, 0, size); return b; };
const short = n => bytes(2, n);
const long = n => bytes(4, n);
async function extensionZip() {
  const root = path.resolve(__dirname, '../../chrome-extension');
  const records = await Promise.all(files.map(async name => {
    const data = await fs.readFile(path.join(root, name));
    const file = Buffer.from(name);
    const meta = Buffer.concat([short(20), short(0), short(0), short(0), short(33), long(crc32(data)),
      long(data.length), long(data.length), short(file.length), short(0)]);
    return { meta, file, data };
  }));
  const body = [], index = [];
  let offset = 0;
  for (const { meta, file, data } of records) {
    const header = Buffer.concat([long(0x04034b50), meta, file]);
    body.push(header, data);
    index.push(long(0x02014b50), short(20), meta, Buffer.alloc(10), long(offset), file);
    offset += header.length + data.length;
  }
  const directory = Buffer.concat(index);
  return Buffer.concat([...body, directory, long(0x06054b50), long(0), short(files.length), short(files.length),
    long(directory.length), long(offset), short(0)]);
}

module.exports = { extensionZip };
