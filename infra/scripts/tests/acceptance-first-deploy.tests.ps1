#Requires -Version 7.4
# Acceptance: the first deployment of an instance and what an interruption
# leaves for the next run, as vietstar-docs:demo-runbook describes them (First
# deployment; Retrying an interrupted first deployment):
#   - the first deploy provisions storage, migrates before the server starts,
#     starts slot blue and records the release and one history entry;
#   - stopped before the release was recorded, the same deploy run again
#     finishes it on what is there: nothing is removed or created twice, and
#     the credentials stay;
#   - stopped there with Caddy created, and then at rest (a reboot), task demo:start
#     starts what exists and says what is missing, and the same deploy finishes it;
#   - stopped after the release was recorded, task demo:up repeats the checks,
#     and a deploy is from then on a blue-green one into slot green;
#   - settings that lost their release on an instance that deployed before are
#     refused, and nothing changes.
# demo.ps1's own init, deploy and up run, with every function they call from
# demo.ps1 and demo/*.ps1 as the script loads them; only the engine, Terraform,
# garage.ps1, the smoke test's requests and the clock are stand-ins
# (acceptance-fixture.ps1). A function that is missing fails the test.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-first-deploy.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

$images = Get-ImageTags $releaseA
function Get-SecretsHash { (Get-FileHash -LiteralPath $secretsFile -Algorithm SHA256).Hash }
function Get-HistorySummary { @(Get-DemoHistory | ForEach-Object { "$($_['action']) $($_['release']) $($_['slot']) $($_['status'])" }) -join '|' }
function Get-Recorded { $settings = Get-Settings; "$($settings['release'])|$(if ($settings['images']) { $settings['images']['backend'] })" }
$whole = @('postgres', 'app', 'garage', 'keycloak', 'worker', 'caddy', 'server-blue', 'web-blue' | ForEach-Object { "$prefix-$_" } | Sort-Object) -join ','
function Get-Running { @($fx.containers.Values | Where-Object { $_.Status -eq 'running' } | ForEach-Object { $_.Name } | Sort-Object) -join ',' }
# The instance as a completed first deployment leaves it.
function Assert-FirstDeployment([string] $Case) {
    Assert-Equal "$Case -> $(Get-SlotSummary) | $(Get-Recorded) | $(Get-CaddyView) | $(Get-HistorySummary)" "$Case -> blue: blue $releaseA live verified | $releaseA|$($images.backend) | blue/blue | deploy $releaseA blue succeeded"
    Assert-Equal "$Case -> $(Get-Running)" "$Case -> $whole"
}

# Where a first deployment can stop before its release is recorded: what fails, and what the operator corrects.
$interruptions = [ordered] @{
    'an image of the release is not on the host' = @{ Arrange = { $fx.missingImages.Add($images.web) }; Repair = { $fx.missingImages.Clear() } }
    'the storage plan fails' = @{ Arrange = { Set-FakeFault 'terraform plan storage' 'could not acquire the state lock' } }
    'the storage apply fails before it creates anything' = @{ Arrange = { $fx.interrupt = @{ Apply = 1; After = 0 } } }
    'the storage apply stops after the network and the volumes' = @{ Arrange = { $fx.interrupt = @{ Apply = 1; After = 3 } } }
    'the storage apply stops after PostgreSQL' = @{ Arrange = { $fx.interrupt = @{ Apply = 1; After = 4 } } }
    'Garage cannot be initialized' = @{ Arrange = { Set-FakeFault 'garage init *' 'garage: layout not applied' } }
    'the migrations fail' = @{ Arrange = { Set-FakeFault 'engine run *vietstar-admin migrate' 'migration 0007 failed' } }
    'the full plan fails' = @{ Arrange = { Set-FakeFault 'terraform plan' 'provider produced an invalid plan' } }
    'the full apply fails before it creates anything' = @{ Arrange = { $fx.interrupt = @{ Apply = 2; After = 0 } } }
    'the full apply stops after Keycloak and the worker' = @{ Arrange = { $fx.interrupt = @{ Apply = 2; After = 2 } } }
    'the full apply stops after the edge, before the slot' = @{ Arrange = { $fx.interrupt = @{ Apply = 2; After = 3 } } }
    'the full apply stops with Caddy created and never started' = @{ Arrange = { $fx.interrupt = @{ Apply = 2; After = 3 } }; Repair = { $fx.containers["$prefix-caddy"].Status = 'created' } }
    'the full apply stops with the slot half created' = @{ Arrange = { $fx.interrupt = @{ Apply = 2; After = 4 } } }
}

