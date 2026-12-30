# The live switch and what has to hold around it (vietstar-docs:blue-green,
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
#   outcome-unknown    read from the history: a line of it was cut after the last entry that says
#                      it stood, and may have been its failure. Recorded only for a slot that a
#                      reconcile makes live (Sync-SlotState); a deploy or rollback replaces it
#
# task demo:rollback returns at once to a verified standby, and to a degraded
# one that passes validation again. A slot state from before the field is read
# as it was acted on then, except where the history contradicts it: a candidate
# is unverified, any other slot is failed when the last history entry of its
# release failed, and verified otherwise. A recorded 'verified' is held against the history the same way: a
# rollback that failed behind its switch writes 'failed' to the state and then to the history, and where the first
# write failed the second is what keeps the slot from being a rollback target. With $Slot, only entries about that
# slot count (an entry from before the field counts for any). A line that was cut puts a verified and a
# degraded standby in doubt alike (Test-OutcomeLost), but not the live slot: it serves, and nothing chooses it.
function Get-SlotStanding($Entry, [string] $Slot) {
    if ($Entry['standing'] -and $Entry['standing'] -cnotin 'verified', 'degraded') { return $Entry['standing'] }
    if (-not $Entry['standing'] -and $Entry.role -eq 'candidate') { return 'unverified' }
    $history = Read-DemoHistory
    $last = @($history.Entries | Where-Object { $_['release'] -ceq $Entry.release -and (Test-SwitchReached $_) -and (-not $Slot -or -not $_['slot'] -or $_['slot'] -ceq $Slot) }) | Select-Object -Last 1
    if ($last -and $last['status'] -ceq 'failed' -and $Entry['standing'] -cne 'degraded') { return 'failed' }
    if ($Entry['role'] -cne 'live' -and (Test-OutcomeLost $history $Entry.release $Slot)) { return 'outcome-unknown' }
    $Entry['standing'] ?? 'verified'
}

# A switch that was undone, or interrupted while Caddy was not seen on the slot, says nothing about the slot it
# did not reach, nor about the release in it.
function Test-SwitchReached($Entry) { $Entry['recovery'] -cne 'switch-undone' -and ($Entry['recovery'] -cne 'switch-interrupted' -or $Entry['live'] -ceq $Entry['slot']) }

# Records how a switch ended for the slot it made live and, when its containers
# were found down, for the verified slot it left. A record that cannot be saved
# is said and leaves the more cautious one in the file.
function Save-SlotStanding($State, [string] $Live, [string] $Standing, [string] $Left, [string] $Health) {
    $State.slots[$Live]['standing'] = $Standing
    Set-Operation $State $(if ($Standing -ceq 'failed') { 'failed' } else { 'verified' })
    if ($Left -and $Health -eq 'degraded' -and (Get-SlotStanding $State.slots[$Left] $Left) -eq 'verified') { $State.slots[$Left]['standing'] = 'degraded' }
    try { Save-SlotState $State } catch { Write-Warning "Slot $Live could not be recorded as $Standing ($_)." }
}

# Whether a rollback may return to the standby as it is. Returns the standing
# the slot gets once it is live again; refuses a slot that is not a verified
# release unless -Force chose it, which is said and recorded.
function Assert-StandbyEligible($State, [string] $Slot) {
    $entry = $State.slots[$Slot]
    $standing = Get-SlotStanding $entry $Slot
    if ($standing -in 'verified', 'degraded') { return 'verified' }
    $why = switch ($standing) {
        'failed' { 'its deployment failed behind the switch and it is kept for diagnostics' }
        'unverified' { 'it never completed its validation as the live slot' }
        'outcome-unknown' { "$outcomeLost (task demo:history -- -Repair shows the line, or the repair that took it out)" }
        default { 'an operator returned to it with -Force and it has not been verified since' }
    }
    if (-not $Force) {
        throw "Slot $Slot ($($entry.release)) is not a rollback target: $why. task demo:rollback -- -Image <release> redeploys an earlier release into that slot, replacing it; task demo:rollback -- -Force returns to slot $Slot as it is, if it passes validation; task demo:cleanup -- -Force removes it."
    }
    Write-Warning "Returning to slot $Slot ($($entry.release)) although $why, because -Force was given. It is recorded as operator-selected."
    'operator-selected'
}

