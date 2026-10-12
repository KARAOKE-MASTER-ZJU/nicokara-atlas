$workbenchCli = $env:NICOKARA_WORKBENCH_CLI
if (-not $workbenchCli) {
    $installedWorkbench = Get-Command workbench -ErrorAction SilentlyContinue
    if ($installedWorkbench) { $workbenchCli = $installedWorkbench.Source }
    else { $workbenchCli = Join-Path (Split-Path -Parent $PSScriptRoot) '.tools/workbench/workbench-windows-amd64/workbench.exe' }
}
if (-not (Test-Path -LiteralPath $workbenchCli)) { throw 'Install Workbench CLI or set NICOKARA_WORKBENCH_CLI. Credentials stay in your own ~/.workbench/config.json.' }
$ecsInstanceId = $env:NICOKARA_ECS_INSTANCE_ID
if (-not $ecsInstanceId) { $ecsInstanceId = 'i-bp1cs5p1pc3b0in8xx0j' }
if ($ecsInstanceId -notmatch '^i-[a-z0-9]+$') { throw 'Invalid NICOKARA_ECS_INSTANCE_ID' }
