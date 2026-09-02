# TerraFlow Gallery — Server autostart (watchdog)
# Launches the gallery API on :3001 and keeps it alive if it ever exits.
# Runs hidden, no window. Managed by a Scheduled Task at logon.
$ErrorActionPreference = 'Stop'
$base = 'C:\Users\USER\Desktop\CRM_PRO\TerraFlow ecosystem prototype'
$node = 'C:\Program Files\nodejs\node.exe'
$log = Join-Path $base 'data\server-auto.log'

function Log($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch {}
}

Set-Location -LiteralPath $base
Log 'server watchdog started'

while ($true) {
  # Only start if something isn't already bound to :3001.
  $probe = Test-NetConnection -ComputerName 127.0.0.1 -Port 3001 -WarningAction SilentlyContinue -InformationLevel Quiet
  if ($probe -eq $true) {
    Log 'server already up on :3001, sleeping'
  } else {
    Log 'starting server'
    $p = Start-Process -FilePath $node -ArgumentList 'apps\api\src\server.js' -WorkingDirectory $base -WindowStyle Hidden -PassThru
    # Watch this single child until it exits.
    Wait-Process -Id $p.Id -ErrorAction SilentlyContinue
    Log ("server exited code={0}" -f $p.ExitCode)
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Seconds 10
}