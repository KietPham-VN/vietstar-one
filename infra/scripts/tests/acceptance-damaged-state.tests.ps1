#Requires -Version 7.4
# Acceptance: what demo.ps1 does when one of its records is lost, damaged or
# out of step with the others, each case decided from what an operator must
# be able to rely on, not from how the script is written:
#   - a slot state file that is missing, empty or not a slot state, on an
#     instance that runs blue-green slots, is not "an instance from before
#     blue-green": task demo:up stops before it changes anything. An instance
#     that really is from before blue-green is still converted;
#   - without a Caddy container nothing serves, so up may build the
#     instance, unless the routing file Caddy will read names another slot
#     than the saved state: then up stops, and -Force is the operator's word.
#     A Caddy container that exists and does not run stops up before any
#     change, whatever the files say and with -Force too: the instance is
#     started first (task demo:start);
#   - after a power loss (every container exited, the records in agreement)
#     task demo:start and then up bring back what is recorded and replace
#     nothing;
#   - a deploy never takes an instance that has deployed before for a new one
#     because its pod cannot be found;
#   - a history whose last line was cut is still read, and the next entry is
#     not lost with it;
#   - task demo:status says which slot Caddy serves when the saved state
#     names another, and changes nothing.
# demo.ps1's own actions run against stand-ins for the engine and Terraform
# only (acceptance-fixture.ps1).
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-damaged-state.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

function Set-Caddy([string] $Status) { if ($Status -eq 'absent') { $fx.containers.Remove("$prefix-caddy") } else { $fx.containers["$prefix-caddy"].Status = $Status } }
# Blue live with release A and green the standby with release B, as two deploys and a rollback leave them.
function New-RunningInstance([switch] $WithoutStandby) {
    New-DeployedInstance
    if (-not $WithoutStandby) { Add-Slot 'green' $releaseB }
    $fx.log.Clear(); $fx.effects.Clear()
}
# The action must stop and leave every file and every object of the engine as it was.
function Assert-StopsUnchanged([string] $Case, [string] $Name, [string] $Release = '', [switch] $Forced, [switch] $AnyWording) {
    $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
    $fx.log.Clear(); $fx.effects.Clear()
    $run = Invoke-DemoAction $Name $Release -Forced:$Forced
    $problems = @(Get-ChangeProblems $run $files $engine | Where-Object { -not $AnyWording -or $_ -notmatch '^the error does not say' })
    if ($problems.Count) { throw "$($Case): $($problems -join ' | ')" }
    $run
}
$damaged = [ordered] @{
    'missing' = { Remove-Item -LiteralPath $slotStateFile }
    'zero bytes' = { [IO.File]::WriteAllBytes($slotStateFile, [byte[]] @()) }
    'cut in the middle' = { $text = [IO.File]::ReadAllText($slotStateFile); [IO.File]::WriteAllText($slotStateFile, $text.Substring(0, [int] ($text.Length / 2))) }
    'not JSON' = { [IO.File]::WriteAllText($slotStateFile, 'slots: blue') }
    'JSON without a slot state' = { [IO.File]::WriteAllText($slotStateFile, "{}`n") }
    'JSON null' = { [IO.File]::WriteAllText($slotStateFile, "null`n") }
}

