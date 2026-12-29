#Requires -Version 7.4
# Tests how the deployment history is read and repaired (infra/scripts/demo/history.ps1, demo/history-repair.ps1),
# on real files: a line that a cut write left is found with its position; without -ConfirmRepair nothing changes;
# a repair keeps every entry byte for byte, moves the lines to an owner-only file and records where they were; a
# process killed before or just after the replacement leaves the old history or the new one, and no fragment is
# lost; repeating adds nothing; and no value of a damaged line is printed. demo-containment.tests.ps1 covers what
# a rollback chooses afterwards, demo-operations.tests.ps1 the operation lock. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
. (Join-Path $PSScriptRoot '../demo/history.ps1')
. (Join-Path $PSScriptRoot '../demo/history-repair.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo history $([Guid]::NewGuid().ToString('N'))"
$releaseA, $releaseB, $releaseC = 'a', 'b', 'c' | ForEach-Object { "ghcr.io/acme/vietstar-one:sha-$($_ * 40)" }
function New-Line([string] $Release) {
    $images = [ordered] @{ backend = "$Release-backend"; web = "$Release-web"; keycloak = 'kc' }
    [ordered] @{ at = '2026-12-20T03:04:05.1234567Z'; action = 'deploy'; image = 'image'; backup = 'đường/dẫn.age'; release = $Release; slot = 'blue'; status = 'succeeded'; images = $images } | ConvertTo-Json -Compress
}
$a, $b, $c = (New-Line $releaseA), (New-Line $releaseB), (New-Line $releaseC)
$cut = "{`"at`":`"2026-12-21T00:00:00.0000000Z`",`"action`":`"deploy`",`"release`":`"$releaseB`",`"stat"
$utf8 = [Text.UTF8Encoding]::new($false)

# A history with these bytes in a directory of its own.
function Set-History([byte[]] $Bytes) {
    $script:privateDir = Join-Path $scratch ([Guid]::NewGuid().ToString('N'))
    $script:historyFile = Join-Path $script:privateDir 'deployments.jsonl'
    New-PrivateDirectory $script:privateDir
    [IO.File]::WriteAllBytes($script:historyFile, $Bytes)
    Protect-PrivateFile $script:historyFile
}
function Get-Snapshot { @(Get-ChildItem -LiteralPath $privateDir -Force | Sort-Object Name | ForEach-Object { "$($_.Name) $($_.LastWriteTimeUtc.Ticks) $((Get-FileHash -LiteralPath $_.FullName).Hash)" }) -join '|' }
function Get-Quarantines { @(Get-ChildItem -LiteralPath $privateDir -Force -Filter 'deployments.cut-*.jsonl' | Sort-Object Name) }
function Invoke-Repair([switch] $Show, [switch] $Alone) {
    $Repair, $ConfirmRepair = (-not $Alone), (-not $Show)
    @(Repair-DemoHistory 3> $null 6>&1 | ForEach-Object { "$_" }) -join "`n"
}
# Puts the lines of a repair back where its entry says they were, and checks each against its hash.
function Get-Restored([byte[]] $History, [byte[]] $Fragments, $Entry) {
    $all, $kept, $taken = [IO.MemoryStream]::new(), 0, 0
    foreach ($line in $Entry['cuts']) {
        $gap = $line['offset'] - $all.Length
        $all.Write($History, $kept, $gap); $kept += $gap
        $fragment = [byte[]] $Fragments[$taken..($taken + $line['bytes'] - 1)]
        Assert-Equal ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($fragment))) $line['sha256'].ToUpperInvariant()
        $all.Write($fragment, 0, $fragment.Length); $taken += $fragment.Length
    }
    Assert-Equal $taken $Fragments.Length
    $own = $utf8.GetByteCount(($utf8.GetString($History).TrimEnd("`n") -split "`n")[-1]) + 1
    $all.Write($History, $kept, $History.Length - $own - $kept)
    [Convert]::ToHexString($all.ToArray())
}

