# Exercise the payload of the shipping Setup.exe on a fresh, disposable Windows
# runner only. A developer machine should use npm run desktop:verify instead.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACC_RUNNER -ne 'github-hosted' -or
    $env:GITHUB_REF -ne 'refs/heads/main' -or $PSVersionTable.PSEdition -ne 'Desktop') {
    throw 'Requires the hosted Windows packaging job and Windows PowerShell.'
}

$out = (Resolve-Path (Join-Path $PSScriptRoot '..\..\desktop\out')).Path
$version = (Get-Content (Join-Path $out '..\release.json') -Raw | ConvertFrom-Json).version
$baseName = "ACC-Studio-Desktop-$version-win-x64"
$package = Join-Path $out "$baseName.msi"
$setup = Join-Path $out "$baseName-Setup.exe"
$destination = Join-Path $env:LOCALAPPDATA 'Programs\ACC Studio Desktop'
$profileDir = Join-Path $env:LOCALAPPDATA 'ACC Studio Desktop'
$links = @(
    (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ACC Studio Desktop.lnk')
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'ACC Studio Desktop.lnk')
)
foreach ($file in (@($destination, $profileDir) + $links)) {
    if (Test-Path -LiteralPath $file) { throw 'Existing installation or user profile on this runner' }
}
$runtime = Join-Path $env:LOCALAPPDATA 'ACC-Desktop-Build\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
$auth = Get-AuthenticodeSignature -LiteralPath $runtime
if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*') {
    throw 'The runtime was not signed by Microsoft.'
}

# Call the exact install operation in the verified EXE without simulating
# consent in any user session or adding an unattended install switch.
$assembly = [Reflection.Assembly]::LoadFrom($setup)
$entry = $assembly.GetType('AccStudio.Setup.Setup', $true)
$flags = [Reflection.BindingFlags]'NonPublic,Static'
if (-not $entry.GetMethod('HasFramework', $flags).Invoke($null, $null)) { throw '.NET Framework missing' }
$progress = [System.Progress[string]]::new()
Add-Type -Path (Join-Path $PSScriptRoot 'RunnerWindow.cs')
function Invoke-DesktopTestMsi([string]$mode, [string]$path) {
    $result = Start-Process -FilePath (Join-Path ([Environment]::SystemDirectory) 'msiexec.exe') -WindowStyle Hidden -Wait -PassThru -ArgumentList ($mode + ' "' + $path + '" /qn /norestart')
    return $result.ExitCode
}
$source = Join-Path $out 'ACC Studio'
$files = Get-ChildItem -LiteralPath $source -Recurse -File
function Assert-DesktopInstall {
    foreach ($file in $links) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Shortcut missing' }
    }
    foreach ($file in $files) {
        $target = Join-Path $destination $file.FullName.Substring($source.Length + 1)
        if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
            throw "Installed file did not match the package: $($file.Name)"
        }
    }
}
$installed = $false
$app = $null
try {
    $code = $entry.GetMethod('Install', $flags).Invoke($null, [object[]]@($progress, $false))
    if ($code -ne 0) { throw "Setup failed with code $code" }
    $installed = $true
    if (-not $entry.GetMethod('HasWebView', $flags).Invoke($null, $null)) { throw 'WebView2 missing' }
    Assert-DesktopInstall
    Write-Output "PASS installed $($files.Count) files, WebView2 and both shortcuts"
    # Reconfiguration must use the same package name even from another folder.
    $code = Invoke-DesktopTestMsi '/i' $package
    if ($code -ne 0) { throw "Standalone MSI after Setup failed with code $code" }
    Assert-DesktopInstall
    Write-Output 'PASS same build reinstalled with the MSI after Setup'
    $exe = Join-Path $destination 'ACC Studio.exe'
    $app = Start-Process -FilePath $exe -WorkingDirectory $destination -ArgumentList '--setup' -WindowStyle Hidden -PassThru
    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Milliseconds 500
        $app.Refresh()
        if ($app.HasExited) { throw "The installed application exited early with code $($app.ExitCode)" }
        if (Test-Path -LiteralPath $profileDir) {
            $views = Get-CimInstance -ClassName Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)"
            if ($views) { $ready = $true; break }
        }
    }
    if (-not $ready) { throw 'The installed app did not start a WebView2 process' }
    Start-Sleep -Seconds 3
    $app.Refresh()
    if ($app.HasExited -or -not $app.Responding) { throw 'The installed app stopped responding' }
    Write-Output 'PASS installed application started its connection screen'
    $marker = Join-Path $profileDir 'keep-on-uninstall.txt'
    [IO.File]::WriteAllText($marker, 'retained')
} finally {
    if ($null -ne $app -and -not $app.HasExited) {
        $requested = $app.CloseMainWindow() -or [RunnerWindow]::Close($app)
        if (-not $requested -or -not $app.WaitForExit(15000) -or $app.ExitCode -ne 0) {
            throw 'The fresh connection screen did not close'
        }
        Write-Output 'PASS installed window closed normally'
    }
    if ($installed) {
        $code = Invoke-DesktopTestMsi '/x' $package
        if ($code -ne 0) { throw "Removal failed with code $code" }
    }
}
foreach ($file in (@($exe) + $links)) {
    if (Test-Path -LiteralPath $file) { throw 'Uninstall left an executable or shortcut' }
}
if ([IO.File]::ReadAllText($marker) -ne 'retained') { throw 'Uninstall modified user data' }
Write-Output 'PASS uninstall removed the program and shortcuts and retained user data'

