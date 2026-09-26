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
powershell -NoProfile -Command "$p='data\auth.json'; $j=if(Test-Path $p){Get-Content $p -Raw|ConvertFrom-Json}else{@{}}; $o=@{}; foreach($k in @('passcode','syncKey')){ $v=$j.PSObject.Properties[$k].Value; if($null -ne $v){$o[$k]=$v} }; $o['passcode']='%NEWCODE%'; if(-not $o['syncKey']){ $o['syncKey']=[guid]::NewGuid().ToString('N') }; [PSCustomObject]$o|ConvertTo-Json|Set-Content -Path $p -Encoding utf8"
echo.
echo  Passcode updated. Restart the server (start.cmd) for it to take effect.
echo.
pause