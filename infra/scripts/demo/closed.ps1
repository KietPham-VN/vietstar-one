# The record that an operation closed the application on purpose (closed.json in the instance's private directory):
# restore, postgres-upgrade and postgres-rollback stop it while they change the data, and leave it stopped when they
# fail or are cut off. The operation lock ends with its process, so without the record a later start, the one after a
# reboot above all, would serve half-changed data. Dot-sourced by demo.ps1 and demo-autostart.ps1; reads $Instance and
# $privateDir.
#
# It is written before the first stop (changed: false), again before the first change to the data (changed: true), and
# removed when the operation succeeded or the previous service runs again on data that was proven or never changed.
# It holds the action, the time, the backup to return to and PostgreSQL image references, and no secret.

$closedFile = Join-Path $privateDir 'closed.json'

# Nothing when the instance is not closed. A record that cannot be read counts as closed, with changed data.
function Get-ClosedState {
    if (-not (Test-Path -LiteralPath $closedFile)) { return }
    try {
        $closed = Get-Content -LiteralPath $closedFile -Raw | ConvertFrom-Json -AsHashtable
        if (-not $closed.action -or -not $closed.at -or $closed.changed -isnot [bool]) { throw 'incomplete' }
        $closed
    } catch { @{ action = 'unknown'; at = 'an unknown time'; changed = $true } }
}

# Changed data stays recorded as that until it is repaired: a later attempt that has not changed anything yet writes
# nothing over it, and one that has keeps the backup of the first, the last one of whole data.
function Set-ClosedState([string] $Name, [hashtable] $Facts, [switch] $Changed) {
    $earlier = Get-ClosedState
    $broken = $earlier -and $earlier.changed
    if ($broken -and -not $Changed) { return }
    $entry = [ordered] @{ action = $Name; at = [DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm "UTC"', [cultureinfo]::InvariantCulture); changed = [bool] $Changed }
    foreach ($key in $Facts.Keys) { $entry[$key] = $Facts[$key] }
    if ($broken -and $earlier['backup']) { $entry['backup'] = $earlier['backup'] }
    Write-PrivateJson $closedFile $entry
    # On the disk before the data changes, or a power loss could keep the change and lose the record.
    $stream = [IO.File]::Open($closedFile, 'Open', 'ReadWrite')
    try { $stream.Flush($true) } finally { $stream.Dispose() }
}

function Clear-ClosedState { if (Test-Path -LiteralPath $closedFile) { Remove-Item -LiteralPath $closedFile -Force } }

function Get-ClosedReason($Closed) {
    "the application was closed on purpose by $($Closed.action) ($($Closed.at)), which has not finished$(if ($Closed.changed) { ': its data may be half changed' } else { '; its data was not changed' })."
}

# The commands that end it. A backup and a rollback need PostgreSQL and Garage, which are down after a reboot.
function Get-ClosedRecovery($Closed) {
    $start = "task demo:start -- -Instance $Instance"
    if (-not $Closed.changed) { return "$start starts it again." }
    $repair = if ($Closed.action -in 'postgres-upgrade', 'postgres-rollback') { "task demo:postgres-rollback -- -Instance $Instance -ConfirmUpgrade" }
    else { "task demo:restore -- -Instance $Instance -Path `"$($Closed['backup'] ?? '<backup>')`" -ConfirmRestore" }
    "$start (it starts PostgreSQL and Garage only), then $repair"
}

# Refuses what would run a release on half-changed data, or repair it in a way that does not fit.
function Assert-ClosedAllows([string] $Name) {
    $closed = Get-ClosedState
    if (-not $closed) { return }
    $refused = switch ($Name) {
        { $_ -in 'up', 'deploy', 'rollback' } { $true }
        'postgres-upgrade' { $closed.changed }
        'postgres-rollback' { $closed.changed -and $closed.action -notin 'postgres-upgrade', 'postgres-rollback' }
    }
    if ($refused) { throw "demo:$Name is refused and nothing was changed: $(Get-ClosedReason $closed) Next: $(Get-ClosedRecovery $closed)" }
}

function Show-ClosedState {
    $closed = Get-ClosedState
    if ($closed) { Write-Warning "Closed: $(Get-ClosedReason $closed) Next: $(Get-ClosedRecovery $closed)" }
}

# demo:start and demo:restart. With half-changed data only what a repair needs is started, and the action fails.
function Start-Instance {
    $closed = Get-ClosedState
    if (-not $closed -or -not $closed.changed) { Invoke-Start; Clear-ClosedState; return }
    $containers = Get-InstanceContainers @(Get-ApplicationServices)
    foreach ($name in $containers.Values) { Invoke-Docker start $name | Out-Null }
    $data = 'PostgreSQL and Garage run'
    try { Wait-Healthy @($containers.Values); Initialize-Garage (Get-State) $containers.garage } catch { $data = "PostgreSQL and Garage were started, but are not ready ($_)" }
    throw "$data; the rest was not started: $(Get-ClosedReason $closed) Next: $(Get-ClosedRecovery $closed)"
}
