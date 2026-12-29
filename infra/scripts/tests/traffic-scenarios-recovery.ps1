# Scenarios 13 to 22 of the blue-green traffic harness (traffic-harness.ps1 dot-sources this file after
# traffic-scenarios.ps1): concurrent operations and the instance lock, interrupted operations, slot state that
# disagrees with the edge, the preview origin, the standby's eligibility, repeated deploys, a cleanup that fails,
# and the edge's security properties after a recovery.
#
# Scenarios 15 to 19 assert what the procedure guarantees (docs/deployment/blue-green.md, After an interrupted
# switch; Standby eligibility): slot state that is stale never overwrites a different live routing, it follows the
# routing and the action that was asked for stops; the preview origin never names a removed slot; a slot whose
# deploy failed, or that never finished its validation as the live slot, is an instant rollback target only with
# -Force. A version that breaks one fails that scenario, with the requests that show it.

# Starts demo.ps1 once per action at the same time, against the instance 'trafficlock' of a state directory of its
# own. The instance does not exist: an action that passes the lock stops at "not initialized" and changes nothing.
function Invoke-DemoAttempts([string[]] $Actions) {
    $env:VIETSTAR_DEMO_STATE_DIR = $lockState
    try {
        $Actions | ForEach-Object -ThrottleLimit 3 -Parallel {
            $timer = [Diagnostics.Stopwatch]::StartNew()
            $output = & pwsh -NoProfile -NonInteractive -File $using:demo $_ -Instance trafficlock -Image vietstar-one:local-traffic 2>&1 | Out-String
            [pscustomobject] @{ Action = $_; Exit = $LASTEXITCODE; Output = $output; Seconds = $timer.Elapsed.TotalSeconds }
        }
    } finally { Remove-Item Env:VIETSTAR_DEMO_STATE_DIR -ErrorAction SilentlyContinue }
}

function Add-Refused([string] $Name, [object[]] $Attempts, [int] $Expected) {
    $refused = @($Attempts | Where-Object { $_.Exit -ne 0 -and $_.Output -match 'Another DEMO operation is running' -and $_.Seconds -lt 30 })
    Add-Check $Name ($refused.Count -eq $Expected) "$($refused.Count) of $(@($Attempts).Count) stopped at the lock within 30 s: $(@($Attempts | ForEach-Object { "$($_.Action) exit $($_.Exit) after $([int] $_.Seconds) s" }) -join ', ')"
}

# The state a deploy of $Release leaves when its process is killed after it started the slot: recorded as a
# candidate, the containers running and the preview origin on it; with -Switched also the edge already serving it,
# while the slot state still names the old slot as live.
function New-InterruptedDeploy([string] $Release, [switch] $Switched) {
    $state = Get-SlotState
    $target = Get-OtherSlot $state.active
    $state.slots[$target] = New-SlotEntry $Release (Get-Image $Release) 'candidate'
    Save-SlotState $state
    Invoke-Plan -Apply -Slots $state.slots
    Wait-Healthy "$prefix-server-$target", "$prefix-web-$target"
    if ($Switched) { Set-EdgeRouting $target $state.active | Out-Null } else { Set-EdgeRouting $state.active $target | Out-Null }
}

# The preview origin must name a slot that exists, and answer from it.
function Add-PreviewCheck([string] $When) {
    $state = Get-SlotState
    $slot = try { (Get-EdgeRouting).preview } catch { "unreadable ($($_.Exception.Message))" }
    $answer = (Invoke-Probe @{ ready = @{ path = '/api/readyz'; port = 8081 } }).ready
    $known = $state.slots.Contains($slot)
    $ok = $known -and (Get-SlotContainers $slot) -and $answer.status -eq 200 -and $answer.headers['x-stand-in-release'] -ceq $state.slots[$slot].release
    Add-Check "the preview origin names a slot that exists $When" ([bool] $ok) "it names slot $slot, which $(if ($known) { 'is' } else { 'is not' }) in the slot state ($(Get-StateSummary)); the preview origin answered $($answer.status)"
}

