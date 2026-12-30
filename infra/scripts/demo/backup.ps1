# Backup, restore and restore verification for demo.ps1, dot-sourced by it:
# the functions read the script's parameters and state ($Instance, $prefix,
# $privateDir, ...) and are not meant to be loaded on their own.

# The services that use the data, in stop order, are Get-ApplicationServices (demo/slots.ps1).

function Get-RecipientsFile {
    if ($env:VIETSTAR_BACKUP_RECIPIENTS) { return $env:VIETSTAR_BACKUP_RECIPIENTS }
    Join-Path $HOME '.config/vietstar-one/backup-recipients.txt'
}

# Lists the instance bucket through the namespace of $Container (the pod's,
# or a disposable Garage's own), so the S3 API stays on loopback.
function Get-InstanceInventory($State, [string] $Container) {
    Get-GarageInventory $State.credentials.value.garage_access_key $State.credentials.value.garage_secret_key $State.garage.value.bucket -Container $Container
}

# A PostgreSQL client tool as the instance's application role; $Arguments
# start with the tool (psql, pg_dump, pg_restore).
function Invoke-Pg($State, [string] $Container, [string[]] $Arguments, [string] $Database = $State.postgres.value.database) {
    Invoke-PgTool $Container $State.postgres.value.user $State.credentials.value.postgres_password $Database $Arguments[0] @($Arguments | Select-Object -Skip 1)
}

# Takes a backup and records how it ended where the monitoring stack reads it
# (metrics/backup.prom in the instance's state directory). Returns its path.
function Invoke-Backup([string] $Label = 'manual') {
    Assert-Initialized
    $metrics = Join-Path $privateDir 'metrics'
    try { $backup = New-InstanceBackup $Label } catch { Save-BackupResult $metrics; throw }
    Save-BackupResult $metrics -Succeeded
    $backup
}

