# Scenarios 1 to 12 of the blue-green traffic harness and the steps every scenario shares (traffic-harness.ps1
# dot-sources this file; traffic-scenarios-recovery.ps1 holds 13 to 22). A scenario is a number, a name, its mode,
# the number of deploys its time bound allows for, and its steps. Modes:
#   real                     the selected runtime's containers, the real edge and the product's functions
#   real, state constructed  the same, from a slot state the harness writes as an interruption would leave it
#                            (the kill of the process itself is not reproduced)
#   real, worker simulated   the same, with the failure of the worker, which the fixture does not run, injected
#   real, demo.ps1 lock      the same, with the second operation started through demo.ps1 itself, which stops at
#                            its instance lock
# Every scenario starts with a warm-up and a stable baseline and ends with an observation in which nothing may fail.

function Add-Scenario([int] $Number, [string] $Name, [string] $Mode, [int] $Deploys, [scriptblock] $Body) {
    $script:scenarios.Add([pscustomobject] @{ Number = $Number; Name = $Name; Mode = $Mode; Deploys = $Deploys; Body = $Body })
}

# The numbers of clients of a run, from -Concurrency ("1,5,10"): 20 clients need 3072 MiB of available memory and
# are skipped without it. A run in which no number is left would measure nothing, so it stops here, before the fixture.
function Select-ClientLevel([string[]] $Concurrency, $Available) {
    $levels = @(foreach ($clients in $Concurrency -split '[,\s]+' | Where-Object { $_ } | ForEach-Object { [int] $_ } | Sort-Object -Unique) {
            if ($clients -notin 1, 5, 10, 20) { throw "-Concurrency takes 1, 5, 10 and 20, not $clients." }
            if ($clients -eq 20 -and ($null -eq $Available -or $Available -lt 3072)) {
                Write-Host "Skipping 20 clients: it needs 3072 MiB of available memory, and this host has $(if ($null -eq $Available) { 'an unknown amount' } else { "$Available MiB" })."
            } else { $clients }
        })
    if (-not $levels.Count) {
        $has = if ($null -eq $Available) { 'an unknown amount' } else { "$Available MiB" }
        throw "No number of clients can run: -Concurrency '$($Concurrency -join ',')' leaves none (20 clients need 3072 MiB of available memory, and this host has $has)."
    }
    $levels
}

# The scenarios of a run, from -Scenario ("2,8"): all of them when none is named. Every number named must exist: a
# run that left one out would pass without having measured what was asked for.
function Select-Scenario([string[]] $Scenario) {
    $wanted = @($Scenario -split '[,\s]+' | Where-Object { $_ } | ForEach-Object { [int] $_ })
    $unknown = @($wanted | Where-Object { $_ -notin $scenarios.Number } | Sort-Object -Unique)
    if ($unknown.Count) { throw "No scenario has the number $($unknown -join ', '). The scenarios are $(($scenarios.Number | Measure-Object -Minimum).Minimum) to $(($scenarios.Number | Measure-Object -Maximum).Maximum)." }
    @($scenarios | Where-Object { -not $wanted.Count -or $_.Number -in $wanted })
}

function Start-Scenario([string] $Active, [hashtable] $Releases) {
    Initialize-Slots $Active $Releases
    Set-Phase 'warm-up' $Releases[$Active]
    Start-Traffic $run.concurrency $bound
    Start-Sleep -Seconds $WarmUpSeconds
    Set-Phase 'baseline' $Releases[$Active]
    Start-Sleep -Seconds $BaselineSeconds
    Add-StatsSample
}

# The closing observation: only $Release may answer, and nothing may fail.
function Complete-Scenario([string] $Release, [string] $Phase = 'recovery') {
    Set-Phase $Phase $Release
    Start-Sleep -Seconds $SettleSeconds
    Add-StatsSample
}

# Runs a product action; returns what it threw, or nothing. What it said is kept in $said.
function Invoke-Product([scriptblock] $Action) {
    try { & $Action 3>&1 6>&1 | ForEach-Object { $script:said.Add("$_") } } catch { $script:said.Add("THROWN $($_.Exception.Message)"); return $_.Exception.Message }
    ''
}