# What an action must do when Caddy serves another slot than the saved state names (docs/deployment/blue-green.md,
# After an interrupted switch): stop with the reconcile message, leave the routing as it is, and write one
# reconcile entry in the history and none of its own.
function Add-Reconciled([string] $Action, [string] $Thrown, [string] $Live, [string] $Release) {
    Add-Like "$Action stops and reports the mismatch" $Thrown "Caddy serves the live origin from slot $Live, but the saved slot state names slot $(Get-OtherSlot $Live) *The saved state now follows the routing: slot $Live ($Release, *Nothing else was done*"
    $entry = $history | Select-Object -Last 1
    Add-Equal 'the history has the reconcile entry and nothing after it' "$($history.Count): $(Get-LastHistory) $(if ($entry) { "$($entry['recovery']) $($entry['live'])" })" "1: reconcile $Release interrupted reconciled $Live"
    Add-Equal 'the live routing is as it was' (Get-Routing) "$Live/$(Get-OtherSlot $Live)"
    Add-Equal 'the saved slot state follows the routing' (Get-StateSummary) "$($Live):$(@($slotNames | ForEach-Object { "$_=$((Get-SlotState).slots[$_].release)/$(if ($_ -eq $Live) { 'live' } else { 'standby' })" }) -join ',')"
    Add-Equal 'the settings name the release that serves' (Get-Settings).release $Release
}

Add-Scenario 13 'concurrent deployment attempts' 'real, demo.ps1 lock' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    $attempts = [Collections.Generic.List[object]]::new()
    # The lock a changing action holds for its whole run, opened as demo.ps1 opens it.
    $lock = [IO.File]::Open((Join-Path $lockState 'trafficlock.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    try {
        $thrown = Invoke-Tracked 'deployment' 'r1' 'r2' -Hooks @{
            'step:validate' = { $attempts.AddRange(@(Invoke-DemoAttempts 'deploy')) }
            'step:observe' = { $attempts.AddRange(@(Invoke-DemoAttempts 'rollback')) }
        }
    } finally { $lock.Dispose() }
    Add-Equal 'the deploy that holds the lock' $thrown ''
    Add-Refused 'a second deploy and a rollback started meanwhile stop at the lock' $attempts 2
    Add-Check 'the lock is free once its holder ends' ((Invoke-DemoAttempts 'backup').Output -notmatch 'Another DEMO operation') ''
    Complete-Scenario 'r2'
    Add-Equal 'slot state' (Get-StateSummary) 'green:blue=r1/standby,green=r2/live'
}

