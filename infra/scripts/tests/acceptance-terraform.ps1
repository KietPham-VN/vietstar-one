# Terraform for the acceptance tests, as a function named like the executable
# (see acceptance-engine.ps1): a plan is the difference between what the
# variable files ask for and what its state and the engine hold, shaped as
# terraform show -json gives it, and an apply carries that plan out on the
# engine stand-in. Dot-sourced by acceptance-fixture.ps1.

# What the configuration declares for these variables: address, type, name and, where a release decides it, image.
function Get-FakeDeclared($Variables, [string[]] $Targets) {
    $name = $Variables['name_prefix']
    $declared = [Collections.Generic.List[hashtable]]::new()
    $add = { param($Address, $Type, $Object, $Image) $declared.Add(@{ Address = $Address; Type = $Type; Name = $Object; Image = $Image }) }
    & $add 'module.network.docker_network.local' 'docker_network' "$name-network"
    $declared[-1].Range = [bool] $Variables['dynamic_range']
    & $add 'module.postgres.docker_volume.data' 'docker_volume' "$name-postgres-data"
    & $add 'module.garage.docker_volume.data' 'docker_volume' "$name-garage-data"
    & $add 'module.postgres.docker_container.postgres' 'docker_container' "$name-postgres"
    & $add 'module.network.docker_container.pod' 'docker_container' "$name-app"
    & $add 'module.garage.docker_container.garage' 'docker_container' "$name-garage"
    $images = $Variables['images']
    if ($images) {
        & $add 'module.keycloak.docker_container.keycloak' 'docker_container' "$name-keycloak" $images['keycloak']
        & $add 'module.backend.docker_container.worker' 'docker_container' "$name-worker" $images['backend']
        & $add 'module.edge.docker_container.caddy' 'docker_container' "$name-caddy"
    }
    $slots = $Variables['slots']
    foreach ($slot in @(if ($slots) { $slots.Keys })) {
        & $add "module.backend.docker_container.server[`"$slot`"]" 'docker_container' "$name-server-$slot" $slots[$slot]['backend']
        & $add "module.web.docker_container.web[`"$slot`"]" 'docker_container' "$name-web-$slot" $slots[$slot]['web']
    }
    if (-not $Targets.Count) { return $declared }
    @($declared | Where-Object { $address = $_.Address; $Targets | Where-Object { $address.StartsWith("$_.") } })
}

function New-FakeChange($Declared, [string[]] $Actions, $Before) {
    $after = if ('create' -in $Actions -or 'update' -in $Actions) { @{ name = $Declared.Name; image = $Declared.Image; healthcheck = $null } }
    if ($after -and $Declared.Contains('Range')) { $after.range = $Declared.Range }
    @{ address = $Declared.Address; type = $Declared.Type; name = ($Declared.Address -split '\.')[-1]; change = @{ actions = $Actions; before = $Before; after = $after } }
}

function Get-FakePlan($Variables, [string[]] $Targets, [string[]] $Replace) {
    $declared = @(Get-FakeDeclared $Variables $Targets)
    $changes = [Collections.Generic.List[hashtable]]::new()
    foreach ($item in $declared) {
        $known = $fx.tfState.Contains($item.Address)
        if ($item.Type -ne 'docker_container') {
            if (-not $known) { $changes.Add((New-FakeChange $item @('create'))) }
            # As the provider plans it: a network is replaced when its range changes, never updated.
            elseif ($item.Type -eq 'docker_network' -and $item.Range -ne $fx.networkRange) { $changes.Add((New-FakeChange $item @('delete', 'create') @{ name = $item.Name })) }
            continue
        }
        $container = $fx.containers[$item.Name]
        $before = if ($container) { @{ name = $item.Name; image = $container.Image; healthcheck = $null } }
        # Not in the state, or in the state and gone from the engine (the provider's refresh): created.
        if (-not $known -or -not $container) { $changes.Add((New-FakeChange $item @('create'))) }
        elseif ($item.Address -in $Replace -or ($item.Image -and $container.Image -cne $item.Image)) { $changes.Add((New-FakeChange $item @('delete', 'create') $before)) }
        elseif ($container.Status -ne 'running') { $changes.Add((New-FakeChange $item @('update') $before)) }
        else { $changes.Add((New-FakeChange $item @('no-op') $before)) }
    }
    if (-not $Targets.Count) {
        foreach ($address in @($fx.tfState.Keys | Where-Object { $_ -notin @($declared | ForEach-Object { $_.Address }) })) {
            $gone = @{ Address = $address; Type = "docker_$(if ($address -match 'docker_(\w+)') { $Matches[1] })"; Name = $fx.tfState[$address]; Image = $null }
            $changes.Add((New-FakeChange $gone @('delete') @{ name = $gone.Name; healthcheck = $null }))
        }
    }
    $changes
}

