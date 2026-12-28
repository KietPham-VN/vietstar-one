# The live switch and what has to hold around it (docs/deployment/blue-green.md,
# After an interrupted switch; Standby eligibility). Dot-sourced by demo.ps1
# after demo/slots.ps1, whose routing, slot state and shared-service functions it uses.
#
# Three records say which slot is live: the routing files as Caddy reads them
# (where requests go), slots.json (what the next action acts on) and the
# release in the settings (what the worker runs). A switch writes them in that
# order, so a failure or a kill between two writes leaves them apart. Only the
# first is proof, so the others are made to follow it, never the reverse:
# moving traffic to match a file would put a slot live that nothing validated.

# --- Standing: what is known of the release in a slot -----------------------------------
#
#   verified           it was live and passed what its deploy or rollback checked
#   degraded           verified, but its containers were down when traffic left it
#   unverified         it never finished that: a candidate, or a slot that an
#                      interrupted switch left live
#   failed             its deploy or rollback failed behind the switch; once it is
#                      not live it is kept for diagnostics, not as a way back
#   operator-selected  a rollback returned to it with -Force although it was none
#                      of the first two
#
# task demo:rollback returns at once to a verified standby, and to a degraded
# one that passes validation again. A slot state from before the field is read
# as it was acted on then, except where the history contradicts it: a candidate
# is unverified, any other slot is failed when the last history entry of its
# release failed, and verified otherwise.
function Get-SlotStanding($Entry) {
    if ($Entry['standing']) { return $Entry['standing'] }
    if ($Entry.role -eq 'candidate') { return 'unverified' }
    # A switch that was undone says nothing about the slot it did not reach.
    $last = @(@(Get-DemoHistory) | Where-Object { $_['release'] -ceq $Entry.release -and $_['recovery'] -cne 'switch-undone' }) | Select-Object -Last 1
    if ($last -and $last['status'] -ceq 'failed') { 'failed' } else { 'verified' }
}

# Records how a switch ended for the slot it made live and, when its containers
# were found down, for the verified slot it left. A record that cannot be saved
# is said and leaves the more cautious one in the file.
function Save-SlotStanding($State, [string] $Live, [string] $Standing, [string] $Left, [string] $Health) {
    $State.slots[$Live]['standing'] = $Standing
    if ($Left -and $Health -eq 'degraded' -and (Get-SlotStanding $State.slots[$Left]) -eq 'verified') { $State.slots[$Left]['standing'] = 'degraded' }
    try { Save-SlotState $State } catch { Write-Warning "Slot $Live could not be recorded as $Standing ($_)." }
}

# Whether a rollback may return to the standby as it is. Returns the standing
# the slot gets once it is live again; refuses a slot that is not a verified
# release unless -Force chose it, which is said and recorded.
function Assert-StandbyEligible($State, [string] $Slot) {
    $entry = $State.slots[$Slot]
    $standing = Get-SlotStanding $entry
    if ($standing -in 'verified', 'degraded') { return 'verified' }
    $why = switch ($standing) {
        'failed' { 'its deployment failed behind the switch and it is kept for diagnostics' }
        'unverified' { 'it never completed its validation as the live slot' }
        default { 'an operator returned to it with -Force and it has not been verified since' }
    }
    if (-not $Force) {
        throw "Slot $Slot ($($entry.release)) is not a rollback target: $why. task demo:rollback -- -Image <release> redeploys an earlier release into that slot, replacing it; task demo:rollback -- -Force returns to slot $Slot as it is, if it passes validation; task demo:cleanup -- -Force removes it."
    }
    Write-Warning "Returning to slot $Slot ($($entry.release)) although $why, because -Force was given. It is recorded as operator-selected."
    'operator-selected'
}

# The history entry of a change that stands. A history that cannot be written
# (it asks the engine for the image IDs) is said and never turns it into a failure.
function Add-OutcomeHistory($Report, [string] $Kind, [string] $Release, $Images, [hashtable] $Extra) {
    try { Add-ReleaseHistory $Kind $Release $Images $Report['backup'] $Extra }
    catch { Add-ReportStep $Report 'history' 'failed' "The history entry could not be written: $_" }
}

