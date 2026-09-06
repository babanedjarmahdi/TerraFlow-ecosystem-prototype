# TerraFlow Gallery — ngrok tunnel autostart (watchdog)
# Launches the ngrok tunnel to :3001 and keeps it alive if it ever exits,
# giving permanent public access at the account's dev-domain URL
# (https://prologue-traffic-refinish.ngrok-free.dev).
# Runs hidden, no window. Managed by a Startup-folder launcher at logon.
$ErrorActionPreference = 'Stop'
$base = 'C:\Users\USER\Desktop\CRM_PRO\TerraFlow ecosystem prototype'
$ngrok = Join-Path $base 'tools\ngrok\ngrok.exe'
$log = Join-Path $base 'data\tunnel-auto.log'
$ngrokLog = Join-Path $base 'data\tunnel-ngrok.log'

function Log($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch {}
}

Set-Location -LiteralPath $base
Log 'ngrok watchdog started'

while ($true) {
  if (Get-Process -Name ngrok -ErrorAction SilentlyContinue) {
    Log 'ngrok already running, sleeping'
  } else {
    Log 'starting ngrok tunnel'
    $arg = 'http 3001 --log "' + $ngrokLog + '"'
    $p = Start-Process -FilePath $ngrok -ArgumentList $arg -WorkingDirectory $base -WindowStyle Hidden -PassThru
    Start-Sleep -Seconds 8
    try {
      $m = Select-String -Path $ngrokLog -Pattern 'url=https://[^\s]+' -ErrorAction SilentlyContinue | Select-Object -Last 1
      if ($m) { Log ("tunnel URL: " + $m.Matches[0].Value) }
    } catch {}
    Wait-Process -Id $p.Id -ErrorAction SilentlyContinue
    Log ("ngrok exited code={0}" -f $p.ExitCode)
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Seconds 15
}