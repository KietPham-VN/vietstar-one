# Moves an existing instance onto a network with a dynamic range, or with -Off back onto one without it
# (task demo:network-migrate, vietstar-docs:demo-runbook#network-migration). Dot-sourced by demo.ps1.
#
# The range is a property a network is created with (demo/network.ps1), and an engine removes a network only when
# no container is attached to it. So the network and every container of the instance are replaced, in one Terraform
# plan that may contain nothing else: the volumes and with them the data stay. The instance is down from the stop
# to the smoke test. This is the only action that replaces a network, and it does so only with
# -ConfirmNetworkReplacement; without it the checks run, the plan is shown and nothing is changed.
#
# Everything that can refuse does so before the outage. From then on a record (network-migration.json) names what
# is under way. A failure puts the instance back onto the network it had; where that fails too, or the process was
# killed, the record stays and the next run, in either direction, continues from what is there.

$networkAddress = 'module.network.docker_network.local'

function Get-NetworkLayout([bool] $Range) { if ($Range) { 'with the dynamic range' } else { 'without a dynamic range' } }

# Writes the setting as an instance of that layout has it: one from before the range does not name it.
function Set-DynamicRangeSetting([bool] $Range) {
    $settings = Get-Settings
    if ($Range) { $settings['dynamic_range'] = $true } else { $settings.Remove('dynamic_range') }
    Write-PrivateJson $settingsFile $settings
}

# The instance's volumes as the engine identifies them: a volume that was removed and created again differs.
function Get-VolumeIdentities {
    $names = @(Invoke-Docker volume ls --quiet --filter "label=$instanceLabel=$prefix" | Where-Object { $_ } | Sort-Object)
    if ($names.Count) { @(Invoke-Docker volume inspect --format '{{.Name}} {{.CreatedAt}} {{.Mountpoint}}' @names) }
}

# PostgreSQL's identity of its cluster, given to it when the cluster was created and never again.
function Get-ClusterIdentity {
    "$(@(Invoke-Pg (Get-State) "$prefix-postgres" @('psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', 'select system_identifier from pg_control_system()'))[0])".Trim()
}

function Get-RecordedIds($Document) { @(Get-StateObjects $Document | Where-Object Kind -ne 'volume' | ForEach-Object { $_.Id }) }

# Containers on the instance network, or in the namespace of one that is, which the instance's Terraform state does
# not hold: another stack's (monitoring, a connector) or one started by hand. The plan would not replace them.
function Get-ForeignAttachments($Inventory, [string[]] $Known) {
    $containers = @($Inventory['Containers'] | Where-Object { $_ })
    $members = @($containers | Where-Object { "$($_['Id'])" -cin $Known })
    foreach ($container in @($containers | Where-Object { "$($_['Id'])" -cnotin $Known })) {
        $networks = @(if ($container['Networks']) { $container['Networks'].Keys }) + "$($container['NetworkMode'])"
        $joined = @(Get-JoinedContainer $container | Where-Object { $reference = $_; $members | Where-Object { Test-ContainerReference $reference $_ } })
        if ("$prefix-network" -cin $networks -or $joined.Count) { $container }
    }
}

# What an apply that was killed left behind without recording it: the instance's own containers and network that the
# state does not hold. The next plan would refuse them as unknown. Labels are checked, volumes are never removed.
function Remove-UnrecordedObjects($Inventory, [string[]] $Known) {
    $mine = { param($Object) $labels = Get-ObjectLabels $Object; $labels[$instanceLabel] -ceq $prefix -and $labels[$purposeLabel] -ceq $purpose }
    foreach ($container in @($Inventory['Containers'] | Where-Object { $_ -and "$($_['Id'])" -cnotin $Known })) {
        if (-not (& $mine $container) -or (Get-ObjectLabels $container)['io.vietstar-one.managed-by'] -cne 'terraform') { continue }
        Invoke-Docker rm --force $container['Id'] | Out-Null
        Write-Host "Removed $(Get-ContainerName $container), which the interrupted migration created and did not record."
    }
    foreach ($network in @($Inventory['Networks'] | Where-Object { $_ -and $_['Name'] -ceq "$prefix-network" -and "$($_['Id'])" -cnotin $Known })) {
        if (-not (& $mine $network)) { continue }
        Invoke-Docker network rm $network['Id'] | Out-Null
        Write-Host "Removed network $($network['Name']), which the interrupted migration created and did not record."
    }
}