# The order of an apply. A network is replaced as Terraform does it: what is on it is removed first and created again
# last, and what shares the pod's namespace is removed before the pod.
function Get-FakeSteps($Changes) {
    $network = $Changes | Where-Object { $_.type -eq 'docker_network' -and 'delete' -in $_.change.actions -and 'create' -in $_.change.actions }
    if (-not $network) { return $Changes }
    $half = { param($Change, $Action) @{ address = $Change.address; type = $Change.type; change = @{ actions = @($Action); before = $Change.change.before; after = $(if ($Action -eq 'create') { $Change.change.after }) } } }
    $containers = @($Changes | Where-Object { $_.type -eq 'docker_container' })
    $containers | Where-Object { 'delete' -in $_.change.actions } | Sort-Object -Stable { "$($fx.containers[$_.change.before.name].NetworkMode)" -notlike 'container:*' } | ForEach-Object { & $half $_ 'delete' }
    & $half $network 'delete'
    & $half $network 'create'
    $Changes | Where-Object { $_.type -notin 'docker_container', 'docker_network' }
    $containers | Where-Object { 'create' -in $_.change.actions } | ForEach-Object { & $half $_ 'create' }
}

# Carries a plan out; $fx.interrupt stops one apply after some of its changes, as an interrupted apply does.
function Invoke-FakeApply($Changes) {
    $fx.applies++
    $Changes = @(Get-FakeSteps @($Changes | Where-Object { ($_.change.actions -join ',') -ne 'no-op' }))
    $limit = if ($fx.interrupt -and $fx.interrupt.Apply -eq $fx.applies) { $fx.interrupt.After } else { -1 }
    $done = 0
    foreach ($change in $Changes) {
        if ($limit -ge 0 -and $done -ge $limit) { return "Error: the apply was interrupted after $done of $($Changes.Count) changes" }
        $done++
        $actions, $address = $change.change.actions, $change.address
        $name = if ($change.change.after) { $change.change.after.name } else { $change.change.before.name }
        if ($change.type -ne 'docker_container') {
            $list = $fx[$(if ($change.type -eq 'docker_volume') { 'volumes' } else { 'networks' })]
            if ('create' -in $actions) {
                $list.Add($name); $fx.tfState[$address] = $name; $fx.effects.Add("create $name")
                if ($change.type -eq 'docker_network') { $fx.networkRange = $change.change.after.range; $fx.networkId = ('{0:x}' -f ++$fx.serial).PadLeft(64, 'e') }
                else { $fx.volumeBirth[$name] = "created-$((++$fx.serial))" }
            } else {
                # Like Podman's Docker API, which removes a network under a container that is attached to it.
                $null = $list.Remove($name); $fx.tfState.Remove($address); $fx.effects.Add("remove $name")
            }
            continue
        }
        $kind = if ('delete' -in $actions -and 'create' -in $actions) { 'replace' } elseif ('delete' -in $actions) { 'remove' } elseif ('create' -in $actions) { 'create' } else { 'start' }
        if ($kind -in 'remove', 'replace' -and (Get-FakeDependents $name)) { return "Error: unable to remove container $($name): $(Get-FakeDependents $name)" }
        $holder = if ($name -ceq "$prefix-caddy" -and $kind -ne 'remove') { $fx.containers.Values | Where-Object { $_.Address -cmatch '\.10$' } | Select-Object -First 1 }
        # The harder of two outcomes: the container exists, did not start and is not in the state.
        if ($holder) { $fx.containers.Remove($name); $fx.tfState.Remove($address); Add-FakeContainer $name $change.change.after.image 'created'; return "Error: unable to start container ${name}: address $($holder.Address) is already in use" }
        $fx.effects.Add("$kind $name")
        if ($kind -eq 'start') { $fx.containers[$name].Status = 'running'; continue }
        $fx.containers.Remove($name)
        if ($kind -eq 'remove') { $fx.tfState.Remove($address); continue }
        Add-FakeContainer $name $change.change.after.image
        $fx.tfState[$address] = $name
    }
}

