# Effective container hardening of a DEMO instance, compared with what its
# Terraform state declares. Dot-sourced by demo.ps1; the smoke test runs it.
#
# The two engines report the same controls differently: Podman expands
# CapDrop=ALL into its default set (so Podman instances declare that set,
# ADR 0017) and exposes the resulting bounding set, Docker keeps "ALL".
# Checking the running containers proves the controls, whatever the provider
# reads back.

$hardeningFormats = @{
    docker = '{"Name":{{json .Name}},"Privileged":{{json .HostConfig.Privileged}},"CapAdd":{{json .HostConfig.CapAdd}},"CapDrop":{{json .HostConfig.CapDrop}},"ReadonlyRootfs":{{json .HostConfig.ReadonlyRootfs}},"User":{{json .Config.User}},"Memory":{{json .HostConfig.Memory}},"SecurityOpt":{{json .HostConfig.SecurityOpt}},"PortBindings":{{json .HostConfig.PortBindings}},"LogType":{{json .HostConfig.LogConfig.Type}}}'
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

# What differs between a container's declared and effective controls.
function Get-HardeningFindings($Declared, $Effective, [string] $Runtime) {
    $name = $Declared['name']
    $findings = [Collections.Generic.List[string]]::new()
    if ($Effective['Privileged']) { $findings.Add("$name runs privileged") }
    if (@($Effective['CapAdd'] | Where-Object { $_ }).Count) { $findings.Add("$name adds capabilities $($Effective['CapAdd'] -join ',')") }
    $drop = @($Declared['capabilities'] | Where-Object { $_ } | ForEach-Object { $_['drop'] } | Where-Object { $_ })
    if ($drop.Count) {
        if ($Runtime -eq 'podman') {
            $bounding = @($Effective['BoundingCaps'] | Where-Object { $_ })
            if ($bounding.Count) { $findings.Add("$name keeps capabilities $($bounding -join ',')") }
        } elseif ('ALL' -cnotin @($Effective['CapDrop'])) { $findings.Add("$name does not drop ALL capabilities") }
    }
    if ($Declared['read_only'] -and -not $Effective['ReadonlyRootfs']) { $findings.Add("$name has a writable root filesystem") }
    if ($Declared['user'] -and "$($Effective['User'])" -cne $Declared['user']) { $findings.Add("$name runs as '$($Effective['User'])', not '$($Declared['user'])'") }
    if ($Declared['memory'] -and [long] $Effective['Memory'] -ne [long] $Declared['memory'] * 1MB) { $findings.Add("$name has memory limit $($Effective['Memory']), not $($Declared['memory']) MiB") }
    if (@($Declared['security_opts'] | Where-Object { $_ -like 'no-new-privileges*' }).Count -and
        -not @($Effective['SecurityOpt'] | Where-Object { $_ -like 'no-new-privileges*' -and $_ -notlike '*=false' -and $_ -notlike '*:false' }).Count) {
        $findings.Add("$name lacks no-new-privileges")
    }
    $declaredIps = @($Declared['ports'] | Where-Object { $_ } | ForEach-Object { $_['ip'] })
    if ($Effective['PortBindings']) {
        foreach ($binding in $Effective['PortBindings'].GetEnumerator()) {
            foreach ($hostPort in @($binding.Value)) {
                if ($hostPort -and "$($hostPort['HostIp'])" -cnotin $declaredIps) { $findings.Add("$name publishes $($binding.Key) on '$($hostPort['HostIp'])'") }
            }
        }
    }
    if ($Declared['log_driver'] -and "$($Effective['LogType'])" -cne $Declared['log_driver']) { $findings.Add("$name logs with $($Effective['LogType']), not $($Declared['log_driver'])") }
    $findings.ToArray()
}

function Get-RuntimeHardeningFindings {
    $declared = Get-DeclaredContainers (Invoke-Terraform show -json | Out-String | ConvertFrom-Json -AsHashtable -Depth 64)
    if (-not $declared.Count) { return @('the Terraform state declares no containers') }
    $effective = @{}
    # Splatted: a nested array would reach the engine as one space-joined argument.
    $inspect = @('container', 'inspect', '--format', $hardeningFormats[$runtime.Name]) + @($declared.Keys)
    foreach ($line in @(Invoke-Docker @inspect)) {
        if (-not $line) { continue }
        $container = $line | ConvertFrom-Json -AsHashtable
        $effective["$($container['Name'])".TrimStart('/')] = $container
    }
    @(foreach ($name in $declared.Keys | Sort-Object) {
            if (-not $effective.ContainsKey($name)) { "$name is declared but not running"; continue }
            Get-HardeningFindings $declared[$name] $effective[$name] $runtime.Name
        })
}