function Get-PlanChanges($Plan) { @($Plan['resource_changes'] | Where-Object { $_ -and (($_.change.actions -join ',') -notin 'no-op', 'read') }) }

# Plans the instance on a network of that layout into $File: the network and, when it is replaced, every container
# that exists, which Terraform by itself would leave on the old one (they name the network, and its name stays).
# Returns the plan, which may contain nothing else.
function New-NetworkPlan([string] $File, [bool] $Range) {
    $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$File") + (Get-TerraformVarArgs) + "-var=dynamic_range=$("$Range".ToLowerInvariant())"
    $plan = New-Plan $File $options
    if (@(Get-PlanChanges $plan | Where-Object { $_.address -ceq $networkAddress -and 'delete' -in $_.change.actions }).Count) {
        $existing = @($plan['resource_changes'] | Where-Object { $_ -and $_.type -ceq 'docker_container' -and $_.change.before })
        $plan = New-Plan $File ($options + @($existing | ForEach-Object { "-replace=$($_.address)" }))
    }
    Assert-PlanSafety $plan @("^$([regex]::Escape($networkAddress))$", '(^|\.)docker_container\.') -ReplaceNetwork
    Assert-PostgresMajorPlan $plan
    $plan
}

function Use-PlanFile([scriptblock] $Body) {
    $file = Join-Path $privateDir "plan-$([Guid]::NewGuid().ToString('N')).tfplan"
    try { & $Body $file } finally { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file } }
}

function Assert-NoPlannedChange([string] $Problem) {
    Use-PlanFile { param($file)
        $changes = @(Get-PlanChanges (New-Plan $file (@('plan', '-input=false', '-lock-timeout=30s', "-out=$file") + (Get-TerraformVarArgs))))
        if ($changes.Count) { throw "$Problem $(@($changes | ForEach-Object { $_.address }) -join ', ')." }
    }
}

# Checks of an instance that runs, none of which changes anything. Returns the image for the history.
function Assert-MigrationReady($State) {
    if (-not $State) { throw "Instance '$Instance' has no slot state (it predates blue-green slots, or its first deployment did not finish): task demo:up first. Nothing was changed." }
    if (@($State.slots.Values | Where-Object { $_.role -ceq 'candidate' }).Count) { throw 'A deployment is under way or was interrupted (a slot is still a candidate). Finish it with task demo:deploy, or remove the slot with task demo:cleanup -- -Force. Nothing was changed.' }
    $down = @((Get-ContainerNames).Values | Select-Object -Unique | Where-Object { (Get-ContainerState $_) -cne 'running' })
    if ($down.Count) { throw "$($down -join ', ') $(if ($down.Count -eq 1) { 'does' } else { 'do' }) not run. The migration starts from a running instance: task demo:start, then repeat. Nothing was changed." }
    $seen = Get-EdgeRouting
    if ($seen.live -cne $State.active) { throw "Caddy serves slot $($seen.live), but the saved slot state names slot $($State.active): task demo:status shows the instance. Nothing was changed." }
    Assert-NoPlannedChange "The configuration differs from what runs, which the migration would apply unasked. Nothing was changed. Apply it first (task demo:plan shows it):"
    # A fault that is there already would fail the check after the migration, and with it undo it: a second outage.
    try { Invoke-Smoke } catch { throw "The instance does not pass its smoke test before the migration: $($_.Exception.Message) Nothing was changed." }
}

