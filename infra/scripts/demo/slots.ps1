# Blue-green deployment of a DEMO instance (docs/deployment/blue-green.md).
# Dot-sourced by demo.ps1; uses its instance state and helpers.
#
# Two slots, blue and green, each run a release's server and renderer; the
# live one serves the public origin, the other is either the release being
# validated (on the edge's loopback preview origin) or the previous release,
# kept running for an instant rollback. PostgreSQL, Garage, Keycloak, the
# worker and the edge are shared. A deploy migrates (expansions only, so the
# live release keeps working), starts the new release in the other slot,
# validates it through the preview origin, switches the edge by replacing its
# routing file (Caddy is never restarted or reloaded), moves the worker, and
# watches the new live slot; a failure switches back automatically.

$slotNames = @('blue', 'green')
$slotStateFile = Join-Path $privateDir 'slots.json'

function Get-OtherSlot([string] $Slot) { if ($Slot -eq 'blue') { 'green' } else { 'blue' } }

# active, keycloak (the shared Keycloak's image) and slots: slot -> release,
# images, role (live, standby or candidate), since, standing (Get-SlotStanding,
# demo/switch.ps1; absent in older files) and, for a standby, retainUntil.
# Nothing when there is no file. A file that is empty or damaged is not "no state": everything that acts on the
# slots would take the instance for one without them, so it stops whatever reads it.
function Get-SlotState {
    if (-not (Test-Path -LiteralPath $slotStateFile)) { return }
    $state = try { Read-Json $slotStateFile } catch { $null }
    if ($state -is [Collections.IDictionary] -and $state['active'] -and $state['slots']) { return $state }
    throw "The slot state file $slotStateFile holds no slot state (it is empty or damaged), so which slot is live and what the slots run is not known. Nothing was changed. Restore the file from a copy of the state directory (owner decision); task demo:logs -- -Service caddy and the engine show what runs."
}
function Save-SlotState($State) { Write-PrivateJson $slotStateFile $State }

# When the standby's retention ends, in UTC. Read back from the file it is a date already: as text it would lose its zone.
function Get-RetentionEnd($Entry) { if ($Entry.retainUntil) { ([DateTime] $Entry.retainUntil).ToUniversalTime() } }

function New-SlotEntry([string] $Release, $Images, [string] $Role) {
    [ordered] @{ release = $Release; images = [ordered] @{ backend = $Images.backend; web = $Images.web; keycloak = $Images.keycloak }
        role = $Role; since = [DateTime]::UtcNow.ToString('o'); retainUntil = $null; standing = $(if ($Role -eq 'candidate') { 'unverified' } else { 'verified' }) }
}

function New-SlotState([string] $Slot, [string] $Release, $Images, [string] $Keycloak) {
    [ordered] @{ active = $Slot; keycloak = $Keycloak; slots = [ordered] @{ $Slot = (New-SlotEntry $Release $Images 'live') } }
}

# Keycloak is shared, not slotted: a deploy keeps the running one unless -UpdateKeycloak.
function Get-KeycloakImage($Images) { (Get-SlotState)?.keycloak ?? $Images.keycloak }

# The images Terraform gives the shared services: the worker runs the live release's backend.
function Get-ServiceImages($Images, [string] $Keycloak) {
    [ordered] @{ backend = $Images.backend; web = $Images.web; keycloak = $(if ($Keycloak) { $Keycloak } else { Get-KeycloakImage $Images }) }
}

function Get-Setting([string] $Name, $Default) { $value = (Get-Settings)[$Name]; if ($null -ne $value) { $value } else { $Default } }
function Get-PreviewPort { Get-Setting 'preview_port' ((Get-Settings).http_port + 100) }
function Get-ObserveSeconds { if ($ObserveSeconds -ge 0) { $ObserveSeconds } else { Get-Setting 'observe_seconds' $(if ($purpose -eq 'demo') { 120 } else { 30 }) } }
function Get-RetainMinutes { if ($RetainMinutes -ge 0) { $RetainMinutes } else { Get-Setting 'retain_minutes' 60 } }

# A deliberate failure for rehearsals on verification instances only: pre-switch or post-switch.
function Get-DeployFault([string] $Stage) {
    if ($purpose -eq 'verify' -and $env:VIETSTAR_DEMO_DEPLOY_FAULT -eq $Stage) { $Stage } else { '' }
}