function Get-StateSummary {
    $state = Get-SlotState
    "$($state.active):$(@($slotNames | Where-Object { $state.slots.Contains($_) } | ForEach-Object { "$_=$($state.slots[$_].release)/$($state.slots[$_].role)" }) -join ',')"
}
function Get-Standing([string] $Slot) { Get-SlotStanding (Get-SlotState).slots[$Slot] }
function Get-Routing { try { $seen = Get-EdgeRouting; "$($seen.live)/$($seen.preview)" } catch { "unreadable ($($_.Exception.Message))" } }
function Get-LastHistory { $entry = $history | Select-Object -Last 1; if ($entry) { "$($entry['action']) $($entry['release']) $($entry['status'])".TrimEnd() } }
function Set-StandInFailure([string] $Service, [bool] $Failing) {
    $file = Join-Path $controlDir "fail-$Service"
    if ($Failing) { $null = New-Item -ItemType File -Path $file -Force } else { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
}

# A deploy of $New over $Old, or a rollback from $Old to $New, by the product's own action, with the traffic's
# phase moved along its steps: until the switch only $Old may answer, while it switches both, from the apply that
# follows it only $New. $Allow are the failures expected up to the switch, $AllowAfter after it. The time from the
# announced switch to the product's next step is the switch duration. Returns what the action threw.
function Invoke-Tracked([string] $Kind, [string] $Old, [string] $New, [hashtable] $Allow = @{}, [hashtable] $AllowAfter = @{}, [hashtable] $Hooks = @{}) {
    $script:track = @{ Old = $Old; New = $New; Allow = $Allow; AllowAfter = $AllowAfter; Timer = $null }
    Set-Phase $Kind $Old $Allow
    $script:hooks['step:switch'] = {
        $track.Timer = [Diagnostics.Stopwatch]::StartNew()
        Set-Phase 'switch' $track.Old, $track.New $track.Allow
        $script:hooks['plan'] = {
            $run.timings['switchMs'] = [math]::Round($track.Timer.Elapsed.TotalMilliseconds)
            Set-Phase 'observation' $track.New $track.AllowAfter
        }
    }
    foreach ($name in $Hooks.Keys) { $script:hooks[$name] = $Hooks[$name] }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $thrown = if ($Kind -eq 'rollback') { Invoke-Product { $script:Image = ''; Invoke-Rollback } } else { Invoke-Product { $script:Image = $track.New; Invoke-Deploy } }
    $run.timings[$(if ($Kind -eq 'rollback') { 'rollbackMs' } else { 'deploymentMs' })] = [math]::Round($timer.Elapsed.TotalMilliseconds)
    $script:hooks.Clear()
    $thrown
}

# A deploy of $New whose server answers 500 from the moment the product starts to watch it live. The failures of the
# new release's server ($serverFailing: not its pages, which the renderer answers and nothing fails) are expected
# from then until the product has taken it out of service; the recovery duration is that time.
function Invoke-FailingDeploy([string] $Old, [string] $New) {
    $script:failing = @{ Service = "server-$(Get-OtherSlot (Get-SlotState).active)"; Old = $Old; New = $New; Timer = $null }
    $thrown = Invoke-Tracked 'deployment' $Old $New -Hooks @{
        'step:observe' = {
            Set-Phase 'failure' $failing.New $serverFailing
            $failing.Timer = [Diagnostics.Stopwatch]::StartNew()
            Set-StandInFailure $failing.Service $true
        }
        'step:rollback' = { Set-Phase 'rollback' $failing.Old, $failing.New $serverFailing }
    }
    if ($failing.Timer) { $run.timings['recoveryMs'] = [math]::Round($failing.Timer.Elapsed.TotalMilliseconds) }
    Set-StandInFailure $failing.Service $false
    $thrown
}

# Stops a container of the live slot as a crash would, keeps it down, starts it again; the recovery duration is
# from that start to the first complete answer of the slot through the edge. It includes what the runtime's network
# needs to reach a restarted container again, which on rootless Podman is most of it (a new MAC address at the same
# IP address, and neighbours that keep the old one for a while).
function Invoke-Outage([string] $Service, [string] $Release, [hashtable] $Allow) {
    Set-Phase 'outage' $Release $Allow
    Add-TraceEvent "kill $Service"
    Invoke-Docker kill "$prefix-$Service" | Out-Null
    Add-TraceEvent "killed $Service"
    Start-Sleep -Seconds $OutageSeconds
    Add-StatsSample
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Invoke-Docker start "$prefix-$Service" | Out-Null
    Add-TraceEvent "restarted $Service"
    Wait-Until { -not @(Get-SlotProblems 8080 $Release).Count } "The slot behind $Service" 120
    $run.timings['recoveryMs'] = [math]::Round($timer.Elapsed.TotalMilliseconds)
}

$serverDown = @{ api = 'http-502'; 'grpc-web' = 'http-502'; session = 'http-502' }
$serverFailing = @{ api = 'http-500'; 'grpc-web' = 'http-500'; session = 'http-500' }

Add-Scenario 1 'stable environment' 'real' 0 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Set-Phase 'stable' 'r1'
    Start-Sleep -Seconds $ObserveSeconds
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live'
}

