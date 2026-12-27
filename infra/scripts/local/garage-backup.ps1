# Garage snapshot backup and restore verification for local.ps1, dot-sourced by it:
# the functions read the script's parameters and state ($root, $local,
# $instance, ...) and are not meant to be loaded on their own.

# Lists the local bucket through the endpoint the stack publishes on loopback,
# or the one a disposable copy publishes.
function Get-LocalInventory($State, [string] $Endpoint) {
    Get-GarageInventory $State.credentials.value.garage_access_key $State.credentials.value.garage_secret_key $State.garage.value.bucket -Endpoint $Endpoint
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

    $before = Get-LocalInventory $State $State.garage.value.endpoint
    $helper = "vietstar-restore-garage-backup-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
    $meta, $data = (Join-Path $directory 'meta.tar'), (Join-Path $directory 'data.tar')
    $snapshot = Save-GarageSnapshot $garageId $metaVolume $dataVolume $helper $meta $data
    Protect-PrivateFile $meta
    Protect-PrivateFile $data
    $after = Get-LocalInventory $State $State.garage.value.endpoint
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
        objects = ConvertTo-ObjectEntries $after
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
    $expected = Get-ObjectLines $manifest
    if ($Port -eq [int] $State.ports.value.garage) { throw 'Choose a -Port different from the live Garage port.' }
    Assert-FreePort '127.0.0.1' $Port

    # Every disposable resource carries this prefix and label; cleanup removes only those.
    $tag = "vietstar-restore-garage-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
    $label = "io.vietstar-one.disposable=$tag"
    $volumes = @("$tag-meta", "$tag-data")
    $loader = "$tag-loader"
    Write-Host "Restoring $directory into disposable Garage $tag (volumes $($volumes -join ', '), http://127.0.0.1:$Port)."
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        Start-DisposableGarage $tag $tag $label (Join-Path $directory 'meta.tar') (Join-Path $directory 'data.tar') `
            @('--network', 'bridge', '--publish', "127.0.0.1:${Port}:3900")
        $restored = Get-LocalInventory $State "http://127.0.0.1:$Port"
        $timer.Stop()
        if (-not (Compare-Lines 'Object inventory' $expected $restored)) {
            throw 'Restored Garage objects differ from the backup manifest.'
        }
        $bytes = ($manifest.objects | ForEach-Object { [long] $_.size } | Measure-Object -Sum).Sum
        Write-Host "Garage restore verified: $($restored.Count) objects ($(Format-Size $bytes)) listed and downloaded with the application key; keys, sizes and SHA-256 match the manifest. Restore took $(Format-Duration $timer.Elapsed)."
    } finally {
        if ($Keep) {
            Write-Host "Kept disposable resources labelled $label."
        } else {
            foreach ($container in @($loader, $tag)) {
                $owner = & $containerExecutable @dockerArgs container inspect --format "{{index .Config.Labels `"io.vietstar-one.disposable`"}}" $container 2>$null
                if ($LASTEXITCODE -eq 0 -and $owner -ceq $tag) { & $containerExecutable @dockerArgs rm --force $container 2>$null | Out-Null }
            }
            foreach ($volume in $volumes) {
                $owner = & $containerExecutable @dockerArgs volume inspect --format "{{index .Labels `"io.vietstar-one.disposable`"}}" $volume 2>$null
                if ($LASTEXITCODE -eq 0 -and $owner -ceq $tag) { & $containerExecutable @dockerArgs volume rm $volume 2>$null | Out-Null }
            }
            Write-Host "Removed disposable Garage container and volumes $tag."
        }
    }
}
