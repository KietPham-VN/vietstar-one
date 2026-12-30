#Requires -Version 7.4
# Tests the watch of a slot that just went live (infra/scripts/demo/watch.ps1): what a probe asks and in which
# order, that three failed probes in a row end the watch, that a server which accepts and never answers fails a
# probe within its short limit, that a database neither slot reaches is not held against the new one, and that the
# probes begin with the switch, beside what the deploy does next. A slot container
# that the engine says does not run fails the probe by itself; the requests through the edge are then not sent,
# because each would only wait for the edge to give up on the slot. Only on that answer: an engine that says
# nothing fails the probe as before, and the requests still go out, so the report shows whether the slot served.
# The traffic harness's stand-in for the probe (traffic-fixture.ps1) is held to the same order here.
# The engine, the edge and the clock are stand-ins; the last cases run the real watch in its thread. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')

$privateDir = Join-Path ([IO.Path]::GetTempPath()) "vietstar live watch $([Guid]::NewGuid().ToString('N'))"
$prefix = 'vietstar-one-demo-verify'
$dockerArgs = @()
# A function of this name stands in for the engine: it prints a container's status and sets the exit code.
$containerExecutable = 'Invoke-FakeEngine'
$scriptsDir = Join-Path $PSScriptRoot '..'
. (Join-Path $PSScriptRoot '../demo/slots.ps1')
. (Join-Path $PSScriptRoot '../demo/smoke.ps1')
. (Join-Path $PSScriptRoot '../demo/watch.ps1')

$script:status = @{}
$script:exit = @{}
$script:answers = @{}
$script:calls = [Collections.Generic.List[string]]::new()
function Invoke-FakeEngine {
    $script:calls.Add("inspect $($args[-1] -replace "^$prefix-")")
    $global:LASTEXITCODE = $script:exit[$args[-1]] ?? 0
    $script:status[$args[-1]]
}
# The live origin is port 18190. The preview origin, 18290, is the previous slot: $script:answers['previous /path'], or
# $script:answers['previous'] for every path.
function Invoke-Http([string] $Method, [string] $Url, [string] $HostHeader, [string] $ContentType, [byte[]] $Body, [string] $Origin, [int] $Seconds = 15) {
    $path = ([uri] $Url).AbsolutePath
    $previous = ([uri] $Url).Port -eq 18290
    $script:calls.Add($(if ($previous) { 'previous ' }) + "$Method $path" + $(if ($Seconds -ne 15) { " in $Seconds s" }))
    $answer = if (-not $previous) { $script:answers[$path] } else { $script:answers["previous $path"] ?? $script:answers['previous'] }
    if ($answer -is [string]) { throw $answer }
    # A table is a 200 with these headers and this body: the gRPC status of a gRPC-Web answer is in either.
    if ($answer -is [hashtable]) { return [pscustomobject] @{ Status = $answer['Status'] ?? 200; Headers = $answer['Headers'] ?? @{}; Body = $answer['Body'] ?? '' } }
    [pscustomobject] @{ Status = $answer ?? 200; Headers = @{ 'grpc-status' = '0' }; Body = '' }
}
function Get-Settings { @{ http_port = 18190; preview_port = 18290; public_url = 'https://verify.example.test' } }
function Skip-Wait { $script:calls.Add("sleep $args") }
Set-Alias -Name Start-Sleep -Value Skip-Wait
function Reset-Watch([hashtable] $Status = @{}, [hashtable] $Answers = @{}, [hashtable] $Exit = @{}) {
    $script:calls.Clear()
    $script:answers = $Answers
    $script:exit = @{}
    foreach ($name in $Exit.Keys) { $script:exit["$prefix-$name"] = $Exit[$name] }
    $script:status = @{ "$prefix-server-green" = 'running healthy'; "$prefix-web-green" = 'running healthy' }
    foreach ($name in $Status.Keys) { $script:status["$prefix-$name"] = $Status[$name] }
}
function Get-Sent { @($script:calls | Where-Object { $_ -notlike 'inspect *' -and $_ -notlike 'sleep *' -and $_ -notlike 'previous *' }) }
function New-Watch { @{ Slot = 'green'; Origin = 'http://127.0.0.1:18190'; Preview = 'http://127.0.0.1:18290'; PublicHost = 'verify.example.test'; PublicUrl = 'https://verify.example.test'
        Until = [DateTime]::UtcNow.AddSeconds(30); FirstProbeAt = $null; Probes = 0; Failures = [Collections.Generic.List[object]]::new() } }
