param([switch]$Plan,[int]$Limit=0,[switch]$RetryErrors,[string]$Cookies='')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $root
$env:PYTHONUTF8='1'
$python=Join-Path $root '.tools/vocal-env/Scripts/python.exe'
if(!(Test-Path -LiteralPath $python)){throw 'Run scripts/vocal-detect/setup.ps1 first'}
$argsList=@('-u','scripts/vocal-detect/workflow.py','--limit',"$Limit")
if($Plan){$argsList+='--plan'}
if($RetryErrors){$argsList+='--retry-errors'}
if($Cookies){$argsList+=@('--cookies',$Cookies)}
& $python @argsList
if($LASTEXITCODE -ne 0){throw 'Vocal workflow failed; see the output above'}