# Writes database.dump, keycloak.dump (once Keycloak's database exists),
# garage-meta.tar, garage-data.tar and manifest.json into
# a new owner-only directory, then seals it with age when a recipient exists.
# Returns the path of the sealed file (or the plaintext directory).
function New-InstanceBackup([string] $Label) {
    $state = Get-State
    # Also behind an up that stopped with application containers missing: what holds the data has to exist, nothing else.
    $containers = Get-InstanceContainers @(Get-AbsentServices | Where-Object { $_ -cnotin 'pod', 'postgres', 'garage' })
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
    $base = Join-Path $root "backups/demo/$prefix"
    New-PrivateDirectory (Join-Path $root 'backups/demo') -AllowExisting
    New-PrivateDirectory $base -AllowExisting
    $directory = Join-Path $base "$stamp-$Label"
    if (Test-Path -LiteralPath $directory) { throw "$directory exists." }
    New-PrivateDirectory $directory -AllowExisting
    $script:backupDirectory = $directory
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Write-Host "Backing up $prefix to $directory ..."

    # PostgreSQL: a consistent online dump of each database. Accounts and
    # their identity links span both, so they are dumped one right after the
    # other; restore-verify checks that the links still match.
    $postgres = $containers.postgres
    $dumps = [ordered] @{ 'database.dump' = $state.postgres.value.database }
    $keycloak = @(Invoke-Pg $state $postgres @('psql', '-X', '-A', '-t', '-c', "select 1 from pg_database where datname = 'keycloak'"))[0]
    if ("$keycloak".Trim() -eq '1') { $dumps['keycloak.dump'] = 'keycloak' }
    foreach ($file in $dumps.Keys) {
        Save-PgDump $postgres $state.postgres.value.user $state.credentials.value.postgres_password $dumps[$file] (Join-Path $directory $file)
    }
    $migrations = "$(@(Invoke-Pg $state $postgres @('psql', '-X', '-A', '-t', '-c', $latestMigrationSql))[0])".Trim()

    # Garage: an online metadata snapshot plus the content-addressed blocks.
    $before = Get-InstanceInventory $state $containers.pod
    $snapshot = Save-GarageSnapshot $containers.garage "$prefix-garage-meta" "$prefix-garage-data" "$prefix-backup-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))" `
        (Join-Path $directory 'garage-meta.tar') (Join-Path $directory 'garage-data.tar')
    $after = Get-InstanceInventory $state $containers.pod
    if (($before -join "`n") -cne ($after -join "`n")) { throw 'Bucket objects changed during the backup; retry when uploads are idle.' }

    $files = [ordered] @{}
    foreach ($file in @($dumps.Keys) + @('garage-meta.tar', 'garage-data.tar')) {
        Protect-PrivateFile (Join-Path $directory $file)
        $files[$file] = Get-FileSha256 (Join-Path $directory $file)
    }
    $manifest = [ordered] @{
        created = [DateTime]::UtcNow.ToString('o'); instance = $prefix; label = $Label
        release = (Get-Settings)['release']; images = (Get-Settings)['images']; latestMigration = $migrations; garageImage = $garageImage
        garageSnapshot = $snapshot; bucket = $state.garage.value.bucket; files = $files
        objects = ConvertTo-ObjectEntries $after
    }
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $directory 'manifest.json') -Encoding utf8NoBOM
    Protect-PrivateFile (Join-Path $directory 'manifest.json')
    $timer.Stop()
    $bytes = (Get-ChildItem -LiteralPath $directory -File | Measure-Object Length -Sum).Sum
    Write-Host "Backup: $(@($dumps.Values) -join ' and ') (migration $migrations), $($after.Count) objects, $(Format-Size $bytes), in $(Format-Duration $timer.Elapsed)."

    Protect-BackupDirectory $directory
}

# Seals a directory of this run with age when a recipient exists; returns where its content is now.
function Protect-BackupDirectory([string] $Directory) {
    if (Test-Path -LiteralPath (Get-RecipientsFile)) {
        & "$scriptsDir/backup-crypt.ps1" seal -Path $directory | Out-Host
        $sealed = "$directory.tar.age"
        if (-not (Test-Path -LiteralPath $sealed)) { throw 'Sealing failed; the plaintext backup is kept.' }
        # The plaintext copy was created by this run only; the sealed archive replaces it.
        Remove-Item -LiteralPath $directory -Recurse -Force
        Write-Host "Sealed with age: $sealed (plaintext working copy removed)."
        return $sealed
    }
    Write-Warning "No age recipient ($(Get-RecipientsFile)); the backup stays in plaintext. Run task backup:keygen once."
    $directory
}

# Opens a backup (sealed or plain) into a new owner-only working directory.
function Open-Backup([string] $Source, [string] $Work) {
    if ($Source.EndsWith('.age')) {
        # backup-crypt seals a directory's contents, so they open into $Work itself.
        & "$scriptsDir/backup-crypt.ps1" open -Path $Source -Destination $Work | Out-Host
        if (-not (Test-Path -LiteralPath (Join-Path $Work 'manifest.json'))) { throw "$Source is not a DEMO backup." }
        return $Work
    }
    if (-not (Test-Path -LiteralPath (Join-Path $Source 'manifest.json'))) { throw "$Source is not a DEMO backup." }
    $Source
}

function Assert-BackupFiles([string] $Directory) {
    $manifest = Read-Json (Join-Path $Directory 'manifest.json')
    foreach ($file in $manifest.files.Keys) {
        if ((Get-FileSha256 (Join-Path $Directory $file)) -cne $manifest.files[$file]) { throw "$file does not match the manifest checksum." }
    }
    $manifest
}

# The latest applied migration: EF Core's history, or SQLx's in a database
# from before the cutover. query_to_xml reads a table only when it exists.
$latestMigrationExpression = @'
coalesce(
  case when to_regclass('public."__EFMigrationsHistory"') is not null then
    (xpath('/row/m/text()', query_to_xml('select max("MigrationId") as m from "__EFMigrationsHistory"', false, true, '')))[1]::text end,
  case when to_regclass('public._sqlx_migrations') is not null then
    (xpath('/row/m/text()', query_to_xml('select max(version) as m from _sqlx_migrations', false, true, '')))[1]::text end,
  'none')
'@ -replace "`r", ''
$latestMigrationSql = "select $latestMigrationExpression"

# A fingerprint of the database contents: the latest migration plus the row
# count of every table. Used to prove that a failed restore left the data as
# it was before the service is restarted.
$fingerprintSql = @'
select (LATEST_MIGRATION) || ':' || coalesce(md5(string_agg(
  format('%I.%I=%s', table_schema, table_name,
    (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text),
  ',' order by table_schema, table_name)), 'empty')
from information_schema.tables
where table_schema not in ('pg_catalog', 'information_schema') and table_type = 'BASE TABLE'
'@ -replace "`r", '' -creplace 'LATEST_MIGRATION', $latestMigrationExpression

function Get-DatabaseFingerprint($State, [string] $Container) {
    "$(@(Invoke-Pg $State $Container @('psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', $fingerprintSql))[0])".Trim()
}

# DEMO backups name the instance they came from. Development backups (local.ps1)
# have another format and never restore into a DEMO instance, nor the reverse.
function Assert-DemoBackup($Manifest, [string] $Source) {
    foreach ($field in 'instance', 'latestMigration', 'files', 'objects', 'bucket') {
        if (-not $Manifest.Contains($field)) { throw "$Source is not a complete DEMO backup (manifest has no $field)." }
    }
    if ($Manifest.instance -cnotmatch '^vietstar-one-demo(-[a-z0-9]{1,16})?$') { throw "$Source comes from $($Manifest.instance), not a DEMO instance; refusing." }
    foreach ($file in 'database.dump', 'garage-meta.tar', 'garage-data.tar') {
        if (-not $Manifest.files.Contains($file)) { throw "$Source has no $file." }
    }
}

# Restores a backup into disposable PostgreSQL and Garage containers on an
# internal network and compares them with the manifest. With -CompatibleImage
# it also proves that release can run on the restored schema: every applied
# migration is one it knows, with the same checksum, and its pending
# migrations apply. Touches no instance.
function Test-BackupStaged([string] $Directory, $Manifest, [string] $Work, [string] $CompatibleImage) {
    $tag = "vietstar-restore-demo-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))-$([Guid]::NewGuid().ToString('N').Substring(0, 6))"
    $label = "io.vietstar-one.disposable=$tag"
    $created = @{ containers = @(); volumes = @(); networks = @() }
    try {
        Invoke-Docker network create --internal --label $label $tag | Out-Null; $created.networks += $tag

        # PostgreSQL
        $pg = "$tag-postgres"
        $created.containers += $pg
        $password = Start-DisposablePostgres $pg $label $tag $helperImage '384m'
        Restore-DisposableDatabase $pg (Join-Path $Directory 'database.dump') restored
        $latest = "$(@(Invoke-Docker exec $pg psql -U postgres -d restored -X -A -t -c $latestMigrationSql)[0])".Trim()
        $tables = @(Invoke-Docker exec $pg psql -U postgres -d restored -X -A -t -c "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")[0]
        if ("$latest" -cne "$($Manifest.latestMigration)") { throw "Restored migration $latest differs from the manifest ($($Manifest.latestMigration))." }
        Write-Host "  PostgreSQL restored: latest migration $latest, $tables tables."
        if ($Manifest.files.Contains('keycloak.dump')) {
            Restore-DisposableDatabase $pg (Join-Path $Directory 'keycloak.dump') keycloak
            $realms = "$(@(Invoke-Docker exec $pg psql -U postgres -d keycloak -X -A -t -c 'select count(*) from realm')[0])".Trim()
            Write-Host "  Keycloak database restored: $realms realms."
        }
        if ($CompatibleImage) {
            $url = "postgresql://postgres:${password}@${pg}:5432/restored"
            Invoke-Admin $null $CompatibleImage @('migrate-status') -Network $tag -DatabaseUrl $url
            if ($script:adminExit -ne 0) {
                throw "Incompatible backup: $CompatibleImage does not recognise its migrations (the backup is newer than the release, or a migration changed). Deploy a release that knows them first."
            }
            Invoke-Admin $null $CompatibleImage @('migrate') -Network $tag -DatabaseUrl $url
            if ($script:adminExit -ne 0) { throw "Incompatible backup: $CompatibleImage could not migrate the restored schema." }
            Write-Host "  Schema compatible with ${CompatibleImage}: migration checksums match and pending migrations apply."
        }

        # Garage
        $garage = "$tag-garage"
        $created.volumes += @("$tag-meta", "$tag-data")
        $created.containers += @("$tag-loader", $garage)
        Start-DisposableGarage $tag $garage $label (Join-Path $Directory 'garage-meta.tar') (Join-Path $Directory 'garage-data.tar') @('--network', $tag)
        $restored = Get-InstanceInventory (Get-State) $garage
        if (((Get-ObjectLines $Manifest) -join "`n") -cne ($restored -join "`n")) { throw 'Restored Garage objects differ from the manifest.' }
        Write-Host "  Garage restored: $($restored.Count) objects downloaded; keys, sizes and SHA-256 match."
    } finally {
        if ($Keep) { Write-Host "Kept disposable resources labelled $label." }
        else {
            foreach ($name in $created.containers) { & $containerExecutable @dockerArgs rm --force --volumes $name 2>$null | Out-Null }
            foreach ($name in $created.volumes) { & $containerExecutable @dockerArgs volume rm $name 2>$null | Out-Null }
            foreach ($name in $created.networks) { & $containerExecutable @dockerArgs network rm $name 2>$null | Out-Null }
        }
    }
}

# Fault injection for the restore failure paths, honoured by verification
# instances only (VIETSTAR_DEMO_RESTORE_FAULT=after-stop|after-database).
function Test-RestoreFault([string] $At) {
    if ($purpose -eq 'verify' -and $env:VIETSTAR_DEMO_RESTORE_FAULT -ceq $At) { throw "Injected restore fault at $At (verification instance)." }
}

function New-RestoreWork { Join-Path ([IO.Path]::GetTempPath()) "vietstar-demo-restore-$([Guid]::NewGuid().ToString('N'))" }

function Invoke-RestoreVerify {
    Assert-Initialized
    $source = Resolve-UserPath $Path
    $work = New-RestoreWork
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        $directory = Open-Backup $source $work
        $manifest = Assert-BackupFiles $directory
        Assert-DemoBackup $manifest $source
        $null = New-Item -ItemType Directory -Force -Path $work
        $image = if ($Image) { (Get-Image $Image).backend } else { (Get-Settings).images.backend }
        Write-Host "Verifying $source in disposable resources (compatibility with $image) ..."
        Test-BackupStaged $directory $manifest $work $image
        Write-Host "Restore verified in $(Format-Duration $timer.Elapsed). No instance was modified."
    } finally {
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

# Replaces an instance's database and objects with a backup. Owner decision:
# requires -ConfirmRestore. Before anything stops, the backup is staged in
# disposable resources (integrity, migration checksums, compatibility with
# the deployed release) and a pre-restore backup is taken and verified the
# same way. A failure before the database is replaced restarts the previous
# service once its data is proven unchanged; any later failure leaves the
# application stopped (fail closed) with recovery instructions. Database
# rollbacks are never automatic.
function Invoke-Restore {
    if (-not $ConfirmRestore) { throw "Restoring replaces all data of '$Instance'. Repeat with -ConfirmRestore (the backup is verified and a pre-restore backup is taken first)." }
    Assert-Initialized
    $source = Resolve-UserPath $Path
    $state = Get-State
    Assert-PostgresContainer
    $containers = Get-InstanceContainers
    $image = (Get-Settings).images.backend
    $work = New-RestoreWork
    $phase = 'checking'
    $preRestore = $null
    $before = $null
    $earlier = Get-ClosedState
    try {
        $directory = Open-Backup $source $work
        $manifest = Assert-BackupFiles $directory
        Assert-DemoBackup $manifest $source
        if ($manifest.instance -cne $prefix) { Write-Warning "The backup comes from $($manifest.instance); restoring into $prefix." }
        $null = New-Item -ItemType Directory -Force -Path $work
        Write-Host "Staging $source in disposable resources ..."
        Test-BackupStaged $directory $manifest $work $image

        $preRestore = New-PreRestoreBackup $earlier

        $postgres = $containers.postgres
        Invoke-Docker cp (Join-Path $directory 'database.dump') "${postgres}:/tmp/vietstar-restore.dump" 2>$null | Out-Null
        $withKeycloak = $manifest.files.Contains('keycloak.dump')
        if ($withKeycloak) { Invoke-Docker cp (Join-Path $directory 'keycloak.dump') "${postgres}:/tmp/vietstar-keycloak.dump" 2>$null | Out-Null }
        # What Restore-PreviousService proves the data against; half-changed data is not opened again, and may not be readable.
        if (-not $earlier -or -not $earlier.changed) { $before = @{ database = Get-DatabaseFingerprint $state $postgres; objects = Get-InstanceInventory $state $containers.pod } }
        Set-ClosedState 'restore' @{ backup = $preRestore }
        $phase = 'stopped'
        foreach ($service in @(Get-ApplicationServices)) { Invoke-Docker stop $containers[$service] | Out-Null }
        Test-RestoreFault 'after-stop'
        Set-ClosedState 'restore' @{ backup = $preRestore } -Changed
        try {
            # One transaction per database: on any error PostgreSQL keeps the previous data.
            Invoke-Pg $state $postgres @('pg_restore', '--clean', '--if-exists', '--no-owner', '--single-transaction', '--exit-on-error', '/tmp/vietstar-restore.dump')
            # Keycloak's objects stay owned by its own role.
            if ($withKeycloak) {
                $phase = 'database'
                Invoke-Pg $state $postgres @('pg_restore', '--clean', '--if-exists', '--no-owner', '--role=keycloak', '--single-transaction', '--exit-on-error', '/tmp/vietstar-keycloak.dump') -Database keycloak
            }
        } finally { & $containerExecutable @dockerArgs exec $postgres rm -f /tmp/vietstar-restore.dump /tmp/vietstar-keycloak.dump 2>$null | Out-Null }
        $phase = 'database'
        Write-Host "Applying migrations with $image ..."
        if (-not (Test-Admin $state $image @('migrate'))) { throw "Migrations failed on the restored database." }
        Test-RestoreFault 'after-database'

        $phase = 'objects'
        $garage = $containers.garage
        Invoke-Docker stop $garage | Out-Null
        $loader = "$prefix-restore-loader"
        # One that a cut-off restore left would keep the name.
        & $containerExecutable @dockerArgs rm --force $loader 2>$null | Out-Null
        Invoke-Docker create --name $loader @helperArgs --label "io.vietstar-one.disposable=$loader" `
            -v "${prefix}-garage-meta:/meta" -v "${prefix}-garage-data:/data" (Resolve-ContainerImage $helperImage) `
            -c 'set -eu; find /meta /data -mindepth 1 -delete; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        try {
            Invoke-Docker cp (Join-Path $directory 'garage-meta.tar') "${loader}:/tmp/meta.tar" 2>$null | Out-Null
            Invoke-Docker cp (Join-Path $directory 'garage-data.tar') "${loader}:/tmp/data.tar" 2>$null | Out-Null
            Invoke-Docker start --attach $loader | Out-Null
        } finally { & $containerExecutable @dockerArgs rm --force $loader 2>$null | Out-Null }
        Invoke-Docker start $garage | Out-Null
        Wait-Healthy @($garage)
        Initialize-Garage $state $garage
        $restored = Get-InstanceInventory $state $containers.pod
        if (((Get-ObjectLines $manifest) -join "`n") -cne ($restored -join "`n")) { throw 'Restored objects differ from the manifest.' }

        Set-ClosedState 'restore' @{ backup = $preRestore } -Proven
        $phase = 'starting'
        Start-Application $containers
        $phase = 'done'
        Clear-ClosedState
        Write-Host "Restored $source into ${prefix}: migration $($manifest.latestMigration) (migrated with $image), $($restored.Count) objects."
        Invoke-Smoke
    } catch {
        $failure = $_
        if ($phase -eq 'stopped') {
            try { Restore-PreviousService $state $containers $before $preRestore $earlier }
            catch { Write-Warning "Restore failed before the database was replaced, and what follows such a failure failed too ($_). The application stays stopped. Next: $(Get-ClosedRecovery (Get-ClosedState))" }
        }
        elseif ($phase -in 'database', 'objects', 'starting') {
            Write-Warning @"
Restore failed after the database was replaced ($phase). The application stays stopped (fail closed).
  Pre-restore backup (verified): $preRestore
  Inspect:  task demo:logs -- -Instance $Instance -Service postgres
  Recover:  $(Get-ClosedRecovery (Get-ClosedState))
  Or retry this restore once the cause is fixed. Nothing is rolled back automatically.
"@
        }
        throw $failure
    } finally {
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

# The backup to return to: one taken and verified now. Without one nothing is replaced, except data that is recorded
# as half changed when the backup of the last whole data is still there. Such data may not be readable any more (a
# restore cut off while it wrote the objects), and refusing would leave no way to repair it.
function New-PreRestoreBackup($Earlier) {
    $script:backupDirectory, $taken = $null, $null
    try {
        $taken = Invoke-Backup -Label 'pre-restore'
        Write-Host "Verifying the pre-restore backup $taken ..."
        $work = New-RestoreWork
        try {
            $directory = Open-Backup $taken $work
            $manifest = Assert-BackupFiles $directory
            $null = New-Item -ItemType Directory -Force -Path $work
            Test-BackupStaged $directory $manifest $work $null
        } finally { if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force } }
        $taken
    } catch {
        $failure = $_
        if (-not $Earlier -or -not $Earlier.changed -or -not $Earlier['backup']) { throw }
        $whole = $Earlier['backup']
        if (-not (Test-Path -LiteralPath $whole)) { throw "The half-changed data could not be backed up ($failure), and the backup of the last whole data is not at $whole. Nothing was changed. Put it back there, then repeat." }
        $kept = if ($taken) { "$taken, which did not pass its verification" }
        elseif ($backupDirectory -and @(Get-ChildItem -LiteralPath $backupDirectory -File -ErrorAction Ignore).Count) {
            try { $place = Protect-BackupDirectory $backupDirectory } catch { $place = "$backupDirectory (not sealed: $_)" }
            "what was read before that, in $place; it is not a complete backup, and demo:restore does not take it"
        } else { 'nothing' }
        Write-Warning "The half-changed data could not be backed up ($failure). The restore goes on and replaces it. Not saved: every object and database that is not in the part kept. Kept: $kept. The last whole data is in $whole."
        $whole
    }
}

# After a failure before the database was replaced: restart the previous
# service only when its database and objects are proven unchanged, and not on
# data that an operation before this one ($Earlier) had left half changed.
function Restore-PreviousService($State, $Containers, $Before, [string] $PreRestore, $Earlier) {
    if ($Earlier -and $Earlier.changed) {
        Write-PrivateJson $closedFile $Earlier
        Write-Warning "Restore failed before the database was replaced. The application stays stopped, as it was before: $(Get-ClosedReason $Earlier) Recover: $(Get-ClosedRecovery $Earlier)"
        return
    }
    try {
        $database = Get-DatabaseFingerprint $State $Containers.postgres
        $objects = Get-InstanceInventory $State $Containers.pod
        if ($database -cne $Before.database -or ($objects -join "`n") -cne ($Before.objects -join "`n")) { throw 'the data changed' }
    } catch {
        Set-ClosedState 'restore' @{ backup = $PreRestore } -Changed
        Write-Warning @"
Restore failed and the previous data could not be verified unchanged ($($_.Exception.Message)). The application stays stopped (fail closed).
  Pre-restore backup (verified): $PreRestore
  Recover:  $(Get-ClosedRecovery (Get-ClosedState))
"@
        return
    }
    # Proven: from here on a start is enough, also when a service is slow now.
    Set-ClosedState 'restore' @{ backup = $PreRestore } -Proven
    try {
        Start-Application $Containers
        Clear-ClosedState
        Write-Warning "Restore failed before the database was replaced. The data was verified unchanged and the previous service restarted."
    } catch { Write-Warning "Restore failed before the database was replaced. The data was verified unchanged, but the previous service did not become ready ($_). Next: $(Get-ClosedRecovery (Get-ClosedState))" }
}
