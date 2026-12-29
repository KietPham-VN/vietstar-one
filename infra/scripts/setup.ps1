#Requires -Version 7.4
# Developer setup, run by task setup after the bootstrap in
# infra/scripts/bootstrap/ has installed the machine prerequisites and the mise
# tools (the .NET SDK included). It installs the locked dependencies and
# Playwright's Chromium, starts the local Terraform stack, migrates its
# database, builds and starts the full stack with Keycloak (the candidate),
# seeds its administrator, maps its host name (Windows; on Linux and macOS the
# report names the command to run) and prints a report. Every step is safe to
# run again.
# task doctor runs it with -CheckOnly, which only reports and changes nothing.
[CmdletBinding()]
param(
    [switch] $CheckOnly,
    # Leave the runtime, the local stack and the database alone.
    [switch] $SkipInfra,
    # Skip Playwright's Chromium (for example when E2E_BROWSER_CHANNEL names an installed browser).
    [switch] $SkipBrowsers,
    # Leave the full stack alone: the candidate images, Keycloak and the seeded administrator.
    [switch] $SkipFullStack,
    # Do not add candidate.vietstar.test to the hosts file (map it yourself).
    [switch] $SkipHosts,
    # How long to wait for a Docker Desktop that setup started (Windows).
    [ValidateRange(0, 3600)]
    [int] $DockerWaitSeconds = 240
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $PSScriptRoot 'lib/setup-checks.ps1')
. (Join-Path $PSScriptRoot 'lib/common.ps1')
. (Join-Path $PSScriptRoot 'lib/container-runtime.ps1')
. (Join-Path $PSScriptRoot 'lib/local-runtime.ps1')
. (Join-Path $PSScriptRoot 'lib/candidate-runtime.ps1')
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
    # The engine task infra:up will use, which a setting may point away from the shell's current context.
    Test-DockerServer (Get-LocalDockerVersion)
}

# Windows: starts an installed Docker Desktop that is not running, switches it
# to Linux containers when needed, and waits for the engine. Returns the
# final check.
function Start-DockerDesktop([object] $Check, [int] $TimeoutSeconds) {
    if (-not $IsWindows) { return $Check }
    $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not (Test-Path -LiteralPath $desktop) -or $Check.Detail -eq 'not installed') { return $Check }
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

# Windows: keeps Bun's package cache on the checkout's drive (see Get-BunCacheChoice), as a user variable so later
# bun install runs use it too. An explicit BUN_INSTALL_CACHE_DIR on another drive is kept, with a warning.
function Use-BunCacheOnCheckoutDrive {
    if (-not $IsWindows) { return }
    $configured = $env:BUN_INSTALL_CACHE_DIR
    if (-not $configured) { $configured = [Environment]::GetEnvironmentVariable('BUN_INSTALL_CACHE_DIR', 'User') }
    # A terminal opened before an earlier setup set the user variable lacks it: give it to task install too.
    if ($configured -and -not $env:BUN_INSTALL_CACHE_DIR) { $env:BUN_INSTALL_CACHE_DIR = $configured }
    # Bun's own order for its default cache.
    $defaultCache = if ($env:BUN_INSTALL) { Join-Path $env:BUN_INSTALL 'install\cache' }
    elseif ($env:XDG_CACHE_HOME) { Join-Path $env:XDG_CACHE_HOME '.bun\install\cache' }
    else { Join-Path $HOME '.bun\install\cache' }
    $cache = Get-BunCacheChoice $root $configured $defaultCache
    if ($cache) {
        [Environment]::SetEnvironmentVariable('BUN_INSTALL_CACHE_DIR', $cache, 'User')
        $env:BUN_INSTALL_CACHE_DIR = $cache
        Write-Host "Bun's package cache is now $cache (user variable BUN_INSTALL_CACHE_DIR), on the same drive as the repository."
    }
    elseif ($configured -and -not [string]::Equals([IO.Path]::GetPathRoot($configured), [IO.Path]::GetPathRoot($root), [StringComparison]::OrdinalIgnoreCase)) {
        Write-Host "BUN_INSTALL_CACHE_DIR ($configured) is on another drive than the repository; if bun install fails with (copyfile), move it to this drive." -ForegroundColor Yellow
    }
}

$fullStackHost = 'candidate.vietstar.test'
$platform = if ($IsWindows) { 'Windows' } elseif ($IsMacOS) { 'MacOS' } else { 'Linux' }

function Test-FullStackHost {
    try { @([Net.Dns]::GetHostAddresses($fullStackHost) | Where-Object { [Net.IPAddress]::IsLoopback($_) }).Count -gt 0 }
    catch { $false }
}