Add-Scenario 2 'successful blue-green deployment' 'real' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Add-Equal 'the deploy' (Invoke-Tracked 'deployment' 'r1' 'r2') ''
    Complete-Scenario 'r2'
    Add-Equal 'slot state' (Get-StateSummary) 'green:blue=r1/standby,green=r2/live'
    Add-Equal 'routing' (Get-Routing) 'green/blue'
    Add-Equal 'history' (Get-LastHistory) 'deploy r2 succeeded'
}

Add-Scenario 3 'successful instant rollback' 'real' 0 {
    Start-Scenario 'green' @{ green = 'r2'; blue = 'r1' }
    Add-Equal 'the rollback' (Invoke-Tracked 'rollback' 'r2' 'r1') ''
    Complete-Scenario 'r1'
    Add-Check 'the rollback was instant' (($said -join ' ') -match 'without rebuilding or pulling') ($said | Select-Object -Last 1)
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live,green=r2/standby'
    Add-Equal 'routing' (Get-Routing) 'blue/green'
    Add-Equal 'history' (Get-LastHistory) 'rollback r1 succeeded'
}

# The stand-in reports itself unready; the fixture's Wait-Healthy gives up after $ReadinessSeconds, where the
# product would wait for the container's health check for up to 300 s.
Add-Scenario 4 'failed candidate readiness' 'real' 0 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Add-Like 'the deploy' (Invoke-Tracked 'deployment' 'r1' 'r2-unready') '*failed before the switch; slot blue kept serving throughout*did not become ready (unhealthy)*'
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live'
    Add-Equal 'routing' (Get-Routing) 'blue/blue'
    Add-Equal 'containers of the failed slot' (Get-SlotContainers 'green') ''
}

Add-Scenario 5 'failed candidate startup' 'real' 0 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Add-Like 'the deploy' (Invoke-Tracked 'deployment' 'r1' 'r2-crash') '*failed before the switch; slot blue kept serving throughout*did not become ready (exited)*'
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live'
    Add-Equal 'routing' (Get-Routing) 'blue/blue'
    Add-Equal 'containers of the failed slot' (Get-SlotContainers 'green') ''
}

# The candidate starts and then answers 500, on the preview origin only.
Add-Scenario 6 'pre-switch validation failure' 'real' 0 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    $thrown = Invoke-Tracked 'deployment' 'r1' 'r2' -Hooks @{ 'step:validate' = { Set-StandInFailure 'server-green' $true } }
    Add-Like 'the deploy' $thrown '*failed before the switch; slot blue kept serving throughout*Smoke test failed: Server ready*'
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live'
    Add-Equal 'routing' (Get-Routing) 'blue/blue'
}

