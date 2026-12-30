#Requires -Version 7.4
# Tests what blue-green recovery validates (infra/scripts/demo/smoke.ps1,
# demo/hardening.ps1, demo/slots.ps1): a rollback or a deploy is not blocked
# by the slot it leaves, while the destination slot, the shared services and
# every container's hardening still are, and the ordinary smoke test still
# requires every declared container; and what a failure behind the switch
# leaves, as verified at the edge. The engine and Terraform are stand-ins;
# the Podman rehearsal in vietstar-docs:container-runtime-audit exercises the
# real ones. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo recovery $([Guid]::NewGuid().ToString('N'))"
$privateDir = $scratch
$Instance = 'verify'
$purpose = 'verify'
$scriptsDir = Join-Path $PSScriptRoot '..'
$prefix = 'vietstar-one-demo-verify'
$dockerArgs = @()
$containerExecutable = 'docker'
$ObserveSeconds = -1
$RetainMinutes = -1
$runtime = [pscustomobject] @{ Name = 'podman' }
. (Join-Path $PSScriptRoot '../demo/history.ps1')
. (Join-Path $PSScriptRoot '../demo/slots.ps1')
. (Join-Path $PSScriptRoot '../demo/switch.ps1')
. (Join-Path $PSScriptRoot '../demo/recovery.ps1')
. (Join-Path $PSScriptRoot '../demo/report.ps1')
. (Join-Path $PSScriptRoot '../demo/smoke.ps1')
. (Join-Path $PSScriptRoot '../demo/watch.ps1')
. (Join-Path $PSScriptRoot '../demo/hardening.ps1')

