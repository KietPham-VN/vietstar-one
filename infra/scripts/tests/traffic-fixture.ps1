# The disposable fixture of the blue-green traffic harness (traffic-harness.ps1, which dot-sources this file after
# demo/slots.ps1, demo/switch.ps1 and demo/recovery.ps1): the pinned Caddy with the edge template and the routing files the product
# writes, slot stand-ins (traffic-service.ts), a probe container and the traffic client, all on one internal network
# of the selected runtime, each with a memory limit and nothing published.
#
# The product's deploy, rollback, cleanup and recovery functions run unchanged. What they need from the rest of
# demo.ps1 is a stand-in here, named as the product names it, and says so in the report:
#   Invoke-Plan      Terraform: starts and removes the stand-in containers of the slots it is given
#   Wait-Healthy     container health: the stand-in's own readiness, for at most $ReadinessSeconds
#   Invoke-Smoke, Test-LiveSlot   the smoke test and the live watch: the same three requests through the edge; the
#                    watch reads the slot's containers first, as the product's does (live-watch.tests.ps1)
#   the worker and Keycloak       no container: a name that only fails when a scenario injects it
#   backup, migrations, schema guards, history, reports, release images and the release in the settings:
#                    recorded in memory, nothing else
# Hooks let a scenario act at a point of the product's own sequence: 'step:<name>' when the product announces a
# report step, 'plan' when it asks for an apply, 'worker' when it waits for the worker. Each fires once.

# Diagnostics, off unless VIETSTAR_TRAFFIC_TRACE=1: the client and every stand-in write what they sent and received
# to this directory (traffic-client.ts), the harness the moments of its own steps on the same clock (events.jsonl),
# and Invoke-Scenario keeps it, with the edge's log, as traffic-trace-<clients>-<scenario> beside the results.
$traceDir = if ($env:VIETSTAR_TRAFFIC_TRACE -eq '1') { Join-Path $work 'trace' }
function Get-TraceArguments([string] $Name) { if ($traceDir) { '-e', "TRACE_FILE=/trace/$Name.jsonl", '-v', "${traceDir}:/trace" } }
function Add-TraceEvent([string] $Name) {
    if ($traceDir) { [IO.File]::AppendAllText((Join-Path $traceDir 'events.jsonl'), "{`"event`":`"$Name`",`"at`":$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())}`n") }
}
function Save-Trace([DateTime] $Since, [string] $Name) {
    if (-not $traceDir) { return }
    Save-EdgeLog $Since "$Name.edge.log"
    $kept = Join-Path $OutputDirectory $Name
    Remove-Item -LiteralPath $kept -Recurse -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $traceDir -Destination $kept
    $null = New-Item -ItemType Directory -Path $traceDir
}

$nextAddress = 20
$handshakeSeconds = 2
$hooks = @{}
$faults = @{}
$history = [Collections.Generic.List[object]]::new()
$deployed = $null
$said = [Collections.Generic.List[string]]::new()

function Invoke-Hook([string] $Name) {
    $hook = $script:hooks[$Name]
    if ($hook) { $script:hooks.Remove($Name); & $hook }
}

# An injected failure: the message while it has times left, nothing afterwards.
function Set-Fault([string] $Name, [string] $Message, [int] $Times = 1) { $script:faults[$Name] = @{ Message = $Message; Times = $Times } }
function Get-Fault([string] $Name) {
    $fault = $script:faults[$Name]
    if (-not $fault) { return }
    if (--$fault.Times -le 0) { $script:faults.Remove($Name) }
    $fault.Message
}

function Invoke-Engine([string[]] $Arguments) { Invoke-NativeCapture $containerExecutable ($dockerArgs + $Arguments) }
# Nothing when the inspect failed, whatever it printed.
function Get-ContainerStatus([string] $Name) {
    $read = Invoke-Engine @('container', 'inspect', '--format', '{{.State.Status}}', $Name)
    if ($read.ExitCode -eq 0) { ($read.Output -join '').Trim() }
}

# --- Containers -------------------------------------------------------------------------

