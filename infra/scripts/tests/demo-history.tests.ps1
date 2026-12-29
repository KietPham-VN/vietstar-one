#Requires -Version 7.4
# Tests what task demo:history prints (infra/scripts/demo/history.ps1): one
# line per entry in the format the action always had, then, only for the facts
# an entry carries, its outcome (status, slot, recovery, live slot, standby),
# its report and backup, and the release an automatic rollback left. Older
# entries get no invented status, and nothing outside the listed fields is
# printed. The entries pass through JSON, as deployments.jsonl stores them.
# Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../demo/history.ps1')

$releaseA = "ghcr.io/acme/vietstar-one:sha-$('a' * 40)"
$releaseB = "ghcr.io/acme/vietstar-one:sha-$('b' * 40)"
$script:entries = @()
function Get-DemoHistory { $script:entries | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 5 | ConvertFrom-Json -AsHashtable } }

# An entry as Add-ReleaseHistory writes it, plus the facts of one case.
function New-Entry([string] $Action, [string] $Release, [hashtable] $Facts = @{}) {
    $revision = $Release.Substring($Release.Length - 40)
    $images = @{ backend = "ghcr.io/acme/vietstar-one-backend@sha256:$revision"; web = "ghcr.io/acme/vietstar-one-web@sha256:$revision" }
    $entry = @{ at = '2026-12-20T03:04:05.1234567Z'; action = $Action; image = $images.backend; imageId = "sha256:$revision"; revision = $revision; backup = $null; release = $Release; images = $images }
    foreach ($key in $Facts.Keys) { $entry[$key] = $Facts[$key] }
    $entry
}

# What the action prints for these entries, line by line.
function Get-Shown([hashtable[]] $Entries) {
    $script:entries = $Entries
    @(Show-DemoHistory 6>&1 | ForEach-Object { "$_" })
}

# The first line of an entry, in the format the action had before it showed outcomes.
function Get-FirstLine([string] $Action, [string] $Release) {
    '2026-12-20T03:04:05Z  {0,-17} {1}  revision {2}' -f $Action, $Release, $Release.Substring($Release.Length - 40)
}

function Assert-Shown([hashtable] $Entry, [string[]] $Details) {
    $expected = @(Get-FirstLine $Entry.action $Entry.release) + @($Details | ForEach-Object { "    $_" })
    Assert-Equal ((Get-Shown $Entry) -join "`n") ($expected -join "`n")
}

Test-Case 'a successful deploy shows its status, slot, standby, report and backup name' {
    $entry = New-Entry 'deploy' $releaseB @{ slot = 'green'; previous = $releaseA; report = '20261220T030405123Z-deploy'; standby = 'healthy'; status = 'succeeded'; backup = '/home/operator/vietstar-one/backups/demo/vietstar-one-demo/20261220T030300Z-pre-deploy.age' }
    Assert-Shown $entry 'status: succeeded; slot: green; standby: healthy', 'report: 20261220T030405123Z-deploy; backup: 20261220T030300Z-pre-deploy.age'
}

Test-Case 'a failed deploy that was not rolled back shows the outcome and the slot that stayed live' {
    $entry = New-Entry 'deploy' $releaseB @{ slot = 'green'; previous = $releaseA; report = 'r2'; status = 'failed'; recovery = 'not-rolled-back'; live = 'green' }
    Assert-Shown $entry 'status: failed; slot: green; recovery: not-rolled-back; live slot: green', 'report: r2'
}

Test-Case 'a successful manual rollback shows the slot it returned to' {
    $entry = New-Entry 'rollback' $releaseA @{ slot = 'blue'; previous = $releaseB; report = 'r3'; standby = 'healthy'; status = 'succeeded' }
    Assert-Shown $entry 'status: succeeded; slot: blue; standby: healthy', 'report: r3'
}

Test-Case 'an automatic rollback names the release that failed and gets no status of its own' {
    $entry = New-Entry 'auto-rollback' $releaseA @{ slot = 'blue'; failed = $releaseB; report = 'r4' }
    Assert-Shown $entry 'slot: blue', 'report: r4', "failed release: $releaseB"
}

