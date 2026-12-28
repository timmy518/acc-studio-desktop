'use strict';

// Only content-addressed blobs are written here. Ownership, branch checks,
// turn state, event order and the final transaction stay on the host.
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const { SnapshotTree } = require('./snapshot-tree');
const { metadataWindow } = require('./snapshot-io');
const { snapshotWriter } = require('../studio/core/studio-objects');
const { gitHead } = require('./version-git');
const i18n = require('../server/i18n');

function start({ state, area, file }) {
  const tree = Object.assign(new SnapshotTree(), { state, area, _snapCache: new Map(), _metadataWindow: metadataWindow });
  parentPort.on('message', async ({ folder, mode, lang, excludes, identity }) => {
    let reply;
    i18n.setLang(lang);
    try {
      if (fs.realpathSync(folder) !== folder) throw Error('Folder changed during capture');
      const st = fs.statSync(file, { bigint: true });
      if (st.dev !== identity.dev || st.ino !== identity.ino) throw Error('Work store changed during capture');
      tree.db = new DatabaseSync(file);
      tree.db.exec('PRAGMA busy_timeout=15000');
      tree.autoExcludes = excludes;
      if (mode === 'auto' && (await tree.assessFolderScale(folder)).trackMode !== 'full') {
        reply = { skip: true };
      } else {
        const copy = tree.isVerifiedCopy(folder);
        tree.writer = snapshotWriter(tree.db);
        const snapshot = await (mode === 'run' ? tree.snapshotIncremental(folder) : tree.snapshotProject(folder));
        tree.writer.flush();
        reply = { snapshot, head: gitHead(folder), copy };
      }
    } catch {
      // A vanished file system, a closed store or a failed worker must use
      // the host's original capture/error path. Never return a partial tree.
      tree._snapCache.clear();
      reply = null;
    } finally {
      tree.writer = null;
      tree.db?.close();
      tree.db = null;
    }
    parentPort.postMessage(reply);
  });
}

if (parentPort && workerData?.kind === 'acc-snapshot') start(workerData);
