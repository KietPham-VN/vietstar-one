# Container runtime and object ownership of a DEMO instance. Dot-sourced by
# infra/scripts/demo.ps1 after lib/common.ps1 and lib/container-runtime.ps1;
# reads the script's $Instance, $prefix, $privateDir and $settingsFile.
#
# ADR 0017: Docker Desktop on Windows, rootless Podman by default on Linux,
# Docker Engine on Linux when selected (VIETSTAR_CONTAINER_RUNTIME=docker) or
# when a Docker host or context is configured. init records the choice in
# <instance>/runtime.json and it never changes afterwards: each runtime has its
# own volumes, and the instance's Terraform state describes one engine's
# objects. An instance initialized before the record existed is a Docker one.

$runtime = $null
$podmanCapabilities = $null

function Get-DemoRuntimeFile { Join-Path $privateDir 'runtime.json' }

function Read-DemoRuntimeRecord {
    $file = Get-DemoRuntimeFile
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    $name = "$((Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable)['runtime'])"
    if ($name -notin 'docker', 'podman') { throw "$file names runtime '$name'; expected docker or podman." }
    $name
}

# The runtime an instance uses. Recorded: that one, and an explicit different
# choice is refused. Initialized without a record: Docker, the only runtime
# DEMO had then. New: the explicit choice, or the platform default.
function Get-DemoRuntimeChoice([string] $Recorded, [bool] $Initialized, [string] $Preference, [bool] $DockerConfigured, [bool] $Linux = $IsLinux) {
    if ($Recorded) {
        if ($Preference -ne 'auto' -and $Preference -cne $Recorded) {
            throw "Instance '$Instance' runs on $Recorded (recorded at init). VIETSTAR_CONTAINER_RUNTIME=$Preference would switch it to another engine's volumes and state; unset it (docs/deployment/demo.md#container-runtime)."
        }
        return $Recorded
    }
    if ($Initialized) {
        if ($Preference -eq 'podman') {
            throw "Instance '$Instance' was initialized before runtimes were recorded, so it runs on Docker. It cannot switch to Podman (docs/deployment/demo.md#container-runtime)."
        }
        return 'docker'
    }
    if ($Preference -ne 'auto') { return $Preference }
    if (-not $Linux -or $DockerConfigured) { return 'docker' }
    # A new Linux instance tries rootless Podman first, then Docker (ADR 0017).
    'podman', 'docker'
}

# Containers and volumes of this instance that the other runtime holds. Only
# asked while the runtime is not recorded: then objects in both engines mean
# that nobody can tell which one the state describes.
function Find-ForeignRuntimeObjects([string] $Chosen) {
    $other = if ($Chosen -eq 'podman') { 'docker' } else { 'podman' }
    if (($other -eq 'podman' -and -not $IsLinux) -or -not (Get-Command $other -CommandType Application -ErrorAction SilentlyContinue)) { return @() }
    $base = @(if ($other -eq 'podman') { '--remote=false' })
    $found = foreach ($kind in 'container', 'volume') {
        $listArgs = $base + @($kind, 'ls', '--quiet', '--filter', "label=io.vietstar-one.instance=$prefix") + @(if ($kind -eq 'container') { '--all' })
        $result = Invoke-NativeCapture $other $listArgs
        if ($result.ExitCode -ne 0) {
            Write-Warning "Could not ask $other whether it holds objects of $prefix (exit $($result.ExitCode): $($result.Errors -join ' ')); continuing with $Chosen."
            continue
        }
        $result.Output | Where-Object { $_ } | ForEach-Object { "$kind $_" }
    }
    @($found)
}

