#Requires -Version 7.4
# Tests infra/scripts/lib/common.ps1: the database URL builder keeps
# passwords and user names with URL delimiters intact (audit defect D13; the
# DEMO server and worker get this URL as a mounted file), and the image pins
# load. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/common.ps1')
$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-Equal($Expected, $Actual) { if ($Expected -cne $Actual) { throw "expected '$Expected', got '$Actual'" } }

Test-Case 'user-info is percent-encoded' {
    Assert-Equal 'postgresql://vietstar%20demo:a%20b%2Bc%2Fd%40e%3Af%25g%3Fh%23i@vietstar-one-demo-test-postgres:5432/vietstar_demo' `
    (New-PostgresUrl 'vietstar demo' 'a b+c/d@e:f%g?h#i' 'vietstar-one-demo-test-postgres' 'vietstar_demo')
}

Test-Case 'generated hex passwords give the same URL as before' {
    Assert-Equal 'postgresql://vietstar_demo:0f3c9a1b2d4e5f60718293a4b5c6d7e8@vietstar-one-demo-test-postgres:5432/vietstar_demo' `
    (New-PostgresUrl 'vietstar_demo' '0f3c9a1b2d4e5f60718293a4b5c6d7e8' 'vietstar-one-demo-test-postgres' 'vietstar_demo')
}

Test-Case 'image pins load from infra/config/images.json' {
    if ($pinnedImages.postgres -notmatch '^postgres:\d') { throw "postgres pin is '$($pinnedImages.postgres)'" }
}

Test-Case 'dot-sourced action files locate scripts through $scriptsDir' {
    # Inside demo/*.ps1 and local/*.ps1 $PSScriptRoot is their own folder, so
    # a path built from it misses the scripts next to demo.ps1 and local.ps1.
    $offenders = @(Get-ChildItem (Join-Path $PSScriptRoot '..') -Directory | Where-Object Name -in 'demo', 'local' |
        Get-ChildItem -Filter *.ps1 | Select-String -SimpleMatch 'PSScriptRoot' | ForEach-Object { "$($_.Filename):$($_.LineNumber)" })
    if ($offenders) { throw "uses `$PSScriptRoot: $($offenders -join ', ')" }
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
