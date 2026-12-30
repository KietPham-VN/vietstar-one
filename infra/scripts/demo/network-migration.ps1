# Moves an existing instance onto a network with a dynamic range, or with -Off back onto one without it
# (task demo:network-migrate, vietstar-docs:demo-runbook#network-migration). Dot-sourced by demo.ps1.
#
# The range is a property a network is created with (demo/network.ps1), so the network and every container of the
# instance are replaced, in one Terraform plan that may contain nothing else: the volumes and with them the data stay.
# The instance is down from the stop to the smoke test. This is the only action that replaces a network, and it does
# so only with -ConfirmNetworkReplacement; without it the checks run, the plan is shown and nothing is changed.
#
# A container of another stack on that network must be gone first. The engine does not see to it: Podman's Docker API,
# which Terraform uses, removes a network under a container that is attached to it, and that container then fails at
# its next start. So the migration looks for such containers itself: before anything else, before the stop, between
# the stop and the apply, and once more afterwards for one that came during the apply. It refuses and names them; it
# never disconnects one.
#
# What can refuse does so before the outage. From then on a record (network-migration.json) names what is under way.
# A failure puts the instance back onto the network it had; where that fails too, or the process was killed, the
# record stays and the next run, in either direction, continues from what is there.

$networkAddress = 'module.network.docker_network.local'

function Get-NetworkLayout([bool] $Range) { if ($Range) { 'with the dynamic range' } else { 'without a dynamic range' } }

# Writes the setting as an instance of that layout has it: one from before the range does not name it.
function Set-DynamicRangeSetting([bool] $Range) {
    $settings = Get-Settings
    if ($Range) { $settings['dynamic_range'] = $true } else { $settings.Remove('dynamic_range') }
    Write-PrivateJson $settingsFile $settings
}

# When an engine says something was created, in UTC: Podman prints the time in the zone of the shell that asks.
function ConvertTo-UtcTime([string] $Text) {
    if ($Text -notmatch '^(\S+)[ T](\d\d:\d\d:\d\d(?:\.\d+)?) ?(Z|[+-]\d\d:?\d\d)') { return $Text }
    [DateTimeOffset]::Parse("$($Matches[1])T$($Matches[2])$($Matches[3])", [cultureinfo]::InvariantCulture).UtcDateTime.ToString('o')
}

# The instance's volumes as the engine identifies them: a volume that was removed and created again differs.
function Get-VolumeIdentities {
    $names = @(Invoke-Docker volume ls --quiet --filter "label=$instanceLabel=$prefix" | Where-Object { $_ } | Sort-Object)
    if (-not $names.Count) { return }
    foreach ($line in @(Invoke-Docker volume inspect --format '{{.Name}}|{{.CreatedAt}}|{{.Mountpoint}}' @names)) {
        $name, $created, $mountpoint = "$line" -split '\|', 3
        "$name $(ConvertTo-UtcTime $created) $mountpoint"
    }
}

# PostgreSQL's identity of its cluster, given to it when the cluster was created and never again.
function Get-ClusterIdentity {
    "$(@(Invoke-Pg (Get-State) "$prefix-postgres" @('psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', 'select system_identifier from pg_control_system()'))[0])".Trim()
}

# The record on the disk, not only in the page cache, before the outage it describes: after a power loss it is what
# says that a migration was under way. On Linux sync flushes the directory too, which the rename needs.
function Save-MigrationRecord($Record) {
    $file = Get-MigrationFile
    $first = -not (Test-Path -LiteralPath $file)
    Write-PrivateJson $file $Record
    try {
        $stream = [IO.File]::Open($file, 'Open', 'ReadWrite')
        try { $stream.Flush($true) } finally { $stream.Dispose() }
        if ($IsLinux) { & sync $privateDir; if ($LASTEXITCODE -ne 0) { throw "sync ended with $LASTEXITCODE" } }
    } catch {
        if ($first) { Remove-Item -LiteralPath $file }
        throw "The record $file could not be written to the disk ($_), so the migration does not go on."
    }
}

function Get-RecordedIds($Document) { @(Get-StateObjects $Document | Where-Object Kind -ne 'volume' | ForEach-Object { $_.Id }) }