# The new release fails once it is live, and the previous slot's server has crashed meanwhile: no rollback. The new
# slot's failures are expected until it is repaired, which the scenario does at the end.
Add-Scenario 7 'post-switch failure without a way back' 'real' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    $thrown = Invoke-Tracked 'deployment' 'r1' 'r2' -Hooks @{ 'step:observe' = {
            Set-Phase 'failure' 'r2' $serverFailing
            Invoke-Docker kill "$prefix-server-blue" | Out-Null
            Set-StandInFailure 'server-green' $true
        } }
    Add-Like 'the deploy' $thrown '*failed after the switch and was not rolled back: slot blue (r1) failed its validation. Slot green stays live and both slots are kept*'
    Add-Equal 'slot state' (Get-StateSummary) 'green:blue=r1/standby,green=r2/live'
    Add-Equal 'routing' (Get-Routing) 'green/blue'
    Add-Equal 'history' "$(Get-LastHistory) $(($history | Select-Object -Last 1)['recovery'])" 'deploy r2 failed not-rolled-back'
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Set-StandInFailure 'server-green' $false
    Wait-Until { -not @(Get-SlotProblems 8080 'r2').Count } 'The repaired slot' 30
    $run.timings['recoveryMs'] = [math]::Round($timer.Elapsed.TotalMilliseconds)
    Complete-Scenario 'r2'
}

Add-Scenario 8 'automatic rollback' 'real' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Add-Like 'the deploy' (Invoke-FailingDeploy 'r1' 'r2') '*failed after the switch and was rolled back automatically to r1 (slot blue)*'
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live'
    Add-Like 'routing' (Get-Routing) 'blue/*'
    Add-Equal 'history' (Get-LastHistory) 'auto-rollback r1'
    Add-Equal 'containers of the failed slot' (Get-SlotContainers 'green') ''
}

# The live slot's renderer is down before the deploy: its pages are the edge's fallback until the new slot is live.
# A page that waits at the edge for the dead renderer when the switch happens is retried on the new slot (the edge
# reads the slot again for each attempt), so before the switch a page may also come from the new release.
Add-Scenario 9 'previously degraded live slot' 'real' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    $down = @{ page = 'fallback', 'wrong-release' }
    Set-Phase 'degraded' 'r1' $down
    Invoke-Docker kill "$prefix-web-blue" | Out-Null
    Start-Sleep -Seconds $SettleSeconds
    Add-Equal 'the deploy' (Invoke-Tracked 'deployment' 'r1' 'r2' $down) ''
    Complete-Scenario 'r2'
    Add-Equal 'slot state' (Get-StateSummary) 'green:blue=r1/standby,green=r2/live'
    Add-Equal 'history' "$(Get-LastHistory) $(($history | Select-Object -Last 1)['standby'])" 'deploy r2 succeeded degraded'
}

Add-Scenario 10 'active renderer stopped' 'real' 2 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Invoke-Outage 'web-blue' 'r1' @{ page = 'fallback' }
    Complete-Scenario 'r1'
}

Add-Scenario 11 'active server stopped' 'real' 2 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Invoke-Outage 'server-blue' 'r1' $serverDown
    Complete-Scenario 'r1'
}

# The worker does not start with the new release: the product rolls the traffic back, and the worker with it.
Add-Scenario 12 'worker reconciliation failure' 'real, worker simulated' 1 {
    Start-Scenario 'blue' @{ blue = 'r1' }
    Set-Fault 'worker' "$prefix-worker did not become ready (exited)."
    $thrown = Invoke-Tracked 'deployment' 'r1' 'r2' -Hooks @{ 'step:rollback' = { Set-Phase 'rollback' 'r1', 'r2' } }
    Add-Like 'the deploy' $thrown '*rolled back automatically to r1 (slot blue)*worker did not become ready*'
    Complete-Scenario 'r1'
    Add-Equal 'slot state' (Get-StateSummary) 'blue:blue=r1/live'
    Add-Equal 'history' (Get-LastHistory) 'auto-rollback r1'
}
