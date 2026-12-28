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
    function Update-SharedServices { $script:calls.Add('shared') }
    function Invoke-Smoke([int] $Port, [string] $Slot, [string] $Fault, [string] $Scope = 'full') {
        $script:calls.Add("smoke $Scope $Slot")
        $script:smokeDegraded = @(if ($script:standbyDown -and $Scope -like 'post-*') { "$prefix-server-green is exited, not running" })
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
            function Get-SlotContainers { '' }
            function Invoke-Plan { $script:calls.Add('apply') }
            function Get-ResourceSnapshot { @{} }
            function Watch-LiveSlot { }
            $report = New-Report
            $said = "$(Publish-Slot $report $state 'release-c' @{ backend = 'c-backend'; web = 'c-web'; keycloak = 'kc' } 'kc' $case[0] 3> $null 6>&1)"
            if ($said -notlike '*Slot blue is live with release-c. Slot green (release-b) is degraded*') { throw "Message: $said" }
            Assert-Equal (@($script:calls | Where-Object { $_ -like 'smoke *' }) -join '|') "smoke $($case[1]) blue|smoke $($case[2]) blue"
            Assert-Equal ($script:history -join '|') "$($case[0]) release-c previous=release-b report=r1 slot=blue standby=degraded status=succeeded"
        }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
