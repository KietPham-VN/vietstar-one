#Requires -Version 7.4
# Rehearses blue-green deployment end to end (vietstar-docs:blue-green) on
# a disposable DEMO verification instance, through demo.ps1 itself, while two
# probes run against the live origin the whole time:
#
#   load-client.ts     readiness, the public catalog over gRPC-Web and a page,
#                      8 concurrent loops: any failed request fails the rehearsal
#   session-client.ts  one BFF session (signed in through Keycloak once), checked
#                      every 250 ms with GetCurrentUser: it must never lapse
#
# Before them, the instance's network (demo/network.ps1), on whichever engine runs the rehearsal: 112 container
# starts take their addresses from the dynamic range only, Caddy and the pod get their fixed ones back afterwards,
# and a second plan is empty.
#
# Scenarios, each checked against the slot state, history and reports:
#   0. a deploy that would also change the edge: refused before the backup, no slot left behind
#   1. a deploy whose validation fails before the switch: the live slot never changes
#   2. a deploy that fails while live: rolled back automatically
#   3. a successful deploy: the new release is live, the previous one standby
#   4. a manual rollback: the standby is live again, without rebuilding or pulling
#   5. cleanup: the standby slot is removed, volumes and shared services stay
#   6. network migration (demo/network-migration.ps1), after the probes stopped, for it is an outage: a dry run and
#      a foreign attachment change nothing; then onto a network without the dynamic range, which is what an instance
#      from before it has, and onto one with it, keeping volumes and data. The outage is measured from outside.
#
# -From and -To are two releases (<repo>:local-<tag> or <repo>:sha-<commit>)
# whose backend has vietstar-admin migrate-plan. Never touches the real demo:
# needs VIETSTAR_DEMO_STATE_DIR (a separate state directory) and an instance
# name other than default and verify. Removes the instance at the end unless
# -Keep. Runs on the instance's container runtime, which demo.ps1 chooses and
# records at init (Docker, or rootless Podman on Linux). Needs Terraform and
# Bun. CI: scripts/ci/blue-green.sh.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $From,
    [Parameter(Mandatory)] [string] $To,
    [ValidatePattern('^[a-z0-9]{1,16}$')] [string] $Instance = 'rehearsal',
    [string] $Subnet = '172.31.243.0/24',
    [int] $HttpPort = 18190,
    [int] $PreviewPort = 18290,
    [int] $TestMailboxPort = 18192,
    [string] $PublicUrl = 'https://rehearsal.example.test:8443',
    [int] $ObserveSeconds = 15,
    # The administrator the session probe signs in as: created, or given a new password if it exists.
    [string] $AdminUser = 'rehearsal.admin',
    [switch] $Keep
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$demo = Join-Path $root 'infra/scripts/demo.ps1'
if ($Instance -in 'default', 'verify') { throw "The rehearsal needs its own instance; '$Instance' is not one." }
if (-not $env:VIETSTAR_DEMO_STATE_DIR) { throw 'Set VIETSTAR_DEMO_STATE_DIR to a state directory of its own; the rehearsal never uses the real one.' }
$stateDir = Join-Path $env:VIETSTAR_DEMO_STATE_DIR $Instance
$work = Join-Path $env:VIETSTAR_DEMO_STATE_DIR "rehearsal-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$stopFile = Join-Path $work 'stop'
$publicHost = ([uri] $PublicUrl).Authority
$prefix = "vietstar-one-demo-$Instance"
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $root 'infra/scripts/lib/common.ps1')
. (Join-Path $root 'infra/scripts/lib/container-runtime.ps1')
$dockerArgs = @()
$env:VIETSTAR_NO_AUTODEPLOY = '1'

# The rehearsal's own looks at the engine go to the one init recorded for the instance (demo/runtime.ps1); an
# instance without a record is a Docker one.
function Use-InstanceRuntime {
    $file = Join-Path $stateDir 'runtime.json'
    $name = if (Test-Path -LiteralPath $file) { (Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable)['runtime'] } else { 'docker' }
    $runtime = if ($name -eq 'podman') { Get-PodmanRuntime } else { Get-DockerRuntime }
    # Not Use-ContainerRuntime: it clears DOCKER_CONTEXT, which the demo.ps1 runs below still need.
    $script:containerExecutable, $script:dockerArgs = $runtime.Executable, $runtime.Arguments
}