function Select-ContainerRuntime {
    $recorded = Read-DemoRuntimeRecord
    $preference = Get-ContainerRuntimePreference
    $choices = @(Get-DemoRuntimeChoice $recorded (Test-Path -LiteralPath $settingsFile) $preference ([bool] ($env:DOCKER_HOST -or $env:DOCKER_CONTEXT)))
    $errors = [Collections.Generic.List[string]]::new()
    $script:runtime = $null
    foreach ($choice in $choices) {
        try { $script:runtime = if ($choice -eq 'podman') { Get-PodmanRuntime } else { Get-DockerRuntime }; break }
        catch { $errors.Add("${choice}: $($_.Exception.Message)") }
    }
    if (-not $script:runtime) { throw ($errors -join ' | ') }
    $name = $script:runtime.Name
    if (-not $recorded -and $preference -eq 'auto') {
        $foreign = @(Find-ForeignRuntimeObjects $name)
        if ($foreign.Count) {
            throw "Instance '$Instance' has no recorded runtime, and both engines hold objects of $prefix ($($foreign.Count) in the one not chosen, $name). Refusing to guess: set VIETSTAR_CONTAINER_RUNTIME to the engine whose volumes hold the instance's data."
        }
    }
    Use-ContainerRuntime $script:runtime
    $script:dockerHost = $script:runtime.Endpoint
    if ($name -eq 'docker') { $env:DOCKER_HOST = $script:runtime.Endpoint }
}

function Save-DemoRuntime {
    if (Read-DemoRuntimeRecord) { return }
    Write-PrivateJson (Get-DemoRuntimeFile) ([ordered] @{ runtime = $runtime.Name })
    Write-Host "Instance '$Instance' runs on $($runtime.Name) ($($runtime.Detail))."
}

# Terraform inputs that depend on the runtime (environments/demo/variables.tf).
function Get-RuntimeVarArgs {
    $varArgs = @("-var=container_runtime=$($runtime.Name)")
    if ($runtime.Name -eq 'podman') {
        if ($null -eq $script:podmanCapabilities) {
            $pause = Resolve-ContainerImage $pinnedImages.pause
            & $containerExecutable @dockerArgs image inspect $pause 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) { Invoke-Docker pull --quiet $pause | Out-Null }
            $script:podmanCapabilities = @(Get-DefaultPodmanCapabilities $pause)
        }
        $varArgs += "-var=capabilities_to_drop=$(ConvertTo-Json -InputObject $script:podmanCapabilities -Compress)"
    }
    $varArgs
}

# --- Removing a verification instance -------------------------------------------------

function Get-ContainerName($Inspected) { "$($Inspected['Name'])".TrimStart('/') }

function Get-JoinedContainer($Inspected) {
    $mode = "$($Inspected['NetworkMode'])"
    if ($mode -like 'container:*') { $mode.Substring(10) } else { $null }
}

# The order in which the instance's containers can be removed one by one: a
# container that joins another's network namespace goes before it (Podman
# refuses to remove a container others depend on). Refuses when a container
# outside the instance joins one of the instance's containers or mounts one of
# its volumes, instead of removing that dependent too.
function Get-InstanceRemovalOrder($Instance, $Others, [string[]] $Volumes = @()) {
    $members = @{}
    foreach ($container in $Instance) {
        $members[$container['Id']] = $container
        $members[(Get-ContainerName $container)] = $container
    }
    foreach ($container in $Others) {
        $joined = Get-JoinedContainer $container
        # A name matches exactly; an ID also by a prefix of at least 12 hex digits.
        $ids = @($Instance | ForEach-Object { "$($_['Id'])" })
        if ($joined -and ($members.ContainsKey($joined) -or ($joined -cmatch '^[0-9a-f]{12,}$' -and @($ids | Where-Object { $_.StartsWith($joined) }).Count))) {
            throw "Refusing to remove the instance: $(Get-ContainerName $container), which is not part of it, joins the network namespace of $joined."
        }
        foreach ($mount in @($container['Mounts'])) {
            if ($mount -and "$($mount['Type'])" -eq 'volume' -and "$($mount['Name'])" -cin $Volumes) {
                throw "Refusing to remove the instance: $(Get-ContainerName $container), which is not part of it, mounts volume $($mount['Name'])."
            }
        }
    }
    $remaining = [Collections.Generic.List[object]]::new()
    foreach ($container in $Instance) { $remaining.Add($container) }
    $order = [Collections.Generic.List[string]]::new()
    while ($remaining.Count) {
        $joinedNow = @($remaining | ForEach-Object { Get-JoinedContainer $_ } | Where-Object { $_ })
        $free = @($remaining | Where-Object {
                $id, $name = "$($_['Id'])", (Get-ContainerName $_)
                -not @($joinedNow | Where-Object { $_ -ceq $name -or $_ -ceq $id -or ($_.Length -ge 12 -and $id.StartsWith($_)) }).Count
            })
        if (-not $free.Count) { throw 'Refusing to remove the instance: its containers join each other in a cycle.' }
        foreach ($container in $free) { $order.Add((Get-ContainerName $container)); $null = $remaining.Remove($container) }
    }
    $order.ToArray()
}

