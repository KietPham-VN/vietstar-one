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
# A failed step prints one line, not a PowerShell stack trace.
trap { Write-Host ''; Write-Host $_.Exception.Message -ForegroundColor Red; exit 1 }
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$forward = @($args | ForEach-Object { "$_" })
$checkOnly = $forward -contains '-CheckOnly'
. (Join-Path $root 'infra\scripts\lib\setup-checks.ps1')
$miseMinimum = Get-MiseMinimumVersion (Get-Content -LiteralPath (Join-Path $root 'mise.toml') -Raw)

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

# Rust on Windows links with link.exe from Visual Studio or its Build Tools,
# built for the machine's own architecture (rustup installs the native host).
$msvcArch = if (@($env:PROCESSOR_ARCHITEW6432, $env:PROCESSOR_ARCHITECTURE) -contains 'ARM64') { 'arm64' } else { 'x64' }
$msvcAdd = @('--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended')
if ($msvcArch -eq 'arm64') { $msvcAdd += @('--add', 'Microsoft.VisualStudio.Component.VC.Tools.ARM64') }
$vsInstallerDir = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer'

function Get-VsInstallations([string] $Product = '*') {
    $vswhere = Join-Path $vsInstallerDir 'vswhere.exe'
    if (-not (Test-Path -LiteralPath $vswhere)) { return @() }
    @(& $vswhere -products $Product -property installationPath | Where-Object { $_ })
}

# Looks for the linker itself: a Visual Studio without the C++ workload, or
# with x64 tools only on an ARM64 machine, does not count.
function Test-MsvcTools {
    foreach ($installation in Get-VsInstallations) {
        if (Test-Path (Join-Path $installation "VC\Tools\MSVC\*\bin\Host$msvcArch\$msvcArch\link.exe")) { return $true }
    }
    $false
}

# Adds the C++ workload to installed Build Tools, otherwise installs the Build
# Tools (next to any Visual Studio edition, whose C++ workload has another
# name). Returns the installer's exit code.
function Install-MsvcTools {
    $existing = @(Get-VsInstallations 'Microsoft.VisualStudio.Product.BuildTools') | Select-Object -First 1
    if ($existing) {
        Write-Host "Adding the C++ workload ($msvcArch) to the Build Tools in $existing ..."
        $arguments = @('modify', '--installPath', "`"$existing`"") + $msvcAdd + @('--passive', '--norestart')
        return (Start-Process -FilePath (Join-Path $vsInstallerDir 'setup.exe') -ArgumentList $arguments -Verb RunAs -Wait -PassThru).ExitCode
    }
    & winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --source winget --override "--wait --passive --norestart $($msvcAdd -join ' ')" | Out-Host
    $LASTEXITCODE
}

# Loads the MSVC developer environment (vcvarsall.bat) of the first
# installation with a linker into this process. rustc then takes link.exe from
# PATH (it trusts PATH once VCINSTALLDIR is set) in every child process,
# including the cargo builds of mise install, where its own Visual Studio
# discovery failed on a new machine. Returns the installation, or $null.
function Import-MsvcEnvironment {
    foreach ($installation in Get-VsInstallations) {
        $vcvars = Join-Path $installation 'VC\Auxiliary\Build\vcvarsall.bat'
        $linker = Join-Path $installation "VC\Tools\MSVC\*\bin\Host$msvcArch\$msvcArch\link.exe"
        if (-not (Test-Path -LiteralPath $vcvars) -or -not (Test-Path $linker)) { continue }
        # A script file avoids Windows PowerShell's quoting of cmd /c arguments.
        $script = Join-Path ([IO.Path]::GetTempPath()) ('vietstar-vcvars-' + [guid]::NewGuid().ToString('n') + '.cmd')
        Set-Content -LiteralPath $script -Encoding Ascii -Value @('@echo off', "call `"$vcvars`" $msvcArch >nul 2>&1 || exit /b 1", 'set')
        try { $lines = @(& cmd.exe /d /c $script) }
        finally { Remove-Item -LiteralPath $script -Force -ErrorAction SilentlyContinue }
        if ($LASTEXITCODE -ne 0 -or -not ($lines -match '^VCINSTALLDIR=')) { continue }
        foreach ($line in $lines) {
            if ($line -match '^([^=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process') }
        }
        return $installation
    }
    $null
}

function Test-MiseVersion {
    if (-not $miseMinimum) { return $true }
    $ErrorActionPreference = 'Continue'
    Test-MinimumVersion "$(& mise --version 2>$null)" $miseMinimum
}

# mise reads the repository's tool registry entries only from $miseMinimum on;
# an older one cannot resolve tools such as cargo-deny.
function Update-Mise {
    if (Test-MiseVersion) { return }
    $mise = (Get-Command mise -CommandType Application).Source
    Write-Host ''
    Write-Host "==> Update mise to $miseMinimum or newer" -ForegroundColor Cyan
    if ($mise -match '\\WinGet\\' -and (Test-Command winget)) {
        & winget upgrade --id jdx.mise --exact --source winget | Out-Host
        Update-SessionPath
    }
    else {
        & mise self-update --yes | Out-Host
    }
    if (-not (Test-MiseVersion)) {
        throw "mise $(& mise --version) is older than $miseMinimum, which mise.toml needs. Update mise (winget upgrade jdx.mise, or mise self-update) and run task setup again."
    }
}

