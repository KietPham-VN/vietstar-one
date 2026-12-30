# The record that an operation closed the application on purpose (closed.json in the instance's private directory):
# restore, postgres-upgrade and postgres-rollback stop it while they change the data, and leave it stopped when they
# fail or are cut off. The operation lock ends with its process, so without the record a later start, the one after a
# reboot above all, would serve half-changed data. Dot-sourced by demo.ps1 and demo-autostart.ps1; reads $Instance and
# $privateDir; what only demo.ps1 calls uses its engine functions and $prefix.
#
# It is written before the first stop (changed: false), again before the first change to the data (changed: true), and
# removed when the operation succeeded or the previous service runs again on data that was proven or never changed.
# It holds the action, the time and PostgreSQL image references, and no secret, and up to two backups that differ:
# backup holds the last whole data, taken right before the application was closed, so a restore over data that cannot
# be read any more may rely on it. upgrade_backup is only the second way that a rollback names: it is as old as the
# upgrade, and what was written since is not in it.

$closedFile = Join-Path $privateDir 'closed.json'
# The record is replaced by a rename, which is on the disk once its directory is flushed. On Linux sync does that;
# .NET cannot open a directory, so elsewhere a power loss could bring back the record from before. There a record says
# from the start that the data may be changed: then an old one asks for a repair too many, never for one too few.
$canSyncDirectory = $IsLinux

# Nothing when the instance is not closed. A record that cannot be read counts as closed, with changed data.
function Get-ClosedState {
    if (-not (Test-Path -LiteralPath $closedFile)) { return }
    try {
        $closed = Get-Content -LiteralPath $closedFile -Raw | ConvertFrom-Json -AsHashtable
        if (-not $closed.action -or -not $closed.at -or $closed.changed -isnot [bool]) { throw 'incomplete' }
        $closed
    } catch { @{ action = 'unknown'; at = 'an unknown time'; changed = $true } }
}

