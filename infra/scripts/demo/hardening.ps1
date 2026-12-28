# Effective container hardening of a DEMO instance, compared with what its
# Terraform state declares. Dot-sourced by demo.ps1; the smoke test runs it.
#
# The two engines report the same controls differently: Podman expands
# CapDrop=ALL into its default set (so Podman instances declare that set,
# ADR 0017) and exposes the resulting bounding set, Docker keeps "ALL".
# Checking the running containers proves the controls, whatever the provider
# reads back.

$hardeningFormats = @{
    docker = '{"Name":{{json .Name}},"Privileged":{{json .HostConfig.Privileged}},"CapAdd":{{json .HostConfig.CapAdd}},"CapDrop":{{json .HostConfig.CapDrop}},"ReadonlyRootfs":{{json .HostConfig.ReadonlyRootfs}},"User":{{json .Config.User}},"Memory":{{json .HostConfig.Memory}},"SecurityOpt":{{json .HostConfig.SecurityOpt}},"PortBindings":{{json .HostConfig.PortBindings}},"LogType":{{json .HostConfig.LogConfig.Type}},"Status":{{json .State.Status}}}'
}
$hardeningFormats.podman = $hardeningFormats.docker.Replace('}}}', '}},"BoundingCaps":{{json .BoundingCaps}}}')

# Every docker_container in a `terraform show -json` document, by container name.
function Get-DeclaredContainers($State) {
    $declared = @{}
    $modules = [Collections.Generic.Queue[object]]::new()
    if ($State['values'] -and $State['values']['root_module']) { $modules.Enqueue($State['values']['root_module']) }
    while ($modules.Count) {
        $module = $modules.Dequeue()
        foreach ($resource in @($module['resources'])) {
            if ($resource -and $resource['type'] -ceq 'docker_container' -and $resource['mode'] -ceq 'managed') { $declared[$resource['values']['name']] = $resource['values'] }
        }
        foreach ($child in @($module['child_modules'])) { if ($child) { $modules.Enqueue($child) } }
    }
    $declared
}

# What differs between a container's declared and effective controls, each
# with a severity:
#   critical     a security control is missing; enforced on both engines, whose
#                inspect output reports these fields reliably (privilege, added
#                capabilities, the capability restriction, no-new-privileges,
#                published addresses, read-only root, user).
#   state        a container that must run does not; enforced on both.
#   degraded     the same, for a container the check was told it may find
#                down (-Optional: the slot a recovery leaves); reported only.
#   operational  a resource limit or logging setting differs; reported only.
# The one runtime-specific rule: Podman's restriction is judged by the
# effective bounding set (it reports CapDrop expanded), Docker's by CapDrop
# holding ALL (its inspect output has no bounding set).
function New-Finding([string] $Severity, [string] $Message) { [pscustomobject] @{ Severity = $Severity; Message = $Message } }

function Get-HardeningFindings($Declared, $Effective, [string] $Runtime) {
    $name = $Declared['name']
    $findings = [Collections.Generic.List[object]]::new()
    $critical = { param($Message) $findings.Add((New-Finding critical $Message)) }
    if ($Effective['Privileged']) { & $critical "$name runs privileged" }
    if (@($Effective['CapAdd'] | Where-Object { $_ }).Count) { & $critical "$name adds capabilities $($Effective['CapAdd'] -join ',')" }
    $drop = @($Declared['capabilities'] | Where-Object { $_ } | ForEach-Object { $_['drop'] } | Where-Object { $_ })
    if ($drop.Count) {
        if ($Runtime -eq 'podman') {
            $bounding = @($Effective['BoundingCaps'] | Where-Object { $_ })
            if ($bounding.Count) { & $critical "$name keeps capabilities $($bounding -join ',')" }
        } elseif ('ALL' -cnotin @($Effective['CapDrop'])) { & $critical "$name does not drop ALL capabilities" }
    }
    if ($Declared['read_only'] -and -not $Effective['ReadonlyRootfs']) { & $critical "$name has a writable root filesystem" }
    if ($Declared['user'] -and "$($Effective['User'])" -cne $Declared['user']) { & $critical "$name runs as '$($Effective['User'])', not '$($Declared['user'])'" }
    if (@($Declared['security_opts'] | Where-Object { $_ -like 'no-new-privileges*' }).Count -and
        -not @($Effective['SecurityOpt'] | Where-Object { $_ -like 'no-new-privileges*' -and $_ -notlike '*=false' -and $_ -notlike '*:false' }).Count) {
        & $critical "$name lacks no-new-privileges"
    }
    $declaredIps = @($Declared['ports'] | Where-Object { $_ } | ForEach-Object { $_['ip'] })
    if ($Effective['PortBindings']) {
        foreach ($binding in $Effective['PortBindings'].GetEnumerator()) {
            foreach ($hostPort in @($binding.Value)) {
                if ($hostPort -and "$($hostPort['HostIp'])" -cnotin $declaredIps) { & $critical "$name publishes $($binding.Key) on '$($hostPort['HostIp'])'" }
            }
        }
    }
    if ($Declared['memory'] -and [long] $Effective['Memory'] -ne [long] $Declared['memory'] * 1MB) {
        $findings.Add((New-Finding operational "$name has memory limit $($Effective['Memory']), not $($Declared['memory']) MiB"))
    }
    if ($Declared['log_driver'] -and "$($Effective['LogType'])" -cne $Declared['log_driver']) {
        $findings.Add((New-Finding operational "$name logs with $($Effective['LogType']), not $($Declared['log_driver'])"))
    }
    $findings.ToArray()
}

# Every container the Terraform state declares, checked where it runs. The
# HTTP checks of the smoke test reach only the edge, the slot under test,
# Keycloak and PostgreSQL; the worker, Garage, the other slot and a test
# mailbox are proven running here. Terraform starts every container
# (start = true); one declared with start = false is not expected to run.
function Get-RuntimeHardeningFindings([string[]] $Optional = @()) {
    $declared = Get-DeclaredContainers (Invoke-Terraform show -json | Out-String | ConvertFrom-Json -AsHashtable -Depth 64)
    if (-not $declared.Count) { return @(New-Finding state 'the Terraform state declares no containers') }
    $existing = @(Invoke-Docker container ls --all --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Names}}')
    $present = @($declared.Keys | Where-Object { $_ -cin $existing })
    $effective = @{}
    if ($present.Count) {
        # Splatted: a nested array would reach the engine as one space-joined argument.
        $inspect = @('container', 'inspect', '--format', $hardeningFormats[$runtime.Name]) + $present
        foreach ($line in @(Invoke-Docker @inspect)) {
            if (-not $line) { continue }
            $container = $line | ConvertFrom-Json -AsHashtable
            $effective["$($container['Name'])".TrimStart('/')] = $container
        }
    }
    @(foreach ($name in $declared.Keys | Sort-Object) {
            $severity = if ($name -cin $Optional) { 'degraded' } else { 'state' }
            if (-not $effective.ContainsKey($name)) { New-Finding $severity "$name is declared but does not exist"; continue }
            $status = "$($effective[$name]['Status'])"
            if ($declared[$name]['start'] -ne $false -and $status -cne 'running') { New-Finding $severity "$name is $status, not running" }
            Get-HardeningFindings $declared[$name] $effective[$name] $runtime.Name
        })
}
