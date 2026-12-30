#Requires -Version 7.4
# Acceptance: two attempts in a row, for every action that applies in full (a first deployment, a conversion from before
# blue-green, an up to another release) and every pair of steps they stop at. The second attempt runs the command that the
# status named after the first. Behind each pair the rules are held against the engine stand-in, not against the record:
#   status   writes nothing, names a command that completes it, and says of slots and containers only what is so
#   backup   reaches PostgreSQL where the pod, PostgreSQL and Garage exist
#   stop     leaves nothing running; start then runs every container there was
#   the named command completes: the release that was asked for is live and verified, and nothing else is left
# A first attempt is made once and copied for each second one, and a world that an earlier pair left is not checked again.
# The scripts are demo.ps1's own over the engine and Terraform stand-ins of acceptance-fixture.ps1.
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-lifecycle-pairs.tests.ps1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'acceptance-lifecycle-fixture.ps1')

$kinds = [ordered] @{
    'first-deployment' = @{ New = { Reset-Acceptance }; Action = 'deploy'; Release = $releaseA; First = 'the storage plan' }
    'conversion' = @{ New = { New-InstanceBeforeSlots }; Action = 'up'; Release = $releaseB; First = 'the wait for PostgreSQL' }
    'up' = @{ New = { New-RunningInstance }; Action = 'up'; Release = $releaseC; First = 'the storage plan'; Force = $true }
}
$releaseOf = @{}
foreach ($release in $releaseA, $releaseB, $releaseC) { foreach ($image in (Get-ImageTags $release).Values) { $releaseOf[$image] = $release } }

# Sets the fault of a step by what the record says when it is reached, so that it does not depend on what ran before it.
function Set-StepFault([string] $Step) {
    if ($Step -eq 'the routing after the apply') { $fx.caddyRead = { if ((Get-Content -LiteralPath $slotStateFile -Raw) -match '"step": *"routing"') { @{ Exit = 1; Out = @(); Err = 'exec failed' } } }; return }
    & $upSteps[$Step] 0
}
# The full apply is the first one of a conversion that has no slots yet, and the second one otherwise.
$startApply = ${function:Start-UpApply}
function Start-UpApply {
    & $startApply
    if ($fx.interrupt -and $script:upRecord.operation.step -ceq 'full-apply') { $fx.interrupt.Apply = $fx.applies + 1 }
}
# One attempt that stops at the step; $false where nothing was left for the step to stop, and it completed.
function Invoke-Attempt([string] $Step, [string] $Action, [string] $Release, [bool] $Forced, [bool] $Killed) {
    Set-StepFault $Step
    if ($fx.interrupt) { $fx.interrupt.Apply = -1 }
    $script:killed = $Killed
    try { $run = Invoke-DemoAction $Action $Release -Forced:$Forced } finally { $script:killed = $false; Clear-UpFault }
    if (-not $run.Thrown) { return $false }
    $recorded = $recordedStep[$Step] -replace ' partial$'
    if ((Get-SlotState).operation.step -cne $recorded) { throw "the attempt stopped at $((Get-SlotState).operation.step), not at $($recorded): $($run.Thrown)" }
    $true
}
# The command that the status names as the one that completes the action: its task and its release.
function Get-NamedCommand([string] $Said) {
    if ($Said -notmatch "task demo:(up|deploy) -- -Instance $Instance(?: -Image (\S+))? completes it") { throw "no command that completes it: $Said" }
    $Matches[1]; "$($Matches[2])"
}
function Get-Names([string] $Status = '*') { @($fx.containers.Values | Where-Object Status -Like $Status | ForEach-Object { $_.Name.Substring($prefix.Length + 1) } | Sort-Object) -join ',' }

