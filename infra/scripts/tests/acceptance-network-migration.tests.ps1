#Requires -Version 7.4
# Acceptance: task demo:network-migrate (infra/scripts/demo/network-migration.ps1) replaces the network of an
# instance, and is the only action that does. Without its confirmation nothing changes; every check that can refuse
# does so before the outage; the volumes and the database cluster stay; a failure at any step of the apply puts the
# instance back; and what a killed run leaves is finished by the next one, in either direction. demo.ps1's real
# actions run against stand-ins for the engine and Terraform (acceptance-fixture.ps1), whose network, like Podman's
# through its Docker API, is removed under a container that is attached to it: only the migration's own looks protect
# another stack. The real replacement is rehearsed by blue-green-rehearsal.ps1.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-network-migration.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

# Live slot and standby on a network without the range, its settings as they were before there was one.
function New-OldInstance {
    Reset-Acceptance
    $settings = Get-Settings; $settings.Remove('dynamic_range'); Write-PrivateJson $settingsFile $settings
    Assert-Done (Invoke-DemoAction 'deploy' $releaseA) 'fixture: the first deployment'
    Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'fixture: the second deployment'
    if ($fx.networkRange -or (Get-Settings).Contains('dynamic_range')) { throw 'fixture: the old instance has the range.' }
    $fx.log.Clear(); $fx.effects.Clear(); $fx.applies = 0
}
function Invoke-Migration([switch] $Back, [switch] $Confirmed) {
    $Off, $ConfirmNetworkReplacement = [bool] $Back, [bool] $Confirmed
    Invoke-DemoAction 'network-migrate'
}
function Get-Kept { "$(@($fx.volumes | Sort-Object | ForEach-Object { "$_ $($fx.volumeBirth[$_])" }) -join ', ')" }
function Get-LastEntry { @(Get-DemoHistory)[-1] }
function Add-OtherStack {
    Add-FakeContainer 'other-stack-alloy' 'alloy'
    $fx.containers['other-stack-alloy'].Labels = @{ 'io.vietstar-one.instance' = 'other-stack' }
}
# An instance whose migration ended without closing its record, after $After changes of its apply or, without them,
# behind the smoke test. The way back is cut off by the first look at the engine that follows the apply.
function New-InterruptedInstance([int] $After = -1) {
    New-OldInstance
    if ($After -lt 0) { function Complete-MigrationRecord { throw 'killed here' } }
    else {
        $fx.interrupt = @{ Apply = 1; After = $After }
        $removal = ${function:Get-RemovalInventory}
        function Get-RemovalInventory { if ($fx.applies) { throw 'killed here' }; & $removal }
    }
    $run = Invoke-Migration -Confirmed
    if ($run.Thrown -notlike '*killed here*') { throw "fixture: the migration was not cut off: $($run.Thrown)" }
    if (-not (Test-Path -LiteralPath (Get-MigrationFile))) { throw 'fixture: no record was left.' }
    $fx.effects.Clear()
}
# The interrupted run began three days ago.
function Set-OldRecord {
    $record = Read-Json (Get-MigrationFile)
    $record['startedAt'] = $record['downSince'] = [DateTime]::UtcNow.AddDays(-3).ToString('o')
    Write-PrivateJson (Get-MigrationFile) $record
}
# A resumed run that refuses: what is there, the record included, stays as it is.
function Assert-RecordKept([string] $What, [string] $Pattern) {
    $engine, $files = (Get-EngineSnapshot), (Get-FileSnapshot)
    foreach ($confirmed in $false, $true) {
        $fx.effects.Clear()
        $run = Invoke-Migration -Confirmed:$confirmed
        if ($run.Thrown -notlike $Pattern) { throw "$($What): expected '$Pattern', got '$($run.Thrown)' '$($run.Said)'" }
        if ((Get-EngineSnapshot) -cne $engine -or (Get-FileSnapshot) -cne $files -or $fx.effects.Count) { throw "$($What): something changed: $($fx.effects -join '; ')" }
    }
}

