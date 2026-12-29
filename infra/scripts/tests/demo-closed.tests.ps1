#Requires -Version 7.4
# Tests that an application closed on purpose stays closed (infra/scripts/demo/closed.ps1, and its use in
# demo/backup.ps1 and demo/postgres-upgrade.ps1). The real restore, upgrade and rollback run against a stand-in
# instance: containers that run or not, PostgreSQL clusters by version, Keycloak's database and the objects, each
# holding the data of one backup. Every step of theirs is failed in turn, before and after it took effect, and at every
# step the record on the disk is held against the instance: it is all that a crash there would leave.
# No engine or instance is used. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-closed-$([Guid]::NewGuid().ToString('N'))"
$Instance, $prefix, $purpose = 'verify', 'vietstar-one-demo-verify', 'verify'
$privateDir = Join-Path $scratch $Instance
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$demoScript = Join-Path $PSScriptRoot '../demo.ps1'
$helperImage, $helperArgs, $dockerArgs, $containerExecutable = 'cluster-image:18', @(), @(), 'Invoke-Docker'
$ConfirmRestore, $ConfirmUpgrade, $Path = $true, $true, ''
foreach ($part in 'closed', 'backup', 'postgres-upgrade') { . (Join-Path $PSScriptRoot "../demo/$part.ps1") }
$ast = [Management.Automation.Language.Parser]::ParseFile($demoScript, [ref] $null, [ref] $null)
. ([scriptblock]::Create($ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Write-PrivateJson' }, $true).Extent.Text))

$dataServices = 'pod', 'postgres', 'garage'
$applicationServices = 'caddy', 'keycloak', 'server', 'worker', 'web'
$secret = 'synthetic-password-0123456789'

# --- The stand-in instance ------------------------------------------------------------

# A healthy instance on PostgreSQL $Major with data A; backup B holds other data.
function Reset-World([int] $Major = 18) {
    Remove-Item -LiteralPath $privateDir -Recurse -Force -ErrorAction Ignore
    $null = New-Item -ItemType Directory -Path $privateDir -Force
    $settings = @{ images = @{ backend = 'backend:a' } }
    if ($Major -ne 18) { $settings.postgres_image = "cluster-image:$Major" }
    [IO.File]::WriteAllText($settingsFile, ($settings | ConvertTo-Json))
    $script:world = @{ major = $Major; clusters = @{ $Major = 'A' }; keycloak = 'A'; objects = 'A'; running = [Collections.Generic.HashSet[string]]::new([string[]] ($dataServices + $applicationServices)) }
    $script:backups = @{ '/backups/B' = @{ database = 'B'; keycloak = 'B'; objects = 'B' } }
    $script:history = @()
    $script:steps = [Collections.Generic.List[string]]::new()
    $script:failAt, $script:failAfter, $script:copied = 0, $false, $null
}
# One backup's data throughout, on the PostgreSQL version that the settings name.
function Test-Whole { $world.major -eq (Get-PostgresMajor ((Get-Settings)['postgres_image'] ?? $helperImage)) -and $world.clusters[$world.major] -ceq $world.keycloak -and $world.keycloak -ceq $world.objects }
function Test-Open { -not @($applicationServices | Where-Object { -not $world.running.Contains($_) }).Count }

# What a crash at this moment would leave must be recorded already.
function Assert-Recorded([string] $Step) {
    $closed = Get-ClosedState
    if (-not (Test-Whole) -and -not ($closed -and $closed.changed)) { throw "INVARIANT: the data is half changed at '$Step', and the record does not say so." }
    if (-not (Test-Open) -and -not $closed) { throw "INVARIANT: the application is closed at '$Step', and there is no record." }
}
# One step of an operation: fails when its turn has come, before or after its effect.
function Step([string] $Label, [scriptblock] $Effect = {}) {
    $steps.Add($Label)
    Assert-Recorded $Label
    $fails = $steps.Count -eq $failAt
    if ($fails -and -not $failAfter) { throw "injected before $Label" }
    & $Effect
    Assert-Recorded $Label
    if ($fails) { throw "injected after $Label" }
}
function Assert-Running([string[]] $Names) { foreach ($name in $Names) { if (-not $world.running.Contains($name)) { throw "$name is not running." } } }

function Invoke-Docker {
    $call = "$args"
    if ($call -match '^stop (\S+)$') { $name = $Matches[1]; Step $call { $null = $world.running.Remove($name) }; return }
    if ($call -match '^start (\S+)$') { $name = $Matches[1]; Step $call { $null = $world.running.Add($name) }; return }
    if ($call -match '^cp (\S+)/(database|keycloak)\.dump ') { $script:copied = $backups[$Matches[1]]; return }
    if ($call -match '^cp (\S+)/garage-(meta|data)\.tar ') { $script:copied = $backups[$Matches[1]]; return }
    if ($call -like 'start --attach *') { Step $call { $world.objects = $script:copied.objects }; return }
    if ($call -notmatch '^(create|rm|exec) ') { throw "unexpected engine call: $call" }
}
function Invoke-Pg($State, [string] $Container, [string[]] $Arguments, [string] $Database = 'app') {
    Assert-Running 'postgres'
    if ($Arguments[0] -cne 'pg_restore') { throw "unexpected client call: $Arguments" }
    Step "pg_restore $Database" { if ($Database -eq 'keycloak') { $world.keycloak = $script:copied.keycloak } else { $world.clusters[$world.major] = $script:copied.database } }
}
function Get-DatabaseFingerprint { Assert-Running 'postgres'; Step 'fingerprint'; $world.clusters[$world.major] }
function Get-InstanceInventory { Assert-Running 'pod', 'garage'; Step 'inventory'; , @("object of $($world.objects)") }
function Get-ObjectLines($Manifest) { , @("object of $($Manifest.data.objects)") }
function Invoke-Backup([string] $Label) {
    Assert-Running $dataServices
    Step "backup $Label"
    $name = "/backups/$Label-$($backups.Count)"
    $backups[$name] = @{ database = $world.clusters[$world.major]; keycloak = $world.keycloak; objects = $world.objects }
    $name
}
function Open-Backup([string] $Source) { if (-not $backups[$Source]) { throw "$Source is not a DEMO backup." }; $Source }
function Assert-BackupFiles([string] $Directory) { @{ instance = $prefix; latestMigration = 'm'; bucket = 'b'; objects = @(); files = @{ 'database.dump' = ''; 'keycloak.dump' = ''; 'garage-meta.tar' = ''; 'garage-data.tar' = '' }; data = $backups[$Directory] } }
function Test-BackupStaged { Step 'staged' }
function Resolve-UserPath([string] $Value) { $Value }
function Resolve-ContainerImage([string] $Reference) { $Reference }
function Assert-Initialized { if (-not (Test-Path -LiteralPath $settingsFile)) { throw 'not initialized' } }
function Get-Settings { Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json -AsHashtable }
function Get-State { @{ credentials = @{ value = @{ postgres_password = $secret } } } }
function Get-InstanceContainers([string[]] $Without) { $all = [ordered] @{}; foreach ($name in 'pod', 'caddy', 'postgres', 'garage', 'keycloak', 'server', 'worker', 'web' | Where-Object { $_ -cnotin $Without }) { $all[$name] = $name }; $all }
function Get-ApplicationServices([switch] $Reverse) { if ($Reverse) { $applicationServices } else { $applicationServices[0, 4, 3, 2, 1] } }
function Wait-Healthy([string[]] $Names) { Step 'healthy' { Assert-Running $Names } }
function Initialize-Garage { Step 'garage' { Assert-Running 'garage' } }
function Test-Admin { Assert-Running 'postgres'; Step 'admin'; $true }
function Invoke-Smoke { Step 'smoke' { if (-not (Test-Open)) { throw 'smoke failed' } } }
function Add-DemoHistory([string] $Reference, [string] $Kind, [string] $Backup, [hashtable] $Extra) { Step 'history' { $script:history += , (@{ action = $Kind } + $Extra) } }
function Get-DemoHistory { $history }
function Get-PostgresMajor([string] $Reference) { [int] ($Reference -split ':')[1] }
function Get-ContainerPostgres { [pscustomobject] @{ Image = "cluster-image:$($world.major)"; Major = $world.major } }
function Assert-OnlyApplicationDatabase { Assert-Running 'postgres' }
function Assert-EmptyVolume { if ($world.clusters.ContainsKey(18)) { throw 'already holds a cluster' } }
# Another major version runs on its own cluster, an empty one the first time.
function Switch-PostgresImage {
    Step 'switch' {
        $world.major = Get-PostgresMajor ((Get-Settings)['postgres_image'] ?? $helperImage)
        if (-not $world.clusters.ContainsKey($world.major)) { $world.clusters[$world.major] = 'empty' }
        $null = $world.running.Add('postgres')
    }
}
function Invoke-Start { foreach ($name in (Get-InstanceContainers).Values) { Invoke-Docker start $name }; Wait-Healthy (Get-InstanceContainers).Values }

# Runs an action quietly and returns its error, if any; a broken invariant always fails the test.
function Get-Outcome([scriptblock] $Action) {
    $said = ''
    try { $said = "$(& $Action 3>&1 6>&1)" } catch { $said = "$_"; if ($said -like '*INVARIANT*') { throw }; return $said }
}
function Restore([string] $Source) { $script:Path = $Source; Invoke-Restore }
# The commands the record names, in order, as an operator types them; nothing that asks for more than they start.
function Invoke-NamedRecovery {
    $script:failAt = 0
    $closed = Get-ClosedState
    $named = Get-ClosedRecovery $closed
    $said = Get-Outcome { Start-Instance }
    if (-not $closed.changed) { if ($said) { throw "demo:start failed: $said" }; return }
    if ($said -notlike "*$named*") { throw "demo:start does not name the recovery: $said" }
    if (@($applicationServices | Where-Object { $world.running.Contains($_) }).Count) { throw 'demo:start opened the application.' }
    $said = if ($named -match 'demo:postgres-rollback') { Assert-ClosedAllows 'postgres-rollback'; Get-Outcome { Invoke-PostgresRollback } }
    elseif ($named -match 'demo:restore .*-Path "([^"]+)"') { $from = $Matches[1]; Assert-ClosedAllows 'restore'; Get-Outcome { Restore $from } }
    else { throw "No recovery command in: $named" }
    if ($said) { throw "$named failed: $said" }
}
# Fails $Action at every step, before and after it. Afterwards the instance is open with whole data and no record, or
# recorded as closed; then a reboot stops everything, and the named recovery opens it on whole data. Returns how many
# failures ended in each way: open, closed with unchanged data, closed with changed data.
function Test-EveryFailure([int] $Major, [scriptblock] $Action, [scriptblock] $Before = {}) {
    Reset-World $Major; & $Before; $skip = $steps.Count
    $said = Get-Outcome $Action
    if ($said -or (Get-ClosedState) -or -not (Test-Open) -or -not (Test-Whole)) { throw "The undisturbed run ended wrong: $said" }
    $total = $steps.Count
    $ends = [ordered] @{ open = 0; unchanged = 0; changed = 0 }
    foreach ($after in $false, $true) {
        foreach ($number in ($skip + 1)..$total) {
            Reset-World $Major; & $Before
            $script:failAt, $script:failAfter = $number, $after
            $said = Get-Outcome $Action
            $where = "step $number ($($steps[$number - 1])), $(if ($after) { 'after' } else { 'before' })"
            if ($said -notlike 'injected*') { throw "${where}: ended with '$said'." }
            Assert-Recorded $where
            $closed = Get-ClosedState
            if (-not $closed) { $ends.open++; continue }
            $ends[$(if ($closed.changed) { 'changed' } else { 'unchanged' })]++
            $world.running.Clear()
            try { Invoke-NamedRecovery } catch { throw "${where}: $_" }
            if ((Get-ClosedState) -or -not (Test-Open) -or -not (Test-Whole)) { throw "${where}: the named recovery did not open the instance on whole data." }
        }
    }
    "$($ends.open) $($ends.unchanged) $($ends.changed)"
}

try {
    Test-Case 'a restore that fails or is cut off at any step stays closed until its named recovery opens it' {
        $open, $unchanged, $changed = (Test-EveryFailure 18 { Restore '/backups/B' }) -split ' '
        if (-not [int] $open -or -not [int] $changed) { throw "The steps do not reach both ends: $open $unchanged $changed" }
    }

    Test-Case 'a PostgreSQL upgrade that fails or is cut off at any step stays closed until the rollback it names opens it' {
        $open, $unchanged, $changed = (Test-EveryFailure 17 { Invoke-PostgresUpgrade }) -split ' '
        if (-not [int] $open -or -not [int] $changed) { throw "The steps do not reach both ends: $open $unchanged $changed" }
    }

    Test-Case 'a PostgreSQL rollback that fails or is cut off at any step stays closed until it is repeated' {
        $null = Test-EveryFailure 17 { Invoke-PostgresRollback } { if ($said = Get-Outcome { Invoke-PostgresUpgrade }) { throw $said } }
    }

    Test-Case 'data that a failed restore was proven to leave unchanged, or a failed upgrade had not reached, opens again, and the record goes' {
        foreach ($name in 'stop worker', 'pg_restore app') {
            Reset-World
            $null = Get-Outcome { Restore '/backups/B' }
            $number = $steps.IndexOf($name) + 1
            Reset-World
            $script:failAt = $number
            if ((Get-Outcome { Restore '/backups/B' }) -cne "injected before $name") { throw "The fault did not hit '$name'." }
            Assert-Equal "$(Test-Open) $(Test-Whole) $($world.objects) $([bool] (Get-ClosedState))" 'True True A False'
        }
        Reset-World 17
        $script:failAt, $script:failAfter = 6, $true
        Assert-Equal (Get-Outcome { Invoke-PostgresUpgrade }) 'injected after stop worker'
        Assert-Equal "$(Test-Open) $($world.major) $([bool] (Get-ClosedState))" 'True 17 False'
    }

    Test-Case 'a second restore neither opens half-changed data it left unchanged nor loses the backup of the whole data' {
        # Fails the first restore behind the database, then the second one at every step of its own.
        $script:first = { $null = Get-Outcome { Restore '/backups/B' }; $number = $steps.IndexOf('stop garage') + 1; Reset-World; $script:failAt = $number; $null = Get-Outcome { Restore '/backups/B' }; $script:failAt = 0; $script:good = (Get-ClosedState).backup; $null = Get-Outcome { Start-Instance } }
        Reset-World; & $first; $skip = $steps.Count
        Assert-Equal "$(Get-Outcome { Restore '/backups/B' })$(Get-ClosedState)$($world.objects)" 'B'
        $total = $steps.Count
        foreach ($number in ($skip + 1)..($total - 1)) {
            Reset-World; & $first
            $script:failAt = $number
            $null = Get-Outcome { Restore '/backups/B' }
            $closed = Get-ClosedState
            Assert-Equal "$($closed.changed) $($closed.backup) $($backups[$closed.backup].objects)$($backups[$closed.backup].database)" "True $good AA"
            if (-not (Test-Whole) -and (Test-Open)) { throw "Step $number opened half-changed data." }
        }
    }

    Test-Case 'what would run a release on closed data, or repair it the wrong way, is refused with the recovery' {
        $all = 'up', 'deploy', 'rollback', 'postgres-upgrade', 'postgres-rollback', 'restore', 'start', 'restart', 'stop', 'backup', 'status', 'logs', 'smoke', 'remove-instance'
        function Get-Refused { @($all | Where-Object { $name = $_; try { Assert-ClosedAllows $name; $false } catch { if ("$_" -notlike "demo:$name is refused and nothing was changed: *Next: task demo:start -- -Instance verify*") { throw }; $true } }) -join ' ' }
        Reset-World
        Assert-Equal (Get-Refused) ''
        Set-ClosedState 'restore' @{ backup = '/backups/A' }
        Assert-Equal (Get-Refused) 'up deploy rollback'
        Set-ClosedState 'restore' @{ backup = '/backups/A' } -Changed
        Assert-Equal (Get-Refused) 'up deploy rollback postgres-upgrade postgres-rollback'
        Clear-ClosedState
        Set-ClosedState 'postgres-upgrade' @{ postgres_from = 'cluster-image:17' } -Changed
        Assert-Equal (Get-Refused) 'up deploy rollback postgres-upgrade'
    }

    Test-Case 'demo:start opens unchanged data and keeps the record when it fails; the record is private and holds no secret' {
        Reset-World
        Set-ClosedState 'restore' @{ backup = '/backups/A' }
        $world.running.Clear()
        $script:failAt = 9
        Assert-Equal (Get-Outcome { Start-Instance }) 'injected before healthy'
        Assert-Equal "$((Get-ClosedState).changed)" 'False'
        $script:failAt = 0
        Assert-Equal "$(Get-Outcome { Start-Instance })$(Test-Open)$([bool] (Get-ClosedState))" 'TrueFalse'
        Set-ClosedState 'restore' @{ backup = '/backups/A' } -Changed
        Assert-Equal ((Get-ClosedState).Keys -join ',') 'action,at,changed,backup'
        if ((Get-Content -LiteralPath $closedFile -Raw).Contains($secret)) { throw 'The record holds a credential.' }
        if ($IsLinux) { Assert-Equal ([IO.File]::GetUnixFileMode($closedFile)) 'UserWrite, UserRead' }
        Assert-Equal (@(Get-ChildItem -LiteralPath $privateDir -Force | Sort-Object Name | ForEach-Object Name) -join ',') 'closed.json,settings.tfvars.json'
    }

    Test-Case 'a record that cannot be read counts as closed with changed data, and an instance reads its own only' {
        Reset-World
        foreach ($text in '', '{', 'null', '[]', '{"action":"restore"}', '{"action":"restore","at":"x","changed":"no"}') {
            [IO.File]::WriteAllText($closedFile, $text)
            Assert-Equal "$((Get-ClosedState).changed)" 'True'
            Assert-Fails { Assert-ClosedAllows 'deploy' } '*closed on purpose*demo:restore -- -Instance verify -Path "<backup>"*'
        }
        $closedFile = Join-Path $scratch 'other/closed.json'
        Assert-Equal "$(Get-ClosedState)" ''
    }

    Test-Case 'demo.ps1 starts through the record, checks it before every action and shows it in the status' {
        $text = $ast.Extent.Text
        foreach ($wiring in "'start' { Start-Instance }", "'restart' { Invoke-Stop; Start-Instance }", 'Assert-ActionEngine $Action; Assert-ClosedAllows $Action', 'Show-SlotState; Show-ClosedState') {
            if (-not $text.Contains($wiring)) { throw "'$wiring' is not in demo.ps1." }
        }
        if ($text.IndexOf('Assert-ClosedAllows $Action') -gt $text.IndexOf("'init' { Invoke-Init }")) { throw 'The check comes after the dispatch.' }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