try {
    # --- (i) The slot state file ----------------------------------------------------------------

    Test-Case 'R2i up stops and changes nothing when the slot state file of a blue-green instance is missing, empty or damaged' {
        foreach ($case in $damaged.Keys) {
            foreach ($standby in $true, $false) {
                New-RunningInstance -WithoutStandby:(-not $standby)
                & $damaged[$case]
                $null = Assert-StopsUnchanged "slots.json $case, $(if ($standby) { 'two slots' } else { 'one slot' })" 'up'
            }
        }
    }

    Test-Case 'R2i a deploy, rollback and cleanup stop and change nothing on the same files' {
        foreach ($case in $damaged.Keys) {
            foreach ($action in @('deploy', $releaseC, $false), @('rollback', '', $false), @('cleanup', '', $true)) {
                New-RunningInstance
                & $damaged[$case]
                $null = Assert-StopsUnchanged "slots.json $case, $($action[0])" $action[0] $action[1] -Forced:$action[2]
            }
        }
    }

    # One server and one renderer without a slot in their names, no slot state and no routing files.
    function New-InstanceBeforeSlots {
        New-DeployedInstance
        Remove-Item -LiteralPath $slotStateFile
        Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
        foreach ($role in 'server', 'web') {
            $old = $fx.containers["$prefix-$role-blue"]; $fx.containers.Remove("$prefix-$role-blue")
            $old.Name = "$prefix-$role"; $fx.containers["$prefix-$role"] = $old
        }
        foreach ($address in @($fx.tfState.Keys | Where-Object { $_ -match '\["blue"\]$' })) { $fx.tfState.Remove($address) }
        $fx.tfState['module.backend.docker_container.server'] = "$prefix-server"; $fx.tfState['module.web.docker_container.web'] = "$prefix-web"
    }
    Test-Case 'R2i an instance from before blue-green slots is still converted by up' {
        New-InstanceBeforeSlots
        $volumes = @($fx.volumes) -join ','
        Assert-Done (Invoke-DemoAction 'up') 'the conversion'
        Assert-Equal "$(Get-SlotSummary) | $(Get-CaddyView) | $(@((Get-SlotIds 'blue') -split ' ' | Where-Object { $_ }).Count) slot containers | $(@($fx.volumes) -join ',')" "blue: blue $releaseA live verified | blue/blue | 2 slot containers | $volumes"
        if ($fx.containers.Contains("$prefix-server") -or $fx.effects -match '-data$|-network$') { throw "The conversion left the old server or touched storage: $($fx.effects -join '; ')" }
    }

    Test-Case 'R2i a conversion that stopped names the up that completes it, also where the settings hold only the old image' {
        New-InstanceBeforeSlots
        $settings = Get-Settings; $settings['image'] = $settings.release; $settings.Remove('release'); $settings.Remove('images'); Write-PrivateJson $settingsFile $settings
        foreach ($step in 'the migrations', 'the full apply, before its first change', 'the smoke test') {
            & $upSteps[$step]
            if ($step -like 'the full apply*') { $fx.interrupt.Apply = $fx.applies + 1 }
            if (-not (Invoke-DemoAction 'up' $releaseA).Thrown) { throw "The fixture did not stop the conversion at $step." }
            Clear-UpFault
            $said = (Invoke-DemoAction 'status').Said
            if (-not $said.Contains("The conversion to blue-green slots with $releaseA in slot blue failed") -or -not $said.Contains("task demo:up -- -Instance $Instance completes it") -or $said -match 'demo:deploy') { throw "$($step): the status said: $said" }
            # Once the full apply began the release runs, in part or in full: another one goes over it only with -Force.
            if ($step -ne 'the migrations') {
                $refused = Assert-StopsUnchanged "$step, another release" 'up' $releaseC
                if ($refused.Thrown -notmatch 'in place with another release') { throw "$($step): another release was refused with: $($refused.Thrown)" }
            }
        }
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal "$(Get-SlotSummary) $(Get-CaddyView)" "blue: blue $releaseA live verified blue/blue"
    }

    # --- (ii) Caddy does not run, and the routing file it will read ---------------------------------

    Test-Case 'R2ii with Caddy stopped or absent, up stops when the routing file names another slot than the saved state' {
        foreach ($status in 'exited', 'created', 'absent') {
            New-RunningInstance
            Write-EdgeRouting 'green' 'blue'
            Set-Caddy $status
            $run = Assert-StopsUnchanged "Caddy $status" 'up'
            # Without a Caddy container -Force is the way on; a stopped one is started first, with -Force too.
            if ($status -eq 'absent') {
                if ($run.Thrown -notmatch 'green' -or $run.Thrown -notmatch 'blue' -or $run.Thrown -notmatch '-Force') { throw "Caddy $($status): the error does not name both slots and -Force: $($run.Thrown)" }
                continue
            }
            if ($run.Thrown -notmatch 'demo:start') { throw "Caddy $($status): the error does not name task demo:start: $($run.Thrown)" }
            $forced = Assert-StopsUnchanged "Caddy $status, -Force" 'up' -Forced
            if ($forced.Thrown -notmatch 'demo:start') { throw "Caddy $($status), -Force: the error does not name task demo:start: $($forced.Thrown)" }
        }
    }

    Test-Case 'R2ii the same up without a Caddy container and with -Force applies the saved state, and says what it overrides' {
        foreach ($status in @('absent')) {
            New-RunningInstance
            Write-EdgeRouting 'green' 'blue'
            Set-Caddy $status
            $live = Get-SlotIds 'blue'
            $run = Invoke-DemoAction 'up' -Forced
            Assert-Done $run "Caddy $($status): the forced up"
            Assert-Equal "$status -> $(Get-SlotIds 'blue') | $((Get-SlotState).active) | $(Get-CaddyView)" "$status -> $live | blue | blue/blue"
            if ($run.Said -notmatch 'green' -or $run.Said -notmatch '-Force') { throw "Caddy $($status): nothing said that -Force overrode the routing file: $($run.Said)" }
        }
    }

    Test-Case 'R2ii without a Caddy container up goes on when the routing files agree with the state or do not exist, and a stopped one stops it' {
        $files = [ordered] @{
            'agree' = { }
            'agree on the live slot, preview elsewhere' = { Write-EdgeRouting 'blue' 'blue' }
            'do not exist' = { Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse }
            'name no slot' = { [IO.File]::WriteAllText((Join-Path (Get-EdgeDirectory) 'live'), "`n") }
        }
        foreach ($case in $files.Keys) {
            New-RunningInstance
            & $files[$case]
            Set-Caddy 'exited'
            $stopped = Assert-StopsUnchanged "routing files $case, Caddy exited" 'up'
            if ($stopped.Thrown -notmatch 'demo:start') { throw "routing files $case, Caddy exited: the error does not name task demo:start: $($stopped.Thrown)" }
            foreach ($status in @('absent')) {
                New-RunningInstance
                & $files[$case]
                Set-Caddy $status
                $live = Get-SlotIds 'blue'
                $run = Invoke-DemoAction 'up'
                if ($run.Thrown) { throw "routing files $case, Caddy $($status): up stopped: $($run.Thrown)" }
                Assert-Equal "$case $status -> $(Get-SlotIds 'blue') | $((Get-SlotState).active) | $(Get-CaddyView)" "$case $status -> $live | blue | blue/blue"
            }
        }
    }

    # --- (iii) After a power loss -------------------------------------------------------------------

    Test-Case 'R2iii after a power loss task demo:start and then up bring back the recorded slot and the shared services, and replace nothing' {
        foreach ($standby in $false, $true) {
            New-RunningInstance -WithoutStandby:(-not $standby)
            foreach ($container in $fx.containers.Values) { $container.Status = 'exited' }
            $ids = @($fx.containers.Values | Where-Object { $_.Name -notmatch '-green$' } | ForEach-Object { "$($_.Name)=$($_.Id)" } | Sort-Object) -join ','
            $volumes = @($fx.volumes) -join ','
            # up alone stops before any change: it does not start what is at rest.
            $null = Assert-StopsUnchanged "standby $standby, up before start" 'up'
            Assert-Done (Invoke-DemoAction 'start') "standby $($standby): the start"
            $run = Invoke-DemoAction 'up'
            if ($run.Thrown) { throw "standby $($standby): up stopped: $($run.Thrown)" }
            $after = @($fx.containers.Values | Where-Object { $_.Name -notmatch '-green$' } | ForEach-Object { "$($_.Name)=$($_.Id)" } | Sort-Object) -join ','
            Assert-Equal "$standby -> $after | $(@($fx.volumes) -join ',')" "$standby -> $ids | $volumes"
            $down = @($fx.containers.Values | Where-Object { $_.Status -ne 'running' } | ForEach-Object { $_.Name })
            # Nothing is created or replaced, and only the standby, which up does not keep, is removed.
            $changed = @($fx.effects | Where-Object { $_ -match '^(create|replace) ' -or ($_ -match '^remove ' -and $_ -notmatch '-(server|web)-green$') })
            if ($down.Count -or $changed.Count) { throw "standby $($standby): not running: [$($down -join ', ')]; created, replaced or removed: [$($changed -join '; ')]" }
            Assert-Equal "$standby -> $(Get-SlotSummary) | $(Get-CaddyView) | $((Get-Settings)['release'])" "$standby -> blue: blue $releaseA live verified | blue/blue | $releaseA"
        }
    }

    # NEW-a7-r3-1: a removal that was stopped after its apply and before it saved the state, then a power loss.
    Test-Case 'R2iii after a power loss start goes on without a standby whose containers are gone, and up then drops it' {
        New-RunningInstance
        foreach ($name in "$prefix-server-green", "$prefix-web-green") { $fx.containers.Remove($name) }
        foreach ($container in $fx.containers.Values) { $container.Status = 'exited' }
        $ids = Get-SlotIds 'blue'
        $stopped = Assert-StopsUnchanged 'up before start' 'up'
        if ($stopped.Thrown -notmatch 'demo:start') { throw "The error does not name task demo:start: $($stopped.Thrown)" }
        $start = Invoke-DemoAction 'start'
        Assert-Done $start 'the start'
        if ($start.Said -notmatch 'slot green' -or $start.Said -notmatch 'do not exist') { throw "The start did not say that slot green has no containers: $($start.Said)" }
        $down = @($fx.containers.Values | Where-Object { $_.Status -ne 'running' } | ForEach-Object { $_.Name })
        if ($down.Count) { throw "Not running after the start: $($down -join ', ')" }
        Assert-Done (Invoke-DemoAction 'up') 'the up after the start'
        Assert-Equal "$(Get-SlotIds 'blue') | $(Get-SlotSummary) | $(Get-CaddyView)" "$ids | blue: blue $releaseA live verified | blue/blue"
        Assert-Done (Invoke-DemoAction 'stop') 'a stop'
    }

    # --- (iv) A deploy and a pod that cannot be found ----------------------------------------------

    Test-Case 'R2iv a deploy to an instance that deployed before does not run a first deployment when its pod is gone' {
        $variants = [ordered] @{
            'one slot and a history' = { }
            'two slots and a history' = { Add-Slot 'green' $releaseB }
            'two slots and no history' = { Add-Slot 'green' $releaseB; Remove-Item -LiteralPath $historyFile }
        }
        foreach ($case in $variants.Keys) {
            New-DeployedInstance
            & $variants[$case]
            $fx.containers.Remove("$prefix-app")
            $run = Assert-StopsUnchanged $case 'deploy' $releaseC
            if ($run.Thrown -notmatch [regex]::Escape("$prefix-app")) { throw "$($case): the error does not name the pod: $($run.Thrown)" }
        }
    }

    $silent = [ordered] @{
        'the engine fails the question about the pod' = { Set-FakeFault "engine *$prefix-app*" 'Error: unable to look up container: database is locked' -Times -1 }
        'the engine does not answer at all' = { Set-FakeFault 'engine *' 'Cannot connect to the container engine: connection refused' -Times -1 }
    }
    Test-Case 'R2iv a deploy does not take an engine that cannot say whether the pod exists for a new instance' {
        foreach ($case in $silent.Keys) {
            # With a standby and a history, and as task demo:up alone leaves an instance: one slot and no history.
            foreach ($bare in $false, $true) {
                New-RunningInstance -WithoutStandby:$bare
                if ($bare) { Remove-Item -LiteralPath $historyFile }
                & $silent[$case]
                $null = Assert-StopsUnchanged "$case$(if ($bare) { ', one slot and no history' })" 'deploy' $releaseC -AnyWording
            }
        }
    }

    Test-Case 'R2iv the error of that deploy says that nothing was changed' {
        foreach ($case in $silent.Keys) {
            New-RunningInstance
            & $silent[$case]
            $null = Assert-StopsUnchanged $case 'deploy' $releaseC
        }
    }

    # --- (v) A history whose last line was cut ------------------------------------------------------

    Test-Case 'R2v a history whose last line was cut is still read, and the next entry is not lost' {
        foreach ($torn in '{"at":"2026-12-28T10:00:00Z","action":"deploy","rele', '{', "{`"action`":`"deploy`",") {
            New-DeployedInstance
            [IO.File]::AppendAllText($historyFile, $torn)
            foreach ($action in 'history', 'status') {
                $run = Invoke-DemoAction $action
                if ($run.Thrown) { throw "'$torn': $action failed: $($run.Thrown)" }
                if ($action -eq 'history' -and $run.Said -notmatch [regex]::Escape($releaseA)) { throw "'$torn': the history no longer shows $($releaseA): $($run.Said)" }
            }
            Assert-Done (Invoke-DemoAction 'deploy' $releaseB) "'$torn': the next deploy"
            Assert-Equal "$torn -> $(@(Get-DemoHistory 3> $null | ForEach-Object { "$($_['release']) $($_['status'])" }) -join '|')" "$torn -> $releaseA succeeded|$releaseB succeeded"
            # Each complete entry is a line of its own.
            $lines = @(Get-Content -LiteralPath $historyFile | Where-Object { $_ -match [regex]::Escape($releaseB) -and $_ -match '"action":"deploy"' })
            if ($lines.Count -ne 1 -or -not $lines[0].StartsWith('{"at"')) { throw "'$torn': the new entry shares a line with the cut one." }
            # The rollback that reads this history still finds its way back.
            Assert-Done (Invoke-DemoAction 'rollback') "'$torn': the rollback"
            Assert-Equal "$((Get-SlotState).active) $((Get-Settings)['release'])" "blue $releaseA"
        }
    }

    Test-Case 'R2i status and the logs of Caddy still show an instance whose slot state is lost or damaged, and change nothing' {
        foreach ($case in $damaged.Keys) {
            New-RunningInstance
            & $damaged[$case]
            $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
            $status = Invoke-DemoAction 'status'
            Assert-Done $status "slots.json $($case): status"
            if ($status.Said -notmatch '(?i)unknown' -or $status.Said -notmatch [regex]::Escape("$prefix-caddy")) { throw "slots.json $($case): status does not say that the slots are unknown, or no longer lists the containers: $($status.Said)" }
            if ($status.Said -match '(?i)convert with|nothing is deployed') { throw "slots.json $($case): status advises what cannot work: $($status.Said)" }
            $Service = 'caddy'
            try { $logs = Invoke-DemoAction 'logs' } finally { $Service = '' }
            Assert-Done $logs "slots.json $($case): logs -Service caddy"
            if ($logs.Said -notmatch [regex]::Escape("a line of $prefix-caddy")) { throw "slots.json $($case): the logs of Caddy were not read: $($logs.Said)" }
            Assert-Equal "$case $((Get-FileSnapshot) -ceq $files) $((Get-EngineSnapshot) -ceq $engine) $(@(Get-Changes).Count)" "$case True True 0"
        }
    }

    # --- (vi) Status ---------------------------------------------------------------------------------

    Test-Case 'R2vi status says which slot Caddy serves when the saved state names another, and changes nothing' {
        New-RunningInstance
        Write-EdgeRouting 'green' 'blue'
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        $run = Invoke-DemoAction 'status'
        Assert-Done $run 'status'
        $line = @($run.Said -split '(?<=\.)\s+|\r?\n' | Where-Object { $_ -match '(?i)caddy' -and $_ -match 'green' })
        if (-not $line.Count) { throw "Status does not say that Caddy serves slot green: $($run.Said)" }
        if ($run.Said -notmatch '(?i)(but|differ|not the|although|mismatch|interrupted)') { throw "Status shows the routing without saying that it differs from the saved state: $($run.Said)" }
        Assert-Equal "$((Get-FileSnapshot) -ceq $files) $((Get-EngineSnapshot) -ceq $engine) $(@(Get-Changes).Count)" 'True True 0'
    }

    Test-Case 'R2vi status says that the routing is unknown when Caddy cannot be asked, and still shows the slots' {
        foreach ($status in 'exited', 'paused') {
            New-RunningInstance
            Set-Caddy $status
            $run = Invoke-DemoAction 'status'
            Assert-Done $run "status with Caddy $status"
            if ($run.Said -notmatch '(?i)unknown|not running|cannot be read|could not be read') { throw "Caddy $($status): status does not say that the routing is unknown: $($run.Said)" }
            if ($run.Said -notmatch [regex]::Escape($releaseA) -or $run.Said -notmatch [regex]::Escape($releaseB)) { throw "Caddy $($status): status no longer shows the slots." }
        }
    }

    Test-Case 'R2vi status of an instance at rest names the same slot for the state and for Caddy, without a warning' {
        New-RunningInstance
        $run = Invoke-DemoAction 'status'
        Assert-Done $run 'status'
        if ($run.Said -match '(?i)interrupted|differ') { throw "Status warns about an instance at rest: $($run.Said)" }
        if ($run.Said -notmatch '(?i)caddy[^.]*blue') { throw "Status does not say what Caddy serves: $($run.Said)" }
    }
} finally { Complete-Acceptance }
Complete-TestRun