# From what is there to an instance on a network of that layout, checked as after a deployment. The setting follows
# once the plan is accepted. Containers that exist and are at rest are started: where a resumed run finds the
# network in place, no plan does it.
function Set-InstanceNetwork([bool] $Range, $Record) {
    Use-PlanFile { param($file)
        $changes = @(Get-PlanChanges (New-NetworkPlan $file $Range))
        Set-DynamicRangeSetting $Range
        if (-not $changes.Count) { return }
        if (-not $Record['downSince']) { $Record['downSince'] = [DateTime]::UtcNow.ToString('o'); Write-PrivateJson (Get-MigrationFile) $Record }
        Stop-PresentContainers
        Invoke-Terraform apply -input=false -lock-timeout=30s -compact-warnings $file
    }
    $names = Get-ContainerNames
    foreach ($service in Get-ServiceOrder) { if ((Get-ContainerState $names[$service]) -cne 'running') { Invoke-Docker start $names[$service] | Out-Null } }
    $containers = Get-InstanceContainers
    Wait-Healthy (@($containers.Values) + @(Invoke-ExtraContainers start @($containers.Values))) 300
    Initialize-Garage (Get-State) $containers.garage
    Invoke-Smoke
    $Record['backAt'] = [DateTime]::UtcNow

    $volumes = @(Get-VolumeIdentities)
    if (($volumes -join '|') -cne (@($Record['volumes']) -join '|')) { throw "The volumes are not the ones from before: $($volumes -join ', '); expected $(@($Record['volumes']) -join ', ')." }
    $cluster = Get-ClusterIdentity
    if ($cluster -cne $Record['cluster']) { throw "PostgreSQL serves another cluster than before ($cluster, expected $($Record['cluster']))." }
    $created = [bool] @((Get-StateNetwork (Get-WorkspaceDocument))['ipam_config'] | Where-Object { $_ -and $_['ip_range'] }).Count
    if ($created -ne $Range) { throw "The network is one $(Get-NetworkLayout $created)." }
    Assert-NoPlannedChange 'The plan after the migration is not empty:'
}

# Seconds from the first stop to the smoke test that passed.
function Get-Outage($Record) {
    if (-not $Record['downSince']) { return 0 }
    [int] [Math]::Ceiling(($Record['backAt'] - ([DateTime] $Record['downSince']).ToUniversalTime()).TotalSeconds)
}

# demo:stop for an instance that may lack containers.
function Stop-PresentContainers {
    $names = Get-ContainerNames
    $null = Invoke-ExtraContainers stop @($names.Values)
    foreach ($service in @(Get-StopOrder @(Get-ServiceOrder))) { if ((Get-ContainerState $names[$service]) -ceq 'running') { Invoke-Docker stop $names[$service] | Out-Null } }
}

