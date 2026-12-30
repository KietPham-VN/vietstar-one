# The deployment history (deployments.jsonl): what task demo:history prints of it, and how it is written and
# read. Dot-sourced by demo.ps1; demo/history-repair.ps1 takes out the lines that a cut write left.
#
# Each entry of deployments.jsonl starts with the line the action always
# printed: time (UTC), action, release (the image of an entry from before
# releases) and revision. Indented lines follow for the facts the entry
# carries, and only for those: an entry from before a fact was recorded gets
# no status, slot or outcome made up for it.
#
#   status, slot, recovery, live slot, standby   how the change ended
#   operator override                            the standing of a standby -Force returned to
#   report, backup                               where the details are
#   failed release                               what an automatic rollback left
#   network, outage (s), cut off                 what demo:network-migrate left, how long the instance was down, and which
#                                                containers of another stack were on the network when it was replaced
#   lines taken out, kept in                     what a repair moved, and to which file
#
# Only these fields are printed, and only when they are plain text: the file
# is owner-only, but a terminal is not, so nothing else an entry holds
# (image sets, a field added later) reaches it. The backup is printed by name
# without its directory, as the report does.

# The fields of the indented lines, in order: label and key, one array per line.
$historyDetails = @(
    , @(@('status', 'status'), @('slot', 'slot'), @('recovery', 'recovery'), @('live slot', 'live'), @('standby', 'standby'), @('operator override', 'override'))
    , @(@('report', 'report'), @('backup', 'backup'))
    , @(, @('failed release', 'failed'))
    , @(@('network', 'network'), @('outage (s)', 'outage_seconds'), @('cut off', 'cut_off'))
    , @(@('lines taken out', 'removed'), @('kept in', 'quarantine'))
)

