# Put Wirelens live on the production server. Run by the CI/CD jobs (deploy/CI-CD.md) or by hand on the server:
#   deploy-server.ps1 [-Sha <commit>]          code: git pull, restart the admin service if it changed, check
#   deploy-server.ps1 -DataFrom <projects>     project data: check the folder, mirror it to projects\, check
# Both rebuild the offline copies (home page downloads) when what is in them changed.
# With CI/CD, GITEA_TOKEN in the environment lets git fetch without a stored sign-in.
param(
  [string]$Path = 'C:\apps\Wirelens',
  [string]$Branch = 'main',
  [string]$Sha = '',
  [string]$DataFrom = '',
  [string]$Task = 'AYK_Wirelens_Admin',
  [string]$SiteUrl = 'http://127.0.0.1:3002/wirelens/',     # 401 = up (sign-in needed)
  [string]$AdminUrl = 'http://127.0.0.1:3015/health',
  [switch]$NoOffline,
  [switch]$NoCheck
)
function Fail($msg) { Write-Host $msg -ForegroundColor Red; exit 1 }
function Git {
  $extra = @('-c', "safe.directory=$($Path -replace '\\', '/')")
  if ($env:GITEA_TOKEN) { $extra += @('-c', "http.extraHeader=Authorization: token $env:GITEA_TOKEN") }
  & git.exe -C $Path @extra @args
}
if (-not (Test-Path (Join-Path $Path '.git'))) { Fail "$Path is not a git clone (see deploy\SERVER.md, first install)." }
$projects = Join-Path $Path 'projects'
$offline = $false; $restart = $false

if ($DataFrom) {
  Write-Host '1/4 checking the project data' -ForegroundColor Cyan
  if (-not (Test-Path (Join-Path $DataFrom 'racks.local.json'))) { Fail "No racks.local.json in $DataFrom. Nothing changed." }
  node (Join-Path $Path 'tools\check-data.js') $DataFrom
  if ($LASTEXITCODE -ne 0) { Fail 'The project data is not complete. Nothing changed.' }
  Write-Host "2/4 copying it to $projects" -ForegroundColor Cyan
  # An unchanged file keeps its date on the site: browsers then keep their copy of the big models after an update
  # (the job's checkout gives every file a new date, and nginx builds the ETag from date and size).
  $src = (Resolve-Path $DataFrom).Path.TrimEnd('\'); $same = 0
  foreach ($f in Get-ChildItem $src -Recurse -File) {
    $live = Join-Path $projects $f.FullName.Substring($src.Length + 1)
    if (-not (Test-Path -LiteralPath $live)) { continue }
    $old = Get-Item -LiteralPath $live
    if ($old.Length -eq $f.Length -and (Get-FileHash -LiteralPath $live).Hash -eq (Get-FileHash -LiteralPath $f.FullName).Hash) { $f.LastWriteTimeUtc = $old.LastWriteTimeUtc; $same++ }
  }
  Write-Host "   $same files unchanged"
  # /XF: the offline copies are made here, they are not part of the data
  robocopy $DataFrom $projects /MIR /XF Wirelens-offline-*.zip offline.json /R:3 /W:2 /NFL /NDL /NJH /NP | Out-Host
  if ($LASTEXITCODE -ge 8) { Fail "Copying the project data failed (robocopy $LASTEXITCODE): run the job again." }
  $offline = $true
} else {
  Write-Host '1/4 getting the code' -ForegroundColor Cyan
  if (Git status --porcelain --untracked-files=no) { Fail "Files were changed by hand in $Path (git status): undo them first. Nothing changed." }
  $before = Git rev-parse HEAD
  if ((Git rev-parse --abbrev-ref HEAD) -ne $Branch) {
    Git fetch -q origin $Branch; if ($LASTEXITCODE -ne 0) { Fail 'git fetch failed. Nothing changed.' }
    Git checkout -q $Branch;     if ($LASTEXITCODE -ne 0) { Fail "Could not switch to $Branch. Nothing changed." }
  }
  Git pull -q --ff-only origin $Branch
  if ($LASTEXITCODE -ne 0) { Fail 'git pull failed (sign-in, or the server folder has its own commits). Nothing changed.' }
  if ($Sha) { Git merge-base --is-ancestor $Sha HEAD; if ($LASTEXITCODE -ne 0) { Fail "Commit $Sha is not on the server after the pull." } }
  $after = Git rev-parse HEAD
  Write-Host "   $($before.Substring(0,7)) -> $(Git log -1 --oneline)"
  $changed = if ($before -ne $after) { @(Git diff --name-only $before $after) } else { @() }
  $offline = [bool]($changed | Where-Object { $_ -match '^(index\.html|js/|assets/|tools/(make-offline|offline/))' })
  $restart = [bool]($changed | Where-Object { $_ -match '^deploy/admin/' })
  Write-Host "2/4 $($changed.Count) files changed" -ForegroundColor Cyan
}

if ($restart) {
  Write-Host "3/4 admin service changed: restarting $Task" -ForegroundColor Cyan
  Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2
  try { Start-ScheduledTask -TaskName $Task -ErrorAction Stop } catch { Fail "Could not start $Task : $($_.Exception.Message)" }
} else { Write-Host '3/4 no restart needed (nginx serves the new files at once)' -ForegroundColor Cyan }

Write-Host '4/4 checking the site' -ForegroundColor Cyan
$need = 'index.html', 'js\guide3d.js', 'js\guide-data.js', 'js\racks.js', 'assets\guide\racks.json', 'projects\racks.local.json'
$missing = $need | Where-Object { -not (Test-Path (Join-Path $Path $_)) }
if ($missing) { Fail ('Missing: ' + ($missing -join ', ')) }
node (Join-Path $Path 'tools\check-data.js') $projects
if ($LASTEXITCODE -ne 0) { Fail 'The live project data is not complete.' }
if (-not $NoCheck) {
  foreach ($u in $SiteUrl, $AdminUrl) {
    $code = 0
    for ($i = 0; $i -lt 15; $i++) {
      try { $code = [int](Invoke-WebRequest $u -UseBasicParsing -TimeoutSec 5).StatusCode }
      catch { $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 } }
      if ($code -eq 200 -or ($u -eq $SiteUrl -and $code -eq 401)) { break }
      Start-Sleep -Seconds 2
    }
    if ($code -ne 200 -and -not ($u -eq $SiteUrl -and $code -eq 401)) { Fail "$u does not answer (code $code). Check nginx and the task $Task." }
    Write-Host "   $u answers $code"
  }
}
Write-Host "SITE LIVE: code at $(Git log -1 --oneline)" -ForegroundColor Green

