#Requires -Version 7.4
# Tests what a recovery decision is taken from (infra/scripts/demo/smoke.ps1,
# demo/slots.ps1): the security findings the whole smoke test confirmed are
# still there when a later inspection fails, never those of an earlier run,
# and an availability failure is never one of them; and a rollback without a
# standby returns to a release that deployed, never to one whose deploy
# failed. The edge, the engine and Terraform are stand-ins that answer as a
# healthy instance does until a case says otherwise; demo-recovery.tests.ps1
# covers what the deploy does with the result. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')

$privateDir = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo containment $([Guid]::NewGuid().ToString('N'))"
$secretsFile = Join-Path $privateDir 'secrets.tfvars.json'
$scriptsDir = Join-Path $PSScriptRoot '..'
$prefix = 'vietstar-one-demo-verify'
$Instance, $purpose, $realm, $Image = 'verify', 'verify', 'vietstar', ''
$dockerArgs = @()
$containerExecutable = 'docker'
$ObserveSeconds, $RetainMinutes = -1, -1
$runtime = [pscustomobject] @{ Name = 'podman' }
foreach ($part in 'history', 'slots', 'switch', 'report', 'smoke', 'hardening') { . (Join-Path $PSScriptRoot "../demo/$part.ps1") }

function Read-Json([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable }
function Write-PrivateJson([string] $File, $Value) { Set-Content -LiteralPath $File -Value ($Value | ConvertTo-Json -Depth 10) }
function Get-Settings { @{ http_port = 18190; preview_port = 18290; release = 'release-b'; public_url = 'https://demo.example'; noindex = $false } }
function Assert-Initialized { }
function Get-SecretValue { 'smtp://synthetic.invalid:587' }
function Wait-Realm { if ($script:realmDown) { throw 'The realm did not answer.' } }

# The engine: each container's status, published ports, environment and privilege. Green is live, blue the standby.
$script:engine = @{}
$script:engineDown = ''
function Reset-Engine {
    $script:engine.Clear(); $script:web.Clear(); $script:engineDown = ''; $script:realmDown = $false
    foreach ($service in 'app', 'postgres', 'garage', 'keycloak', 'caddy', 'mailpit', 'worker', 'server-blue', 'web-blue', 'server-green', 'web-green') {
        $script:engine["$prefix-$service"] = @{ Status = 'running'; Ports = ''; Privileged = $false
            Env = 'VIETSTAR_ENVIRONMENT=production', 'DATABASE_URL_FILE=/run/secrets/database-url', 'POSTGRES_PASSWORD_FILE=/run/secrets/password', 'GARAGE_RPC_SECRET_FILE=/run/secrets/rpc' }
    }
    $script:engine["$prefix-caddy"].Ports = '127.0.0.1:18190->8080/tcp, 127.0.0.1:18290->8081/tcp'
    $state = New-SlotState 'green' 'release-b' @{ backend = 'b-backend'; web = 'b-web'; keycloak = 'kc' } 'kc'
    $state.slots['blue'] = New-SlotEntry 'release-a' @{ backend = 'a-backend'; web = 'a-web'; keycloak = 'kc' } 'standby'
    Save-SlotState $state
}
function Invoke-Terraform {
    @{ values = @{ root_module = @{ resources = @($script:engine.Keys | ForEach-Object { @{ type = 'docker_container'; mode = 'managed'; values = @{ name = $_; start = $true } } }) } } } | ConvertTo-Json -Depth 10
}
function Invoke-Docker {
    $asked = "$args"
    if ($script:engineDown -and $asked -like $script:engineDown) { throw 'The engine did not answer.' }
    $named = @($args | Where-Object { $script:engine.ContainsKey("$_") })
    switch -Wildcard ($asked) {
        'ps --filter label=*' { return @($script:engine.Keys | Sort-Object | ForEach-Object { "$_=$($script:engine[$_].Ports)" }) }
        'ps --filter name=*' { return $script:engine[[regex]::Match($asked, 'name=\^(\S+)\$').Groups[1].Value].Ports }
        'container ls *' { return @($script:engine.Keys) }
        'container inspect --format {"Name"*' { return @($named | ForEach-Object { @{ Name = "/$_"; Status = $script:engine[$_].Status; Privileged = $script:engine[$_].Privileged } | ConvertTo-Json -Compress }) }
        'container inspect *' { return $script:engine[$named[0]].Env }
    }
    throw "Unexpected engine call: $asked"
}

# The edge: what a healthy slot answers; $script:web replaces an answer by method and path, or fails the request (text).
$script:web = @{}
$issuer = 'https://demo.example/auth/realms/vietstar'
$pageHeaders = @{ 'content-type' = 'text/html; charset=utf-8'; 'strict-transport-security' = 'max-age=63072000'; 'x-frame-options' = 'DENY'
    'x-content-type-options' = 'nosniff'; 'content-security-policy' = "default-src 'self'; frame-ancestors 'none'"; 'cache-control' = 'no-cache' }
function New-Answer([int] $Status, [string] $Body = '', [hashtable] $Headers = @{}) { [pscustomobject] @{ Status = $Status; Headers = $Headers; Body = $Body } }
function Invoke-Http([string] $Method, [string] $Url, [string] $HostHeader, [string] $ContentType, [byte[]] $Body, [string] $Origin) {
    $path = ([uri] $Url).AbsolutePath
    $replaced = $script:web["$Method $path"]
    if ($replaced -is [string]) { throw $replaced }
    if ($replaced) { return $replaced }
    switch -Regex ($path) {
        '^/healthz$' { return New-Answer 200 'ok' }
        '^/api/readyz$' { return New-Answer 200 'ready' }
        '^/$' { return $(if ($HostHeader -eq 'demo.example') { New-Answer 200 '<script src="main-ABCDEFGH.js"></script>' $pageHeaders } else { New-Answer 421 }) }
        '^/main-' { return New-Answer 200 '' @{ 'cache-control' = 'public, max-age=31536000, immutable' } }
        'ListPublishedProducts$' {
            if ($ContentType -eq 'application/grpc') { return New-Answer 415 }
            return New-Answer 200 '' @{ 'grpc-status' = $(if ($Origin -eq 'https://demo.example') { '0' } else { '7' }) }
        }
        'ServerReflectionInfo$' { return New-Answer 200 '' @{ 'grpc-status' = '12' } }
        '^/dashboard$' { return New-Answer 200 '' @{ 'cache-control' = 'no-store' } }
        '^/auth/realms/vietstar/' { return New-Answer 200 (@{ issuer = $issuer } | ConvertTo-Json) }
        '^/api/auth/login$' { return New-Answer 302 '' @{ location = "$issuer/protocol/openid-connect/auth?client_id=web" } }
    }
    New-Answer 404
}
# One smoke test: what it threw and the findings it left for the deploy.
function Invoke-SmokeRun([string] $Scope = 'full', [string] $Slot = 'green') {
    $thrown = ''
    try { $null = Invoke-Smoke -Slot $Slot -Scope $Scope 3> $null 6>&1 } catch { $thrown = $_.Exception.Message }
    [pscustomobject] @{ Thrown = $thrown; Unsafe = (@($script:smokeUnsafe) -join '|'); Degraded = (@($script:smokeDegraded) -join '|') }
}
$exposed = New-Answer 200 '' @{ 'grpc-status' = '0' }
$reflection = 'POST /grpc.reflection.v1.ServerReflection/ServerReflectionInfo'

try {
    $null = New-Item -ItemType Directory -Path $privateDir
    Set-Content -LiteralPath $secretsFile -Value '{ "postgres_password": "synthetic-value-0001" }'

    Test-Case 'a healthy instance passes the whole smoke test with nothing unsafe and nothing degraded' {
        Reset-Engine
        foreach ($scope in 'full', 'post-switch', 'post-rollback') { Assert-Equal (Invoke-SmokeRun $scope | ForEach-Object { "[$($_.Thrown)$($_.Unsafe)$($_.Degraded)]" }) '[]' }
        Assert-Equal (Invoke-Smoke -Port 18290 -Slot blue -Scope candidate 3> $null 6>&1 | Select-Object -Last 1) 'Smoke test passed (slot blue, from this machine through http://127.0.0.1:18290).'
    }

    Test-Case 'a failed smoke test names the security findings and leaves the availability ones out' {
        Reset-Engine
        $script:web[$reflection] = $exposed
        $script:web['GET /dashboard'] = New-Answer 502
        $script:engine["$prefix-garage"].Ports = '0.0.0.0:3900->3900/tcp'
        $script:engine["$prefix-server-green"].Privileged = $true
        $script:engine["$prefix-worker"].Status = 'exited'
        $run = Invoke-SmokeRun 'post-switch'
        Assert-Equal $run.Unsafe 'Reflection disabled|Only loopback ports published|garage not published on the host|Effective container hardening matches the configuration'
        if ($run.Thrown -notlike 'Smoke test failed: *Reflection disabled*Declared containers are running*Effective container hardening*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'a slot that does not answer is unavailable, not exposed' {
        Reset-Engine
        foreach ($path in '/api/readyz', '/', '/dashboard') { $script:web["GET $path"] = New-Answer 502 }
        $run = Invoke-SmokeRun 'post-switch'
        Assert-Equal "[$($run.Unsafe)]" '[]'
        if ($run.Thrown -notlike 'Smoke test failed: Server ready (database reachable)*') { throw "Message: $($run.Thrown)" }
    }

    Test-Case 'an exposure the smoke test confirmed is kept when a later request fails' {
        Reset-Engine
        $script:web[$reflection] = $exposed
        $script:web['GET /dashboard'] = 'The connection was reset.'
        $run = Invoke-SmokeRun 'post-switch'
        if (-not $run.Thrown) { throw 'The smoke test passed.' }
        Assert-Equal $run.Unsafe 'Reflection disabled'
    }

    Test-Case 'a container finding the smoke test confirmed is kept when a later inspection of the engine fails' {
        Reset-Engine
        $script:engine["$prefix-garage"].Ports = '0.0.0.0:3900->3900/tcp'
        $script:engineDown = 'container inspect --format {{range*'
        $run = Invoke-SmokeRun 'post-switch'
        if (-not $run.Thrown) { throw 'The smoke test passed.' }
        Assert-Equal $run.Unsafe 'Only loopback ports published|garage not published on the host'
    }

    Test-Case 'a smoke test starts without the findings of the one before' {
        Reset-Engine
        $script:engine["$prefix-server-green"].Privileged = $true
        Assert-Equal (Invoke-SmokeRun 'post-switch').Unsafe 'Effective container hardening matches the configuration'
        # The next one fails before it inspects anything: the earlier finding is not its own.
        $script:realmDown = $true
        $run = Invoke-SmokeRun 'post-switch'
        Assert-Equal "$($run.Thrown) [$($run.Unsafe)]" 'The realm did not answer. []'
        Reset-Engine
        $script:engine["$prefix-server-green"].Privileged = $true
        $null = Invoke-SmokeRun 'post-switch'
        $script:engine["$prefix-server-green"].Privileged = $false
        Assert-Equal (Invoke-SmokeRun 'post-switch' | ForEach-Object { "[$($_.Thrown)$($_.Unsafe)]" }) '[]'
    }

    Test-Case 'the whole smoke test fails on a stopped standby, which a smoke test behind the switch reports as degraded' {
        Reset-Engine
        $script:engine["$prefix-server-blue"].Status = 'exited'
        $script:engine.Remove("$prefix-web-blue")
        $run = Invoke-SmokeRun 'full'
        Assert-Equal "$($run.Thrown) [$($run.Unsafe)]" 'Smoke test failed: Declared containers are running. []'
        $run = Invoke-SmokeRun 'post-switch'
        Assert-Equal "[$($run.Thrown)] $($run.Degraded)" "[] $prefix-server-blue is exited, not running"
    }

    Test-Case 'the smoke test marks the checks whose failure makes a slot unsafe to serve' {
        $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../demo/smoke.ps1')
        foreach ($name in 'Only loopback ports published', 'not published on the host', 'VIETSTAR_ENVIRONMENT=production', 'Reflection and insecure cookies', 'No credential in the', 'Effective container hardening') {
            if (-not @($source | Where-Object { $_ -like "*Check *$name*-Class container*" }).Count) { throw "'$name' is not a container security check." }
        }
        foreach ($name in 'Untrusted Origin refused', 'Native gRPC is not exposed', 'Unknown hosts refused', 'Internal endpoints are not routed', 'not exposed') {
            if (-not @($source | Where-Object { $_ -like "*Check *$name*-Class exposure*" }).Count) { throw "'$name' is not an exposure check." }
        }
        if (@($source | Where-Object { $_ -like "*Check*Injected fault*-Class*" -or $_ -like "*Check 'Declared containers are running'*-Class*" }).Count) { throw 'An availability check is marked as a security check.' }
    }

    # Invoke-Rollback with the history it reads and the two ways back it chooses between, recorded.
    $script:history = @()
    $script:chosen = [Collections.Generic.List[string]]::new()
    function Get-DemoHistory { $script:history }
    function Read-DemoHistory { [pscustomobject] @{ Entries = @(Get-DemoHistory); Cuts = @(); Doubt = $null } }
    function Confirm-LiveSlot { }
    function Get-SlotContainers { 'c1 running' }
    function Get-ReleaseRevision { 'test' }
    function Get-State { @{} }
    function Assert-RollbackSafe { }
    function Restore-ReleaseImages($Images) { $Images }
    function Complete-DeployReport { }
    function Publish-Slot($Report, $State, [string] $Release, $Images, [string] $Keycloak, [string] $Kind, [string] $Override) { $script:chosen.Add("$Kind $Release $($Images['backend'])$(if ($Override) { " override=$Override" })") }
    function Get-Image([string] $Reference) { (New-Entry $Reference)['images'] }
    function Invoke-InstantRollback($Report, $State, [string] $Slot) { $script:chosen.Add("instant $Slot $($State.slots[$Slot].release)") }
    function New-Entry([string] $Release, [hashtable] $Extra = @{}) { @{ release = $Release; images = @{ backend = "$Release-backend"; web = "$Release-web"; keycloak = 'kc' } } + $Extra }
    # Release D is live in green, alone unless -Standby names the release in blue. -Forced and -Named are the
    # operator's -Force and -Image; what the rollback warned of is kept in $script:warned.
    $script:warned = ''
    function Get-RollbackChoice([hashtable[]] $History, [string] $Standby, [switch] $Forced, [string] $Named) {
        $script:Force, $script:Image, $script:warned = [bool] $Forced, $Named, ''
        $state = New-SlotState 'green' 'release-d' (New-Entry 'release-d')['images'] 'kc'
        if ($Standby) { $state.slots['blue'] = New-SlotEntry $Standby (New-Entry $Standby)['images'] 'standby' }
        Save-SlotState $state
        $script:history = $History; $script:chosen.Clear()
        try { Invoke-Rollback 3>&1 | ForEach-Object { $script:warned += "$_" } } finally { $script:Force, $script:Image = $false, '' }
        $script:chosen -join '|'
    }
    $ok = @{ status = 'succeeded' }
    $stayed = @{ status = 'failed'; recovery = 'not-rolled-back'; live = 'blue' }

    Test-Case 'a rollback without a standby returns to the last release that deployed, never to one whose deploy failed' {
        Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $stayed), (New-Entry 'release-d' $ok))) 'rollback release-a release-a-backend'
        # Nor to one an interrupted switch left live, which nothing verified.
        Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-c' @{ status = 'interrupted'; recovery = 'reconciled'; live = 'blue' }), (New-Entry 'release-d' $ok))) 'rollback release-a release-a-backend'
        # Whatever the recovery of the failed deploy was, and however many failed.
        foreach ($recovery in 'fail-closed', 'containment-failed', 'rollback-failed') {
            $failed = @{ status = 'failed'; recovery = $recovery; live = 'unknown' }
            Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-b' $failed), (New-Entry 'release-c' $failed), (New-Entry 'release-d' $ok))) 'rollback release-a release-a-backend'
        }
    }

    Test-Case 'a release that a reconcile found live in a slot that was verified before stays a rollback target' {
        $found = @{ status = 'interrupted'; recovery = 'reconciled'; slot = 'blue'; live = 'blue' }
        foreach ($standing in 'verified', 'degraded') {
            Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $ok), (New-Entry 'release-c' ($found + @{ standing = $standing })), (New-Entry 'release-d' $ok))) 'rollback release-c release-c-backend'
        }
        # Not when the reconcile found it unverified, nor when the entry is from before it said so.
        foreach ($extra in @{ standing = 'unverified' }, @{ standing = 'operator-selected' }, @{}) {
            Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $ok), (New-Entry 'release-c' ($found + $extra)), (New-Entry 'release-d' $ok))) 'rollback release-a release-a-backend'
        }
    }

    # The history as a file, read and repaired by the real functions: a hashtable is an entry, a string a line that
    # was cut. Release D is live in green, as in Get-RollbackChoice, which these cases call without a history.
    $historyFile = Join-Path $privateDir 'deployments.jsonl'
    $readHistory = {
        . (Join-Path $PSScriptRoot '../lib/private-files.ps1')
        . (Join-Path $PSScriptRoot '../demo/history.ps1')
        . (Join-Path $PSScriptRoot '../demo/history-repair.ps1')
        $Repair, $ConfirmRepair = $true, $true
    }
    $cut = '{"at":"2026-12-28T00:00:00.0000000Z","action":"deploy","status":"fai'
    $a, $b, $c, $d = 'release-a', 'release-b', 'release-c', 'release-d' | ForEach-Object { New-Entry $_ $ok }
    function Set-HistoryFile([object[]] $Lines) {
        $text = @($Lines | ForEach-Object { if ($_ -is [string]) { $_ } else { $_ | ConvertTo-Json -Compress -Depth 5 } }) -join "`n"
        [IO.File]::WriteAllText($historyFile, "$text`n"); Protect-PrivateFile $historyFile
    }
    function Invoke-FileRepair { $null = Repair-DemoHistory 3>&1 6>&1; Assert-Equal (Read-DemoHistory).Cuts.Count 0 }

    Test-Case 'a history with a line that was cut chooses no release unasked, since the line may be a failure' {
        . $readHistory
        Set-HistoryFile $a, $cut, $b, $d
        # Decided by the file alone: whether the line was said before makes no difference.
        foreach ($said in $false, $true) {
            Remove-Variable -Name historyWarned -Scope Script -ErrorAction Ignore
            if ($said) { $script:historyWarned = $true }
            Assert-Fails { Get-RollbackChoice @() } 'A line of the history is not an entry*Nothing was changed.*-Image*-Repair*'
            # Nor with -Force, which would also take a release that failed since.
            Assert-Fails { Get-RollbackChoice @() -Forced } 'A line of the history is not an entry*with -Force either*'
            Assert-Equal $script:chosen.Count 0
            Assert-Equal (Get-RollbackChoice @() -Named 'release-a') 'rollback release-a release-a-backend'
        }
        Set-HistoryFile $a, $d
        Assert-Equal (Get-RollbackChoice @()) 'rollback release-a release-a-backend'
    }

    Test-Case 'after a repair a rollback chooses the release that stood after the cut line' {
        . $readHistory
        Set-HistoryFile $a, $cut, $b, $d
        Invoke-FileRepair
        Assert-Equal "$(Get-RollbackChoice @()) $script:warned" 'rollback release-b release-b-backend '
        # A release from before the cut counts again once a later entry says that it stood, a rollback's too.
        Set-HistoryFile $a, $cut, $b, (New-Entry 'release-a' (@{ action = 'rollback' } + $ok)), $d
        Invoke-FileRepair
        Assert-Equal (Get-RollbackChoice @()) 'rollback release-a release-a-backend'
    }

    Test-Case 'after a repair a release last seen before the cut line is never chosen unasked, and is named with the reason' {
        . $readHistory
        # What says nothing about release A after the line does not clear it: a switch that never reached it, or a reconcile.
        $missed = New-Entry 'release-a' @{ status = 'failed'; recovery = 'switch-undone'; slot = 'blue'; live = 'green' }
        $found = New-Entry 'release-a' @{ status = 'interrupted'; recovery = 'reconciled'; slot = 'blue'; live = 'blue'; standing = 'verified' }
        foreach ($lines in @($a, $cut, $d), @($a, $cut, $missed, $d), @($a, $cut, $found, $d), @($a, $d, $cut)) {
            Set-HistoryFile $lines
            Invoke-FileRepair
            Assert-Fails { Get-RollbackChoice @() } 'No earlier release in the history is a rollback target: release-a is not, because a line of the history was cut after*Nothing was changed.*-Image*-Force*'
            Assert-Equal $script:chosen.Count 0
            Assert-Equal (Get-RollbackChoice @() -Forced) 'rollback release-a release-a-backend override=outcome-unknown'
            if ($script:warned -notlike '*Redeploying release-a although a line of the history was cut*because -Force was given*') { throw "-Force was not said: '$script:warned'." }
            Assert-Equal (Get-RollbackChoice @() -Named 'release-a') 'rollback release-a release-a-backend'
        }
    }

    Test-Case 'with two cut lines the last one decides, whether they were repaired together or one after the other' {
        . $readHistory
        foreach ($together in $true, $false) {
            Set-HistoryFile $a, $cut, $b
            if (-not $together) { Invoke-FileRepair }
            [IO.File]::AppendAllText($historyFile, "$cut`n$($d | ConvertTo-Json -Compress -Depth 5)`n")
            Invoke-FileRepair
            Assert-Fails { Get-RollbackChoice @() } 'No earlier release*release-b is not, because a line of the history was cut*release-a is not, because a line of the history was cut*'
            Assert-Equal $script:chosen.Count 0
            [IO.File]::AppendAllText($historyFile, "$($c | ConvertTo-Json -Compress -Depth 5)`n")
            Assert-Equal (Get-RollbackChoice @()) 'rollback release-c release-c-backend'
        }
    }

    Test-Case 'a standby is held to the same rule: not returned to unasked when a line was cut after its last entry' {
        . $readHistory
        foreach ($repaired in $false, $true) {
            Set-HistoryFile $a, $cut, $b, $d
            if ($repaired) { Invoke-FileRepair }
            Assert-Fails { Get-RollbackChoice @() 'release-a' } 'Slot blue (release-a) is not a rollback target: a line of the history was cut*-Force*'
            Assert-Equal $script:chosen.Count 0
            Assert-Equal (Get-RollbackChoice @() 'release-a' -Forced) 'instant blue release-a'
            Assert-Equal (Get-RollbackChoice @() 'release-b') 'instant blue release-b'
        }
        # A failure with a lost block in it, which the JSON reader takes, is no entry that stood.
        Set-HistoryFile $a, ($b | ConvertTo-Json -Compress -Depth 5).Replace('succeeded', "fa$([char] 0)ed"), $d
        Assert-Fails { Get-RollbackChoice @() 'release-b' } 'Slot blue (release-b) is not a rollback target: a line of the history was cut*'
        # A repair whose entry does not say where the line was leaves every release before it in doubt.
        Set-HistoryFile $a, $b, @{ action = 'history-repair' }, $d
        Assert-Fails { Get-RollbackChoice @() 'release-b' } 'Slot blue (release-b) is not a rollback target*'
        Assert-Fails { Get-RollbackChoice @() } 'No earlier release in the history is a rollback target*'
    }

    Test-Case 'an entry from before deploys recorded a status, and the release an automatic rollback returned to, can be chosen' {
        Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-b'), (New-Entry 'release-c' $stayed), (New-Entry 'release-d' $ok))) 'rollback release-b release-b-backend'
        Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-d' $ok), (New-Entry 'release-d' @{ failed = 'release-c' }))) 'rollback release-a release-a-backend'
    }

    Test-Case 'a history with nothing but the live release and failed deploys has no way back' {
        Assert-Fails { Get-RollbackChoice @((New-Entry 'release-c' $stayed), (New-Entry 'release-d' $ok)) } 'No earlier release in the history*'
        Assert-Equal $script:chosen.Count 0
    }

    # R46: the release of an entry that stood may have failed behind a switch since. Release C deployed, then:
    $auto = New-Entry 'release-d' @{ failed = 'release-c'; slot = 'green'; report = 'report-9' }
    $since = [ordered] @{
        'rolled back automatically' = $auto
        'not-rolled-back' = New-Entry 'release-c' @{ status = 'failed'; recovery = 'not-rolled-back'; slot = 'blue'; live = 'blue' }
        'fail-closed' = New-Entry 'release-c' @{ status = 'failed'; recovery = 'fail-closed'; slot = 'blue'; live = 'green' }
        'containment-failed' = New-Entry 'release-c' @{ status = 'failed'; recovery = 'containment-failed'; slot = 'blue'; live = 'unknown' }
        'rollback-failed' = New-Entry 'release-c' @{ status = 'failed'; recovery = 'rollback-failed'; slot = 'blue'; live = 'blue' }
        'switch-interrupted' = New-Entry 'release-c' @{ status = 'failed'; recovery = 'switch-interrupted'; slot = 'blue'; live = 'blue' }
        'left it live' = New-Entry 'release-c' @{ status = 'interrupted'; recovery = 'reconciled'; slot = 'blue'; live = 'blue' }
    }

    Test-Case 'a rollback without a standby does not redeploy the release that just failed while live and was rolled back automatically' {
        # As it happened: both releases were live in turn, then release C failed in the observation window.
        $history = @((New-Entry 'release-d' $ok), (New-Entry 'release-c' $ok), (New-Entry 'release-d' $ok), (New-Entry 'release-c' $ok), (New-Entry 'release-d' $ok), $auto)
        Assert-Fails { Get-RollbackChoice $history } 'No earlier release in the history is a rollback target: release-c is not, because it failed while live and was rolled back automatically (report report-9).*Nothing was changed.*-Image*-Force*'
        Assert-Equal $script:chosen.Count 0
    }

    Test-Case 'a release whose last attempt failed behind the switch, or was left live unverified, is passed over for the one before it, and named' {
        foreach ($why in $since.Keys) {
            $history = @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $ok), (New-Entry 'release-d' $ok), $since[$why], (New-Entry 'release-d' $ok))
            Assert-Equal (Get-RollbackChoice $history) 'rollback release-a release-a-backend'
            $reason = if ($why -in 'rolled back automatically', 'left it live') { $why } else { 'failed behind the switch' }
            if ($script:warned -notlike "*release-c*not a rollback target*$reason*-Image release-c*") { throw "$($why): the release passed over is not named with the reason: '$script:warned'." }
            # With nothing before it, the rollback stops: it does not fall back to the release that failed.
            Assert-Fails { Get-RollbackChoice @($history | Select-Object -Skip 1) } 'No earlier release in the history is a rollback target: release-c is not, because*Nothing was changed.*'
            Assert-Equal $script:chosen.Count 0
        }
    }

    Test-Case 'a release that failed and deployed again since, or whose switch never reached it, is still a rollback target' {
        foreach ($why in $since.Keys) {
            Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $ok), $since[$why], (New-Entry 'release-c' $ok), (New-Entry 'release-d' $ok))) 'rollback release-c release-c-backend'
            Assert-Equal $script:warned ''
        }
        # A switch that was undone, or interrupted while Caddy served the other slot or could not be read, never put the release live.
        foreach ($missed in @{ recovery = 'switch-undone'; live = 'green' }, @{ recovery = 'switch-interrupted'; live = 'green' }, @{ recovery = 'switch-interrupted'; live = 'unknown' }) {
            $entry = New-Entry 'release-c' (@{ status = 'failed'; slot = 'blue' } + $missed)
            Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $ok), (New-Entry 'release-d' $ok), $entry)) 'rollback release-c release-c-backend'
        }
    }

    Test-Case 'the operator redeploys a release that failed by naming it, or with -Force, which is said and recorded' {
        foreach ($why in $since.Keys) {
            $history = @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $ok), (New-Entry 'release-d' $ok), $since[$why])
            Assert-Equal (Get-RollbackChoice $history -Named 'release-c') 'rollback release-c release-c-backend'
            Assert-Equal (Get-RollbackChoice $history -Forced) "rollback release-c release-c-backend override=$(if ($why -eq 'left it live') { 'unverified' } else { 'failed' })"
            if ($script:warned -notlike '*Redeploying release-c although*because -Force was given*') { throw "$($why): -Force was not said: '$script:warned'." }
        }
        # -Force changes nothing for a release that stood, and finds nothing where no entry of the release ever stood.
        Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-d' $ok)) -Forced) 'rollback release-a release-a-backend'
        Assert-Fails { Get-RollbackChoice @((New-Entry 'release-c' $stayed), (New-Entry 'release-d' $ok)) -Forced } 'No earlier release in the history*release-c is not, because*'
    }

    Test-Case 'a first deployment whose smoke test failed is chosen neither from its slot nor from the history' {
        # The slot as the first deployment records it: applied, and never verified.
        Remove-Item -LiteralPath $slotStateFile -Force -ErrorAction Ignore
        $script:history = @()
        $entry = (New-UpState 'blue' 'release-b' (New-Entry 'release-b')['images']).slots['blue']
        Assert-Equal $entry.standing 'unverified'
        $null = Get-RollbackChoice @((New-Entry 'release-d' $ok)) 'release-b'
        $state = Get-SlotState
        $state.slots['blue'].standing = $entry.standing
        Save-SlotState $state
        $script:chosen.Clear()
        Assert-Fails { Invoke-Rollback } '*release-b*not a rollback target*'
        Assert-Equal $script:chosen.Count 0
        # It left no entry in the history, so without its slot there is no way back to it either.
        Assert-Fails { Get-RollbackChoice @((New-Entry 'release-d' $ok)) } 'No earlier release in the history*'
        Assert-Equal $script:chosen.Count 0
    }

    Test-Case 'a rollback with a standby returns to it at once, whatever the history holds' {
        Assert-Equal (Get-RollbackChoice @((New-Entry 'release-a' $ok), (New-Entry 'release-c' $stayed), (New-Entry 'release-d' $ok)) 'release-b') 'instant blue release-b'
    }

    Test-Case 'a return to the PostgreSQL before an upgrade is refused when a cut line may have recorded a later change' {
        . $readHistory
        . (Join-Path $PSScriptRoot '../lib/common.ps1')
        foreach ($part in 'closed', 'postgres-upgrade') { . (Join-Path $PSScriptRoot "../demo/$part.ps1") }
        $ConfirmUpgrade = $false
        function Get-InstanceContainers { @{ postgres = "$prefix-postgres" } }
        function Get-ContainerPostgres { if ($runs) { @{ Major = $runs; Image = "postgres:$runs.1" } } }
        $first = @{ action = 'postgres-upgrade'; postgres_from = 'docker.io/library/postgres:16.4-alpine'; postgres_to = 'docker.io/library/postgres:17.2-alpine' }
        # Allowed as far as the confirmation, which these cases do not give.
        $allowed, $refused = 'Returning to docker.io/library/postgres:16.4-alpine*-ConfirmUpgrade.', 'A line of the history was cut after its last PostgreSQL change*Nothing was changed.*'
        foreach ($repaired in $false, $true) {
            Set-HistoryFile $a, $first, $cut, $d
            if ($repaired) { Invoke-FileRepair }
            foreach ($case in @(17, $allowed), @(18, $refused), @(16, $refused), @($null, $refused)) {
                $runs = $case[0]
                Assert-Fails { Invoke-PostgresRollback } $case[1]
            }
        }
        # Two versions that cannot be read are not the same one.
        $runs = $null
        Set-HistoryFile $a, @{ action = 'postgres-upgrade'; postgres_from = 'docker.io/library/postgres:16.4-alpine'; postgres_to = 'unreadable' }, $cut, $d
        Assert-Fails { Invoke-PostgresRollback } $refused
        # Without a cut line after the upgrade the history decides, as before.
        $runs = $null
        foreach ($lines in @($a, $first, $d), @($a, $cut, $first, $d)) { Set-HistoryFile $lines; Assert-Fails { Invoke-PostgresRollback } $allowed }
    }
} finally {
    if (Test-Path -LiteralPath $privateDir) { Remove-Item -LiteralPath $privateDir -Recurse -Force }
}
Complete-TestRun