# A state that lost its content (an empty file reads as an empty state, without an error) knows none of the
# instance's objects: every container would count as left behind, and be removed. The volumes tell, for no plan of
# this wrapper ever removes one.
function Assert-StateHoldsVolumes($Document, [string[]] $Volumes) {
    $held = @(Get-StateObjects $Document | Where-Object Kind -ceq 'volume' | ForEach-Object { $_.Id })
    $missing = @($Volumes | Where-Object { $_ } | ForEach-Object { ($_ -split ' ')[0] } | Where-Object { $_ -cnotin $held })
    if ($missing.Count) { throw "The Terraform state of instance '$Instance' does not hold $($missing -join ', '): it is empty, damaged or another one. Nothing was removed. Restore it first ($(Get-DemoStateFile); Terraform keeps the version before the last in the .backup file beside it): vietstar-docs:demo-runbook#network-migration." }
}

# Containers on the instance network, or in the namespace of one that is, which the instance's Terraform state does
# not hold: another stack's (monitoring, a connector) or one started by hand. The plan would not replace them.
function Get-ForeignAttachments($Inventory, [string[]] $Known) {
    $containers = @($Inventory['Containers'] | Where-Object { $_ })
    # A pod that an interrupted apply created without recording it is the instance's too, and is about to be removed.
    $members = @($containers | Where-Object { "$($_['Id'])" -cin $Known -or (Test-LeftBehind $_ -Container) })
    foreach ($container in @($containers | Where-Object { "$($_['Id'])" -cnotin $Known })) {
        $networks = @(if ($container['Networks']) { $container['Networks'].Keys }) + "$($container['NetworkMode'])"
        $joined = @(Get-JoinedContainer $container | Where-Object { $reference = $_; $members | Where-Object { Test-ContainerReference $reference $_ } })
        if ("$prefix-network" -cin $networks -or $joined.Count) { $container }
    }
}

function Assert-NoForeignAttachment($Foreign, [string] $Outcome) {
    $names = @($Foreign | Where-Object { $_ } | ForEach-Object { Get-ContainerName $_ })
    if ($names.Count) {
        throw "$prefix-network cannot be replaced: $($names -join ', ') $(if ($names.Count -eq 1) { 'is' } else { 'are' }) attached to it or joined to one of its containers, and not part of the instance. Stop and remove that stack first (its owner's decision) and create it again afterwards.$Outcome"
    }
}
function Get-CurrentForeign { Get-ForeignAttachments (Get-RemovalInventory) (Get-RecordedIds (Get-WorkspaceDocument)) }

# An object an apply that was killed can have created without recording it: Terraform's labels for this instance and,
# for a container, a name the instance has. Any other container is somebody's, whatever its labels say.
function Test-LeftBehind($Object, [switch] $Container) {
    $labels = Get-ObjectLabels $Object
    if ($labels[$instanceLabel] -cne $prefix -or $labels[$purposeLabel] -cne $purpose) { return $false }
    -not $Container -or ($labels['io.vietstar-one.managed-by'] -ceq 'terraform' -and
        (Get-ContainerName $Object) -cin (@((Get-ContainerNames).Values) + "$prefix-mailpit" + "$prefix-cloudflared"))
}

function Start-Outage($Record) {
    if (-not $Record['downSince']) { $Record['downSince'] = [DateTime]::UtcNow.ToString('o'); Save-MigrationRecord $Record }
}