Add-Scenario 14 'lock contention' 'real, demo.ps1 lock' 0 {
    Start-Scenario 'green' @{ green = 'r2'; blue = 'r1' }
    Set-Phase 'contention' 'r2'
    $lock = [IO.File]::Open((Join-Path $lockState 'trafficlock.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    try { $attempts = @(Invoke-DemoAttempts 'deploy', 'rollback', 'cleanup') } finally { $lock.Dispose() }
    Add-Refused 'three operations started at once stop at the lock' $attempts 3
    Add-Check 'the lock is free once its holder ends' ((Invoke-DemoAttempts 'backup').Output -notmatch 'Another DEMO operation') ''
    Complete-Scenario 'r2'
    Add-Equal 'slot state' (Get-StateSummary) 'green:blue=r1/standby,green=r2/live'
    Add-Equal 'routing' (Get-Routing) 'green/blue'
}

# The first deploy of an instance is Terraform's (Invoke-Up) and needs the whole stack: not reproduced here. This is
# the first blue-green deploy of a one-slot instance, killed while it validated the new slot.
Add-Scenario 15 'interrupted deployment before the switch' 'real, state constructed' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Set-Phase 'interrupted' 'r1'
    New-InterruptedDeploy 'r2'
    Start-Sleep -Seconds $SettleSeconds
    Add-Like 'a rollback is not offered the slot that never was live' (Invoke-Product { $script:Image = ''; Invoke-Rollback }) '*No earlier release in the history*'
    Add-Equal 'routing after the refused rollback' (Get-Routing) 'blue/green'
    Add-Equal 'the repeated deploy' (Invoke-Tracked 'deployment' 'r1' 'r3') ''
    Complete-Scenario 'r3'
    Add-Equal 'slot state' (Get-StateSummary) 'green:blue=r1/standby,green=r3/live'
    Add-Equal 'routing' (Get-Routing) 'green/blue'
}

# A deploy killed between the edge's switch and the write of the slot state: Caddy serves the new slot, the slot
# state still names the old one. The next operation is a forced cleanup, which would remove "the standby". It must
# reconcile and stop instead; the documented way on, a rollback to the previous release, then runs under traffic.
Add-Scenario 16 'interrupted forward switch' 'real, state constructed' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Set-Phase 'switch' 'r1', 'r2'
    New-InterruptedDeploy 'r2' -Switched
    Set-Phase 'interrupted' 'r2'
    $previous = Get-SlotContainers 'blue'
    Start-Sleep -Seconds $SettleSeconds
    Set-Phase 'next-operation' 'r2'
    $thrown = Invoke-Product { $script:Force = $true; Invoke-SlotCleanup }
    $script:Force = $false
    Start-Sleep -Seconds $SettleSeconds
    Add-Reconciled 'the cleanup' $thrown 'green' 'r2'
    Add-Equal 'the slot the interrupted switch left live is unverified' (Get-Standing 'green') 'unverified'
    Add-Equal 'the cleanup that was asked for did not run: the previous slot is kept' (Get-SlotContainers 'blue') $previous
    Add-Check 'the slot that serves still runs' ((Get-SlotContainers 'green') -match 'running.*running') (Get-SlotContainers 'green')
    Add-Equal 'the rollback to the previous release' (Invoke-Tracked 'rollback' 'r2' 'r1') ''
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live,green=r2/standby'
    Add-Equal 'routing' (Get-Routing) 'blue/green'
    Add-Like 'the unverified slot is refused as a rollback target' (Invoke-Product { $script:Image = ''; Invoke-Rollback }) '*Slot green (r2) is not a rollback target: it never completed its validation as the live slot*'
    Add-Equal 'routing after the refused rollback' (Get-Routing) 'blue/green'
}

# Both slots healthy, the edge on green, and a slot state that names blue as live (an older copy, or a write that
# was lost). The next operation is a deploy, whose target is "the slot that is not live": by the stale state, the
# slot that serves. It must reconcile and stop; repeated, it replaces the standby.
Add-Scenario 17 'routing metadata mismatch' 'real, state constructed' 1 {
    Start-Scenario 'green' @{ green = 'r2'; blue = 'r1' }
    Set-Phase 'mismatch' 'r2'
    $state = Get-SlotState
    $state.active = 'blue'
    $state.slots['blue'].role = 'live'; $state.slots['blue'].retainUntil = $null
    $state.slots['green'].role = 'standby'; $state.slots['green'].retainUntil = [DateTime]::UtcNow.AddMinutes(60).ToString('o')
    Save-SlotState $state
    $serving, $standby = (Get-SlotContainers 'green'), (Get-SlotContainers 'blue')
    Start-Sleep -Seconds $SettleSeconds
    Set-Phase 'next-operation' 'r2'
    $thrown = Invoke-Product { $script:Image = 'r3'; Invoke-Deploy }
    Start-Sleep -Seconds $SettleSeconds
    Add-Reconciled 'the deploy' $thrown 'green' 'r2'
    Add-Equal 'the containers of the slot that serves were not replaced' (Get-SlotContainers 'green') $serving
    Add-Equal 'the deploy that was asked for did not run: the standby is as it was' (Get-SlotContainers 'blue') $standby
    Add-Equal 'the deploy, repeated' (Invoke-Tracked 'deployment' 'r2' 'r3') ''
    Complete-Scenario 'r3'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r3/live,green=r2/standby'
    Add-Equal 'routing' (Get-Routing) 'blue/green'
}