# Container names by service. server and web name the live slot's; each slot's
# containers also appear as server-<slot> and web-<slot>.
function Get-SharedContainerNames {
    [ordered] @{ postgres = "$prefix-postgres"; pod = "$prefix-app"; garage = "$prefix-garage"; keycloak = "$prefix-keycloak"
        worker = "$prefix-worker"; caddy = "$prefix-caddy" }
}
function Get-ContainerNames {
    $names = Get-SharedContainerNames
    $state = Get-SlotState
    if (-not $state) { $names.server = "$prefix-server"; $names.web = "$prefix-web"; return $names }
    foreach ($slot in $slotNames | Where-Object { $state.slots.Contains($_) }) {
        $names["server-$slot"] = "$prefix-server-$slot"; $names["web-$slot"] = "$prefix-web-$slot"
    }
    $names.server = "$prefix-server-$($state.active)"; $names.web = "$prefix-web-$($state.active)"
    $names
}

# Services in start order (stop runs in reverse). The pod holds the network
# namespace the servers and Garage join: it starts before them, stops after them.
# The pod and Caddy also hold the instance's two fixed addresses (environments/demo,
# local.address), and an engine keeps an address only while its container runs:
# rootless Podman gives a container without one the address after the last it gave,
# also when that is the fixed address of a container at rest, which then cannot start
# ("IPAM error: requested ip address ... is already allocated"). So they start before
# every container that takes its address from the engine.
function Get-ServiceOrder {
    $state = Get-SlotState
    $slots = if ($state) { @($slotNames | Where-Object { $state.slots.Contains($_) }) } else { @() }
    $servers = if ($state) { @($slots | ForEach-Object { "server-$_" }) } else { @('server') }
    $webs = if ($state) { @($slots | ForEach-Object { "web-$_" }) } else { @('web') }
    @('pod', 'caddy', 'postgres', 'garage', 'keycloak') + $servers + @('worker') + $webs
}

# Starts (or stops: $Verb) what Terraform declared for the instance outside the service order (the verification mailbox, the tunnel
# connector) and returns the names: a start that leaves them at rest reports an instance that the next smoke
# test fails. $Started are the containers of the service order.
function Invoke-ExtraContainers([string] $Verb, [string[]] $Started) {
    $extra = @(Invoke-Docker container ls --all --filter "label=io.vietstar-one.instance=$prefix" --filter 'label=io.vietstar-one.managed-by=terraform' --format '{{.Names}}' | Where-Object { $_ -and $_ -cnotin $Started })
    foreach ($name in $extra) { Invoke-Docker $Verb $name | Out-Null }
    $extra
}

# The stop order of services given in start order: the reverse, but Caddy first. Nothing takes an address
# during a stop, and the edge that stops first refuses new requests and lets the ones in flight finish
# (its grace period) while the services behind it still run.
function Get-StopOrder([string[]] $Started) {
    $rest = @($Started | Where-Object { $_ -ne 'caddy' })
    [array]::Reverse($rest)
    @($Started | Where-Object { $_ -eq 'caddy' }) + $rest
}

# The services that use the data, in stop order; -Reverse gives the start order.
function Get-ApplicationServices([switch] $Reverse) {
    $order = @(Get-ServiceOrder | Where-Object { $_ -notin 'postgres', 'pod', 'garage' })
    if ($Reverse) { $order } else { @(Get-StopOrder $order) }
}

# The release variables of a plan: the shared services' images and the slots.
function Get-SlotVariables($Images, $Slots) {
    $state = Get-SlotState
    if (-not $Slots -and $state) { $Slots = $state.slots }
    if (-not $Images -and -not $Slots) { return $null }
    $result = [ordered] @{}
    if ($Images) { $result.images = $Images }
    if ($Slots) {
        $result.slots = [ordered] @{}; $result.slot_releases = [ordered] @{}
        foreach ($slot in $Slots.Keys) {
            $result.slots[$slot] = [ordered] @{ backend = $Slots[$slot].images.backend; web = $Slots[$slot].images.web }
            $result.slot_releases[$slot] = $Slots[$slot].release
        }
    }
    $result
}

# --- The edge: the live and preview files ----------------------------------------------

function Get-EdgeDirectory { (Join-Path $privateDir 'mounted-secrets/edge') -replace '\\', '/' }