# The browser reaches the full stack by its name, so the hosts file maps it to
# 127.0.0.1. On Windows that file needs administrator rights: Windows asks once.
# On Linux and macOS setup changes nothing: the report names the command.
function Add-FullStackHost {
    if (-not $IsWindows -or (Test-FullStackHost)) { return }
    $line = "127.0.0.1 $fullStackHost"
    Write-Host ''
    Write-Host "==> Map $fullStackHost to 127.0.0.1 in the hosts file" -ForegroundColor Cyan
    if ($IsWindows) {
        $hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
        $command = "Add-Content -LiteralPath '$hosts' -Value ([Environment]::NewLine + '$line') -Encoding ascii"
        Write-Host 'Windows asks for administrator rights to change the hosts file.'
        try { Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -ArgumentList @('-NoProfile', '-Command', $command) }
        catch { Write-Host "The change was not made: $($_.Exception.Message)" }
    }
    if (-not (Test-FullStackHost)) { Write-Host "Add this line to the hosts file yourself: $line" -ForegroundColor Yellow }
}

# The candidate's host name: a failure once setup started the candidate, a
# warning in task doctor. Linux and macOS read /etc/hosts (and accept a
# resolver that answers 127.0.0.1); Windows keeps its resolver check.
function Get-FullStackHostCheck([string] $Name, [bool] $Required) {
    if ($IsWindows) {
        $mapping = [pscustomobject] @{ State = $(if (Test-FullStackHost) { 'mapped' } else { 'missing' }); Name = $fullStackHost
            File = (Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'); Line = 0; Address = ''; LoopbackV6 = $false }
        return Get-CandidateHostCheck $Name $platform $mapping @() $Required
    }
    $mapping = Get-HostsMapping $fullStackHost '/etc/hosts'
    $resolved = @()
    if ($mapping.State -eq 'missing') { try { $resolved = @([Net.Dns]::GetHostAddresses($fullStackHost) | ForEach-Object { "$_" }) } catch { $resolved = @() } }
    Get-CandidateHostCheck $Name $platform $mapping $resolved $Required
}

# Linux with Podman: whether podman.socket is enabled and active for the user.
function Get-PodmanSocketCheck {
    if (-not $IsLinux) { return }
    $socket = if ($env:XDG_RUNTIME_DIR) { Join-Path $env:XDG_RUNTIME_DIR 'podman/podman.sock' } else { '' }
    $systemctl = [bool] (Get-Command systemctl -CommandType Application -ErrorAction SilentlyContinue)
    Test-PodmanSocket $platform $systemctl { param([string[]] $Arguments) "$(& systemctl @Arguments 2>$null | Select-Object -First 1)" } $socket
}

# task doctor: where the state of DEMO, its monitoring and the candidate is
# kept and which setting chose it (vietstar-docs:local-development,
# State directories). DEV needs none of them. Only the paths are resolved.
function Get-StateDirectoryChecks($Candidate) {
    $user = { param($Variable) if ($IsWindows) { [Environment]::GetEnvironmentVariable($Variable, 'User') } }
    $rows = [ordered] @{
        'DEMO state' = 'VIETSTAR_DEMO_STATE_DIR', { Resolve-DemoStateBase }
        'Monitoring state' = 'VIETSTAR_MONITORING_STATE_DIR', { Resolve-MonitoringStateBase }
    }
    if ($Candidate) { $rows['Candidate state'] = 'VIETSTAR_CANDIDATE_STATE_DIR', { $Candidate.StateBase } }
    foreach ($name in $rows.Keys) {
        $variable, $resolve = $rows[$name]
        $source = Get-StateDirectorySource $variable ([Environment]::GetEnvironmentVariable($variable)) (& $user $variable)
        try { New-SetupCheck $name $true "$(& $resolve) ($source)" }
        catch { New-SetupWarning $name $_.Exception.Message }
    }
}

function Get-FullStackChecks($Target) {
    Use-ContainerRuntime $Target.Runtime
    $running = @(Invoke-Docker ps --filter "label=io.vietstar-one.instance=$($Target.Prefix)" --filter 'status=running' --format '{{.Names}}').Count
    New-SetupCheck 'Full stack' ($running -ge 9) "$running containers running" 'task candidate:up'
    if ($SkipHosts) { return }
    if (-not $IsWindows) { return Get-FullStackHostCheck 'Full stack host' $true }
    $mapped = Test-FullStackHost
    New-SetupCheck 'Full stack host' $mapped $(if ($mapped) { "$fullStackHost -> 127.0.0.1" } else { 'not mapped' }) "add 127.0.0.1 $fullStackHost to the hosts file"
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
    $output = @(& mise ls --current --missing 2>$null | ForEach-Object { "$_" })
    if ($LASTEXITCODE -ne 0) {
        return New-SetupCheck 'mise tools' $false "mise could not read mise.toml: $($output | Select-Object -First 1)" 'task setup (trusts mise.toml and installs the tools)'
    }
    $missing = @(ConvertFrom-MiseMissing $output)
    if ($missing.Count) { return New-SetupCheck 'mise tools' $false "missing $($missing -join ', ')" 'task setup' }
    New-SetupCheck 'mise tools' $true 'every tool pinned in mise.toml is installed'
}

function Get-DotnetCheck {
    $pinned = Get-PinnedDotnetSdk (Get-Content -LiteralPath (Join-Path $root 'global.json') -Raw)
    if (-not (Get-Command dotnet -CommandType Application -ErrorAction SilentlyContinue)) {
        return New-SetupCheck '.NET SDK' $false 'dotnet is not on PATH' 'task setup (mise installs the SDK pinned in mise.toml and global.json)'
    }
    Test-DotnetSdk "$(dotnet --version 2>$null)" $pinned
}

function Get-PlaywrightBrowsersDir {
    if ($env:PLAYWRIGHT_BROWSERS_PATH) { return $env:PLAYWRIGHT_BROWSERS_PATH }
    if ($IsWindows) { return Join-Path $env:LOCALAPPDATA 'ms-playwright' }
    if ($IsMacOS) { return Join-Path $HOME 'Library/Caches/ms-playwright' }
    if ($env:XDG_CACHE_HOME) { return Join-Path $env:XDG_CACHE_HOME 'ms-playwright' }
    Join-Path $HOME '.cache/ms-playwright'
}

function Get-SetupChecks {
    $git = [bool] (Get-Command git -CommandType Application -ErrorAction SilentlyContinue)
    New-SetupCheck 'Git' $git $(if ($git) { (git --version) } else { 'not installed' }) 'task setup'
    New-SetupCheck 'PowerShell' $true "$($PSVersionTable.PSVersion)"
    $installedTask = "$(task --version 2>$null)"
    New-SetupCheck 'Task' (Test-MinimumVersion ($installedTask -replace '^.*?v?(?=\d)', '') '3.55.0') $installedTask 'Install Task 3.55 or newer'
    Get-MiseCheck
    if ($CheckOnly -and (Get-Command mise -CommandType Application -ErrorAction SilentlyContinue)) {
        $pinned = @(mise ls --current --installed 2>$null)
        foreach ($line in $pinned) {
            if ($line -match '^\s*(node|bun|terraform|buf|grpcurl|github:fullstorydev/grpcui)\s+(\S+)') {
                New-SetupCheck $Matches[1] $true $Matches[2]
            }
        }
    }
    Get-DotnetCheck
    $packages = Test-Path -LiteralPath (Join-Path $root 'node_modules')
    New-SetupCheck 'Bun packages' $packages $(if ($packages) { 'node_modules present' } else { 'not installed' }) 'task install'
    if (-not $SkipBrowsers) {
        $chromium = @(Get-ChildItem -LiteralPath (Get-PlaywrightBrowsersDir) -Directory -Filter 'chromium-*' -ErrorAction SilentlyContinue).Count -gt 0
        New-SetupCheck 'Playwright Chromium' $chromium $(if ($chromium) { 'present' } else { 'not installed' }) 'task setup'
    }
    if (-not $SkipInfra) {
        try {
            $selected = Resolve-LocalRuntime
            New-SetupCheck 'Container runtime' $true "$($selected.Name) $($selected.Detail)"
            if ($selected.Name -eq 'podman') { Get-PodmanSocketCheck }
            if ($CheckOnly) {
                $ports = [ordered] @{ postgres_port = 15432; garage_port = 13900; mailpit_smtp_port = 11025
                    mailpit_web_port = 18025; caddy_port = 8080 }
                $settings = Get-LocalSettings
                $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | ForEach-Object Port
                $summary = foreach ($key in $ports.Keys) {
                    $override = [Environment]::GetEnvironmentVariable("TF_VAR_$key")
                    $port = $settings[$key] ?? $override ?? $ports[$key]
                    $status = if ($port -in $listeners) { 'listening' } else { 'free' }
                    "$port $status"
                }
                New-SetupCheck 'DEV loopback ports' $true ($summary -join ', ')
            }
        } catch {
            New-SetupCheck 'Container runtime' $false $_.Exception.Message
            # Podman was tried: say what its socket needs.
            if ($_.Exception.Message -match '(^|\| )podman: ') { Get-PodmanSocketCheck }
        }
    }
    if ($CheckOnly) {
        # The candidate's state directory and host name follow its runtime; without one, the default name is checked.
        $candidate = $null
        if (-not $SkipInfra -and -not $SkipFullStack) { try { $candidate = Resolve-CandidateTarget } catch { $candidate = $null } }
        if ($candidate) { $script:fullStackHost = $candidate.PublicHost }
        if (-not $SkipFullStack -and -not $SkipHosts) { Get-FullStackHostCheck 'Candidate host' $false }
        Get-StateDirectoryChecks $candidate
    }
}

function Write-Report([object[]] $Checks) {
    Write-Host ''
    Write-Host "Developer environment ($([Runtime.InteropServices.RuntimeInformation]::OSDescription), $([Runtime.InteropServices.RuntimeInformation]::OSArchitecture); shell $($env:SHELL ?? 'PowerShell'))" -ForegroundColor Cyan
    foreach ($check in $Checks) {
        $mark = if (-not $check.Ok) { 'FAIL' } elseif ($check.Warn) { 'warn' } else { 'ok  ' }
        $color = if (-not $check.Ok) { 'Red' } elseif ($check.Warn) { 'Yellow' } else { 'Green' }
        Write-Host ("  {0}  {1,-20} {2}" -f $mark, $check.Name, $check.Detail) -ForegroundColor $color
        if ((-not $check.Ok -or $check.Warn) -and $check.Fix) {
            $arrow = '->'
            foreach ($line in $check.Fix -split '\r?\n') { Write-Host "        $arrow $line"; $arrow = '  ' }
        }
    }
}

Push-Location $root
try {
    if ($CheckOnly) {
        $checks = @(Get-SetupChecks)
        Write-Report $checks
        exit $(if (@($checks | Where-Object { -not $_.Ok }).Count) { 1 } else { 0 })
    }

    Use-BunCacheOnCheckoutDrive
    Invoke-Step 'Install the pinned tools and the locked Bun and NuGet dependencies (task install)' task @('install')
    if (-not $SkipBrowsers) {
        Invoke-Step 'Install Playwright Chromium for task test:e2e' bun @('x', 'playwright', 'install', 'chromium')
        if ($IsLinux) { Write-Host 'For Chromium system libraries and CachyOS/Arch guidance, see vietstar-docs:container-runtime.' }
    }
    if (-not $SkipInfra) {
        if ($IsWindows -and (Get-ContainerRuntimePreference) -ne 'podman') {
            $docker = Get-DockerCheck
            if (-not $docker.Ok) { $null = Start-DockerDesktop $docker $DockerWaitSeconds }
        }
        $requestedRuntime = $env:VIETSTAR_CONTAINER_RUNTIME
        $env:VIETSTAR_CONTAINER_RUNTIME = (Resolve-LocalRuntime).Name
        try {
            Invoke-Step 'Start the local stack: PostgreSQL, Garage, Mailpit, Caddy (task infra:up)' task @('infra:up')
            Invoke-Step 'Verify the local stack (task infra:smoke)' task @('infra:smoke')
            Invoke-Step 'Apply the database migrations (task db:migrate)' task @('db:migrate')
        } finally { $env:VIETSTAR_CONTAINER_RUNTIME = $requestedRuntime }
        if (-not $SkipFullStack) {
            $candidate = Resolve-CandidateTarget
            $fullStackHost = $candidate.PublicHost
            Invoke-Step 'Build the full-stack images: backend, web, Keycloak (task candidate:build; several minutes the first time)' task @('candidate:build')
            Invoke-Step 'Start the full stack with Keycloak (task candidate:up)' task @('candidate:up')
            Invoke-Step 'Seed the administrator account (task candidate:seed)' task @('candidate:seed')
            if (-not $SkipHosts) { Add-FullStackHost }
        }
    }

    $fullStack = -not $SkipInfra -and -not $SkipFullStack
    $checks = @(Get-SetupChecks) + @(if ($fullStack) { Get-FullStackChecks $candidate })
    Write-Report $checks
    if (@($checks | Where-Object { -not $_.Ok }).Count) { exit 1 }
    Write-Host ''
    Write-Host 'Setup complete. Use mise exec if the pinned tools are not on PATH.' -ForegroundColor Green
    if ($fullStack) {
        Write-Host "Full stack with sign-in and the staff screens: https://${fullStackHost}:$($candidate.HttpsPort)"
        Write-Host '  The certificate comes from a local CA: accept the browser warning once.'
        Write-Host "  Account 'admin'; its first password is in the file named by the seed step (task candidate:seed shows it again)."
        Write-Host '  Keycloak asks for a new password at the first sign-in. Test mailbox: http://127.0.0.1:18026'
    }
    Write-Host 'Development with live reload on the local stack (public pages; no Keycloak there):'
    Write-Host '  task dev:server     # terminal 1: the .NET server'
    Write-Host '  task dev:web        # terminal 2, then open http://localhost:4200'
}
finally {
    Pop-Location
}