# Removes what the state does not hold of those, which the next plan would refuse as unknown: first the containers in
# the namespace of another one, which the engine does not remove before them. Volumes are never removed.
function Remove-UnrecordedObjects($Record) {
    $document = Get-WorkspaceDocument
    Assert-StateHoldsVolumes $document $Record['volumes']
    $known, $inventory = (Get-RecordedIds $document), (Get-RemovalInventory)
    $containers = @($inventory['Containers'] | Where-Object { $_ -and "$($_['Id'])" -cnotin $known -and (Test-LeftBehind $_ -Container) })
    # They can be what serves: the outage begins with the first.
    if ($containers.Count) { Start-Outage $Record }
    foreach ($container in @($containers | Sort-Object -Stable { @(Get-JoinedContainer $_).Count -eq 0 })) {
        Invoke-Docker rm --force $container['Id'] | Out-Null
        Write-Host "Removed $(Get-ContainerName $container), which the interrupted migration created and did not record."
    }
    foreach ($network in @($inventory['Networks'] | Where-Object { $_ -and $_['Name'] -ceq "$prefix-network" -and "$($_['Id'])" -cnotin $known -and (Test-LeftBehind $_) })) {
        Invoke-Docker network rm $network['Id'] | Out-Null
        Write-Host "Removed network $($network['Name']), which the interrupted migration created and did not record."
    }
}

# Without a range the engine can give one of the instance's containers the address that Caddy or the pod asks for by
# name, while that one is away: on a network that stays, it goes on from the last address it gave. A restart asks for
# another one. Not for Garage and the servers: they live in the pod's namespace, and Podman shows the pod's address for
# them. Returns the containers that were restarted.
function Clear-FixedAddresses {
    $fixed = Get-FixedAddresses
    foreach ($container in @((Get-RemovalInventory)['Containers'] | Where-Object { $_ -and (Test-LeftBehind $_ -Container) -and -not @(Get-JoinedContainer $_).Count })) {
        $name = Get-ContainerName $container
        $taken = @(if ($container['Networks']) { $container['Networks'].Values | ForEach-Object { "$($_['IPAddress'])" } }) | Where-Object { $fixed.Contains($_) -and $fixed[$_] -cne $name } | Select-Object -First 1
        if (-not $taken) { continue }
        Write-Host "$name was given $taken, the fixed address of $($fixed[$taken]): restarting it for another one."
        Invoke-Docker restart $name | Out-Null
        $name
    }
}

function Get-PlanChanges($Plan) { @($Plan['resource_changes'] | Where-Object { $_ -and (($_.change.actions -join ',') -notin 'no-op', 'read') }) }

# Plans the instance on a network of that layout into $File: the network and, when it is replaced, every container
# that exists, which Terraform by itself would leave on the old one (they name the network, and its name stays).
# Returns the plan, which may contain nothing else than what a container is made from: a checkout updated since an
# interrupted run can have another image pin, and that run must still be able to end. A new migration is refused then.
function New-NetworkPlan([string] $File, [bool] $Range) {
    $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$File") + (Get-TerraformVarArgs) + "-var=dynamic_range=$("$Range".ToLowerInvariant())"
    $plan = New-Plan $File $options
    if (@(Get-PlanChanges $plan | Where-Object { $_.address -ceq $networkAddress -and 'delete' -in $_.change.actions }).Count) {
        $existing = @($plan['resource_changes'] | Where-Object { $_ -and $_.type -ceq 'docker_container' -and $_.change.before })
        $plan = New-Plan $File ($options + @($existing | ForEach-Object { "-replace=$($_.address)" }))
    }
    Assert-PlanSafety $plan @("^$([regex]::Escape($networkAddress))$", '(^|\.)(docker_container|docker_image|terraform_data)\.') -ReplaceNetwork
    Assert-PostgresMajorPlan $plan
    $plan
}

function Use-PlanFile([scriptblock] $Body) {
    $file = Join-Path $privateDir "plan-$([Guid]::NewGuid().ToString('N')).tfplan"
    try { & $Body $file } finally { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file } }
}

# $Range: the layout the network has, where the setting may already name the other one.
function Assert-NoPlannedChange([string] $Problem, [bool] $Range) {
    Use-PlanFile { param($file)
        $changes = @(Get-PlanChanges (New-Plan $file (@('plan', '-input=false', '-lock-timeout=30s', "-out=$file") + (Get-TerraformVarArgs) + "-var=dynamic_range=$("$Range".ToLowerInvariant())")))
        if ($changes.Count) { throw "$Problem $(@($changes | ForEach-Object { $_.address }) -join ', ')." }
    }
}

