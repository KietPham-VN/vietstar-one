# Garage snapshot backup and restore verification for local.ps1, dot-sourced by it:
# the functions read the script's parameters and state ($root, $local,
# $instance, ...) and are not meant to be loaded on their own.

function Get-GarageInventory($State, [string] $Endpoint) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $State.credentials.value.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $State.credentials.value.garage_secret_key
    try {
        $json = & bun --no-env-file "$scriptsDir/garage-inventory.ts" $Endpoint $State.garage.value.bucket
        if ($LASTEXITCODE -ne 0) { throw "Could not list the Garage bucket at $Endpoint." }
        return , @(($json | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate) |
            ForEach-Object { $_ } | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    } finally {
        Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue
    }
}

function Get-GarageSnapshots([string] $MetaVolume) {
    @(Invoke-Docker run --rm @helperArgs -v "${MetaVolume}:/meta:ro" $helperImage -c 'ls -1 /meta/snapshots 2>/dev/null || true')
}

function Backup-Garage($State, $Containers) {
    $directory = Resolve-UserPath $Path
    Assert-IgnoredPath $directory
    $parent = [IO.Path]::GetDirectoryName($directory)
    Initialize-BackupDirectory $parent
    New-PrivateDirectory $directory
    $garageId = $Containers.garage.Id
    $metaVolume, $dataVolume = "$instance-garage-meta", "$instance-garage-data"
    # Only volume mounts have a name; the credential files are bind mounts.
    $volumes = @($Containers.garage.Mounts | Where-Object { $_.Type -eq 'volume' } | ForEach-Object { $_.Name })
    if ($volumes -notcontains $metaVolume -or $volumes -notcontains $dataVolume) {
        throw 'The Garage container does not mount the expected volumes.'
    }
    Write-Host "Backing up Garage container $($State.containers.value.garage) (volumes $metaVolume, $dataVolume) to $directory."
    $timer = [Diagnostics.Stopwatch]::StartNew()

    $before = Get-GarageInventory $State $State.garage.value.endpoint
    # Garage's own online snapshot: a consistent copy of the metadata database.
    $existing = Get-GarageSnapshots $metaVolume
    Invoke-Docker exec $garageId /garage meta snapshot 2>$null | Out-Null
    $snapshot = @(Get-GarageSnapshots $metaVolume | Where-Object { $_ -notin $existing }) | Sort-Object | Select-Object -Last 1
    if (-not $snapshot -or $snapshot -cnotmatch '^[0-9T:Z.-]+$') { throw 'Garage did not report a new metadata snapshot.' }

    # Data blocks are immutable and content-addressed. Blocks the snapshot
    # references were written before it; Garage deletes unreferenced blocks only
    # after a delay of several minutes, so a prompt copy contains all of them.
    $helper = "vietstar-restore-garage-backup-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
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
        foreach ($part in 'meta.tar', 'data.tar') {
            $target = Join-Path $directory $part
            Invoke-Docker cp "${helper}:/out/$part" $target 2>$null | Out-Null
            Protect-PrivateFile $target
        }
    } finally {
        & docker @dockerArgs rm --force $helper 2>$null | Out-Null
    }
    $after = Get-GarageInventory $State $State.garage.value.endpoint
    if (($before -join "`n") -cne ($after -join "`n")) {
        throw 'Bucket objects changed during the backup. Stop the server and worker (quiesce writers) and retry.'
    }
    $timer.Stop()

    $manifest = [ordered] @{
        created = [DateTime]::UtcNow.ToString('o')
        garageImage = $garageImage
        container = $State.containers.value.garage
        bucket = $State.garage.value.bucket
        metadataSnapshot = $snapshot
        files = [ordered] @{
            'meta.tar' = Get-FileSha256 (Join-Path $directory 'meta.tar')
            'data.tar' = Get-FileSha256 (Join-Path $directory 'data.tar')
        }
        objects = @($after | ForEach-Object { $key, $size, $hash = $_ -split '\|'; [ordered] @{ key = $key; size = [long] $size; sha256 = $hash } })
    }
    $manifestFile = Join-Path $directory 'manifest.json'
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestFile -Encoding utf8NoBOM
    Protect-PrivateFile $manifestFile
    $bytes = (Get-ChildItem -LiteralPath $directory -File | Measure-Object Length -Sum).Sum
    Write-Host "Garage backup: $($after.Count) objects, metadata snapshot $snapshot, $(Format-Size $bytes), $(Get-PermissionSummary (Join-Path $directory 'meta.tar')), in $(Format-Duration $timer.Elapsed)."
}

