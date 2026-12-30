# PostgreSQL major-version upgrade of a DEMO instance, and the way back
# (vietstar-docs:postgres-upgrade). Dot-sourced by demo.ps1; uses its
# instance state and helpers.
#
# Each major version keeps its cluster on its own volume (modules/postgres):
# the upgrade starts the pinned version on its empty volume and restores a
# verified backup into it, so the previous volume is never written and stays
# the copy to return to.

# Records or clears the image to run instead of the pin (settings.tfvars.json,
# variable postgres_image): set by a rollback so that later plans keep the
# previous version, cleared by the next upgrade.
function Set-PostgresImageSetting([string] $Reference) {
    $settings = Get-Settings
    if ($Reference) { $settings['postgres_image'] = $Reference } else { $settings.Remove('postgres_image') }
    Write-PrivateJson $settingsFile $settings
}

# The upgrade copies the application database only. It refuses a cluster
# with any other database (Keycloak's, after the cutover): moving both is a
# change of its own (vietstar-docs:postgres-upgrade).
function Assert-OnlyApplicationDatabase($State, [string] $Container) {
    $databases = @(Invoke-Pg $State $Container @('psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c',
            'select datname from pg_database where not datistemplate order by 1') | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
    $others = @($databases | Where-Object { $_ -cnotin @('postgres', $State.postgres.value.database) })
    if ($others.Count) { throw "PostgreSQL also holds $($others -join ', '), which a DEMO backup does not copy. The upgrade covers the application database only." }
}

# The new version's volume must be empty: an earlier upgrade that was rolled
# back leaves its cluster there, and the image never initialises over one.
function Assert-EmptyVolume([string] $Volume) {
    & $containerExecutable @dockerArgs volume inspect $Volume 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { return }
    $entries = @(Invoke-Docker run --rm @helperArgs -v "${Volume}:/volume:ro" (Resolve-ContainerImage $helperImage) -c 'ls -A /volume')
    if ($entries.Count) {
        throw "$Volume already holds a cluster (an earlier upgrade that was rolled back). Its data is not the current one; removing the volume deletes it and needs the owner's approval (vietstar-docs:postgres-upgrade, ""Upgrading again"")."
    }
}

function Switch-PostgresImage {
    $script:allowPostgresMajorChange = $true
    try {
        Invoke-Plan -Apply -Targets @('module.postgres')
    } finally { $script:allowPostgresMajorChange = $false }
}

function Invoke-PostgresUpgrade {
    if (-not $ConfirmUpgrade) {
        throw "The upgrade stops the application, starts PostgreSQL $(Get-PostgresMajor $helperImage) on its own volume and restores a backup taken now. Repeat with -ConfirmUpgrade."
    }
    Assert-Initialized
    # Its plan would replace the network once the application had stopped, and be refused then; and the record keeps the
    # data from before the upgrade as its reference. Not for the rollback, the way out of an upgrade that failed.
    if (Test-Path -LiteralPath (Get-MigrationFile)) { throw "A network migration did not finish: $(Get-NetworkSummary (Get-Settings)). Nothing was changed. Complete it first, then upgrade PostgreSQL." }
    $state = Get-State
    $containers = Get-InstanceContainers
    $image = (Get-Settings).images.backend
    $current = Get-ContainerPostgres $containers.postgres
    $running = $current.Image
    $from, $to = $current.Major, (Get-PostgresMajor $helperImage)
    if (-not $running -or $null -eq $to) { throw "Cannot name the running PostgreSQL image ($($current.Major)) or read the pin's major version ($helperImage)." }
    if ($from -eq $to) { Set-PostgresImageSetting $null; Write-Host "PostgreSQL already runs major version $to ($running). Nothing to upgrade."; return }
    if ($from -gt $to) { throw "PostgreSQL runs $running, newer than the pin $helperImage. Downgrades go through demo:postgres-rollback." }

    Assert-OnlyApplicationDatabase $state $containers.postgres
    Assert-EmptyVolume "$prefix-postgres-$to-data"
    Write-Host "Upgrading PostgreSQL of $prefix from $running to $helperImage."
    $backup = Invoke-Backup -Label 'pre-postgres-upgrade'
    $work = New-RestoreWork
    $phase = 'checking'
    try {
        $directory = Open-Backup $backup $work
        $manifest = Assert-BackupFiles $directory
        $null = New-Item -ItemType Directory -Force -Path $work
        Write-Host "Verifying $backup on $helperImage with $image ..."
        Test-BackupStaged $directory $manifest $work $image
        $before = Get-DatabaseFingerprint $state $containers.postgres

        $facts = @{ backup = $backup; postgres_from = $running; postgres_to = $helperImage }
        Set-ClosedState 'postgres-upgrade' $facts
        $phase = 'stopped'
        foreach ($service in @(Get-ApplicationServices)) { Invoke-Docker stop $containers[$service] | Out-Null }
        Set-ClosedState 'postgres-upgrade' $facts -Changed
        $phase = 'switched'
        Set-PostgresImageSetting $null
        Switch-PostgresImage
        $postgres = $containers.postgres
        Wait-Healthy @($postgres)
        Assert-DynamicAddress $postgres "return with task demo:postgres-rollback -- -Instance $Instance -ConfirmUpgrade"
        Invoke-Docker cp (Join-Path $directory 'database.dump') "${postgres}:/tmp/vietstar-restore.dump" 2>$null | Out-Null
        try {
            Invoke-Pg $state $postgres @('pg_restore', '--no-owner', '--single-transaction', '--exit-on-error', '/tmp/vietstar-restore.dump')
        } finally { & $containerExecutable @dockerArgs exec $postgres rm -f /tmp/vietstar-restore.dump 2>$null | Out-Null }
        $after = Get-DatabaseFingerprint $state $postgres
        if ($after -cne $before) { throw 'The database on the new version differs from the one before the upgrade (fingerprint).' }
        if (-not (Test-Admin $state $image @('migrate-status'))) { throw "$image does not accept the upgraded database." }

        # Before the start: a rollback finds the versions here once the record no longer asks for one.
        Add-DemoHistory $image 'postgres-upgrade' $backup @{ postgres_from = $running; postgres_to = $helperImage }
        Set-ClosedState 'postgres-upgrade' $facts -Proven
        $phase = 'starting'
        Start-Application $containers
        $phase = 'done'
        Clear-ClosedState
        Write-Host "PostgreSQL $to runs $prefix with the data of $backup. The PostgreSQL $from data stays untouched in $prefix-postgres-data."
        Invoke-Smoke
    } catch {
        $failure = $_
        if ($phase -eq 'stopped') {
            try {
                Start-Application $containers
                Clear-ClosedState
                Write-Warning 'The upgrade stopped before PostgreSQL changed; the application was started again.'
            } catch { Write-Warning "The upgrade stopped before PostgreSQL changed, and the application did not start again ($_). Next: $(Get-ClosedRecovery (Get-ClosedState))" }
        } elseif ($phase -eq 'starting') {
            Write-Warning "PostgreSQL $to runs with all the data, but the application did not become ready. Next: $(Get-ClosedRecovery (Get-ClosedState)) To return to PostgreSQL $from instead, without what was written since: task demo:postgres-rollback -- -Instance $Instance -ConfirmUpgrade"
        } elseif ($phase -eq 'switched') {
            Write-Warning @"
The upgrade failed after PostgreSQL $to started ($phase). The application stays stopped (fail closed).
  The PostgreSQL $from data is untouched in $prefix-postgres-data; the backup is $backup.
  Return to it:  task demo:postgres-rollback -- -Instance $Instance -ConfirmUpgrade
  Then fix the cause and run the upgrade again.
"@
        }
        throw $failure
    } finally {
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

# Returns to the major version before the last upgrade, on its untouched
# volume. Writes made on the new version since the upgrade stay on its volume
# and are not carried back.
function Invoke-PostgresRollback {
    Assert-Initialized
    $history = Read-DemoHistory
    $changes = @($history.Entries | Where-Object { $_['action'] -in @('postgres-upgrade', 'postgres-rollback') })
    $upgrade = $changes | Select-Object -Last 1
    $previous = if ($upgrade -and $upgrade['action'] -eq 'postgres-upgrade') { $upgrade['postgres_from'] } else { $null }
    # An upgrade or a rollback that failed is not in the history; its record names the versions.
    if (($closed = Get-ClosedState) -and $closed.changed) { $upgrade, $previous = $closed, $closed['postgres_from'] }
    if (-not $previous) { throw 'The last PostgreSQL change of this instance is not an upgrade: there is nothing to return to.' }
    # A line of the history that was cut after that upgrade may have recorded a later change: then the version that
    # runs has to be the one the upgrade ended on. Not where the record of a failed change names the versions.
    if (-not ($closed -and $closed.changed) -and $null -ne $history.Doubt -and -not @($history.Entries | Select-Object -Skip $history.Doubt | Where-Object { $_ -in $changes }).Count) {
        $major = (Get-ContainerPostgres (Get-InstanceContainers).postgres)?['Major']
        if ($null -eq $major -or $major -ne (Get-PostgresMajor $upgrade['postgres_to'])) {
            throw "A line of the history was cut after its last PostgreSQL change ($previous to $($upgrade['postgres_to'])), and PostgreSQL runs $($major ?? 'no version that could be read') now: a later change is not known, so neither is the version to return to. Nothing was changed. task demo:history -- -Repair shows the line, or the repair that took it out (vietstar-docs:postgres-upgrade)."
        }
    }
    if (-not $ConfirmUpgrade) {
        throw "Returning to $previous restarts the application on the data from before the upgrade; changes made since stay on the new volume only. Repeat with -ConfirmUpgrade."
    }
    $state = Get-State
    # Without PostgreSQL's: a change of its version that was cut off can have left none, and the apply below creates it.
    $containers = Get-InstanceContainers 'postgres'
    $image = (Get-Settings).images.backend
    # The backup of an upgrade that succeeded is older than the data: named as the second way, never relied on.
    # After one that failed, the record still has its own, which Set-ClosedState keeps.
    $facts = @{ postgres_from = $previous; postgres_to = $upgrade['postgres_to'] }
    $old = if ($closed -and $closed.changed) { $closed['upgrade_backup'] } else { $upgrade['backup'] }
    if ($old) { $facts['upgrade_backup'] = $old }
    Set-ClosedState 'postgres-rollback' $facts
    foreach ($service in @(Get-ApplicationServices)) { & $containerExecutable @dockerArgs stop $containers[$service] 2>$null | Out-Null }
    Set-ClosedState 'postgres-rollback' $facts -Changed
    Set-PostgresImageSetting $previous
    Switch-PostgresImage
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.postgres)
    Assert-DynamicAddress $containers.postgres 'repeat task demo:postgres-rollback'
    if (-not (Test-Admin $state $image @('migrate-status'))) { throw "$image does not accept the previous database; the application stays stopped." }
    Add-DemoHistory $image 'postgres-rollback' $null @{ postgres_from = $upgrade['postgres_to']; postgres_to = $previous }
    Set-ClosedState 'postgres-rollback' $facts -Proven
    Start-Application $containers
    Clear-ClosedState
    Write-Host "PostgreSQL $previous runs $prefix again. Deploys keep it until task demo:postgres-upgrade succeeds."
    Invoke-Smoke
}