# Each file holds one slot name. Caddy reads them on every request
# (Caddyfile.candidate.tftpl), so replacing one switches that origin without a
# reload: no connection closes and requests in flight finish where they began.
function Write-EdgeRouting([string] $Live, [string] $Preview) {
    foreach ($slot in @($Live, $Preview)) { if ($slot -notin $slotNames) { throw "Unknown slot '$slot'; routing unchanged." } }
    $null = Write-MountedSecretFiles (Join-Path $privateDir 'mounted-secrets') ([ordered] @{ edge = [ordered] @{ live = $Live; preview = $Preview } })
}

# The files must exist before Caddy serves its first request.
function Initialize-EdgeRouting {
    if (-not (Test-Path -LiteralPath (Join-Path (Get-EdgeDirectory) 'live'))) {
        $state = Get-SlotState
        $live = ${state}?.active ?? 'blue'
        Write-EdgeRouting $live $(if ($state -and $state.slots.Contains((Get-OtherSlot $live))) { Get-OtherSlot $live } else { $live })
    }
    Get-EdgeDirectory
}

# The slot each origin serves, as Caddy sees the files through its mount: the
# files on the host and the slot state prove nothing about traffic. Throws
# when a file cannot be read or does not name a slot.
function Get-EdgeRouting {
    $seen = @{}
    foreach ($role in 'live', 'preview') {
        # Standard output only: Podman reports warnings on standard error (oom_score_adj, ADR 0017).
        $read = Invoke-NativeCapture $containerExecutable ($dockerArgs + @('exec', "$prefix-caddy", 'cat', "/etc/caddy/live/$role"))
        $seen[$role] = ($read.Output -join "`n").Trim()
        if ($read.ExitCode -ne 0 -or $seen[$role] -cnotin $slotNames) { throw "$prefix-caddy does not show the $role slot through its mount (exit $($read.ExitCode); it sees '$($seen[$role])'$(if ($read.Errors.Count) { "; $($read.Errors -join ' ')" }))." }
    }
    $seen
}

# Points the live and preview origins at slots, then checks that Caddy sees
# both files through its mount.
function Set-EdgeRouting([string] $Live, [string] $Preview) {
    Write-EdgeRouting $Live $Preview
    $seen = Get-EdgeRouting
    foreach ($role in 'live', 'preview') { if ($seen[$role] -cne @{ live = $Live; preview = $Preview }[$role]) { throw "$prefix-caddy does not see $role = $(@{ live = $Live; preview = $Preview }[$role]) through its mount (it sees '$($seen[$role])')." } }
    Write-Host "Edge: live slot $Live, preview slot $Preview."
}

# --- Schema compatibility (expand/contract) ---------------------------------------------

# vietstar-admin migrate-plan of a release: pending migrations and every known
# one with its phase. Null for a release from before blue-green (no command).
function Get-MigratePlan($State, [string] $Reference) {
    Invoke-Admin $State $Reference @('migrate-plan') -Capture
    $json = @($script:adminOutput | Where-Object { $_ -like '{*' }) | Select-Object -Last 1
    if ($json) { $json | ConvertFrom-Json -AsHashtable } else { $null }
}

# Migrations the database has that a release does not know (its migrate-status).
function Get-UnknownMigrations($State, [string] $Reference) {
    Invoke-Admin $State $Reference @('migrate-status') -Capture
    $line = @($script:adminOutput | Where-Object { $_ -like 'schema:*' }) | Select-Object -First 1
    if (-not $line) {
        # Every line the tool printed, diagnostics included (an array read with -ValueOnly is one object until it
        # is enumerated), with the instance's credentials masked.
        $redact = Get-LogRedactor
        $said = @(@($script:adminOutput) + @(Get-Variable -Name adminErrors -Scope Script -ValueOnly -ErrorAction Ignore | ForEach-Object { $_ }) | Where-Object { $_ } | ForEach-Object { & $redact "$_" })
        throw "$Reference did not report the schema (exit $(Get-Variable -Name adminExit -Scope Script -ValueOnly -ErrorAction Ignore)): $($said -join ' ')"
    }
    $pending = [regex]::Match($line, 'pending \[([^\]]*)\]').Groups[1].Value
    if ($pending.Trim()) { throw "$Reference has migrations the database lacks ($pending); deploy it instead of rolling back to it." }
    @([regex]::Match($line, 'unknown to this release \[([^\]]*)\]').Groups[1].Value -split ',\s*' | Where-Object { $_ })
}

