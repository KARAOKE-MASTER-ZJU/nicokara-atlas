param([switch]$Direct)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location $root
$env:TEMP = Join-Path $root '.tools/vocal-temp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP, '.tools/panns-models' | Out-Null
& .tools/vocal-env/Scripts/python.exe -m pip install -r scripts/vocal-detect/panns-requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'PANNs dependency installation failed' }
$checkpoint = Join-Path $root '.tools/panns-models/Cnn14_DecisionLevelMax_mAP-0.385.pth'
$valid = (Test-Path -LiteralPath $checkpoint) -and ((Get-FileHash $checkpoint -Algorithm MD5).Hash.ToLower() -eq '70539c43c18b6a289b3199c503a82c5a')
if (!$valid) {
    $download = "$checkpoint.download"
    $curlArguments = @('-L','--fail','--progress-bar','--connect-timeout','20','--max-time','1800','--speed-limit','1024','--speed-time','45','--retry','2')
    if ($Direct) { $curlArguments += @('--noproxy','*') }
    & curl.exe @curlArguments 'https://zenodo.org/api/records/3987831/files/Cnn14_DecisionLevelMax_mAP%3D0.385.pth/content' -o $download
    if ($LASTEXITCODE -ne 0) { throw 'PANNs checkpoint download failed' }
    if ((Get-FileHash $download -Algorithm MD5).Hash.ToLower() -ne '70539c43c18b6a289b3199c503a82c5a') { throw 'PANNs download checksum mismatch' }
    Move-Item -LiteralPath $download -Destination $checkpoint -Force
}
if ((Get-FileHash $checkpoint -Algorithm MD5).Hash.ToLower() -ne '70539c43c18b6a289b3199c503a82c5a') {
    throw 'PANNs checkpoint checksum mismatch; download again before running'
}
Write-Host 'PANNs trial ready. The batch queue has not been started.'
