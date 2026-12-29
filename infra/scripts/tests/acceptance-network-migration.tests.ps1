#Requires -Version 7.4
# Acceptance: task demo:network-migrate (infra/scripts/demo/network-migration.ps1) replaces the network of an
# instance, and is the only action that does. Without its confirmation nothing changes; every check that can refuse
# does so before the outage; the volumes and the database cluster stay; a failure at any step of the apply puts the
# instance back; and what a killed run leaves is finished by the next one, in either direction. demo.ps1's real
# actions run against stand-ins for the engine and Terraform (acceptance-fixture.ps1), whose network, like the
# engines', cannot be removed while a container is attached to it. The real replacement is rehearsed by
# blue-green-rehearsal.ps1.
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

    Test-Case 'the confirmed migration replaces the network, keeps volumes, slots and release, and converges; -Off goes back' {
        New-OldInstance
        $kept, $slots, $network = (Get-Kept), (Get-SlotSummary), $fx.networkId
        $run = Invoke-Migration -Confirmed
        Assert-Done $run 'the migration'
        if ($fx.networkId -ceq $network) { throw 'The network was not replaced.' }
        $order = @($fx.effects | Where-Object { $_ -match '^(backup|stop|apply)' })
        Assert-Equal "$($order[0]) | $($order[1]) | $($order[-1] -replace ' .*')" "backup | stop $prefix-caddy | apply"
        Assert-Equal "$((Get-LastEntry).action) $((Get-LastEntry).status) $((Get-LastEntry).network)" 'network-migration succeeded with the dynamic range'
        if ($run.Said -notmatch 'It was down for \d+ s') { throw "The outage is not reported: $($run.Said)" }
        Assert-Whole 'migrated' $true $kept $slots
        Assert-Untouched 'repeated' { Invoke-Migration -Confirmed } '*already on a network with the dynamic range*Nothing was changed*'
        Assert-Done (Invoke-Migration -Back -Confirmed) 'the way back'
        if ((Get-Settings).Contains('dynamic_range')) { throw 'The way back left the setting.' }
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

    Test-Case 'a race with another stack that attaches after the checks is undone, and its container is left alone' {
        New-OldInstance
        $kept, $slots = (Get-Kept), (Get-SlotSummary)
        $removable = ${function:Get-FakeAttached}
        function Get-FakeAttached([string] $Network) { if ($fx.applies -eq 1) { 'other-stack-alloy' } else { & $removable $Network } }
        $run = Invoke-Migration -Confirmed
        if ($run.Thrown -notlike 'The network migration failed: terraform*back on a network without a dynamic range*') { throw $run.Thrown }
        Assert-Whole 'race' $false $kept $slots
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
