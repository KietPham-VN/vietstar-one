# What task demo:history prints. Dot-sourced by demo.ps1.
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
    '{0}  {1,-17} {2}  revision {3}' -f (Get-HistoryText $Entry 'at'), (Get-HistoryText $Entry 'action'), $reference, (Get-HistoryText $Entry 'revision')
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
