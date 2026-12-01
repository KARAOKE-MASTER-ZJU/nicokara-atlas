param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$workspacePath = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $workspacePath
$localUrl = 'http://127.0.0.1:8787'

function Test-LocalService {
    try {
        $health = Invoke-RestMethod -Uri "$localUrl/api/health" -TimeoutSec 2
    } catch { return $false }
    if ($health.service -ne 'nicokara-atlas') { return $false }
    if ($health.frontend -ne 'vue' -or $health.serving -ne 'build' -or -not $health.localMode -or $health.apiOrigin -ne $expectedUpstream) { throw 'An older local server or different API configuration is using port 8787. Stop that server and retry.' }
    return $true
}

try {
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCommand) {
        $bundledNode = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
        if (Test-Path -LiteralPath $bundledNode) { $nodeCommand = Get-Command $bundledNode }
        else { throw 'Node.js not found. Install Node.js and retry.' }
    }
    $env:PATH = "$(Split-Path -Parent $nodeCommand.Source);$env:PATH"
    $expectedUpstream = & $nodeCommand.Source --input-type=module -e "import {localUpstream} from './scripts/dev/local-config.mjs'; console.log(localUpstream)"
    if ($LASTEXITCODE -ne 0) { throw 'Invalid local API configuration' }
    Write-Host 'Building local website (no deployment)...'
    & $nodeCommand.Source scripts/build.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Build failed. Local service was not started.' }
    if (Test-LocalService) {
        Write-Host "Build updated. Local service already running: $localUrl"
        if (-not $NoBrowser) { Start-Process $localUrl }
        exit 0
    }
    $logDirectory = Join-Path $workspacePath 'outputs\local-server'
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
    $logStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $outputLog = Join-Path $logDirectory "$logStamp.stdout.log"
    $errorLog = Join-Path $logDirectory "$logStamp.stderr.log"
    $serverArguments = @('scripts/local-server.mjs')
    $process = Start-Process -FilePath $nodeCommand.Source -ArgumentList $serverArguments -WorkingDirectory $workspacePath -WindowStyle Hidden -RedirectStandardOutput $outputLog -RedirectStandardError $errorLog -PassThru
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (Test-LocalService) { $ready = $true; break }
        $process.Refresh()
        if ($process.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) {
        throw "Service did not become ready. Check $outputLog and $errorLog. Port 8787 may be occupied."
    }
    Write-Host "Ready: $localUrl (PID $($process.Id))"
    Write-Host "Logs: $logDirectory"
    Write-Host 'The service runs in the background. Closing this launcher does not stop it.'
    if (-not $NoBrowser) { Start-Process $localUrl }
} catch {
    Write-Host "Local startup failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
