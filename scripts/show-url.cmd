@echo off
title Show TerraFlow public URL
cd /d "%~dp0\.."
echo.
echo  TerraFlow Gallery - Public URL
echo  ==============================
powershell -NoProfile -Command "$p = (Get-Content -Raw 'data\gallery-config.json' -ErrorAction SilentlyContinue | ConvertFrom-Json).publicUrl; if ($p) { Write-Host ('  Public URL:  ' + $p) } else { Write-Host '  Public URL:  http://localhost:3001' }; $c = Get-Content 'data\tunnel-auto.log' -Raw -ErrorAction SilentlyContinue; $m = [regex]::Matches($c, 'https://[a-z0-9-]+\.(?:ngrok-free\.dev|trycloudflare\.com)'); if ($m.Count -gt 0) { Write-Host ('  Tunnel URL:  ' + $m[$m.Count-1].Value) }"
echo.
echo  NOTE: Access is protected by the login passcode in data\auth.json.
echo.
pause