# What task demo:status prints of the slots and of the action on them (demo/lifecycle.ps1). Dot-sourced by demo/slots.ps1.
# It reads the record, the engine and the routing, and writes nothing.

function Show-SlotState {
    # A record that is damaged, or lost while slot containers exist, is said as that: the containers follow.
    try { $state = Get-SlotState; if (-not $state) { Assert-SlotStateKept } } catch { Write-Host '  Slots      : unknown'; Write-Warning "$_"; return }
    if (-not $state) { Write-Host "  Slots      : none ($(if ((Get-Settings)['release'] ?? (Get-Settings)['image']) { 'instance from before blue-green; convert with task demo:up' } else { 'nothing is deployed yet: task demo:deploy -- -Image <release>' }))"; return }
    Write-Host "  Preview    : http://127.0.0.1:$(Get-PreviewPort) (loopback; the slot being validated, the standby, or the live slot when it is alone)"
    foreach ($slot in $slotNames | Where-Object { $state.slots.Contains($_) }) {
        $entry = $state.slots[$slot]
        $standing = Get-SlotStanding $entry $slot
        $note = if ($standing -ne 'verified') { " [$standing$(if ($standing -ne 'degraded' -and $entry.role -eq 'standby') { ': kept for diagnostics, not a rollback target' })]" }
        Write-Host ('  Slot {0,-6}: {1,-8} {2}{3}{4}' -f $slot, $entry.role, $entry.release, $(if ($entry.retainUntil) { " (kept until $((Get-RetentionEnd $entry).ToString('s'))Z)" }), $note)
    }
    Write-Host "  Keycloak   : $($state.keycloak)"
    Show-Operation $state
    $deployed, $live = (Get-Settings)['release'], $state.slots[$state.active].release
    if ($deployed -and $deployed -cne $live -and -not (Get-UnfinishedUp $state)) { Write-Warning "The settings name $deployed as deployed, but live slot $($state.active) runs $($live): a switch was interrupted, or the worker did not follow a reconcile, so the worker may still run $deployed. A deploy or rollback that completes records it again; task demo:up without -Image applies $live." }
    # Read, never changed: where requests go is what Caddy shows, not what the lines above record.
    try { $seen = Get-EdgeRouting } catch { Write-Host "  Routing    : unknown ($_)"; return }
    Write-Host "  Routing    : Caddy serves the live origin from slot $($seen.live) and the preview origin from slot $($seen.preview)"
    if ($seen.live -cne $state.active) { Write-Warning "Caddy serves the live origin from slot $($seen.live), but the saved slot state names slot $($state.active): the next deploy, rollback or cleanup makes the saved state follow the routing and stops (vietstar-docs:blue-green, After an interrupted switch)." }
}

# Which of the recorded releases a container runs, by the engine's image IDs: releases can share an image, and then all
# of them are named.
function Get-ContainerRelease([string] $Name, [string] $Kind, $Releases) {
    $running = Invoke-NativeCapture $containerExecutable ($dockerArgs + @('container', 'inspect', '--format', '{{.Image}}', $Name))
    if ($running.ExitCode -ne 0) { return 'unknown' }
    $holds = foreach ($release in $Releases.Keys) {
        $image = Invoke-NativeCapture $containerExecutable ($dockerArgs + @('image', 'inspect', '--format', '{{.Id}}', $Releases[$release][$Kind]))
        if ($image.ExitCode -eq 0 -and "$($image.Output)".Trim() -ceq "$($running.Output)".Trim()) { $release }
    }
    if ($holds) { @($holds) -join ' or ' } else { 'another image' }
}

function Get-ContainerReleases($State, $Up) {
    $releases = [ordered] @{}
    $releases[$Up.release] = $Up.images
    foreach ($entry in $State.slots.Values) { $releases[$entry.release] = $entry.images }
    foreach ($service in @(@($State.slots.Keys | ForEach-Object { "server-$_"; "web-$_" }) + 'worker')) {
        $kind = if ($service -like 'web-*') { 'web' } else { 'backend' }
        $exists = try { Get-ContainerState "$prefix-$service" } catch { '' }
        "$service $(if ($exists -ceq 'absent') { 'does not exist' } else { "holds $(Get-ContainerRelease "$prefix-$service" $kind $releases) ($exists)" })"
    }
}

# The action in progress or the last one, and for one that did not finish what is known and what to run next.
function Show-Operation($State) {
    $operation = $State['operation']
    if (-not $operation) {
        # Get-SlotState dropped it: said, so that nobody goes by it, and left in the file.
        if ($operation = (Read-Json $slotStateFile)['operation']) { Write-Host "  Operation  : none that counts. $(Format-Operation $operation), but scripts that do not record actions have changed the live slot since." }
        return
    }
    Write-Host "  Operation  : $(Format-Operation $operation) ($(([DateTime] $operation.updatedAt).ToUniversalTime().ToString('s'))Z)"
    $up = Get-UnfinishedUp $State
    $holds = if ($up -and $up['partial']) { "By the engine: $(@(Get-ContainerReleases $State $up) -join '; ')." }
    if ((Get-OperationState $operation) -cnotin 'failed', 'interrupted') {
        if ($holds) { Write-Host "               Its full apply was started, so the slots above are not known to be what runs. $holds" }
        return
    }
    if (-not $up) {
        if ($operation.state -cne 'failed') { Write-Warning 'The next deploy, rollback or cleanup reads the routing from Caddy first and makes the record follow it (vietstar-docs:blue-green, After an interrupted switch).' }
        return
    }
    $next = Get-UpAdvice $State $up
    if ($up['partial']) { Write-Warning "Its full apply was started and has not been carried out, so the slots above are not known to be what runs. $holds Look at the containers that do not run ($(Get-TaskCommand logs)), then $next; a deploy, a rollback and a cleanup stop until then." }
    elseif ($up.step -cin $stepsBeforeSlots) { Write-Warning "$(if ($up.action -ceq 'first-deployment') { 'Nothing runs in a slot yet: the slot above is the one that was asked for' } else { 'Nothing of a slot was changed: the slots are as shown above' }). Correct what stopped it, then $next." }
    else { Write-Warning "$($up.release) is applied and has not passed its health checks and smoke test: $next by repeating them." }
}
