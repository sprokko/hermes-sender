$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json).version
$stage = Join-Path $projectRoot 'release/stage'
$versionDir = Join-Path $stage "versions/$version"

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item $versionDir -ItemType Directory -Force | Out-Null
New-Item (Join-Path $stage 'runtime') -ItemType Directory -Force | Out-Null
New-Item (Join-Path $stage 'assets') -ItemType Directory -Force | Out-Null

foreach ($name in @('dist', 'node_modules', 'drizzle', 'package.json', 'launcher')) {
    Copy-Item (Join-Path $projectRoot $name) (Join-Path $versionDir $name) -Recurse -Force
}
# Keep the installer payload consistent with the updater: dependency test fixtures are not runtime files.
$dependencyTests = Join-Path $versionDir 'node_modules/@fastify/send/test'
if (Test-Path $dependencyTests) { Remove-Item $dependencyTests -Recurse -Force }
Copy-Item (Join-Path $projectRoot 'launcher/launcher.mjs') (Join-Path $stage 'launcher.mjs')
Copy-Item (Join-Path $projectRoot 'assets/hermes-sender.ico') (Join-Path $stage 'assets/hermes-sender.ico')
# A self-contained publish can still emit native DLLs beside the single-file executable.
# Ship the complete output; testing on a runner with .NET installed must not hide missing files.
Copy-Item (Join-Path $projectRoot 'windows/tray/publish/*') $stage -Recurse -Force
Get-ChildItem (Join-Path $projectRoot 'windows/tray/publish') -Recurse -File |
    Select-Object Name, Length | ConvertTo-Json | Set-Content (Join-Path $projectRoot 'reports/tray-publish-files.json')
Copy-Item (node -p 'process.execPath') (Join-Path $stage 'runtime/node.exe')
Write-Host "Staged hermes sender $version at $stage"