# A release can serve again only if everything applied after it is an
# expansion, as classified by the live release, which knows every migration.
# -Live is the live slot's backend image: the settings name the release before it after an interrupted switch.
function Assert-RollbackSafe($State, [string] $Release, $Images, [string] $Live) {
    $unknown = @(Get-UnknownMigrations $State $Images.backend)
    if (-not $unknown.Count) { return }
    $plan = Get-MigratePlan $State $(if ($Live) { $Live } else { (Get-Settings).images.backend })
    $phases = @{}; foreach ($entry in @(${plan}?.migrations)) { if ($entry) { $phases[$entry.id] = $entry.phase } }
    $blocking = @($unknown | Where-Object { $phases[$_] -ne 'expand' })
    if ($blocking.Count) {
        throw "Rollback to $Release refused: the database has contracting (or unclassified) migrations it does not know: $($blocking -join ', '). Roll forward with a fix, or restore the pre-deploy backup deliberately (task demo:restore, owner decision)."
    }
    Write-Host "Schema: $Release does not know $($unknown -join ', '), all expansions it tolerates."
}

# --- Slots through Terraform: each step may change only its own resources -------------

function Get-SlotAddresses([string] $Slot) {
    @("^module\.backend\.docker_container\.server\[`"$Slot`"\]$", "^module\.web\.docker_container\.web\[`"$Slot`"\]$", '^module\.(backend|web)\.docker_image\.')
}

function Get-StateSlots($State, [string] $Except) {
    $slots = [ordered] @{}
    foreach ($slot in $State.slots.Keys | Where-Object { $_ -ne $Except }) { $slots[$slot] = $State.slots[$slot] }
    $slots
}

# The idle slot's plan, checked and not applied: a release whose configuration
# also changes a shared container is refused before the backup and the migrations.
function Assert-SlotPlan($State, [string] $Slot, [string] $Release, $Images) {
    $slots = Get-StateSlots $State $Slot
    $slots[$Slot] = New-SlotEntry $Release $Images 'candidate'
    Invoke-Plan -Slots $slots -Allowed (Get-SlotAddresses $Slot)
}

# The IDs and states of a slot's containers, running or not.
function Get-SlotContainers([string] $Slot) {
    @(Invoke-Docker container ls --all --no-trunc --format '{{.ID}} {{.State}}' --filter "name=^$prefix-(server|web)-$Slot`$" | Sort-Object) -join ','
}

function Remove-Slot($State, [string] $Slot) {
    if (-not $State.slots.Contains($Slot)) { return }
    Assert-SlotIdle $Slot
    Invoke-Plan -Apply -Slots (Get-StateSlots $State $Slot) -Allowed (Get-SlotAddresses $Slot)
    $State.slots.Remove($Slot)
    Save-SlotState $State
}

# What the step after a switch may change: the worker and, with -UpdateKeycloak, Keycloak.
function Get-SharedAddresses($State, [string] $Keycloak) {
    @('^module\.backend\.docker_container\.worker$', '^module\.backend\.docker_image\.') + @(if ($Keycloak -ne $State.keycloak) { '^module\.keycloak\.' })
}

# The worker (and with -UpdateKeycloak, Keycloak) follow the live release.
function Update-SharedServices($State, $Images, [string] $Keycloak) {
    Invoke-Plan -Apply -ImageOverride (Get-ServiceImages $Images $Keycloak) -Slots $State.slots -Allowed (Get-SharedAddresses $State $Keycloak)
    Wait-Healthy @("$prefix-worker", "$prefix-keycloak") 300
    $State.keycloak = $Keycloak
    Save-SlotState $State
}

# Makes a slot live: routing, slot roles, settings. The previous slot becomes
# the standby, kept for -RetainMinutes for an instant rollback.
function Switch-LiveSlot($State, [string] $Slot) {
    $previous = $State.active
    Set-EdgeRouting $Slot $previous
    $State.active = $Slot
    $State.slots[$Slot].role = 'live'; $State.slots[$Slot].retainUntil = $null
    $State.slots[$previous].role = 'standby'
    $State.slots[$previous].retainUntil = [DateTime]::UtcNow.AddMinutes((Get-RetainMinutes)).ToString('o')
    Save-SlotState $State
    Save-Release $State.slots[$Slot].release (Get-ServiceImages $State.slots[$Slot].images $State.keycloak)
}

# --- Actions: deploy, rollback, cleanup ------------------------------------------------

