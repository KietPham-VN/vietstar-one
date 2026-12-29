#Requires -Version 7.4
# Acceptance: the lifecycle of an action on the slots as slots.json records it (infra/scripts/demo/lifecycle.ps1,
# demo/status.ps1; vietstar-docs:demo-runbook, The record of an action), and what every action does with it.
#   - task demo:up fails or is killed at each of its steps, from each starting state: active and slots say what was
#     applied, the operation says what was asked for and where it stopped, the status says so, and up completes;
#   - state x action: what up, deploy, rollback, cleanup, status, start and stop do behind each state;
#   - a release is verified only once its checks passed, and one that never was is no rollback target;
#   - a record from before the lifecycle is read as before and not written, and the reader from before it reads a new one.
# A kill is a failure whose last write never happened: what is in the file then is what a process that died there left.
# The scripts are demo.ps1's own over the engine and Terraform stand-ins of acceptance-fixture.ps1.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-lifecycle.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

# While $script:killed, the process does not live to record its own failure.
$script:killed = $false
$writeRecord = ${function:Write-PrivateJson}
function Write-PrivateJson([string] $File, $Value) {
    if ($script:killed -and $File -ceq $slotStateFile -and $Value['operation'] -and $Value['operation'].state -ceq 'failed') { throw 'the process had ended' }
    & $writeRecord $File $Value
}
function Get-Applied { $state = Get-SlotState; $state.Remove('operation'); $state | ConvertTo-Json -Depth 10 }
function Get-OperationSummary {
    $operation = (Get-SlotState)['operation']
    if ($operation) { "$($operation.action) $($operation.slot) $($operation.release) $(Get-OperationState $operation) $($operation.step)$(if ($operation.partial) { ' partial' })" } else { 'none' }
}
function Get-RecordBytes { "$([Convert]::ToHexString([IO.File]::ReadAllBytes($slotStateFile))) $((Get-Item -LiteralPath $slotStateFile).LastWriteTimeUtc.Ticks)" }

# What a stop at each step of $upSteps (acceptance-fixture.ps1) is recorded as.
$recordedStep = @{
    'the storage plan' = 'storage-plan'; 'the storage apply' = 'storage-apply'; 'the wait for PostgreSQL' = 'storage-health'; 'the Garage layout' = 'storage-health'
    'the migrations' = 'migrations'; 'the full plan' = 'full-plan'; 'the full apply, before its first change' = 'full-apply partial'
    'the full apply, between two changes' = 'full-apply partial'; 'the routing after the apply' = 'routing'; 'the wait for the instance' = 'health'; 'the smoke test' = 'smoke-test'
}
$starts = [ordered] @{
    'a first deployment' = @{ Reads = 0; Asked = $releaseA; Action = 'deploy'; Kind = 'first-deployment'; Release = $releaseA; New = { Reset-Acceptance } }
    'the same release, with a standby' = @{ Reads = 2; Asked = ''; Action = 'up'; Kind = 'up'; Release = $releaseA; New = { New-RunningInstance } }
    'another release, with a standby' = @{ Reads = 2; Asked = $releaseC; Action = 'up'; Kind = 'up'; Release = $releaseC; New = { New-RunningInstance } }
    'another release, without a standby' = @{ Reads = 2; Asked = $releaseC; Action = 'up'; Kind = 'up'; Release = $releaseC; New = { New-RunningInstance -WithoutStandby } }
}
# The start, and the action stopped at one step: it failed, or its process was killed there.
function Stop-At($Start, [string] $Step, [bool] $Killed) {
    $script:killed = $false
    & $Start.New
    $script:before = if (Test-Path -LiteralPath $slotStateFile) { Get-Applied }
    & $upSteps[$Step] $Start.Reads
    $script:killed = $Killed
    try { $run = Invoke-DemoAction $Start.Action $Start.Asked -Forced:($Start.Action -eq 'up' -and [bool] $Start.Asked) } finally { $script:killed = $false }
    if (-not $run.Thrown) { throw "$($Step): the step did not stop the action." }
    Clear-UpFault
}

