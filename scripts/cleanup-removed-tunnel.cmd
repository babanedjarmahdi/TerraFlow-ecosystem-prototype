@echo off
title TerraFlow cleanup - remove Cloudflare leftovers (run as ADMIN)
echo.
echo  This used to remove the old Cloudflare tunnel. Cloudflare is BACK IN USE
echo  (ngrok free quota exceeded / ERR_NGROK_725). Do NOT delete cloudflared.
echo.
echo  Only the old firewall rule "TerraFlow Gallery 3001" will be removed.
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
echo  Removing firewall rule (tunnel is outbound)...
netsh advfirewall firewall delete rule name="TerraFlow Gallery 3001" >nul 2>&1

echo  Skipping cloudflared removal (required for the public URL).
echo.
echo  Done. Cleanup complete.
echo.
pause