function Invoke-NetworkMigration {
    Assert-Initialized
    $range = -not $Off
    $recordFile = Get-MigrationFile
    $record = if (Test-Path -LiteralPath $recordFile) { Read-Json $recordFile }
    $current = [bool] (Get-Settings)['dynamic_range']
    $document = Get-WorkspaceDocument
    if (-not (Get-StateNetwork $document) -and -not $record) {
        if (-not $ConfirmNetworkReplacement) { Write-Host "Instance '$Instance' has no network yet. With -ConfirmNetworkReplacement its first deployment creates one $(Get-NetworkLayout $range). Nothing was changed."; return }
        Set-DynamicRangeSetting $range
        Write-Host "Instance '$Instance' has no network yet: its first deployment creates one $(Get-NetworkLayout $range)."
        return
    }
    if ($current -eq $range -and -not $record) { Write-Host "Instance '$Instance' is already on a network $(Get-NetworkLayout $range). Nothing was changed."; return }

    # --- Checks: nothing below changes the instance until the outage begins.
    $known = Get-RecordedIds $document
    $inventory = Get-RemovalInventory
    $foreign = @(Get-ForeignAttachments $inventory $known | Where-Object { -not $record -or (Get-ObjectLabels $_)[$instanceLabel] -cne $prefix })
    if ($foreign.Count) {
        throw "$prefix-network cannot be replaced: $(@($foreign | ForEach-Object { Get-ContainerName $_ }) -join ', ') $(if ($foreign.Count -eq 1) { 'is' } else { 'are' }) attached to it or joined to one of its containers, and not part of the instance. Stop and remove that stack first (its owner's decision) and create it again afterwards. Nothing was changed."
    }
    if ($record) { Write-Warning "A network migration that began at $($record['startedAt']) did not finish: continuing from what is there, onto a network $(Get-NetworkLayout $range)." }
    else { Assert-MigrationReady (Get-SlotState) }
    $volumes = @(if ($record) { $record['volumes'] } else { Get-VolumeIdentities })
    if (-not $ConfirmNetworkReplacement) {
        if (-not $record) { Use-PlanFile { param($file) $null = New-NetworkPlan $file $range } }
        Write-Host "Dry run: nothing was changed. The migration replaces the network and every container of $prefix (the instance is down until the smoke test passes) and keeps its $($volumes.Count) volumes: $(@($volumes | ForEach-Object { ($_ -split ' ')[0] }) -join ', ')."
        Write-Host 'Repeat with -ConfirmNetworkReplacement to run it (owner decision on the real DEMO).'
        return
    }
    $image = (Get-Settings).images.backend
    if (-not $record) {
        Use-PlanFile { param($file) $null = New-NetworkPlan $file $range }
        $record = [ordered] @{ startedAt = [DateTime]::UtcNow.ToString('o'); from = $current; to = $range; backup = Invoke-Backup -Label 'pre-network-migration'; cluster = Get-ClusterIdentity; volumes = $volumes }
    } else { Remove-UnrecordedObjects $inventory $known }
    Write-PrivateJson $recordFile $record

    # --- The outage.
    try { Set-InstanceNetwork $range $record }
    catch {
        $failure = $_.Exception.Message
        Restore-InstanceNetwork $record $failure
        Remove-Item -LiteralPath $recordFile
        $layout, $down = (Get-NetworkLayout ([bool] $record['from'])), (Get-Outage $record)
        Add-DemoHistory $image 'network-migration' $record['backup'] @{ status = 'failed'; recovery = 'restored'; network = $layout; outage_seconds = $down }
        throw "The network migration failed: $failure The instance is back on a network $layout, with its volumes, and passed the smoke test; it was down for $down s."
    }
    Remove-Item -LiteralPath $recordFile
    $down = Get-Outage $record
    Add-DemoHistory $image 'network-migration' $record['backup'] @{ status = 'succeeded'; network = (Get-NetworkLayout $range); outage_seconds = $down }
    Write-Host "Instance '$Instance' is on a network $(Get-NetworkLayout $range). Its $(@($record['volumes']).Count) volumes and its database cluster are the ones from before, the smoke test passed and a plan is empty. It was down for $down s."
    Write-Host "Back: task demo:network-migrate -- -Instance $Instance$(if ($range) { ' -Off' }) -ConfirmNetworkReplacement (the same procedure, and an outage again)."
}

function Restore-InstanceNetwork($Record, [string] $Failure) {
    $layout = Get-NetworkLayout ([bool] $Record['from'])
    Write-Warning "The migration failed ($Failure). Returning to a network $layout ..."
    try {
        Remove-UnrecordedObjects (Get-RemovalInventory) (Get-RecordedIds (Get-WorkspaceDocument))
        Set-InstanceNetwork ([bool] $Record['from']) $Record
    } catch {
        throw "The network migration failed: $Failure Returning to a network $layout failed as well: $($_.Exception.Message) The instance is not in order (task demo:status). Its volumes were not touched; the backup is $($Record['backup']). Once the cause is fixed, task demo:network-migrate -- -Instance $Instance -ConfirmNetworkReplacement continues from what is there; with -Off as well, onto a network without the range."
    }
}
