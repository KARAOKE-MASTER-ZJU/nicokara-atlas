$ErrorActionPreference='Stop'
$root=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $root
$runtime=$env:NICOKARA_PYTHON
if(!$runtime){$pythonCommand=Get-Command python -ErrorAction SilentlyContinue;if($pythonCommand){$runtime=$pythonCommand.Source}}
if(!$runtime){$runtime=Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'}
if(!(Test-Path -LiteralPath $runtime)){throw 'Install Python 3.12 or set NICOKARA_PYTHON to its executable'}
& $runtime -c 'import sys; assert sys.version_info[:2] == (3, 12), "Python 3.12 is required"'
if($LASTEXITCODE -ne 0){throw 'Python 3.12 is required'}
New-Item -ItemType Directory -Force .tools/vocal-temp | Out-Null
$env:TEMP=Join-Path $root '.tools/vocal-temp'
$env:TMP=$env:TEMP
& $runtime -m venv --without-pip .tools/vocal-env
if($LASTEXITCODE -ne 0){throw 'venv creation failed'}
$python=Join-Path $root '.tools/vocal-env/Scripts/python.exe'
& $python -m ensurepip --upgrade
if($LASTEXITCODE -ne 0){throw 'pip setup failed'}
& $python -m pip install torch==2.5.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cpu
if($LASTEXITCODE -ne 0){throw 'PyTorch installation failed'}
$requirements='scripts/vocal-detect/requirements.lock.txt'
if(!(Test-Path -LiteralPath $requirements)){$requirements='scripts/vocal-detect/requirements.txt'}
& $python -m pip install -r $requirements
if($LASTEXITCODE -ne 0){throw 'Dependency installation failed'}
