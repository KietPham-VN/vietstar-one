# Backup, restore and restore verification for demo.ps1, dot-sourced by it:
# the functions read the script's parameters and state ($Instance, $prefix,
# $privateDir, ...) and are not meant to be loaded on their own.

# The services that use the data, in stop order (start runs in reverse).
$applicationServices = @('caddy', 'web', 'worker', 'server', 'keycloak')

function Get-RecipientsFile {
    if ($env:VIETSTAR_BACKUP_RECIPIENTS) { return $env:VIETSTAR_BACKUP_RECIPIENTS }
    Join-Path $HOME '.config/vietstar-one/backup-recipients.txt'
}

function Get-GarageInventory($State, [string] $Container) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $State.credentials.value.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $State.credentials.value.garage_secret_key
    try {
        # Joins the namespace Garage listens in (the pod's, or a disposable
        # Garage's own), so the S3 API is on loopback and never published.
        $json = & docker @dockerArgs run --rm --network "container:$Container" --read-only --cap-drop ALL --user bun `
            --tmpfs /tmp -e BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 -e VIETSTAR_GARAGE_ACCESS_KEY -e VIETSTAR_GARAGE_SECRET_KEY -v "${scriptsDir}:/scripts:ro" `
            $bunImage bun --no-env-file /scripts/garage-inventory.ts http://127.0.0.1:3900 $State.garage.value.bucket
        if ($LASTEXITCODE -ne 0) { throw "Could not list the Garage bucket of $Container." }
        , @(($json | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate) | ForEach-Object { $_ } |
            ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    } finally {
        Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue
    }
}

