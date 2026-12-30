#Requires -Version 7.4
# Acceptance: what a blue-green deploy or rollback leaves when its switch or
# what follows it fails, and what the next action does with it
# (vietstar-docs:blue-green: After an interrupted switch, After a failure
# behind the switch, Standby eligibility):
#   - a forward switch that fails is undone, and the saved state names the
#     slot Caddy serves; when that cannot be seen, both slots are kept and
#     nothing acts on the saved state alone;
#   - a deploy, rollback or cleanup that finds Caddy serving another slot
#     makes the state follow the routing and does not do what was asked;
#   - a slot whose deployment failed is not what an instant rollback returns
#     to, unless -Force says so;
#   - the preview origin never points at a slot that was removed.
# demo.ps1's own deploy, rollback and cleanup run against stand-ins for the
# engine, Terraform, the backup and the smoke test's requests only
# (acceptance-fixture.ps1). Judged by what Caddy would answer, the files of
# the instance and the engine's objects.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-switch-recovery.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

function Get-Backend([string] $Release) { (Get-ImageTags $Release).backend }
# Release B live in slot green, release A the standby in slot blue: two real deploys.
function New-TwoSlotInstance {
    New-DeployedInstance
    Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'fixture: the second deployment'
    $fx.log.Clear(); $fx.effects.Clear()
}
# The four records of the live release: the saved state, Caddy, the settings and the worker's image.
function Get-Agreement { "$((Get-SlotState).active) $(((Get-CaddyView) -split '/')[0]) $((Get-Settings)['release']) $($fx.containers["$prefix-worker"].Image)" }
function Get-LastHistory { $entry = @(Get-DemoHistory) | Select-Object -Last 1; "$($entry['action']) $($entry['release']) $($entry['status']) $($entry['recovery']) $($entry['live'])".Trim() }
function Assert-PreviewOnExistingSlot([string] $Case) {
    $preview = ((Get-CaddyView) -split '/')[1]
    $state = Get-SlotState
    if (-not $state.slots.Contains($preview) -or (Get-SlotIds $preview) -match 'gone') { throw "$($case): the preview origin points at slot '$preview', which is gone (state: $(Get-SlotSummary))." }
}
# Caddy stops answering reads once the candidate has been validated: at the switch. -Once: only its first read.
function Set-SwitchReadFault([switch] $Once) {
    $fx['switchReads'] = 0
    $once = [bool] $Once
    $fx.caddyRead = {
        if (-not ($fx.log -like 'smoke passed candidate *') -or ($once -and $fx['switchReads'] -ge 1)) { return }
        $fx['switchReads']++
        @{ Exit = 255; Out = @(); Err = 'Error: can only create exec sessions on running containers: container state improper' }
    }.GetNewClosure()
}
function Get-SlotChanges { @($fx.effects | Where-Object { $_ -match "^(create|remove|replace) $([regex]::Escape($prefix))-(server|web)-" }) }

