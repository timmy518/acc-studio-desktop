'use strict';

// Loaded by node --require only for this test's isolated supervisor and worker.
// All public release requests are answered from local fixture files.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const origin = 'https://api.github.com/repos/timmy518/acc-studio';
const raw = 'https://raw.githubusercontent.com/timmy518/acc-studio/';
const original = globalThis.fetch;
const dataRoot = process.env.ACC_DESKTOP_ROOT || path.dirname(process.env.AGENTS_HANDOFF_DIR);
if (!path.basename(path.dirname(dataRoot)).startsWith('acc-desktop-')) throw Error('Missing test profile');
const source = path.join(path.dirname(dataRoot), 'release-files');
const descriptor = path.join(dataRoot,'test-release.json');
const bytes = key => fs.readFileSync(path.join(source, key));
globalThis.fetch = async (input, opts) => {
  const url = String(input);
  if (!url.startsWith(origin) && !url.startsWith(raw)) return original(input, opts);
  const current = fs.existsSync(descriptor) && JSON.parse(fs.readFileSync(descriptor));
  if (!current) return new Response(null,{status:404});
  const { version, sha, files } = current;
  const tag = 'v' + version;
  if (url === origin + '/releases/latest') return Response.json({ tag_name:tag, draft:false, prerelease:false, id:42 });
  if (url === origin + '/git/ref/tags/' + tag) return Response.json({ ref:'refs/tags/' + tag, object:{ type:'commit',sha } });
  if (url === origin + '/git/commits/' + sha) return Response.json({ sha, tree:{ sha } });
  if (url === origin + '/git/trees/' + sha + '?recursive=1') {
    return Response.json({ truncated:false, sha, tree:files.map(name => {
      const data = bytes(name);
      return { path:name, type:'blob', mode:'100644', size:data.length,
        sha:crypto.createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex') };
    }) });
  }
  if (url.startsWith(raw + sha + '/')) {
    const key = url.substring((raw + sha + '/').length);
    if (files.includes(key)) return new Response(bytes(key));
  }
  throw Error('Unrecognised fixture request');
};