function Assert-SlotsReady {
    Assert-Initialized
    $state = Get-SlotState
    if (-not $state) {
        Assert-SlotStateKept
        throw "Instance '$Instance' predates blue-green slots. Convert it once with task demo:up -- -ConfirmSlotConversion (Garage and Caddy are recreated: a short interruption; owner decision for the real demo)."
    }
    # A deploy that was killed before its apply leaves a slot without containers, which backups would look for. It
    # leaves the file only once the routing was read: where that stops the action, nothing was changed.
    $gone = @($state.slots.Keys | Where-Object { $state.slots[$_].role -eq 'candidate' -and -not (Get-SlotContainers $_) })
    foreach ($slot in $gone) { $release = $state.slots[$slot].release; $state.slots.Remove($slot) }
    Confirm-LiveSlot $state
    if ($gone.Count) { Save-SlotState $state; Write-Host "Slot $($gone -join ', ') ($release) was recorded but never started: it was forgotten." }
    $state
}

function Invoke-Deploy {
    Assert-Initialized
    Assert-Image $Image
    # The first deployment, also one that stopped before it recorded its release: up finishes it on what is there.
    $unfinished = (Get-SlotState) -and -not (Get-Settings)['images']
    # Settings without a release beside a second slot or a history are not an unfinished first deployment.
    if ($unfinished -and (@((Get-SlotState).slots.Keys).Count -ne 1 -or @(Get-DemoHistory).Count)) {
        throw "The settings of instance '$Instance' name no release, although it has deployed before (a second slot or a deployment history). Restore its settings file before deploying; nothing was changed."
    }
    if (-not (Test-Provisioned) -or $unfinished) {
        Invoke-Up $Image
        Add-ReleaseHistory 'deploy' $Image (Get-Settings).images $null @{ slot = (Get-SlotState).active; status = 'succeeded' }
        return
    }
    $state = Assert-SlotsReady
    $report = New-DeployReport 'deploy' $Image $state
    try {
        $images = Get-Image $Image
        $schema = Get-State
        Add-ReportStep $report 'schema' 'running' "Checking $Image against the database ..."
        $plan = Get-MigratePlan $schema $images.backend
        if (-not $plan) { throw "$Image has no migrate-plan (a release from before blue-green); deploy a newer release." }
        if (-not $plan.compatible) { throw "$Image does not know migrations the database has ($($plan.unknown -join ', ')): it is older than the deployed release. Use task demo:rollback." }
        $report.migrations = [ordered] @{ pending = @($plan.pending); contract = @($plan.pendingContract) }
        if ($plan.pendingContract.Count -and -not $ConfirmContract) {
            throw "$Image contracts the schema ($($plan.pendingContract -join ', ')): the live release may stop working and rollback past it is refused. Ship the contraction after a release that no longer needs what it removes, then repeat with -ConfirmContract."
        }
        $target = Get-OtherSlot $state.active
        Add-ReportStep $report 'plan' 'running' "Checking that the release changes only slot $target ..."
        Assert-SlotPlan $state $target $Image $images
        Add-ReportStep $report 'backup' 'running' 'Taking a pre-deploy backup ...'
        $report.backup = Invoke-Backup -Label 'pre-deploy'
        if ($plan.pending.Count) {
            Add-ReportStep $report 'migrate' 'running' "Applying $($plan.pending -join ', ') while slot $($state.active) keeps serving ..."
            if (-not (Test-Admin $schema $images.backend @('migrate'))) { throw "Migrations failed; slot $($state.active) still serves. The backup is $($report.backup)." }
        }
        $keycloak = if ($UpdateKeycloak) { $images.keycloak } else { $state.keycloak }
        Publish-Slot $report $state $Image $images $keycloak
        Complete-DeployReport $report 'succeeded'
    } catch { Complete-DeployReport $report $(if ($report.status -eq 'rolled-back') { 'rolled-back' } else { 'failed' }) $_; throw }
}