try {
    # --- The forward switch ---------------------------------------------------------------------

    Test-Case 'B3 a forward switch that fails is undone: Caddy serves the previous slot, the state names it, and the deploy can be repeated' {
        New-DeployedInstance
        $blue = Get-SlotIds 'blue'
        Set-SwitchReadFault -Once
        $run = Invoke-DemoAction 'deploy' $releaseB
        if (-not $run.Thrown) { throw 'The fixture did not fail the switch.' }
        Assert-Equal (Get-Agreement) "blue blue $releaseA $(Get-Backend $releaseA)"
        Assert-Equal "$(Get-SlotIds 'blue') | $(Get-LastHistory)" "$blue | deploy $releaseB failed switch-undone blue"
        # Recorded as ended in control, not left for an interrupted one.
        $operation = (Get-SlotState).operation
        Assert-Equal "$($operation.action) $($operation.slot) $($operation.state) $($operation.step)" 'deploy green failed switch'
        # The slot that was not reached is kept as it was, for the repeated deploy to replace.
        if (@($fx.effects | Where-Object { $_ -match '^(remove|replace) ' }).Count -or (Get-SlotIds 'green') -match 'gone') { throw "An undone switch removed something: $($fx.effects -join '; ')" }
        if ($run.Thrown -notmatch 'blue') { throw "The error does not name the slot that serves: $($run.Thrown)" }
        $fx.caddyRead = $null
        Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'the repeated deploy'
        Assert-Equal "$(Get-Agreement) | $(Get-SlotSummary) | $(Get-SlotIds 'blue')" "green green $releaseB $(Get-Backend $releaseB) | green: blue $releaseA standby verified, green $releaseB live verified | $blue"
    }

    Test-Case 'B3 a switch that cannot be seen to be undone keeps both slots and calls the live slot unknown, and nothing acts until Caddy can be read' {
        New-DeployedInstance
        Set-SwitchReadFault
        $run = Invoke-DemoAction 'deploy' $releaseB
        if (-not $run.Thrown) { throw 'The fixture did not fail the switch.' }
        Assert-Equal (Get-LastHistory) "deploy $releaseB failed switch-interrupted unknown"
        if ((Get-SlotIds 'blue') -match 'gone' -or (Get-SlotIds 'green') -match 'gone' -or (Get-Removals)) { throw "A slot was removed: $((Get-Removals) -join '; ')" }
        if ($run.Thrown -notmatch '(?i)unknown') { throw "The error does not say that the live slot is unknown: $($run.Thrown)" }
        # While Caddy cannot be asked, a deploy, a rollback and a cleanup do nothing on the saved state alone.
        $fx.caddyRead = { @{ Exit = 255; Out = @(); Err = 'Error: container state improper' } }
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        $fx.log.Clear(); $fx.effects.Clear()
        foreach ($action in @('deploy', $releaseC, $false), @('rollback', '', $false), @('cleanup', '', $true)) {
            $next = Invoke-DemoAction $action[0] $action[1] -Forced:$action[2]
            $problems = @(
                if (-not $next.Thrown) { 'it went on' }
                if ((Get-FileSnapshot) -cne $files) { 'files of the instance changed' }
                if ((Get-EngineSnapshot) -cne $engine -or (Get-Changes)) { "the engine changed: $((Get-Changes) -join '; ')" }
                if ($fx.log | Where-Object { $_ -match '^terraform (plan|apply)|^engine run|^backup' }) { 'it planned, applied, migrated or took a backup' }
                if ($next.Thrown -and $next.Thrown -notmatch $saysUnchanged) { "the error does not say that nothing was changed: $($next.Thrown)" }
            )
            if ($problems.Count) { throw "$($action[0]) while Caddy cannot be read: $($problems -join ' | ')" }
        }
        # Once Caddy answers, the state is what it serves, and the deploy can be repeated.
        $fx.caddyRead = $null
        Assert-Equal "$((Get-SlotState).active)" "$(((Get-CaddyView) -split '/')[0])"
        Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'the repeated deploy'
        Assert-Equal (Get-Agreement) "green green $releaseB $(Get-Backend $releaseB)"
    }

    Test-Case 'B3 an instant rollback whose switch fails is undone the same way, and the standby stays the way back' {
        New-TwoSlotInstance
        $fx['reads'] = 0
        # The rollback target is validated like a candidate, through the preview origin: the read after that fails once.
        $fx.caddyRead = { if (($fx.log -like 'smoke passed rollback-target *') -and $fx['reads'] -lt 1) { $fx['reads']++; @{ Exit = 255; Out = @(); Err = 'Error: container state improper' } } }
        $run = Invoke-DemoAction 'rollback'
        if (-not $run.Thrown) { throw 'The fixture did not fail the switch.' }
        Assert-Equal "$(Get-Agreement) | $(Get-SlotSummary) | $(@(Get-SlotChanges).Count)" "green green $releaseB $(Get-Backend $releaseB) | green: blue $releaseA standby verified, green $releaseB live verified | 0"
        Assert-Equal (Get-LastHistory) "rollback $releaseA failed switch-undone green"
        $fx.caddyRead = $null
        Assert-Done (Invoke-DemoAction 'rollback') 'the repeated rollback'
        Assert-Equal (Get-Agreement) "blue blue $releaseA $(Get-Backend $releaseA)"
    }

    # --- A failure behind the switch ------------------------------------------------------------

    Test-Case 'B3 a release that fails behind the switch is rolled back: traffic and the worker return, and the failed slot is removed' {
        New-DeployedInstance
        $blue = Get-SlotIds 'blue'
        Set-FakeFault 'smoke post-switch *' 'Server ready (database reachable)'
        $run = Invoke-DemoAction 'deploy' $releaseB
        if ($run.Thrown -notmatch '(?i)rolled back') { throw "Expected an automatic rollback, got: $($run.Thrown)" }
        Assert-Equal "$(Get-Agreement) | $(Get-SlotSummary) | $(Get-CaddyView) | $(Get-SlotIds 'blue') | $(Get-SlotIds 'green')" "blue blue $releaseA $(Get-Backend $releaseA) | blue: blue $releaseA live verified | blue/blue | $blue | gone gone"
    }

    # --- The saved state and the routing disagree ----------------------------------------------

    Test-Case 'B3 a deploy, rollback or cleanup that finds Caddy serving another slot makes the state follow the routing and does not run' {
        foreach ($action in @('deploy', $releaseC, $false), @('rollback', '', $false), @('cleanup', '', $true)) {
            New-TwoSlotInstance
            # As a switch killed after its first write leaves it: Caddy serves blue, everything else names green.
            Write-EdgeRouting 'blue' 'green'
            $ids = "$(Get-SlotIds 'blue') $(Get-SlotIds 'green')"
            $run = Invoke-DemoAction $action[0] $action[1] -Forced:$action[2]
            if (-not $run.Thrown) { throw "$($action[0]) ran although Caddy serves another slot than the state named." }
            Assert-Equal "$($action[0]) -> $(Get-Agreement) | $(Get-SlotIds 'blue') $(Get-SlotIds 'green') | $(@(Get-SlotChanges).Count)" "$($action[0]) -> blue blue $releaseA $(Get-Backend $releaseA) | $ids | 0"
            Assert-Equal "$($action[0]) -> $(@((Get-SlotState).slots.Keys | Sort-Object) -join ',') $(Get-LastHistory)" "$($action[0]) -> blue,green reconcile $releaseA interrupted reconciled blue"
            # What was asked for did not happen: no backup, no migration, no image of the requested release.
            $done = @($fx.log | Where-Object { $_ -match '^backup|^engine run .* migrate$' }) + @($fx.containers.Values | Where-Object { $_.Image -like '*a8three' } | ForEach-Object { $_.Name })
            if ($done.Count) { throw "$($action[0]): the requested action ran in part: $($done -join '; ')" }
            if ($run.Thrown -notmatch 'blue' -or $run.Thrown -notmatch 'green') { throw "$($action[0]): the error does not name both slots: $($run.Thrown)" }
            Assert-PreviewOnExistingSlot $action[0]
        }
    }

    Test-Case 'B3 routing to a slot the saved state does not hold changes nothing and is left to the operator' {
        foreach ($action in @('deploy', $releaseC, $false), @('rollback', '', $false), @('cleanup', '', $true)) {
            New-DeployedInstance
            Write-EdgeRouting 'green' 'green'
            $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
            $run = Invoke-DemoAction $action[0] $action[1] -Forced:$action[2]
            if (-not $run.Thrown -or $run.Thrown -notmatch $saysUnchanged) { throw "$($action[0]): expected a refusal that says nothing was changed, got: $($run.Thrown)" }
            Assert-Equal "$($action[0]) -> $((Get-FileSnapshot) -ceq $files) $((Get-EngineSnapshot) -ceq $engine) $(@(Get-Changes).Count)" "$($action[0]) -> True True 0"
        }
    }

    # --- Which standby a rollback returns to ---------------------------------------------------

    Test-Case 'B3 a slot kept after a failed deployment is not an instant-rollback target without -Force' {
        New-DeployedInstance
        # B fails behind the switch; A takes the traffic back and then fails its own check: both slots are kept.
        Set-FakeFault 'smoke post-switch *' 'Server ready (database reachable)'
        Set-FakeFault 'smoke post-rollback *' 'Storefront rendered by the web container'
        $run = Invoke-DemoAction 'deploy' $releaseB
        if (-not $run.Thrown) { throw 'The fixture did not fail the deploy.' }
        Assert-Equal "$(Get-SlotSummary) | $(Get-CaddyView)" "blue: blue $releaseA live verified, green $releaseB standby failed | blue/green"
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        $fx.log.Clear(); $fx.effects.Clear()
        $run = Invoke-DemoAction 'rollback'
        if ($run.Thrown -notmatch '-Force') { throw "Expected the rollback to be refused and to name -Force, got: $($run.Thrown)" }
        Assert-Equal "$((Get-FileSnapshot) -ceq $files) $((Get-EngineSnapshot) -ceq $engine) $(@(Get-Changes).Count) $(Get-CaddyView)" 'True True 0 blue/green'
        # -Force is the operator's decision, and it is recorded as that, not as a verified release.
        Assert-Done (Invoke-DemoAction 'rollback' -Forced) 'the forced rollback'
        Assert-Equal "$(Get-Agreement) | $(Get-SlotSummary)" "green green $releaseB $(Get-Backend $releaseB) | green: blue $releaseA standby verified, green $releaseB live operator-selected"
        # The way back to the verified release needs no flag.
        Assert-Done (Invoke-DemoAction 'rollback') 'the rollback to the verified release'
        Assert-Equal (Get-Agreement) "blue blue $releaseA $(Get-Backend $releaseA)"
    }

    # --- The preview origin --------------------------------------------------------------------

    Test-Case 'B3 the preview origin never points at a slot that was removed' {
        $removals = [ordered] @{
            'an automatic rollback' = { New-DeployedInstance; Set-FakeFault 'smoke post-switch *' 'Server ready'; $null = Invoke-DemoAction 'deploy' $releaseB }
            'a candidate that fails its validation' = { New-DeployedInstance; Set-FakeFault 'smoke candidate *' 'Server ready'; $null = Invoke-DemoAction 'deploy' $releaseB }
            'a forced cleanup of the standby' = { New-TwoSlotInstance; Assert-Done (Invoke-DemoAction 'cleanup' -Forced) 'cleanup' }
            'a cleanup after the retention ended' = {
                New-TwoSlotInstance
                $state = Get-SlotState; $state.slots['blue'].retainUntil = [DateTime]::UtcNow.AddMinutes(-1).ToString('o'); Save-SlotState $state
                Assert-Done (Invoke-DemoAction 'cleanup') 'cleanup'
            }
            'a cleanup of the candidate an undone switch left' = { New-DeployedInstance; Set-SwitchReadFault -Once; $null = Invoke-DemoAction 'deploy' $releaseB; $fx.caddyRead = $null; Assert-Done (Invoke-DemoAction 'cleanup' -Forced) 'cleanup' }
        }
        foreach ($case in $removals.Keys) {
            & $removals[$case]
            $state = Get-SlotState
            Assert-Equal "$case -> $(@($state.slots.Keys).Count) $(@($fx.containers.Keys | Where-Object { $_ -match '-(server|web)-' }).Count)" "$case -> 1 2"
            Assert-PreviewOnExistingSlot $case
            Assert-Equal "$case -> $(Get-CaddyView)" "$case -> $($state.active)/$($state.active)"
        }
    }

    Test-Case 'B3 a cleanup before the retention ended keeps the standby, and the preview origin stays on it' {
        New-TwoSlotInstance
        $blue = Get-SlotIds 'blue'
        Assert-Done (Invoke-DemoAction 'cleanup') 'cleanup'
        Assert-Equal "$(Get-SlotIds 'blue') $(Get-CaddyView) $(@(Get-Removals).Count)" "$blue green/blue 0"
    }

    # --- Invariants of deploys that stand -------------------------------------------------------

    Test-Case 'B3 deploys repeated over each other keep one live slot that Caddy, the state, the settings and the worker agree on' {
        New-DeployedInstance
        foreach ($step in @($releaseB, 'green'), @($releaseC, 'blue'), @($releaseA, 'green')) {
            Assert-Done (Invoke-DemoAction 'deploy' $step[0]) "deploy of $($step[0])"
            Assert-Equal (Get-Agreement) "$($step[1]) $($step[1]) $($step[0]) $(Get-Backend $step[0])"
            $state = Get-SlotState
            Assert-Equal "$(@($state.slots.Keys | Where-Object { $state.slots[$_].role -eq 'live' }) -join ',') $(@($state.slots.Keys).Count)" "$($step[1]) 2"
            Assert-PreviewOnExistingSlot "deploy of $($step[0])"
        }
        Assert-Equal (@(Get-DemoHistory | ForEach-Object { "$($_['release']) $($_['status'])" }) -join '|') "$releaseA succeeded|$releaseB succeeded|$releaseC succeeded|$releaseA succeeded"
    }
} finally { Complete-Acceptance }
Complete-TestRun
