#Requires -Version 7.4
# Acceptance: the dynamic range of an instance network (infra/scripts/demo/network.ps1). A new instance is created
# with it; an instance from before it, whose settings do not name it, keeps planning "no changes" and no action
# replaces its network, also not when the setting is switched by hand. demo.ps1's real actions run against
# stand-ins for the engine and Terraform (acceptance-fixture.ps1), whose Terraform plans a replacement for a
# network whose range changes, as the provider does.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-network.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

function Set-RangeSetting($Value) {
    $settings = Get-Settings
    if ($null -eq $Value) { $settings.Remove('dynamic_range') } else { $settings['dynamic_range'] = $Value }
    Write-PrivateJson $settingsFile $settings
}
# An instance deployed before the range existed: neither its settings nor its network know it.
function New-OldInstance {
    Reset-Acceptance
    Set-RangeSetting $null
    Assert-Done (Invoke-DemoAction 'deploy' $releaseA) 'fixture: the first deployment'
    if ($fx.networkRange) { throw 'fixture: the old network has a range.' }
    $fx.log.Clear(); $fx.effects.Clear()
}
function Assert-NoChanges([string] $What) {
    $run = Invoke-DemoAction 'plan'
    Assert-Done $run "$($What): plan"
    if ($run.Said -notmatch 'Plan summary: no changes') { throw "$($What): the plan is not empty: $($run.Said)" }
}