try {
    Test-Case 'B2 the first deploy provisions storage, migrates before the server starts, starts slot blue and records the release' {
        Reset-Acceptance
        $secrets = Get-SecretsHash
        Assert-Equal "$(Get-Recorded) $(Test-Path -LiteralPath $slotStateFile) $($fx.containers.Count)" '| False 0'
        Assert-Done (Invoke-DemoAction 'deploy' $releaseA) 'the first deploy'
        Assert-FirstDeployment 'first deploy'
        $order = @('create {0}-postgres-data', 'create {0}-postgres', 'create {0}-garage', "migrate $($images.backend)", 'create {0}-server-blue' | ForEach-Object { $fx.effects.IndexOf(($_ -f $prefix)) })
        if ($order -contains -1 -or (($order | Sort-Object) -join ',') -cne ($order -join ',')) { throw "Storage, then the migrations, then the server: $($fx.effects -join '; ')" }
        Assert-Equal "$(@(Get-Removals).Count) $(Get-SecretsHash)" "0 $secrets"
        if (-not ($fx.log -contains 'smoke full blue live')) { throw 'The first deploy ended without its smoke test.' }
        # Every object is the instance's own: nothing outside its prefix.
        $foreign = @(@($fx.containers.Keys) + @($fx.volumes) + @($fx.networks) | Where-Object { -not $_.StartsWith("$prefix-") })
        if ($foreign.Count) { throw "Objects outside the instance: $($foreign -join ', ')" }
    }

    Test-Case 'B2 a first deploy interrupted before its release is recorded is finished by the same deploy, run again' {
        foreach ($case in $interruptions.Keys) {
            Reset-Acceptance
            $secrets, $runtimeRecord = (Get-SecretsHash), (Get-FileHash -LiteralPath (Get-DemoRuntimeFile)).Hash
            & $interruptions[$case].Arrange
            $run = Invoke-DemoAction 'deploy' $releaseA
            if (-not $run.Thrown) { throw "$($case): the fixture did not interrupt the deploy." }
            # Nothing says the release is deployed before the deployment finished.
            Assert-Equal "$case -> $(Get-Recorded) [$(Get-HistorySummary)]" "$case -> | []"
            $fx.faults.Clear(); $fx.interrupt = $null
            if ($interruptions[$case]['Repair']) { & $interruptions[$case].Repair }
            $created = @($fx.effects | Where-Object { $_ -like 'create *' })
            $fx.effects.Clear()
            $run = Invoke-DemoAction 'deploy' $releaseA
            if ($run.Thrown) { throw "$($case): the repeated deploy failed: $($run.Thrown)" }
            Assert-FirstDeployment $case
            # The retry keeps what the first attempt created, the credentials and the runtime.
            $again = @($fx.effects | Where-Object { $_ -in $created })
            if ($again.Count -or @(Get-Removals).Count) { throw "$($case): the retry created again or removed: $(@($again + @(Get-Removals)) -join '; ')" }
            Assert-Equal "$case -> $(Get-SecretsHash) $((Get-FileHash -LiteralPath (Get-DemoRuntimeFile)).Hash)" "$case -> $secrets $runtimeRecord"
        }
    }

    # Issue #151. A first deployment that stopped in its full apply, whose containers then came to rest: a reboot, a
    # power loss, the end of the session of a rootless engine.
    function New-RestingFirstDeployment([int] $After) {
        Reset-Acceptance
        $fx.interrupt = @{ Apply = 2; After = $After }
        if (-not (Invoke-DemoAction 'deploy' $releaseA).Thrown) { throw 'The fixture did not interrupt the deploy.' }
        $fx.interrupt = $null
        foreach ($container in $fx.containers.Values) { $container.Status = 'exited' }
        $fx.log.Clear(); $fx.effects.Clear()
    }
    function Get-RoutingFiles { @('live', 'preview' | ForEach-Object { "$(Get-Content -LiteralPath (Join-Path (Get-EdgeDirectory) $_) -Raw)".Trim() }) -join '/' }
    function Get-Objects { (@($fx.containers.Values | ForEach-Object { "$($_.Name) $($_.Id)" }) + @($fx.volumes) + @($fx.networks) | Sort-Object) -join ',' }

    Test-Case 'B2 a first deploy interrupted after Caddy was created, and at rest since, is started as far as it exists and finished by the same deploy' {
        # What the full apply had created: the containers at rest, in start order, and what start says is missing.
        $created = [ordered] @{
            '3' = @('app caddy postgres garage keycloak worker', 'server-blue, {0}-web-blue')
            '4' = @('app caddy postgres garage keycloak server-blue worker', 'web-blue')
        }
        foreach ($after in $created.Keys) {
            New-RestingFirstDeployment ([int] $after)
            $refused = Invoke-DemoAction 'deploy' $releaseA
            if ($refused.Thrown -notmatch 'does not run \(exited\)' -or $refused.Thrown -notmatch 'demo:start') { throw "Expected the deploy to ask for a start, got: $($refused.Thrown)" }
            $objects, $files, $routing = (Get-Objects), (Get-FileSnapshot), (Get-RoutingFiles)
            # The second start finds the instance as the first one left it.
            foreach ($turn in 1, 2) {
                $fx.log.Clear(); $fx.effects.Clear()
                $run = Invoke-DemoAction 'start'
                Assert-Done $run "start $turn after $after changes"
                Assert-Equal ($fx.effects -join ',') (@($created[$after][0] -split ' ' | ForEach-Object { "start $prefix-$_" }) -join ',')
                Assert-Equal "$(Get-Objects) $(Get-FileSnapshot) $(Get-RoutingFiles)" "$objects $files $routing"
                if (-not $run.Said.Contains("Without a container: $prefix-$($created[$after][1] -f $prefix). ") -or -not $run.Said.EndsWith("task demo:deploy -- -Instance $Instance -Image $releaseA") -or $run.Said -match 'is running') { throw "The start does not say what is missing and what to run next: $($run.Said)" }
            }
            $fx.effects.Clear()
            Assert-Done (Invoke-DemoAction 'deploy' $releaseA) "the deploy after the start, $after"
            Assert-FirstDeployment "after $after"
            Assert-Equal "$(@($fx.effects | Where-Object { $_ -like 'create *' }) -join ',') $(@(Get-Removals).Count)" "$(@("$prefix-$($created[$after][1] -f $prefix)" -split ', ' | ForEach-Object { "create $_" }) -join ',') 0"
            if (-not ($fx.log -contains 'smoke passed full blue')) { throw 'The repeated deploy ended without a smoke test that passed.' }
            $plan = Invoke-DemoAction 'plan'
            if ($plan.Thrown -or $plan.Said -notmatch 'no changes') { throw "The plan after it: $($plan.Thrown) $($plan.Said)" }
            $started = Invoke-DemoAction 'start'
            Assert-Equal "$($started.Thrown)$($started.Said)" "Instance '$Instance' is running."
        }
    }

    Test-Case 'B2 an unfinished first deployment stops as far as it exists, and starts with its storage alone' {
        New-RestingFirstDeployment 0
        $run = Invoke-DemoAction 'start'
        Assert-Done $run 'start'
        Assert-Equal ($fx.effects -join ',') (@('app', 'postgres', 'garage' | ForEach-Object { "start $prefix-$_" }) -join ',')
        $fx.effects.Clear()
        Assert-Done (Invoke-DemoAction 'stop') 'stop'
        Assert-Equal ($fx.effects -join ',') (@('garage', 'postgres', 'app' | ForEach-Object { "stop $prefix-$_" }) -join ',')
        Assert-Done (Invoke-DemoAction 'start') 'start after the stop'
        Assert-Done (Invoke-DemoAction 'deploy' $releaseA) 'the deploy after the start'
        Assert-FirstDeployment 'storage alone'
    }

    Test-Case 'B2 a missing container still fails the start of an instance that shows any sign of an earlier deployment' {
        $signs = [ordered] @{
            'a recorded release' = { $settings = Get-Settings; $settings['release'] = $releaseB; Write-PrivateJson $settingsFile $settings }
            'recorded images' = { $settings = Get-Settings; $settings['images'] = Get-ImageTags $releaseB; Write-PrivateJson $settingsFile $settings }
            'a history entry' = { Add-DemoHistory (Get-ImageTags $releaseB).backend 'deploy' $null @{ release = $releaseB; slot = 'blue'; status = 'succeeded' } }
            'a second slot' = { Add-Slot 'green' $releaseB }
            'a history that holds only a line that was cut' = { [IO.File]::WriteAllText($historyFile, '{"at":"2026-12-20T00:00:00Z","action":"deploy","release":"release-b","sta') }
        }
        foreach ($sign in $signs.Keys) {
            New-RestingFirstDeployment 3
            & $signs[$sign]
            $objects, $files, $routing = (Get-Objects), (Get-FileSnapshot), (Get-RoutingFiles)
            $fx.effects.Clear()
            $run = Invoke-DemoAction 'start'
            if ($run.Thrown -notmatch 'container failed' -or $fx.log[-1] -notlike "engine container inspect * $prefix-server-blue") { throw "$($sign): expected the start to fail on the missing container, got: '$($run.Thrown)' $($run.Said)" }
            Assert-Equal "$sign $(Get-Objects) $(Get-FileSnapshot) $(Get-RoutingFiles) [$($fx.effects -join ',')]" "$sign $objects $files $routing []"
        }
    }

    Test-Case 'B2 an unfinished first deployment whose renderer has no server is started without waiting for the renderer' {
        New-RestingFirstDeployment 4
        # Terraform creates both at once, so either can be the one that is missing.
        $fx.tfState.Remove('module.backend.docker_container.server["blue"]')
        $fx.containers.Remove("$prefix-server-blue")
        Add-FakeContainer "$prefix-web-blue" $images.web 'exited'
        $fx.tfState['module.web.docker_container.web["blue"]'] = "$prefix-web-blue"
        $run = Invoke-DemoAction 'start'
        Assert-Done $run 'start'
        if (-not $run.Said.Contains("Without a container: $prefix-server-blue. ")) { throw "The start said: $($run.Said)" }
        Assert-Equal "$($fx.containers["$prefix-web-blue"].Status) $($fx.log -contains 'sleep')" 'running False'
        Assert-Done (Invoke-DemoAction 'deploy' $releaseA) 'the deploy after the start'
        Assert-FirstDeployment 'the renderer first'
    }

    Test-Case 'B2 a store that never becomes healthy does not stop the start of an unfinished first deployment, and stops every other one' {
        foreach ($store in 'postgres', 'garage') {
            New-RestingFirstDeployment 3
            $fx.sick = @("$prefix-$store")
            $run = Invoke-DemoAction 'start'
            Assert-Done $run "start without $store"
            Assert-Equal "$store $($fx.effects -join ',')" "$store $(@('app', 'caddy', 'postgres', 'garage', 'keycloak', 'worker' | ForEach-Object { "start $prefix-$_" }) -join ',')"
            if (-not $run.Said.Contains("$prefix-$store is not healthy. ") -or -not $run.Said.EndsWith("task demo:deploy -- -Instance $Instance -Image $releaseA")) { throw "The start said: $($run.Said)" }
            $fx.sick = @(); $fx.log.Clear()
            Assert-Done (Invoke-DemoAction 'deploy' $releaseA) "the deploy once $store is healthy"
            Assert-FirstDeployment "$store healthy again"
            # The same instance, deployed: what uses the store is not started.
            foreach ($container in $fx.containers.Values) { $container.Status = 'exited' }
            $fx.sick = @("$prefix-$store"); $fx.log.Clear(); $fx.effects.Clear()
            $run = Invoke-DemoAction 'start'
            $fx.sick = @()
            if (-not $run.Thrown) { throw "The start of a deployed instance went on without $($store): $($run.Said)" }
            Assert-Equal "$store $($fx.effects -join ',')" "$store $(@('app', 'caddy', 'postgres', 'garage' | ForEach-Object { "start $prefix-$_" }) -join ',')"
        }
    }

    Test-Case 'B2 an unhealthy PostgreSQL is named also where Garage was never created' {
        New-RestingFirstDeployment 3
        $null = $fx.containers.Remove("$prefix-garage")
        $fx.sick = @("$prefix-postgres")
        $run = Invoke-DemoAction 'start'
        $fx.sick = @()
        Assert-Done $run 'start without Garage'
        if (-not $run.Said.Contains("$prefix-postgres is not healthy. ") -or -not $run.Said.Contains("$prefix-garage")) { throw "The start said: $($run.Said)" }
    }

    Test-Case 'B2 an engine that does not answer while the health is read stops the start of an unfinished first deployment' {
        New-RestingFirstDeployment 3
        Set-FakeFault "engine container inspect *Health*$prefix-postgres" 'cannot connect to the engine'
        $run = Invoke-DemoAction 'start'
        if ($run.Thrown -notmatch 'cannot connect to the engine|container failed') { throw "The start went on: $($run.Thrown) $($run.Said)" }
        Assert-Equal ($fx.effects -join ',') (@('app', 'caddy', 'postgres', 'garage' | ForEach-Object { "start $prefix-$_" }) -join ',')
    }

    Test-Case 'B2 a history that holds only a line that was cut stops the deploy too: nothing is migrated without a backup' {
        # Caddy at rest, running, created and never started, and no pod at all. up is the explicit full apply where
        # Caddy runs or does not exist; at rest or never started it stops as the deploy does.
        foreach ($case in 'deploy exited', 'deploy running', 'deploy created', 'deploy gone', 'up exited', 'up created') {
            $task, $edge = -split $case
            New-RestingFirstDeployment 3
            [IO.File]::WriteAllText($historyFile, '{"at":"2026-12-20T00:00:00Z","action":"deploy","release":"release-b","sta')
            if ($edge -eq 'gone') { foreach ($name in 'app', 'caddy') { $fx.containers.Remove("$prefix-$name") } } else { $fx.containers["$prefix-caddy"].Status = $edge }
            $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
            $fx.log.Clear(); $fx.effects.Clear()
            $problems = @(Get-ChangeProblems (Invoke-DemoAction $task $releaseA) $files $engine)
            if ($problems.Count) { throw "$($case): $($problems -join ' | ')" }
        }
    }

    # A record from before the lifecycle (demo/lifecycle.ps1) cannot tell this instance from an unfinished first deployment.
    Test-Case 'B2 an instance applied only with up that lost its settings is not said to run, and is not sent to a deploy without the warning' {
        foreach ($gone in $false, $true) {
            Reset-Acceptance
            Assert-Done (Invoke-DemoAction 'up' $releaseA) 'up'
            Assert-Equal (Get-HistorySummary) ''
            $settings = Get-Settings; $settings.Remove('release'); $settings.Remove('images'); Write-PrivateJson $settingsFile $settings
            $state = Get-SlotState; $state.Remove('operation'); Save-SlotState $state
            foreach ($container in $fx.containers.Values) { $container.Status = 'exited' }
            if ($gone) { $fx.containers.Remove("$prefix-worker") }
            $objects = Get-Objects
            $run = Invoke-DemoAction 'start'
            Assert-Done $run 'start'
            Assert-Equal (Get-Objects) $objects
            $at = @('no deployment history and no release in its settings', 'do not deploy, which migrates without a backup', "restore $settingsFile", 'Otherwise repeat the first deployment' | ForEach-Object { $run.Said.IndexOf($_) })
            if ($at -contains -1 -or (($at | Sort-Object) -join ',') -cne ($at -join ',') -or $run.Said -match 'is running') { throw "The start does not warn of lost settings before it names the deploy: $($run.Said)" }
            if ($gone -ne $run.Said.Contains("Without a container: $prefix-worker. ")) { throw "The start said: $($run.Said)" }
        }
    }

    Test-Case 'B2 the record of an up that completed keeps an instance with lost settings from being taken for an unfinished first deployment' {
        Reset-Acceptance
        Assert-Done (Invoke-DemoAction 'up' $releaseA) 'up'
        $settings = Get-Settings; $settings.Remove('release'); $settings.Remove('images'); Write-PrivateJson $settingsFile $settings
        foreach ($container in $fx.containers.Values) { $container.Status = 'exited' }
        Assert-Equal "$((Invoke-DemoAction 'start').Said)" "Instance '$Instance' is running."
        $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
        foreach ($release in $releaseA, $releaseB) {
            $fx.log.Clear(); $fx.effects.Clear()
            $run = Invoke-DemoAction 'deploy' $release
            $problems = @(Get-ChangeProblems $run $files $engine)
            if ($problems.Count -or $run.Thrown -notmatch 'Restore its settings file') { throw "deploy $($release): $($problems -join ' | ') $($run.Thrown)" }
        }
        # An up that fails there is not a first deployment either.
        Set-FakeFault 'smoke full*'
        if (-not (Invoke-DemoAction 'up').Thrown) { throw 'The fixture did not fail the up.' }
        Assert-Equal (Get-SlotState).operation.action 'up'
        $fx.containers.Remove("$prefix-worker")
        if ((Invoke-DemoAction 'start').Thrown -notmatch 'container failed') { throw 'The start went on without the worker.' }
    }

    Test-Case 'B2 an object the interrupted run created outside the Terraform state is not adopted: the deploy stops and names it' {
        Reset-Acceptance
        Add-FakeContainer "$prefix-postgres" 'postgres'
        $run = Invoke-DemoAction 'deploy' $releaseA
        if ($run.Thrown -notmatch [regex]::Escape("$prefix-postgres") -or $run.Thrown -notmatch 'already exists') { throw "Expected the deploy to stop on $prefix-postgres, got: $($run.Thrown)" }
        Assert-Equal "$(Get-Recorded) $(@($fx.effects | Where-Object { $_ -match '^(create|remove|replace) ' }).Count)" '| 0'
    }

    Test-Case 'B2 a first deploy that failed after its release was recorded is checked again with up, and deploys are blue-green from then on' {
        $late = [ordered] @{
            'the smoke test fails' = { Set-FakeFault 'smoke full *' 'Server ready (database reachable)' }
            'Caddy does not show the routing yet' = { Set-FakeFault "engine exec $prefix-caddy *" 'Error: container state improper' }
        }
        foreach ($case in $late.Keys) {
            Reset-Acceptance
            & $late[$case]
            $run = Invoke-DemoAction 'deploy' $releaseA
            if (-not $run.Thrown) { throw "$($case): the fixture did not fail the deploy." }
            Assert-Equal "$case -> $(Get-Recorded) [$(Get-HistorySummary)] $(Get-Running)" "$case -> $releaseA|$($images.backend) [] $whole"
            $blue = Get-SlotIds 'blue'
            $fx.effects.Clear(); $fx.log.Clear()
            Assert-Done (Invoke-DemoAction 'up') "$($case): up"
            Assert-Equal "$case -> $(Get-SlotIds 'blue') $(Get-SlotSummary) $(Get-CaddyView) $($fx.log -contains 'smoke full blue live') $(@(Get-Removals).Count)" "$case -> $blue blue: blue $releaseA live verified blue/blue True 0"
            # The next release goes into slot green, and slot blue is the same containers, kept as the standby.
            Assert-Done (Invoke-DemoAction 'deploy' $releaseB) "$($case): the next deploy"
            Assert-Equal "$case -> $(Get-SlotIds 'blue') $(Get-SlotSummary) $(Get-CaddyView)" "$case -> $blue green: blue $releaseA standby verified, green $releaseB live verified green/blue"
        }
    }

    Test-Case 'B2 a deploy to an instance that is deployed never runs the first deployment again' {
        New-DeployedInstance
        $blue = Get-SlotIds 'blue'
        Assert-Done (Invoke-DemoAction 'deploy' $releaseB) 'the second deploy'
        Assert-Equal "$(Get-SlotIds 'blue') $(Get-SlotSummary)" "$blue green: blue $releaseA standby verified, green $releaseB live verified"
        $shared = @($fx.effects | Where-Object { $_ -match "^(create|remove|replace) $([regex]::Escape($prefix))-(postgres|garage|app|caddy|keycloak|network|postgres-data|garage-data)$" })
        if ($shared.Count -or 'terraform plan storage' -in $fx.log) { throw "A deploy to a running instance touched shared objects: $($shared -join '; ')" }
    }

    Test-Case 'B2 settings that lost their release on an instance that deployed before are refused, and nothing changes' {
        $variants = [ordered] @{
            'one slot and a history' = { }
            'two slots and no history' = { Add-Slot 'green' $releaseB; Remove-Item -LiteralPath $historyFile }
        }
        foreach ($case in $variants.Keys) {
            New-DeployedInstance
            & $variants[$case]
            $settings = Get-Settings; $settings.Remove('images'); $settings.Remove('release'); Write-PrivateJson $settingsFile $settings
            $files, $engine = (Get-FileSnapshot), (Get-EngineSnapshot)
            $fx.log.Clear(); $fx.effects.Clear()
            $run = Invoke-DemoAction 'deploy' $releaseC
            $problems = @(
                if (-not $run.Thrown) { 'the deploy went on' }
                if ((Get-FileSnapshot) -cne $files) { 'files of the instance changed' }
                if ((Get-EngineSnapshot) -cne $engine -or (Get-Changes)) { "the engine changed: $((Get-Changes) -join '; ')" }
                if ($fx.log | Where-Object { $_ -match '^terraform (plan|apply)|^engine run' }) { 'it planned, applied or migrated' }
                if ($run.Thrown -and ($run.Thrown -notmatch '(?i)release' -or $run.Thrown -notmatch $saysUnchanged)) { "the error does not say that the release is missing and that nothing was changed: $($run.Thrown)" }
            )
            if ($problems.Count) { throw "$($case): $($problems -join ' | ')" }
        }
    }

    # What runs above is the path each scenario takes. This covers the branches they do not take: every
    # operator-script function that init, up and deploy can reach must exist once demo.ps1 has loaded its files.
    Test-Case 'B2 every function that init, up and deploy can reach is defined when demo.ps1 has loaded its files' {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $missing = [Collections.Generic.List[string]]::new()
        $queue = [Collections.Generic.Queue[string]]::new()
        foreach ($name in 'Invoke-Init', 'Invoke-Up', 'Invoke-Deploy') { $queue.Enqueue($name) }
        # Cmdlets that exist on Windows only, called behind $IsWindows.
        $platform = @('Get-Acl', 'Set-Acl')
        while ($queue.Count) {
            $name = $queue.Dequeue()
            if (-not $seen.Add($name)) { continue }
            $command = Get-Command $name -ErrorAction Ignore
            if (-not $command) { if ($name -notin $platform) { $missing.Add($name) }; continue }
            if ($command.CommandType -ne 'Function') { continue }
            foreach ($call in $command.ScriptBlock.Ast.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true)) {
                $called = $call.GetCommandName()
                if ($called -match '^[A-Z][a-z]+-[A-Za-z]+$') { $queue.Enqueue($called) }
            }
        }
        if ($missing.Count) { throw "Called and not defined: $($missing -join ', ')" }
        if ($seen.Count -lt 40 -or -not $seen.Contains('Assert-PlanSafety') -or -not $seen.Contains('Publish-Slot')) { throw "The walk reached only $($seen.Count) functions: it no longer follows the calls." }
    }
} finally { Complete-Acceptance }
Complete-TestRun