# The shared path of deploy and rollback: the release into the other slot,
# validated through the preview origin, switched live, watched.
# The smoke tests validate the destination only: the slot being left may be
# the broken one (demo/smoke.ps1, Get-SmokeOptional).
function Publish-Slot($Report, $State, [string] $Release, $Images, [string] $Keycloak, [string] $Kind = 'deploy', [string] $Override) {
    $preScope, $postScope = if ($Kind -eq 'rollback') { 'rollback-target', 'post-rollback' } else { 'candidate', 'post-switch' }
    $previous = $State.active
    $target = Get-OtherSlot $previous
    $Report.slot = $target
    if ($State.slots.Contains($target)) { Write-Host "Slot $target ($($State.slots[$target].release)) is replaced; rollback will return to $($State.slots[$previous].release)." }
    Add-ReportStep $Report 'start' 'running' "Starting $Release in slot $target ..."
    # Recorded before the apply, so a failure removes whatever the apply created.
    $before = $State.slots[$target]
    $containers = Get-SlotContainers $target
    $applied = $false
    $State.slots[$target] = New-SlotEntry $Release $Images 'candidate'
    Save-SlotState $State
    try {
        Invoke-Plan -Apply -Slots $State.slots -Allowed (Get-SlotAddresses $target)
        $applied = $true
        Wait-Healthy @("$prefix-server-$target", "$prefix-web-$target") 300
        Add-ReportStep $Report 'validate' 'running' "Validating slot $target through the preview origin ..."
        Set-EdgeRouting $previous $target
        Invoke-Smoke -Port (Get-PreviewPort) -Slot $target -Fault (Get-DeployFault 'pre-switch') -Scope $preScope
    } catch {
        if (-not $applied -and (Get-SlotContainers $target) -ceq $containers) {
            # Refused, or failed before it touched the slot: nothing to remove, and a standby is still there.
            if ($before) { $State.slots[$target] = $before } else { $State.slots.Remove($target) }
            Save-SlotState $State
            throw "Slot $target was not changed; slot $previous keeps serving. $_"
        }
        Add-ReportStep $Report 'validate' 'failed' "$_"
        Save-SlotLogs $Report $target
        Set-EdgeRouting $previous $previous
        Remove-Slot $State $target
        throw "Slot $target failed before the switch; slot $previous kept serving throughout. $_"
    }
    Add-ReportStep $Report 'switch' 'running' "Switching the live origin to slot $target ..."
    Invoke-LiveSwitch $Report $State $target $Kind
    $Report.switchedAt = [DateTime]::UtcNow.ToString('o')
    try {
        Update-SharedServices $State $Images $Keycloak
        $Report.resources = Get-ResourceSnapshot
        Add-ReportStep $Report 'observe' 'running' "Watching slot $target for $(Get-ObserveSeconds) s ..."
        $problems = @(Watch-LiveSlot $target (Get-ObserveSeconds))
        if ($problems.Count) { throw "Slot $target failed while live: $($problems -join '; ')" }
        Invoke-Smoke -Slot $target -Fault (Get-DeployFault 'post-switch') -Scope $postScope
    } catch {
        $failure = "$_"
        # Of the last smoke test, which starts empty and was of this slot: the post-switch one that
        # failed, or the candidate one that passed (nothing) when the shared services or the watch failed.
        $unsafe = @($script:smokeUnsafe)
        Add-ReportStep $Report 'observe' 'failed' $failure
        Save-SlotLogs $Report $target
        Undo-Switch $Report $State $target $previous $Release $Images $Kind $failure $unsafe
    }
    $standby = Get-StandbyHealth $Report
    Save-SlotStanding $State $target 'verified' $previous $standby
    $extra = @{ slot = $target; previous = $State.slots[$previous].release; report = $Report.id; standby = $standby; status = 'succeeded' }
    # What a rollback with -Force redeployed although its last attempt had failed (Get-RollbackEntry).
    if ($Override) { $extra.override = $Override }
    Add-OutcomeHistory $Report $Kind $Release $Images $extra
    Write-Host "Slot $target is live with $Release. $(Get-StandbyMessage $State $previous $standby)"
}

# What the last post-switch smoke test found of the containers it does not
# require, the standby's among them: recorded beside a result that stands.
function Get-StandbyHealth($Report) {
    if (-not $script:smokeDegraded.Count) { return 'healthy' }
    Add-ReportStep $Report 'standby' 'degraded' ($script:smokeDegraded -join '; ')
    'degraded'
}

# What the operator can do with the standby: only a healthy one that holds a verified release is a way back.
function Get-StandbyMessage($State, [string] $Slot, [string] $Health) {
    $entry = $State.slots[$Slot]
    $standing = Get-SlotStanding $entry $Slot
    if ($standing -notin 'verified', 'degraded') { return "Slot $Slot ($($entry.release)) is kept until $($entry.retainUntil) for diagnostics, not as a rollback target ($standing): task demo:rollback refuses it without -Force; task demo:cleanup -- -Force removes it." }
    if ($Health -eq 'healthy') { return "Slot $Slot ($($entry.release)) stays ready until $($entry.retainUntil): task demo:rollback returns to it at once; task demo:cleanup removes it afterwards." }
    "Slot $Slot ($($entry.release)) is degraded: a rollback to it is refused until its containers run again; task demo:cleanup -- -Force removes it."
}