# An MSI-first install registers the published filename. With a different
# temporary name, rerunning Setup used to fail at RegisterProduct (1603).
if ((Invoke-DesktopTestMsi '/i' $package) -ne 0) { throw 'Standalone MSI install failed' }
try {
    $code = $entry.GetMethod('Install', $flags).Invoke($null, [object[]]@($progress, $false))
    if ($code -ne 0) { throw "Setup after standalone MSI failed with code $code" }
    Assert-DesktopInstall
    if ([IO.File]::ReadAllText($marker) -ne 'retained') { throw 'Reinstall modified user data' }
    Write-Output 'PASS same build reinstalled with Setup after the MSI and retained user data'
} finally {
    if ((Invoke-DesktopTestMsi '/x' $package) -ne 0) { throw 'Could not uninstall the reinstall test' }
}

# Exercise an upgrade separately from the clean install. The fixture uses
# the shipping installer generator and its own data-free, tiny file tree.
$fixture = & node.exe (Join-Path $PSScriptRoot 'upgrade-fixture.js')
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $fixture -PathType Leaf)) { throw 'Fixture build failed' }
$oldOnly = Join-Path $destination 'old-only.txt'
$engine = Join-Path $destination 'server\desktop\engine.js'
$expected = (Get-FileHash -LiteralPath (Join-Path $source 'server\desktop\engine.js')).Hash
if ((Invoke-DesktopTestMsi '/i' $fixture) -ne 0) { throw 'Previous version did not install' }
$removePackage = $fixture
try {
    if ([IO.File]::ReadAllText($oldOnly) -ne 'obsolete' -or (Get-FileHash -LiteralPath $engine).Hash -eq $expected) {
        throw 'Previous version did not set up the upgrade test'
    }
    $code = $entry.GetMethod('Install', $flags).Invoke($null, [object[]]@($progress, $false))
    if ($code -ne 0) { throw "Upgrade failed with code $code" }
    $removePackage = $package
    if ((Test-Path -LiteralPath $oldOnly) -or (Get-FileHash -LiteralPath $engine).Hash -ne $expected) {
        throw 'Upgrade did not remove obsolete files or replace the server'
    }
    foreach ($file in $links) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Upgrade lost a shortcut' }
    }
    if ([IO.File]::ReadAllText($marker) -ne 'retained') { throw 'Upgrade modified user data' }
    Write-Output 'PASS upgrade removed obsolete files, replaced the server and preserved shortcuts and user data'
    $result = Invoke-DesktopTestMsi '/i' $fixture
    if ($result -notin @(1603, 1638) -or (Test-Path -LiteralPath $oldOnly) -or
        (Get-FileHash -LiteralPath $engine).Hash -ne $expected) { throw "Downgrade was not blocked ($result)" }
    Write-Output 'PASS downgrade rejected with the installed server intact'
} finally {
    if ((Invoke-DesktopTestMsi '/x' $removePackage) -ne 0) { throw 'Could not uninstall the upgrade test' }
}
foreach ($file in (@($exe, $engine, $oldOnly) + $links)) {
    if (Test-Path -LiteralPath $file) { throw 'Uninstall after upgrade left a program file or shortcut' }
}
if ([IO.File]::ReadAllText($marker) -ne 'retained') { throw 'Uninstall after upgrade modified user data' }
Write-Output 'PASS uninstall after upgrade retained user data'