try {
    Test-Case 'an up that stops at any step leaves the applied slots as they are until its full apply was carried out, and records what was asked for and the step' {
        foreach ($name in $starts.Keys) {
            foreach ($step in $upSteps.Keys) {
                foreach ($killed in $false, $true) {
                    $start = $starts[$name]
                    $what = "$name, $step, $(if ($killed) { 'killed' } else { 'failed' })"
                    Stop-At $start $step $killed
                    Assert-Equal "$what -> $(Get-OperationSummary)" "$what -> $($start.Kind) blue $($start.Release) $(if ($killed) { 'interrupted' } else { 'failed' }) $($recordedStep[$step])"
                    $applied = $step -in 'the routing after the apply', 'the wait for the instance', 'the smoke test'
                    if ($before -and -not $applied) { Assert-Equal "$what -> $(Get-Applied)" "$what -> $before" }
                    # What up puts there is not verified before its checks passed; a release that stays keeps its standing.
                    else { Assert-Equal "$what -> $(Get-SlotSummary)" "$what -> blue: blue $($start.Release) live $(if ($start.Asked) { 'unverified' } else { 'verified' })" }
                    # A status changes nothing, and names the release, the step and the command that completes it.
                    $bytes, $engine = (Get-RecordBytes), (Get-EngineSnapshot)
                    $status = Invoke-DemoAction 'status'
                    Assert-Done $status "$($what): status"
                    Assert-Equal "$what -> $(Get-RecordBytes) $(Get-EngineSnapshot)" "$what -> $bytes $engine"
                    $stepName = ($recordedStep[$step] -split ' ')[0]
                    $next = if ((Get-Settings)['images']) { "task demo:up -- -Instance $Instance completes" } else { "task demo:deploy -- -Instance $Instance -Image $($start.Release) completes" }
                    foreach ($part in "$($start.Release) in slot blue $(if ($killed) { 'was interrupted' } else { 'failed' }) at step $stepName", $next) { if (-not $status.Said.Contains($part)) { throw "$($what): the status does not say '$part': $($status.Said)" } }
                    if ($status.Said -match 'a switch was interrupted') { throw "$($what): the status blames a switch: $($status.Said)" }
                    # Every container of the instance stops and starts, the standby's too, and up completes.
                    if ($fx.containers.Count) {
                        Assert-Done (Invoke-DemoAction 'stop') "$($what): stop"
                        Assert-Equal "$what -> $(@($fx.containers.Values | Where-Object { $_.Status -eq 'running' }).Count) running" "$what -> 0 running"
                        Assert-Done (Invoke-DemoAction 'start') "$($what): start"
                    }
                    Assert-Done (Invoke-DemoAction $(if ((Get-Settings)['images']) { 'up' } else { 'deploy' }) $(if (-not (Get-Settings)['images']) { $start.Release })) "$($what): the repeat"
                    Assert-Equal "$what -> $(Get-SlotSummary) | $(Get-OperationSummary)" "$what -> blue: blue $($start.Release) live verified | $($start.Kind) blue $($start.Release) verified smoke-test"
                }
            }
        }
    }

    # --- state x action ---------------------------------------------------------------------------

    # Blue runs A, green is the standby with B; the up puts C into blue. What each action does behind each state:
    #   goes        it completes (up: with C)
    #   refuses     it stops, says that nothing was changed, and nothing was
    #   nothing     it completes and changes no container
    $after = [ordered] @{
        'no action recorded' = @{ up = 'goes'; deploy = 'goes'; rollback = 'goes'; cleanup = 'nothing'; start = 'nothing'; stop = 'goes'; Applied = $releaseA }
        'verified' = @{ up = 'goes'; deploy = 'goes'; rollback = 'goes'; cleanup = 'nothing'; start = 'nothing'; stop = 'goes'; Applied = $releaseA }
        'the storage plan' = @{ up = 'goes'; deploy = 'goes'; rollback = 'goes'; cleanup = 'nothing'; start = 'nothing'; stop = 'goes'; Applied = $releaseC }
        'the migrations' = @{ up = 'goes'; deploy = 'goes'; rollback = 'goes'; cleanup = 'nothing'; start = 'nothing'; stop = 'goes'; Applied = $releaseC }
        'the full apply, between two changes' = @{ up = 'goes'; deploy = 'refuses'; rollback = 'refuses'; cleanup = 'refuses'; start = 'nothing'; stop = 'goes'; Applied = $releaseC }
        'the smoke test' = @{ up = 'goes'; deploy = 'goes'; rollback = 'goes'; cleanup = 'nothing'; start = 'nothing'; stop = 'goes'; Applied = $releaseC }
    }
    Test-Case 'state x action: every action goes on, stops without a change or changes nothing, as the state of the last up asks' {
        foreach ($state in $after.Keys) {
            foreach ($killed in $(if ($upSteps.Contains($state)) { $false, $true } else { $false })) {
                foreach ($action in 'up', 'deploy', 'rollback', 'cleanup', 'start', 'stop') {
                    $what = "$state$(if ($killed) { ' (killed)' }), $action"
                    if ($upSteps.Contains($state)) { Stop-At $starts['another release, with a standby'] $state $killed }
                    else {
                        New-RunningInstance
                        $record = Get-SlotState
                        if ($state -eq 'verified') { $record['operation'] = New-Operation 'up' 'blue' $releaseA (Get-ImageTags $releaseA) 'verified' 'smoke-test' } else { $record.Remove('operation') }
                        Save-SlotState $record
                    }
                    $files, $engine, $live = (Get-FileSnapshot), (Get-EngineSnapshot), (Get-SlotIds 'blue')
                    $run = Invoke-DemoAction $action $(if ($action -eq 'deploy') { $releaseB })
                    if ($after[$state][$action] -eq 'refuses') {
                        $problems = @(Get-ChangeProblems $run $files $engine)
                        if ($problems.Count) { throw "$($what): $($problems -join ' | ')" }
                        foreach ($part in 'full-apply', "task demo:status -- -Instance $Instance shows", "task demo:up -- -Instance $Instance completes it", "task demo:up -- -Instance $Instance -Image $releaseA -Force") { if (-not $run.Thrown.Contains($part)) { throw "$($what): the refusal does not say '$part': $($run.Thrown)" } }
                        continue
                    }
                    Assert-Done $run $what
                    if ($after[$state][$action] -eq 'nothing') { Assert-Equal "$what -> $(Get-EngineSnapshot)" "$what -> $engine" }
                    if ($action -eq 'up') { Assert-Equal "$what -> $(Get-SlotSummary)" "$what -> blue: blue $($after[$state].Applied) live verified" }
                    # A deploy and a rollback move traffic to a slot that they validated, and never touch the one that served.
                    if ($action -in 'deploy', 'rollback') { Assert-Equal "$what -> $((Get-SlotState).active) $(((Get-CaddyView) -split '/')[0]) $(Get-SlotIds 'blue')" "$what -> green green $live" }
                }
            }
        }
    }

    Test-Case 'going back from a full apply that did not end needs -Force, and a third release does too; the release of that up needs none' {
        foreach ($asked in $releaseA, $releaseB) {
            Stop-At $starts['another release, with a standby'] 'the full apply, between two changes' $true
            $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
            $run = Invoke-DemoAction 'up' $asked
            $problems = @(Get-ChangeProblems $run $files $engine)
            if ($problems.Count -or -not $run.Thrown.Contains("live slot blue runs $releaseA, $releaseC or a part of each")) { throw "$($asked): $($problems -join ' | ') $($run.Thrown)" }
            Assert-Done (Invoke-DemoAction 'up' $asked -Forced) "$asked with -Force"
            Assert-Equal "$(Get-SlotSummary) $($fx.containers["$prefix-server-blue"].Image) $($fx.containers["$prefix-worker"].Image)" "blue: blue $asked live verified $((Get-ImageTags $asked).backend) $((Get-ImageTags $asked).backend)"
        }
        Stop-At $starts['another release, with a standby'] 'the full apply, between two changes' $true
        Assert-Done (Invoke-DemoAction 'up' $releaseC) 'the release of the up'
        # Before the full apply nothing of a slot changed: the recorded release needs no -Force.
        Stop-At $starts['another release, with a standby'] 'the migrations' $true
        Assert-Done (Invoke-DemoAction 'up' $releaseA) 'the recorded release'
        Assert-Equal (Get-SlotSummary) "blue: blue $releaseA live verified"
    }

    Test-Case 'a full apply that did not end stays on record through a repeat that stops before its own' {
        Stop-At $starts['another release, with a standby'] 'the full apply, between two changes' $true
        foreach ($step in 'the storage plan', 'the migrations') {
            & $upSteps[$step] 2
            $script:killed = $true
            try { $null = Invoke-DemoAction 'up' } finally { $script:killed = $false }
            Clear-UpFault
            Assert-Equal (Get-OperationSummary) "up blue $releaseC interrupted $($recordedStep[$step]) partial"
            if ((Invoke-DemoAction 'deploy' $releaseB).Thrown -notmatch 'Nothing was changed') { throw "$($step): the deploy went on." }
        }
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal (Get-OperationSummary) "up blue $releaseC verified smoke-test"
    }

    Test-Case 'behind a full apply that did not end the status says what each container holds, and a start goes on without the ones that are missing' {
        Stop-At $starts['another release, with a standby'] 'the full apply, between two changes' $true
        # The engine as that apply can leave it: the server was replaced, the renderer removed and not created again.
        $fx.containers["$prefix-server-blue"].Image = (Get-ImageTags $releaseC).backend
        $fx.containers.Remove("$prefix-web-blue")
        foreach ($container in $fx.containers.Values) { $container.Status = 'exited' }
        $run = Invoke-DemoAction 'status'
        Assert-Done $run 'status'
        $said = $run.Said
        foreach ($part in "server-blue holds $releaseC (exited)", 'web-blue does not exist', "server-green holds $releaseB (exited)", "web-green holds $releaseB (exited)") { if (-not $said.Contains($part)) { throw "The status does not say '$part': $said" } }
        $run = Invoke-DemoAction 'start'
        Assert-Done $run 'start'
        if (-not $run.Said.Contains("Without a container: $prefix-web-blue. ") -or -not $run.Said.EndsWith("task demo:up -- -Instance $Instance") -or $run.Said -match 'is running') { throw "The start said: $($run.Said)" }
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal "$(Get-SlotSummary) $(Get-SlotIds 'green')" "blue: blue $releaseC live verified gone gone"
    }

    # --- Standing -----------------------------------------------------------------------------------

    Test-Case 'a first deployment whose smoke test failed becomes no standby without -Force and no rollback target with it' {
        Stop-At $starts['a first deployment'] 'the smoke test' $false
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        $run = Invoke-DemoAction 'deploy' $releaseB
        $problems = @(Get-ChangeProblems $run $files $engine)
        if ($problems.Count -or $run.Thrown -notmatch "task demo:up -- -Instance $Instance repeats them" -or $run.Thrown -notmatch '-Force') { throw "$($problems -join ' | ') $($run.Thrown)" }
        # A forced deploy that fails before its switch does not make the next one go on unasked.
        Set-FakeFault 'smoke candidate*'
        if (-not (Invoke-DemoAction 'deploy' $releaseB -Forced).Thrown) { throw 'The fixture did not fail the deploy.' }
        Assert-Equal "$(Get-SlotSummary) | $(Get-OperationSummary)" "blue: blue $releaseA live unverified | deploy green $releaseB failed preview"
        if ((Invoke-DemoAction 'deploy' $releaseB).Thrown -notmatch 'never passed its validation') { throw 'The next deploy went on.' }
        $run = Invoke-DemoAction 'deploy' $releaseB -Forced
        Assert-Done $run 'the deploy with -Force'
        Assert-Equal "$(Get-SlotSummary) | $(Get-OperationSummary)" "green: blue $releaseA standby unverified, green $releaseB live verified | deploy green $releaseB verified live"
        $refused = Invoke-DemoAction 'rollback'
        if ($refused.Thrown -notmatch 'is not a rollback target' -or (Get-SlotState).active -cne 'green') { throw "The rollback chose it: $($refused.Thrown) $(Get-SlotSummary)" }
    }

    Test-Case 'a first deployment that up completed is verified, and a new process neither repeats it nor writes the record' {
        Stop-At $starts['a first deployment'] 'the smoke test' $true
        Assert-Done (Invoke-DemoAction 'up') 'up'
        $bytes, $engine = (Get-RecordBytes), (Get-EngineSnapshot)
        $said = (Invoke-DemoAction 'status').Said
        if ($said -notmatch 'The first deployment of \S+ in slot blue passed its checks' -or $said -match 'failed|interrupted') { throw "The status said: $said" }
        Assert-Done (Invoke-DemoAction 'start') 'start'
        Assert-Equal "$(Get-RecordBytes) $(Get-EngineSnapshot)" "$bytes $engine"
        Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'deploy'
        Assert-Done (Invoke-DemoAction 'rollback') 'rollback'
        Assert-Equal "$(Get-SlotSummary) | $(Get-OperationSummary)" "blue: blue $releaseA live verified, green $releaseB standby verified | rollback blue $releaseA verified live"
    }

    Test-Case 'a verification that cannot be recorded is a failure, and the slot is not verified' {
        Reset-Acceptance
        $script:full = $true
        $write = ${function:Write-PrivateJson}
        function Write-PrivateJson([string] $File, $Value) { if ($script:full -and $File -ceq $slotStateFile -and $Value['operation'].state -ceq 'verified') { throw 'No space left on device' }; & $write $File $Value }
        $run = Invoke-DemoAction 'deploy' $releaseA
        $script:full = $false
        Assert-Equal "$($run.Thrown) | $(Get-SlotSummary) | $(Get-OperationSummary)" "No space left on device | blue: blue $releaseA live unverified | first-deployment blue $releaseA failed smoke-test"
    }

    # --- The other actions ----------------------------------------------------------------------------

    Test-Case 'a deploy records its own steps, ends failed or verified, and one that was refused leaves the record of the last action' {
        $faults = [ordered] @{
            'smoke candidate*' = "blue: blue $releaseA live verified | deploy green $releaseB failed preview"
            'smoke post-switch*' = "blue: blue $releaseA live verified | deploy green $releaseB failed live"
            'terraform apply' = "blue: blue $releaseA live verified | first-deployment blue $releaseA verified smoke-test"
        }
        foreach ($fault in $faults.Keys) {
            New-DeployedInstance
            Set-FakeFault $fault
            if (-not (Invoke-DemoAction 'deploy' $releaseB).Thrown) { throw "$($fault): the fixture did not fail the deploy." }
            Assert-Equal "$fault -> $(Get-SlotSummary) | $(Get-OperationSummary)" "$fault -> $($faults[$fault])"
        }
        # Its times keep their text when the record is read and written again.
        $text = [IO.File]::ReadAllText($slotStateFile)
        if ([regex]::Matches($text, '"(started|updated)At": "\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ"').Count -ne 2) { throw "The times of the operation: $text" }
        New-DeployedInstance
        Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'deploy'
        Assert-Equal (Get-OperationSummary) "deploy green $releaseB verified live"
    }

    Test-Case 'a deploy that died with its candidate recorded is shown as interrupted, and forgotten with the slot' {
        foreach ($created in $false, $true) {
            New-DeployedInstance
            $state = Get-SlotState
            $state.slots['green'] = New-SlotEntry $releaseB (Get-ImageTags $releaseB) 'candidate'
            $state['operation'] = New-Operation 'deploy' 'green' $releaseB (Get-ImageTags $releaseB) 'applying' 'slot-apply'
            Save-SlotState $state
            if ($created) { Add-Slot 'green' $releaseB 'candidate' }
            $said = (Invoke-DemoAction 'status').Said
            if (-not $said.Contains("The deploy to $releaseB in slot green was interrupted at step slot-apply") -or $said -notmatch 'The next deploy, rollback or cleanup reads the routing') { throw "The status said: $said" }
            Assert-Done (Invoke-DemoAction 'cleanup' -Forced) 'cleanup'
            Assert-Equal "$(Get-SlotSummary) | $(Get-OperationSummary)" "blue: blue $releaseA live verified | none"
        }
    }

    Test-Case 'a reconcile records itself until the worker followed, and never replaces the record of a full apply that did not end' {
        New-RunningInstance
        Write-EdgeRouting 'green' 'blue'
        Set-FakeFault 'terraform apply'
        if (-not (Invoke-DemoAction 'deploy' $releaseC).Thrown) { throw 'The deploy went on.' }
        Assert-Equal (Get-OperationSummary) "reconcile green $releaseB failed worker"
        New-RunningInstance
        Write-EdgeRouting 'green' 'blue'
        if (-not (Invoke-DemoAction 'deploy' $releaseC).Thrown) { throw 'The deploy went on.' }
        Assert-Equal "$((Get-SlotState).active) $(Get-OperationSummary)" 'green none'
        Stop-At $starts['another release, with a standby'] 'the full apply, between two changes' $true
        Write-EdgeRouting 'green' 'blue'
        if (-not (Invoke-DemoAction 'up').Thrown) { throw 'up went on.' }
        Assert-Equal "$((Get-SlotState).active) $(Get-OperationSummary)" "green up blue $releaseC interrupted full-apply partial"
    }

    Test-Case 'an unfinished state is a running action while another process holds the operation lock' {
        Stop-At $starts['another release, with a standby'] 'the migrations' $true
        $lock = [IO.File]::Open((Join-Path $stateBase "$Instance.lock"), 'OpenOrCreate', 'ReadWrite', 'None')
        try {
            $said = (Invoke-DemoAction 'status').Said
            if (-not $said.Contains("The task demo:up to $releaseC in slot blue is running (applying, step migrations)") -or $said -match 'completes it') { throw "The status said: $said" }
        } finally { $lock.Dispose() }
        $said = (Invoke-DemoAction 'status').Said
        if ($said -notmatch 'was interrupted at step migrations') { throw "The status said: $said" }
    }

    # --- Records of another version --------------------------------------------------------------------

    Test-Case 'a record from before the lifecycle means what it meant, and a status leaves it byte for byte as it is' {
        foreach ($standings in $true, $false) {
            New-RunningInstance
            $state = Get-SlotState
            $state.Remove('operation')
            if (-not $standings) { foreach ($slot in 'blue', 'green') { $state.slots[$slot].Remove('standing') } }
            Save-SlotState $state
            $bytes = Get-RecordBytes
            $said = (Invoke-DemoAction 'status').Said
            Assert-Equal "$(Get-RecordBytes) | $(Get-SlotSummary)" "$bytes | blue: blue $releaseA live verified, green $releaseB standby verified"
            if ($said -match 'Operation') { throw "An operation was made up: $said" }
            Assert-Done (Invoke-DemoAction 'rollback') 'rollback'
            Assert-Equal "$((Get-SlotState).active) $(Get-OperationSummary)" "green rollback green $releaseB verified live"
        }
        # A first deployment that did not finish, recorded as the scripts did before: verified, without an operation.
        Stop-At $starts['a first deployment'] 'the migrations' $true
        $state = Get-SlotState; $state.Remove('operation'); $state.slots['blue'].standing = 'verified'; Save-SlotState $state
        Set-FakeFault 'smoke full*'
        if (-not (Invoke-DemoAction 'deploy' $releaseA).Thrown) { throw 'The fixture did not fail the deploy.' }
        Assert-Equal (Get-SlotSummary) "blue: blue $releaseA live unverified"
    }

    # The reader of the scripts before the lifecycle, as it was at 95f2c5d (demo/slots.ps1 and demo/switch.ps1).
    function Read-RecordBefore {
        $state = try { Read-Json $slotStateFile } catch { $null }
        if ($state -is [Collections.IDictionary] -and $state['active'] -and $state['slots']) { return $state }
        throw 'holds no slot state'
    }
    Test-Case 'the scripts from before the lifecycle read a new record: the applied slots, and a slot that is not verified as that' {
        foreach ($step in $upSteps.Keys) {
            Stop-At $starts['another release, with a standby'] $step $true
            $applied = $step -in 'the routing after the apply', 'the wait for the instance', 'the smoke test'
            $state = Read-RecordBefore
            Assert-Equal "$step -> $($state.active) $(@($state.slots.Keys | Sort-Object | ForEach-Object { "$_ $($state.slots[$_].release) $($state.slots[$_].standing)" }) -join ', ')" "$step -> blue $(if ($applied) { "blue $releaseC unverified" } else { "blue $releaseA verified, green $releaseB verified" })"
        }
    }

    Test-Case 'an operation that cannot be read is a damaged record: every action stops on it and changes nothing' {
        foreach ($damage in 'text', @{}, @{ action = 'up'; slot = 'blue'; release = $releaseC; state = 'applying' }) {
            New-RunningInstance
            $state = Get-SlotState; $state['operation'] = $damage; Save-SlotState $state
            $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
            foreach ($action in 'up', 'deploy', 'rollback', 'cleanup') {
                $fx.log.Clear()
                $problems = @(Get-ChangeProblems (Invoke-DemoAction $action $(if ($action -eq 'deploy') { $releaseC })) $files $engine)
                if ($problems.Count) { throw "$($action): $($problems -join ' | ')" }
            }
            if ((Invoke-DemoAction 'status').Said -notmatch 'Slots      : unknown') { throw 'The status does not say that the slots are unknown.' }
        }
    }
} finally { Complete-Acceptance }
Complete-TestRun