function Invoke-Native([string] $Title, [string] $Executable, [string[]] $Arguments) {
    Write-Host ''
    Write-Host "==> $Title" -ForegroundColor Cyan
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Title failed (exit $LASTEXITCODE). Fix the error above and run task setup again." }
}

# Order matters: rustup's installer looks for the MSVC tools.
$prerequisites = @(
    @{ Name = 'Git'; Test = { Test-Command git }; Id = 'Git.Git' },
    @{ Name = "MSVC C++ build tools ($msvcArch linker)"; Test = { Test-MsvcTools }; Install = { Install-MsvcTools } },
    @{ Name = 'rustup'; Test = { Test-Command rustup }; Id = 'Rustlang.Rustup' },
    @{ Name = 'mise'; Test = { Test-Command mise }; Id = 'jdx.mise' },
    @{ Name = 'Docker Desktop'; Test = { Test-Command docker }; Id = 'Docker.DockerDesktop' }
)

Write-Host 'Machine prerequisites' -ForegroundColor Cyan
$missing = @()
foreach ($item in $prerequisites) {
    $present = & $item.Test
    if (-not $present) { $missing += $item }
    $mark = if ($present) { 'ok  ' } else { 'MISS' }
    Write-Host ("  {0}  {1}" -f $mark, $item.Name) -ForegroundColor $(if ($present) { 'Green' } else { 'Yellow' })
}
if ((Test-Command mise) -and -not (Test-MiseVersion)) {
    Write-Host "  OLD   mise $(& mise --version) (mise.toml needs $miseMinimum or newer)" -ForegroundColor Yellow
    if ($checkOnly) { $missing += @{ Name = 'mise update' } }
}

if ($missing.Count -and $checkOnly) {
    Write-Host '        -> task setup installs and updates them.'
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
        Write-Host "==> Install $($item.Name)" -ForegroundColor Cyan
        if ($item.ContainsKey('Install')) { $code = & $item.Install }
        else {
            & winget install --id $item.Id --exact --source winget | Out-Host
            $code = $LASTEXITCODE
        }
        if ($wingetRebootRequired -contains $code) { $rebootNeeded = $true }
        elseif ($wingetAlreadyInstalled -notcontains $code) {
            throw "Installing $($item.Name) failed (exit $code). Install it yourself and run task setup again."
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
        Update-Mise
        Write-Host ''
        Write-Host "==> Load the MSVC build environment ($msvcArch)" -ForegroundColor Cyan
        $msvcInstallation = Import-MsvcEnvironment
        if ($msvcInstallation) { Write-Host "Loaded vcvarsall.bat from $msvcInstallation." }
        else { Write-Host 'No Visual Studio installation could load vcvarsall.bat; rustc has to find the linker itself.' -ForegroundColor Yellow }
        Invoke-Native 'Install the Rust toolchain pinned in rust-toolchain.toml' rustup @('toolchain', 'install')
        # Every cargo below, including the cargo install that mise runs for
        # cargo: tools outside this directory, uses the pinned toolchain rather
        # than rustup's default, which may be too old to find a newer Visual Studio.
        $env:RUSTUP_TOOLCHAIN = Get-PinnedRustChannel (Get-Content -LiteralPath (Join-Path $root 'rust-toolchain.toml') -Raw)
        Write-Host ''
        Write-Host "==> Check that cargo can build and link with Rust $env:RUSTUP_TOOLCHAIN" -ForegroundColor Cyan
        $linkError = Invoke-RustLinkProbe $env:RUSTUP_TOOLCHAIN
        if ($linkError) {
            Write-Host $linkError
            Write-Host ''
            Write-Host "Diagnostics (machine architecture $msvcArch, VCINSTALLDIR $(if ($env:VCINSTALLDIR) { $env:VCINSTALLDIR } else { 'not set' })):"
            & rustc -vV 2>&1 | Where-Object { "$_" -match '^(release|host):' } | ForEach-Object { "  rustc $_" } | Out-Host
            foreach ($installation in Get-VsInstallations) {
                $found = Test-Path (Join-Path $installation "VC\Tools\MSVC\*\bin\Host$msvcArch\$msvcArch\link.exe")
                Write-Host "  $installation : link.exe ($msvcArch) $(if ($found) { 'present' } else { 'missing' })"
            }
            throw ("Rust cannot link on this machine, so the cargo builds would fail. Open the Visual Studio Installer, choose Modify on your " +
                "Visual Studio or Build Tools and add 'Desktop development with C++'" +
                $(if ($msvcArch -eq 'arm64') { " and 'MSVC ARM64 build tools'" } else { '' }) +
                ', then run task setup again. If it is already there, send the diagnostics above to the maintainers.')
        }
        Write-Host 'cargo builds and links.'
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
        # setup.ps1 reports its own failures.
        Write-Host ''
        Write-Host '==> Developer setup (infra/scripts/setup.ps1)' -ForegroundColor Cyan
        & mise exec -- pwsh -NoLogo -NoProfile -File infra/scripts/setup.ps1 @forward
        exit $LASTEXITCODE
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
