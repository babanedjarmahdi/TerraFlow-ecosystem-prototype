# TerraFlow Gallery — Public tunnel autostart (watchdog)
# Runs cloudflared quick-tunnel -> http://localhost:3001 and keeps it alive.
# Runs hidden, no window. Managed by a Scheduled Task at logon.
$ErrorActionPreference = 'Continue'
$base = 'C:\Users\USER\Desktop\CRM_PRO\TerraFlow ecosystem prototype'
$cf = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
$log = Join-Path $base 'data\tunnel-auto.log'
$urlFile = Join-Path $base 'data\tunnel-url.txt'

function Log($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch {}
}

Set-Location -LiteralPath $base
Log 'tunnel watchdog started'

# Give the server a chance to be up before (re)starting the tunnel.
Start-Sleep -Seconds 5

while ($true) {
  if (Get-Process -Name cloudflared -ErrorAction SilentlyContinue) {
    Log 'cloudflared already running, sleeping'
  } else {
    Log 'starting cloudflared tunnel'
    try {
      Remove-Item -LiteralPath $urlFile -ErrorAction SilentlyContinue
    } catch {}
    $p = Start-Process -FilePath $cf -ArgumentList @('tunnel','--url','http://localhost:3001','--no-autoupdate','--logfile',('"{0}"' -f $urlFile),'--loglevel','info') -WorkingDirectory $base -WindowStyle Hidden -PassThru
    try { Wait-Process -Id $p.Id -ErrorAction SilentlyContinue } catch {}
    Log 'cloudflared exited; will restart'
    Start-Sleep -Seconds 5
  }
  Start-Sleep -Seconds 15
}