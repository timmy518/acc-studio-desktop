'use strict';
// Windows x64. All build-only downloads are pinned. Never package the checkout,
// a user profile, installed CLI credentials or the builder's node_modules.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { version } = require('./release.json');
const packages = require('./packages.json');
const { icon } = require('./artwork');
const root = path.resolve(__dirname, '..');
const windowOnly = process.argv.includes('--test-window');
const check = windowOnly || process.argv.includes('--test');
const pack = process.argv.includes('--package');
const out = path.join(__dirname, check ? 'test-out' : 'out');
const app = path.join(out, 'ACC Studio');
const markerText = 'ACC Studio Desktop build output';
function signature(file) {
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (;;) {
      const n = fs.readSync(fd, buffer);
      if (n === 0) return hash.digest('hex');
      hash.update(buffer.subarray(0, n));
    }
  } finally { fs.closeSync(fd); }
}
const mkdir = dir => fs.mkdirSync(dir, { recursive: true });
const write = (name, data) => fs.writeFileSync(path.join(out, name), data);
function run(cmd, args, cwd = root) {
  execFileSync(cmd, args, { cwd, windowsHide: true, stdio: 'inherit', timeout: 600000 });
}
function copy(from, name) {
  const dest = path.join(app, name);
  mkdir(path.dirname(dest));
  fs.copyFileSync(from, dest);
}

function download(filename, url, digest) {
  const cache = path.join(process.env.LOCALAPPDATA, 'ACC-Desktop-Build');
  mkdir(cache);
  const archive = path.join(cache, filename);
  if (fs.existsSync(archive) && signature(archive) === digest) return archive;
  run('curl.exe', ['-fsSL', '--proto', '=https', '--retry', '3', url, '-o', archive]);
  if (signature(archive) !== digest) throw Error(filename + ' failed SHA-256 verification');
  return archive;
}

