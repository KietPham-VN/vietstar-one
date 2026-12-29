# Removing a verification instance. Dot-sourced by demo/runtime.ps1; reads
# demo.ps1's $Instance, $purpose, $prefix, $privateDir, $settingsFile,
# $demoDir and $ConfirmRemove.
#
# Two phases. The preflight inspects every container, volume and network of
# the engine and refuses, before anything is deleted, when the instance is not
# cleanly separable: an object named like it without its labels, an object of
# it labelled for another purpose, a container outside it that joins one of
# its namespaces, mounts one of its volumes or is attached to its network, or
# one of its containers that joins a container outside it. Only then are its
# objects deleted, by ID and after a fresh label check, then its Terraform
# workspace, and its private directory last: until everything else is gone it
# keeps the runtime record, the settings and the record of what was deleted
# that a retry needs. The engine must be the one the Terraform state
# describes (demo/ownership.ps1): an empty inventory is not a reason to
# forget what the state records.

$instanceLabel = 'io.vietstar-one.instance'
$purposeLabel = 'io.vietstar-one.purpose'

function Get-ContainerName($Inspected) { "$($Inspected['Name'])".TrimStart('/') }

# The containers whose network, PID, IPC or UTS namespace a container joins.
function Get-JoinedContainer($Inspected) {
    @('NetworkMode', 'PidMode', 'IpcMode', 'UtsMode' | ForEach-Object { "$($Inspected[$_])" } | Where-Object { $_ -like 'container:*' } | ForEach-Object { $_.Substring(10) } | Select-Object -Unique)
}

function Get-ObjectLabels($Object) { if ($Object['Labels']) { $Object['Labels'] } else { @{} } }

# A reference to a container from NetworkMode: its exact name, or a prefix of
# at least 12 hex digits of its ID.
function Test-ContainerReference([string] $Reference, $Container) {
    $Reference -ceq (Get-ContainerName $Container) -or
    ($Reference -cmatch '^[0-9a-f]{12,}$' -and "$($Container['Id'])".StartsWith($Reference))
}

# What can be deleted, in order, or a refusal. $Inventory holds every
# container, volume and network of the engine (Get-RemovalInventory).
function Get-RemovalPlan($Inventory) {
    $owned = @{}
    foreach ($kind in 'Containers', 'Volumes', 'Networks') {
        $owned[$kind] = [Collections.Generic.List[object]]::new()
        foreach ($object in @($Inventory[$kind] | Where-Object { $_ })) {
            $name = if ($kind -eq 'Containers') { Get-ContainerName $object } else { "$($object['Name'])" }
            $labels = Get-ObjectLabels $object
            $label = $labels[$instanceLabel]
            if ($label -ceq $prefix) {
                if ($labels[$purposeLabel] -cne 'verify') { throw "Refusing to remove $($prefix): $name carries its instance label with purpose '$($labels[$purposeLabel])', not verify." }
                $owned[$kind].Add($object)
            } elseif (-not $label -and ($name -ceq $prefix -or $name.StartsWith("$prefix-"))) {
                throw "Refusing to remove $($prefix): $name is named like it but has no $instanceLabel label. Inspect it, and remove it by hand if it belongs to the instance."
            }
        }
    }
    $members = $owned['Containers']
    $volumeNames = @($owned['Volumes'] | ForEach-Object { "$($_['Name'])" })
    $networkNames = @($owned['Networks'] | ForEach-Object { "$($_['Name'])" })
    $memberIds = @($members | ForEach-Object { "$($_['Id'])" })
    foreach ($container in @($Inventory['Containers'] | Where-Object { $_ -and "$($_['Id'])" -cnotin $memberIds })) {
        $name = Get-ContainerName $container
        foreach ($joined in @(Get-JoinedContainer $container)) {
            if (@($members | Where-Object { Test-ContainerReference $joined $_ }).Count) { throw "Refusing to remove $($prefix): $name, which is not part of it, joins a namespace of $joined." }
        }
        foreach ($mount in @($container['Mounts'] | Where-Object { $_ })) {
            if ("$($mount['Type'])" -eq 'volume' -and "$($mount['Name'])" -cin $volumeNames) {
                throw "Refusing to remove $($prefix): $name, which is not part of it, mounts volume $($mount['Name'])."
            }
        }
        $attached = @(if ($container['Networks']) { $container['Networks'].Keys }) + @("$($container['NetworkMode'])")
        foreach ($network in @($attached | Where-Object { $_ -cin $networkNames } | Select-Object -Unique)) {
            throw "Refusing to remove $($prefix): $name, which is not part of it, is attached to network $network."
        }
    }
    foreach ($container in $members) {
        foreach ($joined in @(Get-JoinedContainer $container)) {
            if (-not @($members | Where-Object { Test-ContainerReference $joined $_ }).Count) { throw "Refusing to remove $($prefix): its container $(Get-ContainerName $container) joins $joined, which is not part of it." }
        }
    }
    # Dependents first: Podman refuses to remove a container others join.
    $remaining = [Collections.Generic.List[object]]::new()
    foreach ($container in $members) { $remaining.Add($container) }
    $order = [Collections.Generic.List[object]]::new()
    while ($remaining.Count) {
        $joinedNow = @($remaining | ForEach-Object { Get-JoinedContainer $_ } | Where-Object { $_ })
        $free = @($remaining | Where-Object { $candidate = $_; -not @($joinedNow | Where-Object { Test-ContainerReference $_ $candidate }).Count })
        if (-not $free.Count) { throw "Refusing to remove $($prefix): its containers join each other in a cycle." }
        foreach ($container in $free) { $order.Add([ordered] @{ Id = "$($container['Id'])"; Name = Get-ContainerName $container }); $null = $remaining.Remove($container) }
    }
    [ordered] @{
        Containers = $order.ToArray()
        Volumes = $volumeNames
        Networks = @($owned['Networks'] | ForEach-Object { [ordered] @{ Id = "$($_['Id'])"; Name = "$($_['Name'])" } })
    }
}

