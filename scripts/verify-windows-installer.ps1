$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$installer = (Resolve-Path 'release/hermes-sender-setup.exe').Path
$tray = (Resolve-Path 'windows/tray/publish/hermes-sender.exe').Path
$metadata = @()
foreach ($file in @($installer, $tray)) {
    $info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($file)
    $entry = @{ file = (Split-Path $file -Leaf); productName = ([string]$info.ProductName).TrimEnd(); productVersion = ([string]$info.ProductVersion).TrimEnd(); fileVersion = ([string]$info.FileVersion).TrimEnd(); signature = (Get-AuthenticodeSignature $file).Status.ToString() }
    $metadata += $entry
    $entry | ConvertTo-Json -Compress | Write-Host
    # Inno Setup reserves fixed-size version resources with trailing spaces.
    if ($entry.productName -ne 'hermes sender') { throw "Incorrect product name '$($info.ProductName)': $file" }
    if ($entry.productVersion -ne $version) { throw "Incorrect product version $($info.ProductVersion): $file" }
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
Get-ChildItem 'windows/tray/publish' -File -Recurse | ForEach-Object {
    $relative = [IO.Path]::GetRelativePath((Resolve-Path 'windows/tray/publish').Path, $_.FullName)
    $installed = Join-Path $target $relative
    if (!(Test-Path $installed) -or (Get-FileHash $installed).Hash -ne (Get-FileHash $_.FullName).Hash) { throw "Missing or altered tray publish dependency: $relative" }
}
@{ version = $version; platform = 'win-x64'; installer = 'passed'; trayMetadata = 'passed'; logo = 'passed'; metadata = $metadata } | ConvertTo-Json | Set-Content reports/installer-verification.json
Write-Host "Verified hermes sender $version Windows installer and tray metadata."
