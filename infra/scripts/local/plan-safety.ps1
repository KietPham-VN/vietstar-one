# Plan safety for local.ps1, dot-sourced by it: summarizes a Terraform plan
# (JSON) and refuses plans that would remove a volume or the network, replace
# anything but the one container infra:replace names, change that container's
# data volumes, or collide with Docker objects and host ports that Terraform
# does not track. Needs lib/common.ps1 (Invoke-Docker with $dockerArgs).

function Get-ResourceChanges($Plan) {
    @($Plan['resource_changes'] | Where-Object {
        $_ -and (($_.change.actions -join ',') -notin @('no-op', 'read'))
    })
}

function Test-Replacement($Change) {
    'delete' -in $Change.change.actions -and 'create' -in $Change.change.actions
}

function Get-ChangeKind($Change) {
    $actions = $Change.change.actions
    if (Test-Replacement $Change) { return 'replace' }
    if ('delete' -in $actions) { return 'delete' }
    if ('create' -in $actions) { return 'create' }
    $actions -join '+'
}

function Write-PlanReport($Plan) {
    $changes = @(Get-ResourceChanges $Plan) # an empty result unrolls to $null
    if (-not $changes.Count) {
        Write-Host 'Plan summary: no changes. The local infrastructure matches the configuration.'
        return
    }
    Write-Host 'Plan summary:'
    foreach ($change in $changes) {
        $kind = Get-ChangeKind $change
        $detail = ''
        if ($kind -eq 'replace') {
            $reason = $change['action_reason'] ?? 'unspecified'
            $paths = @($change.change['replace_paths'] | ForEach-Object { (@($_) | ForEach-Object { "$_" }) -join '.' }) -join ', '
            $detail = " (reason: $reason$(if ($paths) { "; forced by: $paths" }))"
        }
        Write-Host ('  {0,-8} {1}{2}' -f $kind, $change.address, $detail)
    }
}

# A replacement keeps the data when the provider leaves the volumes in place
# (remove_volumes = false), or when the container has none to remove: no planned
# mount or volume and no live mount (Caddy, whose image declares no VOLUME).
function Test-ContainerKeepsVolumes($Before, $After, [int] $LiveMounts) {
    if ($Before['remove_volumes'] -eq $false -and $After['remove_volumes'] -eq $false) { return $true }
    $planned = @(foreach ($side in $Before, $After) {
        foreach ($key in 'mounts', 'volumes') { @($side[$key]) | Where-Object { $_ } }
    })
    return $planned.Count -eq 0 -and $LiveMounts -eq 0
}

# The data volumes a container mounts must survive its replacement unchanged;
# bind mounts (the read-only credential directory) may be added or changed.
function Test-SameVolumeMounts($Before, $After) {
    $volumes = {
        param($Side)
        @(
            $Side['mounts'] | Where-Object { $_ -and $_.type -eq 'volume' } | ForEach-Object { "$($_.source)=$($_.target)" }
            $Side['volumes'] | Where-Object { $_ -and $_['volume_name'] } | ForEach-Object { "$($_.volume_name)=$($_.container_path)" }
        ) | Sort-Object -CaseSensitive -Unique
    }
    ((& $volumes $Before) -join ';') -ceq ((& $volumes $After) -join ';')
}

