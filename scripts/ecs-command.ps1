param([Parameter(Mandatory=$true)][string]$CommandFile, [int]$Timeout=240)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. "$PSScriptRoot/workbench-config.ps1"
$cli = $workbenchCli
$scriptText = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $CommandFile)).Replace("`r`n", "`n").TrimStart([char]0xFEFF)
$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($scriptText))
$command = "bash -c `"`$(printf '%s' '$encoded' | base64 -d)`""
if ($PSVersionTable.PSVersion.Major -lt 7) { $command = $command.Replace('"', '\"') }
$raw = & $cli exec --instance-id $ecsInstanceId --command $command --timeout $Timeout --output json
$result = ($raw -join "`n") | ConvertFrom-Json
if ($null -ne $result.stdout) { Write-Output $result.stdout } elseif ($null -ne $result.output) { Write-Output $result.output }
if ($result.stderr) { Write-Output $result.stderr }
if ($LASTEXITCODE -ne 0 -or $result.exit_code -ne 0) { throw "ECS command failed: $($result.message) exit=$($result.exit_code)" }
