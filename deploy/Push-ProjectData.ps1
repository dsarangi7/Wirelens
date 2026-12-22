<#
  Send the project data to the PRIVATE data repo on the company Gitea (run on the development PC). Its CI/CD job checks it and
  puts it live (deploy\CI-CD.md).

    .\deploy\Push-ProjectData.ps1 [-Message "..."] [-Projects <folder>] [-NoPush]

  The repo is <company Gitea>/<user>/Wirelens-data: the Gitea address is taken from this clone's origin remote.
  CONFIDENTIAL data: the script refuses github.com and any repo that can be read without a sign-in.
#>
param(
  [string]$Message = 'Project data update',
  [string]$Repo = '',
  [string]$Projects = '',
  [string]$Work = '',
  [switch]$NoPush
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (-not $Repo) {
  $origin = git -C $root remote get-url origin
  if ($origin -notmatch 'Wirelens(\.git)?$') { throw "origin is not the Wirelens repo: $origin" }
  $Repo = $origin -replace 'Wirelens(\.git)?$', 'Wirelens-data.git'
}
if (-not $Work) { $Work = Join-Path $root 'dist\wirelens-data' }
$local = Test-Path $Repo
if (-not $local) {
  $uri = [uri]$Repo
  if ($uri.Host -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)') { throw "Confidential data only goes to the company network, not to $($uri.Host)." }
  # private = not found without a sign-in
  try { $code = [int](Invoke-WebRequest ($Repo -replace '\.git$', '') -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0).StatusCode }
  catch { $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 } }
  if ($code -eq 200) { throw 'STOP: the data repo can be opened without a sign-in. Make it private in Gitea first (Settings, Visibility).' }
  if ($code -eq 0) { throw "Gitea does not answer: $Repo" }
}

$ErrorActionPreference = 'Continue'      # git writes progress to stderr
if (-not (Test-Path (Join-Path $Work '.git'))) {
  git clone -q --depth 1 $Repo $Work
  if ($LASTEXITCODE -ne 0) { throw "Could not clone $Repo. Create the private repo Wirelens-data in Gitea first, and sign in." }
} else {
  if ((git -C $Work remote get-url origin) -ne $Repo) { throw "$Work belongs to another repo" }
}
git -C $Work config core.autocrlf false
git -C $Work symbolic-ref HEAD refs/heads/main
git -C $Work fetch -q origin 2>$null
git -C $Work rev-parse -q --verify origin/main 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) { git -C $Work reset -q --hard origin/main; if ($LASTEXITCODE -ne 0) { throw 'git reset failed' } }

$ErrorActionPreference = 'Stop'
$pack = @{ DataDir = $Work }; if ($Projects) { $pack.Projects = $Projects }
& (Join-Path $PSScriptRoot 'Make-ServerPackage.ps1') @pack
New-Item -ItemType Directory -Force (Join-Path $Work '.gitea\workflows') | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'data-repo\ci-cd.yml') (Join-Path $Work '.gitea\workflows\ci-cd.yml') -Force
Copy-Item (Join-Path $PSScriptRoot 'data-repo\README.md') $Work -Force
[IO.File]::WriteAllText((Join-Path $Work '.gitattributes'), "* -text`n*.glb binary`n")
node (Join-Path $root 'tools\check-data.js') (Join-Path $Work 'projects')
if ($LASTEXITCODE -ne 0) { throw 'The project data is not complete: nothing was sent.' }

$ErrorActionPreference = 'Continue'
git -C $Work add -A
git -C $Work diff --cached --quiet
if ($LASTEXITCODE -eq 0) { Write-Host 'No change in the project data.' }
else {
  git -C $Work diff --cached --stat | Select-Object -Last 12
  git -C $Work commit -q -m $Message
  if ($LASTEXITCODE -ne 0) { throw 'git commit failed' }
}
if ($NoPush) { Write-Host "Not pushed (-NoPush): $Work"; exit 0 }
git -C $Work push -q origin HEAD:refs/heads/main
if ($LASTEXITCODE -ne 0) { throw 'git push failed (sign-in to Gitea?)' }
Write-Host 'Sent. Gitea, Wirelens-data, Actions shows the check and the deploy.' -ForegroundColor Green
exit 0