function extract(id, url, digest) {
  const archive = download(id === 'pty' ? 'node-pty.tgz' : id + '.zip', url, digest);
  // Extract a fresh, verified tree on each clean build. Never run scripts from downloaded packages.
  const dir = path.join(out, 'deps', id);
  mkdir(dir);
  // Only materialize the compiler, libraries and runtime files consumed below.
  const nodeRoot = path.basename(url, '.zip');
  const entries = {
    node: [nodeRoot + '/node.exe', nodeRoot + '/LICENSE'],
    roslyn: ['tasks/net472'],
    webview2: ['LICENSE.txt', 'NOTICE.txt', 'lib/net462', 'build/native/x64'],
    pty: ['package/LICENSE', 'package/package.json', 'package/deps/winpty/LICENSE',
      'package/lib', 'package/prebuilds/win32-x64'],
  };
  run(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', dir, ...(entries[id] || [])]);
  return dir;
}

function compile(compiler, webview, testing) {
  const src = path.join(__dirname, 'windows');
  const files = fs.readdirSync(src).filter(f => f.endsWith('.cs')).sort().map(f => path.join(src, f));
  if (testing) for (const test of ['WindowTest.cs', 'RemoteTest.cs', 'ReleaseTest.cs']) files.push(path.join(root, 'tests', 'desktop', test));
  const title = testing ? 'WindowTest.exe' : 'ACC Studio.exe';
  const args = ['/nologo', '/target:winexe', '/optimize+', '/platform:x64', '/utf8output',
    '/warnaserror+', '/deterministic', '/codepage:65001', '/langversion:latest',
    '/out:' + path.join(app, title), '/win32icon:' + path.join(out, 'studio.ico'),
    '/win32manifest:' + path.join(out, 'Assembly.manifest'),
    '/reference:System.Windows.Forms.dll,System.Drawing.dll,System.Net.Http.dll,System.Web.Extensions.dll',
    ...['Core', 'WinForms'].map(name => '/reference:' + path.join(webview, 'lib/net462/Microsoft.Web.WebView2.' + name + '.dll')),
    ...['ko.html', 'en.html', 'strings.json'].map(name => '/resource:' + path.join(out, name) + ',' + name),
    path.join(out, 'Version.cs'), ...files];
  if (testing) args.push('/define:INTEGRATION');
  run(compiler, args);
}

function bundleSetup(compiler, name) {
  // A pinned Microsoft WebView2 Evergreen Standalone Installer for offline
  // Windows x64 installs. Never download code from the target PC at setup time.
  const exe = 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe';
  const runtimeHash = '00e9d4b9a1fc262393234092f4aa5ec565479caed2801d2df01634a7429674eb';
  const runtime = download(exe,
    'https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/43207df9-e138-4c66-b6d4-73b5f82d6702/' + exe,
    runtimeHash);
  const msi = path.join(out, name + '.msi');
  // Windows Installer looks for the registered filename on a same-product
  // reinstall, including when the previous install used the standalone MSI.
  const msiName = path.basename(msi);
  const setup = path.join(out, name + '-Setup.exe');
  write('Payload.cs', 'namespace AccStudio.Setup { internal static class Payload {\n' +
    'internal const string Runtime = "' + runtimeHash + '";\n' +
    'internal const string MsiName = ' + JSON.stringify(msiName) + ';\n' +
    'internal const string Msi = "' + signature(msi) + '";\n' +
    'internal const string App = "' + signature(path.join(app, 'ACC Studio.exe')) + '";\n} }\n');
  run(compiler, ['/nologo', '/target:winexe', '/optimize+', '/platform:x64', '/utf8output', '/warnaserror+',
    '/deterministic', '/codepage:65001', '/langversion:latest', '/out:' + setup,
    '/win32icon:' + path.join(out, 'studio.ico'), '/win32manifest:' + path.join(out, 'Assembly.manifest'),
    '/reference:System.Windows.Forms.dll,System.Drawing.dll,System.Web.Extensions.dll',
    '/resource:' + runtime + ',WebView2.exe', '/resource:' + msi + ',' + msiName,
    '/resource:' + path.join(out,'strings.json') + ',strings.json',
    path.join(out, 'Version.cs'), path.join(out, 'Payload.cs'),
    path.join(__dirname, 'setup/Dialog.cs'), path.join(__dirname, 'setup/Setup.cs')]);
}

function build() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 24)
    throw Error('Use Windows and x64 Node.js 24+');
  if (check && pack) throw Error('Tests and packaging use separate builds');
  const clean = dir => {
    const marker = path.join(dir, '.acc-generated');
    if (path.dirname(dir) !== __dirname || !['out', 'test-out'].includes(path.basename(dir)) ||
        fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir) !== path.join(fs.realpathSync(__dirname), path.basename(dir)) ||
        !fs.existsSync(marker) || !fs.lstatSync(marker).isFile() || fs.readFileSync(marker, 'utf8') !== markerText)
      throw Error('Move the previous output aside before rebuilding: ' + dir);
    fs.rmSync(dir, { recursive: true, maxRetries: 3, retryDelay: 300 });
  };
  if (fs.existsSync(out)) clean(out);
  mkdir(app);
  write('.acc-generated', markerText);
  const deps = {};
  for (const [id, values] of Object.entries(packages)) {
    deps[id] = extract(id, ...values);
  }
  const { webview2, roslyn, node } = deps;
  for (const [id, tool] of Object.entries(require('../scripts/tools.json'))) {
    if (!['jj', 'dolt'].includes(id)) continue;
    const { url, sha256 } = tool.files['win32-x64'];
    const dir = extract(id, url, sha256);
    const prefix = id === 'jj' ? dir : path.join(dir, 'dolt-windows-amd64');
    copy(path.join(prefix, id === 'jj' ? 'jj.exe' : 'bin/dolt.exe'), 'server/tools/bin/' + id + '.exe');
    copy(path.join(prefix, id === 'jj' ? 'LICENSE' : 'LICENSES'), 'licenses/' + id + '.txt');
  }
  const nodeRoot = path.join(node, fs.readdirSync(node)[0]);
  copy(path.join(nodeRoot, 'node.exe'), 'server/node.exe');
  copy(path.join(nodeRoot, 'LICENSE'), 'licenses/Node.txt');
  for (const name of ['LICENSE.txt', 'NOTICE.txt']) copy(path.join(webview2, name), 'licenses/WebView2-' + name);
  for (const name of ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'])
    copy(path.join(webview2, 'lib/net462', name), name);
  copy(path.join(webview2, 'build/native/x64/WebView2Loader.dll'), 'WebView2Loader.dll');
  for (const file of ['LICENSE', 'NOTICE']) copy(path.join(root, file), file + '.txt');
  const { runtimeFiles } = require('./runtime-files');
  for (const rel of [...runtimeFiles(root), 'desktop/engine.js',
    'desktop/engine-cache.js', 'desktop/web-release.js', 'desktop/engine-updates.js']) {
    const src = path.join(root, rel);
    if (!fs.lstatSync(src).isFile() || /(?:^|\/)\.|\.local\.|\.private\.|\.(?:log|pem|key|db|sqlite)$/i.test(rel))
      throw Error('Unexpected file in package: ' + rel);
    copy(src, rel.startsWith('chrome-extension/') ? rel : 'server/' + rel);
  }
  const npm = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  run(process.execPath, [npm, 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--no-bin-links'], path.join(app,'server'));
  fs.unlinkSync(path.join(app, 'server/node_modules/.package-lock.json'));
  // Use the published x64 N-API binaries. No install script, compiler, npm
  // registry or Codex subscription is required to open a local terminal.
  const pty = path.join(deps.pty, 'package');
  for (const file of fs.readdirSync(pty, { recursive: true })) {
    const rel = file.split(path.sep).join('/');
    if (['LICENSE', 'package.json', 'deps/winpty/LICENSE'].includes(rel) ||
        (rel.startsWith('lib/') && rel.endsWith('.js') && !rel.endsWith('.test.js')) ||
        /^prebuilds\/win32-x64\/[^/]+\.(node|dll|exe)$/.test(rel))
      copy(path.join(pty, file), 'server/node_modules/node-pty/' + rel);
  }
  // The pinned node-pty 1.1.0 closes only the output pipe when a ConPTY
  // shell exits on its own. After its last output, release the worker and
  // input handle too. Do not kill a process by its now possibly reused PID.
  const agent = path.join(app, 'server/node_modules/node-pty/lib/windowsPtyAgent.js');
  const code = fs.readFileSync(agent, 'utf8');
  const marker = '        this._outSocket.destroy();';
  if (code.split(marker).length !== 2) throw Error('Review the node-pty cleanup for this version');
  fs.writeFileSync(agent, code.replace(marker, [marker,
    '        // ACC Studio Desktop: release both handles after the output has drained.',
    '        this._inSocket.destroy();',
    '        this._conoutSocketWorker.dispose();'].join('\n')));
  run(path.join(app, 'server/node.exe'), ['-e', "require('node-pty')"], path.join(app, 'server'));
  write('studio.ico', icon());
  write('Assembly.manifest', fs.readFileSync(path.join(__dirname, 'Assembly.manifest'), 'utf8').replace('@VERSION@', version + '.0'));
  const { render, strings } = require('./render');
  for (const lang of ['ko','en']) write(lang + '.html', render(lang));
  write('strings.json', JSON.stringify(strings));
  write('Version.cs', 'using System.Reflection;\n[assembly: AssemblyTitle("ACC Studio")]\n' +
    '[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]\n' +
    '[assembly: AssemblyProduct("ACC Studio Desktop")]\n[assembly: AssemblyVersion("' + version + '.0")]\n');
  const compiler = path.join(roslyn, 'tasks/net472/csc.exe');
  compile(compiler, webview2, false);
  console.log('Desktop ' + version + ' / ACC Studio ' + require('../package.json').version + ': ' + app);
  if (check) {
    if (!windowOnly) {
      run(process.execPath, ['--test', '--test-concurrency=1', 'tests/desktop/updates-test.js', 'tests/desktop/desktop-test.js']);
      execFileSync(process.execPath, ['--test', 'tests/desktop/update-integration.js'], {
        cwd: root, stdio: 'inherit', windowsHide: true, timeout: 260000,
        env: { ...process.env, ACC_UPDATE_TEST_SERVER: path.join(app, 'server') },
      });
    }
    compile(compiler, webview2, true);
    try { run(process.execPath, ['tests/desktop/run.js', app]); }
    finally { fs.unlinkSync(path.join(app, 'WindowTest.exe')); }
  }
  if (pack) {
    deps.wix314 = extract('wix314',
      'https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip',
      '6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31');
    const name = 'ACC-Studio-Desktop-' + version + '-win-x64';
    require('./installer')({ deps, app, out, name, version, run, write });
    bundleSetup(compiler, name);
    run(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '--options', 'zip:compression-level=8', '-cf', name + '.zip', 'ACC Studio'], out);
    const hashes = ['-Setup.exe', '.msi', '.zip'].map(ext => {
      const file = name + ext;
      return signature(path.join(out, file)) + '  ' + file;
    });
    write('SHA256SUMS.txt', hashes.join('\n') + '\n');
    console.log(hashes.join('\n'));
  }
}
build();