# Lines that are not entries, at every place and of every kind; the reference is kept in memory, outside the file.
$damaged = [ordered] @{
    'in the middle' = $utf8.GetBytes("$a`n$cut`n$b`n$c`n")
    'first' = $utf8.GetBytes("$cut`n$a`n")
    'last, without its line end' = $utf8.GetBytes("$a`n$b`n$cut")
    'two, and an entry without its line end' = $utf8.GetBytes("$a`n$cut`n$b`n{`n$c")
    'nothing else' = $utf8.GetBytes($cut)
    'inside a character' = [byte[]] ($utf8.GetBytes("$a`n{`"backup`":`"") + [byte[]] @(0xC4, 10) + $utf8.GetBytes("$b`n"))
    'zeros of a lost block' = [byte[]] ($utf8.GetBytes("$a`n") + [byte[]]::new(64) + [byte[]] @(10) + $utf8.GetBytes("$b`n"))
    'zeros inside a value' = $utf8.GetBytes("$a`n$($b.Replace('succeeded', "fa$("$([char] 0)" * 8)ed"))`n$c`n")
    'zeros between the parts of two entries' = $utf8.GetBytes("$a`n$($b.Substring(0, $b.IndexOf('"slot"')))$("$([char] 0)" * 8)$($c.Substring($c.IndexOf('"slot"')))`n$c`n")
    'Windows line ends and blank lines' = $utf8.GetBytes("$a`r`n`r`n$cut`r`n$b`r`n")
    'JSON that is not an entry' = $utf8.GetBytes("$a`nnull`n[]`n`"text`"`n12`n[$b]`n$b`n")
}
$cutsIn = @{ 'two, and an entry without its line end' = 2; 'JSON that is not an entry' = 5 }

try {
    New-PrivateDirectory $scratch

    Test-Case 'every part of an entry that a cut can leave is read as a cut line, and the whole entry as an entry' {
        $line = $utf8.GetBytes($a)
        Set-History ([byte[]] @())
        for ($length = 1; $length -lt $line.Length; $length++) {
            [IO.File]::WriteAllBytes($historyFile, $line[0..($length - 1)])
            $read = Read-DemoHistory 3> $null
            Assert-Equal "$length $($read.Entries.Count) $($read.Cuts.Count) $($read.Doubt)" "$length 0 1 0"
        }
        [IO.File]::WriteAllBytes($historyFile, $line)
        $read = Read-DemoHistory
        Assert-Equal "$($read.Entries.Count) $($read.Cuts.Count) [$($read.Doubt)]" '1 0 []'
        # A byte order mark, which an editor may have added, is not a cut.
        [IO.File]::WriteAllText($historyFile, "$a`n", [Text.UTF8Encoding]::new($true))
        Assert-Equal "$((Read-DemoHistory).Entries.Count) $((Read-DemoHistory).Cuts.Count)" '1 0'
    }

    Test-Case 'without the confirmation the lines are shown with their positions and no byte changes' {
        $bytes = $damaged['two, and an entry without its line end']
        Set-History $bytes
        $before = Get-Snapshot
        foreach ($said in (Invoke-Repair -Show), (Invoke-Repair -Alone)) {
            Assert-Equal (Get-Snapshot) $before
            $second = $utf8.GetByteCount("$a`n$cut`n$b`n")
            foreach ($expected in "Line 2 is not an entry: $($utf8.GetByteCount($cut) + 1) bytes at offset $($utf8.GetByteCount("$a`n")), after entry 1 (deploy).",
                "    readable in it: at: 2026-12-21T00:00:00.0000000Z; action: deploy; release: $releaseB; the rest is not shown",
                "Line 4 is not an entry: 2 bytes at offset $second, after entry 2 (deploy).",
                'Nothing was changed. task demo:history -- -Repair -ConfirmRepair moves the 2 line(s)', "keeps the 3 entries as they are", "does not choose a release that has not stood since, unless -Image or -Force does: $releaseA, $releaseB.") {
                if (-not $said.Contains($expected)) { throw "'$expected' is not in: $said" }
            }
        }
    }

    Test-Case 'a repair keeps every entry byte for byte and in order, moves the lines to an owner-only file and adds one entry' {
        foreach ($case in $damaged.Keys) {
            $reference = $damaged[$case]
            Set-History $reference
            $entries = @((Read-DemoHistory 3> $null).Entries | ForEach-Object { $_['release'] }) -join ','
            $null = Invoke-Repair
            $read = Read-DemoHistory
            $entry = $read.Entries[-1]
            Assert-Equal "$case $(@($read.Entries | Select-Object -SkipLast 1 | ForEach-Object { $_['release'] }) -join ',')" "$case $entries"
            Assert-Equal "$case $($read.Cuts.Count) $($entry['action']) $($entry['removed']) $($entry['cuts'].Count)" "$case 0 history-repair $($cutsIn[$case] ?? 1) $($cutsIn[$case] ?? 1)"
            $files = @(Get-Quarantines)
            Assert-Equal "$case $($files.Count) $($files[0].Name) $(Test-PrivateFile $files[0].FullName) $(Test-PrivateFile $historyFile)" "$case 1 $($entry['quarantine']) True True"
            Assert-Equal @(Get-ChildItem -LiteralPath $privateDir -Force).Count 2
            $lead = if ($case -eq 'two, and an entry without its line end') { [byte[]] @(10) } else { [byte[]] @() }
            Assert-Equal "$case $(Get-Restored $read.Bytes ([IO.File]::ReadAllBytes($files[0].FullName)) $entry)" "$case $([Convert]::ToHexString([byte[]] ($reference + $lead)))"
        }
    }

    Test-Case 'the parts of several entries on one line are shown apart, so that no fact is read as another entry''s' {
        $failed = $b.Replace('succeeded', 'failed')
        foreach ($joined in "$($a.Substring(0, $a.IndexOf(',"slot"')))$failed", "$($a.Substring(0, $a.IndexOf(',"slot"')))$("$([char] 0)" * 8)$failed") {
            Set-History $utf8.GetBytes("$joined`n$c`n")
            $shown = @((Invoke-Repair -Show) -split "`n" | Where-Object { $_ -match '^    ' })
            Assert-Equal ($shown -join '|') (@('    it holds 2 parts, perhaps of different entries:',
                    "    readable in it: at: 2026-12-20T03:04:05.1234567Z; action: deploy; release: $releaseA; the rest is not shown",
                    "    readable in it: at: 2026-12-20T03:04:05.1234567Z; action: deploy; release: $releaseB; status: failed; slot: blue; the rest is not shown") -join '|')
        }
        # The start of the second entry is lost as well.
        Set-History $utf8.GetBytes("$($a.Substring(0, $a.IndexOf(',"slot"')))$("$([char] 0)" * 8)$($failed.Substring($failed.IndexOf('"status"')))`n$c`n")
        Assert-Equal (@((Invoke-Repair -Show) -split "`n" | Where-Object { $_ -match '^    readable' })[1]) '    readable in it: status: failed; the rest is not shown'
    }

    Test-Case 'the history is replaced by one rename: whoever has the old file open still reads all of it' {
        # Windows does not replace a file that is open; there the repair stops with the history as it was.
        if ($IsWindows) { Write-Host '  skip  needs a file system that replaces an open file'; return }
        $reference = $damaged['in the middle']
        Set-History $reference
        $open = [IO.File]::Open($historyFile, 'Open', 'Read', 'ReadWrite, Delete')
        try {
            $null = Invoke-Repair
            $copy = [IO.MemoryStream]::new(); $open.CopyTo($copy)
            Assert-Equal ([Convert]::ToHexString($copy.ToArray())) ([Convert]::ToHexString($reference))
        } finally { $open.Dispose() }
        Assert-Equal (Read-DemoHistory).Cuts.Count 0
    }

    Test-Case 'a second repair, and one of a history without a cut line, write nothing' {
        Set-History $damaged['in the middle']
        $null = Invoke-Repair
        $before = Get-Snapshot
        foreach ($show in $false, $true) { Assert-Equal (Invoke-Repair -Show:$show) 'The history has no line that was cut: there is nothing to repair and nothing was changed.' }
        Assert-Equal (Get-Snapshot) $before
        foreach ($bytes in $utf8.GetBytes("$a`n$b`n"), [byte[]] @()) {
            Set-History $bytes
            $before = Get-Snapshot
            $null = Invoke-Repair
            Assert-Equal (Get-Snapshot) $before
        }
        Remove-Item -LiteralPath $historyFile
        $null = Invoke-Repair
        Assert-Equal @(Get-ChildItem -LiteralPath $privateDir -Force).Count 0
    }

    Test-Case 'a line that is cut after a repair is repaired on its own, and the entries that follow stay readable' {
        function Invoke-Docker { 'sha256:test' }
        Set-History $damaged['in the middle']
        $null = Invoke-Repair
        Add-DemoHistory 'image' 'deploy' $null @{ release = $releaseA; status = 'succeeded' }
        Assert-Equal (Read-DemoHistory).Doubt 1
        [IO.File]::AppendAllText($historyFile, $cut)
        Add-DemoHistory 'image' 'deploy' $null @{ release = $releaseB; status = 'succeeded' }
        $null = Invoke-Repair
        $read = Read-DemoHistory
        Assert-Equal "$(@($read.Entries | ForEach-Object { $_['action'] }) -join ',') $($read.Cuts.Count) $($read.Doubt) $((Get-Quarantines).Count)" 'deploy,deploy,deploy,history-repair,deploy,deploy,history-repair 0 5 2'
    }

    # A process of its own that kills itself at one step of the repair, as a power loss would: no finally block runs.
    $child = Join-Path $scratch 'killed.ps1'
    [IO.File]::WriteAllText($child, @'
param([string] $Demo, [string] $File, [string] $Point)
$ErrorActionPreference = 'Stop'
. (Join-Path $Demo '../lib/private-files.ps1')
. (Join-Path $Demo 'history.ps1')
. (Join-Path $Demo 'history-repair.ps1')
$historyFile, $privateDir, $Repair, $ConfirmRepair = $File, (Split-Path -Parent $File), $true, $true
function Stop-Here { [Diagnostics.Process]::GetCurrentProcess().Kill(); Start-Sleep -Seconds 60 }
$write, $switch = (Get-Item function:Write-HistoryFile).ScriptBlock, (Get-Item function:Switch-HistoryFile).ScriptBlock
function Write-HistoryFile([string] $File, [byte[]] $Bytes) {
    if ($Point -eq 'half the new history' -and $File -like '*.tmp') { & $write $File $Bytes[0..($Bytes.Length / 2)]; Stop-Here }
    & $write $File $Bytes
    if ($Point -eq 'the lines moved' -and $File -like '*deployments.cut-*') { Stop-Here }
}
function Switch-HistoryFile([string] $File) {
    if ($Point -eq 'before the replacement') { Stop-Here }
    & $switch $File
    if ($Point -eq 'just after the replacement') { Stop-Here }
}
Repair-DemoHistory
'the repair was not stopped'
'@)
    function Invoke-Killed([string] $Point) {
        $said = & pwsh -NoProfile -NonInteractive -File $child (Join-Path $PSScriptRoot '../demo') $historyFile $Point 2>&1 | Out-String
        if ($LASTEXITCODE -notin 137, -1) { throw "$($Point): the process was not killed: $said" }
    }

    Test-Case 'the doubt follows the last cut that is known, also after damage took out entries before an older repair' {
        $repair = '{"at":"2026-12-22T00:00:00.0000000Z","action":"history-repair","removed":1,"cuts":[{"after":5}]}'
        # The five entries before the repair are one cut line now, and another line was cut after it: only what comes
        # before that last cut is in doubt, before the next repair and after it.
        Set-History $utf8.GetBytes("$cut`n$repair`n$cut`n$a`n")
        foreach ($repaired in $false, $true) {
            if ($repaired) { $null = Invoke-Repair }
            $history = Read-DemoHistory
            Assert-Equal "$($history.Doubt) $(Test-OutcomeLost $history $releaseA) $(Test-OutcomeLost $history $releaseB)" '1 False True'
        }
        # A line damaged before an older cut does not lift the doubt of that cut.
        Set-History $utf8.GetBytes("$cut`n$a`n$b`n$($repair.Replace('5', '2'))`n$c`n")
        foreach ($repaired in $false, $true) {
            if ($repaired) { $null = Invoke-Repair }
            $history = Read-DemoHistory
            Assert-Equal "$($history.Doubt) $(Test-OutcomeLost $history $releaseA) $(Test-OutcomeLost $history $releaseC)" '2 True False'
        }
    }

    Test-Case 'a line of nothing but zeros is shown as one in which nothing is readable' {
        Set-History ([byte[]] ($utf8.GetBytes("$a`n") + [byte[]]::new(64) + [byte[]] @(10)))
        $shown = Invoke-Repair -Show
        Assert-Equal ($shown -like '*Line 2 is not an entry: 65 bytes*nothing in it is readable*') $true
    }

    Test-Case 'a repair that is killed before the replacement leaves the history as it was, and is completed by repeating it' {
        $reference = $damaged['two, and an entry without its line end']
        foreach ($point in 'the lines moved', 'half the new history', 'before the replacement') {
            Set-History $reference
            Invoke-Killed $point
            Assert-Equal "$point $([Convert]::ToHexString([IO.File]::ReadAllBytes($historyFile)))" "$point $([Convert]::ToHexString($reference))"
            foreach ($file in Get-ChildItem -LiteralPath $privateDir -Force) { Assert-Equal "$($file.Name) $(Test-PrivateFile $file.FullName)" "$($file.Name) True" }
            $first = @(Get-Quarantines)
            Assert-Equal "$point $($first.Count) $([IO.File]::ReadAllText($first[0].FullName) -ceq "$cut`n{`n")" "$point 1 True"
            $null = Invoke-Repair
            $read = Read-DemoHistory
            $file = Join-Path $privateDir $read.Entries[-1]['quarantine']
            Assert-Equal "$point $($read.Cuts.Count) $(@($read.Entries | Where-Object { $_['action'] -ceq 'history-repair' }).Count) $((Get-Quarantines).Count)" "$point 0 1 2"
            Assert-Equal (Get-Restored $read.Bytes ([IO.File]::ReadAllBytes($file)) $read.Entries[-1]) ([Convert]::ToHexString([byte[]] ($reference + [byte] 10)))
        }
    }

    Test-Case 'a repair that is killed just after the replacement is complete, and repeating it adds nothing' {
        $reference = $damaged['two, and an entry without its line end']
        Set-History $reference
        Invoke-Killed 'just after the replacement'
        $read = Read-DemoHistory
        Assert-Equal "$($read.Cuts.Count) $($read.Doubt) $(@($read.Entries | Where-Object { $_['action'] -ceq 'history-repair' }).Count)" '0 2 1'
        $file = Join-Path $privateDir $read.Entries[-1]['quarantine']
        Assert-Equal (Get-Restored $read.Bytes ([IO.File]::ReadAllBytes($file)) $read.Entries[-1]) ([Convert]::ToHexString([byte[]] ($reference + [byte] 10)))
        $before = Get-Snapshot
        $null = Invoke-Repair
        Assert-Equal (Get-Snapshot) $before
    }

    Test-Case 'a repair that cannot write stops with the history as it was and no temporary file' {
        $write = (Get-Item function:Write-HistoryFile).ScriptBlock
        foreach ($step in '*deployments.cut-*', '*.tmp', 'the rename') {
            Set-History $damaged['in the middle']
            function Write-HistoryFile([string] $File, [byte[]] $Bytes) { & $write $File $Bytes; if ($File -like $step) { throw 'No space left on device' } }
            function Switch-HistoryFile { throw 'No space left on device' }
            Assert-Fails { Invoke-Repair } 'The history was not repaired and is as it was: No space left on device*'
            Assert-Equal "$step $([Convert]::ToHexString([IO.File]::ReadAllBytes($historyFile)))" "$step $([Convert]::ToHexString($damaged['in the middle']))"
            Assert-Equal "$step $(@(Get-ChildItem -LiteralPath $privateDir -Force -Filter '*.tmp').Count)" "$step 0"
        }
    }

    Test-Case 'nothing of a damaged line is printed but the facts of an entry in their exact form' {
        # Synthetic values shaped like credentials; never real ones.
        $synthetic = "Synthetic0$('9' * 12)"
        $line = "{`"at`":`"2026-12-21T00:00:00Z $synthetic`",`"action`":`"deploy`",`"image`":`"app:$synthetic@example.test/x`",`"release`":`"postgres://app:$synthetic@db/x`",`"status`":`"$synthetic`",`"token`":`"$synthetic`",`"backup`":`"/home/operator/$synthetic`",`"slot`":`"blue$([char] 27)[2J`",`"recovery`":`"$synthetic"
        Set-History $utf8.GetBytes("$a`n$line`n$b`n")
        $said = (Invoke-Repair -Show), (Invoke-Repair), (@(Show-DemoHistory 6>&1) -join "`n") -join "`n"
        foreach ($secret in $synthetic, 'postgres://', 'operator', 'example.test', "$([char] 27)") { if ($said.Contains($secret)) { throw "'$secret' was printed: $said" } }
        if ($said -notmatch 'readable in it: action: deploy; the rest is not shown') { throw $said }
        # The history lists the repair as counts and the name of the file.
        $name = (Get-Quarantines)[0].Name
        if ($said -notmatch "(?m)^\S+Z  history-repair\n    lines taken out: 1; kept in: $([regex]::Escape($name))\z") { throw $said }
        # It is all still in that file.
        Assert-Equal ([IO.File]::ReadAllText((Get-Quarantines)[0].FullName)) "$line`n"
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
