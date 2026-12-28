#Requires -Version 7.4
# Acceptance: task demo:up never removes or replaces the slot that carries
# live traffic (docs/deployment/blue-green.md, After an interrupted switch).
# up applies the saved slot state in full: where the saved state is not what
# Caddy serves, that removes the slot requests go to. So up may go on only
# when the edge is known not to serve because there is no Caddy container (up
# is what creates it) or is seen to serve the slot the state names. A Caddy
# container that exists and does not run stops up before any change: Terraform
# plans nothing for it, so the instance is started first (task demo:start).
# Seen to serve another slot, the state follows the routing and up
# stops. In every other case (the routing cannot be read, is not a slot name,
# the container is in a state in which it may or may not serve, the engine
# does not answer) what is live is unknown, and up stops before it writes,
# applies or removes anything, and says so.
#
# The instance is built by the script's own init and first deployment
# (release A in slot blue) and given a standby (release B in slot green);
# demo.ps1's real 'up' then runs against stand-ins for the engine and
# Terraform only (acceptance-fixture.ps1). Judged by effects: the calls that
# crossed that boundary, the files of the instance and the engine's objects.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-demo-up.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

# Saved state: blue live with release A, green the standby with release B; Caddy runs and serves blue.
function New-RunningInstance([switch] $WithoutStandby) {
    New-DeployedInstance
    if (-not $WithoutStandby) { Add-Slot 'green' $releaseB }
    $fx.log.Clear(); $fx.effects.Clear()
}
function Set-Caddy([string] $Status) { $fx.containers["$prefix-caddy"].Status = $Status }

# up must stop, and everything an operator could look at must be as it was.
function Assert-UpStopsUnchanged([scriptblock] $Arrange, [switch] $WithoutStandby) {
    New-RunningInstance -WithoutStandby:$WithoutStandby
    & $Arrange
    $files, $engine, $slots = (Get-FileSnapshot), (Get-EngineSnapshot), [IO.File]::ReadAllBytes($slotStateFile)
    $run = Invoke-DemoAction 'up'
    $problems = @(
        if (-not $run.Thrown) { 'up went on to the end instead of stopping' }
        if ([Convert]::ToHexString([IO.File]::ReadAllBytes($slotStateFile)) -cne [Convert]::ToHexString($slots)) { "slots.json was rewritten (now: $(Get-SlotSummary))" }
        if ((Get-FileSnapshot) -cne $files) { 'files of the instance changed' }
        $crossed = @($fx.log | Where-Object { $_ -match '^terraform (plan|apply)|^garage|^engine (run|rm|stop|start|restart|kill|container rm)\b' })
        if ($crossed.Count) { "it planned, applied or ran: $(@($crossed | ForEach-Object { $_ -replace '^(\S+ \S+).*$', '$1' } | Select-Object -Unique) -join '; ')" }
        if (Get-Changes) { "the engine changed: $((Get-Changes) -join '; ')" }
        if ((Get-EngineSnapshot) -cne $engine) { 'containers, volumes or the network are not what they were' }
        if ($run.Thrown -and $run.Thrown -notmatch $saysUnchanged) { "the error does not say that nothing was changed: $($run.Thrown)" }
    )
    if ($problems.Count) { throw ($problems -join ' | ') }
}

# up must run to the end, and the live slot's containers must be the ones that were there.
function Assert-UpGoesOn([scriptblock] $Arrange) {
    New-RunningInstance
    & $Arrange
    $live = Get-SlotIds 'blue'
    $run = Invoke-DemoAction 'up'
    Assert-Done $run 'up'
    Assert-Equal "$(Get-SlotIds 'blue') | $((Get-SlotState).active) | $(((Get-CaddyView) -split '/')[0])" "$live | blue | blue"
    $touched = @($fx.effects | Where-Object { $_ -match "^(remove|replace|stop|kill) $([regex]::Escape($prefix))-(server|web)-blue$" })
    if ($touched.Count) { throw "The live slot was touched: $($touched -join '; ')" }
    if (-not ($fx.log -contains 'smoke full blue live')) { throw 'up ended without checking the instance through the live origin.' }
}

