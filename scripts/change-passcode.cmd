@echo off
title TerraFlow Gallery - Change Passcode (for employees)
cd /d "%~dp0\.."
echo.
echo  Current passcode:
powershell -NoProfile -Command "(Get-Content 'data\auth.json' -Raw | ConvertFrom-Json).passcode"
echo.
set /p NEWCODE=Enter new passcode (or leave empty to keep current) [Enter]: 
if "%NEWCODE%"=="" (
  echo  No change.
  pause
  exit /b
)
powershell -NoProfile -Command "$c=@{passcode='%NEWCODE%'}; $c | ConvertTo-Json | Set-Content -Path 'data\auth.json' -Encoding utf8"
echo.
echo  Passcode updated. Restart the server (start.cmd) for it to take effect.
echo.
pause