# The watch over a script of probes: each entry is what one probe finds (Reset-Watch's arguments), and the watch's time
# is over when the script is. Returns the problems that ended the watch, how many probes ran and which failures were shared.
function Invoke-Script([hashtable[]] $Rounds, [scriptblock] $AtSleep) {
    $script:watch = New-Watch
    $script:rounds = $Rounds
    $script:atSleep = $AtSleep
    $round = $Rounds[0]; Reset-Watch @round
    # The pause ends a round: the next one is set up here, or the watch is told that its time is over.
    function Skip-Wait {
        if ($script:atSleep) { & $script:atSleep }
        if ($script:watch.Probes -ge $script:rounds.Count) { $script:watch.Until = [DateTime]::MinValue; return }
        $round = $script:rounds[$script:watch.Probes]; Reset-Watch @round
    }
    $problems = @(Watch-LiveSlot $script:watch)
    [pscustomobject] @{ Problems = $problems -join '; '; Probes = $script:watch.Probes; Shared = (@($script:watch.Failures | ForEach-Object { [int] $_.shared }) -join '') }
}
function Invoke-Probe { @(Test-LiveSlot 'http://127.0.0.1:18190' 'verify.example.test' 'green' 'https://verify.example.test') }
$requests = 'GET /api/healthz in 3 s', 'GET /api/readyz', 'GET /', 'POST /vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts'