try {
    # --- (a), (b), (d): up goes on -----------------------------------------------------------

    Test-Case 'B1a up goes on when the Caddy container does not exist, and creates it' {
        Assert-UpGoesOn { $fx.containers.Remove("$prefix-caddy") }
        if ("$prefix-caddy" -notin @($fx.containers.Keys)) { throw 'Caddy was not created.' }
    }

    Test-Case 'B1b up stops and changes nothing when the Caddy container exists but does not run, and names task demo:start' {
        foreach ($status in 'exited', 'created') {
            try { Assert-UpStopsUnchanged { Set-Caddy $status } } catch { throw "Caddy $($status): $($_.Exception.Message)" }
            $run = Invoke-DemoAction 'up'
            if ($run.Thrown -notmatch 'demo:start') { throw "Caddy $($status): the error does not name task demo:start: $($run.Thrown)" }
        }
    }

    Test-Case 'B1b up goes on once task demo:start has started the stopped Caddy' {
        foreach ($status in 'exited', 'created') {
            Assert-UpGoesOn { Set-Caddy $status; Assert-Done (Invoke-DemoAction 'start') "Caddy $($status): the start" }
            Assert-Equal "$status -> $($fx.containers["$prefix-caddy"].Status)" "$status -> running"
        }
    }

    Test-Case 'B1d up goes on when Caddy runs and serves the slot the saved state names' {
        Assert-UpGoesOn { }
    }

    # --- The release up applies -------------------------------------------------------------------

    Test-Case 'B1 up without -Image applies the release of the live slot when the settings name another one' {
        # As a reconcile whose worker did not follow leaves it: the settings still name release B, blue runs A.
        Assert-UpGoesOn { Save-Release $releaseB (Get-ImageTags $releaseB) }
        Assert-Equal "$(Get-SlotSummary) | $((Get-Settings)['release'])" "blue: blue $releaseA live verified | $releaseA"
        $replaced = @($fx.effects | Where-Object { $_ -match '^(replace|create) .*-(server|web)-blue$' })
        if ($replaced.Count) { throw "The live slot was replaced: $($replaced -join '; ')" }
    }

    Test-Case 'B1 up -Image with another release than the live slot runs stops and changes nothing without -Force' {
        New-RunningInstance
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        $run = Invoke-DemoAction 'up' $releaseC
        $problems = @(Get-ChangeProblems $run $files $engine)
        if ($problems.Count) { throw ($problems -join ' | ') }
        if ($run.Thrown -notmatch '-Force' -or $run.Thrown -notmatch 'demo:deploy') { throw "The error names neither -Force nor task demo:deploy: $($run.Thrown)" }
    }

    # --- (c): Caddy serves another slot --------------------------------------------------------

    Test-Case 'B1c up stops when Caddy serves another slot: the state follows the routing and no slot is removed' {
        New-RunningInstance
        Write-EdgeRouting 'green' 'blue'
        $blue, $green = (Get-SlotIds 'blue'), (Get-SlotIds 'green')
        $run = Invoke-DemoAction 'up'
        if (-not $run.Thrown) { throw "up went on although Caddy serves slot green: $(Get-SlotSummary); $((Get-Removals) -join '; ')" }
        Assert-Equal "$(Get-SlotIds 'blue') | $(Get-SlotIds 'green')" "$blue | $green"
        $slotChanges = @($fx.effects | Where-Object { $_ -match '-(server|web)-(blue|green)$|-data$|-network$' })
        if ($slotChanges.Count) { throw "Slot containers, volumes or the network changed: $($slotChanges -join '; ')" }
        $state = Get-SlotState
        Assert-Equal "$($state.active) $(@($state.slots.Keys | Sort-Object) -join ',') $(((Get-CaddyView) -split '/')[0])" 'green blue,green green'
        # Explanatory: it names the slot Caddy serves and the one the state named.
        if ($run.Thrown -notmatch 'green' -or $run.Thrown -notmatch 'blue') { throw "The error does not name both slots: $($run.Thrown)" }
    }

    Test-Case 'B1c up stops and changes nothing when Caddy serves a slot the saved state does not hold' {
        Assert-UpStopsUnchanged -WithoutStandby { Write-EdgeRouting 'green' 'green' }
    }

    Test-Case 'B1c up -Image with -Force for another release still stops and changes nothing when Caddy serves a slot the state does not hold' {
        New-RunningInstance -WithoutStandby
        Add-Slot 'green' $releaseB
        $state = Get-SlotState; $state.slots.Remove('green'); Save-SlotState $state
        Write-EdgeRouting 'green' 'green'
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        $fx.log.Clear(); $fx.effects.Clear()
        $run = Invoke-DemoAction 'up' $releaseC -Forced
        $problems = @(Get-ChangeProblems $run $files $engine)
        if ($problems.Count) { throw ($problems -join ' | ') }
        if ($run.Thrown -notmatch 'without -Image') { throw "The error does not say to settle the routing without -Image first: $($run.Thrown)" }
    }

    # --- (e): Caddy runs, and reading its routing fails ----------------------------------------

    Test-Case 'B1e up stops and changes nothing when the read of the routing fails with an engine error' {
        Assert-UpStopsUnchanged { $fx.caddyRead = { @{ Exit = 126; Out = @(); Err = 'Error: OCI runtime exec failed: exec failed: unable to start container process' } } }
    }

    Test-Case 'B1e up stops and changes nothing when the read of the routing exits non-zero without a message' {
        Assert-UpStopsUnchanged { $fx.caddyRead = { @{ Exit = 1; Out = @() } } }
    }

    Test-Case 'B1e up stops and changes nothing when only the live file cannot be read' {
        Assert-UpStopsUnchanged { $fx.caddyRead = { param($role) if ($role -eq 'live') { @{ Exit = 1; Out = @(); Err = "cat: can't open '/etc/caddy/live/live': Permission denied" } } } }
    }

    # --- (f): Caddy runs, and what it reads is not a slot ---------------------------------------

    Test-Case 'B1f up stops and changes nothing when the routing Caddy reads is empty' {
        Assert-UpStopsUnchanged { $fx.caddyRead = { @{ Exit = 0; Out = @() } } }
    }

    Test-Case 'B1f up stops and changes nothing when the routing Caddy reads is not a slot name' {
        foreach ($content in @('purple'), @('<html>502 Bad Gateway</html>'), @('blue', 'green'), @('BLUE')) {
            try { Assert-UpStopsUnchanged { $fx.caddyRead = { @{ Exit = 0; Out = $content } }.GetNewClosure() } }
            catch { throw "routing '$($content -join '\n')': $($_.Exception.Message)" }
        }
    }

    # --- (g), (i): the container is neither stopped nor simply running --------------------------

    Test-Case 'B1g up stops and changes nothing when the Caddy container is restarting' {
        Assert-UpStopsUnchanged { Set-Caddy 'restarting' }
    }

    Test-Case 'B1g up stops and changes nothing when the Caddy container is paused' {
        Assert-UpStopsUnchanged { Set-Caddy 'paused' }
    }

    Test-Case 'B1i up stops and changes nothing when the Caddy container is in a state nobody anticipated' {
        foreach ($status in 'quiescing', 'removing', '') {
            try { Assert-UpStopsUnchanged { Set-Caddy $status } } catch { throw "state '$status': $($_.Exception.Message)" }
        }
    }

    # --- (h): the engine does not answer --------------------------------------------------------

    Test-Case 'B1h up stops and changes nothing when the engine fails every question about the Caddy container' {
        Assert-UpStopsUnchanged { Set-FakeFault "engine *$prefix-caddy*" 'Error: unable to look up container: database is locked' -Times -1 }
    }

    Test-Case 'B1h up stops and changes nothing when the engine stops answering altogether' {
        Assert-UpStopsUnchanged { Set-FakeFault 'engine *' 'Cannot connect to the container engine: connection refused' -Times -1 }
    }

    Test-Case 'B1h up stops and changes nothing when the engine answers about everything but containers' {
        Assert-UpStopsUnchanged { Set-FakeFault 'engine container inspect*' 'Error: timed out waiting for the container lock' -Times -1; Set-FakeFault 'engine exec*' 'Error: timed out waiting for the container lock' -Times -1 }
    }

    # --- After a refusal ------------------------------------------------------------------------

    Test-Case 'B1 a stopped up, repeated once Caddy answers again, goes on and keeps the live slot' {
        New-RunningInstance
        $live = Get-SlotIds 'blue'
        Set-Caddy 'paused'
        $null = Invoke-DemoAction 'up'
        Set-Caddy 'running'
        Assert-Done (Invoke-DemoAction 'up') 'the repeated up'
        Assert-Equal "$(Get-SlotIds 'blue') $((Get-SlotState).active) $(Get-CaddyView)" "$live blue blue/blue"
    }
} finally { Complete-Acceptance }
Complete-TestRun