function Test-GarageRestore($State, $Containers) {
    $directory = Resolve-UserPath $Path
    $manifestFile = Join-Path $directory 'manifest.json'
    if (-not (Test-Path -LiteralPath $manifestFile)) { throw "$directory is not a Garage backup (manifest.json missing)." }
    $manifest = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json -AsHashtable
    foreach ($part in 'meta.tar', 'data.tar') {
        if ((Get-FileSha256 (Join-Path $directory $part)) -cne $manifest.files[$part]) { throw "$part does not match the manifest checksum." }
    }
    $expected = @($manifest.objects | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    if ($Port -eq [int] $State.ports.value.garage) { throw 'Choose a -Port different from the live Garage port.' }
    Assert-FreePort '127.0.0.1' $Port

    # Every disposable resource carries this prefix and label; cleanup removes only those.
    $tag = "vietstar-restore-garage-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
    $label = "io.vietstar-one.disposable=$tag"
    $volumes = @("$tag-meta", "$tag-data")
    $loader = "$tag-loader"
    Write-Host "Restoring $directory into disposable Garage $tag (volumes $($volumes -join ', '), http://127.0.0.1:$Port)."
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $config = Join-Path ([IO.Path]::GetTempPath()) "$tag.toml"
    try {
        foreach ($volume in $volumes) { Invoke-Docker volume create --label $label $volume | Out-Null }
        Invoke-Docker create --name $loader @helperArgs --label $label -v "$($volumes[0]):/meta" -v "$($volumes[1]):/data" `
            $helperImage -c 'set -eu; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        foreach ($part in 'meta.tar', 'data.tar') {
            Invoke-Docker cp (Join-Path $directory $part) "${loader}:/tmp/$part" 2>$null | Out-Null
        }
        Invoke-Docker start --attach $loader | Out-Null
        Invoke-Docker rm $loader | Out-Null

        # Fresh RPC secret and admin token: the copy cannot join the live node.
        $env:GARAGE_RPC_SECRET = New-HexSecret
        $env:GARAGE_ADMIN_TOKEN = New-HexSecret
        try {
            Invoke-Docker create --name $tag --label $label --network bridge --memory 192m `
                --publish "127.0.0.1:${Port}:3900" -e GARAGE_RPC_SECRET -e GARAGE_ADMIN_TOKEN -e NO_COLOR=1 `
                -v "$($volumes[0]):/var/lib/garage/meta" -v "$($volumes[1]):/var/lib/garage/data" `
                $garageImage /garage server --single-node | Out-Null
        } finally {
            Remove-Item Env:GARAGE_RPC_SECRET, Env:GARAGE_ADMIN_TOKEN -ErrorAction SilentlyContinue
        }
        $content = (Get-Content -LiteralPath (Join-Path $root 'infra/config/garage/garage.toml') -Raw) -replace "`r`n", "`n"
        [IO.File]::WriteAllText($config, $content)
        Invoke-Docker cp $config "${tag}:/etc/garage.toml" 2>$null | Out-Null
        Invoke-Docker start $tag | Out-Null

        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Seconds 1
            $health = & docker @dockerArgs exec $tag /garage json-api GetClusterHealth 2>$null
            $healthy = $false
            if ($LASTEXITCODE -eq 0) {
                try { $healthy = ($health | Out-String | ConvertFrom-Json).status -eq 'healthy' } catch { $healthy = $false }
            }
            if (-not $healthy -and [DateTime]::UtcNow -gt $deadline) { throw "Disposable Garage $tag did not become healthy." }
        } until ($healthy)

        $restored = Get-GarageInventory $State "http://127.0.0.1:$Port"
        $timer.Stop()
        if (-not (Compare-Lines 'Object inventory' $expected $restored)) {
            throw 'Restored Garage objects differ from the backup manifest.'
        }
        $bytes = ($manifest.objects | ForEach-Object { [long] $_.size } | Measure-Object -Sum).Sum
        Write-Host "Garage restore verified: $($restored.Count) objects ($(Format-Size $bytes)) listed and downloaded with the application key; keys, sizes and SHA-256 match the manifest. Restore took $(Format-Duration $timer.Elapsed)."
    } finally {
        if (Test-Path -LiteralPath $config) { Remove-Item -LiteralPath $config }
        if ($Keep) {
            Write-Host "Kept disposable resources labelled $label."
        } else {
            foreach ($container in @($loader, $tag)) {
                $owner = & docker @dockerArgs container inspect --format "{{index .Config.Labels `"io.vietstar-one.disposable`"}}" $container 2>$null
                if ($LASTEXITCODE -eq 0 -and $owner -ceq $tag) { & docker @dockerArgs rm --force $container 2>$null | Out-Null }
            }
            foreach ($volume in $volumes) {
                $owner = & docker @dockerArgs volume inspect --format "{{index .Labels `"io.vietstar-one.disposable`"}}" $volume 2>$null
                if ($LASTEXITCODE -eq 0 -and $owner -ceq $tag) { & docker @dockerArgs volume rm $volume 2>$null | Out-Null }
            }
            Write-Host "Removed disposable Garage container and volumes $tag."
        }
    }
}