Test-Case 'A healthy slot passes: both containers are read, then the requests are sent' {
    Reset-Watch
    Assert-Equal @(Invoke-Probe).Count 0
    Assert-Equal ($script:calls -join ', ') (@('inspect server-green', 'inspect web-green') + $requests -join ', ')
}
# What the engine says of a container that stopped, that its restart policy is bringing back, that has not passed
# its health check again, or that was paused: each is an answer, and not "running" or "running healthy", so the
# probe fails at once, as it did before, and no request goes through the edge.
$down = [ordered] @{
    'A stopped server fails the probe without a request through the edge'                  = 'server-green', 'exited healthy'
    'An unhealthy renderer fails it the same way'                                          = 'web-green', 'running unhealthy'
    'A server that its restart policy is restarting fails the probe without a request'     = 'server-green', 'restarting'
    'A server that was restarted and has not passed its health check yet fails it too'     = 'server-green', 'running starting'
    'A paused server fails the probe without a request'                                    = 'server-green', 'paused healthy'
}
foreach ($case in $down.GetEnumerator()) {
    $container, $state = $case.Value
    Test-Case $case.Key {
        Reset-Watch @{ $container = $state }
        Assert-Equal ((Invoke-Probe) -join '; ') "$prefix-$container is $state"
        Assert-Equal @(Get-Sent).Count 0
    }.GetNewClosure()
}
# Silence is not an answer: nothing is concluded from it about the slot, so the requests are sent.
Test-Case 'An engine that says nothing of the server fails the probe, and the requests still show that the slot serves' {
    Reset-Watch @{ 'server-green' = $null }
    Assert-Equal ((Invoke-Probe) -join '; ') "the engine did not say whether $prefix-server-green runs (exit 0)"
    Assert-Equal ((Get-Sent) -join ', ') ($requests -join ', ')
}
Test-Case 'An inspect that fails is no answer either, whatever it printed' {
    Reset-Watch @{ 'web-green' = 'exited' } -Exit @{ 'web-green' = 125 }
    Assert-Equal ((Invoke-Probe) -join '; ') "the engine did not say whether $prefix-web-green runs (exit 125)"
    Assert-Equal ((Get-Sent) -join ', ') ($requests -join ', ')
}
Test-Case 'A silent engine and a slot that does not answer: the report keeps both' {
    Reset-Watch @{ 'server-green' = $null } -Answers @{ '/api/readyz' = 502 } -Exit @{ 'server-green' = 125 }
    Assert-Equal ((Invoke-Probe) -join '; ') "server not ready; the engine did not say whether $prefix-server-green runs (exit 125)"
}
Test-Case 'One container down and the engine silent on the other: the answer decides, without a request' {
    Reset-Watch @{ 'server-green' = 'exited healthy'; 'web-green' = $null }
    Assert-Equal ((Invoke-Probe) -join '; ') "$prefix-server-green is exited healthy; the engine did not say whether $prefix-web-green runs (exit 0)"
    Assert-Equal @(Get-Sent).Count 0
}
Test-Case 'Three probes of a silent engine in a row still end the watch, each with its requests' {
    Reset-Watch @{ 'server-green' = $null }
    $problems = @(Watch-LiveSlot (New-Watch))
    Assert-Equal ($problems -join '; ') "the engine did not say whether $prefix-server-green runs (exit 0)"
    Assert-Equal @(Get-Sent).Count 12
}
Test-Case 'Running containers do not excuse the requests: each failed answer is a problem' {
    Reset-Watch -Answers @{ '/api/readyz' = 502; '/' = 503 }
    Assert-Equal ((Invoke-Probe) -join '; ') 'server not ready; storefront not rendered'
    Assert-Equal (@($script:calls | Where-Object { $_ -notlike 'inspect *' }) -join ', ') ($requests -join ', ')
    Reset-Watch -Answers @{ '/api/readyz' = 'The request was canceled due to the configured HttpClient.Timeout.' }
    Assert-Equal ((Invoke-Probe) -join '; ') 'request failed: The request was canceled due to the configured HttpClient.Timeout.'
}
Test-Case 'The watch still needs three failed probes in a row, two seconds apart' {
    Reset-Watch @{ 'server-green' = 'exited healthy' }
    $problems = @(Watch-LiveSlot (New-Watch))
    Assert-Equal ($problems -join '; ') "$prefix-server-green is exited healthy"
    $probe = 'inspect server-green, inspect web-green, previous GET /api/readyz in 3 s'
    Assert-Equal ($script:calls -join ', ') ($probe, 'sleep -Seconds 2', $probe, 'sleep -Seconds 2', $probe -join ', ')
}
# The catalog call alone decides here: the other two requests pass. Its gRPC status is a header, or a trailer in the body.
$catalog = [ordered] @{
    'A catalog call that the edge refuses fails the probe by itself'           = 503, 'catalog call failed'
    'A catalog call with a gRPC error in its headers fails it'                 = @{ Headers = @{ 'grpc-status' = '14' } }, 'catalog call failed'
    'A catalog call with a gRPC error in its body fails it'                    = @{ Body = "grpc-status: 13`r`n" }, 'catalog call failed'
    'A catalog call that names no gRPC status fails it'                        = @{}, 'catalog call failed'
    'A catalog call whose body says the gRPC status is 0 passes'               = @{ Body = "grpc-status:0`r`n" }, ''
}
foreach ($case in $catalog.GetEnumerator()) {
    $answer, $expected = $case.Value
    Test-Case $case.Key {
        Reset-Watch -Answers @{ $requests[3].Split(' ')[1] = $answer }
        Assert-Equal ((Invoke-Probe) -join '; ') $expected
        Assert-Equal ((Get-Sent) -join ', ') ($requests -join ', ')
    }.GetNewClosure()
}
Test-Case 'A probe that passes between two failures starts the count again' {
    Reset-Watch
    $script:round = 0
    function Invoke-FakeEngine { $global:LASTEXITCODE = 0; if ($args[-1] -like '*-server-green') { $script:round++ }; $script:calls.Add('inspect'); if ($args[-1] -like '*-server-green' -and $script:round -ne 3) { 'exited healthy' } else { 'running healthy' } }
    $problems = @(Watch-LiveSlot (New-Watch))
    Assert-Equal $problems.Count 1
    # Failed, failed, passed, then three failures: six probes.
    Assert-Equal $script:round 6
}

