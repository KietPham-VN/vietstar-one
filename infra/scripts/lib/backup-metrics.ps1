# Records when a backup last succeeded and last failed, as metrics the
# monitoring stack collects (docs/infrastructure/monitoring.md). Dot-source it
# after private-files.ps1. It holds two times, no name and no path.

function Write-BackupMetric([string] $Directory, [switch] $Succeeded, [DateTimeOffset] $At = [DateTimeOffset]::UtcNow) {
    New-PrivateDirectory $Directory -AllowExisting
    $file = Join-Path $Directory 'backup.prom'
    $times = [ordered] @{ success = $null; failure = $null }
    if (Test-Path -LiteralPath $file) {
        foreach ($line in Get-Content -LiteralPath $file) {
            if ($line -match '^vietstar_backup_last_(success|failure)_timestamp_seconds (\d+)$') { $times[$Matches[1]] = $Matches[2] }
        }
    }
    $times[$(if ($Succeeded) { 'success' } else { 'failure' })] = $At.ToUnixTimeSeconds()
    $lines = foreach ($name in $times.Keys) {
        if ($null -ne $times[$name]) {
            "# TYPE vietstar_backup_last_${name}_timestamp_seconds gauge"
            "vietstar_backup_last_${name}_timestamp_seconds $($times[$name])"
        }
    }
    Write-MetricFile $file $lines
}

# For the backup itself: a result that cannot be recorded must neither fail a
# good backup nor hide why a bad one failed. BackupMissing notices the gap.
function Save-BackupResult([string] $Directory, [switch] $Succeeded) {
    try { Write-BackupMetric $Directory -Succeeded:$Succeeded }
    catch { Write-Warning "The monitoring stack was not told about this backup: $($_.Exception.Message)" }
}

# Replaces the file at once, so the collector never reads half of it, and lets
# the collector's own user read it (the directory above stays owner-only).
function Write-MetricFile([string] $File, [string[]] $Lines) {
    $temp = "$File.$([Guid]::NewGuid().ToString('N')).tmp"
    New-PrivateFile $temp (($Lines -join "`n") + "`n")
    if (-not $IsWindows) {
        [IO.File]::SetUnixFileMode($temp, [IO.UnixFileMode] 'UserRead, UserWrite, GroupRead, OtherRead')
        [IO.File]::SetUnixFileMode((Split-Path -Parent $File), [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute, GroupRead, GroupExecute, OtherRead, OtherExecute')
    }
    # Move-Item -Force would delete the old file first, and the collector could find none.
    [IO.File]::Move($temp, $File, $true)
}
