param([switch]$Direct)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location -LiteralPath $root
$runtime = $env:NICOKARA_PYTHON
if (!$runtime) { $runtime = (Get-Command python -ErrorAction Stop).Source }
& $runtime -c 'import sys; assert sys.version_info[:2] == (3,12), "Python 3.12 is required"'
if ($LASTEXITCODE -ne 0) { throw 'Install Python 3.12 or set NICOKARA_PYTHON' }
$python = Join-Path $root '.tools/vocal-env/Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) {
    & $runtime -m venv .tools/vocal-env
    if ($LASTEXITCODE -ne 0) { throw 'venv creation failed' }
}
& $python -m pip install torch==2.5.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) { throw 'PyTorch installation failed' }
& $python -m pip install -r scripts/vocal-detect/panns-requirements.txt imageio-ffmpeg==0.6.0 yt-dlp==2026.8.19
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
& (Join-Path $PSScriptRoot 'setup-panns.ps1') -Direct:$Direct
if ($LASTEXITCODE -ne 0) { throw 'Model installation failed' }
& $python -c 'import torch, imageio_ffmpeg, yt_dlp; print("Local vocal tool ready; CPU thread count is selected automatically")'
if ($LASTEXITCODE -ne 0) { throw 'Runtime validation failed' }