# A server that accepts and never answers. Its liveness has a limit of its own, and the requests that would each wait
# 15 s are not sent; a page or a call that takes its time keeps the 15 s.
$silence = 'The request was canceled due to the configured HttpClient.Timeout of 3 seconds elapsing.'
$hung = @{ Answers = @{ '/api/healthz' = $silence } }
Test-Case 'A server that accepts and never answers fails the probe on its liveness, without the other requests' {
    Reset-Watch @hung
    Assert-Equal ((Invoke-Probe) -join '; ') "the server gave no answer to /api/healthz: $silence"
    Assert-Equal ((Get-Sent) -join ', ') $requests[0]
}
Test-Case 'A silent engine is reported beside a server that never answers' {
    Reset-Watch @{ 'web-green' = $null } -Answers $hung.Answers
    Assert-Equal ((Invoke-Probe) -join '; ') "the server gave no answer to /api/healthz: $silence; the engine did not say whether $prefix-web-green runs (exit 0)"
}
Test-Case 'Any answer to the liveness request leaves the verdict to the three requests' {
    Reset-Watch -Answers @{ '/api/healthz' = 404 }
    Assert-Equal @(Invoke-Probe).Count 0
    Reset-Watch -Answers @{ '/api/healthz' = 502; '/api/readyz' = 502 }
    Assert-Equal ((Invoke-Probe) -join '; ') 'server not ready'
}

