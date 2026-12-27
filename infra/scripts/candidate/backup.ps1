# Backup and restore verification for candidate.ps1, dot-sourced by it: the
# functions use its state ($prefix, $stateBase, $secretsFile, ...) and are not
# meant to be loaded on their own.
#
# A backup holds both databases (the application's, with its Data Protection
# keys and external-identity links, and Keycloak's, with the realm, its users
# and credentials) and the Garage bucket. It is sealed with age for the
# candidate's own synthetic identity in the state directory: the owner's
# backup identity is never read or used here. Realm-as-code is in Git; the
# manifest records the template's checksum.

$backupsDir = Join-Path $stateBase 'backups'
$backupIdentity = Join-Path $stateBase 'backup-identity.txt'
$backupRecipients = Join-Path $stateBase 'backup-recipients.txt'
$issuer = "$publicUrl/auth/realms/$realm"
$backupFiles = 'application.dump', 'keycloak.dump', 'garage-meta.tar', 'garage-data.tar'

# Every link must name a Keycloak account of the realm that carries the same
# vietstar_user_id: one line per link, read from the two restored databases.
$linksSql = "select subject || '|' || user_id from identity_external_identities where issuer = :'issuer' order by 1"
$accountsSql = @'
select u.id || '|' || a.value from user_entity u join realm r on r.id = u.realm_id
join user_attribute a on a.user_id = u.id and a.name = 'vietstar_user_id' where r.name = :'realm' order by 1
'@ -replace "`r", ''

function Invoke-Crypt([string] $Operation, [hashtable] $Options) {
    & "$scriptsDir/backup-crypt.ps1" $Operation -Identity $backupIdentity -Recipients $backupRecipients @Options | Out-Host
}

# Lists the candidate bucket through the namespace of a container that reaches Garage on loopback.
function Get-Inventory([string] $Container) {
    $secrets = Read-Json $secretsFile
    Get-GarageInventory $secrets.garage_access_key $secrets.garage_secret_key 'vietstar-assets' -Container $Container
}

