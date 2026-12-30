# The lifecycle of an action on the slots, recorded beside them in slots.json (vietstar-docs:demo-runbook, The record of
# an action). Dot-sourced by demo/slots.ps1, whose slot state it extends.
#
# active and slots say what was applied. The optional operation object says which action is in progress or ended last:
# action (first-deployment, conversion, up, deploy, rollback, reconcile), slot, release, images, state, step, partial, startedAt, updatedAt,
# live (the live slot and its release in the record it was last written with), built, earlier (below).
#
#   pending      the intent is recorded, nothing was applied
#   applying     an apply or a migration runs, or was started
#   validating   everything is applied; the health waits and the smoke tests run
#   verified     they passed: the only transition that makes a slot verified
#   failed       a step failed and the action ended in control; step names it
#   interrupted  never written: an unfinished state while no process holds the instance's operation lock
#   reconciling  the record is brought in line with the routing (Sync-SlotState), or with a full apply that did not end
#
# partial: a full apply of task demo:up was started and none has been carried out since, so which release a container runs
# is not known from the record. It outlives a repeated up that fails before its own full apply.
# built: a full apply was carried out for the slots of this record. The step says how far this attempt came, never what an
# earlier one left: a first deployment or a conversion that is repeated after its full apply has its slots.
# earlier: the other releases that containers can still run until a full apply was carried out, with their images: those
# such an apply was started for, and the one that a conversion replaces.
# A record without operation is from before it, or of an instance on which nothing ran since: it means what it meant, and
# reading it writes nothing. The scripts from before it read active and slots, ignore the rest and write it back as it was:
# an operation whose live is not the record's was overtaken by them and does not count (Get-SlotState drops it).

# --- Reading -----------------------------------------------------------------------------

# Whether another process holds the operation lock that demo.ps1's dispatch takes. This process holds it itself in every
# action that changes the instance, so an unfinished state it reads there is what an earlier process left.
function Test-OperationRunning {
    if (Get-Variable -Name operationLock -Scope Script -ValueOnly -ErrorAction Ignore) { return $false }
    $file = Join-Path (Split-Path -Parent $privateDir) "$Instance.lock"
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    try { [IO.File]::Open($file, 'Open', 'Read', 'Read').Dispose(); $false } catch [IO.IOException] { $true }
}

function Get-OperationState($Operation) {
    if ($Operation.state -cin 'verified', 'failed') { return $Operation.state }
    if (Test-OperationRunning) { $Operation.state } else { 'interrupted' }
}

# Whether a record's operation can be read: one that cannot is a damaged record (Get-SlotState), never none.
function Test-OperationRecord($Operation) {
    $Operation -is [Collections.IDictionary] -and -not @('action', 'slot', 'release', 'state', 'step' | Where-Object { $Operation[$_] -isnot [string] -or -not $Operation[$_] }).Count
}

# The live slot and its release, as an operation is stamped with them.
function Get-LiveStamp($State) { [ordered] @{ slot = $State.active; release = $State.slots[$State.active].release } }

# Whether scripts that do not write the operation have changed what is live since it was written.
function Test-OperationOvertaken($State) {
    $stamp = $State.operation['live']
    $stamp -isnot [Collections.IDictionary] -or $stamp['slot'] -cne $State.active -or $stamp['release'] -cne $State.slots[$State.active].release
}

# The up (a first deployment and the conversion of an instance from before blue-green are one) that did not end verified; nothing where the last action was another one.
function Get-UnfinishedUp($State) {
    if (-not $State -or -not $State['operation']) { return }
    $operation = $State['operation']
    if ($operation.action -cin 'up', 'conversion', 'first-deployment' -and (Get-OperationState $operation) -cne 'verified') { $operation }
}

# Up to and including the full plan nothing of a slot changed; from the full apply on, partial says so until it ended.
$stepsBeforeSlots = 'storage-plan', 'storage-apply', 'storage-health', 'migrations', 'full-plan'

