# Windows bootstrap for task setup and task doctor. It runs in Windows
# PowerShell 5.1, which every Windows 10 and 11 machine has, so a new developer
# needs only Task (and Git to clone the repository). It installs the missing
# machine prerequisites with winget, the Rust toolchain pinned in
# rust-toolchain.toml and the tools pinned in mise.toml (PowerShell 7
# included), puts the mise shims on the user PATH, then hands over to
# infra/scripts/setup.ps1. With -CheckOnly (task doctor) it installs nothing.
# Arguments are forwarded to setup.ps1: -CheckOnly, -SkipInfra, -SkipBrowsers.

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$forward = @($args | ForEach-Object { "$_" })
$checkOnly = $forward -contains '-CheckOnly'

# winget results that mean the package is in place already.
$wingetAlreadyInstalled = @(0, [int] 0x8A15002B, [int] 0x8A150061)
$wingetRebootRequired = @([int] 0x8A150109, 3010)

function Test-Command([string] $Name) {
    [bool] (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue)
}

# Adds the machine and user PATH entries a fresh install wrote to the registry,
# keeping what this session already had.
function Update-SessionPath {
    $entries = @($env:Path -split ';') +
        @([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';') +
        @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';')
    $env:Path = (@($entries | Where-Object { $_ } | Select-Object -Unique) -join ';')
}

# Rust on Windows links with the MSVC tools of Visual Studio or its Build Tools.
function Test-MsvcTools {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (-not (Test-Path -LiteralPath $vswhere)) { return $false }
    [bool] (& $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
}

function Invoke-Native([string] $Title, [string] $Executable, [string[]] $Arguments) {
    Write-Host ''
    Write-Host "==> $Title" -ForegroundColor Cyan
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Title failed (exit $LASTEXITCODE). Fix the error above and run task setup again." }
}

# Order matters: rustup's installer looks for the MSVC tools.
$prerequisites = @(
    @{ Name = 'Git'; Test = { Test-Command git }; Id = 'Git.Git'; Extra = @() },
    @{ Name = 'MSVC C++ build tools'; Test = { Test-MsvcTools }; Id = 'Microsoft.VisualStudio.2022.BuildTools'
        Extra = @('--override', '--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended') },
    @{ Name = 'rustup'; Test = { Test-Command rustup }; Id = 'Rustlang.Rustup'; Extra = @() },
    @{ Name = 'mise'; Test = { Test-Command mise }; Id = 'jdx.mise'; Extra = @() },
    @{ Name = 'Docker Desktop'; Test = { Test-Command docker }; Id = 'Docker.DockerDesktop'; Extra = @() }
)

Write-Host 'Machine prerequisites' -ForegroundColor Cyan
$missing = @()
foreach ($item in $prerequisites) {
    $present = & $item.Test
    if (-not $present) { $missing += $item }
    $mark = if ($present) { 'ok  ' } else { 'MISS' }
    Write-Host ("  {0}  {1}" -f $mark, $item.Name) -ForegroundColor $(if ($present) { 'Green' } else { 'Yellow' })
}

if ($missing.Count -and $checkOnly) {
    Write-Host '        -> task setup installs them with winget.'
    exit 1
}

$rebootNeeded = $false
if ($missing.Count) {
    if (-not (Test-Command winget)) {
        throw ('winget is not available. Install "App Installer" from the Microsoft Store, or install these yourself: ' +
            (($missing | ForEach-Object { $_.Name }) -join ', ') + '. Then run task setup again.')
    }
    foreach ($item in $missing) {
        Write-Host ''
        Write-Host "==> Install $($item.Name) (winget $($item.Id))" -ForegroundColor Cyan
        & winget install --id $item.Id --exact --source winget @($item.Extra)
        if ($wingetRebootRequired -contains $LASTEXITCODE) { $rebootNeeded = $true }
        elseif ($wingetAlreadyInstalled -notcontains $LASTEXITCODE) {
            throw "winget could not install $($item.Name) (exit $LASTEXITCODE). Install it yourself and run task setup again."
        }
    }
    Update-SessionPath
    $stillMissing = @($missing | Where-Object { -not (& $_.Test) } | ForEach-Object { $_.Name } | Where-Object { $_ -ne 'Docker Desktop' })
    if ($rebootNeeded -or $stillMissing.Count) {
        Write-Host ''
        Write-Host ('Restart Windows (or at least open a new terminal) so the new installs take effect, then run task setup again.' +
            $(if ($stillMissing.Count) { " Not found yet: $($stillMissing -join ', ')." } else { '' })) -ForegroundColor Yellow
        exit 1
    }
}

Push-Location $root
try {
    if (-not $checkOnly) {
        Invoke-Native 'Install the Rust toolchain pinned in rust-toolchain.toml' rustup @('toolchain', 'install')
        Invoke-Native 'Trust the repository mise.toml' mise @('trust', (Join-Path $root 'mise.toml'))
        Invoke-Native 'Install the tools pinned in mise.toml' mise @('install')
        Invoke-Native 'Refresh the mise shims' mise @('reshim')

        # The shims put the pinned tools on PATH in every new terminal. Skipped
        # when mise is activated in the shell profile instead.
        $dataDir = if ($env:MISE_DATA_DIR) { $env:MISE_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'mise' }
        $shims = Join-Path $dataDir 'shims'
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        $onUserPath = @("$userPath" -split ';' | Where-Object { $_.TrimEnd('\') -ieq $shims.TrimEnd('\') }).Count -gt 0
        if (-not $env:MISE_SHELL -and -not $onUserPath) {
            [Environment]::SetEnvironmentVariable('Path', (@($shims) + @("$userPath" -split ';' | Where-Object { $_ }) -join ';'), 'User')
            Write-Host "Added $shims to your user PATH (new terminals pick it up)."
        }
        Invoke-Native 'Developer setup (infra/scripts/setup.ps1)' mise (@('exec', '--', 'pwsh', '-NoLogo', '-NoProfile', '-File', 'infra/scripts/setup.ps1') + $forward)
        exit 0
    }

    # task doctor: report with any PowerShell 7, without installing anything.
    # Windows PowerShell turns redirected native stderr into errors; mise
    # which reports a missing tool there.
    $ErrorActionPreference = 'Continue'
    $pwsh = & mise which pwsh 2>$null
    $ErrorActionPreference = 'Stop'
    if ($LASTEXITCODE -ne 0 -or -not $pwsh) {
        $command = Get-Command pwsh -CommandType Application -ErrorAction SilentlyContinue
        $pwsh = if ($command) { $command.Source } else { $null }
    }
    if (-not $pwsh) {
        Write-Host '  FAIL  PowerShell 7 (pinned in mise.toml) is not installed' -ForegroundColor Red
        Write-Host '        -> task setup'
        exit 1
    }
    & $pwsh -NoLogo -NoProfile -File 'infra/scripts/setup.ps1' @forward
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
