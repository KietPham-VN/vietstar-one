#Requires -Version 7.4
# Tests what stands between a saved record that cannot be trusted and an action that would act on it
# (infra/scripts/demo/switch.ps1, demo/slots.ps1, demo.ps1; vietstar-docs:demo-runbook, vietstar-docs:blue-green): task demo:up
# asks the engine about Caddy before it applies the saved slot state, and stops where the live slot is unknown; a
# slot state that is lost or damaged is never read as an instance from before blue-green; a deploy never creates
# the stack again on an instance that has deployed before; an instant rollback looks at the plan of its shared
# step and at the schema as the live slot knows it before traffic moves; a torn history line is skipped; and the
# status shows what Caddy serves. The fixture is demo-switch-fixture.ps1. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot 'demo-switch-fixture.ps1')
$demoScript = Join-Path $PSScriptRoot '../demo.ps1'

try {
    $null = New-Item -ItemType Directory -Path $scratch

    # --- task demo:up and the routing (R16) ---

    Test-Case 'task demo:up never applies a saved state over a live origin that Caddy serves from another slot' {
        Reset-Instance -Standby 'release-a'
        Assert-UpRouting
        Write-EdgeRouting 'blue' 'green'
        Assert-Fails { Assert-UpRouting } 'Caddy serves the live origin from slot blue, but the saved slot state names slot green (release-b) as live*'
        Assert-Equal "$(Get-Edge) | $((Get-SlotState).active) $('apply' -in $script:calls)" 'blue/green | blue False'
    }

    # The real Invoke-Up of demo.ps1, over the fixture: what it asks, writes and applies, in order.
    $upStandIns = {
        $ast = [Management.Automation.Language.Parser]::ParseFile($demoScript, [ref] $null, [ref] $null)
        . ([scriptblock]::Create($ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Invoke-Up' }, $true).Extent.Text))
        $ConfirmSlotConversion = $false
        function Get-Image([string] $Release) { $script:calls.Add("image $Release"); [ordered] @{ backend = "$Release-backend"; web = "$Release-web"; keycloak = 'kc' } }
        function Get-State { @{ containers = @{ value = @{ postgres = 'postgres'; garage = 'garage' } } } }
        function Initialize-Garage { $script:calls.Add('garage') }
        function Test-Admin($State, [string] $Reference) { $script:calls.Add("migrate $Reference"); $true }
        function Get-InstanceContainers { @{ garage = 'garage' } }
    }
    $upRan = 'image {0},apply,garage,migrate {0}-backend,apply,garage,smoke full '

    Test-Case 'task demo:up itself writes, applies and removes nothing where the live slot is unknown, and runs where Caddy agrees' {
        . $upStandIns
        Reset-Instance -Standby 'release-a'
        Write-EdgeRouting 'blue' 'green'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $script:calls.Clear()
        foreach ($unknown in { $script:fault = @{ caddy = $always } }, { $script:edge = 'restarting' }, { $script:edge = 'engine down' }) {
            & $unknown
            try { Assert-Fails { Invoke-Up '' } 'Which slot serves the live origin is unknown: *Nothing was changed*' } finally { $script:fault = @{}; $script:edge = 'running' }
            Assert-Equal "$(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) $($script:settings.release) [$($script:calls -join ',')]" "blue/green $before release-b []"
        }
        # Caddy serves the slot the state names: up applies that slot alone and routes both origins to it.
        Reset-Instance -Standby 'release-a'
        $script:calls.Clear()
        $null = Invoke-Up '' 6>&1
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($script:settings.release) | $($script:calls -join ',')" "green/green | green: green release-b live verified | release-b | $($upRan -f 'release-b')"
    }

    # NEW-a5-1: after a reconcile whose worker did not follow, the settings name the release before the live slot's.
    Test-Case 'task demo:up without -Image applies the release of the live slot, not the one the settings name' {
        . $upStandIns
        Reset-Instance -Standby 'release-a'
        $script:settings.release = 'release-a'; $script:settings.images = Get-Image 'release-a'
        $script:calls.Clear()
        $said = "$(Invoke-Up '' 3>&1 6>&1)"
        Assert-Like $said '*The settings name release-a as deployed, but live slot green runs release-b: task demo:up applies release-b*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($script:settings.release) | $($script:calls -join ',')" "green/green | green: green release-b live verified | release-b | $($upRan -f 'release-b')"
        # NEW-a5-2: up verifies nothing about the release it applies again, so what was known of it stays.
        Reset-Instance -Standby 'release-a'
        $state = Get-SlotState; $state.slots['green'].standing = 'operator-selected'; Save-SlotState $state
        $null = Invoke-Up '' 6>&1
        Assert-Equal (Get-Slots) 'green: green release-b live operator-selected'
    }

    Test-Case 'task demo:up -Image with another release than the live slot runs replaces it only with -Force' {
        . $upStandIns
        Reset-Instance -Standby 'release-a'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $script:calls.Clear()
        Assert-Fails { Invoke-Up 'release-d' } 'Live slot green runs release-b, and task demo:up -- -Image release-d would replace it in place with another release*Nothing was changed*task demo:deploy -- -Image release-d*-Force*owner decision*'
        Assert-Equal "$(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) $($script:settings.release) [$($script:calls -join ',')]" "green/blue $before release-b []"
        # The release of the live slot, named: nothing to refuse.
        $null = Invoke-Up 'release-b' 6>&1
        Assert-Equal (Get-Slots) 'green: green release-b live verified'
        Reset-Instance -Standby 'release-a'
        $script:calls.Clear()
        $Force = $true
        Assert-Like "$(Invoke-Up 'release-d' 3>&1 6>&1)" '*would replace it in place with another release*Doing so, because -Force was given.*'
        Assert-Equal "$(Get-Slots) | $($script:settings.release) | $($script:calls -join ',')" "green: green release-d live verified | release-d | $($upRan -f 'release-d')"
        # A first deployment that never recorded its release may be finished with another one: nothing was live.
        $Force = $false
        Reset-Instance
        $script:settings.release = $null; $script:settings.images = $null
        $null = Invoke-Up 'release-d' 6>&1
        Assert-Equal "$(Get-Slots) | $($script:settings.release)" 'green: green release-d live verified | release-d'
    }

    # R16: Caddy serves blue, the saved state names green, and what Caddy serves cannot be established.
    Test-Case 'task demo:up stops when a Caddy that may be serving cannot be asked which slot is live' {
        $unknown = [ordered] @{
            'an exec that fails' = { $script:fault = @{ caddy = $always } }
            'a live file that names no slot' = { [IO.File]::WriteAllText((Join-Path (Get-EdgeDirectory) 'live'), 'purple') }
            'a preview file that names no slot' = { [IO.File]::WriteAllText((Join-Path (Get-EdgeDirectory) 'preview'), '') }
            'an engine that does not answer' = { $script:edge = 'engine down' }
        }
        # States in which the engine does not say that Caddy is at rest; the last one is a state it did not name.
        foreach ($state in 'restarting', 'paused', 'removing', 'dead', 'stopping', '') { $unknown["a Caddy that is '$state'"] = $state }
        foreach ($case in $unknown.Keys) {
            Reset-Instance -Standby 'release-a'
            Write-EdgeRouting 'blue' 'green'
            $before = Get-Content -LiteralPath $slotStateFile -Raw
            if ($unknown[$case] -is [string]) { $script:edge = $unknown[$case] } else { & $unknown[$case] }
            try { Assert-Fails { Assert-UpRouting } 'Which slot serves the live origin is unknown: *saved slot state names slot green (release-b), which proves nothing about traffic*Nothing was changed*task demo:status*task demo:logs -- -Service caddy*' }
            catch { throw "$($case): $($_.Exception.Message)" }
            finally { $script:fault = @{} }
            Assert-Equal "$case $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "$case $before []"
        }
    }

    Test-Case 'task demo:up continues where the engine says that there is no Caddy, and before there is a slot state' {
        Reset-Instance -Standby 'release-a'
        $script:edge = 'absent'
        Assert-UpRouting
        # A routing file that names no slot is no evidence of another live slot: up writes it again.
        [IO.File]::WriteAllText((Join-Path (Get-EdgeDirectory) 'live'), 'purple')
        Assert-UpRouting
        Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
        Assert-UpRouting
        # A first deployment, or an instance from before blue-green: no saved state and no slot container.
        Reset-Instance
        Remove-Item -LiteralPath $slotStateFile
        $script:containers = @(); $script:edge = 'absent'
        Assert-UpRouting
        Assert-Equal "[$($script:calls -join ',')]" '[]'
    }

    Test-Case 'task demo:up goes on at a Caddy that an unfinished first deployment created and never started' {
        Reset-Instance
        $script:edge = 'created'
        $script:calls.Clear()
        Assert-UpRouting
        Assert-Equal "[$($script:calls -join ',')]" '[]'
    }

    # NEW-a5-3: Terraform plans no change for a container that exists and does not run, so up cannot route through it.
    Test-Case 'task demo:up stops before any change at a Caddy that exists and does not run, and names task demo:start' {
        foreach ($state in 'created', 'exited', 'stopped') {
            foreach ($routing in @('green', 'blue'), @('blue', 'green')) {
                Reset-Instance -Standby 'release-a'
                Write-EdgeRouting @routing
                $script:edge = $state
                $before = Get-Content -LiteralPath $slotStateFile -Raw
                foreach ($Force in $false, $true) {
                    Assert-Fails { Assert-UpRouting } "$prefix-caddy exists but does not run ($state)*Nothing was changed*Start the instance first (task demo:start), then repeat*"
                }
                Assert-Equal "$state $(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "$state $($routing -join '/') $before []"
            }
        }
        # The real Invoke-Up: nothing is asked for, written or applied.
        . $upStandIns
        Reset-Instance -Standby 'release-a'
        $script:edge = 'exited'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $script:calls.Clear()
        Assert-Fails { Invoke-Up '' } '*exists but does not run (exited)*task demo:start*'
        Assert-Equal "$(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "$before []"
    }

    Test-Case 'task demo:up stops where there is no Caddy and the routing file names another slot than the saved state, unless -Force' {
        Reset-Instance -Standby 'release-a'
        Write-EdgeRouting 'blue' 'green'
        $script:edge = 'absent'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        Assert-Fails { Assert-UpRouting } "$prefix-caddy does not exist and the routing file it reads names slot blue as live, but the saved slot state names slot green (release-b)*Nothing was changed*task demo:up -- -Force*owner decision*"
        $Force = $true
        Assert-Like "$(Assert-UpRouting 3>&1)" '*names slot blue as live*Applying the saved state for slot green in full, because -Force was given.'
        Assert-Equal "$(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "blue/green $before []"
    }

    Test-Case 'task demo:up applies the saved state over routing to a slot it does not hold only with -Force' {
        Reset-Instance
        Write-EdgeRouting 'blue' 'green'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        Assert-Fails { Assert-UpRouting } '*The state holds no release for slot blue*nothing was changed*task demo:up -- -Force applies the recorded release in full*'
        $Force = $true
        Assert-Like "$(Assert-UpRouting 3>&1)" 'Caddy serves the live origin from slot blue, for which the saved slot state holds no release: applying the saved state for slot green in full, because -Force was given.'
        Assert-Equal "$(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')$(Get-HistoryLines)]" "blue/green $before []"
        # -Force never skips the reconciliation of a slot the state holds: that changes no container.
        Reset-Instance -Standby 'release-a'
        Write-EdgeRouting 'blue' 'green'
        Assert-Fails { Assert-UpRouting } '*The saved state now follows the routing: slot blue (release-a, verified) is live*'
    }


    # NEW-a7-r3-2: the documented command for a release that changes a shared container carries -Force.
    Test-Case 'a -Force given for another release does not also apply the saved state over routing that disagrees with it' {
        Reset-Instance
        Write-EdgeRouting 'blue' 'green'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $Force = $true
        Assert-Fails { Assert-UpRouting 'release-d' } '*The state holds no release for slot blue*nothing was changed*The -Force given with -Image is for the other release only: settle this first, without -Image.'
        Reset-Instance -Standby 'release-a'
        Write-EdgeRouting 'blue' 'green'
        $script:edge = 'absent'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        Assert-Fails { Assert-UpRouting 'release-d' } '*names slot blue as live*Nothing was changed*settle this first, without -Image.'
        Assert-Equal "$(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "blue/green $before []"
    }

    # --- A slot state that is lost or damaged ---

    Test-Case 'a slot state that is lost or damaged is never read as an instance from before blue-green' {
        $actions = { Assert-UpRouting }, { $Image = 'release-d'; Invoke-Deploy }, { Invoke-Rollback }, { Invoke-SlotCleanup }
        Reset-Instance -Standby 'release-a'
        Remove-Item -LiteralPath $slotStateFile
        foreach ($action in $actions) {
            Assert-Fails $action "Instance 'verify' has slot containers (slot blue, green) but no slot state file*not an instance from before blue-green*Nothing was changed*Restore*"
        }
        foreach ($content in '', '{ "active": "green", "slots": { "gre', '{ "active": "green" }', '[]') {
            Reset-Instance -Standby 'release-a'
            [IO.File]::WriteAllText($slotStateFile, $content)
            foreach ($action in $actions) { Assert-Fails $action "The slot state file * holds no slot state (it is empty or damaged)*Nothing was changed*Restore*" }
            Assert-Equal "[$content] $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "[$content] $content []"
        }
        # Without slot containers it is an instance from before blue-green, which up converts.
        Reset-Instance
        Remove-Item -LiteralPath $slotStateFile
        $script:containers = @()
        Assert-UpRouting
        Assert-Fails { Invoke-Rollback } "Instance 'verify' predates blue-green slots*-ConfirmSlotConversion*"
        Assert-Equal "$(Test-Path -LiteralPath $slotStateFile) [$($script:calls -join ',')]" 'False []'
    }

    # --- A deploy that finds no pod ---

    Test-Case 'a deploy never creates the stack again on an instance that has deployed before, nor when the engine does not answer' {
        # As Invoke-Deploy reaches it through up (Assert-Fails has a parameter of the same name, so it is set inside).
        $asDeploy = { $Action = 'deploy'; Assert-UpRouting }
        Reset-Instance -Standby 'release-a'
        Assert-Fails $asDeploy "Instance 'verify' has deployed before (a second slot or a deployment history), but its pod $prefix-app does not exist*takes no backup*Nothing was changed*task demo:up*owner decision*"
        Reset-Instance
        $script:history.Add(@{ action = 'deploy'; release = 'release-b'; status = 'succeeded' })
        Assert-Fails $asDeploy "Instance 'verify' has deployed before*Nothing was changed*"
        # A first deployment that stopped before it finished has one slot and no history: up finishes it.
        Reset-Instance
        & $asDeploy
        Assert-Equal "[$($script:calls -join ',')]" '[]'
        # Whether the pod exists is the engine's own answer; no answer is not "not provisioned".
        $source = Get-Content -LiteralPath $demoScript -Raw
        if ($source -notmatch '(?m)^function Test-Provisioned \{ try \{ \(Get-ContainerState "\$prefix-app"\) -cne ''absent'' \}') { throw 'Test-Provisioned does not ask Get-ContainerState.' }
        $script:edge = 'engine down'
        Assert-Fails { Get-ContainerState "$prefix-app" } "The container engine did not say whether $prefix-app exists (exit 125; Cannot connect to the engine)."
        $script:edge = 'running'
        Assert-Equal "$(Get-ContainerState "$prefix-app") $(Get-ContainerState "$prefix-caddy")" 'running running'
    }

    # --- An instant rollback: what is checked before traffic moves ---

    Test-Case 'an instant rollback whose shared step the configuration would refuse stops before traffic moves' {
        Reset-Instance -Standby 'release-a'
        $script:drift = $true
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $run = Invoke-TestRollback
        Assert-Like $run.Thrown 'This step may change only its own slot, but the plan also changes module.caddy*'
        Assert-Equal "$(Get-Edge) | $(Get-Content -LiteralPath $slotStateFile -Raw) | $($run.Recovery) | $($script:worker) | $($script:calls -join ',')" "green/blue | $before |  | release-b-backend | plan"
        $script:drift = $false
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] blue: blue release-a live verified, green release-b standby verified'
    }

    Test-Case 'a rollback classifies the migrations by the release of the live slot, not by settings an interrupted switch left behind' {
        Reset-Instance -Standby 'release-a'
        # The switch to release-b was killed before it recorded the release: the settings still name release-a.
        $script:settings.release = 'release-a'; $script:settings.images = Get-Image 'release-a'
        Set-Item function:Assert-RollbackSafe $realRollbackSafe
        Set-Item function:Get-MigratePlan $realMigratePlan
        function Invoke-Admin($State, [string] $Reference, [string[]] $Arguments, [switch] $Capture) {
            $script:calls.Add("admin $Reference $Arguments")
            $script:adminOutput = switch ("$Reference $Arguments") {
                'release-a-backend migrate-status' { 'schema: Current; applied 1, pending [], unknown to this release [M2]' }
                'release-b-backend migrate-plan' { '{"migrations":[{"id":"M1","phase":"expand"},{"id":"M2","phase":"expand"}]}' }
                default { '{"migrations":[{"id":"M1","phase":"expand"}]}' }
            }
        }
        $run = Invoke-TestRollback
        Assert-Equal "[$($run.Thrown)] $(Get-Slots)" '[] blue: blue release-a live verified, green release-b standby verified'
        Assert-Like $run.Said '*Schema: release-a does not know M2, all expansions it tolerates.*'
        Assert-Equal "$('admin release-b-backend migrate-plan' -in $script:calls) $('admin release-a-backend migrate-plan' -in $script:calls)" 'True False'
    }

    # --- The history ---

    Test-Case 'a torn line in the history is skipped and said once, and the next entry starts on a line of its own' {
        $historyFile = Join-Path $scratch 'deployments.jsonl'
        . (Join-Path $PSScriptRoot '../demo/history.ps1')
        function Invoke-Docker { 'sha256:test' }
        Remove-Variable -Name historyWarned -Scope Script -ErrorAction Ignore
        Add-DemoHistory 'release-a-backend' 'deploy' $null @{ release = 'release-a'; status = 'succeeded' }
        # A write that was cut: half an entry and no line end.
        [IO.File]::AppendAllText($historyFile, '{"at":"2026-12-28T00:00:00Z","action":"deploy","release":"release-b","sta')
        $said = "$(@(Get-DemoHistory 3>&1 | Where-Object { $_ -is [Management.Automation.WarningRecord] }))"
        Assert-Like $said "A line of $historyFile is not an entry (a write that was cut) and is skipped. task demo:history -- -Repair shows it*"
        Assert-Equal "$(@(Get-DemoHistory 3>&1).Count)" '1'
        Add-DemoHistory 'release-c-backend' 'deploy' $null @{ release = 'release-c'; status = 'succeeded' }
        Assert-Equal "$(@(Get-Content -LiteralPath $historyFile).Count) $(@(Get-DemoHistory | ForEach-Object { $_['release'] }) -join ',')" '3 release-a,release-c'
        # A slot is held to what is intact: the line that was cut may be the failure of a release that has not stood
        # since, whatever its standing was recorded as, but says nothing about one that has, nor about the live slot.
        foreach ($recorded in $null, 'verified', 'degraded') {
            Assert-Equal "$recorded $(Get-SlotStanding @{ role = 'standby'; release = 'release-a'; standing = $recorded })" "$recorded outcome-unknown"
            Assert-Equal "$recorded $(Get-SlotStanding @{ role = 'standby'; release = 'release-c'; standing = $recorded })" "$recorded $($recorded ?? 'verified')"
            Assert-Equal "$recorded $(Get-SlotStanding @{ role = 'live'; release = 'release-a'; standing = $recorded })" "$recorded $($recorded ?? 'verified')"
        }
        foreach ($recorded in 'failed', 'unverified', 'operator-selected') { Assert-Equal (Get-SlotStanding @{ role = 'standby'; release = 'release-a'; standing = $recorded }) $recorded }
        # Its entry after the line was about the other slot.
        Add-DemoHistory 'release-a-backend' 'deploy' $null @{ release = 'release-a'; slot = 'green'; status = 'succeeded' }
        Assert-Equal "$(Get-SlotStanding @{ role = 'standby'; release = 'release-a'; standing = 'verified' } 'blue') $(Get-SlotStanding @{ role = 'standby'; release = 'release-a'; standing = 'verified' } 'green')" 'outcome-unknown verified'
    }

    Test-Case 'after a cut line neither a reconcile nor a deploy promises a rollback that is refused' {
        function Read-DemoHistory { [pscustomobject] @{ Entries = @(); Cuts = @(); Doubt = 0 } }
        Reset-Instance -Standby 'release-a'
        Write-EdgeRouting 'blue' 'green'
        Assert-Fails { Assert-SlotsReady } '*slot blue (release-a, outcome-unknown) is live*Slot green is not a rollback target (outcome-unknown): task demo:rollback refuses it without -Force.'
        # The slot that serves keeps the doubt in the record; the one that was live is held to the history.
        Assert-Equal "$((Get-SlotState).slots['blue'].standing) $((Get-SlotState).slots['green'].standing)" 'outcome-unknown verified'
        Reset-Instance -Standby 'release-a'
        $run = Invoke-TestDeploy
        Assert-Like $run.Said '*Slot blue (release-a) is replaced; slot green (release-b) becomes the standby.*not as a rollback target (outcome-unknown)*'
        Assert-Equal "$($run.Said -match 'will return|returns to it')" 'False'
        # Without one the reconcile names the way back, as before.
        function Read-DemoHistory { [pscustomobject] @{ Entries = @(); Cuts = @(); Doubt = $null } }
        Reset-Instance -Standby 'release-a'
        Write-EdgeRouting 'blue' 'green'
        Assert-Fails { Assert-SlotsReady } '*task demo:rollback returns to slot green.'
    }

    Test-Case 'a switch that was interrupted while Caddy stayed on the other slot says nothing about a slot from before standings' {
        Reset-Instance -Standby 'release-a'
        $state = Get-SlotState
        $state.slots['blue'].Remove('standing')
        Save-SlotState $state
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; slot = 'blue'; status = 'failed'; recovery = 'switch-interrupted'; live = 'green' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby verified, green release-b live verified'
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; slot = 'blue'; status = 'failed'; recovery = 'switch-interrupted'; live = 'unknown' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby verified, green release-b live verified'
        # Interrupted with Caddy on the slot itself: it was reached and nothing verified it.
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; slot = 'blue'; status = 'failed'; recovery = 'switch-interrupted'; live = 'blue' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby failed, green release-b live verified'
    }

    # --- The status ---

    Test-Case 'the status shows which slots Caddy serves, says when the saved state names another one, and says when it is unknown' {
        Reset-Instance -Standby 'release-a'
        Assert-Like "$(Show-SlotState 3>&1 6>&1)" '*Routing    : Caddy serves the live origin from slot green and the preview origin from slot blue*'
        if ("$(Show-SlotState 3>&1 6>&1)" -match 'saved slot state names') { throw 'A mismatch was reported where there is none.' }
        Write-EdgeRouting 'blue' 'green'
        Assert-Like "$(Show-SlotState 3>&1 6>&1)" '*Slot green : live *Routing    : Caddy serves the live origin from slot blue and the preview origin from slot green*Caddy serves the live origin from slot blue, but the saved slot state names slot green*follow the routing*'
        $script:edge = 'exited'
        Assert-Like "$(Show-SlotState 3>&1 6>&1)" '*Routing    : unknown (*container state improper*)*'
        Assert-Equal "$(Get-Edge) $((Get-SlotState).active) [$($script:calls -join ',')]" 'blue/green green []'
    }

    # NEW-a5-5, NEW-a5-6
    Test-Case 'the status says when nothing is deployed yet, and when the settings name another release than the live slot runs' {
        Reset-Instance -Standby 'release-a'
        if ("$(Show-SlotState 3>&1 6>&1)" -match 'settings name') { throw 'A difference was reported where there is none.' }
        $script:settings.release = 'release-a'
        Assert-Like "$(Show-SlotState 3>&1 6>&1)" '*The settings name release-a as deployed, but live slot green runs release-b*the worker may still run release-a*task demo:up without -Image applies release-b.*'
        # No slot state and no slot container: an instance from before blue-green, or one that never deployed.
        Remove-Item -LiteralPath $slotStateFile
        $script:containers = @()
        Assert-Like "$(Show-SlotState 6>&1)" '*Slots      : none (instance from before blue-green; convert with task demo:up)*'
        $script:settings.release = $null
        Assert-Like "$(Show-SlotState 6>&1)" '*Slots      : none (nothing is deployed yet: task demo:deploy -- -Image <release>)*'
    }

    # --- Reading an instance whose slot state is lost or damaged ---

    Test-Case 'the status of an instance whose slot state is lost or damaged says so, and advises no conversion' {
        Reset-Instance -Standby 'release-a'
        Remove-Item -LiteralPath $slotStateFile
        $lost = "$(Show-SlotState 3>&1 6>&1)"
        Assert-Like $lost "*Slots      : unknown*Instance 'verify' has slot containers (slot blue, green) but no slot state file*Restore*"
        [IO.File]::WriteAllText($slotStateFile, '{ "active": "gre')
        $damaged = "$(Show-SlotState 3>&1 6>&1)"
        Assert-Like $damaged '*Slots      : unknown*holds no slot state (it is empty or damaged)*Restore*'
        if ("$lost $damaged" -match 'convert with|nothing is deployed') { throw "The status advises what cannot work: $lost $damaged" }
        Assert-Equal "[$($script:calls -join ',')]" '[]'
    }

    Test-Case 'the logs of the shared services are read although the slot state is damaged, and a slot''s own are not guessed' {
        $ast = [Management.Automation.Language.Parser]::ParseFile($demoScript, [ref] $null, [ref] $null)
        . ([scriptblock]::Create($ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Invoke-Logs' }, $true).Extent.Text))
        function Get-State { @{ containers = @{ value = (Get-ContainerNames) } } }
        function Get-LogRedactor { { param($line) $line } }
        function Read-EngineLog { $script:calls.Add("$($args[0]) $($args[-1])") }
        $containerExecutable, $Tail = 'Read-EngineLog', 10
        $shared = @('postgres', 'app', 'garage', 'keycloak', 'worker', 'caddy' | ForEach-Object { "logs $prefix-$_" }) -join ','
        Reset-Instance -Standby 'release-a'
        [IO.File]::WriteAllText($slotStateFile, '{ "active": "gre')
        $script:calls.Clear()
        foreach ($Service in 'postgres', 'pod', 'garage', 'keycloak', 'worker', 'caddy') { $null = Invoke-Logs 6>&1 }
        Assert-Equal ($script:calls -join ',') $shared
        $script:calls.Clear()
        $Service = ''
        Assert-Like "$(Invoke-Logs 3>&1 6>&1)" '*holds no slot state (it is empty or damaged)*The logs of the shared services follow*'
        Assert-Equal ($script:calls -join ',') $shared
        foreach ($Service in 'server', 'web-blue') { Assert-Fails { Invoke-Logs } '*holds no slot state (it is empty or damaged)*' }
        # With the state, as before: every service in start order, and a slot's by name.
        Reset-Instance -Standby 'release-a'
        $script:calls.Clear()
        $Service = ''
        $null = Invoke-Logs 6>&1
        $Service = 'server'
        $null = Invoke-Logs 6>&1
        Assert-Equal ($script:calls -join ',') (@('app', 'caddy', 'postgres', 'garage', 'keycloak', 'server-blue', 'server-green', 'worker', 'web-blue', 'web-green', 'server-green' | ForEach-Object { "logs $prefix-$_" }) -join ',')
    }

    # --- A candidate that was recorded and never started ---

    Test-Case 'a candidate that was never started is forgotten only once the routing was read, and a start goes on without it' {
        $actions = { $Image = 'release-d'; Invoke-Deploy }, { Invoke-Rollback }, { Invoke-SlotCleanup }
        foreach ($action in $actions) {
            Reset-Instance -Candidate 'release-c'
            $script:containers = @('green')
            $before = Get-Content -LiteralPath $slotStateFile -Raw
            $script:edge = 'exited'
            Assert-Fails $action 'Which slot serves the live origin is unknown*Nothing was changed*'
            Assert-Equal "$(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "$before []"
            # Nothing else runs while Caddy is at rest, so start and stop leave the slot out, by the engine's answer.
            Assert-Equal "$(Get-GoneStandby 3> $null)" 'server-blue web-blue'
            Assert-Like "$(Get-GoneStandby 3>&1)" '*names slot blue (release-c), but its containers do not exist: going on without it*'
        }
        Reset-Instance -Candidate 'release-c'
        $script:containers = @('green')
        Assert-Like "$(Assert-SlotsReady 6>&1)" '*Slot blue (release-c) was recorded but never started: it was forgotten.*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots)" 'green/green | green: green release-b live verified'
    }

    # --- task demo:start (NEW-a5-4) ---

    Test-Case 'task demo:start also starts what Terraform declared outside the service order, and waits for it' {
        $ast = [Management.Automation.Language.Parser]::ParseFile($demoScript, [ref] $null, [ref] $null)
        . ([scriptblock]::Create($ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Invoke-Start' }, $true).Extent.Text))
        Reset-Instance -Standby 'release-a'
        $ordered = [ordered] @{}
        foreach ($service in Get-ServiceOrder) { $ordered[$service] = "$prefix-$service" }
        $ordered['pod'] = "$prefix-app"
        function Get-InstanceContainers { $ordered }
        function Get-State { @{} }
        function Initialize-Garage { $script:calls.Add('garage') }
        function Wait-Healthy([string[]] $Names) { $script:calls.Add("healthy $($Names -join ' ')") }
        # The engine: everything Terraform declared for the instance, a helper container of the instance excluded by its label.
        function Invoke-Docker {
            if ($args[0] -eq 'start') { $script:calls.Add("start $($args[1])"); return }
            if ("$args" -notlike "container ls --all --filter label=io.vietstar-one.instance=$prefix --filter label=io.vietstar-one.managed-by=terraform --format {{.Names}}") { throw "unexpected engine call: $args" }
            @($ordered.Values) + "$prefix-mailpit", "$prefix-cloudflared"
        }
        $null = Invoke-Start 6>&1
        $started = @($script:calls | Where-Object { $_ -like 'start *' } | ForEach-Object { $_.Substring(6) })
        Assert-Equal ($started -join ' ') (@(@($ordered.Values) + "$prefix-mailpit", "$prefix-cloudflared") -join ' ')
        Assert-Equal $script:calls[-2] "healthy $(@(@($ordered.Values) + "$prefix-mailpit", "$prefix-cloudflared") -join ' ')"
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