function Start-StandIn([string] $Role, [string] $Slot, [string] $Release) {
    $mode = if ($Role -eq 'server' -and $Release -match '-(crash|unready)$') { $Matches[1] } else { 'ok' }
    # An address of its own, never one a removed container had a moment ago: on rootless Podman a container started
    # at the address of one just removed stayed unreachable from its neighbours for more than ten seconds.
    $script:nextAddress = if ($nextAddress -ge 250) { 20 } else { $nextAddress + 1 }
    $trace = @(Get-TraceArguments "$Role-$Slot-$nextAddress")
    Invoke-Docker run --detach --name "$prefix-$Role-$Slot" --network $tag --network-alias "$Role-$Slot" --ip "$subnet.$nextAddress" `
        --memory 96m --read-only --label $label --label "io.vietstar-one.release=$Release" -e "ROLE=$Role" -e "SLOT=$Slot" -e "RELEASE=$Release" `
        -e "PORT=$(if ($Role -eq 'server') { 8000 } else { 4000 })" -e "MODE=$mode" -e "SESSION_KEY=$sessionKey" -v "${testDir}:/test:ro" `
        @trace $bunImage bun /test/infra/scripts/tests/traffic-service.ts | Out-Null
    Add-TraceEvent "started $Role-$Slot at $subnet.$nextAddress"
}

# Kills first: the stand-ins have no signal handler, and a removal must not wait for a stop timeout.
function Remove-Container([string] $Name) {
    Add-TraceEvent "remove $Name"
    $null = Invoke-Engine @('kill', $Name)
    $removed = Invoke-Engine @('rm', '--force', $Name)
    if ($removed.ExitCode -ne 0 -and (Get-ContainerStatus $Name)) { throw "$Name was not removed: $($removed.Errors -join ' ')" }
}

function Get-StandInRelease([string] $Name) {
    $read = Invoke-Engine @('container', 'inspect', '--format', '{{index .Config.Labels "io.vietstar-one.release"}}', $Name)
    if ($read.ExitCode -eq 0) { ($read.Output -join '').Trim() }
}

# Sends every request of $Requests (name -> path, port, method, headers) at once with fault-client.ts, from the probe
# container (not the forwarder's address) unless another one is named; name -> status, headers, body.
function Invoke-Probe([hashtable] $Requests, [string] $Target = $caddyIp, [string] $Container = "$tag-probe") {
    $file = "requests-$([Guid]::NewGuid().ToString('N').Substring(0, 8)).json"
    foreach ($request in $Requests.Values) { if (-not $request.Contains('timeout')) { $request.timeout = 12000 } }
    [IO.File]::WriteAllText((Join-Path $controlDir $file), ($Requests | ConvertTo-Json -Depth 5))
    try {
        $read = Invoke-Engine @('exec', '-e', "TARGET=$Target", '-e', "HOST=$publicHost", '-e', "REQUESTS=/test/ctl/$file", $Container, 'bun', '/test/infra/scripts/tests/fault-client.ts')
        if ($read.ExitCode -ne 0) { throw "The probe failed (exit $($read.ExitCode)): $($read.Errors -join ' ')" }
        ($read.Output -join "`n") | ConvertFrom-Json -AsHashtable
    } finally { Remove-Item -LiteralPath (Join-Path $controlDir $file) -Force -ErrorAction SilentlyContinue }
}

