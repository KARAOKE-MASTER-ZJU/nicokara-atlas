param(
    [ValidateSet('plan','detect','preview','upload','run')][string]$Action = 'detect',
    [int]$Limit = 0,
    [string]$Site = 'https://nicokara-atlas.com',
    [string]$Cookies = '',
    [switch]$RetryErrors,
    [switch]$Admin,
    [ValidateSet('cpu','cuda')][string]$Device = 'cpu',
    [int]$Threads = 0,
    [int]$Workers = 0,
    [int]$Downloads = 2,
    [int]$Prefetch = 8
)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location -LiteralPath $root
$env:PYTHONUTF8 = '1'
$python = Join-Path $root '.tools/vocal-env/Scripts/python.exe'
if ($Action -in @('detect','run') -and (!(Test-Path -LiteralPath $python) -or !(Test-Path -LiteralPath (Join-Path $root '.tools/panns-models/Cnn14_DecisionLevelMax_mAP-0.385.pth')))) {
    throw 'Run scripts/vocal-detect/setup-local.ps1 first (menu option 1)'
}
# Plan, preview and upload require only the Python standard library.
if (!(Test-Path -LiteralPath $python)) { $python = (Get-Command python -ErrorAction Stop).Source }
$arguments = @('-u', 'scripts/vocal-detect/local_upload.py', $Action, '--site', $Site, '--limit', "$Limit", '--device', $Device, '--threads', "$Threads", '--workers', "$Workers", '--downloads', "$Downloads", '--prefetch', "$Prefetch")
if ($Cookies) { $arguments += @('--cookies', $Cookies) }
if ($RetryErrors) { $arguments += '--retry-errors' }
if ($Admin) { $arguments += '--admin' }
& $python @arguments
if ($LASTEXITCODE -ne 0) { throw 'Local vocal task failed; see the message above' }