function Assert-SlotsSettled($State) {
    if (-not $State) { throw "Instance '$Instance' has no slot state (it predates blue-green slots, or its first deployment did not finish): task demo:up first. Nothing was changed." }
    if (@($State.slots.Values | Where-Object { $_.role -ceq 'candidate' }).Count) { throw 'A deployment is under way or was interrupted (a slot is still a candidate). Finish it with task demo:deploy, or remove the slot with task demo:cleanup -- -Force. Nothing was changed.' }
}

function Get-DownContainers { (Get-ContainerNames).Values | Select-Object -Unique | Where-Object { (Get-ContainerState $_) -cne 'running' } }

# An instance that runs and is in order on a network of that layout; none of the checks changes anything.
function Assert-InstanceInOrder($State, [bool] $Range) {
    $down = @(Get-DownContainers)
    if ($down.Count) { throw "$($down -join ', ') $(if ($down.Count -eq 1) { 'does' } else { 'do' }) not run (task demo:start starts the instance)." }
    $seen = Get-EdgeRouting
    if ($seen.live -cne $State.active) { throw "Caddy serves slot $($seen.live), but the saved slot state names slot $($State.active) (task demo:status shows the instance)." }
    Assert-NoPlannedChange 'The configuration differs from what runs, which the migration would apply unasked; task demo:plan shows it:' $Range
    # A fault that is there already would fail the check after the migration, and with it undo it: a second outage.
    try { Invoke-Smoke } catch { throw "The instance does not pass its smoke test before the migration: $($_.Exception.Message)" }
}

# From what is there to an instance on a network of that layout, checked as after a deployment. The setting follows
# once the plan is accepted. Containers that exist and are at rest are started: where a resumed run finds the
# network in place, no plan does it.
function Set-InstanceNetwork([bool] $Range, $Record) {
    Use-PlanFile { param($file)
        $changes = @(Get-PlanChanges (New-NetworkPlan $file $Range))
        $removed = @($changes | Where-Object { $_.address -ceq $networkAddress -and 'delete' -in $_.change.actions }).Count
        if ($removed) { Assert-NoForeignAttachment (Get-CurrentForeign) }
        Set-DynamicRangeSetting $Range
        if (-not $changes.Count) { return }
        Start-Outage $Record
        Stop-PresentContainers
        if ($removed) { Assert-NoForeignAttachment (Get-CurrentForeign) }
        try { Invoke-Terraform apply -input=false -lock-timeout=30s -compact-warnings $file }
        catch {
            $failure = $_
            $freed = @(if (-not $Range) { try { Clear-FixedAddresses } catch { Write-Warning "Whether a container holds the address of another one is not known: $($_.Exception.Message)" } })
            if (-not $freed.Count) { throw $failure }
            # Once more, for what the taken address kept from being created; a container that was created and did not
            # start may not be recorded.
            Write-Warning "The apply failed: $($failure.Exception.Message) Once more, with the address free."
            Remove-UnrecordedObjects $Record
            if (@(Get-PlanChanges (New-NetworkPlan $file $Range) | Where-Object { $_.address -ceq $networkAddress }).Count) { throw $failure }
            Invoke-Terraform apply -input=false -lock-timeout=30s -compact-warnings $file
        }
    }
    if (-not $Range) { $null = Clear-FixedAddresses }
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
    $created = Test-NetworkRange (Get-StateNetwork (Get-WorkspaceDocument))
    if ($created -ne $Range) { throw "The network is one $(Get-NetworkLayout $created)." }
    Assert-NoPlannedChange 'The plan after the migration is not empty:' $Range
}

# demo:stop for an instance that may lack containers.
function Stop-PresentContainers {
    $names = Get-ContainerNames
    $null = Invoke-ExtraContainers stop @($names.Values)
    foreach ($service in @(Get-StopOrder @(Get-ServiceOrder))) { if ((Get-ContainerState $names[$service]) -ceq 'running') { Invoke-Docker stop $names[$service] | Out-Null } }
}

# Seconds from the first stop to the smoke test that passed.
function Get-Outage($Record) {
    if (-not $Record['downSince']) { return 0 }
    [int] [Math]::Ceiling(($Record['backAt'] - ([DateTime] $Record['downSince']).ToUniversalTime()).TotalSeconds)
}

