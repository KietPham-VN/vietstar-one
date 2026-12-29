#Requires -Version 7.4
# Tests the watch of a slot that just went live (Watch-LiveSlot, infra/scripts/demo/slots.ps1; Test-LiveSlot, demo/smoke.ps1):
# what a probe asks and in which order, and that three failed probes in a row end the watch. A slot container
# that the engine says does not run fails the probe by itself; the requests through the edge are then not sent,
# because each would only wait for the edge to give up on the slot. Only on that answer: an engine that says
# nothing fails the probe as before, and the requests still go out, so the report shows whether the slot served.
# The engine, the edge and the clock are stand-ins. Run: task test:scripts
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
. (Join-Path $PSScriptRoot '../demo/slots.ps1')
. (Join-Path $PSScriptRoot '../demo/smoke.ps1')

$script:status = @{}
$script:exit = @{}
$script:answers = @{}
$script:calls = [Collections.Generic.List[string]]::new()
function Invoke-FakeEngine {
    $script:calls.Add("inspect $($args[-1] -replace "^$prefix-")")
    $global:LASTEXITCODE = $script:exit[$args[-1]] ?? 0
    $script:status[$args[-1]]
}
function Invoke-Http([string] $Method, [string] $Url) {
    $path = ([uri] $Url).AbsolutePath
    $script:calls.Add("$Method $path")
    $answer = $script:answers[$path]
    if ($answer -is [string]) { throw $answer }
    [pscustomobject] @{ Status = $answer ?? 200; Headers = @{ 'grpc-status' = '0' }; Body = '' }
}
function Get-Settings { @{ http_port = 18190; public_url = 'https://verify.example.test' } }
function Start-Sleep { $script:calls.Add('sleep') }
function Reset-Watch([hashtable] $Status = @{}, [hashtable] $Answers = @{}, [hashtable] $Exit = @{}) {
    $script:calls.Clear()
    $script:answers = $Answers
    $script:exit = @{}
    foreach ($name in $Exit.Keys) { $script:exit["$prefix-$name"] = $Exit[$name] }
    $script:status = @{ "$prefix-server-green" = 'running healthy'; "$prefix-web-green" = 'running healthy' }
    foreach ($name in $Status.Keys) { $script:status["$prefix-$name"] = $Status[$name] }
}
function Get-Sent { @($script:calls | Where-Object { $_ -notlike 'inspect *' -and $_ -ne 'sleep' }) }
function Invoke-Probe { @(Test-LiveSlot 'http://127.0.0.1:18190' 'verify.example.test' 'green' 'https://verify.example.test') }
$requests = 'GET /api/readyz', 'GET /', 'POST /vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts'

Test-Case 'A healthy slot passes: both containers are read, then the three requests are sent' {
    Reset-Watch
    Assert-Equal @(Invoke-Probe).Count 0
    Assert-Equal ($script:calls -join ', ') (@('inspect server-green', 'inspect web-green') + $requests -join ', ')
}
Test-Case 'A stopped server fails the probe without a request through the edge' {
    Reset-Watch @{ 'server-green' = 'exited healthy' }
    Assert-Equal ((Invoke-Probe) -join '; ') "$prefix-server-green is exited healthy"
    Assert-Equal @(Get-Sent).Count 0
}
Test-Case 'An unhealthy renderer fails it the same way' {
    Reset-Watch @{ 'web-green' = 'running unhealthy' }
    Assert-Equal ((Invoke-Probe) -join '; ') "$prefix-web-green is running unhealthy"
    Assert-Equal @(Get-Sent).Count 0
}
# What the engine says of a container that its restart policy is bringing back, and of one that was paused: each
# is an answer, and not "running" or "running healthy", so the probe fails at once, as it did before.
Test-Case 'A server that its restart policy is restarting fails the probe without a request' {
    Reset-Watch @{ 'server-green' = 'restarting' }
    Assert-Equal ((Invoke-Probe) -join '; ') "$prefix-server-green is restarting"
    Assert-Equal @(Get-Sent).Count 0
}
Test-Case 'A server that was restarted and has not passed its health check yet fails it too' {
    Reset-Watch @{ 'server-green' = 'running starting' }
    Assert-Equal ((Invoke-Probe) -join '; ') "$prefix-server-green is running starting"
    Assert-Equal @(Get-Sent).Count 0
}
Test-Case 'A paused server fails the probe without a request' {
    Reset-Watch @{ 'server-green' = 'paused healthy' }
    Assert-Equal ((Invoke-Probe) -join '; ') "$prefix-server-green is paused healthy"
    Assert-Equal @(Get-Sent).Count 0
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
    $problems = @(Watch-LiveSlot 'green' 30)
    Assert-Equal ($problems -join '; ') "the engine did not say whether $prefix-server-green runs (exit 0)"
    Assert-Equal @(Get-Sent).Count 9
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
    $problems = @(Watch-LiveSlot 'green' 30)
    Assert-Equal ($problems -join '; ') "$prefix-server-green is exited healthy"
    Assert-Equal (@($script:calls | Where-Object { $_ -eq 'inspect server-green' }).Count) 3
    Assert-Equal (@($script:calls | Where-Object { $_ -eq 'sleep' }).Count) 2
}
Test-Case 'A probe that passes between two failures starts the count again' {
    Reset-Watch
    $script:round = 0
    function Invoke-FakeEngine { $global:LASTEXITCODE = 0; if ($args[-1] -like '*-server-green') { $script:round++ }; $script:calls.Add('inspect'); if ($args[-1] -like '*-server-green' -and $script:round -ne 3) { 'exited healthy' } else { 'running healthy' } }
    $problems = @(Watch-LiveSlot 'green' 30)
    Assert-Equal $problems.Count 1
    # Failed, failed, passed, then three failures: six probes.
    Assert-Equal $script:round 6
}

Complete-TestRun
