# The watch of a slot that just went live. Dot-sourced by demo.ps1 after demo/slots.ps1 and demo/smoke.ps1; uses its
# instance state and helpers. Start-LiveWatch loads it once more in a thread of its own, because the watch begins at
# the switch and the shared services are updated at the same time.
#
# Every two seconds one probe (Test-LiveSlot); three failures in a row end the watch, which undoes the switch. A
# failure during the first stall of the database that the previous slot shares is recorded and not counted: while it
# lasts, the recovery would refuse that slot (Undo-Switch validates it first). The watch cannot tell what caused the
# stall, and the new release may have: so one stall is excused, and everything after it counts.

# How long the server may take for /api/healthz, which touches neither the database nor a page and answers at once:
# the slowest answer measured was 0.4 s, with three times as many busy processes as cores. A server that is silent
# for this long hangs, whatever its pages need; those keep the 15 s of Invoke-Http.
$livenessSeconds = 3
# The server's health check asks for the database too, every 10 s with a limit of 4 s (modules/backend): for that
# long after the database is back the engine still calls a server unhealthy that says it is ready.
$healthLagSeconds = 15
# How long a watch whose time is over waits for a database that answers neither slot, before the smoke test decides.
$sharedGraceSeconds = 60

# Starts probing a slot at once, beside whatever the caller does next. Complete-LiveWatch ends it with the verdict.
function Start-LiveWatch([string] $Slot) {
    $settings = Get-Settings
    $watch = [hashtable]::Synchronized(@{
            Slot = $Slot; Origin = "http://127.0.0.1:$($settings.http_port)"; Preview = "http://127.0.0.1:$(Get-PreviewPort)"
            PublicUrl = $settings.public_url; PublicHost = ([uri] $settings.public_url).Authority
            Until = [DateTime]::MaxValue; FirstProbeAt = $null; Probes = 0; Failures = [Collections.Generic.List[object]]::new()
        })
    $names = @{ prefix = $prefix; containerExecutable = $containerExecutable; dockerArgs = $dockerArgs }
    $watch.Job = Start-ThreadJob -ArgumentList $scriptsDir, $watch, $names {
        param($scriptsDir, $Watch, $Names)
        Set-StrictMode -Version Latest
        $ErrorActionPreference = 'Stop'
        foreach ($part in 'lib/common', 'demo/smoke', 'demo/watch') { . (Join-Path $scriptsDir "$part.ps1") }
        foreach ($name in $Names.Keys) { Set-Variable -Name $name -Value $Names[$name] }
        Watch-LiveSlot $Watch
    }
    $watch
}

# Watches for $Seconds more, then returns the problems that ended the watch (none: the slot held) and leaves in the
# report what the probes saw since the switch.
function Complete-LiveWatch($Report, $Watch, [int] $Seconds) {
    $Watch.Until = [DateTime]::UtcNow.AddSeconds($Seconds)
    try { $problems = @(Receive-Job $Watch.Job -Wait -AutoRemoveJob -ErrorAction Stop) } finally { Save-WatchReport $Report $Watch }
    $shared = @($Watch.Failures | Where-Object { $_.shared })
    if ($shared.Count) {
        Add-ReportStep $Report 'shared' 'degraded' "$($shared.Count) failed probe(s) of slot $($Watch.Slot) from $($shared[0].at) to $($shared[-1].at) were not counted against it: the previous slot had no database either. The watch cannot tell what caused that: check PostgreSQL (task demo:logs -- -Service postgres), and whether the new release caused it."
    }
    $problems
}

function Save-WatchReport($Report, $Watch) {
    # A copy: the probe under way may still add to the list.
    $Report['watch'] = [ordered] @{ firstProbeAt = $Watch.FirstProbeAt; probes = $Watch.Probes; failures = $Watch.Failures.ToArray() }
}

# For a watch whose verdict no longer matters: it ends with the probe under way, and nothing waits for it. Called again
# when the deploy ends, by then it also removes the thread's job from the session.
function Stop-LiveWatch($Report, $Watch) {
    if (-not $Watch) { return }
    $Watch.Until = [DateTime]::MinValue
    if (-not $Report['watch']) { Save-WatchReport $Report $Watch }
    if ($Watch['Job'] -and $Watch.Job.State -in 'Completed', 'Failed') { Remove-Job $Watch.Job -ErrorAction Ignore }
}