# Names in $Facts and to the operator what stands on the network from outside the instance, where a migration replaced
# the network. Only a look: the instance is in order, and nothing is undone for it. Where only the record of an earlier
# run is closed ($Earlier), the stack may as well have been created since, on the network that exists.
function Get-LateAttachment($Record, [hashtable] $Facts, [switch] $Earlier) {
    if ((Get-StateNetwork (Get-WorkspaceDocument))['id'] -ceq $Record['network']) { return '' }
    $names = ''
    try { $names = @(Get-CurrentForeign | ForEach-Object { Get-ContainerName $_ }) -join ', ' } catch { Write-Warning "Whether another stack attached itself to $prefix-network meanwhile is not known: $($_.Exception.Message)" }
    if (-not $names) { return '' }
    if ($Earlier) {
        return " ATTENTION: $names is attached to $prefix-network now. If it was there before the interrupted migration replaced the network, it fails at its next start, and its owner must remove and create it again; if it was created since, nothing is to be done."
    }
    $Facts['cut_off'] = $names
    " ATTENTION: $names attached itself to $prefix-network while it was replaced, or later. If it was there before the new one, it runs without a network that exists and fails at its next start: its owner must remove and create it again."
}

# The history entry of a finished run, and only then the end of its record: a kill in between leaves both, never none.
# Returns what the operator is told about the outage and about a container that attached itself during the apply.
function Complete-MigrationRecord($Record, [hashtable] $Facts, [switch] $Resumed) {
    $Facts['outage_seconds'] = Get-Outage $Record
    $said = "it was down for $($Facts['outage_seconds']) s$(if ($Resumed -and $Facts['outage_seconds']) { ', counted from the first stop of the interrupted run' })."
    $said += Get-LateAttachment $Record $Facts
    Add-DemoHistory (Get-Settings).images.backend 'network-migration' $Record['backup'] $Facts
    Remove-Item -LiteralPath (Get-MigrationFile)
    $said
}

function Test-RecordedData($Record) { (@(Get-VolumeIdentities) -join '|') -ceq (@($Record['volumes']) -join '|') -and (Get-ClusterIdentity) -ceq $Record['cluster'] }

function Test-UpgradeSince($Record) {
    $began = ([DateTime] $Record['startedAt']).ToUniversalTime()
    [bool] @(Get-DemoHistory | Where-Object { $_['action'] -cin 'postgres-upgrade', 'postgres-rollback' -and ([DateTime] $_['at']).ToUniversalTime() -gt $began }).Count
}

# Before the record of an earlier run is given up, in either direction: other volumes or another database cluster than
# then are said where the history has a PostgreSQL upgrade or its rollback since, which explains them, and refused
# otherwise. The record stays, for it names the backup, and a new one would take the wrong data as its reference.
function Assert-RecordedData($Record) {
    if (Test-RecordedData $Record) { return }
    if (-not (Test-UpgradeSince $Record)) {
        throw "The volumes or the database cluster are not the ones the migration began with, and no PostgreSQL upgrade since then explains it. Nothing was changed and the record stays. Compare the data with the backup from before the migration ($($Record['backup'])) and restore it if they differ; if the data is right, remove $(Get-MigrationFile) by hand."
    }
    Write-Warning "The volumes or the database cluster are not the ones the migration began with, which a PostgreSQL upgrade since then explains. The backup from before it: $($Record['backup'])."
}

# An earlier run did not finish, but the instance runs in order on the layout that is asked for: only the record is
# left of it.
function Complete-EarlierMigration($Record, [bool] $Range) {
    $layout = Get-NetworkLayout $Range
    if (-not $ConfirmNetworkReplacement) { Write-Host "Dry run: nothing was changed. The instance is in order on a network $layout; with -ConfirmNetworkReplacement the record of the interrupted migration is closed, without an outage."; return }
    Set-DynamicRangeSetting $Range
    $facts = if ($Range -eq [bool] $Record['from']) { @{ status = 'failed'; recovery = 'restored' } } else { @{ status = 'succeeded'; recovery = 'found in order by a later run' } }
    $facts['network'] = $layout
    $late = Get-LateAttachment $Record $facts -Earlier
    Add-DemoHistory (Get-Settings).images.backend 'network-migration' $Record['backup'] $facts
    Remove-Item -LiteralPath (Get-MigrationFile)
    Write-Host "Instance '$Instance' is in order on a network $layout; there was nothing left to do, and the record of the interrupted migration is closed. How long the instance was down then is not known.$late"
}

