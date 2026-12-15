$ErrorActionPreference = 'Stop'
$stage = Join-Path (Get-Location) 'release/review-stage'
$app = Join-Path $stage 'app'
New-Item $app -ItemType Directory -Force | Out-Null
New-Item (Join-Path $stage 'runtime') -ItemType Directory -Force | Out-Null
foreach ($entry in @('dist','node_modules','drizzle','package.json')) { Copy-Item $entry (Join-Path $app $entry) -Recurse -Force }
Copy-Item windows/review/server.mjs (Join-Path $app 'demo-server.mjs')
Copy-Item windows/review/LEGGIMI.txt (Join-Path $stage 'LEGGIMI.txt')
Copy-Item windows/review/publish/hermes-sender-review.exe (Join-Path $stage 'hermes-sender-review.exe')
Copy-Item (node -p 'process.execPath') (Join-Path $stage 'runtime/node.exe')
$proof = @{ version='1.4.2'; sourceCommit=(git rev-parse HEAD); baseCommit='8507c0af86748d3cbac2cbf849dc0a9d7c563821'; mode='isolated-windows-review'; builtAt=[DateTime]::UtcNow.ToString('o'); assets=@{} }
Get-ChildItem (Join-Path $app 'dist/web') -File -Recurse | ForEach-Object { $proof.assets[$_.FullName.Substring($app.Length+1)] = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
$proof | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $app 'build-info.json') -Encoding utf8