# --- The forward switch ------------------------------------------------------------------

# Makes a slot live for a deploy or a rollback. When a step of the switch fails
# (the routing write, its read-back, the slot state, the settings), the switch
# is undone: both files and the saved slot state as they were, then the routing
# read back from Caddy. Always throws then. switch-undone: Caddy serves the
# previous slot and the saved state names it, so the action can be repeated.
# switch-interrupted: that could not be established; both slots are kept, the
# live slot is the one Caddy shows or unknown, and the next deploy, rollback or
# cleanup starts from the routing (Confirm-LiveSlot).
function Invoke-LiveSwitch($Report, $State, [string] $Slot, [string] $Kind) {
    $previous = $State.active
    $entry = $State.slots[$Slot]
    $old = $State.slots[$previous].release
    $before = Get-SlotState
    try { Switch-LiveSlot $State $Slot; return } catch { $failure = "$_" }
    Add-ReportStep $Report 'switch' 'failed' $failure
    $undo = $null
    try { Set-EdgeRouting $previous $Slot; Save-SlotState $before } catch { $undo = "$_" }
    $live = try { (Get-EdgeRouting).live } catch { 'unknown' }
    $recorded = (Get-SlotState).active
    $undone = $live -eq $previous -and $recorded -eq $previous
    $outcome = if ($undone) { 'switch-undone' } else { 'switch-interrupted' }
    $Report['recovery'] = [ordered] @{ outcome = $outcome; live = $live; original = $failure; previous = $null; rollback = $undo; containment = $null; worker = $null }
    $message = if ($undone) {
        "The switch to slot $Slot ($($entry.release)) did not complete and was undone: Caddy serves the live origin from slot $previous ($old) and the saved slot state names it. Slot $Slot is kept as it was. Correct the cause, then repeat the $Kind. Switch failure: $failure"
    } else {
        $where = if ($live -eq 'unknown') { 'which slot serves the live origin is unknown, because the routing could not be read from Caddy' } else { "Caddy serves the live origin from slot $live" }
        "The switch to slot $Slot ($($entry.release)) was interrupted and could not be undone: $where, and the saved slot state names slot $recorded as live. Both slots are kept. Switch failure: $failure Undo failure: $($undo ?? 'none reported.') Next: correct the cause; task demo:status shows the slots. The next deploy, rollback or cleanup reads the routing from Caddy first: where the saved state differs, it makes the state follow the routing and stops (docs/deployment/blue-green.md, After an interrupted switch)."
    }
    $extra = @{ slot = $Slot; previous = $old; report = $Report.id; status = 'failed'; recovery = $outcome; live = $live }
    try { Add-ReleaseHistory $Kind $entry.release $entry.images $Report['backup'] $extra } catch { $message += " The history entry could not be written: $_" }
    throw $message
}

# --- Before a deploy, rollback or cleanup: the record must match the routing -------------

# No slot is removed while Caddy routes an origin to it, or while that cannot be read.
function Assert-SlotIdle([string] $Slot) {
    $seen = Get-EdgeRouting
    foreach ($origin in 'live', 'preview') {
        if ($seen[$origin] -ceq $Slot) { throw "Slot $Slot is not removed: Caddy routes the $origin origin to it." }
    }
}

