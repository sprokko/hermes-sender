$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'CI Windows only' }
$target = Join-Path $env:RUNNER_TEMP 'hermes sender installer validation'
$sandbox = Join-Path $env:RUNNER_TEMP "startup-$([guid]::NewGuid().ToString('N'))"
New-Item $sandbox -ItemType Directory -Force | Out-Null
'{"autoUpdate":false,"mailboxes":[]}' | Set-Content (Join-Path $sandbox 'settings.json') -Encoding utf8
$names = @('HERMES_SENDER_DATA_DIR','NODE_ENV','HERMES_SENDER_RELEASES_URL','MOCK','HERMES_SENDER_DEV','PORT','NODE_OPTIONS','DOTNET_ROOT','DOTNET_ROOT_X64','DOTNET_MULTILEVEL_LOOKUP')
$before = @{}
foreach ($name in $names) { $before[$name] = [Environment]::GetEnvironmentVariable($name) }
$tray = $null
try {
  if (Get-NetTCPConnection -LocalPort 4780 -State Listen -ErrorAction SilentlyContinue) { throw 'Refusing to touch an existing port 4780 listener' }
  $env:HERMES_SENDER_DATA_DIR = $sandbox
  $env:NODE_ENV = 'test'
  $env:HERMES_SENDER_RELEASES_URL = 'http://127.0.0.1:9/no-external-release-check'
  $env:MOCK = '1'; $env:HERMES_SENDER_DEV = '1'; $env:PORT = '47001'; $env:NODE_OPTIONS = '--this-invalid-option-must-be-removed'
  $env:DOTNET_ROOT = Join-Path $sandbox 'no-global-dotnet'
  $env:DOTNET_ROOT_X64 = $env:DOTNET_ROOT
  $env:DOTNET_MULTILEVEL_LOOKUP = '0'
  $tray = Start-Process (Join-Path $target 'hermes-sender.exe') -PassThru
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  $health = $null
  while ([DateTime]::UtcNow -lt $deadline) {
    try { $health = Invoke-RestMethod 'http://127.0.0.1:4780/api/health' -TimeoutSec 2; break } catch { Start-Sleep -Milliseconds 400 }
  }
  if (!$health -or $health.version -ne '1.4.2' -or $health.mock) { throw 'Installed production app did not start on 4780' }
  $homeResponse = Invoke-WebRequest 'http://127.0.0.1:4780/'
  if ($homeResponse.StatusCode -ne 200 -or $homeResponse.Content -notmatch '<html|<!doctype html') { throw 'Installed UI is not served' }
  $second = Start-Process (Join-Path $target 'hermes-sender.exe') -PassThru
  $third = Start-Process (Join-Path $target 'hermes-sender.exe') -PassThru
  if (!$second.WaitForExit(15000) -or !$third.WaitForExit(15000)) { throw 'Duplicate tray instances did not exit' }
  if ($second.ExitCode -ne 0 -or $third.ExitCode -ne 0) { throw 'Duplicate startup failed' }
  $launchers = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine.Contains($target) -and $_.CommandLine -match 'launcher\.mjs' })
  $servers = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine.Contains($target) -and $_.CommandLine -match 'dist[\\/]server[\\/]index\.js' })
  if ($launchers.Count -ne 1 -or $servers.Count -ne 1) { throw 'Concurrent startup created duplicate processes' }
  @{ result='passed'; version='1.4.2'; port=4780; homepage=200; inheritedDevFlags='removed'; globalDotnetLookup='disabled'; concurrentTrayInstances=3; launchers=$launchers.Count; servers=$servers.Count; database=$sandbox; realEmails=0 } | ConvertTo-Json | Set-Content reports/installed-startup.json
} finally {
  try { Invoke-RestMethod 'http://127.0.0.1:4780/api/version/quit' -Method Post -ContentType 'application/json' -Body '{}' | Out-Null } catch { }
  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  while ((Get-NetTCPConnection -LocalPort 4780 -State Listen -ErrorAction SilentlyContinue) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
  if ($tray -and !$tray.HasExited) { $tray.Kill() }
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $before[$name]) }
}
