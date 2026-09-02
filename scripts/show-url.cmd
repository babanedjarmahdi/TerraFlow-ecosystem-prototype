@echo off
title Show TerraFlow public URL
cd /d "%~dp0\.."
echo.
echo  TerraFlow Gallery - Public URL
echo  ==============================
if not exist "data\tunnel-url.txt" (
  echo  [No tunnel running] Start it with start-tunnel.cmd
  curl.exe -s http://localhost:3000/login >nul 2>&1 && echo    Local server: UP  ^(http://localhost:3000^) || echo    Local server: DOWN
  goto :eof
)
powershell -NoProfile -Command "$c = Get-Content 'data\tunnel-url.txt' -Raw; if ($c -match 'https://[a-z0-9-]+\.trycloudflare\.com') { Write-Host ('  Public URL:  ' + $Matches[0]) } else { Write-Host '  Tunnel still starting... run again in a few seconds.' }"
echo.
echo  NOTE: This URL is RANDOM and CHANGES if the tunnel restarts.
echo        Never share it publicly; use the passcode gate.
echo.
pause