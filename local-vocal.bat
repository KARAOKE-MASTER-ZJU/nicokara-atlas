@echo off
cd /d "%~dp0"
echo Nicokara Atlas - Local Vocal
echo 1. Install runtime and model (first run)
echo 2. Detect locally (no upload)
echo 3. Preview upload
echo 4. Login and upload saved labels
echo 5. Login, detect and upload
echo 6. Show candidate queue
choice /c 123456 /n /m "Choose [1-6]: "
set "selection=%errorlevel%"
if "%selection%"=="1" powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\vocal-detect\setup-local.ps1
if "%selection%"=="2" powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\vocal-detect\local.ps1 -Action detect
if "%selection%"=="3" powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\vocal-detect\local.ps1 -Action preview
if "%selection%"=="4" powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\vocal-detect\local.ps1 -Action upload
if "%selection%"=="5" powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\vocal-detect\local.ps1 -Action run
if "%selection%"=="6" powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\vocal-detect\local.ps1 -Action plan
pause
