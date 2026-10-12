@echo off
cd /d "%~dp0"
if not exist outputs\vocal-detection mkdir outputs\vocal-detection
type nul > outputs\vocal-detection\stop.request
echo Pause requested. The current video will finish first.
pause
