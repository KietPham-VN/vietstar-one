# What happens after a failure behind the live switch. Dot-sourced by demo.ps1
# after demo/slots.ps1, whose routing, slot state and shared-service functions it uses.

# After a failure behind the switch; always throws. The previous slot is a way
# back only if it passes validation: it may be the slot whose failure the
# deploy was meant to fix. It is validated like any rollback target, through
# the preview origin, which the switch pointed at it. Then traffic returns,
# the result is verified, and only then is it reported as rolled back and the
# failed slot removed. When the previous slot fails validation, nothing is
# removed and nothing is called a rollback: traffic stays on the new slot,
# unless that slot failed a security check ($Unsafe). Then the live origin
# goes back to the previous slot anyway, which is never less safe than
# staying: called fail-closed only once Caddy is seen to serve the previous
# slot, and containment-failed otherwise. $Report.recovery keeps the outcome,
# the live slot as verified (or unknown) and each error apart.
function Undo-Switch($Report, $State, [string] $Target, [string] $Previous, [string] $Release, $Images, [string] $Kind, [string] $Failure, [string[]] $Unsafe = @()) {
    $old = $State.slots[$Previous].release
    $recovery = [ordered] @{ outcome = $null; live = $null; original = $Failure; previous = $null; rollback = $null; containment = $null; worker = $null }
    $Report['recovery'] = $recovery
    # Ends the action: the outcome in the history and the report, then the message. A history entry that cannot
    # be written (it asks the engine for the image IDs) is said in the message and never replaces it.
    $fail = {
        param([string] $Outcome, [string] $Message)
        $recovery.outcome = $Outcome; $recovery.live ??= $State.active
        # Kept, but never as the slot an instant rollback returns to.
        Save-SlotStanding $State $Target 'failed'
        $extra = @{ slot = $Target; previous = $old; report = $Report.id; status = 'failed'; recovery = $Outcome; live = $recovery.live }
        try { Add-ReleaseHistory $Kind $Release $Images $Report['backup'] $extra } catch { $Message += " The history entry could not be written: $_" }
        Add-ReportStep $Report 'rollback' 'failed' $Message
        throw $Message
    }
    # After an attempt to move traffic, the live slot is the one Caddy is seen to serve: neither $State.active nor
    # the saved slot state says where requests go. Records it, and says it.
    $served = {
        try { $recovery.live = (Get-EdgeRouting).live; "Caddy serves the live origin from slot $($recovery.live)" }
        catch { $recovery.live = 'unknown'; "which slot serves the live origin is unknown, because the routing could not be read from Caddy ($_)" }
    }
    # A switch that did not complete can leave a saved slot state that names another live slot than Caddy
    # serves. A later deploy, rollback or cleanup routes by that state first, so it must be corrected before.
    $stale = {
        $saved = (Get-SlotState)?.active
        if ($saved -and $recovery.live -notin 'unknown', $saved) {
            "The saved slot state names slot $saved as live, not slot $($recovery.live): correct what stopped the write. Before any deploy, rollback or cleanup runs, it makes the saved state follow the routing and stops (docs/deployment/blue-green.md, After an interrupted switch)."
        }
    }
    $next = "Next: task demo:status and task demo:logs show the slots; repair slot $Previous or deploy a fix (task demo:deploy), then check with task demo:smoke."
    Add-ReportStep $Report 'rollback' 'running' "Checking that slot $Previous ($old) can serve again ..."
    try { Invoke-Smoke -Port (Get-PreviewPort) -Slot $Previous -Scope rollback-target } catch { $recovery.previous = "$_" }
    $previousUnsafe = @(if ($recovery.previous) { $script:smokeUnsafe })
    if (-not $recovery.previous) {
        try {
            Add-ReportStep $Report 'rollback' 'running' "Rolling back to slot $Previous automatically ..."
            Switch-LiveSlot $State $Previous
            Update-SharedServices $State $State.slots[$Previous].images $State.keycloak
            Invoke-Smoke -Slot $Previous -Scope post-rollback
        } catch {
            $recovery.rollback = "$_"; $where = & $served; $mismatch = & $stale
            & $fail 'rollback-failed' "$Kind of $Release failed after the switch, and the automatic rollback to slot $Previous failed too: $where. Both slots are kept. Original failure: $Failure Rollback failure: $($recovery.rollback) $($mismatch ?? $next)"
        }
        $recovery.outcome = 'rolled-back'
        # The preview origin leaves the slot first: it never points at a slot that is gone.
        try { Set-EdgeRouting $Previous $Previous; Remove-Slot $State $Target } catch { Add-ReportStep $Report 'cleanup' 'failed' "Slot $Target was not removed ($_); task demo:cleanup -- -Force removes it." }
        $Report.status = 'rolled-back'
        try { Add-ReleaseHistory 'auto-rollback' $old $State.slots[$Previous].images $null @{ slot = $Previous; failed = $Release; report = $Report.id } }
        catch { Add-ReportStep $Report 'history' 'failed' "The history entry could not be written: $_" }
        throw "$Kind of $Release failed after the switch and was rolled back automatically to $old (slot $Previous). $Failure"
    }
    $errors = "Original failure: $Failure Slot $($Previous): $($recovery.previous)"
    if (-not $Unsafe.Count) {
        & $fail 'not-rolled-back' "$Kind of $Release failed after the switch and was not rolled back: slot $Previous ($old) failed its validation. Slot $Target stays live and both slots are kept. $errors $next"
    }
    try { Switch-LiveSlot $State $Previous } catch { $recovery.containment = "$_" }
    $where = & $served
    $what = "$Kind of $Release failed a security check after the switch ($($Unsafe -join ', ')) and slot $Previous ($old) failed its validation"
    if ($recovery.live -ne $Previous) {
        $unsafeNext = "Next: treat slot $Target ($Release) as unsafe and still serving. task demo:status and task demo:logs show the slots and the edge; repair slot $Previous and return to it (task demo:rollback), or deploy a fix (task demo:deploy), then check with task demo:smoke."
        & $fail 'containment-failed' "$what, and containment failed: $where. Both slots are kept. $errors Containment failure: $($recovery.containment ?? 'the switch reported none, and the routing does not show it.') $unsafeNext"
    }
    # The worker follows the traffic. A worker that did not is reported, and does not undo the containment.
    try { Update-SharedServices $State $State.slots[$Previous].images $State.keycloak } catch { $recovery.worker = "$_" }
    $mismatch = & $stale
    $notes = @(
        # The container checks cover the whole instance: whose finding it is cannot be told from the names.
        if ($previousUnsafe.Count) { "Slot $Previous failed security checks in its validation too ($($previousUnsafe -join ', ')): the container checks cover the whole instance, so these may be the same findings or its own. Inspect it before trusting it." }
        if ($recovery.containment) { "The switch did not complete: $($recovery.containment)" }
        if ($recovery.worker) { "The worker did not follow: $($recovery.worker)" }
        $mismatch ?? $next
    ) -join ' '
    & $fail 'fail-closed' "$what, so slot $Target was taken out of service: $where, which failed its validation, so the site may not answer until that slot is repaired. Both slots are kept. $errors $notes"
}