# The probes, until $Watch.Until, which the caller may set while they run.
function Watch-LiveSlot($Watch) {
    $streak = 0
    $shared = $false
    $stall = 'none' # of the shared database: none, now, over
    $lagEnds = [DateTime]::MinValue
    $lagging = "$prefix-server-$($Watch.Slot) is running unhealthy"
    while (($now = [DateTime]::UtcNow) -lt $Watch.Until -or ($shared -and $now -lt $Watch.Until.AddSeconds($sharedGraceSeconds))) {
        $Watch.FirstProbeAt ??= $now.ToString('o')
        $problems = @(Test-LiveSlot $Watch.Origin $Watch.PublicHost $Watch.Slot $Watch.PublicUrl)
        $Watch.Probes++
        $shared = $false
        if (-not $problems.Count) {
            $streak = 0
            if ($stall -eq 'now') { $stall = 'over' }
        } else {
            if ($stall -ne 'over') {
                # A probe can begin while the database is away and end once it is back: that one is not counted
                # either, and it ends the stall.
                $lost = Test-DatabaseLost $Watch.Preview $Watch.PublicHost
                $shared = $lost -or $stall -eq 'now'
                if ($shared) { $stall = $lost ? 'now' : 'over'; $lagEnds = [DateTime]::UtcNow.AddSeconds($healthLagSeconds) }
            }
            if (-not $shared -and "$problems" -ceq $lagging -and $now -lt $lagEnds) { $shared = Test-ServerReady $Watch.Origin $Watch.PublicHost }
            if (-not $shared) { $streak++ }
            $Watch.Failures.Add([ordered] @{ at = $now.ToString('o'); shared = $shared; problems = $problems -join '; ' })
        }
        if ($streak -ge 3) { return $problems }
        Start-Sleep -Seconds 2
    }
}

# Whether the server says that it is ready, database included. One that hangs is silent, and that is no.
function Test-ServerReady([string] $Origin, [string] $PublicHost) {
    try { (Invoke-Http GET "$Origin/api/readyz" $PublicHost -Seconds $livenessSeconds).Status -eq 200 } catch { $false }
}

# Whether the server of the slot on the preview origin, after a switch the previous one, has lost its database: it says
# so (/api/readyz), or it is silent there and yet answers its liveness, which needs no database. A database that hangs
# gives the second: the request waits on an open connection until the database is back. A slot that is down or hangs
# says nothing of what both slots share.
function Test-DatabaseLost([string] $Preview, [string] $PublicHost) {
    try {
        $ready = Invoke-Http GET "$Preview/api/readyz" $PublicHost -Seconds $livenessSeconds
        return $ready.Status -eq 503 -and $ready.Body -ceq 'database unavailable'
    } catch { Write-Verbose "The previous slot is silent about its readiness: $_" }
    try { (Invoke-Http GET "$Preview/api/healthz" $PublicHost -Seconds $livenessSeconds).Status -eq 200 } catch { $false }
}

# One probe of the watch; what it returns are its problems. The containers first: one that the engine says does
# not run (stopped, restarting, paused, not healthy) has failed the probe, and the requests could only wait until
# the edge gives up on it (lb_try_duration, 5 s each) to say the same. Only on that answer: an engine that says
# nothing of a container (no status, or an inspect that failed) fails the probe too, as it always did, but nothing
# is concluded from silence, so the requests still go out and the report shows whether the slot served. Then the
# server's liveness, with a short limit: one that accepts and never answers would hold each request for its 15 s.
# Any answer will do there, since the three requests after it judge the slot.
function Test-LiveSlot([string] $Origin, [string] $PublicHost, [string] $Slot, [string] $PublicUrl) {
    $down = @(); $silent = @()
    foreach ($name in "$prefix-server-$Slot", "$prefix-web-$Slot") {
        $read = Invoke-NativeCapture $containerExecutable ($dockerArgs + @('container', 'inspect', '--format', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', $name))
        $status = ($read.Output -join ' ').Trim()
        if ($read.ExitCode -ne 0 -or -not $status) { $silent += "the engine did not say whether $name runs (exit $($read.ExitCode))" }
        elseif ($status -notmatch '^running( healthy)?$') { $down += "$name is $status" }
    }
    if ($down.Count) { return $down + $silent }
    try { $null = Invoke-Http GET "$Origin/api/healthz" $PublicHost -Seconds $livenessSeconds } catch { return @("the server gave no answer to /api/healthz: $($_.Exception.Message)") + $silent }
    try {
        if ((Invoke-Http GET "$Origin/api/readyz" $PublicHost).Status -ne 200) { 'server not ready' }
        if ((Invoke-Http GET "$Origin/" $PublicHost).Status -ne 200) { 'storefront not rendered' }
        $rpc = Invoke-Http POST "$Origin/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts" $PublicHost 'application/grpc-web+proto' ([byte[]] @(0, 0, 0, 0, 0)) $PublicUrl
        if ($rpc.Status -ne 200 -or ($rpc.Headers['grpc-status'] ?? [regex]::Match($rpc.Body, 'grpc-status:\s*(\d+)').Groups[1].Value) -ne '0') { 'catalog call failed' }
    } catch { "request failed: $($_.Exception.Message)" }
    $silent
}
