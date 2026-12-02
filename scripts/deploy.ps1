param([switch]$DryRun, [switch]$Login)
$ErrorActionPreference = 'Stop'
$workspacePath = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $workspacePath

try {
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCommand) {
        $bundledNode = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
        if (Test-Path -LiteralPath $bundledNode) { $nodeCommand = Get-Command $bundledNode }
        else { throw 'Node.js not found. Install Node.js 24.19.0 and retry.' }
    }
    $env:PATH = "$(Split-Path -Parent $nodeCommand.Source);$env:PATH"
    $env:WRANGLER_SEND_METRICS = 'false'
    & $nodeCommand.Source scripts/dev/workspace-deps.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Workspace dependency update failed.' }
    $wranglerEntry = Join-Path $workspacePath 'apps\worker\node_modules\wrangler\bin\wrangler.js'
    if (-not (Test-Path -LiteralPath $wranglerEntry)) { throw 'Wrangler is missing. Run pnpm install --frozen-lockfile, then retry.' }

    # Honor an explicit shell proxy first; otherwise use the enabled Windows HTTPS proxy.
    if (-not $env:HTTPS_PROXY -and -not $env:https_proxy) {
        $settings = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
        if ($settings.ProxyEnable -and $settings.ProxyServer) {
            $proxyAddress = [string]$settings.ProxyServer
            if ($proxyAddress -match '(?:^|;)https=([^;]+)') { $proxyAddress = $Matches[1] }
            elseif ($proxyAddress -match '(?:^|;)http=([^;]+)') { $proxyAddress = $Matches[1] }
            if ($proxyAddress -notmatch '^[a-z]+://') { $proxyAddress = "http://$proxyAddress" }
            $env:HTTPS_PROXY = $proxyAddress
            $env:HTTP_PROXY = $proxyAddress
            Write-Host 'Using the enabled Windows proxy.'
        }
    }

    if ($Login) {
        & $nodeCommand.Source $wranglerEntry login
        if ($LASTEXITCODE -ne 0) { throw 'Cloudflare login failed.' }
        exit 0
    }

    Write-Host '[1/3] Building the website...'
    & $nodeCommand.Source scripts/build.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Build failed. Nothing was deployed.' }
    if ($DryRun) {
        & $nodeCommand.Source $wranglerEntry deploy --dry-run --outdir outputs/cloudflare-dry-run
        if ($LASTEXITCODE -ne 0) { throw 'Cloudflare packaging check failed.' }
        Write-Host 'Packaging check passed. Nothing was published.'
        exit 0
    }

    Write-Host '[2/3] Verifying Cloudflare account and the existing Worker...'
    $accountJson = (& $nodeCommand.Source $wranglerEntry whoami --json | Out-String)
    if ($LASTEXITCODE -ne 0) { throw 'Cloudflare account verification failed. Run pnpm run cloudflare:login and retry.' }
    $account = $accountJson | ConvertFrom-Json
    $configuration = Get-Content -LiteralPath (Join-Path $workspacePath 'wrangler.jsonc') -Raw | ConvertFrom-Json
    if (-not $account.loggedIn -or $configuration.account_id -notin @($account.accounts.id)) {
        throw 'The logged-in Cloudflare account does not own the configured website.'
    }
    $deploymentsJson = (& $nodeCommand.Source $wranglerEntry deployments list --json | Out-String)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the existing nicokara-atlas Worker. Check the logged-in account before publishing.' }
    $deployments = $deploymentsJson | ConvertFrom-Json
    if (-not $deployments.Count) { throw 'The configured Worker has no previous deployments; refusing to create a different site.' }
    New-Item -ItemType Directory -Path outputs -Force | Out-Null
    $deploymentsJson | Set-Content -LiteralPath outputs/cloudflare-before-deploy.json -Encoding UTF8
    Write-Host "Verified existing Worker: $($configuration.name)"

    Write-Host '[3/3] Publishing the website and search Worker...'
    & $nodeCommand.Source $wranglerEntry deploy
    if ($LASTEXITCODE -ne 0) { throw 'Cloudflare deployment failed.' }
    Write-Host 'Deployment completed. Use the website URL printed above.'
} catch {
    Write-Host "Deployment failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
