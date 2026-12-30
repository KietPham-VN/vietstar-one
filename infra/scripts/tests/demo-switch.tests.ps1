#Requires -Version 7.4
# Tests the live switch and what holds around it (infra/scripts/demo/switch.ps1,
# demo/slots.ps1, demo/recovery.ps1; vietstar-docs:blue-green): what each
# failure of the forward switch leaves and what the next deploy, rollback or
# cleanup does with it; that the routing is read back from Caddy before
# anything is claimed, and unknown routing is called unknown; that the preview
# origin never points at a removed slot; which standby a rollback returns to;
# and the invariants of a deploy that stands. The fixture is
# demo-switch-fixture.ps1; demo-state.tests.ps1 covers what task demo:up and the
# other actions do when the saved records cannot be trusted. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot 'demo-switch-fixture.ps1')

try {
    $null = New-Item -ItemType Directory -Path $scratch

    # --- The forward switch (G2) ---

    Test-Case 'a switch whose routing files cannot be written is undone and the deploy can be repeated' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ edge = $always }
        Assert-Like $run.Thrown '*switch to slot blue (release-c) did not complete and was undone: Caddy serves the live origin from slot green (release-b)*repeat the deploy*No space left on device*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery) | $($script:settings.release) $($script:worker)" "green/blue | $starting | switch-undone green | release-b release-b-backend"
        Assert-Equal (Get-HistoryLines) 'deploy release-c live=green recovery=switch-undone slot=blue status=failed'
        Assert-Equal "$('shared' -in $script:calls) $($run.Report.switchedAt)" 'False '
        # The candidate that stayed is replaced by the repeated deploy, which then stands.
        $run = Invoke-TestDeploy
        Assert-Equal "[$($run.Thrown)] $(Get-Edge) | $(Get-Slots)" '[] blue/green | blue: blue release-c live verified, green release-b standby verified'
        Assert-AtRest 'blue' 'release-c'
    }

    Test-Case 'a live file that changed before the preview file failed is put back, and Caddy is seen to serve the previous slot' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ edge = { param($n) if ($n -eq 1) { 'No space left on device' } } }
        Assert-Like $run.Thrown '*did not complete and was undone*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery)" "green/blue | $starting | switch-undone green"
    }

    Test-Case 'a read-back that fails once after the files changed is undone and verified, not assumed' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ caddy = { param($n) if ($n -eq 0) { 'exec: container state improper' } } }
        Assert-Like $run.Thrown '*did not complete and was undone*container state improper*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery)" "green/blue | $starting | switch-undone green"
    }

    Test-Case 'a slot state or a release that cannot be recorded after the routing changed is undone' {
        foreach ($step in 'state', 'release') {
            Reset-Instance
            $run = Invoke-TestDeploy -Fail @{ $step = 'No space left on device' }
            Assert-Like $run.Thrown '*did not complete and was undone*No space left on device*'
            Assert-Equal "$step $(Get-Edge) | $(Get-Slots) | $($run.Recovery) | $($script:settings.release)" "$step green/blue | $starting | switch-undone green | release-b"
        }
    }

    Test-Case 'routing that cannot be read back is reported as unknown, never as a guess, and both slots are kept' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ caddy = { 'cannot exec into the container' } }
        Assert-Like $run.Thrown '*was interrupted and could not be undone: which slot serves the live origin is unknown*Both slots are kept*Undo failure: *cannot exec*'
        Assert-Equal "$($run.Recovery) | $(Get-Slots) | $(Get-HistoryLines)" "switch-interrupted unknown | $starting | deploy release-c live=unknown recovery=switch-interrupted slot=blue status=failed"
        # While Caddy cannot be asked, the next action does nothing on the saved state alone.
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $script:calls.Clear(); $script:fault = @{ caddy = { 'cannot exec into the container' } }
        try { foreach ($action in { Invoke-Deploy }, { Invoke-Rollback }, { Invoke-SlotCleanup }) { Assert-Fails $action 'Which slot serves the live origin is unknown*saved slot state names slot green (release-b)*Nothing was changed*' } } finally { $script:fault = @{} }
        Assert-Equal "$(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "$before []"
    }

    Test-Case 'a saved state that cannot be read back after a failed switch leaves the switch failure as the error and assumes nothing' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ edge = { param($n) if ($n -ge 1) { Set-Content -LiteralPath $slotStateFile -Value '{'; 'Read-only file system' } } }
        Assert-Like $run.Thrown '*was interrupted and could not be undone*Read-only file system*could not be read back*'
        Assert-Equal $run.Recovery 'switch-interrupted blue'
    }

    Test-Case 'a switch that cannot be undone says which slot Caddy serves and which one the saved state names' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ edge = { param($n) if ($n -ge 1) { 'Read-only file system' } } }
        Assert-Like $run.Thrown '*was interrupted and could not be undone: Caddy serves the live origin from slot blue, and the saved slot state names slot green as live. Both slots are kept*Read-only file system*makes the state follow the routing and stops*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery)" "blue/blue | $starting | switch-interrupted blue"
        Assert-Equal "$('apply' -in @($script:calls | Select-Object -Skip ([array]::IndexOf($script:calls.ToArray(), 'smoke candidate blue')))) $($script:worker)" 'False release-b-backend'
    }

    Test-Case 'an instant rollback whose switch fails is undone the same way, and the standby stays the standby' {
        Reset-Instance -Standby 'release-a'
        $run = Invoke-TestRollback @{ state = 'No space left on device' }
        Assert-Like $run.Thrown '*switch to slot blue (release-a) did not complete and was undone*repeat the rollback*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $([bool] (Get-SlotState).slots['blue'].retainUntil)" 'green/blue | green: blue release-a standby verified, green release-b live verified | True'
    }

    # --- The next action after a switch that was killed or could not be undone (G2) ---

    Test-Case 'a deploy, rollback or cleanup that finds Caddy serving another slot makes the saved state follow it and stops' {
        foreach ($action in { $Image = 'release-d'; Invoke-Deploy }, { Invoke-Rollback }, { $Force = $true; Invoke-SlotCleanup }) {
            # Killed after the live file changed: C serves from blue, and nothing else was recorded.
            Reset-Instance -Candidate 'release-c'
            Write-EdgeRouting 'blue' 'green'
            Assert-Fails $action 'Caddy serves the live origin from slot blue, but the saved slot state names slot green (release-b) as live*now follows the routing: slot blue (release-c, unverified) is live, slot green is the standby until *the worker runs release-c*Nothing else was done*task demo:rollback returns to slot green.'
            Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($script:calls -join ',') | $(Get-HistoryLines)" 'blue/green | blue: blue release-c live unverified, green release-b standby verified | shared | reconcile release-c live=blue recovery=reconciled slot=blue standing=unverified status=interrupted'
            Assert-AtRest 'blue' 'release-c'
            # Repeated, the action runs: here the rollback, which returns to the release that was verified.
            $run = Invoke-TestRollback
            Assert-Equal "[$($run.Thrown)] $(Get-Edge) | $(Get-Slots)" '[] green/blue | green: blue release-c standby unverified, green release-b live verified'
            Assert-AtRest 'green' 'release-b'
        }
    }

    Test-Case 'a worker that cannot follow the reconciled state is said, and does not block the way back' {
        Reset-Instance -Candidate 'release-c'
        Write-EdgeRouting 'blue' 'green'
        $script:fault = @{ worker = 'worker did not become ready' }
        try { Assert-Fails { Assert-SlotsReady } '*now follows the routing*the worker did not follow (worker did not become ready)*' } finally { $script:fault = @{} }
        Assert-Equal "$((Get-SlotState).active) $($script:settings.release) $($script:worker)" 'blue release-b release-b-backend'
        Assert-Like "$(Assert-SlotsReady 3>&1)" '*settings name release-b as deployed, but live slot blue runs release-c*'
        Assert-Equal "[$((Invoke-TestRollback).Thrown)]" '[]'
        Assert-AtRest 'green' 'release-b'
    }

    Test-Case 'routing to a slot the saved state does not hold changes nothing and is left to the operator' {
        Reset-Instance
        Write-EdgeRouting 'blue' 'green'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        foreach ($action in { Invoke-Rollback }, { $Force = $true; Invoke-SlotCleanup }) { Assert-Fails $action '*The state holds no release for slot blue*nothing was changed*task demo:up*' }
        Assert-Equal "$(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')$(Get-HistoryLines)]" "blue/green $before []"
    }

    Test-Case 'a history that cannot be written does not turn a deploy that stands into a failure' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ history = 'image inspect failed' }
        Assert-Equal "[$($run.Thrown)] $(@($run.Report.steps | Where-Object { $_.step -eq 'history' } | ForEach-Object { "$($_.status) $($_.detail)" }) -join '|')" '[] failed The history entry could not be written: image inspect failed'
        Assert-AtRest 'blue' 'release-c'
    }

    # --- The preview origin (G3) ---

    Test-Case 'the preview origin follows the live slot when it is the only one, and the standby when there is one' {
        Reset-Instance
        Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
        $null = Initialize-EdgeRouting
        Assert-Equal (Get-Edge) 'green/green'
        Reset-Instance -Standby 'release-a'
        Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
        $null = Initialize-EdgeRouting
        Assert-Equal (Get-Edge) 'green/blue'
    }

    Test-Case 'the preview origin never stays on a slot that was removed' {
        $removals = [ordered] @{
            'an automatic rollback' = { Reset-Instance; $script:smoke = @{ 'post-switch' = 'Injected fault: post-switch' }; Assert-Like (Invoke-TestDeploy).Thrown '*rolled back automatically*' }
            'a candidate that fails validation' = { Reset-Instance; $script:smoke = @{ candidate = 'Server ready' }; Assert-Like (Invoke-TestDeploy).Thrown '*failed before the switch*' }
            'a cleanup after the retention' = { Reset-Instance -Standby 'release-a'; $state = Get-SlotState; $state.slots['blue'].retainUntil = [DateTime]::UtcNow.AddMinutes(-1).ToString('o'); Save-SlotState $state; $null = Invoke-SlotCleanup 6>&1 }
            'a forced cleanup' = { Reset-Instance -Standby 'release-a'; $Force = $true; $null = Invoke-SlotCleanup 6>&1 }
            'a cleanup of what an undone switch left' = { Reset-Instance; $null = Invoke-TestDeploy -Fail @{ edge = $always }; $null = Invoke-SlotCleanup 6>&1 }
        }
        foreach ($case in $removals.Keys) {
            & $removals[$case]
            Assert-Equal "$($case): $(Get-Edge) | $(Get-Slots)" "$($case): green/green | green: green release-b live verified"
            Assert-AtRest 'green' 'release-b'
        }
        # A manual rollback removes nothing: the preview origin is on the slot it left.
        Reset-Instance -Standby 'release-a'
        $null = Invoke-TestRollback
        Assert-Equal "$(Get-Edge) | $(Get-Slots)" 'blue/green | blue: blue release-a live verified, green release-b standby verified'
    }

    Test-Case 'no slot is removed while Caddy routes an origin to it, or while that cannot be read' {
        Reset-Instance -Standby 'release-a'
        $state = Get-SlotState
        Assert-Fails { Remove-Slot $state 'blue' } 'Slot blue is not removed: Caddy routes the preview origin to it.'
        Assert-Fails { Remove-Slot $state 'green' } 'Slot green is not removed: Caddy routes the live origin to it.'
        Set-EdgeRouting 'green' 'green' 6> $null
        $script:fault = @{ caddy = { 'cannot exec into the container' } }
        try { Assert-Fails { Remove-Slot $state 'blue' } '*does not show the live slot through its mount*' } finally { $script:fault = @{} }
        Assert-Equal "$(Get-Slots) [$($script:calls -join ',')]" 'green: blue release-a standby verified, green release-b live verified []'
    }

    Test-Case 'a preview origin left on a removed slot is corrected by the next action' {
        Reset-Instance
        Write-EdgeRouting 'green' 'blue'
        Assert-Like "$(Assert-SlotsReady 6>&1)" '*preview origin pointed at slot blue, not at slot green*'
        Assert-Equal (Get-Edge) 'green/green'
    }

    # --- Which standby a rollback returns to (G4) ---

    Test-Case 'a slot kept after a failed deploy is not what a rollback returns to, unless -Force says so' {
        Reset-Instance
        # C fails behind the switch, B takes the traffic back and then fails its own check: both slots are kept.
        $script:smoke = @{ 'post-switch' = 'Injected fault: post-switch'; 'post-rollback' = 'Server ready (database reachable)' }
        $run = Invoke-TestDeploy
        Assert-Equal "$($run.Recovery) | $(Get-Edge) | $(Get-Slots)" 'rollback-failed green | green/blue | green: blue release-c standby failed, green release-b live verified'
        if ("$(Show-SlotState 6>&1)" -notmatch 'standby  release-c \(kept until \S+Z\) \[failed: kept for diagnostics, not a rollback target\]') { throw "Status: $(Show-SlotState 6>&1)" }
        $script:smoke = @{}; $script:calls.Clear()
        $run = Invoke-TestRollback
        Assert-Like $run.Thrown 'Slot blue (release-c) is not a rollback target: its deployment failed behind the switch and it is kept for diagnostics*-Image <release>*-Force*task demo:cleanup -- -Force removes it.'
        Assert-Equal "$(Get-Edge) [$($script:calls -join ',')]" 'green/blue []'
        $Force = $true
        $run = Invoke-TestRollback
        Assert-Like $run.Said '*Returning to slot blue (release-c) although its deployment failed*-Force was given*operator-selected*'
        Assert-Equal "[$($run.Thrown)] $(Get-Edge) | $(Get-Slots)" '[] blue/green | blue: blue release-c live operator-selected, green release-b standby verified'
        Assert-Like (Get-HistoryLines) '*|rollback release-c override=failed slot=blue standby=healthy status=succeeded'
        # The way back to the verified release needs no flag; the slot it leaves is no rollback target afterwards.
        $Force = $false
        $run = Invoke-TestRollback
        Assert-Like $run.Said '*Slot blue (release-c) is kept until * for diagnostics, not as a rollback target (operator-selected)*'
        Assert-Like (Invoke-TestRollback).Thrown 'Slot blue (release-c) is not a rollback target: an operator returned to it with -Force*'
    }

    Test-Case 'a deploy that failed and stayed live is recorded as failed, and its verified standby remains the way back' {
        Reset-Instance
        $script:smoke = @{ 'post-switch' = 'Injected fault: post-switch'; 'rollback-target' = 'Declared containers are running' }
        $run = Invoke-TestDeploy
        Assert-Equal "$($run.Recovery) | $(Get-Edge) | $(Get-Slots)" 'not-rolled-back blue | blue/green | blue: blue release-c live failed, green release-b standby verified'
        $script:smoke = @{}
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] green: blue release-c standby failed, green release-b live verified'
    }

    Test-Case 'a standby found down is degraded, and a rollback returns to it once it passes validation' {
        Reset-Instance
        $script:degraded = "$prefix-server-green is exited, not running"
        $run = Invoke-TestDeploy
        Assert-Equal "[$($run.Thrown)] $(Get-Slots)" '[] blue: blue release-c live verified, green release-b standby degraded'
        Assert-Like $run.Said '*Slot green (release-b) is degraded: a rollback to it is refused until its containers run again*'
        $script:degraded = ''
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] green: blue release-c standby verified, green release-b live verified'
    }

    Test-Case 'a slot state from before standings loads, and is read by its role and the history' {
        Reset-Instance -Standby 'release-a'
        $state = Get-SlotState
        foreach ($slot in 'blue', 'green') { $state.slots[$slot].Remove('standing') }
        Save-SlotState $state
        Assert-Equal (Get-Slots) 'green: blue release-a standby verified, green release-b live verified'
        if ("$(Show-SlotState 6>&1)" -match '\[') { throw "Status: $(Show-SlotState 6>&1)" }
        # A rollback whose switch was undone never reached the standby: it stays the way back.
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; status = 'failed'; recovery = 'switch-undone' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby verified, green release-b live verified'
        # The history says the standby's deploy failed and stayed: it was kept, not verified.
        $script:history.Add(@{ action = 'deploy'; release = 'release-a'; status = 'failed'; recovery = 'rollback-failed' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby failed, green release-b live verified'
        Assert-Like (Invoke-TestRollback).Thrown 'Slot blue (release-a) is not a rollback target*'
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; status = 'succeeded' })
        $state.slots['blue'].role = 'candidate'
        Assert-Equal "$(Get-SlotStanding (Get-SlotState).slots['blue']) $(Get-SlotStanding $state.slots['blue'])" 'verified unverified'
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] blue: blue release-a live verified, green release-b standby verified'
    }

    Test-Case 'a rollback target whose failure reached the history but not the slot state is refused all the same' {
        # A rollback to blue failed behind its switch and 'failed' could not be saved; the way back to green worked.
        Reset-Instance -Standby 'release-a'
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; slot = 'blue'; status = 'failed'; recovery = 'rollback-failed'; live = 'blue' })
        $script:history.Add(@{ action = 'rollback'; release = 'release-b'; slot = 'green'; status = 'succeeded' })
        Assert-Equal "$((Get-SlotState).slots['blue'].standing) | $(Get-Slots)" 'verified | green: blue release-a standby failed, green release-b live verified'
        $run = Invoke-TestRollback
        Assert-Like $run.Thrown 'Slot blue (release-a) is not a rollback target: its deployment failed behind the switch*-Force*'
        Assert-Equal "$(Get-Edge) [$($script:calls -join ',')]" 'green/blue []'
        # A failure of the same release in the other slot, or one that never reached this slot, says nothing of it.
        $script:history.Clear()
        $script:history.Add(@{ action = 'deploy'; release = 'release-a'; slot = 'green'; status = 'failed'; recovery = 'rollback-failed'; live = 'green' })
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; slot = 'blue'; status = 'failed'; recovery = 'switch-undone'; live = 'green' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby verified, green release-b live verified'
        # Any other recorded standing is kept as it is.
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; slot = 'blue'; status = 'failed'; recovery = 'rollback-failed'; live = 'blue' })
        foreach ($standing in 'degraded', 'operator-selected', 'unverified') {
            $state = Get-SlotState; $state.slots['blue'].standing = $standing; Save-SlotState $state
            Assert-Equal (Get-SlotStanding (Get-SlotState).slots['blue'] 'blue') $standing
        }
        $state.slots['blue'].standing = 'verified'; Save-SlotState $state
        Assert-Equal (Get-SlotStanding (Get-SlotState).slots['blue'] 'blue') 'failed'
        # A later entry that succeeded establishes it again: the rollback returns to it without a flag.
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; slot = 'blue'; status = 'succeeded' })
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] blue: blue release-a live verified, green release-b standby verified'
    }

    Test-Case 'a reconcile writes down what a state from before standings said by its roles: a candidate made live stays unverified' {
        Reset-Instance -Candidate 'release-c'
        $state = Get-SlotState
        foreach ($slot in 'blue', 'green') { $state.slots[$slot].Remove('standing') }
        Save-SlotState $state
        Write-EdgeRouting 'blue' 'green'
        Assert-Fails { Invoke-Rollback } '*now follows the routing: slot blue (release-c, unverified) is live*'
        Assert-Equal "$((Get-SlotState).slots['blue']['standing']) $((Get-SlotState).slots['green']['standing']) | $(Get-Slots)" 'unverified verified | blue: blue release-c live unverified, green release-b standby verified'
        # Back to the verified release, and then no way to the candidate again without -Force.
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] green: blue release-c standby unverified, green release-b live verified'
        Assert-Like (Invoke-TestRollback).Thrown 'Slot blue (release-c) is not a rollback target: it never completed its validation as the live slot*'
        Assert-Equal (Get-Edge) 'green/blue'
    }

    # --- Invariants (G5) ---

    Test-Case 'deploys repeated over each other keep one live slot, with the routing, the state, the settings and the worker in agreement' {
        Reset-Instance
        foreach ($step in @('release-c', 'blue'), @('release-c', 'green'), @('release-d', 'blue')) {
            Assert-Equal "[$((Invoke-TestDeploy $step[0]).Thrown)]" '[]'
            Assert-AtRest $step[1] $step[0]
        }
        Assert-Equal (Get-HistoryLines) 'deploy release-c slot=blue standby=healthy status=succeeded|deploy release-c slot=green standby=healthy status=succeeded|deploy release-d slot=blue standby=healthy status=succeeded'
        $script:calls.Clear()
        $null = Invoke-SlotCleanup 6>&1
        Assert-Equal "$($script:calls -join ',') | $(Get-Slots)" ' | blue: blue release-d live verified, green release-c standby verified'
    }

    Test-Case 'a rollback classifies the migrations by the release of the live slot, not by settings an interrupted switch left behind' {
        Reset-Instance -Standby 'release-a'
        # The switch to release-b was killed before it recorded the release: the settings still name release-a.
        $script:settings.release = 'release-a'; $script:settings.images = Get-Image 'release-a'
        Set-Item function:Assert-RollbackSafe $realRollbackSafe
        Set-Item function:Get-MigratePlan $realMigratePlan
        function Invoke-Admin($State, [string] $Reference, [string[]] $Arguments, [switch] $Capture) {
            $script:calls.Add("admin $Reference $Arguments")
            $script:adminOutput = switch ("$Reference $Arguments") {
                'release-a-backend migrate-status' { 'schema: Current; applied 1, pending [], unknown to this release [M2]' }
                'release-b-backend migrate-plan' { '{"migrations":[{"id":"M1","phase":"expand"},{"id":"M2","phase":"expand"}]}' }
                default { '{"migrations":[{"id":"M1","phase":"expand"}]}' }
            }
        }
        $run = Invoke-TestRollback
        Assert-Equal "[$($run.Thrown)] $(Get-Slots)" '[] blue: blue release-a live verified, green release-b standby verified'
        Assert-Like $run.Said '*Schema: release-a does not know M2, all expansions it tolerates.*'
        Assert-Equal "$('admin release-b-backend migrate-plan' -in $script:calls) $('admin release-a-backend migrate-plan' -in $script:calls)" 'True False'
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
