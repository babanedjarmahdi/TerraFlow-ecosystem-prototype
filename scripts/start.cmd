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
for /f "usebackq delims=" %%U in (`powershell -NoProfile -Command "try { (Get-Content -Raw 'data\gallery-config.json' | ConvertFrom-Json).publicUrl } catch { '' }"`) do set PUBLIC_URL=%%U
if "%PUBLIC_URL%"=="" set PUBLIC_URL=http://localhost:3001
echo.
echo ============================================================
echo   TerraFlow Gallery is running.
echo   Local:    http://localhost:3001   (login: data\auth.json)
echo   Public:   %PUBLIC_URL%
echo ============================================================
echo.
pause