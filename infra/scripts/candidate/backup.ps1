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

$pinnedImages = Read-Json (Join-Path $root 'infra/config/images.json')
$helperImage = $pinnedImages.postgres
$helperArgs = @('--network', 'none', '--mount', 'type=tmpfs,destination=/var/lib/postgresql/data', '--entrypoint', 'sh')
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

function Invoke-Psql([string] $Container, [string] $User, [string] $Password, [string] $Database, [string] $Sql, [hashtable] $Variables = @{}) {
    $env:PGPASSWORD = $Password
    try {
        $options = @('-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1')
        foreach ($name in $Variables.Keys) { $options += @('-v', "$name=$($Variables[$name])") }
        # psql expands :'name' only in statements read from standard input, never in -c.
        $rows = @($Sql | & docker @dockerArgs exec -i -e PGPASSWORD $Container psql @options --no-password --host 127.0.0.1 --username $User --dbname $Database)
        if ($LASTEXITCODE -ne 0) { throw "psql on $Database failed (exit $LASTEXITCODE)." }
        , $rows
    } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

function Get-Inventory([string] $Container) {
    $secrets = Read-Json $secretsFile
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $secrets.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $secrets.garage_secret_key
    try {
        # Joins the namespace Garage listens in, so S3 stays on loopback and is never published.
        $json = & docker @dockerArgs run --rm --network "container:$Container" --read-only --cap-drop ALL --user bun `
            --tmpfs /tmp -e BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 -e VIETSTAR_GARAGE_ACCESS_KEY -e VIETSTAR_GARAGE_SECRET_KEY `
            -v "$(Join-Path $root 'infra/scripts'):/scripts:ro" $pinnedImages.bun bun --no-env-file /scripts/garage-inventory.ts http://127.0.0.1:3900 vietstar-assets
        if ($LASTEXITCODE -ne 0) { throw "Could not list the Garage bucket through $Container." }
        , @(($json | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate) | ForEach-Object { $_ } |
            ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    } finally { Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue }
}

function Save-Dump([string] $User, [string] $Password, [string] $Database, [string] $File) {
    $postgres = "$prefix-postgres"
    $temp = (Invoke-Docker exec $postgres mktemp /tmp/vietstar-candidate.XXXXXXXX).Trim()
    $env:PGPASSWORD = $Password
    try {
        Invoke-Docker exec -e PGPASSWORD $postgres pg_dump --format=custom "--file=$temp" --no-password --host 127.0.0.1 --username $User --dbname $Database | Out-Null
        Invoke-Docker cp "${postgres}:$temp" $File 2>$null | Out-Null
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
        & docker @dockerArgs exec $postgres rm -f -- $temp 2>$null | Out-Null
    }
}

function Save-Garage([string] $Directory) {
    $metaVolume, $dataVolume = "$prefix-garage-meta", "$prefix-garage-data"
    $list = 'ls -1 /meta/snapshots 2>/dev/null || true'
    $existing = @(Invoke-Docker run --rm @helperArgs -v "${metaVolume}:/meta:ro" $helperImage -c $list)
    Invoke-Docker exec "$prefix-garage" /garage meta snapshot 2>$null | Out-Null
    $snapshot = @(Invoke-Docker run --rm @helperArgs -v "${metaVolume}:/meta:ro" $helperImage -c $list |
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
        Invoke-Docker cp "${helper}:/out/meta.tar" (Join-Path $Directory 'garage-meta.tar') 2>$null | Out-Null
        Invoke-Docker cp "${helper}:/out/data.tar" (Join-Path $Directory 'garage-data.tar') 2>$null | Out-Null
    } finally { & docker @dockerArgs rm --force $helper 2>$null | Out-Null }
    $snapshot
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
    Save-Dump @app -File (Join-Path $directory 'application.dump')
    Save-Dump 'keycloak' $secrets.keycloak_db_password 'keycloak' (Join-Path $directory 'keycloak.dump')
    $snapshot = Save-Garage $directory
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
        objects = @($after | ForEach-Object { $key, $size, $hash = $_ -split '\|'; [ordered] @{ key = $key; size = [long] $size; sha256 = $hash } })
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

function Wait-Until([scriptblock] $Ready, [string] $What, [int] $Seconds = 60) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while (-not (& $Ready)) {
        if ([DateTime]::UtcNow -gt $deadline) { throw "$What did not become ready." }
        Start-Sleep -Seconds 1
    }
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

        $pg, $password = "$tag-postgres", (New-HexSecret)
        $image = if ($PostgresImage) { $PostgresImage } else { $helperImage }
        # The data directory is the image's declared volume (17: /var/lib/postgresql/data, 18: /var/lib/postgresql),
        # held in memory so no anonymous volume is left behind.
        $dataPath = "$(Invoke-Docker image inspect --format '{{range $k, $v := .Config.Volumes}}{{$k}} {{end}}' $image)".Trim().Split(' ')[0]
        if (-not $dataPath) { throw "$image declares no data volume." }
        $env:POSTGRES_PASSWORD = $password
        try {
            Invoke-Docker run --detach --name $pg --label $label --network $tag --memory 512m -e POSTGRES_PASSWORD `
                --mount "type=tmpfs,destination=$dataPath" $image | Out-Null
        } finally { Remove-Item Env:POSTGRES_PASSWORD -ErrorAction SilentlyContinue }
        # TCP readiness: the image's first-start initialisation listens on the socket only.
        Wait-Until { & docker @dockerArgs exec $pg pg_isready -U postgres -h 127.0.0.1 2>$null | Out-Null; $LASTEXITCODE -eq 0 } 'Disposable PostgreSQL'
        $restored = @{ User = 'postgres'; Password = $password }
        Write-Host "  PostgreSQL $((Invoke-Psql $pg @restored -Database postgres 'show server_version')[0]) ($image)."
        foreach ($database in 'application', 'keycloak') {
            Invoke-Docker cp (Join-Path $work "$database.dump") "${pg}:/tmp/$database.dump" 2>$null | Out-Null
            Invoke-Docker exec $pg createdb -U postgres $database | Out-Null
            Invoke-Docker exec $pg pg_restore -U postgres --no-owner --no-acl --exit-on-error --single-transaction -d $database "/tmp/$database.dump" | Out-Null
        }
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

        $volumes = @("$tag-meta", "$tag-data")
        foreach ($volume in $volumes) { Invoke-Docker volume create --label $label $volume | Out-Null }
        $loader = "$tag-loader"
        Invoke-Docker create --name $loader @helperArgs --label $label -v "$($volumes[0]):/meta" -v "$($volumes[1]):/data" `
            $helperImage -c 'set -eu; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        Invoke-Docker cp (Join-Path $work 'garage-meta.tar') "${loader}:/tmp/meta.tar" 2>$null | Out-Null
        Invoke-Docker cp (Join-Path $work 'garage-data.tar') "${loader}:/tmp/data.tar" 2>$null | Out-Null
        Invoke-Docker start --attach $loader | Out-Null
        $garage = "$tag-garage"
        $env:GARAGE_RPC_SECRET = New-HexSecret
        $env:GARAGE_ADMIN_TOKEN = New-HexSecret
        try {
            Invoke-Docker create --name $garage --label $label --network $tag --memory 192m -e GARAGE_RPC_SECRET -e GARAGE_ADMIN_TOKEN -e NO_COLOR=1 `
                -v "$($volumes[0]):/var/lib/garage/meta" -v "$($volumes[1]):/var/lib/garage/data" $pinnedImages.garage /garage server --single-node | Out-Null
        } finally { Remove-Item Env:GARAGE_RPC_SECRET, Env:GARAGE_ADMIN_TOKEN -ErrorAction SilentlyContinue }
        $config = Join-Path $work 'garage.toml'
        [IO.File]::WriteAllText($config, ((Get-Content -LiteralPath (Join-Path $root 'infra/config/garage/garage.toml') -Raw) -replace "`r`n", "`n"))
        Invoke-Docker cp $config "${garage}:/etc/garage.toml" 2>$null | Out-Null
        Invoke-Docker start $garage | Out-Null
        Wait-Until {
            $health = & docker @dockerArgs exec $garage /garage json-api GetClusterHealth 2>$null
            $LASTEXITCODE -eq 0 -and (($health | Out-String | ConvertFrom-Json).status -eq 'healthy')
        } 'Disposable Garage'
        $expected = @($manifest.objects | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
        $objects = Get-Inventory $garage
        if (($expected -join "`n") -cne ($objects -join "`n")) { throw 'Restored Garage objects differ from the manifest.' }
        Write-Host "  Garage: $($objects.Count) objects downloaded; keys, sizes and SHA-256 match."
        Write-Host "Restore verified in $(Format-Duration $timer.Elapsed). The candidate was not modified."
    } finally {
        $containers = @(& docker @dockerArgs ps -aq --filter "label=$label")
        if ($containers) { & docker @dockerArgs rm --force --volumes @containers 2>$null | Out-Null }
        $volumes = @(& docker @dockerArgs volume ls -q --filter "label=$label")
        if ($volumes) { & docker @dockerArgs volume rm --force @volumes 2>$null | Out-Null }
        $networks = @(& docker @dockerArgs network ls -q --filter "label=$label")
        if ($networks) { & docker @dockerArgs network rm @networks 2>$null | Out-Null }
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
        Wait-Until { & docker @dockerArgs exec $kc bash -c $probe 2>$null | Out-Null; $LASTEXITCODE -eq 0 } 'Keycloak on the restored database' 180
    } catch {
        & docker @dockerArgs logs --tail 20 $kc 2>&1 | ForEach-Object { Write-Host "    $_" }
        throw
    }
    $realm = $Issuer.Substring($Issuer.IndexOf('/realms/'))
    # Ready reports UP before Keycloak's own bootstrap ends (503 "Bootstrap in progress"): ask again for up to 2 minutes.
    $realmProbe = "let r; for (let i = 0; i < 120; i++) { r = await fetch(process.env.URL); if (r.status !== 503) break; " +
        "await Bun.sleep(1000) } console.log(r.status + ' ' + (r.ok ? (await r.json()).issuer : (await r.text()).slice(0, 300)))"
    $answer = "$(Invoke-Docker run --rm --label $Label --network $Network -e "URL=http://${kc}:8080/auth$realm/.well-known/openid-configuration" `
        $pinnedImages.bun bun -e $realmProbe)".Trim()
    if ($answer -cne "200 $Issuer") { throw "Keycloak on the restored database answered '$answer' for the realm, not 200 $Issuer." }
    Write-Host "  Keycloak: $($images.images.keycloak) started on the restored database and serves the realm (issuer $Issuer)."
}
