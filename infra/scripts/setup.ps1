#Requires -Version 7.4
# Developer setup, run by task setup after the bootstrap in
# infra/scripts/bootstrap/ has installed the machine prerequisites, the pinned
# Rust toolchain and the mise tools. It installs the locked dependencies and
# Playwright's Chromium, starts the local Terraform stack, migrates its
# database and prints a report. Every step is safe to run again.
# task doctor runs it with -CheckOnly, which only reports and changes nothing.
[CmdletBinding()]
param(
    [switch] $CheckOnly,
    # Leave Docker, the local stack and the database alone.
    [switch] $SkipInfra,
    # Skip Playwright's Chromium (for example when E2E_BROWSER_CHANNEL names an installed browser).
    [switch] $SkipBrowsers,
    # How long to wait for a Docker Desktop that setup started (Windows).
    [ValidateRange(0, 3600)]
    [int] $DockerWaitSeconds = 240
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $PSScriptRoot 'lib/setup-checks.ps1')
# A failed step prints one line, not a PowerShell stack trace.
trap { Write-Host ''; Write-Host $_.Exception.Message -ForegroundColor Red; exit 1 }

function Invoke-Step([string] $Title, [string] $Executable, [string[]] $Arguments) {
    Write-Host ''
    Write-Host "==> $Title" -ForegroundColor Cyan
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Title failed (exit $LASTEXITCODE). Fix the error above and run task setup again." }
}

function Get-DockerCheck {
    if (-not (Get-Command docker -CommandType Application -ErrorAction SilentlyContinue)) {
        return New-SetupCheck 'Docker Engine' $false 'not installed' 'Run task setup (Windows installs Docker Desktop) or install Docker Engine 28+'
    }
    Test-DockerServer "$(docker version --format '{{.Server.Version}} {{.Server.Os}}' 2>$null)"
}

# Windows: starts an installed Docker Desktop that is not running, switches it
# to Linux containers when needed, and waits for the engine. Returns the
# final check.
function Start-DockerDesktop([object] $Check, [int] $TimeoutSeconds) {
    $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not $IsWindows -or -not (Test-Path -LiteralPath $desktop) -or $Check.Detail -eq 'not installed') { return $Check }
    if ($Check.Detail -like '*windows containers') {
        Write-Host 'Switching Docker Desktop to Linux containers ...'
        & (Join-Path $env:ProgramFiles 'Docker\Docker\DockerCli.exe') -SwitchLinuxEngine
    }
    elseif (-not (Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)) {
        Write-Host 'Starting Docker Desktop ...'
        Start-Process -FilePath $desktop
    }
    Write-Host "Waiting up to $TimeoutSeconds s for the Docker engine (accept Docker Desktop's terms if it asks on first start) " -NoNewline
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        Start-Sleep -Seconds 5
        Write-Host '.' -NoNewline
        $Check = Get-DockerCheck
    } until ($Check.Ok -or [DateTime]::UtcNow -gt $deadline)
    Write-Host ''
    $Check
}

function Get-MiseCheck {
    if (-not (Get-Command mise -CommandType Application -ErrorAction SilentlyContinue)) {
        return New-SetupCheck 'mise tools' $false 'mise is not installed' 'task setup'
    }
    $minimum = Get-MiseMinimumVersion (Get-Content -LiteralPath (Join-Path $root 'mise.toml') -Raw)
    $version = "$(mise --version 2>$null)"
    if ($minimum -and -not (Test-MinimumVersion $version $minimum)) {
        return New-SetupCheck 'mise tools' $false "mise $(($version -split '\s+')[0]) is older than $minimum" 'task setup (updates mise)'
    }
    $output = @(& mise ls --current --missing 2>&1 | ForEach-Object { "$_" })
    if ($LASTEXITCODE -ne 0) {
        return New-SetupCheck 'mise tools' $false "mise could not read mise.toml: $($output | Select-Object -First 1)" 'task setup (trusts mise.toml and installs the tools)'
    }
    $missing = @(ConvertFrom-MiseMissing $output)
    if ($missing.Count) { return New-SetupCheck 'mise tools' $false "missing $($missing -join ', ')" 'task setup' }
    New-SetupCheck 'mise tools' $true 'every tool pinned in mise.toml is installed'
}

function Get-RustCheck {
    $channel = Get-PinnedRustChannel (Get-Content -LiteralPath (Join-Path $root 'rust-toolchain.toml') -Raw)
    if (-not (Get-Command rustup -CommandType Application -ErrorAction SilentlyContinue)) {
        return New-SetupCheck 'Rust toolchain' $false 'rustup is not installed' 'task setup'
    }
    if (-not (Test-RustToolchainListed @(rustup toolchain list) $channel)) {
        return New-SetupCheck 'Rust toolchain' $false "$channel is not installed" 'task setup'
    }
    New-SetupCheck 'Rust toolchain' $true "$channel (rust-toolchain.toml)"
}

