@echo off
title TerraFlow Gallery - Server
cd /d "%~dp0\.."

if not exist node_modules (
  echo Installing dependencies...
  call npm install --omit=dev
)

echo.
echo Checking if server already running on :3001 ...
curl.exe -s -o nul http://localhost:3001/login && goto :already

echo Starting server on http://localhost:3001 ...
start "TerraFlow-Server" /min node apps\api\src\server.js
timeout /t 2 /nobreak >nul

:already
echo.
echo ============================================================
echo   TerraFlow Gallery is running.
echo   Local:    http://localhost:3001   (login: data\auth.json)
echo   Public:   https://prologue-traffic-refinish.ngrok-free.dev
echo             (auto-tunnel; verify with show-url.cmd)
echo ============================================================
echo.
pause