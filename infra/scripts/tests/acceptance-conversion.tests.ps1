#Requires -Version 7.4
# Acceptance: a conversion from before blue-green slots that stopped (infra/scripts/demo/lifecycle.ps1, demo/switch.ps1;
# vietstar-docs:demo-runbook, The record of an action). Until its full apply the containers from before are the instance:
# they start, stop and are backed up, no action takes the recorded slot for one, and task demo:up completes it from
# every step, also after a stop and a start.
# The scripts are demo.ps1's own over the engine and Terraform stand-ins of acceptance-fixture.ps1.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-conversion.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-lifecycle-fixture.ps1')

# The steps of a conversion, which has no storage plan: its full apply is the first one. $before: the old containers serve.
$conversionSteps = [ordered] @{
    'the wait for PostgreSQL' = @{ Recorded = 'storage-health'; Before = $true }; 'the Garage layout' = @{ Recorded = 'storage-health'; Before = $true }
    'the migrations' = @{ Recorded = 'migrations'; Before = $true }; 'the full plan' = @{ Recorded = 'full-plan'; Before = $true }
    'the full apply, before its first change' = @{ Recorded = 'full-apply'; Before = $false; After = 0 }; 'the full apply, between two changes' = @{ Recorded = 'full-apply'; Before = $false; After = 1 }
    'the routing after the apply' = @{ Recorded = 'routing'; Before = $false }; 'the wait for the instance' = @{ Recorded = 'health'; Before = $false }; 'the smoke test' = @{ Recorded = 'smoke-test'; Before = $false }
}
# $OnlyImage: the settings as they were before releases were recorded.
function Stop-Conversion([string] $Step, [bool] $Killed, [switch] $OnlyImage, [string] $Release = '') {
    $script:killed = $false
    New-InstanceBeforeSlots
    if ($OnlyImage) { $settings = Get-Settings; $settings['image'] = $settings.release; $settings.Remove('release'); $settings.Remove('images'); Write-PrivateJson $settingsFile $settings }
    & $upSteps[$Step] 0
    if ($conversionSteps[$Step].Contains('After')) { $fx.interrupt = @{ Apply = $fx.applies + 1; After = $conversionSteps[$Step].After } }
    $script:killed = $Killed
    try { $run = Invoke-DemoAction 'up' $Release } finally { $script:killed = $false }
    if (-not $run.Thrown) { throw "$($Step): the step did not stop the conversion." }
    Clear-UpFault
}
function Assert-Unchanged([string] $What, [string] $Name, [string] $Release, [string] $Says) {
    $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
    $fx.log.Clear(); $fx.effects.Clear()
    $run = Invoke-DemoAction $Name $Release
    $problems = @(Get-ChangeProblems $run $files $engine)
    if ($problems.Count -or -not $run.Thrown.Contains($Says)) { throw "$($What): $($problems -join ' | ') $($run.Thrown)" }
}
function Get-Running { @($fx.containers.Values | Where-Object Status -EQ 'running' | ForEach-Object Name | Sort-Object) -join ',' }

