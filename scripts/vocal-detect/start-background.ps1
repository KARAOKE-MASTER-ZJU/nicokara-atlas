$ErrorActionPreference='Stop'
$root=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $root
$out=Join-Path $root 'outputs/vocal-detection'
New-Item -ItemType Directory -Force $out | Out-Null
if(Test-Path -LiteralPath (Join-Path $out 'run.lock')){throw 'A run is active or left a lock; inspect run.lock first'}
Remove-Item -LiteralPath (Join-Path $out 'stop.request') -ErrorAction SilentlyContinue
$env:PYTHONUTF8='1'
$python=Join-Path $root '.tools/vocal-env/Scripts/python.exe'
$script=Join-Path $root 'scripts/vocal-detect/workflow.py'
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
$stdout=Join-Path $out "run-$stamp.log"
$stderr=Join-Path $out "run-$stamp.errors.log"
$process=Start-Process -FilePath $python -ArgumentList @('-u',('"'+$script+'"')) -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
$process.PriorityClass='BelowNormal'
@{pid=$process.Id;stdout=$stdout;stderr=$stderr;startedAt=(Get-Date).ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out 'background.json') -Encoding UTF8
Write-Output "Background PID $($process.Id); log: $stdout"
