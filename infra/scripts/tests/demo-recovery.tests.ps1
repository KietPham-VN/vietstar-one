#Requires -Version 7.4
# Tests what blue-green recovery validates (infra/scripts/demo/smoke.ps1,
# demo/hardening.ps1, demo/slots.ps1): a rollback or a deploy is not blocked
# by the slot it leaves, while the destination slot, the shared services and
# every container's hardening still are, and the ordinary smoke test still
# requires every declared container. The engine and Terraform are stand-ins;
# the Podman rehearsal in docs/audits/demo-container-runtime.md exercises the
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
$prefix = 'vietstar-one-demo-verify'
$dockerArgs = @()
$containerExecutable = 'docker'
$ObserveSeconds = -1
$RetainMinutes = -1
$runtime = [pscustomobject] @{ Name = 'podman' }
. (Join-Path $PSScriptRoot '../demo/slots.ps1')
. (Join-Path $PSScriptRoot '../demo/report.ps1')
. (Join-Path $PSScriptRoot '../demo/smoke.ps1')
. (Join-Path $PSScriptRoot '../demo/hardening.ps1')

function Read-Json([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable }
function Write-PrivateJson([string] $File, $Value) { [IO.File]::WriteAllText($File, ($Value | ConvertTo-Json -Depth 10)) }
function Get-Settings { @{ http_port = 18190; preview_port = 18290; release = 'release-b' } }
function Save-Release { }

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
    function Set-EdgeRouting([string] $Live, [string] $Preview) { $script:calls.Add("edge $Live/$Preview") }
    # What fails, by smoke scope or step, and the security checks a failing smoke test reports.
    $script:fail = @{}
    $script:unsafe = @()
    function Update-SharedServices { $script:calls.Add('shared'); if ($script:fail['shared']) { throw $script:fail['shared'] } }
    function Invoke-Smoke([int] $Port, [string] $Slot, [string] $Fault, [string] $Scope = 'full') {
        $script:calls.Add("smoke $Scope $Slot")
        $script:smokeUnsafe = @()
        $script:smokeDegraded = @(if ($script:standbyDown -and $Scope -like 'post-*') { "$prefix-server-green is exited, not running" })
        if ($script:fail[$Scope]) { $script:smokeUnsafe = @($script:unsafe); throw "Smoke test failed: $($script:fail[$Scope])." }
    }
    function Get-SlotContainers { '' }
    function Invoke-Plan { $script:calls.Add('apply') }
    function Get-ResourceSnapshot { @{} }
    function Watch-LiveSlot { if ($script:fail['watch']) { $script:fail['watch'] } }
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
        }
    }
    function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup, [hashtable] $Extra = @{}) {
        $script:history.Add("$Kind $Release $(($Extra.Keys | Sort-Object | ForEach-Object { "$_=$($Extra[$_])" }) -join ' ')")
    }
    function New-Report { [ordered] @{ id = 'r1'; status = 'running'; slot = $null; switchedAt = $null; resources = $null; steps = [Collections.Generic.List[object]]::new() } }
    $script:standbyDown = $true
    function Reset-Flow { $script:calls.Clear(); $script:history.Clear(); $script:standbyDown = $true; Reset-Instance }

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
        $run = Invoke-FailingDeploy @{ 'post-switch' = 'Injected fault: post-switch' }
        Assert-Equal (@($script:calls | Where-Object { $_ -like 'smoke *' -or $_ -like 'edge *' -or $_ -eq 'shared' }) -join '|') 'edge green/blue|smoke candidate blue|edge blue/green|shared|smoke post-switch blue|smoke rollback-target green|edge green/blue|shared|smoke post-rollback green'
        Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Routing) $($run.Removed) $($run.Recovery)" 'rolled-back green green edge green/blue True rolled-back'
        Assert-Equal $run.History 'auto-rollback release-b failed=release-c report=r1 slot=green'
        if ($run.Thrown -notlike '*failed after the switch and was rolled back automatically to release-b (slot green)*Injected fault: post-switch*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'a failure after the switch does not roll back to a previous slot that cannot serve' {
        foreach ($fail in @{ 'post-switch' = 'Injected fault: post-switch' }, @{ watch = 'server not ready' }) {
            $run = Invoke-FailingDeploy ($fail + @{ 'rollback-target' = 'Server ready (database reachable), Declared containers are running' })
            # Traffic stays where it is, nothing is deleted, nothing claims a rollback.
            Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Routing) $($run.Removed) $($run.Recovery)" 'running blue blue,green edge blue/green False not-rolled-back'
            Assert-Equal $run.History 'deploy release-c live=blue previous=release-b recovery=not-rolled-back report=r1 slot=blue status=failed'
            if ($run.Thrown -notlike '*failed after the switch and was not rolled back: slot green (release-b) cannot serve*Slot blue stays live*both slots are kept*Original failure:*Slot green:*Declared containers are running*') { throw "Message: $($run.Thrown)" }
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
        }
    }

    Test-Case 'an unsafe new slot is taken out of service even when the previous slot cannot serve' {
        $run = Invoke-FailingDeploy @{ 'post-switch' = 'Effective container hardening matches the configuration'; 'rollback-target' = 'Declared containers are running' } @('Effective container hardening matches the configuration')
        Assert-Equal "$($run.Status) $($run.Live) $($run.Slots) $($run.Routing) $($run.Removed) $($run.Recovery)" 'running green blue,green edge green/blue False fail-closed'
        if ($run.Thrown -notlike '*failed a security check after the switch (Effective container hardening*slot green (release-b) cannot serve*out of service*unavailable*both slots are kept*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'a later rollback never picks a release whose deploy failed' {
        $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../demo/slots.ps1') -Raw
        if (-not $source.Contains("['status'] -cne 'failed'")) { throw 'Invoke-Rollback does not skip failed deploys in the history.' }
    }

    Test-Case 'the smoke test marks the checks whose failure makes a slot unsafe to serve' {
        $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../demo/smoke.ps1')
        foreach ($name in 'Only loopback ports published', 'not published on the host', 'VIETSTAR_ENVIRONMENT=production', 'Reflection and insecure cookies', 'No credential in the', 'Effective container hardening') {
            if (-not @($source | Where-Object { $_ -like "*Check *$name*-Class container*" }).Count) { throw "'$name' is not a container security check." }
        }
        foreach ($name in 'Untrusted Origin refused', 'Native gRPC is not exposed', 'Unknown hosts refused', 'Internal endpoints are not routed', 'not exposed') {
            if (-not @($source | Where-Object { $_ -like "*Check *$name*-Class exposure*" }).Count) { throw "'$name' is not an exposure check." }
        }
        if (@($source | Where-Object { $_ -like "*Check*Injected fault*-Class*" -or $_ -like "*Check 'Declared containers are running'*-Class*" }).Count) { throw 'An availability check is marked as a security check.' }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
