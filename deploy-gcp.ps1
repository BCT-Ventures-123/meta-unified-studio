# Update the Google Cloud server with the last COMMITTED code (same code that git push sends out).
# Run from the meta-studio folder:  .\deploy-gcp.ps1
# Settings, tokens and data on the server are never touched, and timers stay as they are.
$ErrorActionPreference = 'Stop'
$server = 'deploy@34.93.113.199'
$key = Join-Path $HOME '.ssh\meta-studio-gcp'
$opts = @('-i', $key, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20')
$pack = Join-Path $env:TEMP 'meta-studio-code.tgz'
Set-Location $PSScriptRoot

$changed = git status --porcelain -- server.js lib public package.json package-lock.json
if ($changed) { Write-Warning "These uncommitted changes will NOT be deployed:`n$($changed -join "`n")" }

git archive --format=tar.gz -o $pack HEAD server.js lib public package.json package-lock.json
if ($LASTEXITCODE -ne 0) { throw 'Could not pack the code.' }
scp @opts -q $pack "${server}:/home/deploy/code.tgz"
if ($LASTEXITCODE -ne 0) { throw 'Upload failed. Nothing on the server changed.' }

# the server script keeps the previous code and puts it back if the new one does not answer
$remoteScript = Join-Path $env:TEMP 'deploy-gcp-remote.sh'
[IO.File]::WriteAllText($remoteScript, ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'deploy-gcp-remote.sh')) -replace "`r", ''))
scp @opts -q $remoteScript "${server}:/home/deploy/deploy.sh"
if ($LASTEXITCODE -ne 0) { throw 'Upload failed. Nothing on the server changed.' }
ssh @opts $server 'sudo bash /home/deploy/deploy.sh'
$code = $LASTEXITCODE
Remove-Item $pack -ErrorAction SilentlyContinue
if ($code -ne 0) { throw 'Update failed; see the messages above.' }
Write-Host "Live: https://34-93-113-199.sslip.io  (commit $(git log -1 --format=%h))"
