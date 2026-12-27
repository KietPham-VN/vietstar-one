# Garage backup and restore steps shared by the operator scripts (local.ps1,
# candidate.ps1, demo.ps1). Dot-sourced by lib/common.ps1; the functions use
# the calling script's $dockerArgs and $scriptsDir, and the helper image of
# lib/postgres-version.ps1. What a backup contains, its manifest, age sealing
# and the cleanup of disposable resources stay with each script.

# Lists every object of a Garage bucket as key|size|sha256 lines sorted by key
# (garage-inventory.ts downloads each object to hash it). The keys are set in
# this process's environment, handed over by name and removed again; they never
# appear on a command line. With -Container, the pinned Bun image runs
# read-only, without capabilities, in that container's network namespace, so
# the S3 API stays on loopback and is never published. With -Endpoint, the
# host's Bun reads a loopback endpoint (the development stack's published port).
function Get-GarageInventory([string] $AccessKey, [string] $SecretKey, [string] $Bucket, [string] $Container, [string] $Endpoint) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $AccessKey
    $env:VIETSTAR_GARAGE_SECRET_KEY = $SecretKey
    try {
        if ($Container) {
            $json = & $containerExecutable @dockerArgs run --rm --network "container:$Container" --read-only --cap-drop ALL --user bun `
                --tmpfs /tmp -e BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 -e VIETSTAR_GARAGE_ACCESS_KEY -e VIETSTAR_GARAGE_SECRET_KEY `
                -v "${scriptsDir}:/scripts:ro" (Resolve-ContainerImage $pinnedImages.bun) bun --no-env-file /scripts/garage-inventory.ts http://127.0.0.1:3900 $Bucket
        } else {
            $json = & bun --no-env-file (Join-Path $scriptsDir 'garage-inventory.ts') $Endpoint $Bucket
        }
        if ($LASTEXITCODE -ne 0) { throw "Could not list the Garage bucket $Bucket through $($Container ? $Container : $Endpoint)." }
        , @(($json | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate) | ForEach-Object { $_ } |
            ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    } finally { Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue }
}

# Manifest entries from inventory lines, and back.
function ConvertTo-ObjectEntries([string[]] $Lines) {
    , @($Lines | ForEach-Object { $key, $size, $hash = $_ -split '\|'; [ordered] @{ key = $key; size = [long] $size; sha256 = $hash } })
}