# Whether a conversion from before blue-green did not come to its full apply in any attempt: the slot of the record does not exist yet, and
# what runs, starts, stops and is backed up are the containers from before (Get-BuiltState).
function Test-ConversionWaiting($State) { $up = Get-UnfinishedUp $State; [bool] ($up -and $up.action -ceq 'conversion' -and -not $up['partial'] -and -not $up['built']) }

# Whether an up leaves out the apply of the storage: for a conversion, where that apply would replace the pod under the
# containers from before, which would serve nothing during the migrations. A full apply that stopped can have removed the
# pod, PostgreSQL or Garage already; then nothing serves, and they have to come back before anything can wait for them.
function Test-WholeApply($State) {
    if (-not (Test-Provisioned)) { return $false }
    if (-not $State -or (Test-ConversionWaiting $State)) { return $true }
    $up = Get-UnfinishedUp $State
    if (-not $up -or $up.action -cne 'conversion' -or $up['built']) { return $false }
    $there = @(Invoke-Docker container ls --all --format '{{.Names}}')
    -not (@('postgres', 'garage') | Where-Object { "$prefix-$_" -cnotin $there })
}

# The other releases that containers can still run (earlier).
function Get-EarlierReleases($Operation) { if (-not $Operation) { return }; @($Operation['earlier'] | Where-Object { $_ -is [Collections.IDictionary] -and $_['release'] }) }

# What an operation is and where it stopped, for messages.
function Format-Operation($Operation) {
    $what = switch ($Operation.action) { 'first-deployment' { 'The first deployment of' } 'up' { 'The task demo:up to' } 'conversion' { 'The conversion to blue-green slots with' } default { "The $($Operation.action) to" } }
    $state = Get-OperationState $Operation
    $how = switch ($state) { 'verified' { 'passed its checks' } 'failed' { "failed at step $($Operation.step)" } 'interrupted' { "was interrupted at step $($Operation.step)" } default { "is running ($state, step $($Operation.step))" } }
    "$what $($Operation.release) in slot $($Operation.slot) $how"
}

# A task as the operator types it for this instance.
function Get-TaskCommand([string] $Task, [string] $Options) {
    $all = @(if ($Instance -cne 'default') { "-Instance $Instance" }; if ($Options) { $Options }) -join ' '
    "task demo:$Task$(if ($all) { " -- $all" })"
}

# What completes an up that did not finish: for a first deployment the deploy, until the release was recorded in the
# settings. Without an up in the record it is a first deployment from before the lifecycle.
function Get-UpCommand([string] $Release, $Up) {
    if ((Get-Settings)['images'] -or ($Up -and $Up.action -cne 'first-deployment')) { Get-TaskCommand up } else { Get-TaskCommand deploy "-Image $Release" }
}

# What that command does. Where the live slot is another one by now (Sync-SlotState behind a full apply that did not end),
# up does not put the release of that up into it: it applies the release that is live.
function Get-UpAdvice($State, $Up) {
    $command = Get-UpCommand $Up.release $Up
    if ($Up.slot -ceq $State.active) { return "$command completes it" }
    "$command applies $($State.slots[$State.active].release), the release of live slot $($State.active), in full instead"
}

# --- What the other actions do behind an up that did not finish --------------------------

# Before a deploy, a rollback or a cleanup acts on the recorded slots: they stop where an up stopped in its full apply,
# and go on, saying so, where it stopped before it. Behind a conversion without its full apply there is no slot to go on with.
function Assert-SlotsApplied($State) {
    $up = Get-UnfinishedUp $State
    if (-not $up) { return }
    $what = Format-Operation $up
    $live = $State.slots[$State.active].release
    if ($up['partial']) {
        $back = if ($live -cne $up.release -and $up.slot -ceq $State.active) { " $(Get-TaskCommand up "-Image $live -Force") goes back to $live instead (owner decision on the real DEMO)." }
        throw "$what, and a full apply that was started has not been carried out: which release each container runs is not known from the record, and an action on the slots would rest on a guess. Nothing was changed. $(Get-TaskCommand status) shows the containers; $(Get-UpAdvice $State $up).$back"
    }
    if (Test-ConversionWaiting $State) { throw "$what, so the instance has no slots to act on yet. Nothing was changed. Correct what stopped it, then $(Get-UpAdvice $State $up)." }
    if ($up.step -cin $stepsBeforeSlots) { Write-Warning "$what, before it changed a slot: going on with the slots as they are recorded. $(Get-UpCommand $up.release $up) would complete it." }
}