if ($offline -and -not $NoOffline) {
  Write-Host 'Rebuilding the offline copies' -ForegroundColor Cyan
  $tools = Join-Path $Path 'tools\offline'; $lock = Join-Path $tools 'package-lock.json'; $stamp = Join-Path $tools 'node_modules\.wirelens-lock'
  $want = (Get-FileHash $lock).Hash
  if (-not (Test-Path $stamp) -or (Get-Content $stamp) -ne $want) {
    Push-Location $tools; npm ci --no-audit --no-fund | Out-Host; $rc = $LASTEXITCODE; Pop-Location
    if ($rc -ne 0) { Fail 'The site IS updated, but npm ci (tools\offline) failed: the offline copies are still the old ones.' }
    Set-Content $stamp $want
  }
  $tmp = Join-Path $env:TEMP ('wirelens-offline-' + [guid]::NewGuid())
  node (Join-Path $Path 'tools\make-offline.js') --dir $tmp
  if ($LASTEXITCODE -ne 0) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue; Fail 'The site IS updated, but building the offline copies failed: they are still the old ones.' }
  try {
    $new = Get-ChildItem $tmp -File
    $new | Where-Object Extension -eq '.zip' | Copy-Item -Destination $projects -Force -ErrorAction Stop
    Copy-Item (Join-Path $tmp 'offline.json') $projects -Force -ErrorAction Stop
    Get-ChildItem $projects -Filter 'Wirelens-offline-*.zip' | Where-Object { $new.Name -notcontains $_.Name } | Remove-Item -Force
  } catch { Fail "The site IS updated, but the offline copies could not be replaced (a download running?): $($_.Exception.Message)" }
  finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
Write-Host 'DONE' -ForegroundColor Green
exit 0