function Invoke-Demo([string] $Action, [string[]] $Arguments = @(), [string] $InputText) {
    Write-Host "> demo.ps1 $Action $($Arguments -join ' ')"
    $all = @($Action, '-Instance', $Instance) + $Arguments
    $output = if ($InputText) { $InputText | & pwsh -NoProfile -File $demo @all 2>&1 } else { & pwsh -NoProfile -File $demo @all 2>&1 }
    $script:lastOutput = ($output | Out-String)
    $script:lastOutput.TrimEnd() -split "`r?`n" | Select-Object -Last 12 | ForEach-Object { Write-Host "    $_" }
    $LASTEXITCODE
}

function Get-Slots { Get-Content -LiteralPath (Join-Path $stateDir 'slots.json') -Raw | ConvertFrom-Json -AsHashtable }
function Get-LastHistory { (Get-Content -LiteralPath (Join-Path $stateDir 'deployments.jsonl') | Select-Object -Last 1) | ConvertFrom-Json -AsHashtable }
function Get-LastReport {
    Get-ChildItem -LiteralPath (Join-Path $stateDir 'reports') -Filter '*.json' | Sort-Object LastWriteTimeUtc | Select-Object -Last 1 |
        ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json -AsHashtable }
}

function Assert-Equal($Actual, $Expected, [string] $What) {
    if ("$Actual" -cne "$Expected") { throw "$What was '$Actual', expected '$Expected'" }
}

# The live slot and its release, and which slots exist.
function Assert-Slots([string] $Live, [string] $Release, [string[]] $Present) {
    $slots = Get-Slots
    Assert-Equal $slots.active $Live 'live slot'
    Assert-Equal $slots.slots[$Live].release $Release 'live release'
    Assert-Equal (@($slots.slots.Keys | Sort-Object) -join ',') (@($Present | Sort-Object) -join ',') 'slots'
}

# Starts a probe with its own stdout; -InputText goes to its standard input, then closes it.
function Start-Probe([string] $Script, [hashtable] $Environment, [string] $InputText) {
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command bun).Source)
    $info.ArgumentList.Add((Join-Path $PSScriptRoot $Script))
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.RedirectStandardInput = $true
    $info.UseShellExecute = $false
    foreach ($key in $Environment.Keys) { $info.Environment[$key] = $Environment[$key] }
    $process = [Diagnostics.Process]::Start($info)
    if ($InputText) { $process.StandardInput.WriteLine($InputText) }
    $process.StandardInput.Close()
    @{ process = $process; output = $process.StandardOutput.ReadToEndAsync(); errors = $process.StandardError.ReadToEndAsync() }
}

function Stop-Probe($Probe, [string] $Name) {
    if (-not $Probe.process.WaitForExit(60000)) { $Probe.process.Kill(); throw "$Name did not stop." }
    $output = $Probe.output.Result.Trim()
    if ($Probe.process.ExitCode -ne 0 -or -not $output) { throw "$Name failed: $($Probe.errors.Result.Trim())" }
    $output | ConvertFrom-Json -AsHashtable
}