# The instance is whole on a network of that layout: every container runs, both slots and the release are kept.
function Assert-Whole([string] $What, [bool] $Range, [string] $Kept, [string] $Slots) {
    $down = @((Get-ContainerNames).Values | Select-Object -Unique | Where-Object { -not $fx.containers.Contains($_) -or $fx.containers[$_].Status -ne 'running' })
    Assert-Equal "$What | $($fx.networkRange) $([bool] (Get-Settings)['dynamic_range']) | down: $($down -join ',') | $(Get-Kept) | $(Get-SlotSummary) | $(Get-CaddyView)" "$What | $Range $Range | down:  | $Kept | $Slots | green/blue"
    if (Test-Path -LiteralPath (Get-MigrationFile)) { throw "$($What): the record of the migration was left." }
    if (@($fx.effects | Where-Object { $_ -match "^remove .*-data$" }).Count) { throw "$($What): a volume was removed." }
    $plan = Invoke-DemoAction 'plan'
    if ($plan.Thrown -or $plan.Said -notmatch 'Plan summary: no changes') { throw "$($What): the plan is not empty: $($plan.Thrown) $($plan.Said)" }
}

# Refused, or only looked at: nothing on the engine, in the files or in the history may differ.
function Assert-Untouched([string] $What, [scriptblock] $Action, [string] $Pattern) {
    $engine, $network = (Get-EngineSnapshot), $fx.networkId
    $settings, $history = (Get-Content -LiteralPath $settingsFile -Raw), @(Get-DemoHistory).Count
    $fx.effects.Clear()
    $run = & $Action
    if ("$($run.Thrown) $($run.Said)" -notlike $Pattern) { throw "$($What): expected '$Pattern', got '$($run.Thrown)' '$($run.Said)'" }
    if ((Get-EngineSnapshot) -cne $engine -or $fx.networkId -cne $network -or @(Get-Changes).Count) { throw "$($What): the engine changed: $((Get-Changes) -join '; ')" }
    if ((Get-Content -LiteralPath $settingsFile -Raw) -cne $settings -or @(Get-DemoHistory).Count -ne $history -or (Test-Path -LiteralPath (Get-MigrationFile))) { throw "$($What): the settings, the history or the record changed." }
    if (@($fx.effects | Where-Object { $_ -eq 'backup' }).Count) { throw "$($What): a backup was taken." }
}