Add-Scenario 18 'preview after cleanup' 'real' 1 {
    Start-Scenario 'green' @{ green = 'r2'; blue = 'r1' }
    Set-Phase 'cleanup' 'r2'
    Add-Equal 'the cleanup' (Invoke-Product { $script:Force = $true; Invoke-SlotCleanup }) ''
    Add-Equal 'slot state after the cleanup' (Get-StateSummary) 'green:green=r2/live'
    Add-PreviewCheck 'after a cleanup'
    Add-Like 'the deploy' (Invoke-FailingDeploy 'r2' 'r3') '*rolled back automatically to r2 (slot green)*'
    Set-Phase 'recovery' 'r2'
    Add-PreviewCheck 'after an automatic rollback removed the failed slot'
    Complete-Scenario 'r2'
}

Add-Scenario 19 'failed standby eligibility' 'real, worker simulated' 2 {
    Start-Scenario 'green' @{ green = 'r2'; blue = 'r1' }
    Set-Phase 'standby-down' 'r2'
    Invoke-Docker kill "$prefix-server-blue" | Out-Null
    Add-Like 'a standby that does not run is refused before the switch' (Invoke-Product { $script:Image = ''; Invoke-Rollback }) '*server-blue did not become ready*'
    Add-Like 'routing after the refused rollback' (Get-Routing) 'green/*'
    # Repaired as Terraform would: a new container, not a restart (see Invoke-Outage for what a restart costs).
    Remove-Container "$prefix-server-blue"
    Invoke-Plan -Apply -Slots (Get-SlotState).slots
    Wait-Healthy "$prefix-server-blue"
    # A deploy of r3 that fails behind the switch, and whose rollback fails too (the worker, both times): the
    # traffic is back on r2, and r3 stays in blue, recorded as the standby.
    Set-Fault 'worker' "$prefix-worker did not become ready (exited)." 2
    $thrown = Invoke-Tracked 'deployment' 'r2' 'r3' -Hooks @{ 'step:rollback' = { Set-Phase 'rollback' 'r2', 'r3' } }
    Add-Like 'the deploy' $thrown '*the automatic rollback to slot green failed too: Caddy serves the live origin from slot green*'
    Add-Equal 'the slot whose deploy failed is recorded as failed' "$(Get-StateSummary) $(Get-Standing 'blue')" 'green:blue=r3/standby,green=r2/live failed'
    Set-Phase 'rollback-attempt' 'r2'
    $thrown = Invoke-Product { $script:Image = ''; Invoke-Rollback }
    Start-Sleep -Seconds $SettleSeconds
    Add-Like 'a slot whose deploy failed is refused as an instant rollback target' $thrown '*Slot blue (r3) is not a rollback target: its deployment failed behind the switch and it is kept for diagnostics*-Force*'
    Add-Equal 'routing and slot state after the refused rollback' "$(Get-Routing) $(Get-StateSummary)" 'green/blue green:blue=r3/standby,green=r2/live'
    # With -Force the operator chooses it: it is validated, serves, and is recorded as chosen, not as verified.
    $script:Force = $true
    Add-Equal 'the rollback with -Force' (Invoke-Tracked 'rollback' 'r2' 'r3') ''
    $script:Force = $false
    Complete-Scenario 'r3'
    Add-Check 'the override is said' (($said -join ' ') -match 'because -Force was given\. It is recorded as operator-selected') ''
    Add-Equal 'slot state after the override' "$(Get-StateSummary) $(Get-Standing 'blue')" 'blue:blue=r3/live,green=r2/standby operator-selected'
    Add-Equal 'history' "$(Get-LastHistory) $(($history | Select-Object -Last 1)['override'])" 'rollback r3 succeeded failed'
}

Add-Scenario 20 'repeated deployment' 'real' 3 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    $deploys = @(foreach ($release in 2..4) {
            Add-Equal "the deploy of r$release" (Invoke-Tracked 'deployment' "r$($release - 1)" "r$release") ''
            [pscustomobject] @{ Deploy = $run.timings['deploymentMs']; Switch = $run.timings['switchMs'] }
        })
    # Of the three deploys: the mean deploy, the slowest switch.
    $run.timings['deploymentMs'] = [math]::Round(($deploys | Measure-Object Deploy -Average).Average)
    $run.timings['switchMs'] = ($deploys | Measure-Object Switch -Maximum).Maximum
    Complete-Scenario 'r4'
    Add-Equal 'slot state' (Get-StateSummary) 'green:blue=r3/standby,green=r4/live'
    Add-Equal 'routing' (Get-Routing) 'green/blue'
}

