#Requires -Version 7.4
# Tests the live switch and what holds around it (infra/scripts/demo/switch.ps1,
# demo/slots.ps1, demo/recovery.ps1; docs/deployment/blue-green.md): what each
# failure of the forward switch leaves and what the next deploy, rollback or
# cleanup does with it; that the routing is read back from Caddy before
# anything is claimed, and unknown routing is called unknown; that the preview
# origin never points at a removed slot; which standby a rollback returns to;
# and the invariants of a deploy that stands. The routing files are the real
# ones in a scratch directory, and Caddy's view of them, the engine, Terraform
# and the smoke test are stand-ins. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo switch $([Guid]::NewGuid().ToString('N'))"
$privateDir = $scratch
$Instance, $purpose, $prefix, $Image = 'verify', 'verify', 'vietstar-one-demo-verify', ''
$dockerArgs = @()
$containerExecutable = 'docker'
$ObserveSeconds, $RetainMinutes = -1, -1
$Force, $ConfirmContract, $UpdateKeycloak = $false, $false, $false
foreach ($part in 'slots', 'switch', 'recovery', 'report') { . (Join-Path $PSScriptRoot "../demo/$part.ps1") }

# What fails, from the switch on: armed when the smoke test before the switch has passed.
#   edge, caddy   a script block that gets the number of routing files written, or of reads by Caddy, since
#                 then, and returns the error of that one (nothing: it works)
#   state, release, worker, history   the error of every such write
$script:fault = @{}
$script:pending = @{}
$script:count = @{ edge = 0; caddy = 0 }
function Get-Fault([string] $Step) {
    $fault = $script:fault[$Step]
    if ($fault -isnot [scriptblock]) { return $fault }
    & $fault ($script:count[$Step]++)
}
$always = { 'No space left on device' }