function Get-ObjectLines($Manifest) { , @($Manifest.objects | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" }) }

# Takes Garage's own online metadata snapshot (a consistent copy of its
# database) and copies it with the content-addressed data blocks into two tar
# archives, through a helper container that mounts both volumes read-only.
# Blocks the snapshot references were written before it, and Garage deletes
# unreferenced blocks only after several minutes, so a prompt copy holds all
# of them. Returns the snapshot's name. The caller protects the archives.
function Save-GarageSnapshot([string] $Garage, [string] $MetaVolume, [string] $DataVolume, [string] $Helper, [string] $MetaArchive, [string] $DataArchive) {
    $image = Resolve-ContainerImage $helperImage
    $list = 'ls -1 /meta/snapshots 2>/dev/null || true'
    $existing = @(Invoke-Docker run --rm @helperArgs -v "${MetaVolume}:/meta:ro" $image -c $list)
    Invoke-Docker exec $Garage /garage meta snapshot 2>$null | Out-Null
    $snapshot = @(Invoke-Docker run --rm @helperArgs -v "${MetaVolume}:/meta:ro" $image -c $list |
        Where-Object { $_ -notin $existing }) | Sort-Object | Select-Object -Last 1
    if (-not $snapshot -or $snapshot -cnotmatch '^[0-9T:Z.-]+$') { throw 'Garage did not report a new metadata snapshot.' }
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
        Invoke-Docker run --name $Helper @helperArgs --label "io.vietstar-one.disposable=$Helper" -e "SNAPSHOT=$snapshot" `
            -v "${MetaVolume}:/meta:ro" -v "${DataVolume}:/data:ro" $image -c $copy | Out-Null
        Invoke-Docker cp "${Helper}:/out/meta.tar" $MetaArchive 2>$null | Out-Null
        Invoke-Docker cp "${Helper}:/out/data.tar" $DataArchive 2>$null | Out-Null
    } finally { & $containerExecutable @dockerArgs rm --force $Helper 2>$null | Out-Null }
    $snapshot
}

# Loads a backup's archives into two new volumes ("$Name-meta", "$Name-data")
# through a loader container ("$Name-loader", removed once loaded) and starts
# the pinned Garage on them as $Container. A fresh RPC secret and admin token,
# passed by name, keep the copy from ever joining a live node. $RunArguments
# choose the network (and a loopback port, if any). Waits until the copy
# reports healthy. Everything carries $Label; the caller removes it.
function Start-DisposableGarage([string] $Name, [string] $Container, [string] $Label, [string] $MetaArchive, [string] $DataArchive, [string[]] $RunArguments) {
    $volumes = @("$Name-meta", "$Name-data")
    foreach ($volume in $volumes) { Invoke-Docker volume create --label $Label $volume | Out-Null }
    $loader = "$Name-loader"
    Invoke-Docker create --name $loader @helperArgs --label $Label -v "$($volumes[0]):/meta" -v "$($volumes[1]):/data" `
        (Resolve-ContainerImage $helperImage) -c 'set -eu; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
    Invoke-Docker cp $MetaArchive "${loader}:/tmp/meta.tar" 2>$null | Out-Null
    Invoke-Docker cp $DataArchive "${loader}:/tmp/data.tar" 2>$null | Out-Null
    Invoke-Docker start --attach $loader | Out-Null
    Invoke-Docker rm $loader | Out-Null

    # The pinned Garage filesystem has no /etc directory. Podman creates the
    # mount point while attaching this read-only file. The copy only runs once.
    $configDirectory = [IO.Directory]::CreateTempSubdirectory('vietstar-garage-').FullName
    try {
        $config = Join-Path $configDirectory 'garage.toml'
        [IO.File]::WriteAllText($config, ((Get-Content -LiteralPath (Join-Path $scriptsDir '../config/garage/garage.toml') -Raw) -replace "`r`n", "`n"))
        $mount = @(if ($containerExecutable -eq 'podman') { '--mount', "type=bind,source=$config,target=/etc/garage.toml,readonly" })
        $env:GARAGE_RPC_SECRET = New-HexSecret
        $env:GARAGE_ADMIN_TOKEN = New-HexSecret
        try {
            Invoke-Docker create --name $Container --label $Label @RunArguments @mount --memory 192m -e GARAGE_RPC_SECRET -e GARAGE_ADMIN_TOKEN -e NO_COLOR=1 `
                -v "$($volumes[0]):/var/lib/garage/meta" -v "$($volumes[1]):/var/lib/garage/data" (Resolve-ContainerImage $pinnedImages.garage) /garage server --single-node | Out-Null
        } finally { Remove-Item Env:GARAGE_RPC_SECRET, Env:GARAGE_ADMIN_TOKEN -ErrorAction SilentlyContinue }
        if (-not $mount.Count) { Invoke-Docker cp $config "${Container}:/etc/garage.toml" 2>$null | Out-Null }
        Invoke-Docker start $Container | Out-Null
    } finally { Remove-Item -LiteralPath $configDirectory -Recurse }
    Wait-Until {
        $health = & $containerExecutable @dockerArgs exec $Container /garage json-api GetClusterHealth 2>$null
        $healthy = $false
        if ($LASTEXITCODE -eq 0) { try { $healthy = ($health | Out-String | ConvertFrom-Json).status -eq 'healthy' } catch { $healthy = $false } }
        $healthy
    } "Disposable Garage $Container"
}
