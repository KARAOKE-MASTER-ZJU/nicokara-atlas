$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location $root
$env:TEMP = Join-Path $root '.tools/vocal-temp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP, '.tools/panns-models' | Out-Null
& .tools/vocal-env/Scripts/python.exe -m pip install -r scripts/vocal-detect/panns-requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'PANNs dependency installation failed' }
$checkpoint = Join-Path $root '.tools/panns-models/Cnn14_DecisionLevelMax_mAP-0.385.pth'
if (!(Test-Path $checkpoint) -or (Get-Item $checkpoint).Length -lt 300000000) {
    & curl.exe -L --fail --silent --show-error 'https://zenodo.org/records/3987831/files/Cnn14_DecisionLevelMax_mAP%3D0.385.pth?download=1' -o $checkpoint
    if ($LASTEXITCODE -ne 0) { throw 'PANNs checkpoint download failed' }
}
if ((Get-FileHash $checkpoint -Algorithm MD5).Hash.ToLower() -ne '70539c43c18b6a289b3199c503a82c5a') {
    throw 'PANNs checkpoint checksum mismatch; download again before running'
}
Write-Host 'PANNs trial ready. The batch queue has not been started.'
