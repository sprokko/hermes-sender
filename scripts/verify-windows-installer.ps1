$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$installer = (Resolve-Path 'release/hermes-sender-setup.exe').Path
$tray = (Resolve-Path 'windows/tray/publish/hermes-sender.exe').Path
foreach ($file in @($installer, $tray)) {
    $info = (Get-Item $file).VersionInfo
    if ($info.ProductName -ne 'hermes sender') { throw "Incorrect product name: $file" }
    if ($info.ProductVersion -ne $version) { throw "Incorrect product version $($info.ProductVersion): $file" }
}
$target = Join-Path $env:RUNNER_TEMP 'hermes sender installer validation'
$log = Join-Path (Get-Location) 'reports/installer.log'
New-Item reports -ItemType Directory -Force | Out-Null
$process = Start-Process $installer -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/TASKS=""', "/DIR=`"$target`"", "/LOG=`"$log`"") -PassThru -Wait
if ($process.ExitCode -ne 0) { throw "Installer exit: $($process.ExitCode)" }
$state = Get-Content (Join-Path $target 'current.json') -Raw | ConvertFrom-Json
if ($state.current -ne $version) { throw 'Installed version mismatch' }
foreach ($file in @('runtime/node.exe', 'hermes-sender.exe', 'launcher.mjs', 'assets/hermes-sender.ico', "versions/$version/dist/server/index.js")) {
    if (-not (Test-Path (Join-Path $target $file))) { throw "Missing installed file: $file" }
}
if ((Get-FileHash (Join-Path $target 'assets/hermes-sender.ico')).Hash -ne (Get-FileHash 'assets/hermes-sender.ico').Hash) { throw 'Official icon mismatch' }
@{ version = $version; platform = 'win-x64'; installer = 'passed'; trayMetadata = 'passed'; logo = 'passed' } | ConvertTo-Json | Set-Content reports/installer-verification.json
Write-Host "Verified hermes sender $version Windows installer and tray metadata."
