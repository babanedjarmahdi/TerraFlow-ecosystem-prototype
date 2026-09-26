@echo off
title Show TerraFlow public URL
cd /d "%~dp0\.."
echo.
echo  TerraFlow Gallery - Public URL
echo  ==============================
powershell -NoProfile -Command "$c = Get-Content 'data\tunnel-auto.log' -Raw -ErrorAction SilentlyContinue; $m = [regex]::Matches($c, 'https://[a-z0-9-]+\.(?:ngrok-free\.dev|trycloudflare\.com)'); if ($m.Count -gt 0) { Write-Host ('  Public URL:  ' + $m[$m.Count-1].Value) } else { Write-Host '  Tunnel still starting... run again in a few seconds.' }"
echo.
echo  NOTE: Access is protected by the login passcode in data\auth.json.
echo        If ngrok shows ERR_NGROK_725, use the Cloudflare URL above instead.
echo.
pause