# Why a release that has not stood since a line of the history was cut is no rollback target (Test-OutcomeLost).
$outcomeLost = 'a line of the history was cut after the last entry that says it stood, and may have recorded its failure'

# The history entry a rollback redeploys when there is no standby: the last one that stood (neither failed nor
# interrupted) of another release than the live one. A release is held to its latest outcome, as a standby is:
# an entry that stood proves nothing once the release failed behind a switch afterwards (status failed), was
# left live by an interrupted switch (interrupted), or failed while live and was rolled back automatically, which
# only the 'failed' field of the auto-rollback entry of the other release records. Such a release is passed
# over, with a warning that names it and the reason, for the last release before it that stood; a later entry
# of it that stood makes it a target again. So is one that has not stood since a line that a repair took out of
# the history (demo/history-repair.ps1): the line may have recorded its failure. Where none is left the rollback stops, and nothing was changed.
# -Force takes the last entry regardless, which is said and returned as 'override' for the history;
# -Image names a release and does not come here.
function Get-RollbackEntry([string] $Current) {
    $read = Read-DemoHistory
    $history = $read.Entries
    # A line that was cut may be the failure of a release whose earlier entry stood: nothing is chosen over it unasked.
    if ($read.Cuts.Count) {
        throw "A line of the history is not an entry (a write that was cut), so what it recorded, possibly a failure, is not known and no release is chosen from the history, with -Force either. Nothing was changed. task demo:rollback -- -Image <release> redeploys the release it names. task demo:history -- -Repair shows the line and what taking it out of the history would do."
    }
    $ruled = [ordered] @{}
    foreach ($entry in $history) {
        $report = if ($entry['report']) { " (report $($entry['report']))" }
        if ($entry['failed']) { $ruled[$entry['failed']] = @('failed', "it failed while live and was rolled back automatically$report") }
        if (-not $entry['release']) { continue }
        if ($entry['status'] -cnotin 'failed', 'interrupted') { $ruled.Remove($entry['release']) }
        elseif ($entry['status'] -ceq 'interrupted') {
            # A reconcile onto a slot that was verified before (the entry says so) changes nothing about its release.
            if ($entry['standing'] -cnotin 'verified', 'degraded') { $ruled[$entry['release']] = @('unverified', "an interrupted switch left it live and nothing verified it since$report") }
        }
        elseif (Test-SwitchReached $entry) { $ruled[$entry['release']] = @('failed', "its last $($entry['action']) failed behind the switch ($($entry['recovery']))$report") }
    }
    $ruled.Remove($Current)
    $stood = @($history | Where-Object { $_['images'] -and $_['release'] -cne $Current -and (Test-EntryStood $_) })
    [array]::Reverse($stood)
    foreach ($entry in $stood) {
        if (-not $ruled.Contains($entry['release']) -and (Test-OutcomeLost $read $entry['release'])) { $ruled[$entry['release']] = @('outcome-unknown', $outcomeLost) }
    }
    $chosen = $stood | Where-Object { $Force -or -not $ruled.Contains($_['release']) } | Select-Object -First 1
    if (-not $chosen) {
        if (-not $ruled.Count) { throw 'No earlier release in the history. Pass -Image <repo>:sha-<commit>.' }
        $forced = @($stood | Where-Object { $ruled.Contains($_['release']) } | Select-Object -First 1 | ForEach-Object { "; task demo:rollback -- -Force redeploys $($_['release']) regardless" })
        throw "No earlier release in the history is a rollback target: $(@($ruled.Keys | ForEach-Object { "$_ is not, because $($ruled[$_][1])" }) -join '; '). Nothing was changed. task demo:rollback -- -Image <release> redeploys the release it names$forced; or deploy a fix (task demo:deploy)."
    }
    $release = $chosen['release']
    $chosen['override'] = $null
    if ($ruled.Contains($release)) {
        Write-Warning "Redeploying $release although $($ruled[$release][1]), because -Force was given."
        $chosen['override'] = $ruled[$release][0]
        return $chosen
    }
    foreach ($entry in $stood) {
        if ($entry['release'] -ceq $release) { break }
        if (-not $ruled.Contains($entry['release'])) { continue }
        Write-Warning "$($entry['release']) is not a rollback target: $($ruled[$entry['release']][1]). Rolling back to $release, the last release before it that stood; task demo:rollback -- -Image $($entry['release']) (or -Force) redeploys it regardless."
        $ruled.Remove($entry['release'])
    }
    $chosen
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
    Set-Operation $State 'validating' 'live'
    try { Switch-LiveSlot $State $Slot; return } catch { $failure = "$_" }
    if ($State['operation']) { $before['operation'] = $State.operation; Set-Operation $before 'failed' 'switch' }
    Add-ReportStep $Report 'switch' 'failed' $failure
    $undo = $null
    try { Set-EdgeRouting $previous $Slot; Save-SlotState $before } catch { $undo = "$_" }
    $live = try { (Get-EdgeRouting).live } catch { 'unknown' }
    # A state that cannot be read back is not the switch's failure: that one is kept, and nothing is assumed.
    $recorded = try { (Get-SlotState).active } catch { $undo = "$undo The saved slot state could not be read back: $_".Trim(); 'unknown' }
    $undone = $live -eq $previous -and $recorded -eq $previous
    $outcome = if ($undone) { 'switch-undone' } else { 'switch-interrupted' }
    $Report['recovery'] = [ordered] @{ outcome = $outcome; live = $live; original = $failure; previous = $null; rollback = $undo; containment = $null; worker = $null }
    $message = if ($undone) {
        "The switch to slot $Slot ($($entry.release)) did not complete and was undone: Caddy serves the live origin from slot $previous ($old) and the saved slot state names it. Slot $Slot is kept as it was. Correct the cause, then repeat the $Kind. Switch failure: $failure"
    } else {
        $where = if ($live -eq 'unknown') { 'which slot serves the live origin is unknown, because the routing could not be read from Caddy' } else { "Caddy serves the live origin from slot $live" }
        "The switch to slot $Slot ($($entry.release)) was interrupted and could not be undone: $where, and the saved slot state names slot $recorded as live. Both slots are kept. Switch failure: $failure Undo failure: $($undo ?? 'none reported.') Next: correct the cause; task demo:status shows the slots. The next deploy, rollback or cleanup reads the routing from Caddy first: where the saved state differs, it makes the state follow the routing and stops (vietstar-docs:blue-green, After an interrupted switch)."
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
# An action that puts another release live ($Task) is refused behind an unproven live slot before anything is written.
function Confirm-LiveSlot($State, [string] $Task) {
    $recorded = $State.active
    $release = $State.slots[$recorded].release
    try { $seen = Get-EdgeRouting }
    catch {
        throw "Which slot serves the live origin is unknown: the routing could not be read from Caddy ($_). The saved slot state names slot $recorded ($release), which proves nothing about traffic. Nothing was changed. Start the instance (task demo:start) or see task demo:logs -- -Service caddy, then repeat."
    }
    if ($seen.live -cne $recorded) { Sync-SlotState $State $seen.live }
    if ($Task) { Assert-LiveVerified $State $Task }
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

# A blue-green instance whose slot state file was lost is not an instance from before blue-green: converting it
# would apply slot blue alone over whatever serves. Slot containers without a state stop the action.
function Assert-SlotStateKept {
    $found = @($slotNames | Where-Object { Get-SlotContainers $_ })
    if (-not $found.Count) { return }
    throw "Instance '$Instance' has slot containers (slot $($found -join ', ')) but no slot state file ($slotStateFile): its record was lost, and it is not an instance from before blue-green. Nothing was changed. Restore the file from a copy of the state directory (owner decision); until then task demo:status and task demo:logs -- -Service caddy show what runs, and the actions that act on the slots stop on the missing record."
}

# The containers task demo:logs reads. A slot state that cannot be read hides which slot is live, not the shared
# services, and their logs (Caddy's first) are what shows the instance then: they are named without it. A slot's
# own services are named from the state, so they stop on one that is damaged.
function Get-LogTargets([string] $Name) {
    if ($Name -eq 'test-mailbox') { return "$prefix-mailpit" }
    $shared = Get-SharedContainerNames
    if ($Name -and $shared.Contains($Name)) { return $shared[$Name] }
    try { $names = Get-ContainerNames; $order = Get-ServiceOrder }
    catch {
        if ($Name) { throw }
        Write-Warning "$_ The logs of the shared services follow; a slot's own are read with the engine."
        return @($shared.Values)
    }
    if ($Name) { $names[$Name] } else { @($order | ForEach-Object { $names[$_] }) }
}

# What the engine says of a container: 'absent', or its state in the engine's words (running, exited, created,
# paused, restarting ...). It is asked for a list: an empty one is the engine's own answer that there is no such
# container, while an inspect that fails does not say why it failed. Throws when the engine does not answer.
function Get-ContainerState([string] $Name) {
    $read = Invoke-NativeCapture $containerExecutable ($dockerArgs + @('container', 'ls', '--all', '--filter', "name=^$Name`$", '--format', '{{.Names}} {{.State}}'))
    if ($read.ExitCode -ne 0) { throw "The container engine did not say whether $Name exists (exit $($read.ExitCode)$(if ($read.Errors.Count) { "; $($read.Errors -join ' ')" }))." }
    $row = @($read.Output | Where-Object { ("$_".Trim() -split '\s+')[0] -ceq $Name }) | Select-Object -First 1
    if (-not $row) { return 'absent' }
    # A row without a state is a state the engine did not name: empty, which no caller takes for one it knows.
    (@("$row".Trim() -split '\s+', 2) + '')[1].ToLowerInvariant()
}

# The slot the routing file on the host names as live; nothing when there is no file or it names no slot. It is
# what a Caddy that does not run will read when it starts, and it proves nothing about traffic.
function Get-HostLiveSlot {
    $file = Join-Path (Get-EdgeDirectory) 'live'
    if (-not (Test-Path -LiteralPath $file)) { return }
    $slot = "$(Get-Content -LiteralPath $file -Raw)".Trim()
    if ($slot -cin $slotNames) { $slot }
}

# The release task demo:up applies. With a slot state it is the live slot's, whatever the settings say: they name
# the release before it after a switch that was interrupted, or a reconcile whose worker did not follow, and up
# would then put that other release into the live slot. Behind an up of the live slot that did not finish it is the release
# that one was to apply. Without a state, the one asked for or the settings'.
function Get-UpRelease([string] $Asked, [string] $Recorded) {
    $state = Get-SlotState
    if ($Asked -or -not $state) { return $(if ($Asked) { $Asked } else { $Recorded }) }
    $live = $state.slots[$state.active].release
    $up = Get-UnfinishedUp $state
    if ($up -and $up.slot -ceq $state.active -and $up.release -cne $live) { Write-Warning "$(Format-Operation $up): $(Get-TaskCommand up) completes it."; return $up.release }
    if (-not $up -and $Recorded -and $Recorded -cne $live) { Write-Warning "The settings name $Recorded as deployed, but live slot $($state.active) runs $($live): task demo:up applies $live, the release of the live slot, and records it in the settings." }
    $live
}

# task demo:up applies the saved state in full, which removes every slot but the one it names, and then routes to
# that slot. So it runs only where no slot can be serving that the state does not name, by the engine's own answer:
#   no saved state                       a first deployment or an instance from before blue-green: up continues,
#                                        unless slot containers exist (Assert-SlotStateKept)
#   a conversion that did not finish     a running Caddy that shows no routing is the one from before: up continues
#   a deploy that found no pod           (Invoke-Deploy calls up then) continues only as a first deployment: one
#                                        slot and no history. An instance that has deployed before is not created
#                                        again by a deploy, which would take no backup and check no migration
#   another release than the live slot's (-Image, on an instance whose settings record a deployment) replaces the
#                                        live slot in place, unvalidated and without a backup: only with -Force.
#                                        A release goes out with task demo:deploy. The release of an up that did
#                                        not finish is not another one: naming it again completes that up. Where its
#                                        full apply was started, every other release is one, the recorded one too
#   Caddy absent                         nothing serves, and up is what creates it: up continues, unless the
#                                        routing file Caddy would read names another slot than the state. That
#                                        needs -Force (the owner's decision)
#   Caddy at rest                        (created, exited, stopped; not a Caddy created and never started by a
#                                        first deployment that did not finish, which is as absent) up stops:
#                                        Terraform plans no change for a
#                                        container that exists and does not run, so up could not route through
#                                        it and would fail after it changed the record. task demo:start first
#   Caddy running, routing read          the same slot: up continues. Another one: the state follows the routing
#                                        and up stops, like the other actions (Sync-SlotState); a slot the state
#                                        does not hold is applied over only with -Force
#   anything else                        Caddy running but unreadable or showing an invalid slot, restarting,
#                                        paused, in a state not known here, or an engine that does not answer:
#                                        which slot serves is unknown, and up stops before it changes anything
function Assert-UpRouting([string] $Release) {
    $state = Get-SlotState
    if (-not $state) {
        Assert-SlotStateKept
        if ($Instance -ceq 'default' -and -not $ConfirmSlotConversion -and (Test-Provisioned)) {
            throw 'This DEMO predates blue-green slots. Converting it recreates Garage and Caddy once (a short interruption): repeat with -ConfirmSlotConversion (owner decision).'
        }
        return
    }
    if ($Action -ceq 'deploy' -and (Test-DeployedBefore $state)) {
        throw "Instance '$Instance' has deployed before (a second slot or a deployment history), but its pod $prefix-app does not exist. A deploy does not create the stack again: that takes no backup, checks no migration and removes the standby. Nothing was changed. task demo:status shows the instance; task demo:up applies the recorded release in full (owner decision on the real DEMO)."
    }
    $recorded = $state.active
    $live = $state.slots[$recorded].release
    # An up of another slot says nothing about what the live one runs.
    $up = Get-UnfinishedUp $state | Where-Object { $_.slot -ceq $recorded }
    $partial = $up -and $up['partial']
    # A first deployment serves nothing yet, but another release would go over parts of this one and its migrations.
    $building = $partial -and $up.action -ceq 'first-deployment' -and -not (Get-Settings)['release']
    $over = $building -and $Release -and $Release -cne $up.release
    if ($over) {
        $what = "$(Format-Operation $up), so parts of $(@(@(Get-EarlierReleases $up | ForEach-Object { $_.release }) + $up.release | Select-Object -Unique) -join ' or ') may run and its migrations did."
        if (-not $Force) { throw "$what Nothing was changed. $(Get-UpAdvice $state $up); $(Get-TaskCommand deploy "-Image $Release -Force") puts $Release in its place." }
        Write-Warning "$what Putting $Release in its place, because -Force was given."
    }
    $replacing = -not $building -and $Release -and ($Release -cne $live -or $partial) -and (-not $up -or $Release -cne $up.release) -and ($partial -or (Get-Settings)['release'])
    if ($replacing) {
        $runs = if ($partial) { "$(Format-Operation $up), so live slot $recorded runs $(@(@($live) + @(Get-EarlierReleases $up | ForEach-Object { $_.release }) + $up.release | Select-Object -Unique) -join ', ') or a part of each" } elseif (Test-ConversionWaiting $state) { "$(Format-Operation $up), and its migrations may have run" } else { "Live slot $recorded runs $live" }
        $what = "$runs, and task demo:up -- -Image $Release would replace it in place with another release: without a backup, without validating it before it takes traffic, and removing the standby."
        if (-not $Force) { throw "$what Nothing was changed. task demo:deploy -- -Image $Release deploys a release (blue-green); task demo:up without -Image applies the recorded release again; task demo:up -- -Image $Release -Force replaces the live slot regardless, for a release that changes a shared container (owner decision; task demo:backup first)." }
        Write-Warning "$what Doing so, because -Force was given."
    }
    # A -Force given for another release decides that and nothing else: where the routing disagrees with the state,
    # up stops as it does without it, and that is settled first, without -Image.
    $override = $Force -and -not $replacing -and -not $over
    $first = if ($replacing -or $over) { ' The -Force given with -Image is for the other release only: settle this first, without -Image.' }
    $caddy = "$prefix-caddy"
    $unknown = 'Which slot serves the live origin is unknown:'
    $rest = "The saved slot state names slot $recorded ($live), which proves nothing about traffic, and task demo:up would apply it in full and remove any other slot. Nothing was changed. task demo:status and task demo:logs -- -Service caddy show the instance."
    try { $edge = Get-ContainerState $caddy } catch { throw "$unknown $_ $rest Repeat once the engine answers." }
    if ($edge -ceq 'running') {
        try { $seen = Get-EdgeRouting }
        catch {
            # The Caddy of an instance from before blue-green has no routing files to read, and nothing but this slot was recorded.
            if ($up -and $up.action -ceq 'conversion' -and -not $up['built'] -and $Action -ceq 'up') { return }
            throw "$unknown $caddy is running, but the routing could not be read from it ($_). $rest Repair the edge, then repeat; stopping the instance first (task demo:stop) is the owner's decision on the real DEMO."
        }
        if ($seen.live -ceq $recorded) { return }
        if (-not $override -or $state.slots.Contains($seen.live)) { try { Sync-SlotState $state $seen.live } catch { throw "$_$first" } }
        Write-Warning "Caddy serves the live origin from slot $($seen.live), for which the saved slot state holds no release: applying the saved state for slot $recorded in full, because -Force was given."
        return
    }
    # A first deployment that did not finish (one slot, no history) can leave a Caddy that was created and never
    # started: nothing ever served through it, and the deploy that is repeated finishes the instance.
    $building = $edge -ceq 'created' -and -not (Test-DeployedBefore $state)
    if ($edge -cin 'created', 'exited', 'stopped' -and -not $building) {
        throw "$caddy exists but does not run ($edge), and task demo:up does not start a container that is at rest: it would change the record and then fail to route through Caddy. Nothing was changed. Start the instance first (task demo:start), then repeat; the routing is then read from Caddy, and a saved state that names another slot follows it."
    }
    if ($edge -cne 'absent' -and -not $building) {
        throw "$unknown $caddy is $(if ($edge) { $edge } else { 'in a state the engine did not name' }), neither running nor stopped. $rest Repeat once it runs; stopping it is the owner's decision on the real DEMO."
    }
    $named = Get-HostLiveSlot
    if (-not $named -or $named -ceq $recorded) { return }
    $what = "$caddy $(if ($building) { 'was created and never started' } else { 'does not exist' }) and the routing file it reads names slot $named as live, but the saved slot state names slot $recorded ($live): a switch was interrupted, or the routing files were changed by hand."
    if (-not $override) { throw "$what Nothing was changed: task demo:up would apply the saved state in full and remove any other slot. task demo:status shows the instance. task demo:up -- -Force applies the saved state for slot $recorded regardless (owner decision on the real DEMO).$first" }
    Write-Warning "$what Applying the saved state for slot $recorded in full, because -Force was given."
}

# The services of standbys that the saved state names and the engine no longer has: a removal that was stopped
# between its apply and saving the state leaves one. Start and stop say so and go on without them, since
# nothing else can run while Caddy is at rest; the next task demo:up drops the slot from the state.
function Get-GoneStandby {
    $state = Get-SlotState
    if (-not $state) { return }
    $names = Get-ContainerNames
    foreach ($slot in @($state.slots.Keys | Where-Object { $_ -cne $state.active })) {
        if ((Get-ContainerState $names["server-$slot"]) -cne 'absent' -or (Get-ContainerState $names["web-$slot"]) -cne 'absent') { continue }
        Write-Warning "The saved slot state names slot $slot ($($state.slots[$slot].release)), but its containers do not exist: going on without it. task demo:up applies the live slot and drops it from the state."
        "server-$slot"; "web-$slot"
    }
}

# Whether the instance has a deployment history. Any content counts: a line that a cut write left is no entry
# (Get-DemoHistory skips it), but it proves that an action was recorded here.
function Test-HistoryKept { (Test-Path -LiteralPath $historyFile) -and "$(Get-Content -LiteralPath $historyFile -Raw)".Trim().Length -gt 0 }

# Whether the records prove that the instance deployed before: a second slot, a history, or an operation that only
# follows a first deployment or is one that passed its checks. Settings that name no release were then lost.
function Test-DeployedBefore($State) {
    $operation = $State['operation']
    @($State.slots.Keys).Count -gt 1 -or (Test-HistoryKept) -or [bool] ($operation -and ($operation.action -cne 'first-deployment' -or $operation.state -ceq 'verified'))
}

# What the records of a first deployment that did not finish look like: nothing proves an earlier one, and the settings,
# which are written only once everything was applied, name no release. A container that does not exist was not created yet
# there; on any other instance it is damage, and stays an error. In a record without an operation, an instance that was
# only ever applied with task demo:up (which writes no history) and then lost its settings looks the same.
function Test-FirstDeploymentUnfinished {
    $state = Get-SlotState
    $settings = Get-Settings
    [bool] ($state -and -not $settings['images'] -and -not $settings['release'] -and -not (Test-DeployedBefore $state))
}

# Whether an up stopped in its full apply over slots that an earlier one built, which can leave a container removed and not
# created again. That is not damage either: the record says so. A first deployment that never had its slots is the function above.
function Test-FullApplyUnfinished { $up = Get-UnfinishedUp (Get-SlotState); [bool] ($up -and $up['partial'] -and ($up.action -cne 'first-deployment' -or $up['built'])) }

# The services of an unfinished first deployment or full apply that have no container, by the engine's own answer.
function Get-UnbuiltServices {
    if (-not (Test-FirstDeploymentUnfinished) -and -not (Test-FullApplyUnfinished)) { return }
    $names = Get-ContainerNames
    @(Get-ServiceOrder | Where-Object { (Get-ContainerState $names[$_]) -ceq 'absent' })
}

# The services that start and stop go on without.
function Get-AbsentServices { @(Get-GoneStandby) + @(Get-UnbuiltServices) }

# PostgreSQL and Garage are healthy before what uses them starts. In an unfinished first deployment one that is not is
# named and the start goes on: nothing serves there, and the deploy to repeat needs Caddy and must be named. An
# instance that has deployed holds data, so there it stops the start, behind a full apply that did not end too.
function Wait-Stores($Containers) {
    $stores = @($Containers['postgres'], $Containers['garage'] | Where-Object { $_ })
    if (-not (Test-FirstDeploymentUnfinished)) { Wait-Healthy $stores; return }
    foreach ($store in $stores) {
        try { Wait-Healthy $store 60 } catch {
            # Only its health: an engine that does not answer still stops the start.
            if ("$_" -notlike "$store did not become ready (*") { throw }
            Write-Warning "$store is not healthy. The start goes on, because the first deployment has to be repeated anyway. $_"
        }
    }
}

# The end of task demo:start: the containers outside the service order, then the health of all of them. What an
# unfinished first deployment or full apply left runs again, Caddy included, which is what the repeated deploy or up
# needs (Assert-UpRouting). Its health is not waited for here: a renderer whose server was not created never becomes healthy,
# and the repeat waits for every container itself. The instance is not said to run.
function Complete-Start($State, $Containers) {
    $extra = @(Invoke-ExtraContainers start @($Containers.Values))
    $first = Test-FirstDeploymentUnfinished
    if ($first -or (Test-FullApplyUnfinished)) {
        $names, $slots = (Get-ContainerNames), (Get-SlotState)
        $missing = @(Get-UnbuiltServices | ForEach-Object { $names[$_] })
        $up = Get-UnfinishedUp $slots
        $release = ${up}?.release ?? $slots.slots[$slots.active].release
        $what = if ($up) { "$(Format-Operation $up), and instance '$Instance' is not ready." } else { "Instance '$Instance' has one slot, no deployment history and no release in its settings, as a first deployment that did not finish leaves it. It is not ready." }
        # Only a record from before the lifecycle leaves open whether this instance ever finished one.
        $next = if ($up -and $up.slot -cne $slots.active) { "Next: $(Get-UpAdvice $slots $up)" } elseif ($up) { "Next: repeat it, which finishes it on what is there: $(Get-UpCommand $release $up)" } else { "If this instance ever held data, its settings were lost: do not deploy, which migrates without a backup, but restore $settingsFile from a copy of the state directory and start again. Otherwise repeat the first deployment, which finishes it on what is there: $(Get-UpCommand $release)" }
        Write-Warning "$what $(if ($Containers.Count) { "Started: $(@($Containers.Values) -join ', '). " })$(if ($missing.Count) { "Without a container: $($missing -join ', '). " })$next"
        return
    }
    $slots = Get-SlotState
    if (Test-ConversionWaiting $slots) { $up = Get-UnfinishedUp $slots; Write-Warning "$(Format-Operation $up), before it changed a container: what starts is the instance from before blue-green. Next: $(Get-UpAdvice $slots $up)." }
    Wait-Healthy (@($Containers.Values) + $extra) 300
    Initialize-Garage $State $Containers.garage
    Write-Host "Instance '$Instance' is running."
}

# Caddy serves another slot than the saved state names: an interrupted switch,
# or routing files changed by hand. Always throws. When the state holds that
# slot's release, the state is made to follow the routing (roles, then the
# worker and the settings; no traffic moves and nothing is removed), the
# history gets a reconcile entry, and the action that was asked for is not run:
# it was chosen for another state. When the state has no such slot, nothing is
# changed and the operator decides (task demo:up -- -Force, Assert-UpRouting).
function Sync-SlotState($State, [string] $Live) {
    $recorded = $State.active
    $what = "Caddy serves the live origin from slot $Live, but the saved slot state names slot $recorded ($($State.slots[$recorded].release)) as live: a switch was interrupted, or the routing files were changed by hand."
    if (-not $State.slots.Contains($Live)) {
        throw "$what The state holds no release for slot $Live, so it cannot follow the routing; nothing was changed. task demo:status and task demo:logs -- -Service caddy show the instance. If slot $recorded is to serve, task demo:up -- -Force applies the recorded release in full and points both origins at it (owner decision on the real DEMO)."
    }
    $entry = $State.slots[$Live]
    # What is known of both slots is written down first: a state from before standings says it through the roles
    # (a candidate is unverified), which the next lines change.
    foreach ($slot in $Live, $recorded) { $State.slots[$slot]['standing'] = Get-SlotStanding $State.slots[$slot] $slot }
    $State.active = $Live
    $entry.role = 'live'; $entry.retainUntil = $null
    $State.slots[$recorded].role = 'standby'
    $State.slots[$recorded].retainUntil = [DateTime]::UtcNow.AddMinutes((Get-RetainMinutes)).ToString('o')
    # An up that stopped in its full apply stays on record: following the routing does not carry that apply out.
    $partial = Get-UnfinishedUp $State | Where-Object { $_['partial'] }
    if (-not $partial) { $State['operation'] = New-Operation 'reconcile' $Live $entry.release $entry.images 'reconciling' 'worker' }
    Save-SlotState $State
    # The settings name the release only once the worker runs it, as after a switch that completes.
    $worker = "the worker runs $($entry.release)"
    try {
        Update-SharedServices $State $entry.images $State.keycloak
        Save-Release $entry.release (Get-ServiceImages $entry.images $State.keycloak)
        # Done, and nothing was validated: the standings say what is known of the slots.
        if (-not $partial) { $State.Remove('operation'); Save-SlotState $State }
    } catch {
        $worker = "the worker did not follow ($_), which a deploy or rollback that completes corrects"
        if (-not $partial) { Set-Operation $State 'failed'; try { Save-SlotState $State } catch { $worker += "; that could not be recorded ($_)" } }
    }
    $standing, $left = (Get-SlotStanding $entry $Live), (Get-SlotStanding $State.slots[$recorded] $recorded)
    $back = if ($left -in 'verified', 'degraded') { "task demo:rollback returns to slot $recorded." } else { "Slot $recorded is not a rollback target ($left): task demo:rollback refuses it without -Force." }
    $message = "$what The saved state now follows the routing: slot $Live ($($entry.release), $standing) is live, slot $recorded is the standby until $($State.slots[$recorded].retainUntil), and $worker. Nothing else was done, since this action was chosen for another state: check task demo:status, then repeat it. $back"
    $extra = @{ slot = $Live; previous = $State.slots[$recorded].release; status = 'interrupted'; recovery = 'reconciled'; live = $Live; standing = $standing }
    try { Add-ReleaseHistory 'reconcile' $entry.release $entry.images $null $extra } catch { $message += " The history entry could not be written: $_" }
    throw $message
}
