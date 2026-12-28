#Requires -Version 7.4
# Measures what concurrent traffic sees while the blue-green edge deploys, rolls back, fails and recovers
# (docs/deployment/blue-green.md, Traffic harness), on a disposable fixture of the selected container runtime
# (rootless Podman or Docker; traffic-fixture.ps1): the pinned Caddy with the edge template, the routing files and
# the deploy, rollback, cleanup, switch and recovery functions of demo/slots.ps1, demo/switch.ps1 and
# demo/recovery.ps1 themselves, and stand-in slots. Terraform, the smoke test, the worker, backups and migrations are stand-ins, so this complements
# the rehearsal on a real instance (blue-green-rehearsal.ps1) and never replaces it.
#
# For each number of clients (1, 5, 10; 20 only with at least 3 GiB of memory available) and each scenario, a
# client (traffic-client.ts) sends page, API, gRPC-Web and session requests in a seeded order and classifies every
# answer: ok, http-<status>, connection, timeout, wrong-release, fallback, invalid. A scenario moves through
# phases (warm-up, baseline, then its own) and declares per phase which releases may answer and which failures it
# expects; anything else is unexpected and fails the run, as does a failed check or a scenario that outlasts its
# time bound. Writes traffic-raw.json, traffic-results.json and traffic-results.md (scripts/perf/traffic-report.ts)
# to -OutputDirectory and exits 1 when a run failed. Bounded runs: they show what happened to these requests, not
# that no request can ever fail. Needs a container runtime and Bun. Run: task test:blue-green:traffic
[CmdletBinding()]
param(
    # Numbers of clients, of 1, 5, 10 and 20, and scenario numbers (traffic-scenarios*.ps1; all by default). Lists
    # are text, as "1,5,10": pwsh -File passes a comma-separated value as one argument.
    [string[]] $Concurrency = @('1', '5', '10'),
    [string[]] $Scenario = @(),
    [int] $Seed = 20261228,
    # A client starts its requests about this far apart: 10 clients at 100 ms are about 100 requests a second.
    [ValidateRange(20, 5000)] [int] $PaceMs = 100,
    # The product's watch of a new live slot, as task demo:deploy -- -ObserveSeconds; the rehearsal uses 15 too.
    [ValidateRange(0, 600)] [int] $ObserveSeconds = 15,
    [ValidateRange(3, 300)] [int] $ReadinessSeconds = 10,
    [int] $WarmUpSeconds = 2,
    [int] $BaselineSeconds = 4,
    [int] $SettleSeconds = 4,
    [int] $OutageSeconds = 8,
    [ValidatePattern('^\d+\.\d+\.\d+$')] [string] $Subnet = '172.31.241',
    [ValidatePattern('^[a-z0-9]{1,16}$')] [string] $Name = 'traffic',
    [string] $OutputDirectory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$env:VIETSTAR_NO_AUTODEPLOY = '1'
. (Join-Path $PSScriptRoot 'edge-template.ps1')
Initialize-EdgeTest $Name $Subnet 'demo.example.ts.net'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $root 'artifacts/traffic' }

# What demo.ps1 gives the product functions: the instance, its private directory and the action's parameters.
$Instance = 'traffic'
$purpose = 'verify'
$prefix = $tag
$privateDir = Join-Path $work 'state'
$testDir = Join-Path $work 'test'
$controlDir = Join-Path $testDir 'ctl'
$lockState = Join-Path $work 'lock-state'
$RetainMinutes = -1
$Image = ''
$Force = $false
$ConfirmContract = $false
$UpdateKeycloak = $false
$demo = Join-Path $root 'infra/scripts/demo.ps1'
. (Join-Path $root 'infra/scripts/lib/common.ps1')
. (Join-Path $root 'infra/scripts/lib/private-files.ps1')
. (Join-Path $root 'infra/scripts/lib/container-runtime.ps1')
. (Join-Path $root 'infra/scripts/demo/slots.ps1')
. (Join-Path $root 'infra/scripts/demo/switch.ps1')
. (Join-Path $root 'infra/scripts/demo/recovery.ps1')
$smokeDegraded = @()
$smokeUnsafe = @()
. (Join-Path $PSScriptRoot 'traffic-fixture.ps1')
$scenarios = [Collections.Generic.List[object]]::new()
. (Join-Path $PSScriptRoot 'traffic-scenarios.ps1')
. (Join-Path $PSScriptRoot 'traffic-scenarios-recovery.ps1')