# Stops unless Caddy serves the live origin from the slot the saved state names.
# Routing that cannot be read is unknown, and nothing is done on a guess. A
# preview origin that points at a slot the state does not expect (one that was
# removed, say) is pointed at the standby again, or at the live slot when there
# is none: it is loopback-only, and the edge needs a slot name in the file.
function Confirm-LiveSlot($State) {
    $recorded = $State.active
    $release = $State.slots[$recorded].release
    try { $seen = Get-EdgeRouting }
    catch {
        throw "Which slot serves the live origin is unknown: the routing could not be read from Caddy ($_). The saved slot state names slot $recorded ($release), which proves nothing about traffic. Nothing was changed. Start the instance (task demo:start) or see task demo:logs -- -Service caddy, then repeat."
    }
    if ($seen.live -cne $recorded) { Sync-SlotState $State $seen.live }
    $other = Get-OtherSlot $recorded
    $preview = if ($State.slots.Contains($other)) { $other } else { $recorded }
    if ($seen.preview -cne $preview) {
        Write-Host "The preview origin pointed at slot $($seen.preview), not at slot $preview as the slots are now: correcting it."
        Set-EdgeRouting $recorded $preview
    }
    $deployed = (Get-Settings)['release']
    if ($deployed -and $deployed -cne $release) {
        Write-Warning "The settings name $deployed as deployed, but live slot $recorded runs $($release): a switch was interrupted before it recorded the release, so the worker may still run $deployed. A deploy or rollback that completes records it again."
    }
}

# task demo:up applies the saved state in full and then routes to its slot. Where Caddy can be read and serves
# another slot, that would remove the slot traffic is on: the state follows the routing and up stops, like the other
# actions. Where Caddy cannot be read (not created yet, or stopped) up continues: it is what creates and starts it.
function Assert-UpRouting {
    $state = Get-SlotState
    if (-not $state -or -not (Test-Provisioned)) { return }
    $seen = try { Get-EdgeRouting } catch { $null }
    if ($seen -and $seen.live -cne $state.active) { Sync-SlotState $state $seen.live }
}

# Caddy serves another slot than the saved state names: an interrupted switch,
# or routing files changed by hand. Always throws. When the state holds that
# slot's release, the state is made to follow the routing (roles, then the
# worker and the settings; no traffic moves and nothing is removed), the
# history gets a reconcile entry, and the action that was asked for is not run:
# it was chosen for another state. When the state has no such slot, nothing is
# changed and the operator decides.
function Sync-SlotState($State, [string] $Live) {
    $recorded = $State.active
    $what = "Caddy serves the live origin from slot $Live, but the saved slot state names slot $recorded ($($State.slots[$recorded].release)) as live: a switch was interrupted, or the routing files were changed by hand."
    if (-not $State.slots.Contains($Live)) {
        throw "$what The state holds no release for slot $Live, so it cannot follow the routing; nothing was changed. task demo:status and task demo:logs -- -Service caddy show the instance. If slot $recorded is to serve, task demo:up applies the recorded release in full and points both origins at it (owner decision on the real DEMO)."
    }
    $entry = $State.slots[$Live]
    $State.active = $Live
    $entry.role = 'live'; $entry.retainUntil = $null
    $State.slots[$recorded].role = 'standby'
    $State.slots[$recorded].retainUntil = [DateTime]::UtcNow.AddMinutes((Get-RetainMinutes)).ToString('o')
    Save-SlotState $State
    # The settings name the release only once the worker runs it, as after a switch that completes.
    $worker = "the worker runs $($entry.release)"
    try { Update-SharedServices $State $entry.images $State.keycloak; Save-Release $entry.release (Get-ServiceImages $entry.images $State.keycloak) }
    catch { $worker = "the worker did not follow ($_), which a deploy or rollback that completes corrects" }
    $standing = Get-SlotStanding $entry
    $message = "$what The saved state now follows the routing: slot $Live ($($entry.release), $standing) is live, slot $recorded is the standby until $($State.slots[$recorded].retainUntil), and $worker. Nothing else was done, since this action was chosen for another state: check task demo:status, then repeat it. task demo:rollback returns to slot $recorded."
    $extra = @{ slot = $Live; previous = $State.slots[$recorded].release; status = 'interrupted'; recovery = 'reconciled'; live = $Live }
    try { Add-ReleaseHistory 'reconcile' $entry.release $entry.images $null $extra } catch { $message += " The history entry could not be written: $_" }
    throw $message
}