function Read-Json([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable }
function Write-PrivateJson([string] $File, $Value) {
    if ((Split-Path -Leaf $File) -eq 'slots.json' -and (Get-Fault 'state')) { throw (Get-Fault 'state') }
    [IO.File]::WriteAllText($File, ($Value | ConvertTo-Json -Depth 10))
}
function Get-Settings { $script:settings }
function Save-Release([string] $Release, $Images) {
    if (Get-Fault 'release') { throw (Get-Fault 'release') }
    $script:settings.release = $Release; $script:settings.images = $Images
}
# The routing files, one rename each, as Write-MountedSecretFiles writes them.
$writeFiles = (Get-Item function:Write-MountedSecretFiles).ScriptBlock
function Write-MountedSecretFiles([string] $Base, $Values) {
    foreach ($name in $Values.edge.Keys) {
        $failure = Get-Fault 'edge'
        if ($failure) { throw $failure }
        $null = & $writeFiles $Base ([ordered] @{ edge = [ordered] @{ $name = $Values.edge[$name] } })
    }
}
# Caddy reads the files through its mount, while it runs. The engine lists the container that is asked for with
# its state ($script:edge), lists nothing when there is none ('absent'), or does not answer ('engine down').
function Invoke-NativeCapture([string] $Executable, [string[]] $Arguments) {
    if ('ls' -in $Arguments) {
        if ($script:edge -eq 'engine down') { return [pscustomobject] @{ ExitCode = 125; Output = @(); Errors = @('Cannot connect to the engine') } }
        $name = [regex]::Match("$Arguments", 'name=\^(\S+)\$').Groups[1].Value
        return [pscustomobject] @{ ExitCode = 0; Output = @(if ($script:edge -ne 'absent') { "$name $($script:edge)" }); Errors = @() }
    }
    $failure = Get-Fault 'caddy'
    if (-not $failure -and $script:edge -ne 'running') { $failure = 'can only create exec sessions on running containers: container state improper' }
    if ($failure) { return [pscustomobject] @{ ExitCode = 125; Output = @(); Errors = @($failure) } }
    [pscustomobject] @{ ExitCode = 0; Output = @(Get-Content -LiteralPath (Join-Path (Get-EdgeDirectory) (Split-Path -Leaf $Arguments[-1]))); Errors = @() }
}
$script:calls = [Collections.Generic.List[string]]::new()
$script:history = [Collections.Generic.List[hashtable]]::new()
$script:smoke = @{}
function Invoke-Smoke([int] $Port, [string] $Slot, [string] $Fault, [string] $Scope = 'full') {
    $script:calls.Add("smoke $Scope $Slot")
    $script:smokeUnsafe = @()
    $script:smokeDegraded = @(if ($script:degraded -and $Scope -like 'post-*') { $script:degraded })
    if ($script:smoke[$Scope]) { throw "Smoke test failed: $($script:smoke[$Scope])." }
    if ($Scope -in 'candidate', 'rollback-target' -and $script:pending.Count) { $script:fault = $script:pending; $script:pending = @{}; $script:count = @{ edge = 0; caddy = 0 } }
}
function Invoke-Plan([switch] $Apply, $ImageOverride, $Slots, [string[]] $Allowed) {
    $script:calls.Add($(if ($Apply) { 'apply' } else { 'plan' }))
    if ($Apply) { $script:containers = @($Slots.Keys) }
}
function Get-SlotContainers([string] $Slot) { if ($Slot -in $script:containers) { 'c1 running,c2 running' } else { '' } }
function Update-SharedServices($State, $Images, [string] $Keycloak) {
    $script:calls.Add('shared')
    if (Get-Fault 'worker') { throw (Get-Fault 'worker') }
    $script:worker = $Images.backend
}
function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup, [hashtable] $Extra = @{}) {
    if (Get-Fault 'history') { throw (Get-Fault 'history') }
    $script:history.Add(@{ action = $Kind; release = $Release; images = $Images } + $Extra)
}
function Get-DemoHistory { $script:history }
function Get-Image([string] $Release) { [ordered] @{ backend = "$Release-backend"; web = "$Release-web"; keycloak = 'kc' } }
function Get-MigratePlan { @{ compatible = $true; pending = @(); pendingContract = @(); unknown = @() } }
function Invoke-Backup { $script:calls.Add('backup'); 'backup.tar.age' }
function Get-State { @{} }
function Get-ReleaseRevision { 'test' }
function Get-ResourceSnapshot { @{} }
foreach ($name in 'Assert-Initialized', 'Assert-Image', 'Assert-RollbackSafe', 'Wait-Healthy', 'Watch-LiveSlot', 'Save-SlotLogs', 'Send-DeployNotification', 'Remove-UnusedReleaseImages') { Set-Item "function:$name" { } }
function Test-Provisioned { $true }

