$ErrorActionPreference='Stop'
$root=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $root
$python=Join-Path $root '.tools/vocal-env/Scripts/python.exe'
if(!(Test-Path -LiteralPath $python)){throw 'Create the project Python environment first'}
New-Item -ItemType Directory -Force .tools/vocal-temp,.tools/voice-instrumental-models | Out-Null
$env:TEMP=Join-Path $root '.tools/vocal-temp'
$env:TMP=$env:TEMP
& $python -m pip install -r scripts/vocal-detect/voice-instrumental-requirements.txt
if($LASTEXITCODE -ne 0){throw 'Voice experiment dependency installation failed'}
$base='https://essentia.upf.edu/models'
foreach($extension in @('pb','json')){
  Invoke-WebRequest "$base/feature-extractors/musicnn/msd-musicnn-1.$extension" -OutFile ".tools/voice-instrumental-models/msd-musicnn-1.$extension"
  Invoke-WebRequest "$base/classification-heads/voice_instrumental/voice_instrumental-msd-musicnn-1.$extension" -OutFile ".tools/voice-instrumental-models/voice_instrumental-msd-musicnn-1.$extension"
}