# Only the fields removal needs, one JSON object per line: both engines'
# templates name them alike, unlike their full inspect documents.
$inspectFormats = @{
    container = '{"Name":{{json .Name}},"NetworkMode":{{json .HostConfig.NetworkMode}},"PidMode":{{json .HostConfig.PidMode}},"IpcMode":{{json .HostConfig.IpcMode}},"UtsMode":{{json .HostConfig.UTSMode}},"Labels":{{json .Config.Labels}},"Mounts":{{json .Mounts}},"Networks":{{json .NetworkSettings.Networks}}}'
    volume = '{"Name":{{json .Name}},"Labels":{{json .Labels}}}'
    network = '{"Name":{{json .Name}},"Labels":{{json .Labels}}}'
}
$listFormats = [ordered] @{
    Containers = @('container', 'ls', '--all', '--no-trunc', '--format', '{{.ID}} {{.Names}}')
    Volumes = @('volume', 'ls', '--format', '{{.Name}} {{.Name}}')
    Networks = @('network', 'ls', '--no-trunc', '--format', '{{.ID}} {{.Name}}')
}

# Every container (stopped ones too), volume and network of the engine, with
# full IDs from ls: Docker's inspect templates call the field Id, Podman's ID.
function Get-RemovalInventory {
    $inventory = @{}
    foreach ($kind in $listFormats.Keys) {
        $listArgs = $listFormats[$kind]
        $ids = [ordered] @{}
        foreach ($line in @(Invoke-Docker @listArgs)) {
            $id, $name = "$line".Trim() -split ' ', 2
            if ($id) { $ids[$name] = $id }
        }
        $inventory[$kind] = @(if ($ids.Count) {
                $inspectArgs = @($listArgs[0], 'inspect', '--format', $inspectFormats[$listArgs[0]]) + @($ids.Keys)
                Invoke-Docker @inspectArgs | Where-Object { $_ } | ForEach-Object {
                    $object = $_ | ConvertFrom-Json -AsHashtable
                    $object['Id'] = $ids["$($object['Name'])".TrimStart('/')]
                    $object
                }
            })
    }
    $inventory
}

# Deletes one object after checking, by its ID, that it still carries this
# instance's labels: nothing that replaced it in the meantime is touched.
function Remove-InstanceObject([string] $Kind, [string] $Id, [string] $Name) {
    $format = if ($Kind -eq 'container') { '{{json .Config.Labels}}' } else { '{{json .Labels}}' }
    $labels = (Invoke-Docker $Kind inspect --format $format $Id | Out-String | ConvertFrom-Json -AsHashtable) ?? @{}
    if ($labels[$instanceLabel] -cne $prefix -or $labels[$purposeLabel] -cne 'verify') { throw "Refusing to remove $Name ($Id): its labels changed since the preflight." }
    if ($Kind -eq 'container') { Invoke-Docker rm --force $Id | Out-Null } else { Invoke-Docker $Kind rm $Id | Out-Null }
    Add-RemovalJournal $Id
}