# A live slot that never passed its smoke test is not made the standby of another release unasked: it would be the slot a
# rollback returns to. That is a first deployment or an up that stopped; with a second slot it is a deploy that was
# interrupted behind its switch, and the verified slot it left is the way back. An instance on which a deploy or a
# rollback stood goes on; an entry of one that failed, or of what followed it, proves no such thing.
function Assert-LiveVerified($State, [string] $Task = 'deploy') {
    $entry = $State.slots[$State.active]
    if ((Get-SlotStanding $entry $State.active) -cne 'unverified' -or @(Get-DemoHistory | Where-Object { $_['action'] -cin 'deploy', 'rollback' -and $_['status'] -cnotin 'failed', 'interrupted' }).Count) { return }
    $operation = $State['operation']
    $its = $operation -and $operation.slot -ceq $State.active
    $what = "Live slot $($State.active) ($($entry.release)) $(if ($its -and $operation.action -ceq 'first-deployment') { 'is a first deployment that ' })never passed its validation and smoke test"
    if ($its -and $operation.action -ceq 'deploy') { $what = "$(Format-Operation $operation). $what" }
    $back = @($State.slots.Keys | Where-Object { $_ -cne $State.active -and (Get-SlotStanding $State.slots[$_] $_) -cin 'verified', 'degraded' }) | Select-Object -First 1
    $next = if ($back) { "$(Get-TaskCommand rollback) returns to slot $back ($($State.slots[$back].release)), which a $Task with -Force replaces" } else { "$(Get-TaskCommand up) repeats them and completes it" }
    if (-not $Force) { throw "$what. Nothing was changed. $next; $(Get-TaskCommand $Task "-Image $Image -Force") puts it live regardless and keeps slot $($State.active) for diagnostics, not as a rollback target." }
    Write-Warning "$what. Going on regardless, because -Force was given: it is kept for diagnostics, not as a rollback target."
}

# --- Writing -----------------------------------------------------------------------------