# Probes the live origin every two seconds; three failures in a row end the watch.
function Watch-LiveSlot([string] $Slot, [int] $Seconds) {
    $settings = Get-Settings
    $origin = "http://127.0.0.1:$($settings.http_port)"
    $publicHost = ([uri] $settings.public_url).Authority
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    $streak = 0
    while ([DateTime]::UtcNow -lt $deadline) {
        $problems = @(Test-LiveSlot $origin $publicHost $Slot $settings.public_url)
        $streak = if ($problems.Count) { $streak + 1 } else { 0 }
        if ($streak -ge 3) { return $problems }
        Start-Sleep -Seconds 2
    }
}

# One probe of the watch; what it returns are its problems. The containers first: one that the engine says does
# not run (stopped, restarting, paused, not healthy) has failed the probe, and the requests could only wait until
# the edge gives up on it (lb_try_duration, 5 s each) to say the same. Only on that answer: an engine that says
# nothing of a container (no status, or an inspect that failed) fails the probe too, as it always did, but nothing
# is concluded from silence, so the requests still go out and the report shows whether the slot served.
function Test-LiveSlot([string] $Origin, [string] $PublicHost, [string] $Slot, [string] $PublicUrl) {
    $down = @(); $silent = @()
    foreach ($name in "$prefix-server-$Slot", "$prefix-web-$Slot") {
        $read = Invoke-NativeCapture $containerExecutable ($dockerArgs + @('container', 'inspect', '--format', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', $name))
        $status = ($read.Output -join ' ').Trim()
        if ($read.ExitCode -ne 0 -or -not $status) { $silent += "the engine did not say whether $name runs (exit $($read.ExitCode))" }
        elseif ($status -notmatch '^running( healthy)?$') { $down += "$name is $status" }
    }
    if ($down.Count) { return $down + $silent }
    try {
        if ((Invoke-Http GET "$Origin/api/readyz" $PublicHost).Status -ne 200) { 'server not ready' }
        if ((Invoke-Http GET "$Origin/" $PublicHost).Status -ne 200) { 'storefront not rendered' }
        $rpc = Invoke-Http POST "$Origin/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts" $PublicHost 'application/grpc-web+proto' ([byte[]] @(0, 0, 0, 0, 0)) $PublicUrl
        if ($rpc.Status -ne 200 -or ($rpc.Headers['grpc-status'] ?? [regex]::Match($rpc.Body, 'grpc-status:\s*(\d+)').Groups[1].Value) -ne '0') { 'catalog call failed' }
    } catch { "request failed: $($_.Exception.Message)" }
    $silent
}

function Invoke-Rollback {
    $state = Assert-SlotsReady
    $current = $state.slots[$state.active].release
    $standby = Get-OtherSlot $state.active
    $instant = -not $Image -and $state.slots.Contains($standby) -and $state.slots[$standby].role -eq 'standby'
    # A standby that is not a verified release is refused here, or chosen with -Force.
    $standing = if ($instant) { Assert-StandbyEligible $state $standby }
    # Not a release whose last deploy or rollback failed behind the switch, nor one an interrupted switch left live: stops when none is left.
    $entry = if (-not $Image -and -not $instant) { Get-RollbackEntry $current }
    $release = if ($Image) { $Image } elseif ($instant) { $state.slots[$standby].release } else { $entry['release'] }
    $images = if ($Image) { Get-Image $Image } elseif ($instant) { $state.slots[$standby].images } else { Restore-ReleaseImages $entry['images'] }
    $report = New-DeployReport 'rollback' $release $state
    try {
        Assert-RollbackSafe (Get-State) $release $images $state.slots[$state.active].images.backend
        if ($instant) { Invoke-InstantRollback $report $state $standby $standing }
        else { Publish-Slot $report $state $release $images $state.keycloak 'rollback' $(if ($entry) { $entry['override'] }) }
        Complete-DeployReport $report 'succeeded'
    } catch { Complete-DeployReport $report $(if ($report.status -eq 'rolled-back') { 'rolled-back' } else { 'failed' }) $_; throw }
}

# The standby slot still runs the previous release: validate it, switch back.
# $Standing is what the slot is recorded as once it serves (Assert-StandbyEligible).
function Invoke-InstantRollback($Report, $State, [string] $Slot, [string] $Standing = 'verified') {
    $previous = $State.active
    $was = Get-SlotStanding $State.slots[$Slot] $Slot
    $Report.slot = $Slot
    # Planned, not applied, before traffic moves: a configuration that also changes a shared container (the
    # edge, after an engine or a proxy change) is refused here, not by the worker's step behind the switch.
    Invoke-Plan -ImageOverride (Get-ServiceImages $State.slots[$Slot].images $State.keycloak) -Slots $State.slots -Allowed (Get-SharedAddresses $State $State.keycloak)
    Add-ReportStep $Report 'validate' 'running' "Validating standby slot $Slot through the preview origin ..."
    Wait-Healthy @("$prefix-server-$Slot", "$prefix-web-$Slot") 60
    Set-EdgeRouting $previous $Slot
    # The live slot may be the reason for the rollback: only the standby and the shared services must be up.
    Invoke-Smoke -Port (Get-PreviewPort) -Slot $Slot -Scope rollback-target
    Add-ReportStep $Report 'switch' 'running' "Switching the live origin back to slot $Slot ..."
    Invoke-LiveSwitch $Report $State $Slot 'rollback'
    $Report.switchedAt = [DateTime]::UtcNow.ToString('o')
    try {
        Update-SharedServices $State $State.slots[$Slot].images $State.keycloak
        Invoke-Smoke -Slot $Slot -Scope post-rollback
    } catch { Stop-SwitchedRollback $Report $State $Slot $previous "$_" }
    $standby = Get-StandbyHealth $Report
    Save-SlotStanding $State $Slot $Standing $previous $standby
    $extra = @{ slot = $Slot; previous = $State.slots[$previous].release; report = $Report.id; standby = $standby; status = 'succeeded' }
    if ($Standing -ne 'verified') { $extra.override = $was }
    Add-OutcomeHistory $Report 'rollback' $State.slots[$Slot].release $State.slots[$Slot].images $extra
    Write-Host "Rolled back to $($State.slots[$Slot].release) in slot $Slot without rebuilding or pulling. $(Get-StandbyMessage $State $previous $standby)"
}

# Removes the standby slot once its retention has passed (or with -Force), then
# release images no container uses and no recent deploy needs. Never volumes,
# networks or shared services: the plan may only delete the standby's containers.
function Invoke-SlotCleanup {
    $state = Assert-SlotsReady
    $report = New-DeployReport 'cleanup' $state.slots[$state.active].release $state
    try {
        $standby = Get-OtherSlot $state.active
        if ($state.slots.Contains($standby)) {
            $until = (Get-RetentionEnd $state.slots[$standby]) ?? [DateTime]::UtcNow
            if ($until -gt [DateTime]::UtcNow -and -not $Force) {
                Write-Host "Slot $standby ($($state.slots[$standby].release)) is kept for rollback until $($until.ToString('o')); pass -Force to remove it now."
            } else {
                Add-ReportStep $report 'retire' 'running' "Removing standby slot $standby ($($state.slots[$standby].release)) ..."
                Set-EdgeRouting $state.active $state.active
                Remove-Slot $state $standby
            }
        }
        $report.removedImages = @(Remove-UnusedReleaseImages)
        Complete-DeployReport $report 'succeeded'
    } catch { Complete-DeployReport $report 'failed' $_; throw }
}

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
    $deployed, $live = (Get-Settings)['release'], $state.slots[$state.active].release
    if ($deployed -and $deployed -cne $live) { Write-Warning "The settings name $deployed as deployed, but live slot $($state.active) runs $($live): a switch was interrupted, or the worker did not follow a reconcile, so the worker may still run $deployed. A deploy or rollback that completes records it again; task demo:up without -Image applies $live." }
    # Read, never changed: where requests go is what Caddy shows, not what the lines above record.
    try { $seen = Get-EdgeRouting } catch { Write-Host "  Routing    : unknown ($_)"; return }
    Write-Host "  Routing    : Caddy serves the live origin from slot $($seen.live) and the preview origin from slot $($seen.preview)"
    if ($seen.live -cne $state.active) { Write-Warning "Caddy serves the live origin from slot $($seen.live), but the saved slot state names slot $($state.active): the next deploy, rollback or cleanup makes the saved state follow the routing and stops (docs/deployment/blue-green.md, After an interrupted switch)." }
}