function Invoke-Backup {
    Initialize-State
    $secrets = Read-Json $secretsFile
    if (-not (Test-Path -LiteralPath $backupRecipients)) { Invoke-Crypt 'keygen' @{} }
    New-PrivateDirectory $backupsDir -AllowExisting
    $directory = Join-Path $backupsDir ([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ'))
    New-PrivateDirectory $directory
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Write-Host "Backing up $prefix ..."
    $postgres = "$prefix-postgres"
    $app = @{ User = 'vietstar_candidate'; Password = $secrets.postgres_password; Database = 'vietstar_candidate' }
    $before = Get-Inventory "$prefix-app"
    Save-PgDump $postgres @app -File (Join-Path $directory 'application.dump')
    Save-PgDump $postgres 'keycloak' $secrets.keycloak_db_password 'keycloak' (Join-Path $directory 'keycloak.dump')
    $snapshot = Save-GarageSnapshot "$prefix-garage" "$prefix-garage-meta" "$prefix-garage-data" "$prefix-backup-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))" `
        (Join-Path $directory 'garage-meta.tar') (Join-Path $directory 'garage-data.tar')
    $after = Get-Inventory "$prefix-app"
    if (($before -join "`n") -cne ($after -join "`n")) { throw 'Bucket objects changed during the backup; retry when uploads are idle.' }

    $migration = (Invoke-Psql $postgres @app 'select max("MigrationId") from "__EFMigrationsHistory"')[0]
    $links = Invoke-Psql $postgres @app $linksSql @{ issuer = $issuer }
    $keys = (Invoke-Psql $postgres @app 'select count(*) from identity_data_protection_keys')[0]
    $files = [ordered] @{}
    foreach ($file in $backupFiles) {
        Protect-PrivateFile (Join-Path $directory $file)
        $files[$file] = Get-FileSha256 (Join-Path $directory $file)
    }
    $manifest = [ordered] @{
        created = [DateTime]::UtcNow.ToString('o'); instance = $prefix; images = (Read-Json $imagesFile).images
        latestMigration = $migration; issuer = $issuer; realm = $realm
        realmTemplateSha256 = Get-FileSha256 (Join-Path $root 'infra/keycloak/realm/vietstar.json')
        links = $links.Count; dataProtectionKeys = [int] $keys; garageSnapshot = $snapshot; files = $files
        objects = ConvertTo-ObjectEntries $after
    }
    Write-PrivateJson (Join-Path $directory 'manifest.json') $manifest
    $bytes = (Get-ChildItem -LiteralPath $directory -File | Measure-Object Length -Sum).Sum
    Invoke-Crypt 'seal' @{ Path = $directory }
    $sealed = "$directory.tar.age"
    if (-not (Test-Path -LiteralPath $sealed)) { throw "Sealing failed; the plaintext backup stays in $directory." }
    Remove-Item -LiteralPath $directory -Recurse -Force
    Write-Host ("Backup: migration $migration, $($links.Count) identity links, $keys Data Protection keys, " +
        "$($after.Count) objects, $(Format-Size $bytes), in $(Format-Duration $timer.Elapsed). Sealed: $sealed")
    $sealed
}

# Restores a sealed backup into disposable PostgreSQL and Garage containers on
# an internal network and checks it; the candidate itself is never touched.
function Invoke-RestoreVerify {
    if (-not $Path) { throw 'Pass -Path, a sealed candidate backup (.tar.age).' }
    $source = Resolve-UserPath $Path
    $work = Join-Path $stateBase "restore-$([Guid]::NewGuid().ToString('N'))"
    $tag = "$prefix-restore-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
    $label = "io.vietstar-one.disposable=$tag"
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        Invoke-Crypt 'open' @{ Path = $source; Destination = $work }
        $manifest = Read-Json (Join-Path $work 'manifest.json')
        if ($manifest.instance -cne $prefix) { throw "$source is not a candidate backup." }
        foreach ($file in $backupFiles) {
            if ((Get-FileSha256 (Join-Path $work $file)) -cne $manifest.files[$file]) { throw "$file does not match the manifest checksum." }
        }
        Write-Host "Verifying $source in disposable resources ..."
        Invoke-Docker network create --internal --label $label $tag | Out-Null

        $pg = "$tag-postgres"
        $image = if ($PostgresImage) { $PostgresImage } else { $helperImage }
        $password = Start-DisposablePostgres $pg $label $tag $image '512m'
        $restored = @{ User = 'postgres'; Password = $password }
        Write-Host "  PostgreSQL $((Invoke-Psql $pg @restored -Database postgres 'show server_version')[0]) ($image)."
        foreach ($database in 'application', 'keycloak') { Restore-DisposableDatabase $pg (Join-Path $work "$database.dump") $database }
        $migration = (Invoke-Psql $pg @restored -Database application 'select max("MigrationId") from "__EFMigrationsHistory"')[0]
        if ($migration -cne $manifest.latestMigration) { throw "Restored migration $migration differs from the manifest ($($manifest.latestMigration))." }
        $keys = [int] (Invoke-Psql $pg @restored -Database application 'select count(*) from identity_data_protection_keys')[0]
        if ($keys -ne $manifest.dataProtectionKeys -or $keys -lt 1) { throw "Restored Data Protection keys ($keys) differ from the manifest ($($manifest.dataProtectionKeys))." }
        Write-Host "  Application database: migration $migration, $keys Data Protection keys."

        $links = Invoke-Psql $pg @restored -Database application $linksSql @{ issuer = $manifest.issuer }
        $accounts = Invoke-Psql $pg @restored -Database keycloak $accountsSql @{ realm = $manifest.realm }
        $enabled = (Invoke-Psql $pg @restored -Database keycloak "select enabled from realm where name = :'realm'" @{ realm = $manifest.realm })[0]
        if ($enabled -cne 't') { throw "The restored Keycloak database has no enabled realm $($manifest.realm)." }
        $missing = @($links | Where-Object { $_ -cnotin $accounts })
        if ($links.Count -ne $manifest.links -or $missing.Count -gt 0) {
            throw "Identity links do not match Keycloak after restore: $($links.Count) links (manifest $($manifest.links)), $($missing.Count) without a matching account."
        }
        Write-Host "  Keycloak database: realm $($manifest.realm) enabled, $($accounts.Count) linked accounts; all $($links.Count) identity links match (subject and vietstar_user_id)."

        Test-RestoredSchema $tag $pg $password $work
        Test-RestoredKeycloak $tag $label $pg $password $work $manifest.issuer

        $garage = "$tag-garage"
        Start-DisposableGarage $tag $garage $label (Join-Path $work 'garage-meta.tar') (Join-Path $work 'garage-data.tar') @('--network', $tag)
        $expected = Get-ObjectLines $manifest
        $objects = Get-Inventory $garage
        if (($expected -join "`n") -cne ($objects -join "`n")) { throw 'Restored Garage objects differ from the manifest.' }
        Write-Host "  Garage: $($objects.Count) objects downloaded; keys, sizes and SHA-256 match."
        Write-Host "Restore verified in $(Format-Duration $timer.Elapsed). The candidate was not modified."
    } finally {
        $containers = @(& $containerExecutable @dockerArgs ps -aq --filter "label=$label")
        if ($containers) { & $containerExecutable @dockerArgs rm --force --volumes @containers 2>$null | Out-Null }
        $volumes = @(& $containerExecutable @dockerArgs volume ls -q --filter "label=$label")
        if ($volumes) { & $containerExecutable @dockerArgs volume rm --force @volumes 2>$null | Out-Null }
        $networks = @(& $containerExecutable @dockerArgs network ls -q --filter "label=$label")
        if ($networks) { & $containerExecutable @dockerArgs network rm @networks 2>$null | Out-Null }
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

# The candidate's backend image must recognise the restored schema: every
# applied migration is one it knows, with nothing pending.
function Test-RestoredSchema([string] $Network, [string] $Postgres, [string] $Password, [string] $Work) {
    $secrets = Join-Path $Work 'admin-secrets'
    Write-MountedSecretFiles $secrets @{ admin = [ordered] @{
            database_url = New-PostgresUrl 'postgres' $Password $Postgres 'application'
            keycloak_provisioner_secret = New-HexSecret
        } } | Out-Null
    $output = Invoke-Admin @('migrate-status') -Network $Network -SecretsDirectory (Join-Path $secrets 'admin') -PassThru
    # Invoke-Admin already failed on an incompatible schema (unknown or changed migrations).
    if (($output -join "`n") -cnotmatch 'pending \[\],') { throw 'The candidate backend reports pending or unknown migrations on the restored database.' }
    Write-Host '  Schema: the candidate backend recognises every migration, none pending.'
}

# Starts the candidate's Keycloak image on the restored database (internal network, nothing published) and checks
# that the realm serves its OpenID configuration with the backed-up issuer. The database password reaches Keycloak
# through its documented --config-file, as in the candidate.
function Test-RestoredKeycloak([string] $Network, [string] $Label, [string] $Postgres, [string] $Password, [string] $Work, [string] $Issuer) {
    $images = Read-Json $imagesFile
    $secrets = Join-Path $Work 'keycloak-secrets'
    Write-MountedSecretFiles $secrets @{ keycloak = [ordered] @{ 'keycloak.conf' = "db-password=$Password`n" } } | Out-Null
    $kc = "$Network-keycloak"
    $public = $Issuer.Substring(0, $Issuer.IndexOf('/realms/'))
    Invoke-Docker run --detach --name $kc --label $Label --network $Network --memory 1g `
        -v "$(Join-Path $secrets 'keycloak'):/run/secrets:ro" `
        -e "KC_HOSTNAME=$public" -e 'KC_HTTP_ENABLED=true' -e "KC_DB_URL=jdbc:postgresql://${Postgres}:5432/keycloak" `
        -e 'KC_DB_USERNAME=postgres' -e 'KC_DB_POOL_MAX_SIZE=4' `
        $images.images.keycloak --config-file=/run/secrets/keycloak.conf start --optimized | Out-Null
    $probe = "exec 3<>/dev/tcp/127.0.0.1/9000 && printf 'GET /auth/health/ready HTTP/1.0\r\n\r\n' >&3 && grep -q '`"UP`"' <&3"
    try {
        Wait-Until { & $containerExecutable @dockerArgs exec $kc bash -c $probe 2>$null | Out-Null; $LASTEXITCODE -eq 0 } 'Keycloak on the restored database' 180
    } catch {
        & $containerExecutable @dockerArgs logs --tail 20 $kc 2>&1 | ForEach-Object { Write-Host "    $_" }
        throw
    }
    $realm = $Issuer.Substring($Issuer.IndexOf('/realms/'))
    # Ready reports UP before Keycloak's own bootstrap ends (503 "Bootstrap in progress"): ask again for up to 2 minutes.
    $realmProbe = "let r; for (let i = 0; i < 120; i++) { r = await fetch(process.env.URL); if (r.status !== 503) break; " +
        "await Bun.sleep(1000) } console.log(r.status + ' ' + (r.ok ? (await r.json()).issuer : (await r.text()).slice(0, 300)))"
    $answer = "$(Invoke-Docker run --rm --label $Label --network $Network -e "URL=http://${kc}:8080/auth$realm/.well-known/openid-configuration" `
        (Resolve-ContainerImage $pinnedImages.bun) bun -e $realmProbe)".Trim()
    if ($answer -cne "200 $Issuer") { throw "Keycloak on the restored database answered '$answer' for the realm, not 200 $Issuer." }
    Write-Host "  Keycloak: $($images.images.keycloak) started on the restored database and serves the realm (issuer $Issuer)."
}