# Refuses any plan that deletes or replaces a volume or the network, and returns
# the other deleting changes (container replacements) for the caller to judge.
# An image replacement passes: it holds no data and keep_locally leaves the old
# image on disk, so a new image pin (or PostgreSQL major) does not block DEV.
function Assert-PlanSafety($Plan, [string] $AllowedReplacement) {
    $deleting = @()
    foreach ($change in Get-ResourceChanges $Plan) {
        if ('delete' -notin $change.change.actions -or $change.type -eq 'docker_image') { continue }
        if ($change.type -in @('docker_volume', 'docker_network')) {
            throw "The plan would $(Get-ChangeKind $change) $($change.address). The wrapper never removes the persistent volumes or the network; inspect the configuration and Docker state first."
        }
        $deleting += $change
    }
    if (-not $AllowedReplacement) { return , $deleting }

    $target = @(Get-ResourceChanges $Plan | Where-Object address -CEQ $AllowedReplacement)
    if ($target.Count -ne 1 -or -not (Test-Replacement $target[0])) {
        throw "The plan does not replace $AllowedReplacement."
    }
    $others = @(Get-ResourceChanges $Plan | Where-Object { $_.address -cne $AllowedReplacement -and $_.type -ne 'docker_image' })
    if ($others.Count) {
        throw "The plan also changes $(@($others.address) -join ', '). Reconcile those first; infra:replace changes one container only."
    }
    $before = $target[0].change.before
    $after = $target[0].change.after
    if ($target[0].type -ne 'docker_container') { throw "$AllowedReplacement is not a container." }
    $liveMounts = [int] (Invoke-Docker container inspect --format '{{len .Mounts}}' $before['name'])
    if (-not (Test-ContainerKeepsVolumes $before $after $liveMounts)) {
        throw "$AllowedReplacement must be a container that keeps its volumes (remove_volumes = false) or has none."
    }
    if (-not (Test-SameVolumeMounts $before $after)) {
        throw "Replacing $AllowedReplacement would change its volume mounts."
    }
    return , @()
}

function Assert-PlannedResources($Plan) {
    $existing = @{
        docker_container = @(Invoke-Docker container ls --all --format '{{.Names}}')
        docker_network = @(Invoke-Docker network ls --format '{{.Name}}')
        docker_volume = @(Invoke-Docker volume ls --format '{{.Name}}')
    }
    $published = @(foreach ($id in @(Invoke-Docker ps --quiet)) {
        $bindings = Invoke-Docker container inspect --format '{{json .HostConfig.PortBindings}}' $id |
            ConvertFrom-Json -AsHashtable
        if ($bindings) { $bindings.Values | ForEach-Object { $_ } }
    })
    foreach ($resource in $Plan['resource_changes']) {
        if ('create' -notin $resource.change.actions) { continue }
        $replacing = Test-Replacement $resource
        $name = $resource.change.after.name
        if ($existing.ContainsKey($resource.type) -and $name -in $existing[$resource.type]) {
            if (-not $replacing) {
                throw "Docker resource $name already exists outside this plan."
            }
            # A replacement recreates the tracked object under the same name.
            $actualId = Invoke-Docker container inspect --format '{{.Id}}' $name
            if ($resource.type -ne 'docker_container' -or $actualId -ne $resource.change.before.id) {
                throw "Docker resource $name is not the object Terraform tracks for $($resource.address)."
            }
        }
        if ($resource.type -ne 'docker_container') { continue }
        $heldByReplaced = @(if ($replacing) { $resource.change.before['ports'] | ForEach-Object { "$($_.ip):$($_.external)" } })
        foreach ($mapping in $resource.change.after.ports) {
            if ("$($mapping.ip):$($mapping.external)" -in $heldByReplaced) { continue }
            $address = [Net.IPAddress]::Parse($mapping.ip)
            if (-not [Net.IPAddress]::IsLoopback($address) -or $mapping.protocol -ne 'tcp') {
                throw "Unexpected host port binding on $($resource.address)."
            }
            if (@($published | Where-Object {
                $_.HostPort -eq $mapping.external -and $_.HostIp -in @('', '0.0.0.0', '::', $mapping.ip)
            }).Count) {
                throw "Docker is using port $($mapping.external). Choose a free port in local.auto.tfvars.json."
            }
            Assert-FreePort $mapping.ip $mapping.external
        }
    }
}

function Assert-FreePort([string] $Ip, [int] $Number) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse($Ip), $Number)
    try {
        $listener.Server.ExclusiveAddressUse = $true
        $listener.Start()
    } catch {
        throw "Host port ${Ip}:$Number is unavailable. Choose a free port."
    } finally {
        $listener.Stop()
    }
}