function Invoke-Pg($State, [string] $Container, [string[]] $Arguments, [string] $Database = $State.postgres.value.database) {
    $env:PGPASSWORD = $State.credentials.value.postgres_password
    try {
        Invoke-Docker exec -e PGPASSWORD $Container @Arguments --no-password --host 127.0.0.1 --username $State.postgres.value.user --dbname $Database
    } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

# Writes database.dump, keycloak.dump (once Keycloak's database exists),
# garage-meta.tar, garage-data.tar and manifest.json into
# a new owner-only directory, then seals it with age when a recipient exists.
# Returns the path of the sealed file (or the plaintext directory).
function Invoke-Backup([string] $Label = 'manual') {
    Assert-Initialized
    $state = Get-State
    $containers = Get-InstanceContainers
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
    $base = Join-Path $root "backups/demo/$prefix"
    New-PrivateDirectory (Join-Path $root 'backups/demo') -AllowExisting
    New-PrivateDirectory $base -AllowExisting
    $directory = Join-Path $base "$stamp-$Label"
    if (Test-Path -LiteralPath $directory) { throw "$directory exists." }
    New-PrivateDirectory $directory -AllowExisting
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
        $temp = Invoke-Docker exec $postgres mktemp /tmp/vietstar-demo.XXXXXXXX
        try {
            Invoke-Pg $state $postgres @('pg_dump', '--format=custom', "--file=$temp") -Database $dumps[$file]
            Invoke-Docker cp "${postgres}:$temp" (Join-Path $directory $file) 2>$null | Out-Null
        } finally { Invoke-Docker exec $postgres rm -f -- $temp }
    }
    $migrations = "$(@(Invoke-Pg $state $postgres @('psql', '-X', '-A', '-t', '-c', $latestMigrationSql))[0])".Trim()

    # Garage: an online metadata snapshot plus the content-addressed blocks.
    $garage = $containers.garage
    $metaVolume, $dataVolume = "$prefix-garage-meta", "$prefix-garage-data"
    $before = Get-GarageInventory $state $containers.pod
    $existing = @(Invoke-Docker run --rm @helperArgs -v "${metaVolume}:/meta:ro" $helperImage -c 'ls -1 /meta/snapshots 2>/dev/null || true')
    Invoke-Docker exec $garage /garage meta snapshot 2>$null | Out-Null
    $snapshot = @(Invoke-Docker run --rm @helperArgs -v "${metaVolume}:/meta:ro" $helperImage -c 'ls -1 /meta/snapshots 2>/dev/null || true' |
        Where-Object { $_ -notin $existing }) | Sort-Object | Select-Object -Last 1
    if (-not $snapshot -or $snapshot -cnotmatch '^[0-9T:Z.-]+$') { throw 'Garage did not report a new metadata snapshot.' }
    $helper = "$prefix-backup-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
    $copy = @'
set -eu
mkdir -p /out/meta
for f in /meta/* ; do
  case "$(basename "$f")" in db.sqlite|db.sqlite-wal|db.sqlite-shm|snapshots) ;; *) cp -p "$f" /out/meta/ ;; esac
done
cp -p "/meta/snapshots/$SNAPSHOT/db.sqlite" /out/meta/db.sqlite
tar -C /out/meta -cf /out/meta.tar .
tar -C /data -cf /out/data.tar .
'@ -replace "`r", ''
    try {
        Invoke-Docker run --name $helper @helperArgs --label "io.vietstar-one.disposable=$helper" -e "SNAPSHOT=$snapshot" `
            -v "${metaVolume}:/meta:ro" -v "${dataVolume}:/data:ro" $helperImage -c $copy | Out-Null
        Invoke-Docker cp "${helper}:/out/meta.tar" (Join-Path $directory 'garage-meta.tar') 2>$null | Out-Null
        Invoke-Docker cp "${helper}:/out/data.tar" (Join-Path $directory 'garage-data.tar') 2>$null | Out-Null
    } finally { & docker @dockerArgs rm --force $helper 2>$null | Out-Null }
    $after = Get-GarageInventory $state $containers.pod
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
        objects = @($after | ForEach-Object { $key, $size, $hash = $_ -split '\|'; [ordered] @{ key = $key; size = [long] $size; sha256 = $hash } })
    }
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $directory 'manifest.json') -Encoding utf8NoBOM
    Protect-PrivateFile (Join-Path $directory 'manifest.json')
    $timer.Stop()
    $bytes = (Get-ChildItem -LiteralPath $directory -File | Measure-Object Length -Sum).Sum
    Write-Host "Backup: $(@($dumps.Values) -join ' and ') (migration $migrations), $($after.Count) objects, $(Format-Size $bytes), in $(Format-Duration $timer.Elapsed)."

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

function Get-ObjectLines($Manifest) { , @($Manifest.objects | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" }) }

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
        $password = New-HexSecret
        $env:POSTGRES_PASSWORD = $password
        try {
            Invoke-Docker run --detach --name $pg --label $label --network $tag --memory 384m -e POSTGRES_PASSWORD `
                --mount "type=tmpfs,destination=$(Get-PostgresDataPath $helperImage)" $helperImage | Out-Null
        } finally { Remove-Item Env:POSTGRES_PASSWORD -ErrorAction SilentlyContinue }
        $created.containers += $pg
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Seconds 1
            # TCP readiness: the image's first-start initialisation listens on the socket only.
            & docker @dockerArgs exec $pg pg_isready -U postgres -h 127.0.0.1 2>$null | Out-Null
            if ([DateTime]::UtcNow -gt $deadline) { throw 'Disposable PostgreSQL did not start.' }
        } until ($LASTEXITCODE -eq 0)
        Invoke-Docker cp (Join-Path $Directory 'database.dump') "${pg}:/tmp/database.dump" 2>$null | Out-Null
        Invoke-Docker exec $pg createdb -U postgres restored | Out-Null
        Invoke-Docker exec $pg pg_restore -U postgres --no-owner --no-acl --exit-on-error --single-transaction -d restored /tmp/database.dump | Out-Null
        $latest = "$(@(Invoke-Docker exec $pg psql -U postgres -d restored -X -A -t -c $latestMigrationSql)[0])".Trim()
        $tables = @(Invoke-Docker exec $pg psql -U postgres -d restored -X -A -t -c "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")[0]
        if ("$latest" -cne "$($Manifest.latestMigration)") { throw "Restored migration $latest differs from the manifest ($($Manifest.latestMigration))." }
        Write-Host "  PostgreSQL restored: latest migration $latest, $tables tables."
        if ($Manifest.files.Contains('keycloak.dump')) {
            Invoke-Docker cp (Join-Path $Directory 'keycloak.dump') "${pg}:/tmp/keycloak.dump" 2>$null | Out-Null
            Invoke-Docker exec $pg createdb -U postgres keycloak | Out-Null
            Invoke-Docker exec $pg pg_restore -U postgres --no-owner --no-acl --exit-on-error --single-transaction -d keycloak /tmp/keycloak.dump | Out-Null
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
        $volumes = @("$tag-meta", "$tag-data")
        foreach ($volume in $volumes) { Invoke-Docker volume create --label $label $volume | Out-Null; $created.volumes += $volume }
        $loader = "$tag-loader"
        Invoke-Docker create --name $loader @helperArgs --label $label -v "$($volumes[0]):/meta" -v "$($volumes[1]):/data" `
            $helperImage -c 'set -eu; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        $created.containers += $loader
        Invoke-Docker cp (Join-Path $Directory 'garage-meta.tar') "${loader}:/tmp/meta.tar" 2>$null | Out-Null
        Invoke-Docker cp (Join-Path $Directory 'garage-data.tar') "${loader}:/tmp/data.tar" 2>$null | Out-Null
        Invoke-Docker start --attach $loader | Out-Null
        $garage = "$tag-garage"
        $env:GARAGE_RPC_SECRET = New-HexSecret
        $env:GARAGE_ADMIN_TOKEN = New-HexSecret
        try {
            Invoke-Docker create --name $garage --label $label --network $tag --memory 192m -e GARAGE_RPC_SECRET -e GARAGE_ADMIN_TOKEN -e NO_COLOR=1 `
                -v "$($volumes[0]):/var/lib/garage/meta" -v "$($volumes[1]):/var/lib/garage/data" $garageImage /garage server --single-node | Out-Null
        } finally { Remove-Item Env:GARAGE_RPC_SECRET, Env:GARAGE_ADMIN_TOKEN -ErrorAction SilentlyContinue }
        $created.containers += $garage
        $config = Join-Path $Work "garage-$tag.toml"
        [IO.File]::WriteAllText($config, ((Get-Content -LiteralPath (Join-Path $root 'infra/config/garage/garage.toml') -Raw) -replace "`r`n", "`n"))
        Invoke-Docker cp $config "${garage}:/etc/garage.toml" 2>$null | Out-Null
        Invoke-Docker start $garage | Out-Null
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Seconds 1
            $health = & docker @dockerArgs exec $garage /garage json-api GetClusterHealth 2>$null
            $healthy = $LASTEXITCODE -eq 0 -and (($health | Out-String | ConvertFrom-Json).status -eq 'healthy')
            if (-not $healthy -and [DateTime]::UtcNow -gt $deadline) { throw 'Disposable Garage did not become healthy.' }
        } until ($healthy)
        $restored = Get-GarageInventory (Get-State) $garage
        if (((Get-ObjectLines $Manifest) -join "`n") -cne ($restored -join "`n")) { throw 'Restored Garage objects differ from the manifest.' }
        Write-Host "  Garage restored: $($restored.Count) objects downloaded; keys, sizes and SHA-256 match."
    } finally {
        if ($Keep) { Write-Host "Kept disposable resources labelled $label." }
        else {
            foreach ($name in $created.containers) { & docker @dockerArgs rm --force --volumes $name 2>$null | Out-Null }
            foreach ($name in $created.volumes) { & docker @dockerArgs volume rm $name 2>$null | Out-Null }
            foreach ($name in $created.networks) { & docker @dockerArgs network rm $name 2>$null | Out-Null }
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
    $containers = Get-InstanceContainers
    $image = (Get-Settings).images.backend
    $work = New-RestoreWork
    $phase = 'checking'
    $preRestore = $null
    $before = $null
    try {
        $directory = Open-Backup $source $work
        $manifest = Assert-BackupFiles $directory
        Assert-DemoBackup $manifest $source
        if ($manifest.instance -cne $prefix) { Write-Warning "The backup comes from $($manifest.instance); restoring into $prefix." }
        $null = New-Item -ItemType Directory -Force -Path $work
        Write-Host "Staging $source in disposable resources ..."
        Test-BackupStaged $directory $manifest $work $image

        $preRestore = Invoke-Backup -Label 'pre-restore'
        Write-Host "Verifying the pre-restore backup $preRestore ..."
        $preWork = New-RestoreWork
        try {
            $preDirectory = Open-Backup $preRestore $preWork
            $preManifest = Assert-BackupFiles $preDirectory
            $null = New-Item -ItemType Directory -Force -Path $preWork
            Test-BackupStaged $preDirectory $preManifest $preWork $null
        } finally { if (Test-Path -LiteralPath $preWork) { Remove-Item -LiteralPath $preWork -Recurse -Force } }

        $postgres = $containers.postgres
        Invoke-Docker cp (Join-Path $directory 'database.dump') "${postgres}:/tmp/vietstar-restore.dump" 2>$null | Out-Null
        $withKeycloak = $manifest.files.Contains('keycloak.dump')
        if ($withKeycloak) { Invoke-Docker cp (Join-Path $directory 'keycloak.dump') "${postgres}:/tmp/vietstar-keycloak.dump" 2>$null | Out-Null }
        $before = @{ database = Get-DatabaseFingerprint $state $postgres; objects = Get-GarageInventory $state $containers.pod }
        $phase = 'stopped'
        foreach ($service in $applicationServices) { Invoke-Docker stop $containers[$service] | Out-Null }
        Test-RestoreFault 'after-stop'
        try {
            # One transaction per database: on any error PostgreSQL keeps the previous data.
            Invoke-Pg $state $postgres @('pg_restore', '--clean', '--if-exists', '--no-owner', '--single-transaction', '--exit-on-error', '/tmp/vietstar-restore.dump')
            # Keycloak's objects stay owned by its own role.
            if ($withKeycloak) {
                $phase = 'database'
                Invoke-Pg $state $postgres @('pg_restore', '--clean', '--if-exists', '--no-owner', '--role=keycloak', '--single-transaction', '--exit-on-error', '/tmp/vietstar-keycloak.dump') -Database keycloak
            }
        } finally { & docker @dockerArgs exec $postgres rm -f /tmp/vietstar-restore.dump /tmp/vietstar-keycloak.dump 2>$null | Out-Null }
        $phase = 'database'
        Write-Host "Applying migrations with $image ..."
        if (-not (Test-Admin $state $image @('migrate'))) { throw "Migrations failed on the restored database." }
        Test-RestoreFault 'after-database'

        $phase = 'objects'
        $garage = $containers.garage
        Invoke-Docker stop $garage | Out-Null
        $loader = "$prefix-restore-loader"
        Invoke-Docker create --name $loader @helperArgs --label "io.vietstar-one.disposable=$loader" `
            -v "${prefix}-garage-meta:/meta" -v "${prefix}-garage-data:/data" $helperImage `
            -c 'set -eu; find /meta /data -mindepth 1 -delete; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        try {
            Invoke-Docker cp (Join-Path $directory 'garage-meta.tar') "${loader}:/tmp/meta.tar" 2>$null | Out-Null
            Invoke-Docker cp (Join-Path $directory 'garage-data.tar') "${loader}:/tmp/data.tar" 2>$null | Out-Null
            Invoke-Docker start --attach $loader | Out-Null
        } finally { & docker @dockerArgs rm --force $loader 2>$null | Out-Null }
        Invoke-Docker start $garage | Out-Null
        Wait-Healthy @($garage)
        Initialize-Garage $state $garage
        $restored = Get-GarageInventory $state $containers.pod
        if (((Get-ObjectLines $manifest) -join "`n") -cne ($restored -join "`n")) { throw 'Restored objects differ from the manifest.' }

        $phase = 'starting'
        foreach ($service in @($applicationServices[($applicationServices.Count - 1)..0])) { Invoke-Docker start $containers[$service] | Out-Null }
        Wait-Healthy @($containers.Values) 300
        $phase = 'done'
        Write-Host "Restored $source into ${prefix}: migration $($manifest.latestMigration) (migrated with $image), $($restored.Count) objects."
        Invoke-Smoke
    } catch {
        $failure = $_
        if ($phase -eq 'stopped') { Restore-PreviousService $state $containers $before $preRestore }
        elseif ($phase -in 'database', 'objects', 'starting') {
            Write-Warning @"
Restore failed after the database was replaced ($phase). The application stays stopped (fail closed).
  Pre-restore backup (verified): $preRestore
  Inspect:  task demo:logs -- -Instance $Instance -Service postgres
  Recover:  task demo:restore -- -Instance $Instance -Path "$preRestore" -ConfirmRestore
  Or retry this restore once the cause is fixed. Nothing is rolled back automatically.
"@
        }
        throw $failure
    } finally {
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

# After a failure before the database was replaced: restart the previous
# service only when its database and objects are proven unchanged.
function Restore-PreviousService($State, $Containers, $Before, [string] $PreRestore) {
    try {
        $database = Get-DatabaseFingerprint $State $Containers.postgres
        $objects = Get-GarageInventory $State $Containers.pod
        if ($database -cne $Before.database -or ($objects -join "`n") -cne ($Before.objects -join "`n")) { throw 'the data changed' }
        foreach ($service in @($applicationServices[($applicationServices.Count - 1)..0])) { Invoke-Docker start $Containers[$service] | Out-Null }
        Wait-Healthy @($Containers.Values) 300
        Write-Warning "Restore failed before the database was replaced. The data was verified unchanged and the previous service restarted."
    } catch {
        Write-Warning @"
Restore failed and the previous data could not be verified unchanged ($($_.Exception.Message)). The application stays stopped (fail closed).
  Pre-restore backup (verified): $PreRestore
  Recover:  task demo:restore -- -Instance $Instance -Path "$PreRestore" -ConfirmRestore
"@
    }
}