try {
    Test-Case 'a conversion that stopped is named with the up that completes it, whatever the settings hold' {
        foreach ($step in $conversionSteps.Keys) {
            foreach ($onlyImage in $true, $false) {
                Stop-Conversion $step $onlyImage -OnlyImage:$onlyImage -Release $(if ($onlyImage) { $releaseA })
                $expected = $conversionSteps[$step]
                $operation = (Get-SlotState).operation
                Assert-Equal "$step $($operation.action) $($operation.step)" "$step conversion $($expected.Recorded)"
                $said = (Invoke-DemoAction 'status').Said
                if (-not $said.Contains("The conversion to blue-green slots with $releaseA in slot blue") -or -not $said.Contains("task demo:up -- -Instance $Instance completes it") -or $said -match 'demo:deploy|slots are as shown above') { throw "$($step): the status said: $said" }
                if ($operation.partial -and $expected['After'] -eq 0 -and -not $said.Contains('server holds')) { throw "$($step): the status does not name the containers from before: $said" }
                if ($expected.Before -or $operation.partial) { foreach ($action in @('deploy', $releaseB), @('rollback', $releaseB), @('cleanup', '')) { Assert-Unchanged "$step, $($action[0])" $action[0] $action[1] "task demo:up -- -Instance $Instance completes it" } }
                # Once the full apply began the release runs, in part or in full: another one goes over it only with -Force.
                if (-not $expected.Before) { Assert-Unchanged "$step, another release" 'up' $releaseC 'in place with another release' }
                Assert-Done (Invoke-DemoAction 'up') "$($step): up"
                Assert-Equal "$step $(Get-SlotSummary) $(Get-CaddyView) $($fx.containers.Contains("$prefix-server"))" "$step blue: blue $releaseA live verified blue/blue False"
            }
        }
    }

    Test-Case 'the instance stops and starts wherever its conversion stopped, and up then completes it' {
        foreach ($step in $conversionSteps.Keys) {
            Stop-Conversion $step $true
            $all = Get-Running
            Assert-Done (Invoke-DemoAction 'stop') "$($step): stop"
            Assert-Equal "$step $(Get-Running)" "$step "
            # An up over an instance at rest would wait for a PostgreSQL that nothing starts.
            Assert-Unchanged "$step, up at rest" 'up' '' 'task demo:start'
            $run = Invoke-DemoAction 'start'
            Assert-Done $run "$($step): start"
            Assert-Equal "$step $(Get-Running)" "$step $all"
            if ($conversionSteps[$step].Before -and -not ($run.Said.Contains('from before blue-green') -and $run.Said.Contains("task demo:up -- -Instance $Instance completes it") -and $run.Said.Contains('is running'))) { throw "$($step): the start said: $($run.Said)" }
            Assert-Done (Invoke-DemoAction 'up') "$($step): up"
            Assert-Equal "$step $(Get-SlotSummary)" "$step blue: blue $releaseA live verified"
        }
    }

    Test-Case 'a backup reaches the data wherever an up stopped, without the containers that do not exist' {
        $pg = ${function:Invoke-Pg}
        function Invoke-Pg($State, [string] $Container) { throw "reached $Container" }
        try {
            foreach ($stopped in @({ Stop-Conversion 'the migrations' $true }), @({ Stop-Conversion 'the full apply, between two changes' $true }), @({ Stop-At $starts['another release, without a standby'] 'the full apply, between two changes' $true; $fx.containers.Remove("$prefix-worker") })) {
                & $stopped[0]
                Assert-Fails { Invoke-ScratchBackup } "*reached $prefix-postgres*"
            }
            # Damage, not a stopped up: said as before.
            New-RunningInstance; $fx.containers.Remove("$prefix-worker")
            Assert-Fails { Invoke-ScratchBackup } 'docker container failed*'
        } finally { Set-Item function:Invoke-Pg $pg }
    }

    Test-Case 'behind a full apply that changed nothing, up migrates before it touches the instance that serves' {
        Stop-Conversion 'the full apply, before its first change' $false
        $serving = Get-Running
        & $upSteps['the migrations']
        $applies = $fx.applies
        if (-not (Invoke-DemoAction 'up').Thrown) { throw 'the migrations did not stop the up' }
        Clear-UpFault
        # The stand-in does not replace a pod, which is what an apply of the storage would do here: none may run.
        Assert-Equal "$(Get-Running) $($fx.applies - $applies)" "$serving 0"
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal (Get-SlotSummary) "blue: blue $releaseA live verified"
    }

    Test-Case 'the status and the refusal name every release that was asked for' {
        Stop-Conversion 'the migrations' $true
        & $upSteps['the migrations']
        $null = Invoke-DemoAction 'up' $releaseB -Forced
        Clear-UpFault
        $said = (Invoke-DemoAction 'status').Said
        if (-not $said.Contains("$releaseB was asked for")) { throw "the status said: $said" }
        Reset-Acceptance
        $fx.interrupt = @{ Apply = $fx.applies + 2; After = 1 }
        $null = Invoke-DemoAction 'deploy' $releaseA
        Clear-UpFault
        & $upSteps['the migrations']
        $null = Invoke-DemoAction 'deploy' $releaseB -Forced
        Clear-UpFault
        Assert-Unchanged 'a third release' 'deploy' $releaseC "parts of $releaseA or $releaseB may run"
    }

    Test-Case 'up brings back the storage that a stopped full apply took away' {
        foreach ($gone in @('garage', 'caddy'), @('postgres', 'garage', 'caddy')) {
            Stop-Conversion 'the full apply, between two changes' $true
            foreach ($name in $gone) { $fx.containers.Remove("$prefix-$name") }
            Assert-Done (Invoke-DemoAction 'up') "up without $gone"
            Assert-Equal (Get-SlotSummary) "blue: blue $releaseA live verified"
            foreach ($name in $gone) { Assert-Equal "$name $($fx.containers["$prefix-$name"].Status)" "$name running" }
        }
    }

    Test-Case 'an instance from before blue-green whose settings name no release is converted, not deployed for the first time' {
        New-InstanceBeforeSlots
        $settings = Get-Settings; $settings.Remove('release'); $settings.Remove('images'); Write-PrivateJson $settingsFile $settings
        & $upSteps['the migrations']
        if (-not (Invoke-DemoAction 'up' $releaseA).Thrown) { throw 'The fixture did not stop the up.' }
        Clear-UpFault
        Assert-Equal (Get-SlotState).operation.action 'conversion'
        Assert-Done (Invoke-DemoAction 'up') 'up'
        Assert-Equal (Get-SlotSummary) "blue: blue $releaseA live verified"
    }
} finally { Complete-Acceptance }
Complete-TestRun
