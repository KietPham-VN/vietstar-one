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
    $lines = @('bun          1.4.5 (missing)  ~/vietstar-one/mise.toml  1.4.5', '', 'dotnet  11.0.101 (missing)  ~/vietstar-one/mise.toml  11.0.101')
    Assert-Equal 'bun,dotnet' ((ConvertFrom-MiseMissing $lines) -join ',')
    Assert-Equal 0 @(ConvertFrom-MiseMissing @()).Count
}

Test-Case 'the .NET SDK pinned in global.json is read and matched by feature band' {
    $pinned = Get-PinnedDotnetSdk (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../global.json') -Raw)
    if ($pinned -notmatch '^\d+\.\d+\.\d+$') { throw "global.json pins '$pinned'" }
    $mise = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../mise.toml') -Raw
    if ($mise -notmatch "(?m)^dotnet = `"$([regex]::Escape($pinned))`"") { throw "mise.toml does not pin dotnet $pinned" }
    Assert-Equal $true (Test-DotnetSdk '11.0.101' '11.0.101').Ok
    Assert-Equal $true (Test-DotnetSdk "11.0.150`n" '11.0.101').Ok
    Assert-Equal $false (Test-DotnetSdk '11.0.100' '11.0.101').Ok
    Assert-Equal $false (Test-DotnetSdk '11.0.200' '11.0.101').Ok
    Assert-Equal $false (Test-DotnetSdk '10.0.101' '11.0.101').Ok
    Assert-Equal 'SDK 11.0.101 (global.json) not found' (Test-DotnetSdk '' '11.0.101').Detail
}

Test-Case 'the minimum mise version is read from mise.toml' {
    Assert-Equal '2026.12.0' (Get-MiseMinimumVersion "# note`nmin_version = `"2026.12.0`"`n[tools]")
    Assert-Equal $null (Get-MiseMinimumVersion "[tools]`nbun = `"1.4.5`"")
    $pinned = Get-MiseMinimumVersion (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../mise.toml') -Raw)
    if ($pinned -notmatch '^\d{4}\.\d+\.\d+$') { throw "mise.toml min_version is '$pinned'" }
    Assert-Equal $true (Test-MinimumVersion '2026.12.0 windows-x64 (2026-12-01)' $pinned)
    Assert-Equal $false (Test-MinimumVersion '2025.6.1 linux-x64 (2025-06-01)' $pinned)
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

Test-Case "Bun's cache moves to the checkout's drive unless it is there or set explicitly" {
    Assert-Equal 'D:\.cache\bun' (Get-BunCacheChoice 'D:\vietstar-prj\vietstar-one' '' 'C:\Users\admin\.bun\install\cache')
    Assert-Equal '' (Get-BunCacheChoice 'C:\src\vietstar-one' '' 'C:\Users\admin\.bun\install\cache')
    Assert-Equal '' (Get-BunCacheChoice 'd:\src\vietstar-one' '' 'D:\Users\admin\.bun\install\cache')
    Assert-Equal '' (Get-BunCacheChoice 'D:\vietstar-one' 'E:\bun-cache' 'C:\Users\admin\.bun\install\cache')
}

Test-Case 'the bootstraps and setup accept the same options' {
    $setup = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../setup.ps1') -Raw
    foreach ($option in 'CheckOnly', 'SkipInfra', 'SkipFullStack', 'SkipHosts', 'SkipBrowsers') {
        if ($setup -notmatch "\[switch\] \`$$option\b") { throw "setup.ps1 lacks -$option" }
    }
    foreach ($bootstrap in 'windows.ps1', 'unix.sh') {
        $text = Get-Content -LiteralPath (Join-Path $PSScriptRoot "../bootstrap/$bootstrap") -Raw
        if (-not $text.Contains("'-CheckOnly'") -and -not $text.Contains('"-CheckOnly"')) { throw "$bootstrap does not detect -CheckOnly" }
    }
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