Test-Case 'a failed automatic rollback, a containment failure and a fail-closed switch show their recovery outcome' {
    foreach ($case in @('rollback-failed', 'blue'), @('containment-failed', 'unknown'), @('containment-failed', 'green'), @('fail-closed', 'blue')) {
        $entry = New-Entry 'deploy' $releaseB @{ slot = 'green'; previous = $releaseA; report = 'r5'; status = 'failed'; recovery = $case[0]; live = $case[1] }
        Assert-Shown $entry "status: failed; slot: green; recovery: $($case[0]); live slot: $($case[1])", 'report: r5'
    }
}

Test-Case 'a rollback that -Force chose and a reconciled switch show what was overridden and how the switch ended' {
    $entry = New-Entry 'rollback' $releaseA @{ slot = 'blue'; report = 'r7'; standby = 'healthy'; status = 'succeeded'; override = 'failed' }
    Assert-Shown $entry 'status: succeeded; slot: blue; standby: healthy; operator override: failed', 'report: r7'
    $entry = New-Entry 'reconcile' $releaseB @{ slot = 'green'; previous = $releaseA; status = 'interrupted'; recovery = 'reconciled'; live = 'green' }
    Assert-Shown $entry 'status: interrupted; slot: green; recovery: reconciled; live slot: green'
}

Test-Case 'a degraded standby is shown beside a result that stands' {
    $entry = New-Entry 'rollback' $releaseA @{ slot = 'blue'; report = 'r6'; standby = 'degraded'; status = 'succeeded' }
    Assert-Shown $entry 'status: succeeded; slot: blue; standby: degraded', 'report: r6'
}

Test-Case 'a legacy entry shows its image on one line, with no status, slot or other invented fact' {
    $legacy = @{ at = '2026-12-20T03:04:05.1234567Z'; action = 'deploy'; image = 'vietstar-one-backend:local-0123abc'; imageId = 'sha256:0123'; revision = '0123abc'; backup = $null }
    Assert-Equal ((Get-Shown $legacy) -join '|') '2026-12-20T03:04:05Z  deploy            vietstar-one-backend:local-0123abc  revision 0123abc'
}

Test-Case 'missing and empty optional fields are left out, and an entry without a time or revision still prints' {
    $entry = New-Entry 'deploy' $releaseB @{ slot = 'green'; standby = ''; status = $null }
    Assert-Shown $entry 'slot: green'
    Assert-Equal ((Get-Shown @{ action = 'postgres-upgrade'; image = 'database-image' }) -join '|') '  postgres-upgrade  database-image  revision '
}

Test-Case 'an empty history says so' {
    Assert-Equal ((Get-Shown @()) -join '|') 'No deployments or rollbacks are recorded for this instance.'
}

Test-Case 'entries are listed oldest first, each with its own details' {
    $shown = Get-Shown (New-Entry 'deploy' $releaseA @{ slot = 'blue'; status = 'succeeded' }), (New-Entry 'deploy' $releaseB @{ slot = 'green'; status = 'failed'; recovery = 'fail-closed'; live = 'blue' })
    Assert-Equal $shown.Count 4
    Assert-Equal $shown[1] '    status: succeeded; slot: blue'
    Assert-Equal $shown[3] '    status: failed; slot: green; recovery: fail-closed; live slot: blue'
}

Test-Case 'only the listed fields are printed: no unexpected field, image set, structured value or backup directory' {
    # Synthetic values shaped like a credential; never real ones.
    $synthetic = "synthetic-$('0' * 12)"
    $connection = "postgres://app:$synthetic@db/vietstar"
    $entry = New-Entry 'deploy' $releaseB @{
        slot = 'green'; status = 'succeeded'; backup = 'C:\Users\operator\backups\20261220T030300Z-pre-deploy'
        database_url = $connection; token = $synthetic
        recovery = @{ outcome = $connection }; live = @($synthetic)
    }
    $shown = (Get-Shown $entry) -join "`n"
    Assert-Equal $shown (@((Get-FirstLine 'deploy' $releaseB), '    status: succeeded; slot: green', '    backup: 20261220T030300Z-pre-deploy') -join "`n")
    foreach ($secret in $synthetic, 'postgres://', 'operator', 'sha256:') { if ($shown.Contains($secret)) { throw "The history printed '$secret'." } }
}

Test-Case 'control characters in a recorded value do not reach the terminal' {
    $entry = New-Entry 'deploy' $releaseB @{ slot = "green$([char] 27)[2J$([char] 10)2026 forged line" }
    Assert-Shown $entry 'slot: green[2J2026 forged line'
}

Complete-TestRun