# Only the fields removal needs, one JSON object per line: both engines'
# templates name them alike, unlike their full inspect documents.
$inspectFormats = @{
    container = '{"Name":{{json .Name}},"NetworkMode":{{json .HostConfig.NetworkMode}},"Labels":{{json .Config.Labels}},"Mounts":{{json .Mounts}}}'
    volume = '{"Name":{{json .Name}},"Labels":{{json .Labels}}}'
    network = '{"Name":{{json .Name}},"Labels":{{json .Labels}}}'
}

function Get-InspectedObjects([string] $Kind, [string[]] $Names) {
    if (-not $Names.Count) { return @() }
    @(Invoke-Docker $Kind inspect --format $inspectFormats[$Kind] @Names | Where-Object { $_ } | ForEach-Object { $_ | ConvertFrom-Json -AsHashtable })
}

# Containers with their full IDs (Docker's inspect template calls the field Id,
# Podman's ID; both list it as .ID).
function Get-InspectedContainers([string[]] $Filters = @()) {
    $ids = @{}
    foreach ($line in @(Invoke-Docker container ls --all --no-trunc --format '{{.ID}} {{.Names}}' @Filters)) {
        $id, $name = "$line".Trim() -split ' ', 2
        if ($id) { $ids[$name] = $id }
    }
    @(Get-InspectedObjects container @($ids.Keys) | ForEach-Object { $_['Id'] = $ids[(Get-ContainerName $_)]; $_ })
}

function Assert-InstanceLabels($Object) {
    $labels = if ($Object['Labels']) { $Object['Labels'] } else { @{} }
    if ($labels['io.vietstar-one.instance'] -cne $prefix -or $labels['io.vietstar-one.purpose'] -cne 'verify') { throw "Refusing to remove $(Get-ContainerName $Object)." }
}

# Removes a verification instance entirely. Never the real demo.
function Invoke-RemoveInstance {
    if ($Instance -eq 'default' -or $purpose -ne 'verify') { throw 'Only verification instances can be removed with this command.' }
    if (-not $ConfirmRemove) { throw "This deletes every container, volume and the network of $prefix and its private state. Repeat with -ConfirmRemove." }
    $filters = @('--filter', "label=io.vietstar-one.instance=$prefix", '--filter', 'label=io.vietstar-one.purpose=verify')
    $containers = @(Get-InspectedContainers $filters)
    foreach ($container in $containers) { Assert-InstanceLabels $container }
    $volumes = @(Get-InspectedObjects volume @(Invoke-Docker volume ls --quiet @filters))
    foreach ($volume in $volumes) { Assert-InstanceLabels $volume }
    $ids = @($containers | ForEach-Object { $_['Id'] })
    $others = @(Get-InspectedContainers | Where-Object { $_['Id'] -cnotin $ids })
    $order = @(Get-InstanceRemovalOrder $containers $others @($volumes | ForEach-Object { $_['Name'] }))
    foreach ($name in $order) { Invoke-Docker rm --force $name | Out-Null }
    Write-Host "Removed $($order.Count) container(s) of $prefix."
    foreach ($volume in $volumes) { Invoke-Docker volume rm $volume['Name'] | Out-Null }
    Write-Host "Removed $($volumes.Count) volume(s) of $prefix."
    $networks = @(Get-InspectedObjects network @(Invoke-Docker network ls --quiet @filters))
    foreach ($network in $networks) { Assert-InstanceLabels $network; Invoke-Docker network rm $network['Name'] | Out-Null }
    Write-Host "Removed $($networks.Count) network(s) of $prefix."
    if (Test-Path -LiteralPath $privateDir) { Remove-Item -LiteralPath $privateDir -Recurse -Force }
    Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'select', 'default') | Out-Null
    & terraform "-chdir=$demoDir" workspace delete -force $Instance 2>$null | Out-Null
    Write-Host "Verification instance $prefix removed."
}