# A synthetic session for this run only: every slot verifies it with the same key, as the real slots share the database.
$sessionKey = New-HexSecret 16
$sessionId = "s$(New-HexSecret 4)"
$sessionSignature = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes("$sessionId.$sessionKey"))).ToLowerInvariant().Substring(0, 32)

# Memory the host can still give, in MiB; null where it cannot be read.
function Get-AvailableMemoryMiB {
    if ($IsLinux) {
        $line = Select-String -LiteralPath '/proc/meminfo' -Pattern '^MemAvailable:\s+(\d+) kB' | Select-Object -First 1
        if ($line) { return [int] ([long] $line.Matches[0].Groups[1].Value / 1024) }
    } elseif ($IsWindows) { return [int] ((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024) }
}

function Add-Check([string] $Name, [bool] $Ok, [string] $Detail = '') { $script:run.checks.Add([ordered] @{ name = $Name; ok = $Ok; detail = $Detail }) }
function Add-Equal([string] $Name, $Actual, $Expected) { Add-Check $Name ("$Actual" -ceq "$Expected") "was '$Actual', expected '$Expected'" }
function Add-Like([string] $Name, $Actual, [string] $Pattern) { Add-Check $Name ("$Actual" -like $Pattern) "was '$Actual', expected '$Pattern'" }

# One scenario with one number of clients: a clean fixture, the scenario's steps, the client's counts.
function Invoke-Scenario($Definition, [int] $Clients) {
    $script:bound = 60 + $Definition.Deploys * ($ObserveSeconds + 30)
    $script:run = [ordered] @{ scenario = $Definition.Number; name = $Definition.Name; mode = $Definition.Mode; concurrency = $Clients; client = $null
        timings = [ordered] @{}; stats = [Collections.Generic.List[string]]::new(); checks = [Collections.Generic.List[object]]::new(); elapsedMs = 0; error = $null }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $started = [DateTime]::UtcNow
    try {
        Reset-Fixture
        & $Definition.Body
    } catch { $run.error = "$($_.Exception.Message) ($($_.InvocationInfo.ScriptName | Split-Path -Leaf):$($_.InvocationInfo.ScriptLineNumber))" }
    try { $run.client = Stop-Traffic } catch { $run.error ??= "The client's result could not be read: $($_.Exception.Message)" }
    $run.elapsedMs = $timer.ElapsedMilliseconds
    Add-Check "ended inside its time bound of $bound s" ($timer.Elapsed.TotalSeconds -le $bound) "took $([int] $timer.Elapsed.TotalSeconds) s"
    Add-Equal 'the edge never restarted' ((Invoke-Engine @('container', 'inspect', '--format', '{{.State.StartedAt}} {{.RestartCount}}', "$prefix-caddy")).Output -join '') $caddyStarted
    $unexpected = 0
    if ($run.client) { foreach ($phase in $run.client.phases.Values) { foreach ($count in $phase.unexpected.Values) { $unexpected += $count } } }
    $failed = @($run.checks | Where-Object { -not $_.ok })
    if ($unexpected -or $failed -or $run.error) { Save-EdgeLog $started "traffic-edge-$Clients-$($run.scenario).log" }
    Save-Trace $started "traffic-trace-$Clients-$($run.scenario)"
    Write-Host ("  {0,2} clients  #{1,-2} {2,-44} {3,5:N0} s  {4} unexpected, {5} failed checks{6}" -f $Clients, $run.scenario, $run.name, $timer.Elapsed.TotalSeconds, $unexpected, $failed.Count, $(if ($run.error) { ", error: $($run.error)" }))
    $script:runs.Add($run)
}

$runs = [Collections.Generic.List[object]]::new()
$meta = $null
$fixture = $false
try {
    $available = Get-AvailableMemoryMiB
    if ($null -ne $available -and $available -lt 1024) { throw "Only $available MiB of memory is available; the harness needs 1024 MiB and does not start." }
    $wanted = @($Scenario -split '[,\s]+' | Where-Object { $_ } | ForEach-Object { [int] $_ })
    $levels = @(foreach ($clients in $Concurrency -split '[,\s]+' | Where-Object { $_ } | ForEach-Object { [int] $_ } | Sort-Object -Unique) {
            if ($clients -notin 1, 5, 10, 20) { throw "-Concurrency takes 1, 5, 10 and 20, not $clients." }
            if ($clients -eq 20 -and ($null -eq $available -or $available -lt 3072)) {
                Write-Host "Skipping 20 clients: it needs 3072 MiB of available memory, and this host has $(if ($null -eq $available) { 'an unknown amount' } else { "$available MiB" })."
            } else { $clients }
        })
    $selected = @($scenarios | Where-Object { -not $wanted.Count -or $_.Number -in $wanted })
    if (-not $selected.Count) { throw "No scenario has the number $($wanted -join ', ')." }
    $runtime = Resolve-ContainerRuntime
    Use-ContainerRuntime $runtime
    $caddyImage, $bunImage = (Resolve-ContainerImage $caddyImage), (Resolve-ContainerImage $bunImage)
    $commit = "$(& git -C $root rev-parse HEAD)$(if (& git -C $root status --porcelain) { ' with uncommitted changes' })"
    $meta = [ordered] @{
        date = [DateTime]::Now.ToString('yyyy-MM-ddTHH:mm:sszzz'); commit = $commit
        host = "$([Runtime.InteropServices.RuntimeInformation]::OSDescription), $([Environment]::ProcessorCount) logical CPUs, $([int] ([GC]::GetGCMemoryInfo().TotalAvailableMemoryBytes / 1MB)) MiB memory, $(if ($null -eq $available) { 'unknown' } else { $available }) MiB available at the start"
        runtime = "$($runtime.Name) $($runtime.Detail)"; images = "$caddyImage, $bunImage"
        command = "pwsh -NoProfile -File infra/scripts/tests/traffic-harness.ps1 $(($PSBoundParameters.GetEnumerator() | ForEach-Object { "-$($_.Key) $($_.Value -join ',')" }) -join ' ')".TrimEnd()
        settings = "seed $Seed, pace $PaceMs ms a client, product watch $ObserveSeconds s, readiness bound $ReadinessSeconds s, warm-up $WarmUpSeconds s, baseline $BaselineSeconds s, settle $SettleSeconds s, outage $OutageSeconds s"
    }
    Write-Host "Blue-green traffic harness on $tag ($($meta.runtime)), commit $commit"
    $fixture = $true
    Start-Fixture
    foreach ($clients in $levels) { foreach ($definition in $selected) { Invoke-Scenario $definition $clients } }
} catch {
    $failures.Add("harness: $($_.Exception.Message)")
    Write-Host "  FAIL  $($_.Exception.Message)"
} finally {
    if ($fixture) { Remove-Fixture }
}

if ($runs.Count) {
    $null = New-Item -ItemType Directory -Path $OutputDirectory -Force
    $raw = Join-Path $OutputDirectory 'traffic-raw.json'
    [IO.File]::WriteAllText($raw, ([ordered] @{ meta = $meta; runs = $runs } | ConvertTo-Json -Depth 12))
    & bun (Join-Path $root 'scripts/perf/traffic-report.ts') $raw $OutputDirectory | ForEach-Object { Write-Host "Results: $_" }
    if ($LASTEXITCODE -ne 0) { $failures.Add('report: scripts/perf/traffic-report.ts failed') }
    else {
        foreach ($result in (Get-Content -LiteralPath (Join-Path $OutputDirectory 'traffic-results.json') -Raw | ConvertFrom-Json -AsHashtable).results) {
            Test-Case "scenario $($result.scenario) ($($result.name)), $($result.concurrency) clients" { if ($result.verdict -ne 'pass') { throw ($result.reasons -join '; ') } }
        }
    }
}
Complete-TestRun