function Read-Json([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable }
function Write-PrivateJson([string] $File, $Value) { [IO.File]::WriteAllText($File, ($Value | ConvertTo-Json -Depth 10)) }
function Get-Settings { @{ http_port = 18190; preview_port = 18290; release = 'release-b' } }
function Save-Release { }
# The history read back says nothing here: these cases record the standings in the slot state, which is what they check.
function Get-DemoHistory { @() }
function Read-DemoHistory { [pscustomobject] @{ Entries = @(Get-DemoHistory); Cuts = @(); Doubt = $null } }

# The engine: every declared container with its status (absent: removed) and whether it runs privileged.
$services = 'app', 'postgres', 'garage', 'keycloak', 'caddy', 'mailpit', 'worker', 'server-blue', 'web-blue', 'server-green', 'web-green'
$script:status = @{}
$script:privileged = @{}
function Reset-Instance {
    $script:status.Clear(); $script:privileged.Clear()
    foreach ($service in $services) { $script:status["$prefix-$service"] = 'running' }
    # Release B is live in green, release A the standby in blue.
    $state = New-SlotState 'green' 'release-b' @{ backend = 'b-backend'; web = 'b-web'; keycloak = 'kc' } 'kc'
    $state.slots['blue'] = New-SlotEntry 'release-a' @{ backend = 'a-backend'; web = 'a-web'; keycloak = 'kc' } 'standby'
    Save-SlotState $state
    $state
}
function Invoke-Terraform {
    @{ values = @{ root_module = @{ resources = @($services | ForEach-Object { @{ type = 'docker_container'; mode = 'managed'; values = @{ name = "$prefix-$_"; start = $true } } }) } } } | ConvertTo-Json -Depth 10
}
function Invoke-Docker {
    if ($args[0] -eq 'container' -and $args[1] -eq 'ls') { return @($script:status.Keys) }
    if ($args[0] -ne 'container' -or $args[1] -ne 'inspect') { throw "unexpected docker $args" }
    foreach ($name in @($args | Select-Object -Skip 4)) {
        @{ Name = "/$name"; Status = $script:status[$name]; Privileged = [bool] $script:privileged[$name] } | ConvertTo-Json -Compress
    }
}
function Get-Check([string] $Scope, [string] $Slot) {
    $check = Get-SmokeContainerCheck $Scope $Slot
    foreach ($kind in 'state', 'critical', 'degraded') { "$($kind): $($check[$kind] -join '; ')" }
}

try {
    $null = New-Item -ItemType Directory -Path $scratch

    Test-Case 'each smoke scope names the containers it may find stopped' {
        $null = Reset-Instance
        Assert-Equal (Get-SmokeOptional 'full' 'green') ''
        Assert-Equal (Get-SmokeOptional 'rollback-target' 'blue') "$prefix-server-green $prefix-web-green $prefix-worker"
        Assert-Equal (Get-SmokeOptional 'candidate' 'blue') "$prefix-server-green $prefix-web-green $prefix-worker"
        Assert-Equal (Get-SmokeOptional 'post-switch' 'green') "$prefix-server-blue $prefix-web-blue"
        Assert-Equal (Get-SmokeOptional 'post-rollback' 'green') "$prefix-server-blue $prefix-web-blue"
        Assert-Fails { Get-SmokeOptional 'rollback-target' 'green' } '*validates the slot that is not live*'
        Assert-Fails { Get-SmokeOptional 'post-rollback' 'blue' } '*validates the live slot*'
    }

    Test-Case 'with the active server stopped, the rollback target passes and the stopped slot is degraded' {
        $null = Reset-Instance
        $script:status["$prefix-server-green"] = 'exited'
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: |critical: |degraded: $prefix-server-green is exited, not running"
    }

    Test-Case 'with the active web container stopped, the rollback target passes and the stopped slot is degraded' {
        $null = Reset-Instance
        $script:status["$prefix-web-green"] = 'exited'
        $script:status.Remove("$prefix-server-green")
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: |critical: |degraded: $prefix-server-green is declared but does not exist; $prefix-web-green is exited, not running"
    }

    Test-Case 'after the switch, the broken slot that became the standby does not fail the post-rollback check' {
        $state = Reset-Instance
        $state.active = 'blue'; Save-SlotState $state
        $script:status["$prefix-server-green"] = 'exited'
        Assert-Equal ((Get-Check 'post-rollback' 'blue') -join '|') "state: |critical: |degraded: $prefix-server-green is exited, not running"
    }

    Test-Case 'the ordinary smoke test fails on any stopped container' {
        $null = Reset-Instance
        $script:status["$prefix-server-green"] = 'exited'
        $script:status["$prefix-web-blue"] = 'exited'
        Assert-Equal ((Get-Check 'full' 'green') -join '|') "state: $prefix-server-green is exited, not running; $prefix-web-blue is exited, not running|critical: |degraded: "
    }

    Test-Case 'an unhealthy rollback target blocks the rollback' {
        $null = Reset-Instance
        $script:status["$prefix-server-blue"] = 'exited'
        $script:status.Remove("$prefix-web-blue")
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: $prefix-server-blue is exited, not running; $prefix-web-blue is declared but does not exist|critical: |degraded: "
    }

    Test-Case 'an unavailable database blocks the rollback' {
        $null = Reset-Instance
        $script:status["$prefix-postgres"] = 'exited'
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: $prefix-postgres is exited, not running|critical: |degraded: "
    }

    Test-Case 'a failed shared dependency blocks the rollback' {
        $null = Reset-Instance
        $script:status.Remove("$prefix-garage")
        $script:status["$prefix-keycloak"] = 'exited'
        $script:status["$prefix-caddy"] = 'created'
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: $prefix-caddy is created, not running; $prefix-garage is declared but does not exist; $prefix-keycloak is exited, not running|critical: |degraded: "
    }

    Test-Case 'the worker may be down before the switch, which replaces it, never after it' {
        $state = Reset-Instance
        $script:status["$prefix-worker"] = 'exited'
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: |critical: |degraded: $prefix-worker is exited, not running"
        $state.active = 'blue'; Save-SlotState $state
        Assert-Equal ((Get-Check 'post-rollback' 'blue') -join '|') "state: $prefix-worker is exited, not running|critical: |degraded: "
    }

    Test-Case 'a hardening violation blocks activation, in the destination and in the slot it leaves' {
        $null = Reset-Instance
        $script:privileged["$prefix-server-blue"] = $true
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: |critical: $prefix-server-blue runs privileged|degraded: "
        $null = Reset-Instance
        $script:status["$prefix-server-green"] = 'exited'
        $script:privileged["$prefix-server-green"] = $true
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') "state: |critical: $prefix-server-green runs privileged|degraded: $prefix-server-green is exited, not running"
    }

    Test-Case 'a container check that cannot run fails the validation' {
        $null = Reset-Instance
        function Invoke-Terraform { throw 'state lock' }
        Assert-Equal ((Get-Check 'rollback-target' 'blue') -join '|') 'state: |critical: check failed: state lock|degraded: '
    }

    # The recovery paths, with every engine and edge step a stand-in that records what it was asked.
    $script:calls = [Collections.Generic.List[string]]::new()
    $script:history = [Collections.Generic.List[string]]::new()
    function Wait-Healthy([string[]] $Names) { $script:calls.Add("wait $($Names -join ',')") }
    # What fails, by smoke scope or step, and the security checks a failing smoke test reports. On the way back
    # only: edge (routing refused, unchanged), save (slot state not written), worker-back, edge-read (Caddy
    # cannot be asked), edge-seen (the slot Caddy serves, whatever was written). worker-forward: before it only.
    $script:fail = @{}
    $script:unsafe = @()
    function Test-Undoing { 'smoke rollback-target green' -in $script:calls }
    function Get-Fault([string] $Step) { if (Test-Undoing) { $script:fail[$Step] } }
    $script:edge = @{ live = 'green'; preview = 'blue' }
    function Set-EdgeRouting([string] $Live, [string] $Preview) {
        if (Get-Fault 'edge') { throw (Get-Fault 'edge') }
        $script:calls.Add("edge $Live/$Preview"); $script:edge = @{ live = $Live; preview = $Preview }
    }
    function Get-EdgeRouting {
        if (Get-Fault 'edge-read') { throw (Get-Fault 'edge-read') }
        @{ live = (Get-Fault 'edge-seen') ?? $script:edge.live; preview = $script:edge.preview }
    }
    $writeState = ${function:Write-PrivateJson}
    function Write-PrivateJson([string] $File, $Value) { if (Get-Fault 'save') { throw (Get-Fault 'save') }; & $writeState $File $Value }
    function Update-SharedServices {
        $script:calls.Add('shared')
        if ($script:fail['interrupt']) { Write-Host 'interrupted here' }
        foreach ($step in 'shared', $(if (Test-Undoing) { 'worker-back' } else { 'worker-forward' })) { if ($script:fail[$step]) { throw $script:fail[$step] } }
    }
    function Invoke-Smoke([int] $Port, [string] $Slot, [string] $Fault, [string] $Scope = 'full') {
        $script:calls.Add("smoke $Scope $Slot")
        $script:smokeUnsafe = @()
        $script:smokeDegraded = @(if ($script:standbyDown -and $Scope -like 'post-*') { "$prefix-server-green is exited, not running" })
        # As the real smoke test: the container checks cover the whole instance, so the previous slot's validation
        # reports the same security findings, unless previous-clean says the finding was the new slot's response.
        if ($script:fail[$Scope]) { $script:smokeUnsafe = @(if ($Scope -ne 'rollback-target' -or -not $script:fail['previous-clean']) { $script:unsafe }); throw "Smoke test failed: $($script:fail[$Scope])." }
    }
    function Get-SlotContainers { '' }
    function Invoke-Plan { $script:calls.Add('apply') }
    function Get-ResourceSnapshot { @{} }
    function Start-LiveWatch([string] $Slot) { $script:calls.Add("watch $Slot") }
    function Complete-LiveWatch { $script:calls.Add('watched'); if ($script:fail['watch']) { $script:fail['watch'] } }
    function Stop-LiveWatch { $script:calls.Add('watch stopped') }
    function Save-SlotLogs { }
    # A deploy of release C into blue while B is live in green; what was said, thrown and left behind.
    function Invoke-FailingDeploy([hashtable] $Fail, [string[]] $Unsafe = @()) {
        $state = Reset-Flow
        $state.slots.Remove('blue'); Save-SlotState $state
        $script:fail = $Fail; $script:unsafe = $Unsafe
        $report = New-Report
        $thrown = ''
        try { $null = Publish-Slot $report $state 'release-c' @{ backend = 'c-backend'; web = 'c-web'; keycloak = 'kc' } 'kc' 3> $null 6>&1 } catch { $thrown = $_.Exception.Message }
        finally { $script:fail = @{}; $script:unsafe = @() }
        $saved = Get-SlotState
        [pscustomobject] @{
            Thrown = $thrown; Report = $report; Status = $report.status; Live = $saved.active; Slots = (@($saved.slots.Keys | Sort-Object) -join ',')
            Routing = @($script:calls | Where-Object { $_ -like 'edge *' })[-1]; Removed = 'apply' -in @($script:calls | Select-Object -Skip ([array]::IndexOf($script:calls.ToArray(), 'smoke candidate blue')))
            Recovery = "$($report['recovery']?['outcome'])"; History = ($script:history -join '|')
            Edge = "$($script:edge.live)/$($script:edge.preview)"; Worker = @($script:calls | Where-Object { $_ -eq 'shared' }).Count
        }
    }
    # The same deploy failing a security check behind the switch, with a previous slot that cannot serve.
    function Invoke-UnsafeDeploy([hashtable] $Fail = @{}) {
        $check = 'Effective container hardening matches the configuration'
        Invoke-FailingDeploy (@{ 'post-switch' = $check; 'rollback-target' = 'Declared containers are running' } + $Fail) @($check)
    }
    # What taking an unsafe slot out of service must leave: the outcome and the live slot as verified, the errors
    # of the routing or state step and of the worker (patterns; empty: none), both slots, one failed history entry.
    function Assert-Contained($Run, [string] $Outcome, [string] $Live, [string] $Containment = '', [string] $Worker = '') {
        $recovery = $Run.Report['recovery']
        Assert-Equal "$($recovery['outcome']) $($recovery['live'])" "$Outcome $Live"
        foreach ($field in @{ containment = $Containment; worker = $Worker }.GetEnumerator()) {
            $text = $recovery[$field.Key]
            if ($field.Value ? "$text" -notlike $field.Value : $null -ne $text) { throw "recovery.$($field.Key) is '$text', expected '$($field.Value)'." }
        }
        if ($recovery['original'] -notlike '*Effective container hardening*' -or $recovery['previous'] -notlike '*Declared containers are running*') { throw "Errors kept: $($recovery['original']) / $($recovery['previous'])" }
        Assert-Equal "$($Run.Status) $($Run.Slots) $($Run.Removed)" 'running blue,green False'
        if ($Run.History -notlike "deploy release-c *live=$Live *recovery=$Outcome *status=failed*" -or $Run.History -like '*|*') { throw "History: $($Run.History)" }
        $said = $Run.Thrown
        if ($said -notlike '*Effective container hardening*' -or $said -notlike '*Declared containers are running*') { throw "Message without both failures: $said" }
        if ($Outcome -eq 'fail-closed') { if ($said -notlike '*out of service*' -or $said -match 'unavailable|cannot serve') { throw "Message: $said" }; return }
        if ($said -notlike '*containment failed*' -or $said -match 'out of service|unavailable|taken out') { throw "Message claims containment: $said" }
        if ($Containment -and $said -notlike $Containment) { throw "Message without the containment error: $said" }
        $named = if ($Live -eq 'unknown') { 'unknown' } else { "live\b[^.]*\bslot $Live\b|\bslot $Live\b[^.]*\blive" }
        if ($said -notmatch $named) { throw "Message does not say what is live ($Live): $said" }
    }
    $releaseC = @{ backend = 'c-backend'; web = 'c-web'; keycloak = 'kc' }
    function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup, [hashtable] $Extra = @{}) {
        if ($script:fail['history']) { throw $script:fail['history'] }
        $script:history.Add("$Kind $Release $(($Extra.Keys | Sort-Object | ForEach-Object { "$_=$($Extra[$_])" }) -join ' ')")
    }
    function New-Report { [ordered] @{ id = 'r1'; status = 'running'; slot = $null; switchedAt = $null; resources = $null; steps = [Collections.Generic.List[object]]::new() } }
    $script:standbyDown = $true
    function Reset-Flow { $script:calls.Clear(); $script:history.Clear(); $script:standbyDown = $true; $script:edge = @{ live = 'green'; preview = 'blue' }; Reset-Instance }

    Test-Case 'a failure is recorded at once, and neither that record nor the logs can stop the clean-up or the way back' {
        $save = ${function:Save-SlotState}
        foreach ($broken in 'nothing', 'record', 'logs') {
            $script:records = [Collections.Generic.List[string]]::new()
            function Save-SlotState($State) {
                $what = "$($State['operation']?['state'])"
                if ($broken -ceq 'record' -and $what -ceq 'failed' -and 'failed' -cnotin $script:records) { $script:records.Add($what); throw 'No space left on device' }
                $script:records.Add($what); & $save $State
            }
            function Save-SlotLogs { if ($broken -ceq 'logs') { throw 'the engine did not answer' }; $script:calls.Add("logs after $($script:records[-1])") }
            $run = Invoke-FailingDeploy @{ candidate = 'Injected fault: pre-switch' }
            Assert-Equal "$broken $($run.Live) $($run.Slots) $($run.Edge) $($run.Removed)" "$broken green green green/green True"
            if ($run.Thrown -notlike '*failed before the switch*Injected fault: pre-switch*') { throw $run.Thrown }
            if ($broken -cne 'logs' -and 'logs after failed' -cnotin $script:calls) { throw "$($broken): the failure was not recorded first." }
            $run = Invoke-FailingDeploy @{ 'post-switch' = 'Injected fault: post-switch' }
            Assert-Equal "$broken $($run.Recovery) $($run.Live) $($run.Edge)" "$broken rolled-back green green/green"
        }
    }

    Test-Case 'an instant rollback from a crashed active slot switches to the standby and records it' {
        $state = Reset-Flow
        $report = New-Report
        $said = "$(Invoke-InstantRollback $report $state 'blue' 3> $null 6>&1)"
        if ($said -notlike '*Rolled back to release-a in slot blue*Slot green (release-b) is degraded: a rollback to it is refused*') { throw "Message: $said" }
        Assert-Equal (@($script:calls | Where-Object { $_ -like 'smoke *' }) -join '|') 'smoke rollback-target blue|smoke post-rollback blue'
        Assert-Equal (Get-SlotState).active 'blue'
        Assert-Equal ($script:history -join '|') 'rollback release-a previous=release-b report=r1 slot=blue standby=degraded status=succeeded'
        Assert-Equal (@($report.steps | Where-Object { $_.step -eq 'standby' } | ForEach-Object { "$($_.status) $($_.detail)" }) -join '|') "degraded $prefix-server-green is exited, not running"
    }

    Test-Case 'an instant rollback that leaves a healthy slot says it stays ready' {
        $state = Reset-Flow
        $script:standbyDown = $false
        $report = New-Report
        $said = "$(Invoke-InstantRollback $report $state 'blue' 3> $null 6>&1)"
        if ($said -notlike '*Slot green (release-b) stays ready until *task demo:rollback returns to it at once*') { throw "Message: $said" }
        Assert-Equal ($script:history -join '|') 'rollback release-a previous=release-b report=r1 slot=blue standby=healthy status=succeeded'
        Assert-Equal @($report.steps | Where-Object { $_.step -eq 'standby' }).Count 0
    }

    Test-Case 'an unhealthy standby is refused before the switch' {
        $state = Reset-Flow
        function Wait-Healthy { throw "$prefix-server-blue did not become ready (exited)." }
        Assert-Fails { Invoke-InstantRollback (New-Report) $state 'blue' 6> $null } '*server-blue did not become ready*'
        Assert-Equal (Get-SlotState).active 'green'
        Assert-Equal $script:history.Count 0
        Assert-Equal (@($script:calls | Where-Object { $_ -like 'edge *' }) -join '|') ''
    }

    Test-Case 'a deploy or a rollback through a new slot validates its destination, not the slot it leaves' {
        foreach ($case in @(@('deploy', 'candidate', 'post-switch'), @('rollback', 'rollback-target', 'post-rollback'))) {
            $state = Reset-Flow
            $state.slots.Remove('blue'); Save-SlotState $state
            $report = New-Report
            $said = "$(Publish-Slot $report $state 'release-c' @{ backend = 'c-backend'; web = 'c-web'; keycloak = 'kc' } 'kc' $case[0] 3> $null 6>&1)"
            if ($said -notlike '*Slot blue is live with release-c. Slot green (release-b) is degraded*') { throw "Message: $said" }
            Assert-Equal (@($script:calls | Where-Object { $_ -like 'smoke *' }) -join '|') "smoke $($case[1]) blue|smoke $($case[2]) blue"
            Assert-Equal ($script:history -join '|') "$($case[0]) release-c previous=release-b report=r1 slot=blue standby=degraded status=succeeded"
        }
    }

    Test-Case 'a failure after the switch rolls back to a healthy previous slot, verifies it and removes the failed slot' {
        # An availability failure, then a security finding: with a previous slot that serves, both go back to it.
        foreach ($failure in 'Injected fault: post-switch', 'Effective container hardening matches the configuration') {
            $run = Invoke-FailingDeploy @{ 'post-switch' = $failure } @(if ($failure -like 'Effective*') { $failure })
            Assert-Equal (@($script:calls | Where-Object { $_ -like 'smoke *' -or $_ -like 'edge *' -or $_ -eq 'shared' }) -join '|') 'edge green/blue|smoke candidate blue|edge blue/green|shared|smoke post-switch blue|smoke rollback-target green|edge green/blue|shared|smoke post-rollback green|edge green/green'
            # The preview origin follows the live slot once the failed one is gone.
            Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Routing) $($run.Removed) $($run.Recovery) $($run.Edge)" 'rolled-back green green edge green/green True rolled-back green/green'
            Assert-Equal $run.History 'auto-rollback release-b failed=release-c report=r1 slot=green'
            if ($run.Thrown -notlike "*failed after the switch and was rolled back automatically to release-b (slot green)*$failure*") { throw "Message: $($run.Thrown)" }
        }
    }

    Test-Case 'a deploy onto a healthy instance switches the traffic, moves the worker and keeps the previous slot ready' {
        $state = Reset-Flow
        $script:standbyDown = $false
        $said = "$(Publish-Slot (New-Report) $state 'release-c' $releaseC 'kc' 3> $null 6>&1)"
        if ($said -notlike '*Slot blue is live with release-c. Slot green (release-b) stays ready until *') { throw "Message: $said" }
        Assert-Equal (@($script:calls | Where-Object { $_ -notlike 'wait *' }) -join '|') 'apply|edge green/blue|smoke candidate blue|edge blue/green|watch blue|shared|watched|smoke post-switch blue|watch stopped'
        $saved = Get-SlotState
        Assert-Equal "$($saved.active) $($saved.slots['blue'].role) $($saved.slots['blue'].release) $($saved.slots['green'].role) $([bool] $saved.slots['green'].retainUntil)" 'blue live release-c standby True'
        Assert-Equal "$($script:edge.live)/$($script:edge.preview) $($script:history -join '|')" 'blue/green deploy release-c previous=release-b report=r1 slot=blue standby=healthy status=succeeded'
    }

    Test-Case 'a new slot that fails its validation never gets the traffic and is removed' {
        $run = Invoke-FailingDeploy @{ candidate = 'Server ready (database reachable)' }
        Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Edge) $($run.Removed) $($run.Worker) [$($run.History)$($run.Recovery)]" 'running green green green/green True 0 []'
        if ($run.Thrown -notlike '*Slot blue failed before the switch; slot green kept serving throughout*Server ready (database reachable)*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'a worker that fails with the new release is rolled back with it when the previous slot can serve' {
        $run = Invoke-FailingDeploy @{ 'worker-forward' = "$prefix-worker did not become ready (exited)." }
        Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Edge) $($run.Removed) $($run.Recovery) $($run.Worker)" 'rolled-back green green green/green True rolled-back 2'
        Assert-Equal $run.History 'auto-rollback release-b failed=release-c report=r1 slot=green'
        if ($run.Thrown -notlike '*rolled back automatically to release-b (slot green)*worker did not become ready*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'the watch is stopped before the way back begins, whatever failed behind the switch, and also when the operator interrupts' {
        foreach ($fail in @{ 'worker-forward' = 'worker down' }, @{ watch = 'server not ready' }, @{ 'post-switch' = 'Injected fault: post-switch' }) {
            $null = Invoke-FailingDeploy $fail
            $order = @($script:calls | Where-Object { $_ -in 'watch blue', 'watch stopped', 'smoke rollback-target green' })
            Assert-Equal ($order[0..2] -join '|') 'watch blue|watch stopped|smoke rollback-target green'
        }
        # Select-Object ends the pipeline as Ctrl+C does: no catch runs, finally does.
        $state = Reset-Flow
        $script:fail = @{ interrupt = $true }
        try { $null = Publish-Slot (New-Report) $state 'release-c' $releaseC 'kc' 3> $null 6>&1 | Where-Object { "$_" -eq 'interrupted here' } | Select-Object -First 1 } finally { $script:fail = @{} }
        Assert-Equal (@($script:calls | Select-Object -Last 3) -join '|') 'watch blue|shared|watch stopped'
    }

    Test-Case 'a failure after the switch does not roll back to a previous slot that cannot serve' {
        foreach ($fail in @{ 'post-switch' = 'Injected fault: post-switch' }, @{ watch = 'server not ready' }) {
            $run = Invoke-FailingDeploy ($fail + @{ 'rollback-target' = 'Server ready (database reachable), Declared containers are running' })
            # Traffic stays where it is, nothing is deleted, nothing claims a rollback.
            Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Routing) $($run.Removed) $($run.Recovery)" 'running blue blue,green edge blue/green False not-rolled-back'
            Assert-Equal $run.History 'deploy release-c live=blue previous=release-b recovery=not-rolled-back report=r1 slot=blue status=failed'
            if ($run.Thrown -notlike '*failed after the switch and was not rolled back: slot green (release-b) failed its validation*Slot blue stays live*both slots are kept*Original failure:*Slot green:*Declared containers are running*') { throw "Message: $($run.Thrown)" }
            if ($run.Thrown -like '*rolled back automatically*') { throw 'A rollback was claimed.' }
        }
    }

    Test-Case 'a shared service that fails after the switch is not reported as a rollback' {
        $run = Invoke-FailingDeploy @{ shared = "$prefix-worker did not become ready (exited)."; 'rollback-target' = 'Declared containers are running' }
        Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Removed) $($run.Recovery)" 'running blue blue,green False not-rolled-back'
        if ($run.Thrown -notlike '*Original failure: *worker did not become ready*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'a rollback that fails keeps both slots and both errors' {
        foreach ($fail in @{ 'post-rollback' = 'Server ready (database reachable)' }, @{ shared = 'worker did not become ready' }) {
            $run = Invoke-FailingDeploy (@{ 'post-switch' = 'Injected fault: post-switch' } + $fail)
            $second = @($fail.Values)[0]
            if ($fail.Contains('shared')) {
                # The shared services failed first, so that is the original failure, and again during the rollback.
                if ($run.Thrown -notlike "*Original failure: $second*Rollback failure: $second*") { throw "Message: $($run.Thrown)" }
            } elseif ($run.Thrown -notlike "*the automatic rollback to slot green failed too*Original failure: *Injected fault: post-switch*Rollback failure: *$second*") { throw "Message: $($run.Thrown)" }
            Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Routing) $($run.Removed) $($run.Recovery)" 'running green blue,green edge green/blue False rollback-failed'
            Assert-Equal "$($run.Report['recovery']['original'] -ne '') $($run.Report['recovery']['rollback'] -like "*$second*")" 'True True'
            Assert-Equal "$($run.Report['recovery']['live']) $($run.History -like 'deploy release-c *live=green *recovery=rollback-failed *status=failed') $($run.Thrown -like '*Caddy serves the live origin from slot green*')" 'green True True'
        }
    }

    Test-Case 'an unsafe new slot is taken out of service even when the previous slot cannot serve' {
        $run = Invoke-UnsafeDeploy
        Assert-Equal "$($run.Live) $($run.Edge) $($run.Routing) $($run.Worker)" 'green green/blue edge green/blue 2'
        Assert-Contained $run 'fail-closed' 'green'
    }

    Test-Case 'a routing change that is refused leaves the unsafe slot live and is not reported as taken out of service' {
        $run = Invoke-UnsafeDeploy @{ edge = "$prefix-caddy does not see live = green through its mount (exit 125; it sees '')." }
        Assert-Equal "$($run.Live) $($run.Edge)" 'blue blue/green'
        Assert-Contained $run 'containment-failed' 'blue' '*caddy does not see live = green*'
    }

    Test-Case 'a slot state that cannot be saved after the routing changed is reported beside the verified routing' {
        $run = Invoke-UnsafeDeploy @{ save = 'No space left on device' }
        Assert-Equal $run.Edge 'green/blue'
        # Traffic left the unsafe slot, which the outcome says; the state that disagrees must be corrected first.
        Assert-Contained $run 'fail-closed' 'green' '*No space left on device*'
        if ($run.Thrown -notlike '*saved slot state names slot blue as live, not slot green*before any deploy, rollback or cleanup*' -or $run.Thrown -like '*or deploy a fix*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'a worker that cannot follow the way back is reported, and the verified routing still counts' {
        $run = Invoke-UnsafeDeploy @{ 'worker-back' = "$prefix-worker did not become ready (exited)." }
        Assert-Equal "$($run.Live) $($run.Edge) $($run.Worker)" 'green green/blue 2'
        Assert-Contained $run 'fail-closed' 'green' '' '*worker did not become ready*'
    }

    Test-Case 'routing that cannot be verified, or that Caddy does not serve, is never reported as taken out of service' {
        # No step of the switch failed here, so recovery.containment stays empty and the message says what was seen.
        Assert-Contained (Invoke-UnsafeDeploy @{ 'edge-read' = "cannot exec into $prefix-caddy" }) 'containment-failed' 'unknown'
        Assert-Contained (Invoke-UnsafeDeploy @{ 'edge-seen' = 'blue' }) 'containment-failed' 'blue'
        # A history that cannot be written is said, and does not replace the message.
        $run = Invoke-UnsafeDeploy @{ 'edge-read' = 'engine down'; history = 'image inspect failed' }
        if ($run.Thrown -notlike '*containment failed*unknown*The history entry could not be written: image inspect failed*') { throw "Message: $($run.Thrown)" }
        Assert-Equal "$($run.Recovery) [$($run.History)]" 'containment-failed []'
    }

    Test-Case 'a previous slot whose validation failed the same security checks still takes the traffic, and that is said' {
        $run = Invoke-UnsafeDeploy
        Assert-Contained $run 'fail-closed' 'green'
        if ($run.Thrown -notlike '*Slot green failed security checks in its validation too (Effective container hardening*may be the same findings or its own*') { throw "Message: $($run.Thrown)" }
        $run = Invoke-UnsafeDeploy @{ 'previous-clean' = $true }
        Assert-Contained $run 'fail-closed' 'green'
        if ($run.Thrown -like '*in its validation too*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'an instant rollback that fails after its switch records where the traffic is and keeps both slots' {
        $state = Reset-Flow
        $report = New-Report
        $script:fail = @{ 'post-rollback' = 'Server ready (database reachable)' }
        try { Assert-Fails { Invoke-InstantRollback $report $state 'blue' 3> $null 6> $null } '*Rollback to release-a failed after the switch to slot blue*Caddy serves the live origin from slot blue*Both slots are kept*Server ready*' } finally { $script:fail = @{} }
        Assert-Equal "$($null -ne $report.switchedAt) $($report['recovery']['outcome']) $($report['recovery']['live']) $(@((Get-SlotState).slots.Keys | Sort-Object) -join ',')" 'True rollback-failed blue blue,green'
        Assert-Equal ($script:history -join '|') 'rollback release-a live=blue previous=release-b recovery=rollback-failed report=r1 slot=blue status=failed'
    }

    Test-Case 'after a deploy that failed and stayed live, a manual rollback returns to the repaired previous slot' {
        $null = Invoke-FailingDeploy @{ watch = 'server not ready'; 'rollback-target' = 'Declared containers are running' }
        $script:standbyDown = $false
        $null = Invoke-InstantRollback (New-Report) (Get-SlotState) 'green' 3> $null 6>&1
        $saved = Get-SlotState
        Assert-Equal "$($saved.active) $($script:edge.live)/$($script:edge.preview) $($saved.slots['blue'].role) $($saved.slots['blue'].release)" 'green green/blue standby release-c'
        Assert-Equal ($script:history -join '|') 'deploy release-c live=blue previous=release-b recovery=not-rolled-back report=r1 slot=blue status=failed|rollback release-b previous=release-c report=r1 slot=green standby=healthy status=succeeded'
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
