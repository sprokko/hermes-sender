$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Run only on the isolated Windows runner' }
$installer = (Resolve-Path 'release/hermes-sender-1.4.2-prova-isolata-setup.exe').Path
$target = Join-Path $env:LOCALAPPDATA 'Programs/hermes-sender-review-1.4.2'
$stable = Join-Path $env:APPDATA 'hermes-sender'
New-Item $stable -ItemType Directory -Force | Out-Null
$sentinel = Join-Path $stable 'review-isolation-sentinel.txt'
$marker = [guid]::NewGuid().ToString()
$marker | Set-Content $sentinel
$p = Start-Process $installer -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',"/LOG=`"$((Get-Location).Path)/reports/review-installer.log`"") -PassThru -Wait
if ($p.ExitCode -ne 0) { throw "Review installer failed: $($p.ExitCode)" }
if (Test-Path (Join-Path $target 'launcher.mjs')) { throw 'Production updater must not be included in the review installation' }
$server = $null
try {
  $server = Start-Process (Join-Path $target 'hermes-sender-review.exe') -PassThru
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  $proof = $null
  while ([DateTime]::UtcNow -lt $deadline) {
    try { $proof = Invoke-RestMethod 'http://127.0.0.1:4782/__preview/build' -TimeoutSec 2; break } catch { Start-Sleep -Milliseconds 400 }
  }
  if (!$proof -or $proof.mode -ne 'isolated-windows-review') { throw 'Installed review app did not start' }
  if ($proof.sourceCommit -ne (git rev-parse HEAD)) { throw 'Wrong review commit' }
  $health = Invoke-RestMethod 'http://127.0.0.1:4782/api/health'
  if (!$health.mock -or $health.version -ne '1.4.2') { throw 'Mock mode is mandatory' }
  $homeResponse = Invoke-WebRequest 'http://127.0.0.1:4782/'
  if ($homeResponse.StatusCode -ne 200 -or $homeResponse.Content -notmatch 'PROVA ISOLATA') { throw 'Installed review UI missing' }
  if ((Get-Content $sentinel -Raw).Trim() -ne $marker) { throw 'Stable data changed' }
  $second = Start-Process (Join-Path $target 'hermes-sender-review.exe') -PassThru
  # Close only the duplicate notification; no duplicate Node server may be spawned.
  Start-Sleep -Seconds 2
  $reviewNodes = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*demo-server.mjs*' })
  if ($reviewNodes.Count -ne 1) { throw 'Duplicate review server' }
  if (!$second.HasExited) { $second.CloseMainWindow() | Out-Null; if (!$second.WaitForExit(3000)) { $second.Kill() } }
  @{ installer='passed'; version='1.4.2'; port=4782; mock=$true; stableData='untouched'; duplicateServer='prevented'; realEmails=0; proof=$proof } | ConvertTo-Json -Depth 10 | Set-Content reports/review-installer-verification.json
} finally {
  if ($server -and !$server.HasExited) { $server.CloseMainWindow() | Out-Null; if (!$server.WaitForExit(15000)) { $server.Kill($true) } }
}
