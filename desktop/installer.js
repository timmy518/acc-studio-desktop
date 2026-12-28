'use strict';
// Per-user MSI. Every component has a stable key and every installed file is
// enumerated. No wildcard on uninstall, no custom executable and no user data.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const id = name => 'c' + createHash('sha256').update('ACCStudioDesktop/' + name).digest('hex').slice(0,32);
function guid(name) {
  return id(name).slice(1).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-5$3-b$4-$5');
}
const xml = s => s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
module.exports = function installer({ deps, app, out, name, version, run, write }) {
  const registry = key => '<RegistryValue Root="HKCU" Key="Software\\ACCStudio\\Desktop\\Components" Name="' +
    id(key) + '" Value="1" Type="integer" KeyPath="yes"/>';
  const components = [];
  function tree(dir, rel) {
    const group = 'files:' + rel;
    components.push('<ComponentRef Id="' + id(group) + '"/>');
    const files = [], children = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
      const sub = path.join(dir, entry.name), key = rel + '/' + entry.name;
      if (entry.isDirectory()) children.push('<Directory Id="' + id(key) + '" Name="' + xml(entry.name) + '">' + tree(sub, key) + '</Directory>');
      else if (entry.isFile()) files.push('<File Id="' + id(key) + '" Source="' + xml(path.relative(out, sub)) + '" Checksum="yes"/>');
      else throw Error('Unexpected link in package');
    }
    return '<Component Id="' + id(group) + '" Guid="' + guid(group) + '" Win64="yes">' +
      registry(group) + files.join('\n') + '<RemoveFolder Id="' + id(group + ':dir') + '" On="uninstall"/></Component>\n' +
      children.join('\n');
  }
  const source = '<?xml version="1.0" encoding="utf-8"?>\n<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">' +
    '<Product Id="*" Name="ACC Studio Desktop" Language="1033" Version="' + version + '" Manufacturer="ACC Studio" UpgradeCode="BB31FE5F-9105-4ACB-8D42-D0BA928E6BF9">' +
    '<Package InstallerVersion="500" Compressed="yes" Platform="x64" InstallScope="perUser" InstallPrivileges="limited" />' +
    '<MajorUpgrade Schedule="afterInstallInitialize" AllowSameVersionUpgrades="yes" DowngradeErrorMessage="A newer ACC Studio Desktop is installed." />' +
    '<MediaTemplate EmbedCab="yes" CompressionLevel="high" />' +
    '<Icon Id="studio.ico" SourceFile="studio.ico" /><Property Id="ARPPRODUCTICON" Value="studio.ico"/>' +
    '<Property Id="MSIRESTARTMANAGERCONTROL" Value="Disable"/>' +
    '<Property Id="ARPNOMODIFY" Value="1"/><Property Id="ARPNOREPAIR" Value="1"/>' +
    '<Directory Id="TARGETDIR" Name="SourceDir"><Directory Id="ProgramMenuFolder"/><Directory Id="DesktopFolder"/>' +
    '<Directory Id="LocalAppDataFolder"><Directory Id="ProgramsFolder" Name="Programs"><Directory Id="APP" Name="ACC Studio Desktop">' +
    tree(app, '') +
    '<Component Id="Links" Guid="' + guid('shortcut') + '" Win64="yes">' + registry('shortcut') +
    ['ProgramMenuFolder', 'DesktopFolder'].map(folder =>
      '<Shortcut Id="' + folder + 'Link" Directory="' + folder + '" Name="ACC Studio Desktop" Icon="studio.ico" Target="[APP]ACC Studio.exe" WorkingDirectory="APP"/>').join('') +
    '</Component></Directory></Directory></Directory></Directory>' +
    '<Feature Id="Desktop" Title="ACC Studio Desktop" Level="1"><ComponentRef Id="Links"/>' +
    components.join('') +
    '</Feature></Product></Wix>';
  write('product.wxs', source);
  run(path.join(deps.wix314, 'candle.exe'), ['-nologo','-arch','x64','product.wxs'], out);
  run(path.join(deps.wix314, 'light.exe'), ['-nologo','-sval','-spdb','-out',name + '.msi','product.wixobj'], out);
};
