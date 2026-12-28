'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const { WorkVersions } = require('./work-versions');
const { initHistoryView } = require('./version-corrections');
const i18n = require('../server/i18n');

async function run({ file, dev, ino }, request) {
  const { method, args, active, fileJournal, lang } = request;
  const actual = fs.statSync(file, { bigint: true });
  if (actual.dev !== dev || actual.ino !== ino) return null;
  i18n.setLang(lang);
  // The constructor opens a writable catalog and starts background tasks.
  // These methods require only a read-only handle and a frozen status list.
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    initHistoryView(db);
    db.exec('PRAGMA busy_timeout=15000; PRAGMA query_only=ON; BEGIN');
    const store = Object.assign(Object.create(WorkVersions.prototype), {
      db, active: new Set(active), fileJournal,
    });
    let value;
    try {
      switch (method) {
        case 'list': value = store.list(...args); break;
        case 'historySummary': value = store.historySummary(); break;
        case 'record': value = store.record(...args); break;
        case 'material': value = store.material(...args); break;
        case 'file': value = store.file(...args); break;
        case 'definition': value = store.definition(...args); break;
        case 'compareFiles': value = await store.compareFiles(args[0], new URLSearchParams(args[1])); break;
        default: throw Error('Unknown history query');
      }
      return { value };
    } catch (error) {
      return { error: String(error.message || error) };
    }
  } finally {
    db.close();
  }
}

if (parentPort && workerData?.kind === 'acc-read') {
  parentPort.on('message', request => {
    run(workerData, request).then(
      answer => parentPort.postMessage(answer),
      () => parentPort.postMessage(null)
    );
  });
}