# In whole seconds: a fraction that ends in a zero would be written shorter once the record was read, and a refused action
# leaves the record byte for byte as it was.
function Get-OperationTime { [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') }

function New-Operation([string] $Kind, [string] $Slot, [string] $Release, $Images, [string] $State, [string] $Step) {
    $now = Get-OperationTime
    [ordered] @{ action = $Kind; slot = $Slot; release = $Release; images = [ordered] @{ backend = $Images.backend; web = $Images.web; keycloak = $Images.keycloak }
        state = $State; step = $Step; partial = $false; startedAt = $now; updatedAt = $now }
}

# Moves the operation of a slot state on; it is written with the state's next save. Nothing where the state has none.
function Set-Operation($State, [string] $To, [string] $Step) {
    if (-not $State['operation']) { return }
    $State.operation.state = $To
    if ($Step) { $State.operation.step = $Step }
    $State.operation.updatedAt = Get-OperationTime
}

# The record of the up that runs in this process, and the one it saves once its full apply was carried out.
$script:upRecord = $null
$script:upApplied = $null

# The one-slot state of an up. What up applies is unverified until its checks passed; a live slot whose release stays
# keeps any other standing: up says nothing about a release that failed or that an operator chose.
function New-UpState([string] $Slot, [string] $Release, $Images) {
    $old = (Get-SlotState)?.slots
    $new = New-SlotState $Slot $Release $Images (Get-KeycloakImage $Images)
    $same = $old -and $old.Contains($Slot) -and $old[$Slot].release -ceq $Release -and -not (Test-FirstDeploymentUnfinished)
    $new.slots[$Slot].standing = if ($same) { Get-SlotStanding $old[$Slot] $Slot } else { 'unverified' }
    $new
}

# Runs the steps of task demo:up with their record. An instance that has a slot state keeps its active and slots until
# the full apply was carried out; one without gets its state first, because a first deployment that did not
# finish is recognised by it.
function Invoke-UpOperation([string] $Slot, [string] $Release, $Images, [scriptblock] $Steps) {
    $kept = Get-SlotState
    $earlier = Get-UnfinishedUp $kept
    $settings = Get-Settings
    $converts = if ($kept) { $earlier -and $earlier.action -ceq 'conversion' } else { Test-Provisioned }
    $first = if ($converts -or ($kept -and (Test-DeployedBefore $kept))) { $false } else { -not ($settings['images'] -or $settings['release'] -or $settings['image']) -or ($earlier -and $earlier.action -ceq 'first-deployment') }
    $script:upApplied = New-UpState $Slot $Release $Images
    $script:upRecord = $kept ?? $script:upApplied
    $partial = [bool] ($earlier -and $earlier['partial'])
    $standing = $script:upApplied.slots[$Slot].standing
    $operation = New-Operation $(if ($first) { 'first-deployment' } elseif ($converts) { 'conversion' } else { 'up' }) $Slot $Release $Images $(if ($partial) { 'reconciling' } else { 'pending' }) 'storage-plan'
    $operation.partial = $partial
    # A record without an operation is of slots that were applied, unless it is all that a first deployment left.
    $operation['built'] = [bool] ($kept -and $(if ($earlier) { $earlier['built'] } else { -not (Test-FirstDeploymentUnfinished) }))
    $others = @(Get-EarlierReleases $earlier) + @(
        if ($partial) { [ordered] @{ release = $earlier.release; images = $earlier['images'] } }
        if ($converts -and -not $kept -and $settings['release']) { [ordered] @{ release = $settings.release; images = $settings['images'] } })
    if ($others.Count) { $operation['earlier'] = @($others | Group-Object { $_['release'] } | ForEach-Object { $_.Group[0] }) }
    $script:upRecord['operation'] = $operation
    try {
        Save-SlotState $script:upRecord
        & $Steps
        if ($standing -ceq 'unverified') { $script:upRecord.slots[$Slot].standing = 'verified' }
        Set-Operation $script:upRecord 'verified'
        Save-SlotState $script:upRecord
    } catch {
        # Written over whatever the step left. Where that fails too, the unfinished state in the file says the same.
        $failure = $_
        $script:upApplied.slots[$Slot].standing = $standing
        Set-Operation $script:upRecord 'failed'
        try { Save-SlotState $script:upRecord } catch { Write-Warning "That the action failed at step $($operation.step) could not be recorded ($_)." }
        throw $failure
    } finally { $script:upRecord = $null; $script:upApplied = $null }
}

# The next step of up, recorded before it begins; $Says is what the operator reads.
function Enter-UpStep([string] $Step, [string] $State, [string] $Says) {
    Set-Operation $script:upRecord $State $Step
    Save-SlotState $script:upRecord
    if ($Says) { Write-Host $Says }
}

# Called by Invoke-Plan between a plan and its apply: a plan that failed changed nothing, an apply may have.
function Start-UpApply {
    if (-not $script:upRecord) { return }
    $step = $script:upRecord.operation.step -replace '-plan$', '-apply'
    if ($step -ceq 'full-apply') { $script:upRecord.operation.partial = $true }
    Enter-UpStep $step 'applying'
}

# The full apply was carried out: the slots are what up applied, not verified yet, and the settings name the release.
function Save-UpApplied([string] $Release, $Images) {
    $script:upApplied['operation'] = $script:upRecord.operation
    $script:upApplied.operation.partial = $false
    $script:upApplied.operation['built'] = $true
    $script:upApplied.operation.Remove('earlier')
    $script:upRecord = $script:upApplied
    Enter-UpStep 'routing' 'validating'
    Save-Release $Release $Images
}