# An instant rollback that failed after its switch. The traffic already moved
# and nothing moves it back: the slot it left may be the reason for the
# rollback. Records where the traffic is, as Caddy shows it; always throws.
function Stop-SwitchedRollback($Report, $State, [string] $Slot, [string] $Previous, [string] $Failure) {
    $live = try { (Get-EdgeRouting).live } catch { 'unknown' }
    Save-SlotStanding $State $Slot 'failed'
    $where = if ($live -eq 'unknown') { 'which slot serves the live origin is unknown, because the routing could not be read from Caddy' } else { "Caddy serves the live origin from slot $live" }
    $Report['recovery'] = [ordered] @{ outcome = 'rollback-failed'; live = $live; original = $Failure; previous = $null; rollback = $null; containment = $null; worker = $null }
    $message = "Rollback to $($State.slots[$Slot].release) failed after the switch to slot $($Slot): $where. Both slots are kept. $Failure Next: task demo:status and task demo:logs show the slots; repair slot $Slot, or return to slot $Previous (task demo:rollback), then check with task demo:smoke."
    $extra = @{ slot = $Slot; previous = $State.slots[$Previous].release; report = $Report.id; status = 'failed'; recovery = 'rollback-failed'; live = $live }
    try { Add-ReleaseHistory 'rollback' $State.slots[$Slot].release $State.slots[$Slot].images $null $extra } catch { $message += " The history entry could not be written: $_" }
    throw $message
}
