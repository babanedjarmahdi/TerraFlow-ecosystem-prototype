@echo off
title Show TerraFlow public URL
cd /d "%~dp0\.."
echo.
echo  TerraFlow Gallery - Public URL
echo  ==============================
powershell -NoProfile -Command "$c = Get-Content 'data\tunnel-auto.log' -Raw -ErrorAction SilentlyContinue; if ($c -match 'https://[a-z0-9-]+\.ngrok-free\.dev') { Write-Host ('  Public URL:  ' + $Matches[0]) } else { Write-Host '  Tunnel still starting... run again in a few seconds.' }"
echo.
echo  NOTE: This URL is PERMANENT and does not change on restart.
echo        Access is protected by the login passcode in data\auth.json.
echo.
pause