# The removal of the failed slot fails after the automatic rollback, and once more in the cleanup that follows.
Add-Scenario 21 'failed cleanup recovery' 'real' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Set-Fault 'plan-remove' 'Error: the container could not be removed (injected).' 2
    Add-Like 'the deploy' (Invoke-FailingDeploy 'r1' 'r2') '*rolled back automatically to r1 (slot blue)*'
    Set-Phase 'recovery' 'r1'
    Add-Check 'the removal that failed is reported' (($said -join ' ') -match 'Slot green was not removed') ''
    Add-Like 'a cleanup while the removal still fails' (Invoke-Product { $script:Force = $true; Invoke-SlotCleanup }) '*could not be removed*'
    Add-Like 'routing after the failed cleanup' (Get-Routing) 'blue/*'
    Add-Equal 'the cleanup, repeated' (Invoke-Product { $script:Force = $true; Invoke-SlotCleanup }) ''
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live'
    Add-Equal 'containers of the failed slot' (Get-SlotContainers 'green') ''
    Add-PreviewCheck 'after the repeated cleanup'
}

# After an automatic rollback the edge is the same process with the same configuration: checked, not assumed.
Add-Scenario 22 'security after recovery' 'real' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Add-Like 'the deploy' (Invoke-FailingDeploy 'r1' 'r2') '*rolled back automatically to r1 (slot blue)*'
    Set-Phase 'recovery' 'r1'
    $spoofed = @{ 'X-Forwarded-For' = '203.0.113.9'; 'X-Real-IP' = '203.0.113.9'; Forwarded = 'for=203.0.113.9'; 'Tailscale-User-Login' = 'mallory@example.test'; 'X-Forwarded-Proto' = 'http' }
    $outside = Invoke-Probe @{
        echo = @{ path = '/api/echo'; headers = $spoofed }
        admin = @{ path = '/auth/admin/' }
        host = @{ path = '/api/echo'; headers = @{ Host = 'other.example.test' } }
        preview = @{ path = '/api/readyz'; port = 8081 }
        logout = @{ path = '/api/auth/backchannel-logout'; port = 8000; method = 'POST'; headers = @{ Host = 'server:8000' } }
        internal = @{ path = '/api/echo'; port = 8000; headers = @{ Host = 'server:8000' } }
    }
    $forwarder = Invoke-Probe @{ echo = @{ path = '/api/echo'; headers = $spoofed } } -Container "$tag-client"
    $seen = ($outside.echo.body | ConvertFrom-Json -AsHashtable).headers
    $trusted = ($forwarder.echo.body | ConvertFrom-Json -AsHashtable).headers
    Add-Equal 'the live origin serves the recovered release' $outside.echo.headers['x-stand-in-release'] 'r1'
    Add-Equal 'a client address claimed from outside the forwarder is replaced by the real one' $seen['x-forwarded-for'] "$subnet.3"
    Add-Equal 'the forwarder is still the one address whose client address counts' $trusted['x-forwarded-for'] '203.0.113.9'
    Add-Equal 'the scheme is fixed and identity headers are stripped' "$($seen['x-forwarded-proto']) [$(@('x-real-ip', 'forwarded', 'tailscale-user-login' | Where-Object { $seen.Contains($_) }) -join ',')]" 'https []'
    Add-Equal 'the edge does not name itself and keeps its headers' "$($outside.echo.headers.Contains('server')) $($outside.echo.headers['x-content-type-options'])" 'False nosniff'
    Add-Equal 'private Keycloak addresses and other hosts stay closed' "$($outside.admin.status) $($outside.host.status)" '404 421'
    Add-Check 'the preview origin does not serve the failed release' ($outside.preview.headers['x-stand-in-release'] -cne 'r2') "it answered $($outside.preview.status) from '$($outside.preview.headers['x-stand-in-release'])'"
    Add-Equal 'the back-channel listener follows the live slot and routes nothing else' "$($outside.logout.headers['x-stand-in-release']) $($outside.internal.status)" 'r1 404'
    Complete-Scenario 'r1'
}
