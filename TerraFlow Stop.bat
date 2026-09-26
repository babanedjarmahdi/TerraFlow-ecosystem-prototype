@echo off
chcp 65001 >nul
title TerraFlow Stop
echo سيتم إيقاف خادم TerraFlow ...
taskkill /FI "WINDOWTITLE eq TerraFlow Server" >nul 2>nul
echo تم الإيقاف. أعد التشغيل بالنقر المزدوج على TerraFlow.
pause