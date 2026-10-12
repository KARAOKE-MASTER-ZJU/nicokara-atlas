@echo off
cd /d "%~dp0"
if exist outputs\vocal-detection\stop.request del outputs\vocal-detection\stop.request
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\vocal-detect\run.ps1
pause
