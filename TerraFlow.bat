@echo off
chcp 65001 >nul
title TerraFlow
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js غير مثبت على هذا الجهاز.
  echo قم بتثبيته من https://nodejs.org  ثم أعد المحاولة.
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo جاري تجهيز TerraFlow لأول مرة ...
  call npm install --omit=dev >nul 2>nul
)

rem Server already running? open browser and exit.
curl.exe -s -o nul http://localhost:3001/login >nul 2>nul
if not errorlevel 1 goto :open

echo جاري تشغيل TerraFlow ...
start "TerraFlow Server" /min node "apps\api\src\server.js"

rem Wait up to ~30s for the server to come up.
for /l %%i in (1,1,30) do (
  curl.exe -s -o nul http://localhost:3001/login >nul 2>nul
  if not errorlevel 1 goto :open
  timeout /t 1 /nobreak >nul
)

echo.
echo تعذر تشغيل الخادم تلقائيا. تأكد من عدم وجود مشكلة في المنفذ 3001.
pause
exit /b 1

:open
rem Always-on monitor: watches Excel, photo roots (main + sold), Google Earth
rem KML, overrides & manual pins, and re-syncs the gallery automatically.
rem Start it only if no monitor is already running.
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'index.js --watch' }).Count"`) do set MONCOUNT=%%i
if "%MONCOUNT%"=="0" (
  start "TerraFlow Monitor" /min node "packages\ingest\src\index.js" --watch
)
start "" http://localhost:3001
exit