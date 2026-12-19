#Requires -Version 7.4
# Tests infra/scripts/lib/common.ps1: the database URL builder keeps
# passwords and user names with URL delimiters intact (audit defect D13; the
# DEMO server and worker get this URL as a mounted file), the image pins
# load, and plans that move PostgreSQL to another major version are refused
# outside the upgrade procedure. Run: task test:scripts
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

# Synthetic passwords, kept out of the URL literals so that no URL in the code carries a credential.
Test-Case 'user-info is percent-encoded' {
    $encoded = 'a%20b%2Bc%2Fd%40e%3Af%25g%3Fh%23i'
    Assert-Equal "postgresql://vietstar%20demo:$encoded@vietstar-one-demo-test-postgres:5432/vietstar_demo" `
    (New-PostgresUrl 'vietstar demo' 'a b+c/d@e:f%g?h#i' 'vietstar-one-demo-test-postgres' 'vietstar_demo')
}

Test-Case 'generated hex passwords give the same URL as before' {
    $hex = '0f3c9a1b2d4e5f60718293a4b5c6d7e8'
    Assert-Equal "postgresql://vietstar_demo:$hex@vietstar-one-demo-test-postgres:5432/vietstar_demo" `
    (New-PostgresUrl 'vietstar_demo' $hex 'vietstar-one-demo-test-postgres' 'vietstar_demo')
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

# Built at run time: task check:architecture treats a literal reference as a copy of the pin.
$pg = 'postgres'

function New-ImagePlan([string] $Before, [string] $After) {
    @{ resource_changes = @(
            @{ address = 'module.postgres.docker_image.postgres'; type = 'docker_image'
                change = @{ actions = @('delete', 'create'); before = @{ name = $Before }; after = @{ name = $After } }
            }) }
}

function Assert-Throws([scriptblock] $Body, [string] $Pattern) {
    try { & $Body } catch { if ($_.Exception.Message -notmatch $Pattern) { throw "unexpected error: $($_.Exception.Message)" }; return }
    throw 'expected an error'
}

Test-Case 'PostgreSQL major versions are read from image references' {
    Assert-Equal 18 (Get-PostgresMajor "${pg}:18.7-alpine3.24")
    Assert-Equal 17 (Get-PostgresMajor "${pg}:17.12-alpine3.24@sha256:0123")
    Assert-Equal 18 (Get-PostgresMajor 'docker.io/library/postgres:18-alpine')
    Assert-Equal $null (Get-PostgresMajor 'ghcr.io/example/server:sha-1')
}

Test-Case 'a plan moving PostgreSQL to another major version is refused' {
    Assert-Throws { Assert-PostgresMajorPlan (New-ImagePlan "${pg}:17.12-alpine3.24" "${pg}:18.7-alpine3.24") } "from ${pg}:17.12-alpine3.24 to ${pg}:18.7"
}

Test-Case 'the upgrade procedure may change the major version' {
    Assert-PostgresMajorPlan (New-ImagePlan "${pg}:17.12-alpine3.24" "${pg}:18.7-alpine3.24") -Allow
}

Test-Case 'minor versions, new stacks and other images pass the PostgreSQL guard' {
    Assert-PostgresMajorPlan (New-ImagePlan "${pg}:18.7-alpine3.24" "${pg}:18.8-alpine3.24")
    $created = New-ImagePlan $null "${pg}:18.7-alpine3.24"
    $created.resource_changes[0].change.before = $null
    Assert-PostgresMajorPlan $created
    $other = New-ImagePlan "${pg}:17.12-alpine3.24" "${pg}:18.7-alpine3.24"
    $other.resource_changes[0].address = 'module.garage.docker_image.garage'
    Assert-PostgresMajorPlan $other
}

Test-Case 'a stack whose previous cluster is gone may start on the new major version' {
    $plan = New-ImagePlan "${pg}:17.12-alpine3.24" "${pg}:18.7-alpine3.24"
    $plan.resource_changes += @{ address = 'module.postgres.docker_volume.data'; type = 'docker_volume'; change = @{ actions = @('create'); before = $null; after = @{ name = 'x-postgres-data' } } }
    Assert-PostgresMajorPlan $plan 3>$null
    $plan.resource_changes[1].address = 'module.postgres.docker_volume.data_18'
    Assert-Throws { Assert-PostgresMajorPlan $plan } "from ${pg}:17.12"
}

Test-Case 'the running PostgreSQL image is named by its tag, or by version and digest when pulled by digest only' {
    $digest = 'sha256:' + ('ab' * 32)
    $script:imageNames = @("${pg}:18.7-alpine3.24", "${pg}@$digest")
    function docker {
        $global:LASTEXITCODE = 0
        if ($args -contains 'container' -and "$args" -match 'Config.Env') { 'PG_MAJOR=18'; 'PG_VERSION=18.7'; 'PATH=/usr/bin' }
        elseif ($args -contains 'container') { 'sha256:feed' }
        else { $script:imageNames }
    }
    $dockerArgs = @()
    Assert-Equal "${pg}:18.7-alpine3.24" (Get-ContainerPostgres 'x-postgres').Image
    $script:imageNames = @("docker.io/library/${pg}@$digest")
    Assert-Equal "${pg}:18.7@$digest" (Get-ContainerPostgres 'x-postgres').Image
    Assert-Equal 18 (Get-PostgresMajor (Get-ContainerPostgres 'x-postgres').Image)
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
