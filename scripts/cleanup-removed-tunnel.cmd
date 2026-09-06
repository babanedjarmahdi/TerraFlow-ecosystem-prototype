@echo off
title TerraFlow cleanup - remove Cloudflare leftovers (run as ADMIN)
echo.
echo  This removes the pieces from the OLD Cloudflare/DuckDNS setup that
echo  are no longer used (the gallery now uses the permanent ngrok URL):
echo    - Windows Firewall rule "TerraFlow Gallery 3001"
echo    - old cloudflared tunnel program folder
echo.
echo  If it is ALREADY admin, it will just apply. Otherwise re-run this file
echo  by RIGHT-CLICKING it and choosing "Run as administrator".
echo.
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo  NOT running as administrator. Please right-click + "Run as administrator".
  pause
  exit /b 1
)
echo  Removing firewall rule (no longer needed - tunnel is outbound)...
netsh advfirewall firewall delete rule name="TerraFlow Gallery 3001" >nul 2>&1

echo  Stopping and removing old cloudflared tunnel program...
taskkill /f /im cloudflared.exe >nul 2>&1
if exist "C:\Program Files (x86)\cloudflared" rmdir /s /q "C:\Program Files (x86)\cloudflared"

echo.
echo  Done. Cleanup complete.
echo.
pause