# A field as text, without control characters; nothing when the entry has no
# such field or holds something other than one value there.
function Get-HistoryText($Entry, [string] $Key) {
    $value = $Entry[$Key]
    if ($value -is [DateTime]) { return $value.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ', [cultureinfo]::InvariantCulture) }
    if ($value -isnot [string] -and $value -isnot [ValueType]) { return }
    $text = "$value" -replace '\p{Cc}', ''
    if ($Key -eq 'backup') { return ($text -split '[\\/]')[-1] }
    $text
}

# The lines of one entry.
function Format-DemoHistoryEntry($Entry) {
    $reference = (Get-HistoryText $Entry 'release') ?? (Get-HistoryText $Entry 'image')
    if ($Entry['action'] -ceq 'history-repair') { "$(Get-HistoryText $Entry 'at')  history-repair" }
    else { '{0}  {1,-17} {2}  revision {3}' -f (Get-HistoryText $Entry 'at'), (Get-HistoryText $Entry 'action'), $reference, (Get-HistoryText $Entry 'revision') }
    foreach ($line in $historyDetails) {
        $facts = @(foreach ($field in $line) {
                $text = Get-HistoryText $Entry $field[1]
                if ($text) { "$($field[0]): $text" }
            })
        if ($facts.Count) { "    $($facts -join '; ')" }
    }
}

function Show-DemoHistory {
    $entries = @(Get-DemoHistory)
    if (-not $entries.Count) { Write-Host 'No deployments or rollbacks are recorded for this instance.'; return }
    foreach ($entry in $entries) { Format-DemoHistoryEntry $entry | ForEach-Object { Write-Host $_ } }
}

# --- The file ----------------------------------------------------------------------------

function Add-DemoHistory([string] $Reference, [string] $Kind, [string] $Backup, [hashtable] $Extra = @{}) {
    $id = Invoke-Docker image inspect --format '{{.Id}}' $Reference
    $revision = Invoke-Docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' $Reference
    $entry = [ordered] @{ at = [DateTime]::UtcNow.ToString('o'); action = $Kind; image = $Reference; imageId = $id; revision = $revision; backup = $Backup }
    foreach ($key in $Extra.Keys) { $entry[$key] = $Extra[$key] }
    if (-not (Test-Path -LiteralPath $historyFile)) { [IO.File]::WriteAllText($historyFile, ''); Protect-PrivateFile $historyFile }
    # On a line of its own, also after a write that was cut before its line end.
    Add-Content -LiteralPath $historyFile -Value "$(if ("$(Get-Content -LiteralPath $historyFile -Raw)" -match '[^\n]\z') { "`n" })$($entry | ConvertTo-Json -Compress)" -Encoding utf8NoBOM
}

# The history, read once:
#   Entries   the entries, oldest first
#   Cuts      the lines that are not entries (a write that was cut): Number, Offset and Length in bytes, Text, and
#             After, the number of entries before the line
#   Doubt     how many entries come before the last line that was cut, whether it is still there or a repair took it
#             out (its history-repair entry says where it was); $null when no line is known to have been cut
#   Bytes     the file
# What a cut line recorded is lost, so it may have been the failure of a release whose last entry comes before it
# (Test-OutcomeLost). Entries are only ever added; where damage took some out, a repair's position counts at most the
# entries that still come before it, and the last known cut decides.
function Read-DemoHistory {
    $entries, $cuts = [Collections.Generic.List[object]]::new(), [Collections.Generic.List[object]]::new()
    $bytes, $doubt = [byte[]] @(), $null
    if (Test-Path -LiteralPath $historyFile) {
        # Shared, so that reading never makes a deploy fail to write its entry.
        $stream = [IO.File]::Open($historyFile, 'Open', 'Read', 'ReadWrite, Delete')
        try { $copy = [IO.MemoryStream]::new(); $stream.CopyTo($copy); $bytes = $copy.ToArray() } finally { $stream.Dispose() }
    }
    $number = 0
    for ($start = 0; $start -lt $bytes.Length; $start = $end) {
        $feed = [Array]::IndexOf($bytes, [byte] 10, $start)
        $end = if ($feed -lt 0) { $bytes.Length } else { $feed + 1 }
        $number++
        $text = [Text.Encoding]::UTF8.GetString($bytes, $start, $end - $start).TrimStart([char] 0xFEFF).Trim()
        if (-not $text) { continue }
        # The JSON reader accepts zeros (a disk block that was lost) inside a value, where they can hide a failure or
        # join two entries. No entry is written with one, so such a line is not an entry either.
        $entry = try { if (-not $text.Contains([char] 0)) { $text | ConvertFrom-Json -AsHashtable -NoEnumerate } } catch { $null }
        if ($entry -is [Collections.IDictionary]) {
            # Never beyond the repair itself: entries before it can have been lost since it was written.
            if ($entry['action'] -ceq 'history-repair') { $doubt = [Math]::Max([int] $doubt, [Math]::Min($entries.Count, [int] ($entry['cuts']?[-1]?['after'] ?? $entries.Count))) }
            $entries.Add($entry)
        } else {
            $doubt = $entries.Count
            $cuts.Add([pscustomobject] @{ Number = $number; Offset = $start; Length = $end - $start; Text = $text; After = $entries.Count })
        }
    }
    if ($cuts.Count -and -not (Get-Variable -Name historyWarned -Scope Script -ErrorAction Ignore)) {
        $script:historyWarned = $true
        Write-Warning "A line of $historyFile is not an entry (a write that was cut) and is skipped. task demo:history -- -Repair shows it and what a repair would do."
    }
    [pscustomobject] @{ Entries = $entries.ToArray(); Cuts = $cuts.ToArray(); Doubt = $doubt; Bytes = $bytes }
}

# Emits the entries one by one (oldest first); wrap calls in @() for an array.
function Get-DemoHistory { (Read-DemoHistory).Entries }

# An entry of a change that stands: neither failed nor interrupted. One from before the status was recorded counts.
function Test-EntryStood($Entry) { $Entry['status'] -cnotin 'failed', 'interrupted' }

# Whether the last word on a release is lost: a line of the history was cut, and no entry after it says that the
# release stood. With $Slot, only entries about that slot count, as in Get-SlotStanding.
function Test-OutcomeLost($History, [string] $Release, [string] $Slot) {
    if ($null -eq $History.Doubt) { return $false }
    $since = @($History.Entries | Select-Object -Skip $History.Doubt)
    -not @($since | Where-Object { $_['release'] -ceq $Release -and (Test-EntryStood $_) -and (-not $Slot -or -not $_['slot'] -or $_['slot'] -ceq $Slot) }).Count
}
