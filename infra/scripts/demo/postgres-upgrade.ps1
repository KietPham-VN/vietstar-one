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

# The new container took its address from the engine while Caddy was at rest. On a network without a dynamic range
# (demo/network.ps1) that can be Caddy's own, and Caddy could not start behind the moved data. One restart asks the
# engine for another address; where that gives a fixed one again, this stops before the application starts.
function Assert-PostgresAddress([string] $Container) {
    foreach ($attempt in 1, 2) {
        $address = "$(Invoke-Docker container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $Container)".Trim()
        $owner = (Get-FixedAddresses)[$address]
        if (-not $owner) { return }
        if ($attempt -eq 2) { break }
        Write-Host "$Container was given $address, the fixed address of $($owner): restarting it once for another one."
        Invoke-Docker restart $Container | Out-Null
        Wait-Healthy @($Container)
    }
    throw "$Container holds $address, the fixed address of $owner, also after a restart, so $owner could not start. The application was not started."
}

function Invoke-PostgresUpgrade {
    if (-not $ConfirmUpgrade) {
        throw "The upgrade stops the application, starts PostgreSQL $(Get-PostgresMajor $helperImage) on its own volume and restores a backup taken now. Repeat with -ConfirmUpgrade."
    }
    Assert-Initialized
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

        $phase = 'stopped'
        foreach ($service in @(Get-ApplicationServices)) { Invoke-Docker stop $containers[$service] | Out-Null }
        $phase = 'switched'
        Set-PostgresImageSetting $null
        Switch-PostgresImage
        $postgres = $containers.postgres
        Wait-Healthy @($postgres)
        Assert-PostgresAddress $postgres
        Invoke-Docker cp (Join-Path $directory 'database.dump') "${postgres}:/tmp/vietstar-restore.dump" 2>$null | Out-Null
        try {
            Invoke-Pg $state $postgres @('pg_restore', '--no-owner', '--single-transaction', '--exit-on-error', '/tmp/vietstar-restore.dump')
        } finally { & $containerExecutable @dockerArgs exec $postgres rm -f /tmp/vietstar-restore.dump 2>$null | Out-Null }
        $after = Get-DatabaseFingerprint $state $postgres
        if ($after -cne $before) { throw 'The database on the new version differs from the one before the upgrade (fingerprint).' }
        if (-not (Test-Admin $state $image @('migrate-status'))) { throw "$image does not accept the upgraded database." }

        $phase = 'starting'
        foreach ($service in @(Get-ApplicationServices -Reverse)) { Invoke-Docker start $containers[$service] | Out-Null }
        Wait-Healthy @($containers.Values) 300
        $phase = 'done'
        Add-DemoHistory $image 'postgres-upgrade' $backup @{ postgres_from = $running; postgres_to = $helperImage }
        Write-Host "PostgreSQL $to runs $prefix with the data of $backup. The PostgreSQL $from data stays untouched in $prefix-postgres-data."
        Invoke-Smoke
    } catch {
        $failure = $_
        if ($phase -eq 'stopped') {
            foreach ($service in @(Get-ApplicationServices -Reverse)) { & $containerExecutable @dockerArgs start $containers[$service] 2>$null | Out-Null }
            Write-Warning 'The upgrade stopped before PostgreSQL changed; the application was started again.'
        } elseif ($phase -ne 'checking' -and $phase -ne 'done') {
            Write-Warning @"
The upgrade failed after PostgreSQL $to started ($phase). The application stays stopped (fail closed).
  The PostgreSQL $from data is untouched in $prefix-postgres-data; the backup is $backup.
  Return to it:  task demo:postgres-rollback -- -Instance $Instance -ConfirmUpgrade
  Or fix the cause and run the upgrade again.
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
    $upgrade = @(Get-DemoHistory | Where-Object { $_['action'] -in @('postgres-upgrade', 'postgres-rollback') }) | Select-Object -Last 1
    $previous = if ($upgrade -and $upgrade['action'] -eq 'postgres-upgrade') { $upgrade['postgres_from'] } else { $null }
    if (-not $previous) { throw 'The last PostgreSQL change of this instance is not an upgrade: there is nothing to return to.' }
    if (-not $ConfirmUpgrade) {
        throw "Returning to $previous restarts the application on the data from before the upgrade; changes made since stay on the new volume only. Repeat with -ConfirmUpgrade."
    }
    $state = Get-State
    $containers = Get-InstanceContainers
    $image = (Get-Settings).images.backend
    foreach ($service in @(Get-ApplicationServices)) { & $containerExecutable @dockerArgs stop $containers[$service] 2>$null | Out-Null }
    Set-PostgresImageSetting $previous
    Switch-PostgresImage
    Wait-Healthy @($containers.postgres)
    Assert-PostgresAddress $containers.postgres
    if (-not (Test-Admin $state $image @('migrate-status'))) { throw "$image does not accept the previous database; the application stays stopped." }
    foreach ($service in @(Get-ApplicationServices -Reverse)) { Invoke-Docker start $containers[$service] | Out-Null }
    Wait-Healthy @($containers.Values) 300
    Add-DemoHistory $image 'postgres-rollback' $null @{ postgres_from = $upgrade['postgres_to']; postgres_to = $previous }
    Write-Host "PostgreSQL $previous runs $prefix again. Deploys keep it until task demo:postgres-upgrade succeeds."
    Invoke-Smoke
}