# What the smoke test and the live watch ask of a slot through the edge's port: its server ready, a page, a catalog call.
function Get-SlotProblems([int] $Port, [string] $Release) {
    $answers = Invoke-Probe @{
        ready = @{ path = '/api/readyz'; port = $Port }
        page = @{ path = '/'; port = $Port; headers = @{ Accept = 'text/html' } }
        rpc = @{ path = '/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts'; port = $Port; method = 'POST'; headers = @{ 'Content-Type' = 'application/grpc-web+proto' } }
    }
    if ($answers.ready.status -ne 200 -or $answers.ready.headers['x-stand-in-release'] -cne $Release) { "Server ready (status $($answers.ready.status), release '$($answers.ready.headers['x-stand-in-release'])', expected '$Release')" }
    if ($answers.page.status -ne 200 -or $answers.page.body -notmatch "data-release=`"$([regex]::Escape($Release))`"") { "Storefront rendered (status $($answers.page.status))" }
    if ($answers.rpc.status -ne 200 -or $answers.rpc.body -notmatch 'grpc-status:0') { "Catalog call (status $($answers.rpc.status))" }
}

# --- Stand-ins for what the product functions call ---------------------------------------

function Read-Json([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable }
function Write-PrivateJson([string] $File, $Value) { [IO.File]::WriteAllText($File, ($Value | ConvertTo-Json -Depth 10)) }
# As the real settings: they name the images of a release once one is saved. A deploy reads settings without
# images on an instance with a slot state as a first deployment that did not finish, which is Terraform's.
function Get-Settings { @{ http_port = 8080; preview_port = 8081; public_url = "https://$publicHost"; release = $script:deployed; images = $(if ($script:deployed) { @{ backend = $script:deployed; web = $script:deployed } }) } }
function Get-Image([string] $Reference) { [ordered] @{ backend = $Reference; web = $Reference; keycloak = 'keycloak' } }
function Get-MigratePlan { @{ compatible = $true; pending = @(); pendingContract = @(); unknown = @() } }
function Test-Provisioned { $true }
function Invoke-Backup { 'stand-in' }
function Restore-ReleaseImages($Images) { $Images }
function Get-DemoHistory { $script:history.ToArray() }
function Read-DemoHistory { [pscustomobject] @{ Entries = @(Get-DemoHistory); Cuts = @(); Doubt = $null } }
function Assert-Initialized { }
function Assert-Image { }
function Assert-RollbackSafe { }
function Get-State { }
function Save-Release([string] $Release, $Images) { $script:deployed = $Release }
function Save-SlotLogs { }
function Get-ResourceSnapshot { }
function Remove-UnusedReleaseImages { }

function New-DeployReport([string] $Action, [string] $Release, $State) {
    [ordered] @{ id = "$Action-$($script:history.Count)"; action = $Action; release = $Release; status = 'running'; slot = $null; switchedAt = $null
        resources = $null; backup = $null; migrations = $null; removedImages = @(); error = $null; steps = [Collections.Generic.List[object]]::new() }
}
function Add-ReportStep($Report, [string] $Name, [string] $Status, [string] $Detail) {
    $Report.steps.Add([ordered] @{ step = $Name; status = $Status; detail = $Detail })
    $script:said.Add("[$Name $Status] $Detail")
    if ($Status -eq 'running') { Invoke-Hook "step:$Name" }
}
function Complete-DeployReport($Report, [string] $Status, $ErrorRecord) { $Report.status = $Status; if ($ErrorRecord) { $Report.error = "$ErrorRecord" }; $script:lastReport = $Report }
function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup, [hashtable] $Extra = @{}) {
    $script:history.Add(@{ action = $Kind; release = $Release; images = $Images } + $Extra)
}

# Terraform's part: the containers of the slots it is given exist with their release, the others do not.
function Invoke-Plan([switch] $Apply, $ImageOverride, $Slots, [string[]] $Allowed) {
    Invoke-Hook 'plan'
    if (-not $Apply -or $null -eq $Slots) { return }
    foreach ($slot in $slotNames) {
        foreach ($role in 'server', 'web') {
            $name = "$prefix-$role-$slot"
            $current = Get-StandInRelease $name
            $wanted = if ($Slots.Contains($slot)) { $Slots[$slot].release }
            if ($current -and $current -cne $wanted) {
                if (-not $wanted -and ($fault = Get-Fault 'plan-remove')) { throw $fault }
                Remove-Container $name
            }
            if ($wanted -and $current -cne $wanted) { Start-StandIn $role $slot $wanted }
        }
    }
}

# The product waits up to 300 s for a slot's health check; the stand-in has none, so its own readiness is asked
# directly, for at most $ReadinessSeconds. A container that exited fails at once, as it does in the product.
function Wait-Healthy([string[]] $Names, [int] $Seconds = 120) {
    foreach ($name in $Names) {
        if ($name -notmatch "^$([regex]::Escape($prefix))-(server|web)-(blue|green)$") {
            $service = $name.Substring($prefix.Length + 1)
            Invoke-Hook $service
            if ($fault = Get-Fault $service) { throw $fault }
            continue
        }
        $role, $slot = $Matches[1], $Matches[2]
        $deadline = [DateTime]::UtcNow.AddSeconds([Math]::Min($Seconds, $ReadinessSeconds))
        while ($true) {
            $status = Get-ContainerStatus $name
            if ($status -eq 'running') {
                $answer = (Invoke-Probe @{ ready = @{ path = $(if ($role -eq 'server') { '/api/readyz' } else { '/' }); port = $(if ($role -eq 'server') { 8000 } else { 4000 }); timeout = 2000 } } "$role-$slot").ready
                if ($answer.status -eq 200) { break }
                $status = 'unhealthy'
            }
            if ($status -ne 'unhealthy' -or [DateTime]::UtcNow -gt $deadline) { throw "$name did not become ready ($status). See task demo:logs -- -Service <name>." }
            Start-Sleep -Milliseconds 300
        }
    }
}

function Invoke-Smoke([int] $Port, [string] $Slot, [string] $Fault, [string] $Scope = 'full') {
    $script:smokeUnsafe = @()
    $state = Get-SlotState
    if (-not $Slot) { $Slot = $state.active }
    $other = Get-OtherSlot $Slot
    # As the real one: the containers a scope does not require are reported, not hidden.
    $script:smokeDegraded = @(foreach ($role in 'server', 'web') {
            if ($state.slots.Contains($other) -and ($status = Get-ContainerStatus "$prefix-$role-$other") -ne 'running') { "$prefix-$role-$other is $status, not running" }
        })
    $failed = @(@(Get-Fault "smoke:$Scope") + @(Get-SlotProblems $(if ($Port) { $Port } else { 8080 }) $state.slots[$Slot].release) | Where-Object { $_ })
    if ($failed.Count) { throw "Smoke test failed: $($failed -join ', ')." }
}

function Test-LiveSlot([string] $Origin, [string] $PublicHost, [string] $Slot, [string] $PublicUrl) {
    # In the product's order: a container that the engine says does not run fails the probe without a request.
    $states = @(foreach ($name in "$prefix-server-$Slot", "$prefix-web-$Slot") { @{ Name = $name; Status = Get-ContainerStatus $name } })
    $down = @($states | Where-Object { $_.Status -and $_.Status -ne 'running' } | ForEach-Object { "$($_.Name) is $($_.Status)" })
    $silent = @($states | Where-Object { -not $_.Status } | ForEach-Object { "the engine did not say whether $($_.Name) runs" })
    if ($down.Count) { return $down + $silent }
    Get-SlotProblems 8080 (Get-SlotState).slots[$Slot].release
    $silent
}

# The product's watch probes in a thread from the switch on, where these stand-ins do not exist: here the same loop
# runs in the observation time only, in step with the hooks. No database stands behind the harness.
function Test-DatabaseLost { $false }
function Start-LiveWatch([string] $Slot) {
    @{ Slot = $Slot; Origin = ''; Preview = ''; PublicHost = $publicHost; PublicUrl = "https://$publicHost"; Until = [DateTime]::MaxValue; FirstProbeAt = $null; Probes = 0; Failures = [Collections.Generic.List[object]]::new() }
}
function Complete-LiveWatch($Report, $Watch, [int] $Seconds) { $Watch.Until = [DateTime]::UtcNow.AddSeconds($Seconds); Watch-LiveSlot $Watch }

# --- The fixture -------------------------------------------------------------------------

function Start-Fixture {
    foreach ($directory in $work, $testDir, $controlDir, (Join-Path $testDir 'infra/scripts/tests'), (Join-Path $testDir 'scripts/perf')) { $null = New-Item -ItemType Directory -Path $directory -Force }
    New-PrivateDirectory $privateDir -AllowExisting
    New-PrivateDirectory $lockState -AllowExisting
    if ($traceDir) { $null = New-Item -ItemType Directory -Path $traceDir -Force }
    foreach ($file in 'traffic-client.ts', 'traffic-service.ts', 'fault-client.ts') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) (Join-Path $testDir "infra/scripts/tests/$file") }
    Copy-Item -LiteralPath (Join-Path $root 'scripts/perf/traffic.ts') (Join-Path $testDir 'scripts/perf/traffic.ts')
    Write-EdgeRouting 'blue' 'blue'
    $slots = @($slotNames | ForEach-Object { @{ name = $_; server = "server-${_}:8000"; web = "web-${_}:4000" } })
    $sites = @(@{ port = 8080; source = '{file./etc/caddy/live/live}' }, @{ port = 8081; source = '{file./etc/caddy/live/preview}' })
    $caddyfile = Format-EdgeCaddyfile $root @{ live = '{file./etc/caddy/live/live}'; hosts = $publicHost; forwarder = "$forwarderIp/32"; keycloak = 'keycloak' } $slots $sites -Noindex
    [IO.File]::WriteAllText((Join-Path $work 'Caddyfile'), $caddyfile)
    Invoke-Docker network create --internal --subnet "$subnet.0/24" --label $label $tag | Out-Null
    # As the caddy module runs it: the Caddyfile in the container, the routing directory mounted read-only.
    Invoke-Docker run --detach --name "$prefix-caddy" --network $tag --ip $caddyIp --memory 128m --read-only --tmpfs /data --tmpfs /config --label $label `
        -v "$(Join-Path $work 'Caddyfile'):/etc/caddy/Caddyfile:ro" -v "$(Get-EdgeDirectory):/etc/caddy/live:ro" $caddyImage | Out-Null
    Invoke-Docker run --detach --name "$tag-probe" --network $tag --ip "$subnet.3" --memory 128m --read-only --label $label -v "${testDir}:/test:ro" `
        $bunImage bun -e 'setInterval(() => {}, 1 << 30)' | Out-Null
    Wait-Until { (Invoke-Probe @{ health = @{ path = '/healthz'; timeout = 2000 } }).health.status -eq 200 } 'The edge' 30
    $script:caddyStarted = Invoke-Docker container inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$prefix-caddy"
}

# Removes exactly what the fixture created: its labelled containers by ID, its network, its work directory.
# The edge's log of one scenario, kept when it did not end clean: it shows what the edge did with a request that
# failed, or that the request never reached it. The template logs no header and no query. The runtime keeps only
# the end of a long log, so this is read right after the scenario.
function Save-EdgeLog([DateTime] $Since, [string] $Name) {
    $log = Invoke-Engine @('logs', '--since', $Since.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), "$prefix-caddy")
    if ($log.ExitCode -ne 0) { return }
    $null = New-Item -ItemType Directory -Path $OutputDirectory -Force
    [IO.File]::WriteAllLines((Join-Path $OutputDirectory $Name), [string[]] @($log.Output + $log.Errors))
}

function Remove-Fixture {
    foreach ($id in @((Invoke-Engine @('ps', '--all', '--quiet', '--filter', "label=$label")).Output)) { if ($id) { Remove-Container $id } }
    $null = Invoke-Engine @('network', 'rm', $tag)
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

# Between scenarios: no slot, no client, no fault, no history; the edge and the probe stay.
function Reset-Fixture {
    $left = @((Invoke-Engine @('ps', '--all', '--filter', "label=$label", '--format', '{{.Names}}')).Output | Where-Object { $_ -and $_ -notin "$prefix-caddy", "$tag-probe" })
    # Bun's listener completes a connection only when its first byte arrives, or after the kernel's 1 s handshake
    # timer. Until then a connection that Caddy opened and has not used yet exists for Caddy alone: killing the
    # stand-in sends it no FIN, Caddy keeps it in its pool under the stand-in's name, and the first request the next
    # scenario sends on it goes to an address that is gone and gets no answer (the product's servers complete every
    # connection at once, so their peers do learn of a stop). No client runs here, so no new one is opened meanwhile.
    if ($left -match "^$([regex]::Escape($prefix))-(server|web)-") { Start-Sleep -Seconds $handshakeSeconds }
    foreach ($name in $left) { Remove-Container $name }
    Get-ChildItem -LiteralPath $controlDir -File | Remove-Item -Force
    Remove-Item -LiteralPath $slotStateFile -Force -ErrorAction SilentlyContinue
    $script:hooks.Clear(); $script:faults.Clear(); $script:history.Clear(); $script:said.Clear()
    # The action's parameters as demo.ps1 has them when none is given: a scenario's -Force never reaches the next one.
    $script:Force = $false; $script:Image = ''; $script:deployed = $null
}

# The slots as a finished deploy leaves them: $Active live, the other one (when given a release) the standby.
function Initialize-Slots([string] $Active, [hashtable] $Releases) {
    $state = New-SlotState $Active $Releases[$Active] (Get-Image $Releases[$Active]) 'keycloak'
    $other = Get-OtherSlot $Active
    if ($Releases[$other]) {
        $state.slots[$other] = New-SlotEntry $Releases[$other] (Get-Image $Releases[$other]) 'standby'
        $state.slots[$other].retainUntil = [DateTime]::UtcNow.AddMinutes(60).ToString('o')
    }
    Save-SlotState $state
    Save-Release $Releases[$Active]
    Invoke-Plan -Apply -Slots $state.slots
    Wait-Healthy @($state.slots.Keys | ForEach-Object { "$prefix-server-$_"; "$prefix-web-$_" })
    Set-EdgeRouting $Active $(if ($Releases[$other]) { $other } else { $Active }) | Out-Null
}

# --- Traffic -----------------------------------------------------------------------------

# Replaces the phase file in one rename: from its next request on, the client counts in this phase, against these
# releases and these expected failures (kind or '*' -> classes).
function Set-Phase([string] $Name, [string[]] $Releases, [hashtable] $Allow = @{}, [switch] $Stop) {
    $allowed = @{}
    foreach ($kind in $Allow.Keys) { $allowed[$kind] = @($Allow[$kind]) }
    $temp = Join-Path $controlDir "phase.$([Guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temp, ([ordered] @{ name = $Name; releases = @($Releases); allow = $allowed; stop = [bool] $Stop } | ConvertTo-Json -Depth 5 -Compress))
    Move-Item -LiteralPath $temp -Destination (Join-Path $controlDir 'phase.json') -Force
    Add-TraceEvent "phase $Name"
}

function Start-Traffic([int] $Concurrency, [int] $BoundSeconds) {
    $trace = @(Get-TraceArguments 'client')
    Invoke-Docker run --detach --name "$tag-client" --network $tag --ip $forwarderIp --memory 256m --read-only --label $label `
        -e "TARGET=http://${caddyIp}:8080" -e "HOST=$publicHost" -e "CONCURRENCY=$Concurrency" -e "PACE_MS=$PaceMs" -e "SEED=$Seed" `
        -e "DURATION_MS=$($BoundSeconds * 1000)" -e 'PHASE_FILE=/test/ctl/phase.json' -e "SESSION_ID=$sessionId" -e "SESSION_COOKIE=sid=$sessionId.$sessionSignature" `
        -v "${testDir}:/test:ro" @trace $bunImage bun /test/infra/scripts/tests/traffic-client.ts | Out-Null
    Wait-Until { (Invoke-Engine @('logs', "$tag-client")).Output -contains 'traffic started' } 'The traffic client' 20
}

# Ends the traffic and returns the client's counts; null when it printed none.
function Stop-Traffic {
    if (-not (Get-ContainerStatus "$tag-client")) { return }
    Set-Phase 'stop' @() -Stop
    $null = Invoke-Engine @('wait', "$tag-client")
    $line = @((Invoke-Engine @('logs', "$tag-client")).Output | Where-Object { $_ -like '{*' }) | Select-Object -Last 1
    Remove-Container "$tag-client"
    if ($line) { $line | ConvertFrom-Json -AsHashtable }
}

# One reading of the runtime's stats for the running fixture containers; no line when the runtime gives none.
function Add-StatsSample {
    $names = @((Invoke-Engine @('ps', '--filter', "label=$label", '--format', '{{.Names}}')).Output | Where-Object { $_ })
    if (-not $names) { return }
    $read = Invoke-Engine (@('stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}') + $names)
    if ($read.ExitCode -eq 0) { foreach ($line in $read.Output) { if ($line -like "$tag-*") { $script:run.stats.Add($line.Substring($tag.Length + 1)) } } }
}
