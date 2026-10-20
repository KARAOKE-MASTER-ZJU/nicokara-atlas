@echo off
setlocal
set "ATLAS_NODE="
for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined ATLAS_NODE set "ATLAS_NODE=%%N"
if not defined ATLAS_NODE set "ATLAS_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%ATLAS_NODE%" (
  echo Node.js not found. Install Node.js 24.19.0 and retry.
  exit /b 1
)
for %%N in ("%ATLAS_NODE%") do set "PATH=%%~dpN;%PATH%"
"%ATLAS_NODE%" "%~dp0scripts\dev\npm-launcher.mjs" %*