try {
    Test-Case 'a new instance is deployed on a network with the range, and the next plan is empty' {
        New-DeployedInstance
        Assert-Equal "$((Get-Settings).dynamic_range) $($fx.networkRange)" 'True True'
        Assert-NoChanges 'new instance'
    }

    Test-Case 'an instance from before the range plans no change, and no action gives it the range' {
        New-OldInstance
        Assert-NoChanges 'old instance'
        foreach ($action in 'init', 'up', 'stop', 'start', 'status') { Assert-Done (Invoke-DemoAction $action) $action }
        Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'deploy'
        $touched = @($fx.effects | Where-Object { $_ -like "* $prefix-network" })
        if ($touched.Count -or $fx.networkRange -or (Get-Settings).Contains('dynamic_range')) { throw "The network or its setting changed: $($touched -join '; ')" }
        Assert-NoChanges 'old instance after every action'
    }

    Test-Case 'a setting switched by hand is refused before anything is applied' {
        New-OldInstance
        Set-RangeSetting $true
        $engine = Get-EngineSnapshot
        foreach ($action in 'plan', 'up') {
            $run = Invoke-DemoAction $action
            if ($run.Thrown -notlike '*would replace module.network.docker_network.*never removed*') { throw "$action was not refused: $($run.Thrown)" }
        }
        foreach ($action in 'status', 'init') {
            $said = (Invoke-DemoAction $action).Said
            if ($said -notlike "*without a reserved range*but the settings ask for one with*task demo:network-migrate -- -Instance $Instance moves*" -or $said -match 'get theirs from') { throw "$action names a range the network does not have: $said" }
        }
        if ((Get-EngineSnapshot) -cne $engine -or $fx.networkRange) { throw 'The engine changed.' }
        Set-RangeSetting $null
        if ((Invoke-DemoAction 'status').Said -notlike '*, without a reserved range for containers without a fixed address*') { throw 'The status does not name the layout.' }
        foreach ($to in $true, $false) {
            Write-PrivateJson (Get-MigrationFile) @{ to = $to }
            $next = "did not finish. Next: task demo:network-migrate -- -Instance $Instance$(if (-not $to) { ' -Off' })"
            if (@((Invoke-DemoAction 'status').Said -split "`r?`n| {2,}" | Where-Object { $_.TrimEnd().EndsWith($next) }).Count -ne 1) { throw "The status does not name: $next" }
        }
        foreach ($text in '', 'null', '{}', '{') {
            [IO.File]::WriteAllText((Get-MigrationFile), $text)
            $run = Invoke-DemoAction 'network-migrate'
            if ($run.Thrown -notlike '*cannot be read*Nothing was changed.*pre-network-migration*demo-runbook#network-migration*') { throw "The migration does not say how to go on from '$text': $($run.Thrown) $($run.Said)" }
        }
        if ((Invoke-DemoAction 'status').Said -notlike '*did not finish. Next: the record * cannot be read*') { throw 'The status does not name a record that cannot be read.' }
    }

    # The network stays where a migration fails before it is replaced; the engine then goes on from the last address it
    # gave, and PostgreSQL, created before Caddy, can get Caddy's.
    Test-Case 'a failed migration brings the instance back also where PostgreSQL was given the fixed address of Caddy' {
        $address = (Get-Settings).subnet -replace '\.\d+/24$', '.10'
        foreach ($restarts in $true, $false) {
            New-OldInstance
            $fx.given = @{ "$prefix-postgres" = $address }
            $fx.interrupt = @{ Apply = $fx.applies + 1; After = 7 }
            if (-not $restarts) { Set-FakeFault "* restart $prefix-postgres" 'the engine refuses' }
            $ConfirmNetworkReplacement = $true
            $run = Invoke-DemoAction 'network-migrate'
            $created = @($fx.effects | Where-Object { $_ -match '(create|replace) .*-postgres$' }).Count
            $down = @((Get-ContainerNames).Values | Where-Object { -not $fx.containers.Contains($_) -or $fx.containers[$_].Status -ne 'running' })
            $expected = if ($restarts) { '*is back on a network without a dynamic range*' } else { '*failed as well: *Its volumes were not touched*continues from what is there*' }
            if ($run.Thrown -notlike $expected -or ("restart $prefix-postgres" -cin $fx.effects) -ne $restarts -or -not $created -or [bool] $down.Count -eq $restarts) { throw "restarts: $restarts, PostgreSQL created $created times, down: $($down -join ', '): $($run.Thrown) $($run.Said)" }
        }
    }

    # Cut off behind the smoke test: the instance is in order on the new network, and only the record is left.
    Test-Case 'closing the record of an interrupted migration refuses unexplained data and names a stack that came late' {
        New-OldInstance
        $ConfirmNetworkReplacement = $true
        $complete = ${function:Complete-MigrationRecord}
        function Complete-MigrationRecord { throw 'killed here' }
        $restore = ${function:Restore-InstanceNetwork}
        function Restore-InstanceNetwork { throw 'killed here' }
        if ((Invoke-DemoAction 'network-migrate').Thrown -notlike '*killed here*') { throw 'fixture: the migration was not cut off.' }
        ${function:Complete-MigrationRecord}, ${function:Restore-InstanceNetwork} = $complete, $restore
        $cluster, $fx.cluster = $fx.cluster, 'another'
        # In either direction: the other one would begin a new migration, with the wrong data as its reference.
        foreach ($Off in $false, $true) {
            $run = Invoke-DemoAction 'network-migrate'
            if ($run.Thrown -notlike '*no PostgreSQL upgrade since then explains it*record stays*' -or -not (Test-Path -LiteralPath (Get-MigrationFile))) { throw "unexplained data, -Off $($Off): $($run.Thrown) $($run.Said)" }
        }
        # Explained by an upgrade, but not in order now: refused before anything is stopped. In order again, it is closed.
        $history = Get-Content -LiteralPath $historyFile -Raw
        Add-DemoHistory (Get-Settings).images.backend 'postgres-upgrade' $null
        $fx.containers["$prefix-worker"].Status = 'exited'; $fx.effects.Clear()
        $run = Invoke-DemoAction 'network-migrate'
        if ($run.Thrown -notlike '*upgrade or its rollback since then*Nothing was changed.*demo:start*' -or $fx.effects.Count -or -not (Test-Path -LiteralPath (Get-MigrationFile))) { throw "an upgraded instance at rest: $($run.Thrown) $($fx.effects -join '; ')" }
        $fx.containers["$prefix-worker"].Status = 'running'
        [IO.File]::WriteAllText($historyFile, $history)
        $Off, $fx.cluster = $false, $cluster
        Add-FakeContainer 'other-stack-alloy' 'alloy'
        $fx.containers['other-stack-alloy'].Labels = @{ 'io.vietstar-one.instance' = 'other-stack' }
        $run = Invoke-DemoAction 'network-migrate'
        $entry = @(Get-DemoHistory)[-1]
        if ($run.Thrown -or $run.Said -notlike '*ATTENTION: other-stack-alloy is attached*' -or "$($entry.status) $($entry['cut_off'])" -cne 'succeeded ' -or (Test-Path -LiteralPath (Get-MigrationFile))) { throw "a late stack: $($run.Thrown) $($run.Said) $($entry | ConvertTo-Json -Compress)" }
    }

    Test-Case 'demo:status names the direction that was chosen last' {
        New-OldInstance
        $ConfirmNetworkReplacement = $true
        $restore = ${function:Restore-InstanceNetwork}
        function Restore-InstanceNetwork { throw 'killed here' }
        foreach ($Off in $false, $true) {
            $fx.interrupt = @{ Apply = $fx.applies + 1; After = 5 }
            if ((Invoke-DemoAction 'network-migrate').Thrown -notlike '*killed here*') { throw 'fixture: the migration was not cut off.' }
            if (((Invoke-DemoAction 'status').Said -match "network-migrate -- -Instance $Instance -Off") -ne $Off) { throw "-Off $($Off): demo:status names the other direction." }
        }
        ${function:Restore-InstanceNetwork} = $restore
    }
} finally { Complete-Acceptance }
Complete-TestRun
