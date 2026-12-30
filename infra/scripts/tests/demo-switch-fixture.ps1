# The fixture of demo-switch.tests.ps1 and demo-state.tests.ps1, dot-sourced after test-harness.ps1: the slot,
# switch, recovery and report functions of the DEMO script over a scratch directory. The routing files and the
# slot state are the real ones there; Caddy's view of the files, the engine, Terraform, the shared services, the
# history and the smoke test are stand-ins. The test creates $scratch and removes it.

. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo switch $([Guid]::NewGuid().ToString('N'))"
$privateDir = $scratch
$settingsFile = Join-Path $scratch 'settings.tfvars.json'
$Instance, $purpose, $prefix, $Image, $Action = 'verify', 'verify', 'vietstar-one-demo-verify', '', 'up'
$dockerArgs = @()
$containerExecutable = 'docker'
$ObserveSeconds, $RetainMinutes = -1, -1
$Force, $ConfirmContract, $UpdateKeycloak = $false, $false, $false
$scriptsDir = Join-Path $PSScriptRoot '..'
foreach ($part in 'history', 'slots', 'watch', 'switch', 'recovery', 'report') { . (Join-Path $PSScriptRoot "../demo/$part.ps1") }
# The real schema guards, for the cases that put them back in place of the stand-ins below.
$realRollbackSafe, $realMigratePlan = (Get-Item function:Assert-RollbackSafe).ScriptBlock, (Get-Item function:Get-MigratePlan).ScriptBlock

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
# its state, lists nothing when there is none, or does not answer ($script:edge 'engine down'): Caddy is in
# $script:edge ('absent': none), a slot's containers exist while the slot is in $script:containers, and every
# other container runs.
function Invoke-NativeCapture([string] $Executable, [string[]] $Arguments) {
    if ('ls' -in $Arguments) {
        if ($script:edge -eq 'engine down') { return [pscustomobject] @{ ExitCode = 125; Output = @(); Errors = @('Cannot connect to the engine') } }
        $name = [regex]::Match("$Arguments", 'name=\^(\S+)\$').Groups[1].Value
        $state = if ($name -like '*-caddy') { $script:edge } elseif ($name -match '-(?:server|web)-(blue|green)$' -and $Matches[1] -notin $script:containers) { 'absent' } else { 'running' }
        return [pscustomobject] @{ ExitCode = 0; Output = @(if ($state -ne 'absent') { "$name $state" }); Errors = @() }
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
# $script:drift: the configuration also changes a shared container (Caddy), which every blue-green step refuses.
$driftRefusal = 'This step may change only its own slot, but the plan also changes module.caddy.docker_container.caddy. Nothing was applied.'
function Invoke-Plan([switch] $Apply, $ImageOverride, $Slots, [string[]] $Allowed) {
    $script:calls.Add($(if ($Apply) { 'apply' } else { 'plan' }))
    if ($script:drift) { throw $driftRefusal }
    if ($Apply) { $script:containers = @($Slots.Keys) }
}
function Get-SlotContainers([string] $Slot) { if ($Slot -in $script:containers) { 'c1 running,c2 running' } else { '' } }
function Update-SharedServices($State, $Images, [string] $Keycloak) {
    $script:calls.Add('shared')
    if ($script:drift) { throw $driftRefusal }
    if (Get-Fault 'worker') { throw (Get-Fault 'worker') }
    $script:worker = $Images.backend
}
function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup, [hashtable] $Extra = @{}) {
    if (Get-Fault 'history') { throw (Get-Fault 'history') }
    $script:history.Add(@{ action = $Kind; release = $Release; images = $Images } + $Extra)
}
function Get-DemoHistory { $script:history }
function Read-DemoHistory { [pscustomobject] @{ Entries = @(Get-DemoHistory); Cuts = @(); Doubt = $null } }
function Test-HistoryKept { @($script:history).Count -gt 0 }
function Get-Image([string] $Release) { [ordered] @{ backend = "$Release-backend"; web = "$Release-web"; keycloak = 'kc' } }
function Get-MigratePlan { @{ compatible = $true; pending = @(); pendingContract = @(); unknown = @() } }
function Invoke-Backup { $script:calls.Add('backup'); 'backup.tar.age' }
function Get-State { @{} }
function Get-ReleaseRevision { 'test' }
function Get-ResourceSnapshot { @{} }
foreach ($name in 'Assert-Initialized', 'Assert-Image', 'Assert-RollbackSafe', 'Wait-Healthy', 'Start-LiveWatch', 'Complete-LiveWatch', 'Save-SlotLogs', 'Send-DeployNotification', 'Remove-UnusedReleaseImages') { Set-Item "function:$name" { } }
function Test-Provisioned { $true }

# Release B is live in green; -Standby or -Candidate name the release in blue.
function Reset-Instance([string] $Standby, [string] $Candidate) {
    $script:fault = @{}; $script:pending = @{}; $script:smoke = @{}; $script:degraded = ''; $script:edge = 'running'; $script:drift = $false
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
    "$($state.active): $(@($state.slots.Keys | Sort-Object | ForEach-Object { "$_ $($state.slots[$_].release) $($state.slots[$_].role) $(Get-SlotStanding $state.slots[$_] $_)" }) -join ', ')"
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
