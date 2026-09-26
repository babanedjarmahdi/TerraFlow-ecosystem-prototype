# TerraFlow Gallery — public tunnel watchdog
# Prefers Cloudflare quick tunnel (no bandwidth quota). Falls back to logging
# the ngrok URL when that tunnel is the one that's up.
# Writes the live URL to data\tunnel-auto.log for show-url.cmd / start.cmd.
$ErrorActionPreference = 'SilentlyContinue'
$base = 'C:\Users\USER\Desktop\CRM_PRO\TerraFlow ecosystem prototype'
$cf = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
$ngrok = Join-Path $base 'tools\ngrok\ngrok.exe'
$log = Join-Path $base 'data\tunnel-auto.log'
$cfLog = Join-Path $base 'data\tunnel-cloudflared.log'
$ngrokLog = Join-Path $base 'data\tunnel-ngrok.log'

function Log($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch {}
}

function Get-CfUrl {
  if (-not (Test-Path $cfLog)) { return $null }
  $m = Select-String -Path $cfLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -Last 1
  if ($m) { return $m.Matches[0].Value }
  return $null
}

function Test-App {
  try {
    $r = Invoke-WebRequest -Uri 'http://localhost:3001/login' -UseBasicParsing -TimeoutSec 3 -Method Head
    return $true
  } catch { return $false }
}

Set-Location -LiteralPath $base
Log 'tunnel watchdog started (cloudflared preferred)'

$lastLogged = $null
while ($true) {
  $cfUp = [bool](Get-Process -Name cloudflared -ErrorAction SilentlyContinue)
  if (-not $cfUp -and (Test-Path $cf)) {
    Log 'starting cloudflared quick tunnel'
    if (Test-Path $cfLog) { Remove-Item $cfLog -Force -ErrorAction SilentlyContinue }
    Start-Process -FilePath $cf -ArgumentList 'tunnel','--url','http://localhost:3001','--no-autoupdate' `
      -RedirectStandardError $cfLog -WindowStyle Hidden
    Start-Sleep -Seconds 8
  }

  $url = Get-CfUrl
  if (-not $url) {
    # cloudflared down or still starting — keep ngrok up as secondary
    if (-not (Get-Process -Name ngrok -ErrorAction SilentlyContinue) -and (Test-Path $ngrok)) {
      Log 'starting ngrok (secondary)'
      $arg = 'http 3001 --log "' + $ngrokLog + '"'
      Start-Process -FilePath $ngrok -ArgumentList $arg -WorkingDirectory $base -WindowStyle Hidden
      Start-Sleep -Seconds 6
    }
    if (Test-Path $ngrokLog) {
      $m = Select-String -Path $ngrokLog -Pattern 'url=https://[^\s]+' -ErrorAction SilentlyContinue | Select-Object -Last 1
      if ($m) { $url = $m.Matches[0].Value -replace 'url=', '' }
    }
  }

  if ($url -and $url -ne $lastLogged) {
    Log ("tunnel URL: " + $url)
    $lastLogged = $url
  }

  if (-not (Test-App)) { Log 'app not answering on :3001 (server may be down)' }
  Start-Sleep -Seconds 20
}