try {
    Test-Case 'without the confirmation the migration shows the plan and changes nothing' {
        New-OldInstance
        Assert-Untouched 'dry run' { Invoke-Migration } '*replace*module.network.docker_network.local*Dry run: nothing was changed.*keeps its 2 volumes*-ConfirmNetworkReplacement*'
    }

    Test-Case 'the network decides which layout the instance has, and a setting edited by hand is corrected without an outage' {
        New-OldInstance
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        Set-DynamicRangeSetting $true
        Assert-Untouched 'the setting leads' { Invoke-Migration } '*Dry run: nothing was changed.*keeps its 2 volumes*'
        Assert-Untouched 'the setting to correct' { Invoke-Migration -Back } '*already on a network without a dynamic range, but its settings name the other one*Nothing was changed.*'
        $engine = Get-EngineSnapshot
        Assert-Done (Invoke-Migration -Back -Confirmed) 'the correction'
        if ((Get-EngineSnapshot) -cne $engine -or $fx.effects.Count) { throw "The correction did more: $($fx.effects -join '; ')" }
        Assert-Whole 'corrected' $false $kept $slots
        Set-DynamicRangeSetting $true
        Assert-Done (Invoke-Migration -Confirmed) 'the migration behind an edited setting'
        Assert-Whole 'migrated' $true $kept $slots
    }

    Test-Case 'the confirmed migration replaces the network, keeps volumes, slots and release, and converges; -Off goes back' {
        New-OldInstance
        $kept, $slots, $network, $ids = (Get-Kept), (Get-SlotSummary), $fx.networkId, @($fx.containers.Values | ForEach-Object { $_.Id })
        $run = Invoke-Migration -Confirmed
        Assert-Done $run 'the migration'
        if ($fx.networkId -ceq $network -or @($fx.containers.Values | Where-Object { $_.Id -cin $ids }).Count) { throw 'The network or a container was not replaced.' }
        $ids = @($fx.containers.Values | ForEach-Object { $_.Id })
        $order = @($fx.effects | Where-Object { $_ -match '^(backup|stop|apply)' })
        Assert-Equal "$($order[0]) | $($order[1]) | $($order[-1] -replace ' .*')" "backup | stop $prefix-caddy | apply"
        Assert-Equal "$((Get-LastEntry).action) $((Get-LastEntry).status) $((Get-LastEntry).network)" 'network-migration succeeded with the dynamic range'
        if ($run.Said -notmatch 'It was down for \d+ s') { throw "The outage is not reported: $($run.Said)" }
        Assert-Whole 'migrated' $true $kept $slots
        Assert-Untouched 'repeated' { Invoke-Migration -Confirmed } '*already on a network with the dynamic range*Nothing was changed*'
        Assert-Done (Invoke-Migration -Back -Confirmed) 'the way back'
        if ((Get-Settings).Contains('dynamic_range') -or @($fx.containers.Values | Where-Object { $_.Id -cin $ids }).Count) { throw 'The way back left the setting or a container.' }
        if (@($fx.effects -match '^restart ').Count) { throw "Restarted without need: $($fx.effects -match '^restart ')" }
        Assert-Whole 'back' $false $kept $slots
        Assert-Done (Invoke-DemoAction 'rollback') 'a rollback afterwards'
    }

    Test-Case 'a container of another stack on the network, running or not, or in the namespace of the pod is named and refused' {
        foreach ($status in 'running', 'exited') {
            New-OldInstance
            Add-FakeContainer 'other-stack-alloy' 'alloy' $status
            $fx.containers['other-stack-alloy'].Labels = @{ 'io.vietstar-one.instance' = 'other-stack' }
            foreach ($confirmed in $false, $true) { Assert-Untouched "attached, $status" { Invoke-Migration -Confirmed:$confirmed } '*cannot be replaced: other-stack-alloy is attached*Nothing was changed.*' }
        }
        $fx.containers['other-stack-alloy'].Networks = @(); $fx.containers['other-stack-alloy'].NetworkMode = "container:$($fx.containers["$prefix-app"].Id)"
        Assert-Untouched 'joined' { Invoke-Migration -Confirmed } '*other-stack-alloy is attached to it or joined*'
        # With the instance's own labels it is still not one of the containers the plan replaces.
        $fx.containers.Remove('other-stack-alloy'); Add-FakeContainer "$prefix-debug" 'debug'
        Assert-Untouched 'own labels' { Invoke-Migration -Confirmed } "*$prefix-debug is attached*"
        $fx.containers.Remove("$prefix-debug")
        Assert-Done (Invoke-Migration -Confirmed) 'the migration once nothing else is attached'
    }

    Test-Case 'an instance that is not in order is refused before the outage' {
        $cases = [ordered] @{
            'a container at rest' = @({ $fx.containers["$prefix-worker"].Status = 'exited' }, "*$prefix-worker does not run*task demo:start*")
            'Caddy serves another slot' = @({ Write-EdgeRouting 'blue' 'green' }, '*Caddy serves slot blue, but the saved slot state names slot green*')
            'a deployment that did not finish' = @({ $state = Get-SlotState; $state.slots['blue'].role = 'candidate'; Save-SlotState $state }, '*deployment is under way or was interrupted*')
            'a configuration that was not applied' = @({ $fx.containers["$prefix-worker"].Image = 'another' }, '*configuration differs*module.backend.docker_container.worker*')
            'a smoke test that fails already' = @({ Set-FakeFault 'smoke full*' 'Keycloak does not answer' }, '*does not pass its smoke test before the migration: Keycloak does not answer*')
            'a plan that fails' = @({ Set-FakeFault 'terraform plan' 'no provider' }, '*terraform*')
        }
        foreach ($case in $cases.Keys) {
            New-OldInstance
            & $cases[$case][0]
            Assert-Untouched $case { Invoke-Migration -Confirmed } $cases[$case][1]
        }
        New-OldInstance
        Set-FakeFault 'backup*' 'the disk is full'
        $engine = Get-EngineSnapshot
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -notlike '*disk is full*' -or (Get-EngineSnapshot) -cne $engine -or (Test-Path -LiteralPath (Get-MigrationFile))) { throw "A backup that failed did not stop the migration unchanged: $($run.Thrown)" }
    }

    # 10 containers are removed, the network is removed and created, 10 containers are created.
    Test-Case 'a failure at any step puts the instance back on the network it had, with its volumes' {
        foreach ($after in 0..21) {
            New-OldInstance
            $kept, $slots = (Get-Kept), (Get-SlotSummary)
            $fx.interrupt = @{ Apply = 1; After = $after }
            $run = Invoke-Migration -Confirmed
            if ($run.Thrown -notlike 'The network migration failed: terraform*back on a network without a dynamic range*was down for*') { throw "after $($after): $($run.Thrown) $($run.Said)" }
            Assert-Whole "after $after" $false $kept $slots
            Assert-Equal "$((Get-LastEntry).status) $((Get-LastEntry).recovery) $((Get-LastEntry).network)" 'failed restored without a dynamic range'
        }
        # Behind the apply: the instance came up on the new network and is not in order there.
        New-OldInstance
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        Set-FakeFault 'garage init*' 'the layout is lost'
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -notlike '*the layout is lost*back on a network without a dynamic range*') { throw "behind the apply: $($run.Thrown)" }
        Assert-Whole 'behind the apply' $false $kept $slots
    }

    Test-Case 'another stack that attaches after the checks is refused, and once it is too late named; its container is left alone' {
        $realBackup, $realStop, $realApply = ${function:Invoke-Backup}, ${function:Stop-PresentContainers}, ${function:Invoke-FakeApply}
        function Invoke-Backup([string] $Label) { if ($script:when -eq 'backup' -and $Label -eq 'pre-network-migration') { Add-OtherStack }; & $realBackup $Label }
        function Stop-PresentContainers { & $realStop; if ($script:when -eq 'stop') { Add-OtherStack } }
        function Invoke-FakeApply($Changes) { if ($script:when -eq 'apply' -and (Test-Path -LiteralPath (Get-MigrationFile)) -and -not $fx.applies) { Add-OtherStack }; & $realApply $Changes }
        foreach ($script:when in 'backup', 'stop') {
            New-OldInstance
            $kept, $slots, $network, $ids = (Get-Kept), (Get-SlotSummary), $fx.networkId, (@($fx.containers.Values | ForEach-Object { $_.Id }) -join ' ')
            $run = Invoke-Migration -Confirmed
            if ($run.Thrown -notlike 'The network migration failed: *cannot be replaced: other-stack-alloy is attached*back on a network without a dynamic range*') { throw "$($script:when): $($run.Thrown)" }
            Assert-Whole $script:when $false $kept $slots
            Assert-Equal "$($fx.networkId) $(@($fx.containers.Values | Select-Object -SkipLast 1 | ForEach-Object { $_.Id }) -join ' ') $($fx.containers['other-stack-alloy'].Status)" "$network $ids running"
            # Found before the stop, it costs no outage: nothing stops or starts again.
            Assert-Equal "$([bool] @($fx.effects | Where-Object { $_ -match '^(stop|start|restart) ' }).Count)" "$($script:when -eq 'stop')"
        }
        $script:when = 'apply'
        New-OldInstance
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        $run = Invoke-Migration -Confirmed
        Assert-Done $run 'the migration'
        if ($run.Said -notlike '*ATTENTION: other-stack-alloy attached itself*its owner must remove and create it again.*') { throw "The container is not named: $($run.Said)" }
        Assert-Equal "$((Get-LastEntry).status) $((Get-LastEntry).cut_off) $($fx.containers['other-stack-alloy'].Status)" 'succeeded other-stack-alloy running'
        if ((Invoke-DemoAction 'history').Said -notlike '*cut off: other-stack-alloy*') { throw 'demo:history does not show it.' }
        Assert-Whole 'named' $true $kept $slots

        # With a failure behind such an apply the way back would replace the network under it again: it refuses too.
        New-OldInstance
        Set-FakeFault 'garage init*' 'the layout is lost'
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -notlike '*the layout is lost*failed as well: *other-stack-alloy is attached*continues from what is there*') { throw $run.Thrown }
        $fx.containers.Remove('other-stack-alloy'); $script:when = ''
        Assert-Done (Invoke-Migration -Confirmed) 'the next run without it'
        Assert-Whole 'without it' $true $kept $slots
    }

    Test-Case 'a database cluster or a volume that is not the one from before is never reported as a success' {
        $realCluster, $realVolumes = ${function:Get-ClusterIdentity}, ${function:Get-VolumeIdentities}
        function Get-ClusterIdentity { if ($fx.applies -and $script:lost -eq 'cluster') { 'another' } else { & $realCluster } }
        function Get-VolumeIdentities { if ($fx.applies -and $script:lost -eq 'volume') { 'another' } else { & $realVolumes } }
        foreach ($case in @('cluster', '*PostgreSQL serves another cluster than before*'), @('volume', '*volumes are not the ones from before: another; expected*')) {
            New-OldInstance
            $script:lost = $case[0]
            $run = Invoke-Migration -Confirmed
            if ($run.Thrown -notlike "$($case[1])Returning*failed as well*the backup is*") { throw "$($case[0]): $($run.Thrown) $($run.Said)" }
            if (-not (Test-Path -LiteralPath (Get-MigrationFile))) { throw "$($case[0]): the record of the migration is gone." }
        }
    }

    # A killed run ends like one whose way back fails too: the record stays, and what exists is what the apply reached.
    Test-Case 'what an interrupted run left is said by demo:status and finished by the next run, in either direction' {
        $removal = ${function:Get-RemovalInventory}
        function Get-RemovalInventory { if ($fx.applies -and -not $script:reads++) { throw 'killed here' }; & $removal }
        foreach ($after in 0, 3, 10, 11, 12, 15, 21) {
            foreach ($back in $false, $true) {
                New-OldInstance
                $kept, $slots = (Get-Kept), (Get-SlotSummary)
                $fx.interrupt = @{ Apply = 1; After = $after }
                $script:reads = 0
                $run = Invoke-Migration -Confirmed
                if ($run.Thrown -notlike '*killed here*volumes were not touched*continues from what is there*') { throw "after $($after): $($run.Thrown)" }
                if ((Invoke-DemoAction 'status').Said -notlike '*network migration did not finish*') { throw 'demo:status does not say it.' }
                $what = "after $after, $(if ($back) { 'back' } else { 'on' })"
                # The last container the apply made was not recorded: Terraform would refuse its name.
                $made = @($fx.tfState.Keys | Where-Object { $_ -like '*docker_container*' })
                if ($after -gt 12) { $fx.tfState.Remove($made[-1]) }
                $fx.effects.Clear()
                Assert-Done (Invoke-Migration -Back:$back -Confirmed) $what
                Assert-Whole $what (-not $back) $kept $slots
            }
        }
    }

    Test-Case 'a Terraform state that lost its content is refused before anything is removed' {
        New-OldInstance
        $fx.tfState.Clear()
        Assert-Untouched 'first run' { Invoke-Migration -Confirmed } '*state of instance*does not hold*it is empty, damaged*Nothing was removed*terraform.tfstate*'
        foreach ($after in 3, 15) {
            New-InterruptedInstance $after
            $kept, $slots, $whole = (Get-Kept), (Get-SlotSummary), $fx.tfState
            $fx.tfState = [ordered] @{}
            Assert-RecordKept "after $after" '*state of instance*does not hold*it is empty, damaged*Nothing was removed*'
            $fx.tfState = $whole
            Assert-Done (Invoke-Migration -Confirmed) 'the next run with the state restored'
            Assert-Whole "after $after" $true $kept $slots
        }
        # Lost while the apply failed: the way back removes nothing either.
        New-OldInstance
        $realApply = ${function:Invoke-FakeApply}
        function Invoke-FakeApply($Changes) { & $realApply $Changes; $fx.tfState.Clear(); $script:left = Get-EngineSnapshot }
        $fx.interrupt = @{ Apply = 1; After = 15 }
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -notlike '*failed as well: *does not hold*' -or (Get-EngineSnapshot) -cne $script:left) { throw "the way back: $($run.Thrown)" }
    }

    Test-Case 'a resumed run removes what was not recorded in an order the engine accepts, and names what is not the instance''s' {
        New-InterruptedInstance 21
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        foreach ($address in @($fx.tfState.Keys | Where-Object { $_ -match 'docker_container\.(pod|garage|server)' })) { $fx.tfState.Remove($address) }
        # Labelled like the instance's own, but no container it has.
        Add-FakeContainer "$prefix-debug" 'debug'
        Assert-RecordKept 'own labels' "*$prefix-debug is attached*Nothing was changed.*"
        $fx.containers.Remove("$prefix-debug"); Add-OtherStack
        $other = $fx.containers['other-stack-alloy']; $other.Networks = @(); $other.NetworkMode = "container:$($fx.containers["$prefix-app"].Id)"
        Assert-RecordKept 'joined to the unrecorded pod' '*other-stack-alloy is attached to it or joined*Nothing was changed.*'; $fx.containers.Remove('other-stack-alloy')
        Assert-Done (Invoke-Migration -Confirmed) 'the next run'
        Assert-Whole 'on' $true $kept $slots
    }

    Test-Case 'an instance that runs in order is not resumed: its record is closed, or a new migration begins' {
        New-InterruptedInstance; Set-OldRecord
        $kept, $slots, $engine = (Get-Kept), (Get-SlotSummary), (Get-EngineSnapshot)
        $run = Invoke-Migration
        if ($run.Said -notlike '*Dry run: nothing was changed. The instance is in order*' -or -not (Test-Path -LiteralPath (Get-MigrationFile))) { throw "dry run: $($run.Thrown) $($run.Said)" }
        $run = Invoke-Migration -Confirmed
        Assert-Done $run 'closing the record'
        if ((Get-EngineSnapshot) -cne $engine -or $fx.effects.Count -or $run.Said -match 'not the ones') { throw "Closing the record did more: $($fx.effects -join '; ') $($run.Said)" }
        Assert-Equal "$((Get-LastEntry).status) $((Get-LastEntry).network) [$((Get-LastEntry)['outage_seconds'])]" 'succeeded with the dynamic range []'
        Assert-Whole 'closed' $true $kept $slots

        # A stack created again on the finished network does not hold the record open, but a new migration refuses it.
        New-InterruptedInstance; Set-OldRecord
        Add-FakeContainer 'other-stack-alloy' 'alloy'
        $fx.containers['other-stack-alloy'].Labels = @{ 'io.vietstar-one.instance' = 'other-stack' }
        $engine = Get-EngineSnapshot
        $run = Invoke-Migration -Back -Confirmed
        if ($run.Thrown -notlike '*other-stack-alloy is attached*Nothing was changed.*' -or (Get-EngineSnapshot) -cne $engine) { throw "the way back beside another stack: $($run.Thrown)" }
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -or (Get-EngineSnapshot) -cne $engine -or (Test-Path -LiteralPath (Get-MigrationFile))) { throw "closing the record beside another stack: $($run.Thrown)" }

        # A PostgreSQL upgrade in between is said, not reported as a failure.
        New-InterruptedInstance; $fx.cluster = 'upgraded'; Add-DemoHistory (Get-Settings).images.backend 'postgres-upgrade' $null
        $run = Invoke-Migration -Confirmed
        Assert-Done $run 'after an upgrade'
        if ($run.Said -notlike '*not the ones the migration began with*' -or (Test-Path -LiteralPath (Get-MigrationFile))) { throw $run.Said }

        # The other direction: its own checks, its own backup, its own outage.
        New-InterruptedInstance; Set-OldRecord; $fx.cluster = 'upgraded'; Add-DemoHistory (Get-Settings).images.backend 'postgres-upgrade' $null
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        $run = Invoke-Migration -Back -Confirmed
        Assert-Done $run 'the way back'
        if ($run.Said -notlike '*this is a new migration, with a new backup*' -or 'backup' -notin $fx.effects -or (Get-LastEntry).outage_seconds -gt 3600) { throw "Not a new migration: $($run.Said) $($fx.effects -join '; ')" }
        Assert-Whole 'back' $false $kept $slots

        # Cut off between the setting and the stop: the setting names a network the instance does not have.
        New-InterruptedInstance 0
        foreach ($name in @($fx.containers.Keys)) { $fx.containers[$name].Status = 'running' }
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        if (-not (Get-Settings)['dynamic_range'] -or $fx.networkRange) { throw 'fixture: the setting does not lead.' }
        Assert-Done (Invoke-Migration -Back -Confirmed) 'back to where it is'
        Assert-Whole 'back to where it is' $false $kept $slots
        Assert-Equal "$((Get-LastEntry).status) $((Get-LastEntry).recovery)" 'failed restored'
    }

    Test-Case 'PostgreSQL is not upgraded while a migration is unfinished: nothing is read, backed up or stopped' {
        New-InterruptedInstance; $fx.effects.Clear()
        $engine = Get-EngineSnapshot
        $ConfirmUpgrade = $true
        $thrown = try { Invoke-PostgresUpgrade; $null } catch { $_.Exception.Message }
        if ($thrown -notlike '*network migration did not finish*demo:network-migrate*Nothing was changed.*' -or $fx.effects.Count -or (Get-EngineSnapshot) -cne $engine) { throw "$thrown $($fx.effects -join '; ')" }
    }

    # The harness runs the dispatch without what stands before it, so the notice is called here and its place is read.
    Test-Case 'while a migration is unfinished every action that could be taken for the way on names the one that is' {
        function Get-Notice([string] $Name) { "$(Show-UnfinishedMigration $Name 3>&1)" }
        New-InterruptedInstance
        foreach ($to in $true, $false) {
            $record = Read-Json (Get-MigrationFile); $record['to'] = $to; Write-PrivateJson (Get-MigrationFile) $record
            $next = "task demo:network-migrate -- -Instance $Instance$(if (-not $to) { ' -Off' }) checks and changes nothing, and with -ConfirmNetworkReplacement as well it goes on."
            foreach ($name in 'up', 'deploy', 'rollback', 'start', 'restart') { if ((Get-Notice $name) -notlike "*did not finish. Finish it first: $next") { throw "$($name): $(Get-Notice $name)" } }
        }
        foreach ($name in 'status', 'plan', 'stop', 'network-migrate') { Assert-Equal (Get-Notice $name) '' }
        & { function Get-ClosedState { @{ changed = $true } }; Assert-Equal (Get-Notice 'start') '' }
        # Closed with whole data: a start opens the instance, and nothing else would mention the migration.
        & { function Get-ClosedState { @{ changed = $false } }; if (-not (Get-Notice 'start')) { throw 'A start of an instance that is closed with whole data says nothing.' } }
        foreach ($text in '', 'null', '{}', '{') {
            [IO.File]::WriteAllText((Get-MigrationFile), $text)
            if ((Get-Notice 'up') -notlike '*did not finish. Its record *cannot be read*demo-runbook#network-migration.') { throw "'$text': $(Get-Notice 'up')" }
        }
        Remove-Item -LiteralPath (Get-MigrationFile)
        Assert-Equal (Get-Notice 'up') ''
        $text = [IO.File]::ReadAllText((Join-Path $acceptanceScripts 'demo.ps1'))
        $at = $text.IndexOf('Show-UnfinishedMigration $Action')
        if ($at -lt 0 -or $at -gt $text.IndexOf("'init' { Invoke-Init }")) { throw 'demo.ps1 does not say it before the dispatch.' }
    }

    # As the provider plans it: an image that has another name is replaced, once.
    Test-Case 'an interrupted migration ends also where the checkout has another image pin by now; a new one is refused' {
        $plainPlan, $plainApply = ${function:Get-FakePlan}, ${function:Invoke-FakeApply}
        function Get-FakePlan { & $plainPlan @args; if ($fx['newPin']) { @{ address = 'module.caddy.docker_image.this'; type = 'docker_image'; name = 'this'; change = @{ actions = @('delete', 'create'); before = @{ name = 'old' }; after = @{ name = 'new' } } } } }
        function Invoke-FakeApply($Changes) { $fx['newPin'] = $false; & $plainApply @($Changes | Where-Object { $_.type -ne 'docker_image' }) }
        foreach ($after in -1, 5, 12) {
            foreach ($back in $false, $true) {
                $fx['newPin'] = $false; New-InterruptedInstance $after
                $kept, $slots = (Get-Kept), (Get-SlotSummary)
                $fx.interrupt = $null; $fx['newPin'] = $true
                $what = "cut off after $after, $(if ($back) { 'back' } else { 'on' })"
                Assert-Done (Invoke-Migration -Back:$back -Confirmed) $what
                Assert-Whole $what (-not $back) $kept $slots
            }
        }
        New-OldInstance; $fx['newPin'] = $true
        Assert-Untouched 'a new migration with another pin' { Invoke-Migration -Confirmed } '*docker_image*'
    }

    Test-Case 'a resumed run checks the instance, names the old backup and counts its own outage where the instance had been up' {
        New-InterruptedInstance; Set-OldRecord
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        Set-FakeFault 'smoke full*' 'Keycloak does not answer'
        $run = Invoke-Migration -Back -Confirmed
        Assert-Done $run 'the way back of an instance that is not in order'
        if ($run.Said -notlike '*The backup is the one from then, *pre-network-migration*not in order: *Keycloak does not answer*' -or (Get-LastEntry).outage_seconds -gt 3600) { throw "$($run.Said) $((Get-LastEntry).outage_seconds)" }
        Assert-Whole 'up' $false $kept $slots

        New-InterruptedInstance 12; Set-OldRecord
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -or $run.Said -notlike '*did not finish: continuing*do not run*counted from the first stop of the interrupted run*' -or (Get-LastEntry).outage_seconds -lt 250000) { throw "$($run.Thrown) $($run.Said)" }

        # A Caddy that serves and was never recorded: the outage begins before it is removed, not with the later stop.
        New-InterruptedInstance; Set-OldRecord
        $fx.tfState.Remove('module.edge.docker_container.caddy')
        $docker, $script:counted = ${function:Invoke-Docker}, $null
        function Invoke-Docker { if ("$args" -like 'rm --force *') { $script:counted ??= ([DateTime] (Read-Json (Get-MigrationFile))['downSince']).ToUniversalTime() }; & $docker @args }
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -or -not $counted -or $counted -lt [DateTime]::UtcNow.AddHours(-1) -or $run.Said -like '*counted from the first stop*' -or (Get-LastEntry).outage_seconds -gt 3600) { throw "$($run.Thrown) '$counted' $($run.Said)" }
        ${function:Invoke-Docker} = $docker

        New-InterruptedInstance
        $state = Get-SlotState; $state.slots['blue'].role = 'candidate'; Save-SlotState $state
        Assert-RecordKept 'a deployment under way' '*deployment is under way or was interrupted*Nothing was changed.'
    }

    Test-Case 'the record outlives a history that cannot be written, and the volumes'' times do not depend on a time zone' {
        New-OldInstance
        function Add-DemoHistory { throw 'the disk is full' }
        if ((Invoke-Migration -Confirmed).Thrown -notlike '*the disk is full*' -or -not (Test-Path -LiteralPath (Get-MigrationFile))) { throw 'The record was removed before the history was written.' }
        Remove-Item -Path 'function:Add-DemoHistory'
        $utc = '2026-12-29T20:33:46.1234568Z'
        foreach ($text in '2026-12-30 03:33:46.123456789 +0700 +07', '2026-12-29 20:33:46.123456789 +0000 UTC', '2026-12-29T20:33:46.1234568Z', '2026-12-30T03:33:46.1234568+07:00') { Assert-Equal (ConvertTo-UtcTime $text) $utc }
        Assert-Equal (ConvertTo-UtcTime 'an engine''s own words') 'an engine''s own words'
        New-OldInstance
        foreach ($name in @($fx.volumes)) { $fx.volumeBirth[$name] = '2026-12-30 03:33:46.5 +0700 +07' }
        $realApply = ${function:Invoke-FakeApply}
        function Invoke-FakeApply($Changes) { & $realApply $Changes; foreach ($name in @($fx.volumes)) { $fx.volumeBirth[$name] = '2026-12-29 20:33:46.5 +0000 UTC' } }
        Assert-Done (Invoke-Migration -Confirmed) 'a migration whose engine answers in another zone'
    }

    Test-Case 'an interrupted migration does not continue on data that another operation left half changed' {
        New-InterruptedInstance
        # A restore that was cut off, and the start after it: the data services run, nothing else does.
        foreach ($name in @($fx.containers.Keys | Where-Object { $_ -notmatch '-(app|caddy|postgres|garage)$' })) { $fx.containers[$name].Status = 'exited' }
        Set-ClosedState 'restore' @{ backup = 'whole.tar.age' } -Changed
        $said = try { Assert-ClosedAllows 'network-migrate' } catch { "$_" }
        if ($said -notlike '*network-migrate is refused and nothing was changed*demo:restore*whole.tar.age*') { throw "Not refused: $said" }
        Clear-ClosedState
        if (Assert-ClosedAllows 'network-migrate') { throw 'Refused without a record.' }
        Assert-Done (Invoke-Migration -Confirmed) 'once the data is whole'
    }

    Test-Case 'an instance that was not deployed yet only changes its setting' {
        Reset-Acceptance
        $settings = Get-Settings; $settings.Remove('dynamic_range'); Write-PrivateJson $settingsFile $settings
        Assert-Untouched 'dry run' { Invoke-Migration } '*has no network yet*Nothing was changed.*'
        Assert-Done (Invoke-Migration -Confirmed) 'the setting'
        Assert-Done (Invoke-DemoAction 'deploy' $releaseA) 'the first deployment'
        Assert-Equal "$($fx.networkRange)" 'True'
    }
} finally { Complete-Acceptance }
Complete-TestRun