# What is wrong in what the status says, by the containers there are.
function Get-FalseClaims([string] $Said) {
    $state = Get-SlotState
    $slot = $state.active
    $runs = @(foreach ($role in 'server', 'web') { $container = $fx.containers["$prefix-$role-$slot"]; if ($container) { $releaseOf[$container.Image] } else { 'nothing' } }) | Select-Object -Unique
    # The worker follows a full apply too, and can be all that one changed before it stopped.
    $worker = if ($fx.containers["$prefix-worker"]) { $releaseOf[$fx.containers["$prefix-worker"].Image] } else { 'nothing' }
    if ($Said -match 'No slot was applied yet') { if ($worker -ceq $state.operation.release) { "no slot was applied, but the worker runs $worker" } }
    elseif ("$(@(@($runs) + $worker | Select-Object -Unique))" -cne $state.slots[$slot].release -and $Said -notmatch 'By the engine: ') { "nothing of the containers, but slot $slot runs $runs and the worker $worker, not $($state.slots[$slot].release)" }
    if ($Said -match 'No slot was applied yet' -and "$runs" -ne 'nothing') { "no slot was applied, but slot $slot runs $runs" }
    if ($Said -match 'the slots are as shown above' -and "$runs" -cne $state.slots[$slot].release) { "slot $slot is as shown above ($($state.slots[$slot].release)), but it runs $runs" }
    if ($Said -match '(\S+) is applied and has not passed' -and "$runs" -cne $Matches[1]) { "$($Matches[1]) is applied, but slot $slot runs $runs" }
    if ($Said -match 'By the engine: (.*?)\. Look at') {
        foreach ($claim in $Matches[1] -split '; ') {
            $name, $what = $claim -split ' ', 2
            $container = $fx.containers["$prefix-$name"]
            $truth = if ($container) { "holds $($releaseOf[$container.Image]) ($($container.Status))" } else { 'does not exist' }
            if ($what -cne $truth) { "$name $what, but it $truth" }
        }
    } elseif ($state.operation.partial) { 'a partial apply without its containers' }
}

