#Requires -Version 7.4
# Tests that an application closed on purpose stays closed (infra/scripts/demo/closed.ps1, and its use in
# demo/backup.ps1 and demo/postgres-upgrade.ps1). The real restore, upgrade and rollback run against a stand-in
# instance (demo-closed-fixture.ps1). Every step of theirs is failed in turn, before and after it took effect, and at every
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
$recipients, $env:VIETSTAR_BACKUP_RECIPIENTS = $env:VIETSTAR_BACKUP_RECIPIENTS, (Join-Path $scratch 'no-recipients')
foreach ($part in 'closed', 'network', 'backup', 'postgres-upgrade') { . (Join-Path $PSScriptRoot "../demo/$part.ps1") }
$ast = [Management.Automation.Language.Parser]::ParseFile($demoScript, [ref] $null, [ref] $null)
. ([scriptblock]::Create($ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Write-PrivateJson' }, $true).Extent.Text))

# Tests run on Windows too, where a directory cannot be flushed; one case is about that.
$canSyncDirectory = $true

. (Join-Path $PSScriptRoot 'demo-closed-fixture.ps1')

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
    if (@($applicationServices + $extra | Where-Object { $world.running.Contains($_) }).Count) { throw 'demo:start opened the application.' }
    $said = if ($named -match 'then task demo:postgres-rollback') { Assert-ClosedAllows 'postgres-rollback'; Get-Outcome { Invoke-PostgresRollback } }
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
        $open, $unchanged, $changed = (Test-EveryFailure 18 { Restore $backupB }) -split ' '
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
            $null = Get-Outcome { Restore $backupB }
            $number = $steps.IndexOf($name) + 1
            Reset-World
            $script:failAt = $number
            if ((Get-Outcome { Restore $backupB }) -cne "injected before $name") { throw "The fault did not hit '$name'." }
            Assert-Equal "$(Test-Open) $(Test-Whole) $($world.objects) $([bool] (Get-ClosedState))" 'True True A False'
        }
        Reset-World 17
        $script:failAt, $script:failAfter = 6, $true
        Assert-Equal (Get-Outcome { Invoke-PostgresUpgrade }) 'injected after stop web'
        Assert-Equal "$(Test-Open) $($world.major) $([bool] (Get-ClosedState))" 'True 17 False'
    }

    Test-Case 'a second restore neither opens half-changed data it left unchanged nor loses the backup of the whole data' {
        # Fails the first restore behind the database, then the second one at every step of its own.
        $script:first = { $null = Get-Outcome { Restore $backupB }; $number = $steps.IndexOf('load partial') + 1; Reset-World; $script:failAt = $number; $null = Get-Outcome { Restore $backupB }; $script:failAt = 0; $script:good = (Get-ClosedState).backup; $null = Get-Outcome { Start-Instance } }
        Reset-World; & $first; $skip = $steps.Count
        Assert-Equal "$(Get-Outcome { Restore $backupB })$(Get-ClosedState)$($world.objects)" 'B'
        $total = $steps.Count
        $script:swallowed = 0
        foreach ($number in ($skip + 1)..($total - 1)) {
            Reset-World; & $first
            $script:failAt = $number
            # A fault in the backup of half-changed data does not stop this one.
            if (-not (Get-Outcome { Restore $backupB })) { Assert-Equal "$number $(Test-Open) $(Test-Whole) $([bool] (Get-ClosedState))" "$number True True False"; $script:swallowed++; continue }
            $closed = Get-ClosedState
            # Once the data was replaced and checked, the record says so and a start is enough.
            $checked = 'start caddy' -cin @($steps | Select-Object -Skip $skip)
            Assert-Equal "$number $($closed.changed) $($closed.backup) $($backups[$closed.backup].objects)$($backups[$closed.backup].database)" "$number $(-not $checked) $good AA"
            if (-not (Test-Whole) -and (Test-Open)) { throw "Step $number opened half-changed data." }
        }
        if (-not $swallowed) { throw 'No fault reached the backup.' }
        # The record of an operation that was not a restore stays what it is, until this one changes the data.
        Reset-World
        foreach ($name in $applicationServices) { $null = $world.running.Remove($name) }
        Set-ClosedState 'postgres-upgrade' @{ backup = $backupB; postgres_from = 'cluster-image:17' } -Changed
        $script:failAt = $steps.Count + 6
        if (($said = Get-Outcome { Restore $backupB }) -notlike 'injected before stop *') { throw $said }
        Assert-Equal "$((Get-ClosedState).action) $((Get-ClosedState).postgres_from) $(Test-Open)" 'postgres-upgrade cluster-image:17 False'
    }

    Test-Case 'whole data is never replaced without a backup: a failed one stops a restore unless the record names the last whole data' {
        # Half-changed objects, and every state of the record that does not vouch for a backup.
        foreach ($record in $null, @{ changed = $false; backup = $backupB }, @{ changed = $true }, @{ changed = $true; backup = "$backupB.moved" }) {
            Reset-World
            if ($record -and $record.changed) { foreach ($name in $applicationServices) { $null = $world.running.Remove($name) } }
            if ($record) { $facts = @{}; if ($record['backup']) { $facts.backup = $record.backup }; Set-ClosedState 'restore' $facts -Changed:$record.changed }
            else { $world.objects = 'A' }
            $kept = Get-ClosedState | ConvertTo-Json
            function Invoke-Backup { throw 'the backup failed' }
            $said = Get-Outcome { Restore $backupB }
            if ($said -notlike '*the backup failed*' -or $steps -clike 'stop *' -or $steps -clike 'pg_restore*') { throw "Went on: $said; $steps" }
            if ($record -and $record['backup'] -like '*.moved' -and $said -notlike "*is not at $backupB.moved*Nothing was changed*") { throw $said }
            Assert-Equal (Get-ClosedState | ConvertTo-Json) $kept
        }
    }

    Test-Case 'a restore over objects that cannot be read says what is not saved, keeps the dumps and ends on whole data' {
        Reset-World
        $null = Get-Outcome { Restore $backupB }
        $number = $steps.IndexOf('load partial') + 1
        foreach ($after in $false, $true) {
            Reset-World
            $script:failAt, $script:failAfter = $number, $after
            $null = Get-Outcome { Restore $backupB }
            $script:failAt = 0
            $whole = (Get-ClosedState).backup
            $world.running.Clear()
            $started = Get-Outcome { Start-Instance }
            if (-not $after -and $started -notlike '*not everything is ready (garage did not become ready)*') { throw $started }
            $script:Path = $whole
            $warned = "$(Invoke-Restore 3>&1 6>&1)"
            foreach ($part in 'could not be backed up (Could not list the Garage bucket)', 'Not saved: every object', 'demo:restore does not take it', "The last whole data is in $whole") { if (-not $warned.Contains($part)) { throw "'$part' is not in: $warned" } }
            Assert-Equal "$(Test-Open) $(Test-Whole) $($world.objects) $([bool] (Get-ClosedState))" 'True True A False'
            Assert-Equal @(Get-ChildItem -LiteralPath (Join-Path $scratch 'backups') -Recurse -Filter 'database.dump').Count 1
        }
    }

    Test-Case 'without a PostgreSQL container the start and the restore name it and the rollback, which creates it' {
        Reset-World 17
        $null = Get-Outcome { Invoke-PostgresUpgrade }
        $number = $steps.IndexOf('create postgres') + 1
        Reset-World 17
        $script:failAt = $number
        $null = Get-Outcome { Invoke-PostgresUpgrade }
        $script:failAt = 0
        Assert-Fails { Start-Instance } "PostgreSQL has no container ($prefix-postgres)*Garage runs; the rest was not started*then task demo:postgres-rollback*"
        Assert-Fails { Restore $backupB } "PostgreSQL has no container ($prefix-postgres)*Nothing was changed*task demo:postgres-rollback -- -Instance verify -ConfirmUpgrade creates it*"
        # The record names the versions, so a line cut from the history is no reason to refuse.
        $script:doubt = 0
        Assert-Equal "$(Get-Outcome { Invoke-PostgresRollback })$(Test-Open) $(Test-Whole) $($world.major)" 'True True 17'
        $world.gone = $true
        Set-ClosedState 'restore' @{ backup = $backupB } -Changed
        Assert-Fails { Restore $backupB } '*has no container*closed-on-purpose*'
    }

    Test-Case 'demo:restart without a PostgreSQL container names the recovery, and stops nothing it could not start again' {
        $clause = $ast.Find({ param($node) $node -is [Management.Automation.Language.SwitchStatementAst] -and "$($node.Condition)" -ceq '$Action' }, $true).Clauses | Where-Object { "$($_.Item1)" -ceq "'restart'" }
        $restart = [scriptblock]::Create($clause.Item2.Extent.Text.Trim('{', '}'))
        # A stop on request needs no record.
        function Assert-Recorded([string] $Step) { if (-not (Test-Whole)) { throw "INVARIANT: half changed at '$Step'." } }
        Reset-World
        & $restart
        Assert-Equal "$($steps -clike 'stop *' | Measure-Object | ForEach-Object Count) $(Test-Open)" '8 True'
        $world.gone = $true
        Assert-Fails $restart '*inspect failed*'
        Assert-Equal (Test-Open) 'True'
        Set-ClosedState 'postgres-upgrade' @{ postgres_from = 'cluster-image:17' } -Changed
        Assert-Fails $restart "PostgreSQL has no container ($prefix-postgres)*then task demo:postgres-rollback*"
    }

    Test-Case 'the record is on the disk before anything stops or changes, or the operation does not begin' {
        Reset-World
        $flushed = ${function:sync}
        function sync { $global:LASTEXITCODE = 1 }
        Assert-Fails { Restore $backupB } '*could not be written to the disk*'
        Assert-Equal "$(Test-Open) $(Test-Whole) $([bool] (Get-ClosedState)) $(@($steps -clike 'stop *').Count)" 'True True False 0'
        # Later ones leave the record that is there, or one that says more.
        ${function:sync} = $flushed
        Set-ClosedState 'restore' @{ backup = $backupB }
        function sync { $global:LASTEXITCODE = 1 }
        Assert-Fails { Set-ClosedState 'restore' @{ backup = $backupB } -Changed } '*could not be written to the disk*'
        Assert-Equal (Get-ClosedState).changed 'True'
        if ($IsLinux) {
            $tool = Get-Command sync -CommandType Application | Select-Object -First 1
            function sync { & $tool @args; $script:toolExit = $LASTEXITCODE }
            Set-ClosedState 'restore' @{ backup = $backupB } -Changed
            Assert-Equal $toolExit 0
        }
    }

    Test-Case 'an application that does not start on a checked upgrade needs a start only, and the way back stays open' {
        Reset-World 17
        $healthy = ${function:Wait-Healthy}
        function Wait-Healthy([string[]] $Names) { if ('web' -cin $Names) { throw 'web did not become ready' }; & $healthy $Names }
        $script:said = ''
        try { Invoke-PostgresUpgrade 3>&1 6>&1 | ForEach-Object { $script:said += "$_ " } } catch { Assert-Equal $_ 'web did not become ready' }
        if ($said -notlike '*did not become ready. Next: task demo:start*starts it again. To return to PostgreSQL 17 instead*task demo:postgres-rollback*') { throw $said }
        Assert-Equal "$((Get-ClosedState).changed) $($history[-1].action)" 'False postgres-upgrade'
        ${function:Wait-Healthy} = $healthy
        $record = Get-Content -LiteralPath $closedFile -Raw
        Assert-Equal "$(Get-Outcome { Start-Instance })$(Test-Open) $($world.major) $([bool] (Get-ClosedState))" 'True 18 False'
        Set-Content -LiteralPath $closedFile -Value $record
        Assert-ClosedAllows 'postgres-rollback'
        Assert-Equal "$(Get-Outcome { Invoke-PostgresRollback })$(Test-Open) $($world.major) $([bool] (Get-ClosedState))" 'True 17 False'
    }

    Test-Case 'the removal of the record is flushed too, a flush that fails there is only said, and a start flushes a record of whole data first' {
        Reset-World
        Assert-Equal "$(Get-Outcome { Restore $backupB })$durable$(Test-Path -LiteralPath $closedFile)" 'False'
        Set-ClosedState 'restore' @{ backup = $backupB } -Proven
        $world.running.Clear()
        function sync { $global:LASTEXITCODE = 1 }
        Assert-Fails { Start-Instance } '*could not be written to the disk*Nothing was started.*'
        Assert-Equal $world.running.Count 0
        if (($said = Get-Outcome { Clear-ClosedState }) -notlike '*removal of*could not be written to the disk (sync ended with 1)*task demo:status*') { throw $said }
        Assert-Equal ([bool] (Get-ClosedState)) 'False'
    }

    Test-Case 'where a directory cannot be flushed, the record never says that the data is unchanged' {
        $canSyncDirectory = $false
        Reset-World
        Set-ClosedState 'restore' @{ backup = $backupB }
        Assert-Equal "$((Get-ClosedState).changed)$durable" 'True'
        foreach ($run in @(18, { Restore $backupB }), @(17, { Invoke-PostgresUpgrade })) {
            $open, $unchanged, $changed = (Test-EveryFailure $run[0] $run[1]) -split ' '
            if (-not [int] $open -or [int] $unchanged -or -not [int] $changed) { throw "$open $unchanged $changed" }
        }
    }

    Test-Case 'a restore whose recovery fails too reports its own error and keeps the record' {
        Reset-World
        $null = Get-Outcome { Restore $backupB }
        $number = $steps.IndexOf('pg_restore app') + 1
        Reset-World
        $script:failAt = $number
        $write = ${function:Write-PrivateJson}
        function Write-PrivateJson([string] $File, $Value) { if ($File -ceq $closedFile -and $steps.Count -ge $failAt) { throw 'No space left on device' }; & $write $File $Value }
        $script:Path = $backupB
        $warned = ''
        try { Invoke-Restore 3>&1 6>&1 | ForEach-Object { $warned += "$_ " }; throw 'It succeeded.' } catch { Assert-Equal $_ 'injected before pg_restore app' }
        if ($warned -notlike '*failed too (No space left on device)*Next: task demo:start*demo:restore*') { throw $warned }
        Assert-Equal "$((Get-ClosedState).changed) $($backups[(Get-ClosedState).backup].objects) $(Test-Open)" 'True A False'
    }

    Test-Case 'data proven unchanged needs a start only, also when a service is slow, and a failed rollback names the backup too' {
        Reset-World
        $null = Get-Outcome { Restore $backupB }
        $number = $steps.IndexOf('pg_restore app') + 1
        Reset-World
        $script:failAt = $number
        $healthy = ${function:Wait-Healthy}
        function Wait-Healthy { throw 'web did not become ready' }
        $said = Get-Outcome { Restore $backupB }
        Assert-Equal "$said $((Get-ClosedState).changed)" 'injected before pg_restore app False'
        if ((Get-ClosedRecovery (Get-ClosedState)) -notlike '*demo:start*starts it again*') { throw 'The recovery is more than a start.' }
        ${function:Wait-Healthy} = $healthy
        Assert-Equal "$(Get-Outcome { Start-Instance })$(Test-Open) $([bool] (Get-ClosedState))" 'True False'
        Reset-World 17
        $null = Get-Outcome { Invoke-PostgresUpgrade }
        $script:failAt = $steps.Count + 6
        $null = Get-Outcome { Invoke-PostgresRollback }
        if ((Get-ClosedRecovery (Get-ClosedState)) -notlike "*then task demo:postgres-rollback *; if that fails too, task demo:restore -- -Instance verify -Path `"$scratch*pre-postgres-upgrade*`" -ConfirmRestore, which returns all data to the time of the upgrade") { throw (Get-ClosedRecovery (Get-ClosedState)) }
    }

    Test-Case 'a rollback that failed never lets the backup of the upgrade stand in for the data written since' {
        # The settings name one PostgreSQL version and the other runs, which the step check takes for half-changed data.
        function Assert-Recorded([string] $Step) { if (-not (Test-Open) -and -not (Get-ClosedState)) { throw "INVARIANT: closed at '$Step' without a record." } }
        function Get-Data { "$($world.major) $($world.clusters[$world.major])$($world.keycloak)$($world.objects)" }
        Reset-World 17
        $null = Get-Outcome { Invoke-PostgresUpgrade }
        $world.clusters[18], $world.keycloak, $world.objects = 'C', 'C', 'C'
        $number = $steps.Count + 6
        foreach ($repeat in 1, 2) {
            $script:failAt = $number
            if (($said = Get-Outcome { Invoke-PostgresRollback }) -cne 'injected before remove postgres') { throw $said }
            $closed = Get-ClosedState
            Assert-Equal "$($closed.action) $($closed.changed) $([bool] $closed['backup']) $($backups[$closed.upgrade_backup].objects) $(Get-Data)" 'postgres-rollback True False A 18 CCC'
            $number = $steps.Count + 6
        }
        $script:failAt = 0
        $null = Get-Outcome { Start-Instance }
        $working, $record = ${function:Invoke-Backup}, ($closed | ConvertTo-Json)
        function Invoke-Backup { throw 'No space left on device' }
        Assert-Equal (Get-Outcome { Restore $closed.upgrade_backup }) 'No space left on device'
        Assert-Equal "$(Get-Data) $(Get-ClosedState | ConvertTo-Json)" "18 CCC $record"
        # With a backup it goes on; when it fails behind the database, the record names that backup and not the old one.
        ${function:Invoke-Backup} = $working
        $known = @($backups.Keys)
        function Test-Admin { throw 'migrations failed' }
        Assert-Equal (Get-Outcome { Restore $closed.upgrade_backup }) 'migrations failed'
        $kept = (Get-ClosedState).backup
        if ($kept -cin $known) { throw "The record names $kept." }
        Assert-Equal $backups[$kept].objects 'C'
    }

    Test-Case 'what would run a release on closed data, or repair it the wrong way, is refused with the recovery' {
        $all = 'up', 'deploy', 'rollback', 'network-migrate', 'postgres-upgrade', 'postgres-rollback', 'restore', 'start', 'restart', 'stop', 'backup', 'status', 'logs', 'smoke', 'remove-instance'
        function Get-Refused { @($all | Where-Object { $name = $_; try { Assert-ClosedAllows $name; $false } catch { if ("$_" -notlike "demo:$name is refused and nothing was changed: *Next: task demo:start -- -Instance verify*") { throw }; $true } }) -join ' ' }
        Reset-World
        Assert-Equal (Get-Refused) ''
        Set-ClosedState 'restore' @{ backup = '/backups/A' }
        Assert-Equal (Get-Refused) 'up deploy rollback network-migrate'
        Set-ClosedState 'restore' @{ backup = '/backups/A' } -Changed
        Assert-Equal (Get-Refused) 'up deploy rollback network-migrate postgres-upgrade postgres-rollback'
        Clear-ClosedState
        Set-ClosedState 'postgres-upgrade' @{ postgres_from = 'cluster-image:17' } -Changed
        Assert-Equal (Get-Refused) 'up deploy rollback network-migrate postgres-upgrade'
    }

    Test-Case 'demo:start opens unchanged data and keeps the record when it fails; the record is private and holds no secret' {
        Reset-World
        Set-ClosedState 'restore' @{ backup = '/backups/A' }
        $world.running.Clear()
        $script:failAt = 11
        Assert-Equal (Get-Outcome { Start-Instance }) 'injected before healthy'
        Assert-Equal "$((Get-ClosedState).changed)" 'False'
        $script:failAt = 0
        Assert-Equal "$(Get-Outcome { Start-Instance })$(Test-Open)$([bool] (Get-ClosedState))" 'TrueFalse'
        Set-ClosedState 'restore' @{ backup = '/backups/A' } -Changed
        Assert-Equal ((Get-ClosedState).Keys -join ',') 'action,at,changed,backup'
        if ((Get-Content -LiteralPath $closedFile -Raw).Contains($secret)) { throw 'The record holds a credential.' }
        Assert-Equal (Test-PrivateFile $closedFile) 'True'
        Assert-Equal (@(Get-ChildItem -LiteralPath $privateDir -Force | Sort-Object Name | ForEach-Object Name) -join ',') 'closed.json,settings.tfvars.json'
    }

    Test-Case 'the start for a repair ends with Caddy at rest, and does not depend on it' {
        Reset-World
        Set-ClosedState 'restore' @{ backup = $backupB } -Changed
        foreach ($broken in $false, $true) {
            $world.running.Clear(); $steps.Clear()
            $script:failAt = if ($broken) { 2 } else { 0 }
            $said = ''
            try { Start-Instance 3>&1 | ForEach-Object { $said += $_ } } catch { $said += $_ }
            Assert-Equal "$($steps[0..1] -join ',') $(@($world.running | Sort-Object) -join ' ')" 'stop postgres,start caddy garage pod postgres'
            if ($said -notlike "$(if ($broken) { 'Caddy did not start (injected before start caddy)*' })PostgreSQL and Garage run; the rest was not started*") { throw $said }
        }
        $script:failAt = 0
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
        foreach ($wiring in "'start' { Start-Instance }", "'restart' { if (-not (Test-PostgresGone)) { Invoke-Stop }; Start-Instance }", 'Assert-ActionEngine $Action; Assert-ClosedAllows $Action', 'Show-SlotState; Show-ClosedState') {
            if (-not $text.Contains($wiring)) { throw "'$wiring' is not in demo.ps1." }
        }
        if ($text.IndexOf('Assert-ClosedAllows $Action') -gt $text.IndexOf("'init' { Invoke-Init }")) { throw 'The check comes after the dispatch.' }
    }
} finally {
    $env:VIETSTAR_BACKUP_RECIPIENTS = $recipients
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
