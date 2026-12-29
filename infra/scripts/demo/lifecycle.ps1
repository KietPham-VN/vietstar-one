# The lifecycle of an action on the slots, recorded beside them in slots.json (vietstar-docs:demo-runbook, The record of
# an action). Dot-sourced by demo/slots.ps1, whose slot state it extends.
#
# active and slots say what was applied. The optional operation object says which action is in progress or ended last:
# action (first-deployment, up, deploy, rollback, reconcile), slot, release, images, state, step, partial, startedAt, updatedAt.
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
# A record without operation is from before it, or of an instance on which nothing ran since: it means what it meant, and
# reading it writes nothing. The scripts from before it read active and slots and ignore the rest.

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

# The up (a first deployment is one) that did not end verified; nothing where the last action was another one.
function Get-UnfinishedUp($State) {
    if (-not $State -or -not $State['operation']) { return }
    $operation = $State['operation']
    if ($operation.action -cin 'up', 'first-deployment' -and (Get-OperationState $operation) -cne 'verified') { $operation }
}

# Up to and including the full plan nothing of a slot changed; from the full apply on, partial says so until it ended.
$stepsBeforeSlots = 'storage-plan', 'storage-apply', 'storage-health', 'migrations', 'full-plan'

# What an operation is and where it stopped, for messages.
function Format-Operation($Operation) {
    $what = switch ($Operation.action) { 'first-deployment' { 'The first deployment of' } 'up' { 'The task demo:up to' } default { "The $($Operation.action) to" } }
    $state = Get-OperationState $Operation
    $how = switch ($state) { 'verified' { 'passed its checks' } 'failed' { "failed at step $($Operation.step)" } 'interrupted' { "was interrupted at step $($Operation.step)" } default { "is running ($state, step $($Operation.step))" } }
    "$what $($Operation.release) in slot $($Operation.slot) $how"
}

# A task as the operator types it for this instance.
function Get-TaskCommand([string] $Task, [string] $Options) {
    $all = @(if ($Instance -cne 'default') { "-Instance $Instance" }; if ($Options) { $Options }) -join ' '
    "task demo:$Task$(if ($all) { " -- $all" })"
}

# What completes an up that did not finish: the deploy, until the release was recorded in the settings.
function Get-UpCommand([string] $Release) { if ((Get-Settings)['images']) { Get-TaskCommand up } else { Get-TaskCommand deploy "-Image $Release" } }

# --- What the other actions do behind an up that did not finish --------------------------

# Before a deploy, a rollback or a cleanup acts on the recorded slots: they stop where an up stopped in its full apply,
# and go on, saying so, where it stopped before it.
function Assert-SlotsApplied($State) {
    $up = Get-UnfinishedUp $State
    if (-not $up) { return }
    $what = Format-Operation $up
    $live = $State.slots[$State.active].release
    if ($up['partial']) {
        $back = if ($live -cne $up.release) { " $(Get-TaskCommand up "-Image $live -Force") goes back to $live instead (owner decision on the real DEMO)." }
        throw "$what, and a full apply that was started has not been carried out: which release each container runs is not known from the record, and an action on the slots would rest on a guess. Nothing was changed. $(Get-TaskCommand status) shows the containers; $(Get-UpCommand $up.release) completes it.$back"
    }
    if ($up.step -cin $stepsBeforeSlots) { Write-Warning "$what, before it changed a slot: going on with the slots as they are recorded. $(Get-UpCommand $up.release) would complete it." }
}

# A first deployment that never passed its smoke test is not made the standby of another release unasked: it would
# be the slot a rollback returns to. Its slot is unverified and nothing was recorded in the history.
function Assert-LiveVerified($State) {
    $entry = $State.slots[$State.active]
    if ((Get-SlotStanding $entry $State.active) -cne 'unverified' -or (Test-HistoryKept)) { return }
    $what = "Live slot $($State.active) ($($entry.release)) is a first deployment that never passed its validation and smoke test"
    if (-not $Force) { throw "$what. Nothing was changed. $(Get-TaskCommand up) repeats them and completes it; $(Get-TaskCommand deploy "-Image $Image -Force") deploys regardless and keeps slot $($State.active) for diagnostics, not as a rollback target." }
    Write-Warning "$what. Deploying regardless, because -Force was given: it is kept for diagnostics, not as a rollback target."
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
    $first = if ($kept -and (Test-DeployedBefore $kept)) { $false } else { -not ($settings['images'] -or $settings['release'] -or $settings['image']) -or ($earlier -and $earlier.action -ceq 'first-deployment') }
    $script:upApplied = New-UpState $Slot $Release $Images
    $script:upRecord = $kept ?? $script:upApplied
    $partial = [bool] ($earlier -and $earlier['partial'])
    $standing = $script:upApplied.slots[$Slot].standing
    $operation = New-Operation $(if ($first) { 'first-deployment' } else { 'up' }) $Slot $Release $Images $(if ($partial) { 'reconciling' } else { 'pending' }) 'storage-plan'
    $operation.partial = $partial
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
    $script:upRecord = $script:upApplied
    Enter-UpStep 'routing' 'validating'
    Save-Release $Release $Images
}