# The count over a whole watch: what each probe finds, what ends the watch, after how many probes, and which failures
# the previous slot shared (1).
$fine, $notReady = @{}, @{ Answers = @{ '/api/readyz' = 503 } }
$noDatabase = @{ Status = 503; Body = 'database unavailable' }
$lost = @{ Answers = @{ '/api/readyz' = $noDatabase; previous = $noDatabase } }
$unhealthy = @{ Status = @{ 'server-green' = 'running unhealthy' } }
$unhealthyHung = @{ Status = $unhealthy.Status; Answers = @{ '/api/readyz' = $silence } }
$gone = "the server gave no answer to /api/healthz: $silence"
$sick = "$prefix-server-green is running unhealthy"
$watches = [ordered] @{
    'Three hung probes in a row end the watch'                                             = @($hung, $hung, $hung, $fine), $gone, 3, '000'
    'Two hung probes and one that answers do not, and the next failure starts a new count' = @($hung, $hung, $fine, $hung, $hung, $fine), '', 6, '0000'
    'A database that answers neither slot never ends the watch by itself'                  = @($lost, $lost, $lost, $lost, $lost, $fine), '', 6, '11111'
    'A database that hangs for both slots does not end it either'                          = @(@(1..4 | ForEach-Object { @{ Answers = @{ '/api/readyz' = $noDatabase; 'previous /api/readyz' = $silence } } }) + $fine), '', 5, '1111'
    'A database that only the new slot has lost ends it'                                   = @($notReady, $notReady, $notReady, $fine), 'server not ready', 3, '000'
    'A probe that the database left and that ended once it was back is not counted, the next is' = @($lost, $notReady, $notReady, $notReady, $notReady, $fine), 'server not ready', 5, '11000'
    'One stall is excused: a database that goes away again after a passed probe counts'    = @($lost, $lost, $fine, $lost, $lost, $lost, $fine), 'server not ready', 6, '11000'
    'So does one that goes away again after a failed probe that found it back'            = @($lost, $notReady, $lost, $lost, $lost, $fine), 'server not ready', 5, '11000'
    'A database away 16 s and back 4 s, repeated, ends the watch in the second round'      = @($lost, $lost, $lost, $lost, $fine, $fine, $lost, $lost, $lost, $lost, $fine), 'server not ready', 9, '1111000'
    'The health check that is late after the one stall is excused after a passed probe too' = @($lost, $fine, $unhealthy, $unhealthy, $unhealthy, $unhealthy, $fine), '', 7, '11111'
    'A hung server is not counted while the database is away, and ends the watch after'    = @(@{ Answers = @{ '/api/healthz' = $silence; previous = $noDatabase } }, $hung, $hung, $hung, $hung, $fine), $gone, 5, '11000'
    'Nor is it excused as a late health check: the server does not say that it is ready'   = @($lost, $unhealthyHung, $unhealthyHung, $unhealthyHung, $unhealthyHung, $fine), $sick, 5, '11000'
    'A shared failure between two of its own neither counts nor starts the count again'    = @($hung, $hung, $lost, $hung, $hung, $fine), $gone, 5, '00110'
    'A previous slot that is down says nothing of the database'                            = @(@(1..3 | ForEach-Object { @{ Answers = @{ '/api/readyz' = 503; previous = 502 } } }) + $fine), 'server not ready', 3, '000'
    'A previous slot that hangs does not either'                                           = @(@(1..3 | ForEach-Object { @{ Answers = @{ '/api/readyz' = 503; previous = $silence } } }) + $fine), 'server not ready', 3, '000'
    'Nor does one whose edge answers for it while it is down'                              = @(@(1..3 | ForEach-Object { @{ Answers = @{ '/api/readyz' = 503; 'previous /api/readyz' = $silence; 'previous /api/healthz' = 502 } } }) + $fine), 'server not ready', 3, '000'
    'Nor does a 503 with another body, which the edge may have given'                      = @(@(1..3 | ForEach-Object { @{ Answers = @{ '/api/readyz' = 503; previous = 503 } } }) + $fine), 'server not ready', 3, '000'
    'A health check that has not run again since the database came back is not counted'     = @($lost, $unhealthy, $unhealthy, $unhealthy, $unhealthy, $fine), '', 6, '11111'
    'An unhealthy server that lost no database before ends the watch'                      = @($unhealthy, $unhealthy, $unhealthy, $fine), $sick, 3, '000'
    'After a lost database, only the server''s own health check is late: a renderer counts' = @(@($lost) + @(1..4 | ForEach-Object { @{ Status = @{ 'web-green' = 'running unhealthy' } } }) + $fine), "$prefix-web-green is running unhealthy", 5, '11000'
}
foreach ($case in $watches.GetEnumerator()) {
    $rounds, $problems, $probes, $shared = $case.Value
    Test-Case $case.Key {
        $run = Invoke-Script $rounds
        Assert-Equal "$($run.Problems) | $($run.Probes) | $($run.Shared)" "$problems | $probes | $shared"
    }.GetNewClosure()
}
# While PostgreSQL is paused, the readiness of a slot that has open connections waits on one of them until the database
# is back. Its liveness needs no database.
Test-Case 'The previous slot is asked for its readiness, and for its liveness only when that stays silent' {
    foreach ($case in @($noDatabase, $true, 1), @(200, $false, 1), @(502, $false, 1), @($silence, $false, 2)) {
        Reset-Watch -Answers @{ previous = $case[0] }
        Assert-Equal "$(Test-DatabaseLost 'http://127.0.0.1:18290' 'verify.example.test') $($script:calls.Count)" "$($case[1]) $($case[2])"
    }
    Reset-Watch -Answers @{ 'previous /api/readyz' = $silence }
    Assert-Equal (Test-DatabaseLost 'http://127.0.0.1:18290' 'verify.example.test') $true
    Assert-Equal ($script:calls -join ', ') 'previous GET /api/readyz in 3 s, previous GET /api/healthz in 3 s'
}
Test-Case 'The late health check is excused for a limited time only' {
    $healthLagSeconds = 0
    Assert-Equal (Invoke-Script @($lost, $unhealthy, $unhealthy, $unhealthy, $unhealthy, $fine)).Shared '11000'
}
Test-Case 'A watch whose time is over while the database is away waits for one probe that can tell' {
    $run = Invoke-Script @($lost, $lost, $lost, $fine, $fine) { $script:watch.Until = [DateTime]::UtcNow.AddSeconds(-1) }
    Assert-Equal "$($run.Problems)|$($run.Probes)|$($run.Shared)" '|4|111'
}
Test-Case 'It does not wait for longer than its grace: the smoke test after it decides' {
    $run = Invoke-Script @($lost, $lost, $lost, $fine) { $script:watch.Until = [DateTime]::UtcNow.AddSeconds(-1 - $sharedGraceSeconds) }
    Assert-Equal "$($run.Problems)|$($run.Probes)|$($run.Shared)" '|1|1'
}

