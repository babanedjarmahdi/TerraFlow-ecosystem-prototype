@echo off
title TerraFlow Gallery - Start Public Tunnel
cd /d "%~dp0\.."

echo.
echo Starting Cloudflare tunnel -> http://localhost:3000 ...
echo (First ensure the server is running: start.cmd)

if not exist node_modules goto :nofail
if not exist "data\tunnel-url.txt" goto :launch

:launch
echo Killing any old tunnel process...
powershell -NoProfile -Command "Get-Process -Name cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force" >nul 2>&1
timeout /t 1 /nobreak >nul
del "data\tunnel-url.txt" >nul 2>&1

start "TerraFlow-Tunnel" /min "C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --url http://localhost:3001 --no-autoupdate --logfile "%CD%\data\tunnel-url.txt" --loglevel info

echo.
echo Waiting for tunnel to connect...
timeout /t 10 /nobreak >nul

echo.
echo ============================================================
call show-url.cmd
echo ============================================================
echo.
echo   IMPORTANT: Share the code in data\auth.json to employees.
echo   The passcode gate protects the gallery on the internet.
echo ============================================================
echo.
pause