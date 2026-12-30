# task demo:history -- -Repair: takes the lines that a cut write left out of the
# deployment history. Dot-sourced by demo.ps1 after demo/history.ps1.
#
# While such a line is in the file no release is chosen from the history
# (Get-RollbackEntry). A repair needs -ConfirmRepair, which takes the operation
# lock; without it the lines are shown and nothing is changed. No other action
# repairs.
#
# In this order, so that a stop at any point loses nothing:
#   1. the lines, byte for byte, go to a new owner-only file beside the history,
#      deployments.cut-<time>.jsonl, which no task deletes;
#   2. a temporary file gets every other byte of the history and, last, a
#      history-repair entry (where each line was, its length and SHA-256);
#   3. one rename puts it in place of the history. Before it the history is the
#      old one and the repair can be repeated; after it the repair is complete.
#
# The entry keeps the doubt that the line stood for: a release that has not
# stood since the last cut is still passed over (Test-OutcomeLost).

# The facts of an entry that a fragment still shows, each only in the exact form
# the scripts write it. Nothing else of the fragment is printed: what a damaged
# line holds is not known.
$fragmentRelease = '[a-z0-9][a-z0-9./_-]*:(?:sha-[0-9a-f]{7,40}|local-[a-z0-9.-]+)'
$fragmentFacts = [ordered] @{
    at = '\d{4}-\d{2}-\d{2}T[0-9:.]{8,16}Z'
    action = '[a-z-]{1,30}'
    release = $fragmentRelease
    image = "$fragmentRelease|[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}"
    status = '[a-z-]{1,30}'
    slot = 'blue|green'
    recovery = '[a-z-]{1,30}'
    failed = $fragmentRelease
}

function Format-HistoryCut($Cut, $Entries) {
    $before = if ($Cut.After) { "after entry $($Cut.After) ($(Get-HistoryText $Entries[$Cut.After - 1] 'action'))" } else { 'before every entry' }
    "Line $($Cut.Number) is not an entry: $($Cut.Length) bytes at offset $($Cut.Offset), $before."
    # One line can hold parts of several entries (an entry written after a cut without a line end, or lost blocks
    # between two): the facts of each part stay apart, so none is read as another entry's.
    $parts = @($Cut.Text -split '\x00+|(?=\{"at":")' | Where-Object { $_ })
    if (-not $parts.Count) { $parts = @('') }
    if ($parts.Count -gt 1) { "    it holds $($parts.Count) parts, perhaps of different entries:" }
    foreach ($part in $parts) {
        $facts = @(foreach ($name in $fragmentFacts.Keys) {
                $found = [regex]::Match($part, "(?<!\\)`"$name`":`"($($fragmentFacts[$name]))`"")
                if ($found.Success) { "$($name): $($found.Groups[1].Value)" }
            })
        "    $(if ($facts.Count) { "readable in it: $($facts -join '; '); the rest is not shown" } else { 'nothing in it is readable as a fact of an entry; it is not shown' })"
    }
}

# A new owner-only file with these bytes, on the disk when this returns.
function Write-HistoryFile([string] $File, [byte[]] $Bytes) {
    New-PrivateFile $File ''
    $stream = [IO.File]::Open($File, 'Open', 'Write', 'None')
    try { $stream.Write($Bytes, 0, $Bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
}

# One rename: a reader, or a start after a stop, finds the old file or the new one.
function Switch-HistoryFile([string] $File) { [IO.File]::Move($File, $historyFile, $true) }

function Repair-DemoHistory {
    $history = Read-DemoHistory
    $cuts, $bytes = $history.Cuts, $history.Bytes
    if (-not $cuts.Count) { Write-Host 'The history has no line that was cut: there is nothing to repair and nothing was changed.'; return }
    foreach ($cut in $cuts) { Format-HistoryCut $cut $history.Entries | ForEach-Object { Write-Host $_ } }
    $doubtful = @($history.Entries | Where-Object { $_['images'] -and (Test-EntryStood $_) -and (Test-OutcomeLost $history $_['release']) } | ForEach-Object { Get-HistoryText $_ 'release' } | Select-Object -Unique)
    $after = "What these lines recorded, possibly a failure, stays unknown$(if ($doubtful.Count) { ", so a rollback does not choose a release that has not stood since, unless -Image or -Force does: $($doubtful -join ', ')" })."
    if (-not ($Repair -and $ConfirmRepair)) {
        Write-Host "Nothing was changed. task demo:history -- -Repair -ConfirmRepair moves the $($cuts.Count) line(s) to a file of their own beside the history, keeps the $($history.Entries.Count) entries as they are and records the repair. $after"
        return
    }

    $now = [DateTime]::UtcNow
    $quarantine = "deployments.cut-$($now.ToString('yyyyMMddTHHmmssfffZ', [cultureinfo]::InvariantCulture)).jsonl"
    $kept, $removed, $next = [IO.MemoryStream]::new(), [IO.MemoryStream]::new(), 0
    $records = @(foreach ($cut in $cuts) {
            $kept.Write($bytes, $next, $cut.Offset - $next)
            $fragment = [byte[]]::new($cut.Length)
            [Array]::Copy($bytes, $cut.Offset, $fragment, 0, $cut.Length)
            $removed.Write($fragment, 0, $cut.Length)
            $next = $cut.Offset + $cut.Length
            $hash = [Security.Cryptography.SHA256]::HashData($fragment)
            [ordered] @{ line = $cut.Number; offset = $cut.Offset; bytes = $cut.Length; after = $cut.After; sha256 = [Convert]::ToHexString($hash).ToLowerInvariant() }
        })
    $kept.Write($bytes, $next, $bytes.Length - $next)
    $entry = [ordered] @{ at = $now.ToString('o'); action = 'history-repair'; removed = $cuts.Count; quarantine = $quarantine; cuts = $records }
    # The last entry may lack its line end; the repair's own entry starts on a line of its own.
    $lead = if ($next -lt $bytes.Length -and $bytes[-1] -ne 10) { "`n" }
    $kept.Write([Text.Encoding]::UTF8.GetBytes("$lead$($entry | ConvertTo-Json -Compress -Depth 5)`n"))

    $temp = "$historyFile.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        Write-HistoryFile (Join-Path $privateDir $quarantine) $removed.ToArray()
        Write-HistoryFile $temp $kept.ToArray()
        Switch-HistoryFile $temp
    } catch {
        Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue
        throw "The history was not repaired and is as it was: $_ Correct the cause, then repeat."
    }
    Write-Host "Moved $($cuts.Count) line(s), $($removed.Length) bytes, to $quarantine beside the history. The $($history.Entries.Count) entries are as they were, and the repair is recorded. $after"
}