function Get-RustLinkCheck {
    $failure = Invoke-RustLinkProbe (Get-PinnedRustChannel (Get-Content -LiteralPath (Join-Path $root 'rust-toolchain.toml') -Raw))
    if (-not $failure) { return New-SetupCheck 'Rust linker' $true 'cargo builds and links a crate with a build script' }
    $hint = if ($IsWindows) { "Visual Studio Installer: add 'Desktop development with C++' (on ARM64 also 'MSVC ARM64 build tools')" }
    elseif ($IsMacOS) { 'xcode-select --install' } else { 'install a C compiler, e.g. sudo apt install build-essential' }
    $lines = @($failure -split "\r?\n")
    $detail = @($lines | Where-Object { $_ -match 'error' }) + $lines | Select-Object -First 1
    New-SetupCheck 'Rust linker' $false $detail $hint
}

function Get-PlaywrightBrowsersDir {
    if ($env:PLAYWRIGHT_BROWSERS_PATH) { return $env:PLAYWRIGHT_BROWSERS_PATH }
    if ($IsWindows) { return Join-Path $env:LOCALAPPDATA 'ms-playwright' }
    if ($IsMacOS) { return Join-Path $HOME 'Library/Caches/ms-playwright' }
    Join-Path $HOME '.cache/ms-playwright'
}

function Get-SetupChecks {
    $git = [bool] (Get-Command git -CommandType Application -ErrorAction SilentlyContinue)
    New-SetupCheck 'Git' $git $(if ($git) { (git --version) } else { 'not installed' }) 'task setup'
    New-SetupCheck 'PowerShell' $true "$($PSVersionTable.PSVersion)"
    Get-MiseCheck
    $rust = Get-RustCheck
    $rust
    if ($rust.Ok) { Get-RustLinkCheck }
    $packages = Test-Path -LiteralPath (Join-Path $root 'node_modules')
    New-SetupCheck 'Bun packages' $packages $(if ($packages) { 'node_modules present' } else { 'not installed' }) 'task install'
    if (-not $SkipBrowsers) {
        $chromium = @(Get-ChildItem -LiteralPath (Get-PlaywrightBrowsersDir) -Directory -Filter 'chromium-*' -ErrorAction SilentlyContinue).Count -gt 0
        New-SetupCheck 'Playwright Chromium' $chromium $(if ($chromium) { 'present' } else { 'not installed' }) 'task setup'
    }
    if (-not $SkipInfra) { Get-DockerCheck }
}

function Write-Report([object[]] $Checks) {
    Write-Host ''
    Write-Host 'Developer environment' -ForegroundColor Cyan
    foreach ($check in $Checks) {
        $mark = if ($check.Ok) { 'ok  ' } else { 'FAIL' }
        $color = if ($check.Ok) { 'Green' } else { 'Red' }
        Write-Host ("  {0}  {1,-20} {2}" -f $mark, $check.Name, $check.Detail) -ForegroundColor $color
        if (-not $check.Ok -and $check.Fix) { Write-Host "        -> $($check.Fix)" }
    }
}

Push-Location $root
try {
    if ($CheckOnly) {
        $checks = @(Get-SetupChecks)
        Write-Report $checks
        exit $(if (@($checks | Where-Object { -not $_.Ok }).Count) { 1 } else { 0 })
    }

    Invoke-Step 'Install the locked Bun and Cargo dependencies (task install)' task @('install')
    if (-not $SkipBrowsers) {
        Invoke-Step 'Install Playwright Chromium for task test:e2e' bun @('x', 'playwright', 'install', 'chromium')
        if ($IsLinux) { Write-Host 'If Chromium cannot start on Linux, install its system libraries once: sudo bunx playwright install-deps chromium' }
    }
    if (-not $SkipInfra) {
        $docker = Get-DockerCheck
        if (-not $docker.Ok) { $docker = Start-DockerDesktop $docker $DockerWaitSeconds }
        if (-not $docker.Ok) {
            Write-Report @($docker)
            throw ("Docker is not ready ($($docker.Detail)): $($docker.Fix). The dependencies are installed; " +
                'run task setup again once Docker runs, or task setup -- -SkipInfra to skip the local stack.')
        }
        Invoke-Step 'Start the local stack: PostgreSQL, Garage, Mailpit, Caddy (task infra:up)' task @('infra:up')
        Invoke-Step 'Verify the local stack (task infra:smoke)' task @('infra:smoke')
        Invoke-Step 'Apply the database migrations (task db:migrate)' task @('db:migrate')
    }

    $checks = @(Get-SetupChecks)
    Write-Report $checks
    if (@($checks | Where-Object { -not $_.Ok }).Count) { exit 1 }
    Write-Host ''
    Write-Host 'Setup complete. Open a new terminal so it picks up the new PATH, then:' -ForegroundColor Green
    Write-Host '  task iam:bootstrap-admin -- --username <name> --email <address>   # first administrator, once'
    Write-Host '  task dev:server                                                   # terminal 1'
    Write-Host '  task dev:web                                                      # terminal 2, then open http://localhost:5173'
}
finally {
    Pop-Location
}