function Get-Address([string[]] $Names) {
    @(Invoke-Docker container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' @Names)
}

# 28 containers beside the instance's, started together four times while Caddy, whose fixed address is then free, is
# at rest. Several at once, because Docker gives out the lowest free address where Podman goes on from the last one.
function Test-DynamicRange {
    $network, $caddy, $image = "$prefix-network", "$prefix-caddy", (Resolve-ContainerImage $pinnedImages.pause)
    Write-Host "      network: $(Invoke-Docker network inspect $network | ConvertFrom-Json -AsHashtable | ForEach-Object { ($_['IPAM'] ?? $_['subnets']) | ConvertTo-Json -Compress -Depth 5 })"
    $base = $Subnet -replace '\.\d+/24$', ''
    $names = @(1..28 | ForEach-Object { "$prefix-range-$_" })
    $seen = [Collections.Generic.List[int]]::new()
    try {
        foreach ($name in $names) { Invoke-Docker create --name $name --network $network --label "io.vietstar-one.rehearsal=$prefix" $image | Out-Null }
        foreach ($round in 1..4) {
            Invoke-Docker stop $caddy | Out-Null
            Invoke-Docker start @names | Out-Null
            $given = @(Get-Address $names)
            if (@($given | Select-Object -Unique).Count -ne $names.Count) { throw "$($names.Count) running containers have $(@($given | Select-Object -Unique).Count) different addresses" }
            foreach ($address in $given) {
                if (-not $address.StartsWith("$base.")) { throw "a container got '$address', outside $Subnet" }
                $seen.Add([int] ($address -split '\.')[-1])
            }
            Invoke-Docker start $caddy | Out-Null
            Invoke-Docker stop --time 1 @names | Out-Null
        }
    } finally {
        # Caddy too, where a start above failed: the cases after this one, and an instance kept with -Keep, need it.
        & $containerExecutable @dockerArgs rm --force @names 2>$null | Out-Null
        & $containerExecutable @dockerArgs start $caddy 2>$null | Out-Null
    }
    # After the block above, so that a probe that failed is what is reported.
    $left = @(Invoke-Docker container ls --all --quiet --filter "label=io.vietstar-one.rehearsal=$prefix")
    if ($left.Count) { throw "$($left.Count) probe containers could not be removed; the instance cannot be removed beside them" }
    $range = $seen | Measure-Object -Minimum -Maximum
    Write-Host "      $($seen.Count) starts took .$($range.Minimum) to .$($range.Maximum) ($(@($seen | Select-Object -Unique).Count) different addresses)"
    if ($seen.Count -lt 100 -or $range.Minimum -lt 128 -or $range.Maximum -gt 254) { throw 'an address outside .128 to .254 was given out' }
    Assert-Equal ((Get-Address @("$prefix-app", $caddy)) -join ' ') "$base.20 $base.10" 'fixed addresses'
    # Not the containers in the pod's network namespace either: Podman shows the pod's address for them, Docker none.
    $all = @(Invoke-Docker container ls --quiet --filter "label=io.vietstar-one.instance=$prefix")
    $others = @(Invoke-Docker container inspect --format '{{.Name}} {{.HostConfig.NetworkMode}}' @all | Where-Object { $_ -notlike '* container:*' } |
        ForEach-Object { ($_ -split ' ')[0].TrimStart('/') } | Where-Object { $_ -notin "$prefix-app", $caddy })
    if (-not $others.Count) { throw 'no container of the instance has an address of its own' }
    $low = @(Get-Address $others | Where-Object { $_ -and [int] ($_ -split '\.')[-1] -lt 128 })
    if ($low.Count) { throw "a container of the instance without a fixed address has $($low -join ', ')" }
}

# One statement as the instance's database user, over the container's own socket.
function Invoke-RehearsalSql([string] $Sql) {
    $settings = Get-Content -LiteralPath (Join-Path $stateDir 'settings.tfvars.json') -Raw | ConvertFrom-Json -AsHashtable
    $user, $database = ($settings['postgres_user'] ?? 'vietstar_demo'), ($settings['postgres_database'] ?? 'vietstar_demo')
    "$(Invoke-Docker exec "$prefix-postgres" psql -U $user -d $database -X -q -A -t -v ON_ERROR_STOP=1 -c $Sql)".Trim()
}
# What a migration must not change, and what it must: volumes with their creation times, containers and network.
function Get-Kept {
    $volumes = @(Invoke-Docker volume ls --quiet --filter "label=io.vietstar-one.instance=$prefix" | Sort-Object)
    @(Invoke-Docker volume inspect --format '{{.Name}} {{.CreatedAt}}' @volumes) -join ', '
}
function Get-Identity {
    @(Invoke-Docker container ls --all --no-trunc --filter "label=io.vietstar-one.instance=$prefix" --format '{{.ID}} {{.State}}' | Sort-Object) +
    @(Invoke-Docker network ls --no-trunc --filter "name=$prefix-network" --format '{{.ID}}') -join ','
}

# Migrates while requests go to the live origin, and reports the time between the first and the last that failed.
function Invoke-MeasuredMigration([string[]] $Arguments, [string] $Name) {
    $stop = Join-Path $work "stop-$Name"
    $probe = Start-Probe 'load-client.ts' @{ TARGET = "http://127.0.0.1:$HttpPort"; HOST = $publicHost; ORIGIN = $PublicUrl; PATHS = 'real'; CONCURRENCY = '3'; PACE_MS = '100'; DURATION_MS = '1200000'; STOP_FILE = $stop }
    try { $code = Invoke-Demo 'network-migrate' ($Arguments + '-ConfirmNetworkReplacement') }
    finally { $null = New-Item -ItemType File -Path $stop -Force }
    $summary = Stop-Probe $probe 'the outage probe'
    if ($code -ne 0) { throw "the migration $Name failed" }
    $failed = @($summary.failures | ForEach-Object { ([DateTime] $_.at).ToUniversalTime() } | Sort-Object)
    $outage = if ($failed.Count) { ($failed[-1] - $failed[0]).TotalSeconds } else { 0 }
    Write-Host ("      {0}: requests failed for {1:N1} s ({2} of {3}); the action reports {4} s" -f $Name, $outage, $failed.Count, $summary.total, (Get-LastHistory).outage_seconds)
    if (-not $failed.Count) { throw 'no request failed: the probe did not see the outage' }
}

$load = $null
$session = $null
try {
    $null = New-Item -ItemType Directory -Path $work -Force
    Write-Host "Blue-green rehearsal on instance ${Instance}: $From -> $To"
    if ((Invoke-Demo 'init' @('-PublicUrl', $PublicUrl, '-HttpPort', $HttpPort, '-PreviewPort', $PreviewPort, '-TestMailboxPort', $TestMailboxPort, '-Subnet', $Subnet)) -ne 0) { throw 'init failed' }
    Use-InstanceRuntime
    $existing = Test-Path -LiteralPath (Join-Path $stateDir 'slots.json')
    if (-not $existing -or (Get-Slots).slots[(Get-Slots).active].release -cne $From) {
        if ((Invoke-Demo 'deploy' @('-Image', $From, '-ObserveSeconds', $ObserveSeconds)) -ne 0) { throw "deploying $From failed" }
    }
    $first = (Get-Slots).active
    $second = if ($first -eq 'blue') { 'green' } else { 'blue' }
    # An instance kept with -Keep can stand on the network without the range, from a run that failed between the two
    # migrations below, which begin with the range.
    if ($existing -and (Invoke-Demo 'network-migrate' @('-ConfirmNetworkReplacement')) -ne 0) { throw 'the kept instance could not be moved onto the range' }

    Test-Case 'the engine gives dynamic addresses from the reserved range only, and a second plan is empty' {
        Test-DynamicRange
        if ((Invoke-Demo 'plan') -ne 0 -or $lastOutput -notmatch 'Plan summary: no changes') { throw 'the plan after the deployment is not empty' }
    }

    # A synthetic administrator for the session probe: a random password held in memory, on standard input only.
    $user = $AdminUser
    $password = 'r-' + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(16)).ToLowerInvariant()
    if ((Invoke-Demo 'bootstrap-admin' @('-Username', $user, '-Email', "$user@example.test", '-PasswordStdin') $password) -ne 0) { throw 'bootstrap-admin failed' }
    if ($lastOutput -match 'already exists') {
        if ((Invoke-Demo 'recover-admin' @('-Username', $user, '-PasswordStdin', '-ConfirmRecover') $password) -ne 0) { throw 'recover-admin failed' }
    }

    $origin = "http://127.0.0.1:$HttpPort"
    $load = Start-Probe 'load-client.ts' @{ TARGET = $origin; HOST = $publicHost; ORIGIN = $PublicUrl; PATHS = 'real'; DURATION_MS = '3600000'; STOP_FILE = $stopFile }
    $ready = Join-Path $work 'session-ready'
    $session = Start-Probe 'session-client.ts' @{ TARGET = $origin; PUBLIC_URL = $PublicUrl; USERNAME_TO_SIGN_IN = $user; DURATION_MS = '3600000'
        STOP_FILE = $stopFile; READY_FILE = $ready } $password
    $deadline = [DateTime]::UtcNow.AddMinutes(3)
    while (-not (Test-Path -LiteralPath $ready)) {
        if ($session.process.HasExited -or [DateTime]::UtcNow -gt $deadline) {
            if (-not $session.process.HasExited) { $session.process.Kill() }
            throw "The session probe could not sign in: $($session.errors.Result.Trim())"
        }
        Start-Sleep -Seconds 1
    }

    Test-Case 'a release that changes shared containers is refused before the backup and leaves no slot behind' {
        # Another setting of the edge's Caddyfile, as a release with a changed Caddyfile would bring.
        $settingsFile = Join-Path $stateDir 'settings.tfvars.json'
        $original = [IO.File]::ReadAllText($settingsFile)
        $slotsBefore = [IO.File]::ReadAllText((Join-Path $stateDir 'slots.json'))
        $settings = $original | ConvertFrom-Json -AsHashtable
        $settings['noindex'] = -not $settings['noindex']
        try {
            [IO.File]::WriteAllText($settingsFile, ($settings | ConvertTo-Json -Depth 10))
            if ((Invoke-Demo 'deploy' @('-Image', $To, '-ObserveSeconds', $ObserveSeconds)) -eq 0) { throw 'the deploy succeeded' }
        } finally { [IO.File]::WriteAllText($settingsFile, $original) }
        $report = Get-LastReport
        if ($report.error -notmatch 'also changes module\.caddy\.docker_container\.this') { throw "failed for another reason: $($report.error)" }
        Assert-Equal (@($report.steps.step) -join ',') 'schema,plan' 'steps'
        # An existing instance (-Keep) may have a standby; the refusal keeps it too.
        Assert-Equal ([IO.File]::ReadAllText((Join-Path $stateDir 'slots.json'))) $slotsBefore 'slot state'
        if ((Invoke-Demo 'backup') -ne 0) { throw 'a backup after the refusal failed' }
    }

    Test-Case 'a release that fails validation never receives traffic' {
        $env:VIETSTAR_DEMO_DEPLOY_FAULT = 'pre-switch'
        try { $code = Invoke-Demo 'deploy' @('-Image', $To, '-ObserveSeconds', $ObserveSeconds) } finally { Remove-Item Env:VIETSTAR_DEMO_DEPLOY_FAULT }
        if ($code -eq 0) { throw 'the deploy succeeded' }
        Assert-Slots $first $From @($first)
        Assert-Equal (Get-LastReport).status 'failed' 'report status'
        if ((Get-LastReport).error -notmatch 'failed before the switch.*Injected fault: pre-switch') { throw "failed for another reason: $((Get-LastReport).error)" }
    }

    Test-Case 'a release that fails while live is rolled back automatically' {
        $env:VIETSTAR_DEMO_DEPLOY_FAULT = 'post-switch'
        try { $code = Invoke-Demo 'deploy' @('-Image', $To, '-ObserveSeconds', $ObserveSeconds) } finally { Remove-Item Env:VIETSTAR_DEMO_DEPLOY_FAULT }
        if ($code -eq 0) { throw 'the deploy succeeded' }
        Assert-Slots $first $From @($first)
        Assert-Equal (Get-LastReport).status 'rolled-back' 'report status'
        if ((Get-LastReport).error -notmatch 'rolled back automatically.*Injected fault: post-switch') { throw "failed for another reason: $((Get-LastReport).error)" }
        if (-not (Get-LastReport).resources) { throw 'no resource snapshot while both slots ran' }
        Assert-Equal (Get-LastHistory).action 'auto-rollback' 'last history entry'
    }

    Test-Case 'a deploy switches to the new release and keeps the previous one ready' {
        if ((Invoke-Demo 'deploy' @('-Image', $To, '-ObserveSeconds', $ObserveSeconds)) -ne 0) { throw 'the deploy failed' }
        Assert-Slots $second $To @($first, $second)
        Assert-Equal (Get-Slots).slots[$first].role 'standby' 'previous slot'
        Assert-Equal (Get-LastReport).status 'succeeded' 'report status'
        $worker = Invoke-Docker container inspect --format '{{.Image}}' "$prefix-worker"
        if ($worker -cne (Invoke-Docker image inspect --format '{{.Id}}' (Get-Slots).slots[$second].images.backend)) { throw 'the worker does not run the new release' }
    }

    Test-Case 'a rollback returns to the standby at once, without rebuilding or pulling' {
        if ((Invoke-Demo 'rollback' @('-ObserveSeconds', $ObserveSeconds)) -ne 0) { throw 'the rollback failed' }
        Assert-Slots $first $From @($first, $second)
        if ($lastOutput -notmatch 'without rebuilding or pulling') { throw 'not an instant rollback' }
        Assert-Equal (Get-LastHistory).action 'rollback' 'last history entry'
    }

    Test-Case 'cleanup removes the standby slot and nothing shared' {
        $volumes = (Invoke-Docker volume ls --quiet --filter "label=io.vietstar-one.instance=$prefix" | Sort-Object) -join ','
        if ((Invoke-Demo 'cleanup' @('-Force')) -ne 0) { throw 'cleanup failed' }
        Assert-Slots $first $From @($first)
        if (Invoke-Docker ps --all --quiet --filter "name=^$prefix-server-$second$") { throw "server-$second still exists" }
        Assert-Equal ((Invoke-Docker volume ls --quiet --filter "label=io.vietstar-one.instance=$prefix" | Sort-Object) -join ',') $volumes 'volumes'
    }

    $null = New-Item -ItemType File -Path $stopFile -Force
    Test-Case 'no request failed while the slots switched' {
        $summary = Stop-Probe $load 'the load probe'
        Write-Host "      $($summary.total) requests, slowest $($summary.slowestMs) ms"
        if ($summary.failures.Count) { throw "$($summary.failures.Count) of $($summary.total) failed, e.g. $($summary.failures[0] | ConvertTo-Json -Compress)" }
        if ($summary.total -lt 1000) { throw "only $($summary.total) requests were sent" }
    }
    Test-Case 'the signed-in session stayed valid across every switch' {
        $summary = Stop-Probe $session 'the session probe'
        Write-Host "      $($summary.calls) authenticated calls"
        if ($summary.failures.Count) { throw "$($summary.failures.Count) of $($summary.calls) failed, e.g. $($summary.failures[0] | ConvertTo-Json -Compress)" }
        if ($summary.calls -lt 100) { throw "only $($summary.calls) calls were made" }
    }

    Test-Case 'a network migration without its confirmation, or with a foreign container attached, changes nothing' {
        $before = Get-Identity
        if ((Invoke-Demo 'network-migrate' @('-Off')) -ne 0 -or $lastOutput -notmatch 'Dry run: nothing was changed') { throw 'the dry run failed' }
        Assert-Equal (Get-Identity) $before 'containers and network after the dry run'
        $foreign = "$prefix-foreign"
        Invoke-Docker run --detach --name $foreign --network "$prefix-network" --label "io.vietstar-one.rehearsal=$prefix" (Resolve-ContainerImage $pinnedImages.pause) | Out-Null
        try {
            $attached = Get-Identity
            if ((Invoke-Demo 'network-migrate' @('-Off', '-ConfirmNetworkReplacement')) -eq 0 -or $lastOutput -notmatch 'cannot be replaced') { throw 'the foreign container was not refused' }
            Assert-Equal (Get-Identity) $attached 'containers and network after the refusal'
        } finally { Invoke-Docker rm --force $foreign | Out-Null }
    }

    Test-Case 'a network migration keeps volumes and data and converges, off the dynamic range and onto it' {
        $marker = [Guid]::NewGuid().ToString('N')
        # With -Keep, one from a run that failed can be there.
        Invoke-RehearsalSql 'drop table if exists rehearsal_marker' | Out-Null
        Invoke-RehearsalSql "create table rehearsal_marker as select '$marker'::text as value" | Out-Null
        $kept, $slots = (Get-Kept), [IO.File]::ReadAllText((Join-Path $stateDir 'slots.json'))
        foreach ($step in @('without the range', @('-Off'), $false), @('onto the range', @(), $true)) {
            $before = (Get-Identity) -split ',' | Select-Object -Last 1
            Invoke-MeasuredMigration $step[1] $step[0]
            if ((Get-Identity) -like "*$before*") { throw "$($step[0]): the network is the one from before" }
            Assert-Equal "$(Get-Kept) $(Invoke-RehearsalSql 'select value from rehearsal_marker')" "$kept $marker" "$($step[0]): volumes and data"
            Assert-Equal ([IO.File]::ReadAllText((Join-Path $stateDir 'slots.json'))) $slots "$($step[0]): slot state"
            $settings = Get-Content -LiteralPath (Join-Path $stateDir 'settings.tfvars.json') -Raw | ConvertFrom-Json -AsHashtable
            Assert-Equal ([bool] $settings['dynamic_range']) $step[2] "$($step[0]): the setting"
            if ((Invoke-Demo 'plan') -ne 0 -or $lastOutput -notmatch 'Plan summary: no changes') { throw "$($step[0]): the plan afterwards is not empty" }
        }
        Test-DynamicRange
        Invoke-RehearsalSql 'drop table rehearsal_marker' | Out-Null
    }
} catch {
    $failures.Add("rehearsal: $($_.Exception.Message)")
    Write-Host "  FAIL  $($_.Exception.Message)"
} finally {
    $null = New-Item -ItemType File -Path $stopFile -Force -ErrorAction SilentlyContinue
    foreach ($probe in @($load, $session) | Where-Object { $_ }) { if (-not $probe.process.WaitForExit(30000)) { $probe.process.Kill() } }
    if ($failures.Count) {
        Invoke-Demo 'status' | Out-Null
        Write-Host $lastOutput
    }
    if (-not $Keep) { Invoke-Demo 'remove-instance' @('-ConfirmRemove') | Out-Null }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Complete-TestRun
