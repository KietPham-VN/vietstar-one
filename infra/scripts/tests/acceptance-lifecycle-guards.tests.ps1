#Requires -Version 7.4
# Acceptance: what an action on record may lead the next one to (infra/scripts/demo/lifecycle.ps1, demo/switch.ps1,
# demo/status.ps1; vietstar-docs:demo-runbook, The record of an action).
#   - an operation that scripts from before the lifecycle have overtaken counts for nothing;
#   - a live slot that never passed its checks becomes no standby unasked, and the way back that is named is one;
#   - another release over a first deployment that stopped in its full apply needs -Force;
#   - the status names every release a container can hold.
# The scripts are demo.ps1's own over the engine and Terraform stand-ins of acceptance-fixture.ps1.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-lifecycle-guards.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-lifecycle-fixture.ps1')

try {
    # What the scripts from before the lifecycle do to a new record: they read it, change active and slots and write the
    # operation back as it was. Here their deploy of B into slot green, which completed.
    function Complete-DeployBefore {
        $state = Get-Content -LiteralPath $slotStateFile -Raw | ConvertFrom-Json -AsHashtable
        $state.slots['green'] = New-SlotEntry $releaseB (Get-ImageTags $releaseB) 'live'
        $state.active = 'green'; $state.slots['blue'].role = 'standby'; $state.slots['blue'].retainUntil = [DateTime]::UtcNow.AddMinutes(60).ToString('o')
        & $writeRecord $slotStateFile $state
        foreach ($role in @('server', 'backend'), @('web', 'web')) {
            Add-FakeContainer "$prefix-$($role[0])-green" (Get-ImageTags $releaseB)[$role[1]]
            $fx.tfState["module.$($role[1]).docker_container.$($role[0])[`"green`"]"] = "$prefix-$($role[0])-green"
        }
        Write-EdgeRouting 'green' 'blue'
        $shared = Get-ServiceImages (Get-ImageTags $releaseB) $state.keycloak
        $fx.containers["$prefix-worker"].Image = $shared.backend; $fx.containers["$prefix-keycloak"].Image = $shared.keycloak
        Save-Release $releaseB $shared
        $fx.log.Clear(); $fx.effects.Clear()
    }
    Test-Case 'an up that did not finish does not count once scripts from before the lifecycle have made another slot live' {
        foreach ($step in 'the migrations', 'the full apply, between two changes') {
            foreach ($action in 'up', 'deploy', 'rollback', 'cleanup', 'start') {
                $what = "$step, $action"
                Stop-At $starts['another release, without a standby'] $step $true
                Complete-DeployBefore
                $bytes, $green = (Get-RecordBytes), (Get-SlotIds 'green')
                $said = (Invoke-DemoAction 'status').Said
                Assert-Equal "$what $(Get-RecordBytes)" "$what $bytes"
                if (-not $said.Contains("none that counts. The task demo:up to $releaseC in slot blue was interrupted at step") -or $said -match 'completes it|stop until then') { throw "$($what): the status said: $said" }
                $run = Invoke-DemoAction $action $(if ($action -eq 'deploy') { $releaseA })
                Assert-Done $run $what
                if ($run.Said.Contains($releaseC)) { throw "$($what): it still goes by the up to $($releaseC): $($run.Said)" }
                # The release that serves is never replaced in place, and nothing brings the old operation back.
                Assert-Equal "$what $(Get-SlotIds 'green')" "$what $green"
                if ($action -eq 'up') { Assert-Equal (Get-SlotSummary) "green: green $releaseB live verified" }
                if ((Get-OperationSummary).Contains($releaseC)) { throw "$($what): $(Get-OperationSummary)" }
                Assert-Done (Invoke-DemoAction 'up') "$($what): up after it"
                if ((Get-SlotSummary).Contains($releaseC)) { throw "$($what): $(Get-SlotSummary)" }
            }
        }
    }

    Test-Case 'an operation counts only beside the live slot and the release it was written with' {
        $other = [ordered] @{ 'as it was' = { }; 'another release in the live slot' = { param($State) $State.slots['blue'].release = $releaseB }; 'another live slot with that release' = { param($State) $State.active = 'green'; $State.slots['green'].release = $releaseA } }
        foreach ($case in $other.Keys) {
            Stop-At $starts['another release, with a standby'] 'the migrations' $true
            $state = Get-Content -LiteralPath $slotStateFile -Raw | ConvertFrom-Json -AsHashtable
            & $other[$case] $state
            & $writeRecord $slotStateFile $state
            Assert-Equal "$case $((Get-SlotState).Contains('operation'))" "$case $($case -eq 'as it was')"
        }
    }

    Test-Case 'a first deployment that never passed is not made a standby by a failed deploy in the history or by a rollback with -Image' {
        foreach ($fault in 'smoke post-switch*', 'the switch') {
            Stop-At $starts['a first deployment'] 'the smoke test' $false
            if ($fault -eq 'the switch') { $fx.caddyRead = { if (($fx.log -like 'smoke passed candidate *') -and @($fx.log -like 'read once').Count -eq 0) { $fx.log.Add('read once'); @{ Exit = 255; Out = @(); Err = 'Error: container state improper' } } } } else { Set-FakeFault $fault }
            if (-not (Invoke-DemoAction 'deploy' $releaseB -Forced).Thrown) { throw 'The fixture did not fail the deploy.' }
            $fx.caddyRead = $null
            if (-not (Test-HistoryKept)) { throw 'The failed deploy left no history.' }
            foreach ($action in 'deploy', 'rollback') {
                $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
                $fx.log.Clear(); $fx.effects.Clear()
                $run = Invoke-DemoAction $action $releaseC
                $problems = @(Get-ChangeProblems $run $files $engine)
                if ($problems.Count -or -not $run.Thrown.Contains("task demo:$action -- -Instance $Instance -Image $releaseC -Force")) { throw "$fault, $($action): $($problems -join ' | ') $($run.Thrown)" }
            }
        }
        Stop-At $starts['a first deployment'] 'the smoke test' $false
        Assert-Done (Invoke-DemoAction 'rollback' $releaseB -Forced) 'the rollback with -Force'
        Assert-Equal (Get-SlotSummary) "green: blue $releaseA standby unverified, green $releaseB live verified"
    }

    Test-Case 'another release over a first deployment that stopped in its full apply needs -Force; its own needs none' {
        foreach ($action in 'up', 'deploy') {
            Stop-At $starts['a first deployment'] 'the full apply, between two changes' $true
            $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
            $run = Invoke-DemoAction $action $releaseB
            $problems = @(Get-ChangeProblems $run $files $engine)
            if ($problems.Count -or -not $run.Thrown.Contains("parts of $releaseA may run")) { throw "$($action): $($problems -join ' | ') $($run.Thrown)" }
            Assert-Done (Invoke-DemoAction $action $releaseB -Forced) "$action with -Force"
            Assert-Equal "$action $(Get-SlotSummary)" "$action blue: blue $releaseB live verified"
            Stop-At $starts['a first deployment'] 'the full apply, between two changes' $true
            Assert-Done (Invoke-DemoAction $action $releaseA) "$action of its own release"
        }
    }

    Test-Case 'the status names every recorded release a container can hold, the standby''s too' {
        Stop-At $starts['another release, with a standby'] 'the full apply, between two changes' $true
        $state = Get-SlotState; $state.operation.images.web = (Get-ImageTags $releaseA).web; Save-SlotState $state
        $fx.containers["$prefix-server-blue"].Image = (Get-ImageTags $releaseB).backend
        $said = (Invoke-DemoAction 'status').Said
        foreach ($part in "server-blue holds $releaseB (running)", "web-blue holds $releaseC or $releaseA (running)") { if (-not $said.Contains($part)) { throw "The status does not say '$part': $said" } }
    }

    Test-Case 'the status calls a container''s release unknown, not another image, when an image cannot be inspected' {
        Stop-At $starts['another release, with a standby'] 'the full apply, between two changes' $true
        $fx.containers["$prefix-server-blue"].Image = 'sha256:of-no-recorded-release'
        foreach ($case in @($null, 'another image'), @((Get-ImageTags $releaseA).backend, 'unknown')) {
            if ($case[0]) { $fx.missingImages.Add($case[0]) }
            $said = (Invoke-DemoAction 'status').Said
            if (-not $said.Contains("server-blue holds $($case[1]) (running)")) { throw "The status does not say '$($case[1])': $said" }
        }
    }

    Test-Case 'the releases of earlier full applies stay named until one was carried out' {
        Stop-At $starts['another release, without a standby'] 'the full apply, between two changes' $true
        $fx.containers["$prefix-worker"].Image = (Get-ImageTags $releaseC).backend
        foreach ($release in $releaseB, 'vietstar-one:local-a8four') {
            & $upSteps['the migrations']
            if (-not (Invoke-DemoAction 'up' $release -Forced).Thrown) { throw 'The fixture did not stop the up.' }
            Clear-UpFault
            $said = (Invoke-DemoAction 'status').Said
            if (-not $said.Contains("worker holds $releaseC")) { throw "The status lost the release that runs: $said" }
        }
        Assert-Equal "$(@((Get-SlotState).operation.earlier.release) -join ' ')" "$releaseC $releaseB"
        $run = Invoke-DemoAction 'up' $releaseA
        if (-not $run.Thrown.Contains("runs $releaseA, $releaseC, $releaseB, vietstar-one:local-a8four or a part of each")) { throw "The refusal: $($run.Thrown)" }
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal "$((Get-SlotState).operation.Contains('earlier'))" 'False'
    }

    Test-Case 'a refused deploy or rollback writes nothing, also where a slot that never started would be forgotten and the preview corrected' {
        foreach ($action in 'deploy', 'rollback') {
            Stop-At $starts['a first deployment'] 'the smoke test' $false
            $state = Get-SlotState
            $state.slots['green'] = New-SlotEntry $releaseB (Get-ImageTags $releaseB) 'candidate'
            $state['operation'] = New-Operation 'deploy' 'green' $releaseB (Get-ImageTags $releaseB) 'applying' 'slot-apply'
            Save-SlotState $state
            Write-EdgeRouting 'blue' 'green'
            $bytes, $files, $engine = (Get-RecordBytes), (Get-FileSnapshot), (Get-EngineSnapshot)
            $fx.log.Clear(); $fx.effects.Clear()
            $run = Invoke-DemoAction $action $releaseC
            $problems = @(Get-ChangeProblems $run $files $engine)
            if ($problems.Count -or $run.Thrown -notmatch 'never passed its validation') { throw "$($action): $($problems -join ' | ') $($run.Thrown)" }
            Assert-Equal "$action $(Get-RecordBytes)" "$action $bytes"
        }
    }

    Test-Case 'the status says one record, also where an action writes another meanwhile' {
        # Overtaken when it was read, and written anew before it is printed.
        Stop-At $starts['another release, without a standby'] 'the migrations' $true
        Complete-DeployBefore
        $readStanding = ${function:Get-SlotStanding}
        function Get-SlotStanding($Entry, $Slot) { $state = Get-Content -LiteralPath $slotStateFile -Raw | ConvertFrom-Json -AsHashtable; $state.operation.release = 'written-meanwhile'; & $writeRecord $slotStateFile $state; & $readStanding $Entry $Slot }
        try { $said = (Invoke-DemoAction 'status').Said } finally { Set-Item function:Get-SlotStanding $readStanding }
        if (-not $said.Contains("none that counts. The task demo:up to $releaseC") -or $said.Contains('written-meanwhile')) { throw "The status said: $said" }
        # Unfinished when it was read, and verified before the lock was seen free.
        Stop-At $starts['another release, without a standby'] 'the migrations' $true
        $script:ended = $false
        $running = ${function:Test-OperationRunning}
        function Test-OperationRunning { if (-not $script:ended) { $script:ended = $true; $state = Get-Content -LiteralPath $slotStateFile -Raw | ConvertFrom-Json -AsHashtable; $state.operation.state = 'verified'; & $writeRecord $slotStateFile $state }; $false }
        try { $said = (Invoke-DemoAction 'status').Said } finally { Set-Item function:Test-OperationRunning $running }
        if ($said -notmatch 'passed its checks' -or $said -match 'interrupted|completes it') { throw "The status said: $said" }
    }

    Test-Case 'a time or images that cannot be read do not end the status' {
        foreach ($damage in { param($Operation) $Operation.updatedAt = 'not-a-date' }, { param($Operation) $Operation.Remove('updatedAt') }, { param($Operation) $Operation.Remove('images') }, { param($Operation) $Operation.images = 'none' }) {
            Stop-At $starts['another release, without a standby'] 'the full apply, between two changes' $true
            $state = Get-Content -LiteralPath $slotStateFile -Raw | ConvertFrom-Json -AsHashtable
            & $damage $state.operation
            & $writeRecord $slotStateFile $state
            $run = Invoke-DemoAction 'status'
            Assert-Done $run "status, $damage"
            if ("$damage" -match 'updatedAt' -and -not $run.Said.Contains('(at an unknown time)') -or $run.Said -notmatch 'Routing    : Caddy serves' -or -not $run.Said.Contains("$prefix-postgres")) { throw "$($damage): the status said: $($run.Said)" }
        }
    }

    Test-Case 'a cleanup keeps the images of the release an up is still to apply' {
        New-RunningInstance
        Add-ReleaseHistory 'deploy' $releaseC (Get-ImageTags $releaseC) $null @{ slot = 'green'; status = 'failed' }
        & $upSteps['the migrations'] 2
        if (-not (Invoke-DemoAction 'up' $releaseC -Forced).Thrown) { throw 'The fixture did not stop the up.' }
        Clear-UpFault
        $run = Invoke-DemoAction 'cleanup' -Forced
        Assert-Done $run 'cleanup'
        if ($run.Said.Contains("Removed image $((Get-ImageTags $releaseC).backend)")) { throw "It removed what up needs: $($run.Said)" }
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal (Get-SlotState).slots['blue'].release $releaseC
    }

    Test-Case 'a deploy that was killed behind its switch is named, and the way back is the slot it left, not an up that removes it' {
        Stop-At $starts['a first deployment'] 'the smoke test' $true
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Set-FakeFault 'smoke post-switch*'
        $undo = ${function:Undo-Switch}
        function Undo-Switch { throw 'the process had ended' }
        $script:killed = $true
        try { $run = Invoke-DemoAction 'deploy' $releaseB } finally { $script:killed = $false; Set-Item function:Undo-Switch $undo }
        if (-not $run.Thrown) { throw 'The fixture did not stop the deploy.' }
        Remove-Item -LiteralPath $historyFile -ErrorAction Ignore
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        $fx.log.Clear(); $fx.effects.Clear()
        $run = Invoke-DemoAction 'deploy' $releaseC
        $problems = @(Get-ChangeProblems $run $files $engine)
        if ($problems.Count -or $run.Thrown -match 'first deployment|demo:up' -or -not $run.Thrown.Contains("The deploy to $releaseB in slot green was interrupted at step live") -or -not $run.Thrown.Contains("task demo:rollback -- -Instance $Instance returns to slot blue ($releaseA)")) { throw "$($problems -join ' | ') $($run.Thrown)" }
        Assert-Done (Invoke-DemoAction 'rollback') 'rollback'
        Assert-Equal ((Get-SlotState).active) 'blue'
    }

    Test-Case 'an up in place that never passed its smoke test is not called a first deployment' {
        Reset-Acceptance
        Assert-Done (Invoke-DemoAction 'up' $releaseA) 'the first up'
        & $upSteps['the smoke test'] 2
        if (-not (Invoke-DemoAction 'up' $releaseC -Forced).Thrown) { throw 'The fixture did not fail the up.' }
        Clear-UpFault
        $run = Invoke-DemoAction 'deploy' $releaseB
        if (-not $run.Thrown -or $run.Thrown -match 'first deployment' -or $run.Thrown -notmatch 'never passed its validation' -or -not $run.Thrown.Contains("task demo:up -- -Instance $Instance repeats them")) { throw "The deploy: $($run.Thrown)" }
    }

    Test-Case 'an instance starts with what is there when another release stopped in its full apply over a first deployment' {
        Reset-Acceptance
        & $upSteps['the smoke test']
        if (-not (Invoke-DemoAction 'deploy' $releaseA).Thrown) { throw 'the smoke test did not stop the first deployment' }
        Clear-UpFault
        $fx.interrupt = @{ Apply = $fx.applies + 2; After = 1 }
        if (-not (Invoke-DemoAction 'up' $releaseB -Forced).Thrown) { throw 'the full apply was not stopped' }
        Clear-UpFault
        $fx.containers.Remove("$prefix-server-blue")
        Assert-Equal "$((Get-SlotState).operation.action) $((Get-SlotState).operation.partial) $((Get-Settings).release)" "first-deployment True $releaseA"
        Assert-Done (Invoke-DemoAction 'stop') 'stop'
        $run = Invoke-DemoAction 'start'
        Assert-Done $run 'start'
        if (-not $run.Said.Contains("Without a container: $prefix-server-blue")) { throw "the start said: $($run.Said)" }
        Assert-Equal "$(@($fx.containers.Values | Where-Object Status -CNE 'running').Count)" '0'
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal (Get-SlotSummary) "blue: blue $releaseB live verified"
    }
} finally { Complete-Acceptance }
Complete-TestRun