# The instance's Terraform workspace when it exists, whether its state holds
# resources and the engine objects it records; refuses a state that declares
# containers of another prefix.
function Get-InstanceWorkspace {
    if ($Instance -cnotin @(Get-TerraformWorkspaces)) { return $null }
    $document = Get-WorkspaceDocument
    $names = @((Get-DeclaredContainers $document).Keys)
    $foreign = @($names | Where-Object { -not "$_".StartsWith("$prefix-") })
    if ($foreign.Count) { throw "Refusing to remove $($prefix): workspace $Instance declares containers of another prefix ($($foreign -join ', '))." }
    [ordered] @{ Name = $Instance; Resources = [bool] ($document -and $document['values']); Objects = @(Get-StateObjects $document) }
}

function Remove-InstanceWorkspace($Workspace) {
    if ($Workspace['Name'] -ceq 'default') { throw 'Refusing to delete the default Terraform workspace.' }
    Assert-TerraformResult (Invoke-TerraformCapture @('workspace', 'select', 'default')) 'terraform workspace select default'
    # The state still lists the objects deleted above; an empty one needs no force.
    $deleteArgs = @('workspace', 'delete') + @(if ($Workspace['Resources']) { '-force' }) + @($Workspace['Name'])
    Assert-TerraformResult (Invoke-TerraformCapture $deleteArgs) "terraform workspace delete $($Workspace['Name'])"
    if ($Workspace['Name'] -cin @(Get-TerraformWorkspaces)) { throw "terraform reported workspace $($Workspace['Name']) deleted, but it is still listed." }
}

# Removes a verification instance entirely. Never the real demo. Safe to
# repeat after a failure: what is already gone is skipped.
function Invoke-RemoveInstance {
    if ($Instance -ceq 'default' -or $purpose -ne 'verify' -or $prefix -cne "vietstar-one-demo-$Instance") { throw 'Only verification instances can be removed with this command.' }
    if (-not $ConfirmRemove) { throw "This deletes every container, volume and the network of $prefix and its private state. Repeat with -ConfirmRemove." }
    if (Test-Path -LiteralPath $settingsFile) {
        $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json -AsHashtable
        if ($settings['name_prefix'] -cne $prefix -or $settings['instance_purpose'] -cne 'verify') {
            throw "Refusing to remove $($prefix): $settingsFile describes '$($settings['name_prefix'])' with purpose '$($settings['instance_purpose'])'."
        }
    }
    Connect-StateBackend
    $workspace = Get-InstanceWorkspace
    $basis = Assert-EngineOwnership $(if ($workspace) { $workspace['Objects'] }) -Removal
    $plan = Get-RemovalPlan (Get-RemovalInventory)
    # Labels are not proof: another engine's instance of the same name carries the same ones. Objects are
    # deleted only on the engine the state proves. Without that proof (no workspace, an empty state, or a state
    # whose objects an earlier attempt removed) there must be nothing left to delete, or the operator confirms.
    $found = $plan.Containers.Count + $plan.Volumes.Count + $plan.Networks.Count
    if ($basis -in 'none', 'removed' -and $found -and -not $ConfirmEngineReplaced) {
        $why = if ($basis -eq 'removed') { 'an earlier removal deleted every object in its Terraform state' } else { "it has no Terraform state that proves $($runtime.Name) at $($runtime.Endpoint) holds it" }
        $names = @(@($plan.Containers | ForEach-Object { $_.Name }) + @($plan.Volumes) + @($plan.Networks | ForEach-Object { $_.Name }) | Select-Object -First 4) -join ', '
        throw "Refusing to remove $($prefix): $why, yet $($runtime.Name) at $($runtime.Endpoint) holds $found object(s) with its labels ($names ...). They may be another engine's instance of the same name. Inspect them, and repeat with -ConfirmEngineReplaced only if they belong to this instance (vietstar-docs:demo-runbook#engine-ownership)."
    }
    foreach ($container in $plan.Containers) { Remove-InstanceObject container $container.Id $container.Name }
    Write-Host "Removed $($plan.Containers.Count) container(s) of $prefix."
    foreach ($volume in $plan.Volumes) { Remove-InstanceObject volume $volume $volume }
    Write-Host "Removed $($plan.Volumes.Count) volume(s) of $prefix."
    foreach ($network in $plan.Networks) { Remove-InstanceObject network $network.Id $network.Name }
    Write-Host "Removed $($plan.Networks.Count) network(s) of $prefix."
    if ($workspace) { Remove-InstanceWorkspace $workspace; Write-Host "Removed Terraform workspace $Instance." }
    if (Test-Path -LiteralPath $privateDir) { Remove-Item -LiteralPath $privateDir -Recurse -Force }
    Write-Host "Verification instance $prefix removed."
}