# The real watch: its thread, its own copies of the functions, real requests and the real clock. The engine is a
# script that says both containers run.
$null = New-Item -ItemType Directory -Path $privateDir
$engine = Join-Path $privateDir 'engine.ps1'
Set-Content -LiteralPath $engine -Value "'running healthy'; exit 0"
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start() # The kernel accepts; nothing ever answers.
# The previous slot on the preview origin says that it is ready, as on a real instance. A closed port is no stand-in for
# it: Windows takes two seconds to refuse a connection.
$previousSlot = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$previousSlot.Start()
$previousPort = $previousSlot.LocalEndpoint.Port
$answering = Start-ThreadJob -ArgumentList $previousSlot {
    param($Listener)
    $answer = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`nContent-Length: 5`r`nConnection: close`r`n`r`nready")
    while ($true) {
        try { $client = $Listener.AcceptTcpClient() } catch { return } # Stopped: the tests are done.
        try { $stream = $client.GetStream(); $null = $stream.Read([byte[]]::new(4096), 0, 4096); $stream.Write($answer, 0, $answer.Length) } catch { "gone: $_" } finally { $client.Dispose() }
    }
}
try {
    Test-Case 'The probes begin with the switch, beside the caller, and a hung server ends the watch in seconds' {
        $containerExecutable = $engine
        $port = $listener.LocalEndpoint.Port
        function Get-Settings { @{ http_port = $port; preview_port = $previousPort; public_url = 'https://verify.example.test' } }
        $switched = [DateTime]::UtcNow
        $watch = Start-LiveWatch 'green'
        [Threading.Thread]::Sleep(4000) # What the deploy does between the switch and its observation time.
        if (-not $watch.Probes) { throw 'No probe ended while the caller was busy.' }
        $report = @{ steps = [Collections.Generic.List[object]]::new() }
        $problems = @(Complete-LiveWatch $report $watch 30)
        $took = ([DateTime]::UtcNow - $switched).TotalSeconds
        if ("$problems" -notlike 'the server gave no answer to /api/healthz: *') { throw "Ended with '$problems'." }
        # Three limits of 3 s and two pauses of 2 s; with the 15 s of the other requests it would be 49 s.
        if ($took -lt 12 -or $took -gt 25) { throw "The watch took $took s." }
        $first = ([DateTime]::Parse($report.watch.firstProbeAt).ToUniversalTime() - $switched).TotalSeconds
        if ($first -gt 3) { throw "The first probe began $first s after the switch." }
        Assert-Equal "$($report.watch.probes) $(@($report.watch.failures).Count) $($report.steps.Count)" '3 3 0'
        Stop-LiveWatch $report $watch # The deploy's last step, whatever the verdict was.
        Assert-Equal "$($report.watch.probes) $(@(Get-Job -Id $watch.Job.Id -ErrorAction Ignore).Count)" '3 0'
    }
    Test-Case 'A watch that is stopped ends with the probe under way' {
        $containerExecutable = $engine
        $port = $listener.LocalEndpoint.Port
        function Get-Settings { @{ http_port = $port; preview_port = $previousPort; public_url = 'https://verify.example.test' } }
        $watch = Start-LiveWatch 'green'
        $report = @{ watch = $null }
        Stop-LiveWatch $report $watch
        Assert-Equal "$($report.watch.probes -le 1) $(@($report.watch.failures).Count -le 1)" 'True True'
        $null = Wait-Job $watch.Job -Timeout 10
        Assert-Equal "$($watch.Job.State) $($watch.Probes -le 1)" 'Completed True'
        # Called once more when the deploy ends: the thread is over by then, and nothing of it stays in the session.
        Stop-LiveWatch $report $watch
        Assert-Equal @(Get-Job -Id $watch.Job.Id -ErrorAction Ignore).Count 0
        Stop-LiveWatch $report $null
    }
} finally { $listener.Stop(); $previousSlot.Stop(); $null = Wait-Job $answering -Timeout 10; Remove-Job $answering -Force; Remove-Item -LiteralPath $privateDir -Recurse -Force }
Test-Case 'The report says which failures both slots shared' {
    . (Join-Path $PSScriptRoot '../demo/report.ps1')
    $watch = New-Watch
    $watch.Failures.Add(@{ at = 'T1'; shared = $false; problems = 'x' }); $watch.Failures.Add(@{ at = 'T2'; shared = $true; problems = 'y' }); $watch.Failures.Add(@{ at = 'T3'; shared = $true; problems = 'y' })
    $watch.Job = Start-ThreadJob { }
    $report = @{ steps = [Collections.Generic.List[object]]::new() }
    Assert-Equal @(Complete-LiveWatch $report $watch 0 3> $null).Count 0
    Assert-Equal "$($report.steps[0].step) $($report.steps[0].status)" 'shared degraded'
    if ($report.steps[0].detail -notlike '2 failed probe(s) of slot green from T2 to T3 were not counted*cannot tell*PostgreSQL*new release*') { throw $report.steps[0].detail }
    foreach ($field in 'action', 'status', 'release', 'instance', 'prefix', 'revision', 'from', 'fromSlot', 'slot', 'switchedAt', 'startedAt', 'durationSeconds', 'migrations', 'backup', 'error', 'resources') { $report[$field] = $null }
    if ((Format-DeployReport $report) -notlike '*- Watch: 0 probes since *, 3 failed, 2 of them shared by both slots*') { throw (Format-DeployReport $report) }
}
Test-Case 'A watch that breaks is a failure, not a pass' {
    $watch = New-Watch
    $watch.Job = Start-ThreadJob { throw 'broken' }
    $watch.Probes = 4
    $watch.Failures.Add(@{ at = 'T1'; shared = $false; problems = 'x' })
    $report = @{}
    Assert-Fails { Complete-LiveWatch $report $watch 0 } '*broken*'
    Assert-Equal "$($report.watch.probes) $($report.watch.failures[0].problems)" '4 x'
}

# The traffic harness's own probe (traffic-fixture.ps1) asks its stand-in slots in the product's order. Its
# containers have no health check, so "running" is the whole answer; its three requests are one stand-in here.
$harness = [ordered] @{
    'The harness probe reads both containers, then sends its requests'           = 'running', 'running', 'inspect server-green, inspect web-green, requests', 'slot answer'
    'The harness probe sends no request once a container does not run'           = 'running', 'exited', 'inspect server-green, inspect web-green', "$prefix-web-green is exited"
    'The harness probe that stops also names the container the engine is silent on' = 'exited', $null, 'inspect server-green, inspect web-green', "$prefix-server-green is exited; the engine did not say whether $prefix-web-green runs"
    'The harness probe does not trust what a failed inspect printed'                = 'exited', 'running', 'inspect server-green, inspect web-green, requests', "slot answer; the engine did not say whether $prefix-server-green runs", 125
    'The harness probe still sends its requests when the engine says nothing'    = $null, 'running', 'inspect server-green, inspect web-green, requests', "slot answer; the engine did not say whether $prefix-server-green runs"
}
foreach ($case in $harness.GetEnumerator()) {
    $server, $web, $order, $expected, $exit = $case.Value
    Test-Case $case.Key {
        Reset-Watch @{ 'server-green' = $server; 'web-green' = $web } -Exit @{ 'server-green' = $exit ?? 0 }
        $work = $privateDir # the fixture builds its trace path from it when VIETSTAR_TRAFFIC_TRACE=1
        . (Join-Path $PSScriptRoot 'traffic-fixture.ps1')
        function Get-SlotState { @{ slots = @{ green = @{ release = 'r2' } } } }
        function Get-SlotProblems { $script:calls.Add('requests'); 'slot answer' }
        Assert-Equal (@(Test-LiveSlot '' '' 'green' '') -join '; ') $expected
        Assert-Equal ($script:calls -join ', ') $order
    }.GetNewClosure()
}

# Its requests name the edge's host by a variable of the harness, which a parameter of the watch would hide.
Test-Case 'The harness watch probes with the host that its edge serves' {
    Reset-Watch @{ 'server-green' = 'running'; 'web-green' = 'running' }
    $work, $publicHost = $privateDir, 'edge.example.test'
    . (Join-Path $PSScriptRoot 'traffic-fixture.ps1')
    function Get-SlotState { @{ slots = @{ green = @{ release = 'r2' } } } }
    function Get-SlotProblems { $script:calls.Add("requests to $publicHost") }
    function Skip-Wait { $watch.Until = [DateTime]::MinValue }
    $watch = Start-LiveWatch 'green'
    Assert-Equal @(Complete-LiveWatch @{} $watch 30).Count 0
    Assert-Equal ($script:calls -join ', ') 'inspect server-green, inspect web-green, requests to edge.example.test'
}

Complete-TestRun
