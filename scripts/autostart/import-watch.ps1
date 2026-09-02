# TerraFlow Gallery — Import watcher autostart (watchdog)
# Runs packages/ingest/src/index.js --watch so new/folder changes are ingested.
# Runs hidden, no window. Managed by a Scheduled Task at logon.
$ErrorActionPreference = 'Continue'
$base = 'C:\Users\USER\Desktop\CRM_PRO\TerraFlow ecosystem prototype'
$node = 'C:\Program Files\nodejs\node.exe'
$log = Join-Path $base 'data\watch-auto.log'

function Log($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch {}
}

Set-Location -LiteralPath $base
Log 'import watch watchdog started'

while ($true) {
  Log 'starting import watcher'
  $p = Start-Process -FilePath $node -ArgumentList @('packages\ingest\src\index.js','--watch') -WorkingDirectory $base -WindowStyle Hidden -PassThru
  try { Wait-Process -Id $p.Id -ErrorAction SilentlyContinue } catch {}
  Log 'import watcher exited; will restart'
  Start-Sleep -Seconds 5
}