# Changed data stays recorded as that until it is repaired: a later attempt that has not changed anything yet writes
# nothing over it, and one that has keeps the backup of the first, the last one of whole data. $Proven: the data was
# checked and is whole, unchanged or completely replaced. That is recorded before the application starts: a repair from
# then on would drop what it has written since. A write that fails leaves the record that was there.
function Set-ClosedState([string] $Name, [hashtable] $Facts, [switch] $Changed, [switch] $Proven) {
    $earlier = Get-ClosedState
    $broken = $earlier -and $earlier.changed -and -not $Proven
    if ($broken -and -not $Changed) { return }
    $entry = [ordered] @{ action = $Name; at = [DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm "UTC"', [cultureinfo]::InvariantCulture); changed = $Changed -or -not $canSyncDirectory }
    foreach ($key in $Facts.Keys) { $entry[$key] = $Facts[$key] }
    if ($broken -and $earlier['backup']) { $entry['backup'] = $earlier['backup'] }
    Write-PrivateJson $closedFile $entry
    # On the disk before the data changes, or a power loss could keep the change and lose the record.
    try { Sync-ClosedState } catch {
        # The first record comes before the first stop: without it nothing is closed.
        if (-not $earlier) { Clear-ClosedState }
        throw "The record $closedFile could not be written to the disk ($_), so the operation does not go on."
    }
}

function Sync-ClosedState {
    $stream = [IO.File]::Open($closedFile, 'Open', 'ReadWrite')
    try { $stream.Flush($true) } finally { $stream.Dispose() }
    if ($canSyncDirectory) { & sync $privateDir; if ($LASTEXITCODE -ne 0) { throw "sync ended with $LASTEXITCODE" } }
}

# A removal that is not on the disk is only said: the operation is done, and a power loss brings back a record that
# asks for a start.
function Clear-ClosedState {
    if (-not (Test-Path -LiteralPath $closedFile)) { return }
    Remove-Item -LiteralPath $closedFile -Force
    if (-not $canSyncDirectory) { return }
    try { & sync $privateDir; if ($LASTEXITCODE -ne 0) { throw "sync ended with $LASTEXITCODE" } }
    catch { Write-Warning "The removal of $closedFile could not be written to the disk ($_): after a power loss the instance may count as closed again, and task demo:status names the way out." }
}

function Get-ClosedReason($Closed) {
    "the application was closed on purpose by $($Closed.action) ($($Closed.at)), which has not finished$(if ($Closed.changed) { ': its data may be half changed' } else { '; its data is whole' })."
}

# The commands that end it. A backup and a rollback need PostgreSQL and Garage, which are down after a reboot.
function Get-ClosedRecovery($Closed) {
    $start = "task demo:start -- -Instance $Instance"
    if (-not $Closed.changed) { return "$start starts it again." }
    $second = $Closed['backup'] ?? $Closed['upgrade_backup']
    $restore = "task demo:restore -- -Instance $Instance -Path `"$($second ?? '<backup>')`" -ConfirmRestore"
    $repair = if ($Closed.action -notin 'postgres-upgrade', 'postgres-rollback') { $restore }
    else { "task demo:postgres-rollback -- -Instance $Instance -ConfirmUpgrade$(if ($second) { "; if that fails too, $restore, which returns all data to the time of the upgrade" })" }
    "$start (it starts PostgreSQL and Garage only), then $repair"
}

# Refuses what would run a release on half-changed data, or repair it in a way that does not fit.
function Assert-ClosedAllows([string] $Name) {
    $closed = Get-ClosedState
    if (-not $closed) { return }
    $refused = switch ($Name) {
        { $_ -in 'up', 'deploy', 'rollback', 'network-migrate' } { $true }
        'postgres-upgrade' { $closed.changed }
        'postgres-rollback' { $closed.changed -and $closed.action -notin 'postgres-upgrade', 'postgres-rollback' }
    }
    if ($refused) { throw "demo:$Name is refused and nothing was changed: $(Get-ClosedReason $closed) Next: $(Get-ClosedRecovery $closed)" }
}

function Show-ClosedState {
    $closed = Get-ClosedState
    if ($closed) { Write-Warning "Closed: $(Get-ClosedReason $closed) Next: $(Get-ClosedRecovery $closed)" }
}

# Starts the services that use the data, and what stands outside the service order (the tunnel connector, the
# verification mailbox): an operation leaves those alone, but after a reboot the repair finds them at rest.
function Start-Application($Containers) {
    foreach ($service in @(Get-ApplicationServices -Reverse)) { Invoke-Docker start $Containers[$service] | Out-Null }
    Wait-Healthy (@($Containers.Values) + @(Invoke-ExtraContainers start @($Containers.Values))) 300
}

# A change of PostgreSQL's version that is cut off between removing the old container and creating the new one
# leaves none. The apply of the rollback creates it; a restore needs it.
function Test-PostgresGone { (Get-ContainerState "$prefix-postgres") -ceq 'absent' }
$postgresGone = "PostgreSQL has no container ($prefix-postgres): a change of its version was cut off, or it was removed. Its volumes are not touched by that"
function Assert-PostgresContainer {
    if (-not (Test-PostgresGone)) { return }
    $closed = Get-ClosedState
    $next = if ($closed -and $closed.changed -and $closed.action -in 'postgres-upgrade', 'postgres-rollback') { "task demo:postgres-rollback -- -Instance $Instance -ConfirmUpgrade creates it." }
    else { 'See vietstar-docs:demo-runbook#closed-on-purpose, "when a container is gone".' }
    throw "$postgresGone. Nothing was changed. Next: $next"
}

# demo:start and demo:restart. With half-changed data only what a repair needs is started, and the action fails.
# PostgreSQL takes its address from the engine, which gives out Caddy's fixed one too while Caddy is at rest
# (Get-ServiceOrder, demo/slots.ps1); Caddy could then not start after the repair. So Caddy holds it, with no service
# behind it, until PostgreSQL has its own, and a PostgreSQL that runs gives up the one it has.
function Start-Instance {
    $closed = Get-ClosedState
    if (-not $closed -or -not $closed.changed) {
        # A record of whole data may be the one whose flush failed: a power loss would bring back the one that asks for a
        # repair, which drops what is written from now on.
        if ($closed) { try { Sync-ClosedState } catch { throw "The record $closedFile could not be written to the disk ($_). Nothing was started. Next: free or repair the disk, then repeat." } }
        Invoke-Start; Clear-ClosedState; return
    }
    $gone = Test-PostgresGone
    $containers = Get-InstanceContainers (@(Get-ApplicationServices) + @(if ($gone) { 'postgres' }))
    $holder = $null
    if (-not $gone) {
        Invoke-Docker stop $containers.postgres | Out-Null
        try { Invoke-Docker start "$prefix-caddy" | Out-Null; $holder = "$prefix-caddy" }
        catch { Write-Warning "Caddy did not start ($_). The data services start without it, and PostgreSQL may get its address." }
    }
    try { foreach ($name in $containers.Values) { Invoke-Docker start $name | Out-Null } }
    finally { if ($holder) { Invoke-Docker stop $holder | Out-Null } }
    $data = if ($gone) { "$postgresGone. Garage runs" } else { 'PostgreSQL and Garage run' }
    try { Wait-Healthy @($containers.Values); Initialize-Garage (Get-State) $containers.garage } catch { $data = "$(if ($gone) { "$postgresGone. Garage was" } else { 'PostgreSQL and Garage were' }) started, but not everything is ready ($_)" }
    throw "$data; the rest was not started: $(Get-ClosedReason $closed) Next: $(Get-ClosedRecovery $closed)"
}