function Invoke-NetworkMigration {
    Assert-Initialized
    $range = -not $Off
    $recordFile = Get-MigrationFile
    $record = if (Test-Path -LiteralPath $recordFile) {
        # An empty file reads as no record, and would pass for an instance without one.
        try {
            $read = Read-Json $recordFile
            $missing = @('startedAt', 'from', 'to', 'network', 'backup', 'cluster', 'volumes' | Where-Object { -not $read -or -not $read.Contains($_) })
            if ($missing.Count) { throw "it lacks $($missing -join ', ')" }
            $read
        } catch { throw "The record of an interrupted migration, $recordFile, cannot be read ($($_.Exception.Message)). Nothing was changed. The backup from before that migration is the newest one labelled pre-network-migration; how to go on without the record: vietstar-docs:demo-runbook#network-migration." }
    }
    $document = Get-WorkspaceDocument
    # What the network is, not what the settings say: they can be edited, and the plan follows them.
    $current = Test-NetworkRange (Get-StateNetwork $document)
    Assert-StateHoldsVolumes $document @(if ($record) { $record['volumes'] } else { Get-VolumeIdentities })
    if (-not (Get-StateNetwork $document) -and -not $record) {
        if (-not $ConfirmNetworkReplacement) { Write-Host "Instance '$Instance' has no network yet. With -ConfirmNetworkReplacement its first deployment creates one $(Get-NetworkLayout $range). Nothing was changed."; return }
        Set-DynamicRangeSetting $range
        Write-Host "Instance '$Instance' has no network yet: its first deployment creates one $(Get-NetworkLayout $range)."
        return
    }
    if ($current -eq $range -and -not $record) {
        $said = "Instance '$Instance' is already on a network $(Get-NetworkLayout $range)"
        if ([bool] (Get-Settings)['dynamic_range'] -eq $range) { Write-Host "$said. Nothing was changed."; return }
        if (-not $ConfirmNetworkReplacement) { Write-Host "$said, but its settings name the other one: with -ConfirmNetworkReplacement they are corrected, without an outage. Nothing was changed."; return }
        Set-DynamicRangeSetting $range
        Write-Host "$said. Its settings named the other one and were corrected; nothing else was changed."
        return
    }

    # --- Checks: nothing below changes the instance until the outage begins.
    $foreign = @(Get-ForeignAttachments (Get-RemovalInventory) (Get-RecordedIds $document) | Where-Object { -not $record -or -not (Test-LeftBehind $_ -Container) })
    if (-not $record) { Assert-NoForeignAttachment $foreign ' Nothing was changed.' }
    $slots = Get-SlotState
    Assert-SlotsSettled $slots
    if ($record) {
        # The instance may have run for days since: then this is a new migration, with its own checks and backup.
        $earlier = "A network migration that began at $(([DateTime] $record['startedAt']).ToUniversalTime().ToString('yyyy-MM-dd HH:mm "UTC"', [cultureinfo]::InvariantCulture)) did not finish"
        $problem = try { Assert-InstanceInOrder $slots $current } catch { $_.Exception.Message }
        # An upgrade needs an instance that runs: since then it was in order, and what is wrong now is not the migration's.
        # Going on would measure the upgraded data by the old reference, fail, and take the instance down for it.
        if ($problem -and (Test-UpgradeSince $record) -and -not $(try { Test-RecordedData $record } catch { $false })) {
            throw "$earlier. A PostgreSQL upgrade or its rollback since then changed the data it began with, and the instance is not in order: $problem Nothing was changed. Bring it in order first (task demo:start, task demo:status), then repeat: the record is closed or a new migration begins."
        }
        if ($problem) { Write-Warning "$($earlier): continuing from what is there, onto a network $(Get-NetworkLayout $range). The backup is the one from then, $($record['backup']). The instance is not in order: $problem" }
        else {
            Assert-RecordedData $record
            if ($current -eq $range) { Write-Warning "$earlier, but the instance is in order."; Complete-EarlierMigration $record $range; return }
            Write-Warning "$earlier, but the instance is in order on a network $(Get-NetworkLayout $current): this is a new migration, with a new backup. The one from then is $($record['backup'])."
            $record = $null
        }
        # Not where only the record is closed: nothing is replaced then, and a stack belongs on the finished network.
        Assert-NoForeignAttachment $foreign ' Nothing was changed.'
    } else { try { Assert-InstanceInOrder $slots $current } catch { throw "$($_.Exception.Message) Nothing was changed." } }
    $volumes = @(if ($record) { $record['volumes'] } else { Get-VolumeIdentities })
    if (-not $ConfirmNetworkReplacement) {
        if (-not $record) { Use-PlanFile { param($file) $null = New-NetworkPlan $file $range } }
        Write-Host "Dry run: nothing was changed. The migration replaces the network and every container of $prefix (the instance is down until the smoke test passes) and keeps its $($volumes.Count) volumes: $(@($volumes | ForEach-Object { ($_ -split ' ')[0] }) -join ', ')."
        Write-Host 'Repeat with -ConfirmNetworkReplacement to run it (owner decision on the real DEMO).'
        return
    }
    $resumed = [bool] $record
    if ($resumed) {
        # An instance that runs has been up since the interrupted run: its outage begins now.
        if (-not @(Get-DownContainers).Count) { $record.Remove('downSince') }
        $resumed = [bool] $record['downSince']
        # The direction chosen now is what demo:status names if this run is cut off as well; "from" stays for the way back.
        $record['to'] = $range
        Save-MigrationRecord $record
        Remove-UnrecordedObjects $record
    } else {
        Use-PlanFile { param($file) $null = New-NetworkPlan $file $range }
        $record = [ordered] @{ startedAt = [DateTime]::UtcNow.ToString('o'); from = $current; to = $range; network = (Get-StateNetwork $document)['id']; backup = Invoke-Backup -Label 'pre-network-migration'; cluster = Get-ClusterIdentity; volumes = $volumes }
    }
    Save-MigrationRecord $record

    # --- The outage.
    try { Set-InstanceNetwork $range $record }
    catch {
        $failure = $_.Exception.Message
        Restore-InstanceNetwork $record $failure
        $layout = Get-NetworkLayout ([bool] $record['from'])
        $said = Complete-MigrationRecord $record @{ status = 'failed'; recovery = 'restored'; network = $layout } -Resumed:$resumed
        throw "The network migration failed: $failure The instance is back on a network $layout, with its volumes, and passed the smoke test; $said"
    }
    $said = Complete-MigrationRecord $record @{ status = 'succeeded'; network = (Get-NetworkLayout $range) } -Resumed:$resumed
    Write-Host "Instance '$Instance' is on a network $(Get-NetworkLayout $range). Its $(@($record['volumes']).Count) volumes and its database cluster are the ones from before, the smoke test passed and a plan is empty; $said"
    Write-Host "Back: task demo:network-migrate -- -Instance $Instance$(if ($range) { ' -Off' }) -ConfirmNetworkReplacement (the same procedure, and an outage again)."
}

function Restore-InstanceNetwork($Record, [string] $Failure) {
    $layout = Get-NetworkLayout ([bool] $Record['from'])
    Write-Warning "The migration failed ($Failure). Returning to a network $layout ..."
    try {
        Remove-UnrecordedObjects $Record
        Set-InstanceNetwork ([bool] $Record['from']) $Record
    } catch {
        throw "The network migration failed: $Failure Returning to a network $layout failed as well: $($_.Exception.Message) The instance is not in order (task demo:status). Its volumes were not touched; the backup is $($Record['backup']). Once the cause is fixed, task demo:network-migrate -- -Instance $Instance -ConfirmNetworkReplacement continues from what is there; with -Off as well, onto a network without the range."
    }
}