# The stand-in's world and the files of the instance, to go on from the same point again.
function Copy-Fake($Value) {
    if ($Value -is [Collections.IDictionary]) {
        $copy = if ($Value -is [Collections.Specialized.OrderedDictionary]) { [ordered] @{} } else { @{} }
        foreach ($key in $Value.Keys) { $copy[$key] = Copy-Fake $Value[$key] }
        return $copy
    }
    if ($Value -is [Collections.Generic.List[string]]) { return , [Collections.Generic.List[string]]::new($Value) }
    if ($Value -is [Collections.Generic.List[hashtable]]) { return , [Collections.Generic.List[hashtable]]::new() }
    $Value
}
# On Windows a copy inherits its parent's access rules; the scripts refuse a state directory that is not the user's alone.
function Copy-Files([string] $From, [string] $To) {
    Copy-Item -LiteralPath $From -Destination $To -Recurse
    if (-not $IsWindows) { return }
    foreach ($item in @(Get-Item -LiteralPath $From) + @(Get-ChildItem -LiteralPath $From -Recurse -Force)) {
        $rules = [IO.FileSystemAclExtensions]::GetAccessControl($item)
        if (-not $rules.AreAccessRulesProtected) { continue }
        $copy = Get-Item -LiteralPath (Join-Path $To ([IO.Path]::GetRelativePath($From, $item.FullName))) -Force
        $own = if ($item.PSIsContainer) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
        $own.SetSecurityDescriptorSddlForm($rules.GetSecurityDescriptorSddlForm('Access'), 'Access')
        [IO.FileSystemAclExtensions]::SetAccessControl($copy, $own)
    }
}
function Save-World { $files = Join-Path $acceptanceScratch "world $([Guid]::NewGuid().ToString('N'))"; Copy-Files $stateBase $files; $fx.plans = @{}; @{ Files = $files; Fake = Copy-Fake $fx } }
function Restore-World($World) { Remove-Item -LiteralPath $stateBase -Recurse -Force; Copy-Files $World.Files $stateBase; $script:fx = Copy-Fake $World.Fake }
# All that the rules depend on: the record without its times, the settings, and the containers.
function Get-WorldKey {
    "$((Get-Content -LiteralPath $slotStateFile -Raw) -replace '"(startedAt|updatedAt|since|retainUntil)": "[^"]*"') $(Get-Content -LiteralPath $settingsFile -Raw) $(Test-HistoryKept) $(@($fx.containers.Values | ForEach-Object { "$($_.Name) $($_.Image) $($_.Status)" }) -join ',')"
}

function Assert-Completed([string] $Release) {
    Assert-Equal "$(Get-SlotSummary) $(Get-CaddyView) $(Get-OperationState (Get-SlotState).operation) $(Get-Names)" "blue: blue $Release live verified blue/blue verified app,caddy,garage,keycloak,postgres,server-blue,web-blue,worker"
}
# The rules, in the world that two attempts left.
function Assert-Rules([string] $Release) {
    $bytes = Get-RecordBytes
    $status = Invoke-DemoAction 'status'
    Assert-Done $status 'status'
    if ((Get-RecordBytes) -cne $bytes) { throw 'the status wrote the record' }
    $wrong = @(Get-FalseClaims $status.Said)
    if ($wrong.Count) { throw "the status says that $($wrong -join '; ')" }
    $task, $image = Get-NamedCommand $status.Said
    $there = Get-Names
    if (@('app', 'postgres', 'garage' | Where-Object { $there -split ',' -cnotcontains $_ }).Count -eq 0) {
        $said = try { "$(Invoke-ScratchBackup)" } catch { "$_" }
        if ($said -cne "reached $prefix-postgres") { throw "the backup: $said" }
    }
    Assert-Done (Invoke-DemoAction 'stop') 'stop'
    Assert-Equal (Get-Names 'running') ''
    Assert-Done (Invoke-DemoAction 'start') 'start'
    Assert-Equal (Get-Names 'running') $there
    Assert-Done (Invoke-DemoAction $task $image) "task demo:$task $image"
    Assert-Completed $Release
}

function Invoke-Pg($State, [string] $Container) { throw "reached $Container" }
try {
    foreach ($kind in $kinds.Keys) {
        Test-Case "every pair of stopped attempts keeps the rules: $kind" {
            $how = $kinds[$kind]
            $steps = @($upSteps.Keys); $steps = @($steps[$steps.IndexOf($how.First)..($steps.Count - 1)])
            # Behind an apply that was carried out, the next one has nothing to change and cannot be stopped between changes.
            $applied = $steps.IndexOf('the routing after the apply')
            $failed = [Collections.Generic.List[string]]::new()
            $pairs, $seen = 0, [Collections.Generic.HashSet[string]]::new()
            foreach ($first in $steps) {
                & $how.New
                if (-not (Invoke-Attempt $first $how.Action $how.Release ([bool] $how['Force']) ($steps.IndexOf($first) % 2))) { throw "$($first): the first attempt completed." }
                $task, $image = Get-NamedCommand (Invoke-DemoAction 'status').Said
                $world = Save-World
                foreach ($second in $steps) {
                    $pairs++
                    Restore-World $world
                    try {
                        if (-not (Invoke-Attempt $second $task $image $false ($steps.IndexOf($second) % 2 -eq 0))) { if (-not ($second -like 'the full apply, *' -and $steps.IndexOf($first) -ge $applied)) { throw 'the second attempt was not stopped' }; Assert-Completed $how.Release }
                        elseif ($seen.Add((Get-WorldKey))) { Assert-Rules $how.Release }
                    } catch { $failed.Add("$first, then $($second): $_") }
                }
            }
            Write-Host "  $kind`: $pairs pairs left $($seen.Count) worlds."
            if ($failed.Count) { throw "$($failed.Count) of $pairs pairs: $(@($failed | Select-Object -First 5) -join ' || ')" }
        }
    }
} finally { Complete-Acceptance }
Complete-TestRun