# The state as terraform show -json prints it, as far as the scripts read it: networks and containers by ID.
function Get-FakeState {
    if (-not $fx.tfState.Count) { return @{ format_version = '1.0' } }
    $modules = foreach ($address in $fx.tfState.Keys) {
        if ($address -notmatch '^(module\.\w+)\.(docker_\w+)\.') { continue }
        $module, $type, $name = $Matches[1], $Matches[2], $fx.tfState[$address]
        $values = @{ name = $name; id = $(switch ($type) { 'docker_network' { $fx.networkId } 'docker_container' { $fx.containers[$name]?.Id ?? "gone-$name" } default { $name } }) }
        if ($type -eq 'docker_network') { $values.ipam_config = @(@{ ip_range = $(if ($fx.networkRange) { '172.31.251.128/25' } else { '' }) }) }
        @{ address = $module; resources = @(@{ address = $address; mode = 'managed'; type = $type; values = $values }) }
    }
    @{ format_version = '1.0'; values = @{ root_module = @{ child_modules = @($modules) } } }
}

function terraform {
    $argv = @($args | ForEach-Object { "$_" } | Where-Object { $_ -notlike '-chdir=*' })
    $verb = $argv[0]
    $targets = @($argv | Where-Object { $_ -like '-target=*' } | ForEach-Object { $_.Substring(8) })
    $line = "terraform $(@($argv | Where-Object { -not $_.StartsWith('-') -or $_ -like '-target=*' } | ForEach-Object { Split-Path -Leaf $_ }) -join ' ')"
    if ($verb -in 'plan', 'apply') { $line = "terraform $verb$(if ($targets.Count) { ' storage' })" }
    $fx.log.Add($line)
    $failure = Get-FakeFault $line
    if ($failure) { return Complete-Fake 1 @() "Error: $failure" }
    switch ($verb) {
        { $_ -in 'init', 'validate' } { Complete-Fake 0 @() }
        'workspace' {
            if ($argv[1] -eq 'list') { return Complete-Fake 0 (@('* default') + @($fx.workspaces | ForEach-Object { "  $_" })) }
            if ($argv[1] -eq 'new') { $fx.workspaces.Add($argv[-1]) }
            Complete-Fake 0 @()
        }
        'plan' {
            $variables = @{}
            foreach ($file in @($argv | Where-Object { $_ -like '-var-file=*' } | ForEach-Object { $_.Substring(10) })) {
                $values = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable
                foreach ($key in $values.Keys) { $variables[$key] = $values[$key] }
            }
            $out = @($argv | Where-Object { $_ -like '-out=*' })[0].Substring(5)
            foreach ($item in @($argv | Where-Object { $_ -like '-var=dynamic_range=*' })) { $variables['dynamic_range'] = $item.EndsWith('=true') }
            $replace = @($argv | Where-Object { $_ -like '-replace=*' } | ForEach-Object { $_.Substring(9) })
            $fx.plans[$out] = @(Get-FakePlan $variables $targets $replace)
            [IO.File]::WriteAllText($out, 'plan')
            Complete-Fake 0 @("Plan: $($fx.plans[$out].Count) to change.")
        }
        'show' {
            if ($argv[-1] -eq '-json') { return Complete-Fake 0 @(ConvertTo-Json -InputObject (Get-FakeState) -Compress -Depth 12) }
            if (-not $fx.plans.ContainsKey($argv[-1])) { throw "acceptance terraform: the stand-in shows saved plans only, not '$($argv -join ' ')'." }
            Complete-Fake 0 @(ConvertTo-Json -InputObject @{ format_version = '1.2'; resource_changes = @($fx.plans[$argv[-1]]) } -Compress -Depth 12)
        }
        'apply' {
            $changes = $fx.plans[$argv[-1]]
            if ($null -eq $changes) { throw "acceptance terraform: apply of a plan that was never made ($($argv[-1]))." }
            $count = @($changes | Where-Object { ($_.change.actions -join ',') -ne 'no-op' }).Count
            $fx.effects.Add("apply$(if ($count) { " $count" })")
            $failure = Invoke-FakeApply $changes
            if ($failure) { return Complete-Fake 1 @() $failure }
            Complete-Fake 0 @('Apply complete!')
        }
        'output' { Complete-Fake 0 @('{}') }
        default { throw "acceptance terraform: the stand-in has no '$($argv -join ' ')'." }
    }
}
