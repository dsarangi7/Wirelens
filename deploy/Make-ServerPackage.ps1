<#
  Build the Wirelens server package (run on the development PC, in PowerShell, from anywhere).

    .\deploy\Make-ServerPackage.ps1 [-ServerUrl http://<server>] [-Out <folder>]

  Output: dist\Wirelens-server-package.zip (dist\ is git-ignored), containing
    SERVER.md, nginx-wirelens.conf, Update-Wirelens.ps1   (install / update guide and scripts)
    Wirelens-data.zip                                     (projects\: racks.local.json + rack models + offline copies, CONFIDENTIAL)
  The code itself is not in the package: the server pulls it from Gitea.
#>
param(
  [string]$ServerUrl = 'http://<server>',
  [string]$Out,
  [string]$Projects,      # the projects folder (default: this clone's)
  [string]$DataDir        # only write the data (projects\, without offline copies) into this folder: used by Push-ProjectData.ps1
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (-not $Projects) { $Projects = Join-Path $root 'projects' }
$dataRoot = Split-Path (Resolve-Path $Projects).Path -Parent      # rack urls start with projects/
if (-not $Out) { $Out = Join-Path $root 'dist' }
$stage = Join-Path $Out 'stage'
$data = if ($DataDir) { $DataDir } else { Join-Path $stage 'data' }
if ($DataDir) { if (Test-Path (Join-Path $data 'projects')) { Remove-Item (Join-Path $data 'projects') -Recurse -Force } }
elseif (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $data 'projects') | Out-Null

# project data: the picker list + every rack file it points to, plus its model (.glb) and parts list
$list = Get-Content (Join-Path $dataRoot 'projects\racks.local.json') -Raw | ConvertFrom-Json
Copy-Item (Join-Path $dataRoot 'projects\racks.local.json') (Join-Path $data 'projects')
$files = New-Object System.Collections.Generic.HashSet[string]
foreach ($r in $list) {
  $rel = $r.url -replace '/', '\'
  $dir = Split-Path $rel -Parent
  Get-ChildItem (Join-Path $dataRoot $dir) -File | Where-Object { $_.Extension -in '.json', '.glb' } |
    ForEach-Object { [void]$files.Add((Join-Path $dir $_.Name)) }
}
foreach ($f in $files) {
  $dst = Join-Path $data $f
  New-Item -ItemType Directory -Force (Split-Path $dst -Parent) | Out-Null
  Copy-Item (Join-Path $dataRoot $f) $dst
}
# server-side tools kept with the project data (e.g. the harness BOM generator the admin service runs for the BOM tab):
# projects\server-tools.txt lists folders under projects\, one per line; their .js files go in the package.
# nginx serves nothing under projects\<folder>\ except cad\, so they stay private.
$toolList = Join-Path $dataRoot 'projects\server-tools.txt'
if (Test-Path $toolList) {
  foreach ($d in (Get-Content $toolList | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') })) {
    $srcDir = Join-Path $dataRoot ('projects\' + $d)
    if (-not (Test-Path $srcDir)) { throw "server-tools.txt: no folder projects\$d" }
    $dstDir = Join-Path $data ('projects\' + $d); New-Item -ItemType Directory -Force $dstDir | Out-Null
    Get-ChildItem $srcDir -File -Filter *.js | ForEach-Object { Copy-Item $_.FullName $dstDir; [void]$files.Add('projects\' + $d + '\' + $_.Name) }
  }
}
if ($DataDir) { Write-Host "Data: $($files.Count) files in $data"; return }
# offline copies (home page "Download for offline use"): one zip per project + one with everything, and offline.json
$offTools = Join-Path $root 'tools\offline'
if (-not (Test-Path (Join-Path $offTools 'node_modules\esbuild'))) { Push-Location $offTools; npm install --no-audit --no-fund; Pop-Location }
node (Join-Path $root 'tools\make-offline.js') --dir (Join-Path $stage 'data\projects')
if ($LASTEXITCODE) { throw 'Building the offline copies failed (tools/make-offline.js)' }

$dataZip = Join-Path $stage 'Wirelens-data.zip'
Compress-Archive -Path (Join-Path $stage 'data\projects') -DestinationPath $dataZip
Remove-Item (Join-Path $stage 'data') -Recurse -Force

# guide + scripts
Copy-Item (Join-Path $PSScriptRoot 'nginx-wirelens.conf'), (Join-Path $PSScriptRoot 'Update-Wirelens.ps1') $stage
$gitea = (git -C $root remote get-url origin) 2>$null
if (-not $gitea) { $gitea = '<Gitea URL of Wirelens>' }
$commit = (git -C $root log --oneline -1) 2>$null
(Get-Content (Join-Path $PSScriptRoot 'SERVER.md') -Raw).Replace('{{SERVER}}', $ServerUrl).Replace('{{GITEA}}', $gitea).
  Replace('{{BUILT}}', (Get-Date -Format 'yyyy-MM-dd HH:mm') + ', code at ' + $commit + ', ' + $files.Count + ' data files') |
  Set-Content (Join-Path $stage 'SERVER.md') -Encoding utf8

$zip = Join-Path $Out 'Wirelens-server-package.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
Remove-Item $stage -Recurse -Force
$git = git -C $root status --porcelain -- index.html js assets
if ($git) { Write-Warning 'index.html / js / assets have uncommitted changes: commit and push them, or the server (git pull) will not get them.' }
Write-Host ("Package: {0} ({1:N1} MB, {2} data files)" -f $zip, ((Get-Item $zip).Length / 1MB), $files.Count)