# Release B is live in green; -Standby or -Candidate name the release in blue.
function Reset-Instance([string] $Standby, [string] $Candidate) {
    $script:fault = @{}; $script:pending = @{}; $script:smoke = @{}; $script:degraded = ''; $script:edge = 'running'
    $script:calls.Clear(); $script:history.Clear()
    $state = New-SlotState 'green' 'release-b' (Get-Image 'release-b') 'kc'
    if ($Standby) { $state.slots['blue'] = New-SlotEntry $Standby (Get-Image $Standby) 'standby'; $state.slots['blue'].retainUntil = [DateTime]::UtcNow.AddMinutes(60).ToString('o') }
    if ($Candidate) { $state.slots['blue'] = New-SlotEntry $Candidate (Get-Image $Candidate) 'candidate' }
    Save-SlotState $state
    $script:containers = @($state.slots.Keys)
    $script:settings = @{ http_port = 18190; preview_port = 18290; release = 'release-b'; images = (Get-Image 'release-b') }
    $script:worker = 'release-b-backend'
    Write-EdgeRouting 'green' $(if ($state.slots.Contains('blue')) { 'blue' } else { 'green' })
}
# One action: what it threw and said (warnings included), its report, and no fault left for the next one.
function Invoke-Flow([scriptblock] $Action, [hashtable] $Fail = @{}) {
    $script:pending = $Fail
    $report = [ordered] @{ id = 'r1'; status = 'running'; slot = $null; switchedAt = $null; resources = $null; backup = $null; steps = [Collections.Generic.List[object]]::new() }
    $thrown = ''; $said = ''
    try { $said = "$(& $Action $report 3>&1 6>&1)" } catch { $thrown = $_.Exception.Message }
    finally { $script:fault = @{}; $script:pending = @{} }
    [pscustomobject] @{ Thrown = $thrown; Said = $said; Report = $report; Recovery = "$($report['recovery']?['outcome']) $($report['recovery']?['live'])".Trim() }
}
function Invoke-TestDeploy([string] $Release = 'release-c', [hashtable] $Fail = @{}) {
    Invoke-Flow { param($report) $state = Assert-SlotsReady; Publish-Slot $report $state $Release (Get-Image $Release) 'kc' } $Fail
}
function Invoke-TestRollback([hashtable] $Fail = @{}) { Invoke-Flow { Invoke-Rollback } $Fail }
# Where things stand: the routing files, the slot state, the settings and the worker.
function Get-Edge { $edge = Get-EdgeDirectory; "$((Get-Content -LiteralPath "$edge/live" -Raw).Trim())/$((Get-Content -LiteralPath "$edge/preview" -Raw).Trim())" }
function Get-Slots {
    $state = Get-SlotState
    "$($state.active): $(@($state.slots.Keys | Sort-Object | ForEach-Object { "$_ $($state.slots[$_].release) $($state.slots[$_].role) $(Get-SlotStanding $state.slots[$_])" }) -join ', ')"
}
function Get-HistoryLines { @($script:history | ForEach-Object { $entry = $_; "$($entry.action) $($entry.release) $(@($entry.Keys | Where-Object { $_ -notin 'action', 'release', 'images', 'report', 'previous' } | Sort-Object | ForEach-Object { "$_=$($entry[$_])" }) -join ' ')" }) -join '|' }
function Assert-Like([string] $Text, [string] $Pattern) { if ($Text -notlike $Pattern) { throw "Expected '$Pattern', got '$Text'." } }
# The invariants of an instance at rest: one live slot, which Caddy serves, whose release the settings name and
# the worker runs; and a preview origin on a slot that exists.
function Assert-AtRest([string] $Live, [string] $Release) {
    $state = Get-SlotState
    $serving = (Get-EdgeRouting)
    Assert-Equal "$(@($state.slots.Keys | Where-Object { $state.slots[$_].role -eq 'live' }) -join ',') $($state.active) $($serving.live)" "$Live $Live $Live"
    Assert-Equal "$($state.slots[$Live].release) $($script:settings.release) $($script:worker)" "$Release $Release $Release-backend"
    if (-not $state.slots.Contains($serving.preview) -or $serving.preview -notin $script:containers) { throw "The preview origin points at slot $($serving.preview), which is gone." }
}
$starting = 'green: blue release-c candidate unverified, green release-b live verified'

