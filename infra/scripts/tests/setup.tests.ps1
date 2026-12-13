#Requires -Version 7.4
# Tests the developer setup (task setup and task doctor): the parsers and
# version checks in infra/scripts/lib/setup-checks.ps1, and that the Windows
# bootstrap still parses in Windows PowerShell 5.1, the only PowerShell a new
# Windows machine has. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/setup-checks.ps1')
$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-Equal($Expected, $Actual) { if ($Expected -cne $Actual) { throw "expected '$Expected', got '$Actual'" } }

Test-Case 'versions compare numerically, suffixes ignored' {
    Assert-Equal $true (Test-MinimumVersion '29.10.1' '28.0')
    Assert-Equal $true (Test-MinimumVersion '28.0.4-rd' '28.0')
    Assert-Equal $true (Test-MinimumVersion '28' '28.0')
    Assert-Equal $false (Test-MinimumVersion '27.5.1' '28.0')
    Assert-Equal $false (Test-MinimumVersion '9.9' '28.0')
    Assert-Equal $false (Test-MinimumVersion '' '28.0')
}

Test-Case 'Docker needs a reachable Linux engine of version 28 or newer' {
    Assert-Equal $true (Test-DockerServer '29.10.1 linux').Ok
    Assert-Equal 'not reachable' (Test-DockerServer '').Detail
    Assert-Equal 'not reachable' (Test-DockerServer ' ').Detail
    Assert-Equal '29.0.0 runs windows containers' (Test-DockerServer '29.0.0 windows').Detail
    Assert-Equal $false (Test-DockerServer '27.3.1 linux').Ok
}

Test-Case 'missing mise tools are read from mise ls --missing' {
    $lines = @('bun          1.4.5 (missing)  ~/vietstar-one/mise.toml  1.4.5', '', 'cargo:sqlx-cli  0.9.1 (missing)  ~/vietstar-one/mise.toml  0.9.1')
    Assert-Equal 'bun,cargo:sqlx-cli' ((ConvertFrom-MiseMissing $lines) -join ',')
    Assert-Equal 0 @(ConvertFrom-MiseMissing @()).Count
}

Test-Case 'the pinned Rust channel is read and matched exactly' {
    $channel = Get-PinnedRustChannel (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../rust-toolchain.toml') -Raw)
    if ($channel -notmatch '^\d+\.\d+\.\d+$') { throw "channel is '$channel'" }
    Assert-Equal $true (Test-RustToolchainListed @('stable-x86_64-pc-windows-msvc', '1.100.1-x86_64-pc-windows-msvc (active)') '1.100.1')
    Assert-Equal $false (Test-RustToolchainListed @('1.100.10-x86_64-unknown-linux-gnu') '1.100.1')
    Assert-Equal $true (Test-RustToolchainListed @('1.100.1') '1.100.1')
}

Test-Case 'the minimum mise version is read from mise.toml' {
    Assert-Equal '2026.12.0' (Get-MiseMinimumVersion "# note`nmin_version = `"2026.12.0`"`n[tools]")
    Assert-Equal $null (Get-MiseMinimumVersion "[tools]`nbun = `"1.4.5`"")
    $pinned = Get-MiseMinimumVersion (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../mise.toml') -Raw)
    if ($pinned -notmatch '^\d{4}\.\d+\.\d+$') { throw "mise.toml min_version is '$pinned'" }
    Assert-Equal $true (Test-MinimumVersion '2026.12.0 windows-x64 (2026-12-01)' $pinned)
    Assert-Equal $false (Test-MinimumVersion '2025.6.1 linux-x64 (2025-06-01)' $pinned)
}

Test-Case 'the link probe builds a crate with a build script using the pinned toolchain' {
    # Only where the pinned toolchain is installed: the probe must not download one.
    if (-not (Get-Command rustup -ErrorAction SilentlyContinue)) { return }
    $channel = Get-PinnedRustChannel (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../rust-toolchain.toml') -Raw)
    if (-not (Test-RustToolchainListed @(rustup toolchain list) $channel)) { return }
    Push-Location (Join-Path $PSScriptRoot '../../..')
    try {
        Assert-Equal $null (Invoke-RustLinkProbe $channel)
        # A linker that cannot be found must be reported, not pass.
        $env:RUSTFLAGS = '-C linker=vietstar-missing-linker'
        $failure = Invoke-RustLinkProbe $channel
        if ($failure -notmatch 'linker') { throw "missing linker not reported: '$failure'" }
    }
    finally { Remove-Item Env:RUSTFLAGS -ErrorAction SilentlyContinue; Pop-Location }
}

Test-Case 'the Windows bootstrap and its helpers load in Windows PowerShell 5.1' {
    if (-not $IsWindows) { return }
    $bootstrap = Join-Path $PSScriptRoot '../bootstrap/windows.ps1'
    $helpers = Join-Path $PSScriptRoot '../lib/setup-checks.ps1'
    $probe = "`$e = `$null; [void][Management.Automation.Language.Parser]::ParseFile('$bootstrap', [ref]`$null, [ref]`$e); `$e | ForEach-Object { `$_.Message }; " +
        "Set-StrictMode -Version 2.0; . '$helpers'; if (-not (Test-MinimumVersion '29.1.0' '28.0') -or (Test-MinimumVersion '2025.1.0' '2026.12.0')) { 'helpers misbehave' }"
    $errors = @(powershell.exe -NoLogo -NoProfile -NonInteractive -Command $probe)
    if ($LASTEXITCODE -ne 0 -or $errors.Count) { throw ($errors -join '; ') }
}

Test-Case 'the bootstraps and setup accept the same options' {
    $setup = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../setup.ps1') -Raw
    foreach ($option in 'CheckOnly', 'SkipInfra', 'SkipBrowsers') {
        if ($setup -notmatch "\[switch\] \`$$option\b") { throw "setup.ps1 lacks -$option" }
    }
    foreach ($bootstrap in 'windows.ps1', 'unix.sh') {
        $text = Get-Content -LiteralPath (Join-Path $PSScriptRoot "../bootstrap/$bootstrap") -Raw
        if (-not $text.Contains("'-CheckOnly'") -and -not $text.Contains('"-CheckOnly"')) { throw "$bootstrap does not detect -CheckOnly" }
    }
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
