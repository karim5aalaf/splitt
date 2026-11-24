# Resets the local demo database to fresh demo data (trips for "tomorrow").
# Used by "Reset Splitt demo data.cmd". Takes a backup first.
$ErrorActionPreference = 'Stop'
$backend = Split-Path -Parent $PSScriptRoot
Set-Location $backend

# 1. Stop the running Splitt server (and the window it runs in), if any.
$listener = Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  $procs = @{}
  Get-CimInstance Win32_Process | ForEach-Object { $procs[[int]$_.ProcessId] = $_ }
  $top = [int]$listener.OwningProcess
  while ($true) {
    $parent = $procs[[int]$procs[$top].ParentProcessId]
    if (-not $parent -or $parent.Name -notin @('cmd.exe', 'node.exe')) { break }
    $top = [int]$parent.ProcessId
  }
  Write-Host 'Stopping the Splitt server...'
  & taskkill.exe /PID $top /T /F | Out-Null
  for ($i = 0; $i -lt 20 -and (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
}

# 2. Backup, then wipe and load fresh demo data.
if (Test-Path 'data\splitt.db') {
  Write-Host 'Saving a backup of the current data...'
  & npm.cmd run backup --silent
  if ($LASTEXITCODE -ne 0) { throw 'Backup failed, so nothing was reset.' }
}
Write-Host 'Loading fresh demo data...'
& npm.cmd run seed --silent
if ($LASTEXITCODE -ne 0) { throw 'Loading demo data failed.' }
Write-Host 'Done: fresh demo data loaded.'