try {
    $null = New-Item -ItemType Directory -Path $scratch

    # --- The forward switch (G2) ---

    Test-Case 'a switch whose routing files cannot be written is undone and the deploy can be repeated' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ edge = $always }
        Assert-Like $run.Thrown '*switch to slot blue (release-c) did not complete and was undone: Caddy serves the live origin from slot green (release-b)*repeat the deploy*No space left on device*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery) | $($script:settings.release) $($script:worker)" "green/blue | $starting | switch-undone green | release-b release-b-backend"
        Assert-Equal (Get-HistoryLines) 'deploy release-c live=green recovery=switch-undone slot=blue status=failed'
        Assert-Equal "$('shared' -in $script:calls) $($run.Report.switchedAt)" 'False '
        # The candidate that stayed is replaced by the repeated deploy, which then stands.
        $run = Invoke-TestDeploy
        Assert-Equal "[$($run.Thrown)] $(Get-Edge) | $(Get-Slots)" '[] blue/green | blue: blue release-c live verified, green release-b standby verified'
        Assert-AtRest 'blue' 'release-c'
    }

    Test-Case 'a live file that changed before the preview file failed is put back, and Caddy is seen to serve the previous slot' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ edge = { param($n) if ($n -eq 1) { 'No space left on device' } } }
        Assert-Like $run.Thrown '*did not complete and was undone*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery)" "green/blue | $starting | switch-undone green"
    }

    Test-Case 'a read-back that fails once after the files changed is undone and verified, not assumed' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ caddy = { param($n) if ($n -eq 0) { 'exec: container state improper' } } }
        Assert-Like $run.Thrown '*did not complete and was undone*container state improper*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery)" "green/blue | $starting | switch-undone green"
    }

    Test-Case 'a slot state or a release that cannot be recorded after the routing changed is undone' {
        foreach ($step in 'state', 'release') {
            Reset-Instance
            $run = Invoke-TestDeploy -Fail @{ $step = 'No space left on device' }
            Assert-Like $run.Thrown '*did not complete and was undone*No space left on device*'
            Assert-Equal "$step $(Get-Edge) | $(Get-Slots) | $($run.Recovery) | $($script:settings.release)" "$step green/blue | $starting | switch-undone green | release-b"
        }
    }

    Test-Case 'routing that cannot be read back is reported as unknown, never as a guess, and both slots are kept' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ caddy = { 'cannot exec into the container' } }
        Assert-Like $run.Thrown '*was interrupted and could not be undone: which slot serves the live origin is unknown*Both slots are kept*Undo failure: *cannot exec*'
        Assert-Equal "$($run.Recovery) | $(Get-Slots) | $(Get-HistoryLines)" "switch-interrupted unknown | $starting | deploy release-c live=unknown recovery=switch-interrupted slot=blue status=failed"
        # While Caddy cannot be asked, the next action does nothing on the saved state alone.
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $script:calls.Clear(); $script:fault = @{ caddy = { 'cannot exec into the container' } }
        try { foreach ($action in { Invoke-Deploy }, { Invoke-Rollback }, { Invoke-SlotCleanup }) { Assert-Fails $action 'Which slot serves the live origin is unknown*saved slot state names slot green (release-b)*Nothing was changed*' } } finally { $script:fault = @{} }
        Assert-Equal "$(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "$before []"
    }

    Test-Case 'a switch that cannot be undone says which slot Caddy serves and which one the saved state names' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ edge = { param($n) if ($n -ge 1) { 'Read-only file system' } } }
        Assert-Like $run.Thrown '*was interrupted and could not be undone: Caddy serves the live origin from slot blue, and the saved slot state names slot green as live. Both slots are kept*Read-only file system*makes the state follow the routing and stops*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($run.Recovery)" "blue/blue | $starting | switch-interrupted blue"
        Assert-Equal "$('apply' -in @($script:calls | Select-Object -Skip ([array]::IndexOf($script:calls.ToArray(), 'smoke candidate blue')))) $($script:worker)" 'False release-b-backend'
    }

    Test-Case 'an instant rollback whose switch fails is undone the same way, and the standby stays the standby' {
        Reset-Instance -Standby 'release-a'
        $run = Invoke-TestRollback @{ state = 'No space left on device' }
        Assert-Like $run.Thrown '*switch to slot blue (release-a) did not complete and was undone*repeat the rollback*'
        Assert-Equal "$(Get-Edge) | $(Get-Slots) | $([bool] (Get-SlotState).slots['blue'].retainUntil)" 'green/blue | green: blue release-a standby verified, green release-b live verified | True'
    }

    # --- The next action after a switch that was killed or could not be undone (G2) ---

    Test-Case 'a deploy, rollback or cleanup that finds Caddy serving another slot makes the saved state follow it and stops' {
        foreach ($action in { $Image = 'release-d'; Invoke-Deploy }, { Invoke-Rollback }, { $Force = $true; Invoke-SlotCleanup }) {
            # Killed after the live file changed: C serves from blue, and nothing else was recorded.
            Reset-Instance -Candidate 'release-c'
            Write-EdgeRouting 'blue' 'green'
            Assert-Fails $action 'Caddy serves the live origin from slot blue, but the saved slot state names slot green (release-b) as live*now follows the routing: slot blue (release-c, unverified) is live, slot green is the standby until *the worker runs release-c*Nothing else was done*task demo:rollback returns to slot green.'
            Assert-Equal "$(Get-Edge) | $(Get-Slots) | $($script:calls -join ',') | $(Get-HistoryLines)" 'blue/green | blue: blue release-c live unverified, green release-b standby verified | shared | reconcile release-c live=blue recovery=reconciled slot=blue status=interrupted'
            Assert-AtRest 'blue' 'release-c'
            # Repeated, the action runs: here the rollback, which returns to the release that was verified.
            $run = Invoke-TestRollback
            Assert-Equal "[$($run.Thrown)] $(Get-Edge) | $(Get-Slots)" '[] green/blue | green: blue release-c standby unverified, green release-b live verified'
            Assert-AtRest 'green' 'release-b'
        }
    }

    Test-Case 'task demo:up never applies a saved state over a live origin that Caddy serves from another slot' {
        Reset-Instance -Standby 'release-a'
        Assert-UpRouting
        Write-EdgeRouting 'blue' 'green'
        Assert-Fails { Assert-UpRouting } 'Caddy serves the live origin from slot blue, but the saved slot state names slot green (release-b) as live*'
        Assert-Equal "$(Get-Edge) | $((Get-SlotState).active) $('apply' -in $script:calls)" 'blue/green | blue False'
        if ((Get-Content -LiteralPath (Join-Path $PSScriptRoot '../demo.ps1') -Raw) -notmatch '(?m)^function Invoke-Up[\s\S]*?Assert-UpRouting[\s\S]*?Save-SlotState') { throw 'Invoke-Up saves its slot state before it checks the routing.' }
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

    Test-Case 'task demo:up continues where the engine says that Caddy is absent or stopped, and before there is a slot state' {
        foreach ($state in 'absent', 'created', 'exited', 'stopped') {
            Reset-Instance -Standby 'release-a'
            $script:edge = $state
            Assert-UpRouting
            # A routing file that names no slot is no evidence of another live slot: up writes it again.
            [IO.File]::WriteAllText((Join-Path (Get-EdgeDirectory) 'live'), 'purple')
            Assert-UpRouting
            Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
            Assert-UpRouting
        }
        # A first deployment, or an instance from before blue-green: nothing saved that up could apply over a slot.
        Reset-Instance
        Remove-Item -LiteralPath $slotStateFile
        $script:edge = 'engine down'
        Assert-UpRouting
        Assert-Equal "[$($script:calls -join ',')]" '[]'
    }

    Test-Case 'task demo:up stops at a stopped Caddy whose routing file names another slot than the saved state, unless -Force' {
        foreach ($state in 'exited', 'absent') {
            Reset-Instance -Standby 'release-a'
            Write-EdgeRouting 'blue' 'green'
            $script:edge = $state
            $before = Get-Content -LiteralPath $slotStateFile -Raw
            Assert-Fails { Assert-UpRouting } "$prefix-caddy $(if ($state -eq 'absent') { 'does not exist' } else { 'is not running (exited)' }) and the routing file it reads names slot blue as live, but the saved slot state names slot green (release-b)*Nothing was changed*$(if ($state -ne 'absent') { 'task demo:start*' })task demo:up -- -Force*owner decision*"
            $Force = $true
            Assert-Like "$(Assert-UpRouting 3>&1)" '*names slot blue as live*Applying the saved state for slot green in full, because -Force was given.'
            $Force = $false
            Assert-Equal "$state $(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')]" "$state blue/green $before []"
        }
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

    Test-Case 'a worker that cannot follow the reconciled state is said, and does not block the way back' {
        Reset-Instance -Candidate 'release-c'
        Write-EdgeRouting 'blue' 'green'
        $script:fault = @{ worker = 'worker did not become ready' }
        try { Assert-Fails { Assert-SlotsReady } '*now follows the routing*the worker did not follow (worker did not become ready)*' } finally { $script:fault = @{} }
        Assert-Equal "$((Get-SlotState).active) $($script:settings.release) $($script:worker)" 'blue release-b release-b-backend'
        Assert-Like "$(Assert-SlotsReady 3>&1)" '*settings name release-b as deployed, but live slot blue runs release-c*'
        Assert-Equal "[$((Invoke-TestRollback).Thrown)]" '[]'
        Assert-AtRest 'green' 'release-b'
    }

    Test-Case 'routing to a slot the saved state does not hold changes nothing and is left to the operator' {
        Reset-Instance
        Write-EdgeRouting 'blue' 'green'
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        foreach ($action in { Invoke-Rollback }, { $Force = $true; Invoke-SlotCleanup }) { Assert-Fails $action '*The state holds no release for slot blue*nothing was changed*task demo:up*' }
        Assert-Equal "$(Get-Edge) $(Get-Content -LiteralPath $slotStateFile -Raw) [$($script:calls -join ',')$(Get-HistoryLines)]" "blue/green $before []"
    }

    Test-Case 'a history that cannot be written does not turn a deploy that stands into a failure' {
        Reset-Instance
        $run = Invoke-TestDeploy -Fail @{ history = 'image inspect failed' }
        Assert-Equal "[$($run.Thrown)] $(@($run.Report.steps | Where-Object { $_.step -eq 'history' } | ForEach-Object { "$($_.status) $($_.detail)" }) -join '|')" '[] failed The history entry could not be written: image inspect failed'
        Assert-AtRest 'blue' 'release-c'
    }

    # --- The preview origin (G3) ---

    Test-Case 'the preview origin follows the live slot when it is the only one, and the standby when there is one' {
        Reset-Instance
        Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
        $null = Initialize-EdgeRouting
        Assert-Equal (Get-Edge) 'green/green'
        Reset-Instance -Standby 'release-a'
        Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
        $null = Initialize-EdgeRouting
        Assert-Equal (Get-Edge) 'green/blue'
    }

    Test-Case 'the preview origin never stays on a slot that was removed' {
        $removals = [ordered] @{
            'an automatic rollback' = { Reset-Instance; $script:smoke = @{ 'post-switch' = 'Injected fault: post-switch' }; Assert-Like (Invoke-TestDeploy).Thrown '*rolled back automatically*' }
            'a candidate that fails validation' = { Reset-Instance; $script:smoke = @{ candidate = 'Server ready' }; Assert-Like (Invoke-TestDeploy).Thrown '*failed before the switch*' }
            'a cleanup after the retention' = { Reset-Instance -Standby 'release-a'; $state = Get-SlotState; $state.slots['blue'].retainUntil = [DateTime]::UtcNow.AddMinutes(-1).ToString('o'); Save-SlotState $state; $null = Invoke-SlotCleanup 6>&1 }
            'a forced cleanup' = { Reset-Instance -Standby 'release-a'; $Force = $true; $null = Invoke-SlotCleanup 6>&1 }
            'a cleanup of what an undone switch left' = { Reset-Instance; $null = Invoke-TestDeploy -Fail @{ edge = $always }; $null = Invoke-SlotCleanup 6>&1 }
        }
        foreach ($case in $removals.Keys) {
            & $removals[$case]
            Assert-Equal "$($case): $(Get-Edge) | $(Get-Slots)" "$($case): green/green | green: green release-b live verified"
            Assert-AtRest 'green' 'release-b'
        }
        # A manual rollback removes nothing: the preview origin is on the slot it left.
        Reset-Instance -Standby 'release-a'
        $null = Invoke-TestRollback
        Assert-Equal "$(Get-Edge) | $(Get-Slots)" 'blue/green | blue: blue release-a live verified, green release-b standby verified'
    }

    Test-Case 'no slot is removed while Caddy routes an origin to it, or while that cannot be read' {
        Reset-Instance -Standby 'release-a'
        $state = Get-SlotState
        Assert-Fails { Remove-Slot $state 'blue' } 'Slot blue is not removed: Caddy routes the preview origin to it.'
        Assert-Fails { Remove-Slot $state 'green' } 'Slot green is not removed: Caddy routes the live origin to it.'
        Set-EdgeRouting 'green' 'green' 6> $null
        $script:fault = @{ caddy = { 'cannot exec into the container' } }
        try { Assert-Fails { Remove-Slot $state 'blue' } '*does not show the live slot through its mount*' } finally { $script:fault = @{} }
        Assert-Equal "$(Get-Slots) [$($script:calls -join ',')]" 'green: blue release-a standby verified, green release-b live verified []'
    }

    Test-Case 'a preview origin left on a removed slot is corrected by the next action' {
        Reset-Instance
        Write-EdgeRouting 'green' 'blue'
        Assert-Like "$(Assert-SlotsReady 6>&1)" '*preview origin pointed at slot blue, not at slot green*'
        Assert-Equal (Get-Edge) 'green/green'
    }

    # --- Which standby a rollback returns to (G4) ---

    Test-Case 'a slot kept after a failed deploy is not what a rollback returns to, unless -Force says so' {
        Reset-Instance
        # C fails behind the switch, B takes the traffic back and then fails its own check: both slots are kept.
        $script:smoke = @{ 'post-switch' = 'Injected fault: post-switch'; 'post-rollback' = 'Server ready (database reachable)' }
        $run = Invoke-TestDeploy
        Assert-Equal "$($run.Recovery) | $(Get-Edge) | $(Get-Slots)" 'rollback-failed green | green/blue | green: blue release-c standby failed, green release-b live verified'
        if ("$(Show-SlotState 6>&1)" -notmatch 'standby  release-c \(kept until \S+Z\) \[failed: kept for diagnostics, not a rollback target\]') { throw "Status: $(Show-SlotState 6>&1)" }
        $script:smoke = @{}; $script:calls.Clear()
        $run = Invoke-TestRollback
        Assert-Like $run.Thrown 'Slot blue (release-c) is not a rollback target: its deployment failed behind the switch and it is kept for diagnostics*-Image <release>*-Force*task demo:cleanup -- -Force removes it.'
        Assert-Equal "$(Get-Edge) [$($script:calls -join ',')]" 'green/blue []'
        $Force = $true
        $run = Invoke-TestRollback
        Assert-Like $run.Said '*Returning to slot blue (release-c) although its deployment failed*-Force was given*operator-selected*'
        Assert-Equal "[$($run.Thrown)] $(Get-Edge) | $(Get-Slots)" '[] blue/green | blue: blue release-c live operator-selected, green release-b standby verified'
        Assert-Like (Get-HistoryLines) '*|rollback release-c override=failed slot=blue standby=healthy status=succeeded'
        # The way back to the verified release needs no flag; the slot it leaves is no rollback target afterwards.
        $Force = $false
        $run = Invoke-TestRollback
        Assert-Like $run.Said '*Slot blue (release-c) is kept until * for diagnostics, not as a rollback target (operator-selected)*'
        Assert-Like (Invoke-TestRollback).Thrown 'Slot blue (release-c) is not a rollback target: an operator returned to it with -Force*'
    }

    Test-Case 'a deploy that failed and stayed live is recorded as failed, and its verified standby remains the way back' {
        Reset-Instance
        $script:smoke = @{ 'post-switch' = 'Injected fault: post-switch'; 'rollback-target' = 'Declared containers are running' }
        $run = Invoke-TestDeploy
        Assert-Equal "$($run.Recovery) | $(Get-Edge) | $(Get-Slots)" 'not-rolled-back blue | blue/green | blue: blue release-c live failed, green release-b standby verified'
        $script:smoke = @{}
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] green: blue release-c standby failed, green release-b live verified'
    }

    Test-Case 'a standby found down is degraded, and a rollback returns to it once it passes validation' {
        Reset-Instance
        $script:degraded = "$prefix-server-green is exited, not running"
        $run = Invoke-TestDeploy
        Assert-Equal "[$($run.Thrown)] $(Get-Slots)" '[] blue: blue release-c live verified, green release-b standby degraded'
        Assert-Like $run.Said '*Slot green (release-b) is degraded: a rollback to it is refused until its containers run again*'
        $script:degraded = ''
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] green: blue release-c standby verified, green release-b live verified'
    }

    Test-Case 'a slot state from before standings loads, and is read by its role and the history' {
        Reset-Instance -Standby 'release-a'
        $state = Get-SlotState
        foreach ($slot in 'blue', 'green') { $state.slots[$slot].Remove('standing') }
        Save-SlotState $state
        Assert-Equal (Get-Slots) 'green: blue release-a standby verified, green release-b live verified'
        if ("$(Show-SlotState 6>&1)" -match '\[') { throw "Status: $(Show-SlotState 6>&1)" }
        # A rollback whose switch was undone never reached the standby: it stays the way back.
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; status = 'failed'; recovery = 'switch-undone' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby verified, green release-b live verified'
        # The history says the standby's deploy failed and stayed: it was kept, not verified.
        $script:history.Add(@{ action = 'deploy'; release = 'release-a'; status = 'failed'; recovery = 'rollback-failed' })
        Assert-Equal (Get-Slots) 'green: blue release-a standby failed, green release-b live verified'
        Assert-Like (Invoke-TestRollback).Thrown 'Slot blue (release-a) is not a rollback target*'
        $script:history.Add(@{ action = 'rollback'; release = 'release-a'; status = 'succeeded' })
        $state.slots['blue'].role = 'candidate'
        Assert-Equal "$(Get-SlotStanding (Get-SlotState).slots['blue']) $(Get-SlotStanding $state.slots['blue'])" 'verified unverified'
        Assert-Equal "[$((Invoke-TestRollback).Thrown)] $(Get-Slots)" '[] blue: blue release-a live verified, green release-b standby verified'
    }

    # --- Invariants (G5) ---

    Test-Case 'deploys repeated over each other keep one live slot, with the routing, the state, the settings and the worker in agreement' {
        Reset-Instance
        foreach ($step in @('release-c', 'blue'), @('release-c', 'green'), @('release-d', 'blue')) {
            Assert-Equal "[$((Invoke-TestDeploy $step[0]).Thrown)]" '[]'
            Assert-AtRest $step[1] $step[0]
        }
        Assert-Equal (Get-HistoryLines) 'deploy release-c slot=blue standby=healthy status=succeeded|deploy release-c slot=green standby=healthy status=succeeded|deploy release-d slot=blue standby=healthy status=succeeded'
        $script:calls.Clear()
        $null = Invoke-SlotCleanup 6>&1
        Assert-Equal "$($script:calls -join ',') | $(Get-Slots)" ' | blue: blue release-d live verified, green release-c standby verified'
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
