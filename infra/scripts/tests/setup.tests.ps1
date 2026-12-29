#Requires -Version 7.4
# Tests the developer setup (task setup and task doctor): the parsers and
# version checks, the hosts file and Podman socket checks in
# infra/scripts/lib/setup-checks.ps1, and that the Windows
# bootstrap still parses in Windows PowerShell 5.1, the only PowerShell a new
# Windows machine has. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/setup-checks.ps1')
. (Join-Path $PSScriptRoot 'test-harness.ps1')

function Assert-Equal($Expected, $Actual) { if ($Expected -cne $Actual) { throw "expected '$Expected', got '$Actual'" } }

Test-Case 'versions compare numerically, suffixes ignored' {
    Assert-Equal $true (Test-MinimumVersion '29.10.1' '28.0')
    Assert-Equal $true (Test-MinimumVersion '28.0.4-rd' '28.0')
    Assert-Equal $true (Test-MinimumVersion '28' '28.0')
    Assert-Equal $false (Test-MinimumVersion '27.5.1' '28.0')
    Assert-Equal $false (Test-MinimumVersion '9.9' '28.0')
    Assert-Equal $false (Test-MinimumVersion '' '28.0')
}

Test-Case 'Docker needs a reachable Linux engine of version 28 or newer' {
    Assert-Equal $true (Test-DockerServer '29.10.1 linux').Ok
    Assert-Equal 'not reachable' (Test-DockerServer '').Detail
    Assert-Equal 'not reachable' (Test-DockerServer ' ').Detail
    Assert-Equal '29.0.0 runs windows containers' (Test-DockerServer '29.0.0 windows').Detail
    Assert-Equal $false (Test-DockerServer '27.3.1 linux').Ok
}

Test-Case 'missing mise tools are read from mise ls --missing' {
    $lines = @('bun          1.4.5 (missing)  ~/vietstar-one/mise.toml  1.4.5', '', 'dotnet  11.0.101 (missing)  ~/vietstar-one/mise.toml  11.0.101')
    Assert-Equal 'bun,dotnet' ((ConvertFrom-MiseMissing $lines) -join ',')
    Assert-Equal 0 @(ConvertFrom-MiseMissing @()).Count
}

Test-Case 'the .NET SDK pinned in global.json is read and matched by feature band' {
    $pinned = Get-PinnedDotnetSdk (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../global.json') -Raw)
    if ($pinned -notmatch '^\d+\.\d+\.\d+$') { throw "global.json pins '$pinned'" }
    $mise = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../mise.toml') -Raw
    if ($mise -notmatch "(?m)^dotnet = `"$([regex]::Escape($pinned))`"") { throw "mise.toml does not pin dotnet $pinned" }
    Assert-Equal $true (Test-DotnetSdk '11.0.101' '11.0.101').Ok
    Assert-Equal $true (Test-DotnetSdk "11.0.150`n" '11.0.101').Ok
    Assert-Equal $false (Test-DotnetSdk '11.0.100' '11.0.101').Ok
    Assert-Equal $false (Test-DotnetSdk '11.0.200' '11.0.101').Ok
    Assert-Equal $false (Test-DotnetSdk '10.0.101' '11.0.101').Ok
    Assert-Equal 'SDK 11.0.101 (global.json) not found' (Test-DotnetSdk '' '11.0.101').Detail
}

Test-Case 'the minimum mise version is read from mise.toml' {
    Assert-Equal '2026.12.0' (Get-MiseMinimumVersion "# note`nmin_version = `"2026.12.0`"`n[tools]")
    Assert-Equal $null (Get-MiseMinimumVersion "[tools]`nbun = `"1.4.5`"")
    $pinned = Get-MiseMinimumVersion (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../mise.toml') -Raw)
    if ($pinned -notmatch '^\d{4}\.\d+\.\d+$') { throw "mise.toml min_version is '$pinned'" }
    Assert-Equal $true (Test-MinimumVersion '2026.12.0 windows-x64 (2026-12-01)' $pinned)
    Assert-Equal $false (Test-MinimumVersion '2025.6.1 linux-x64 (2025-06-01)' $pinned)
}

Test-Case 'the Windows bootstrap and its helpers load in Windows PowerShell 5.1' {
    if (-not $IsWindows) { return }
    $bootstrap = Join-Path $PSScriptRoot '../bootstrap/windows.ps1'
    $helpers = Join-Path $PSScriptRoot '../lib/setup-checks.ps1'
    $probe = "`$e = `$null; [void][Management.Automation.Language.Parser]::ParseFile('$bootstrap', [ref]`$null, [ref]`$e); `$e | ForEach-Object { `$_.Message }; " +
        "Set-StrictMode -Version 2.0; . '$helpers'; if (-not (Test-MinimumVersion '29.1.0' '28.0') -or (Test-MinimumVersion '2025.1.0' '2026.12.0')) { 'helpers misbehave' }"
    $errors = @(powershell.exe -NoLogo -NoProfile -NonInteractive -Command $probe)
    if ($LASTEXITCODE -ne 0 -or $errors.Count) { throw ($errors -join '; ') }
}

Test-Case "Bun's cache moves to the checkout's drive unless it is there or set explicitly" {
    Assert-Equal 'D:\.cache\bun' (Get-BunCacheChoice 'D:\vietstar-prj\vietstar-one' '' 'C:\Users\admin\.bun\install\cache')
    Assert-Equal '' (Get-BunCacheChoice 'C:\src\vietstar-one' '' 'C:\Users\admin\.bun\install\cache')
    Assert-Equal '' (Get-BunCacheChoice 'd:\src\vietstar-one' '' 'D:\Users\admin\.bun\install\cache')
    Assert-Equal '' (Get-BunCacheChoice 'D:\vietstar-one' 'E:\bun-cache' 'C:\Users\admin\.bun\install\cache')
}

Test-Case 'the bootstraps and setup accept the same options' {
    $setup = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../setup.ps1') -Raw
    foreach ($option in 'CheckOnly', 'SkipInfra', 'SkipFullStack', 'SkipHosts', 'SkipBrowsers') {
        if ($setup -notmatch "\[switch\] \`$$option\b") { throw "setup.ps1 lacks -$option" }
    }
    foreach ($bootstrap in 'windows.ps1', 'unix.sh') {
        $text = Get-Content -LiteralPath (Join-Path $PSScriptRoot "../bootstrap/$bootstrap") -Raw
        if (-not $text.Contains("'-CheckOnly'") -and -not $text.Contains('"-CheckOnly"')) { throw "$bootstrap does not detect -CheckOnly" }
    }
}

function New-HostsFile([string[]] $Lines) {
    $file = Join-Path ([IO.Path]::GetTempPath()) "vietstar-hosts-$([Guid]::NewGuid().ToString('N'))"
    [IO.File]::WriteAllText($file, ($Lines -join "`n"))
    $file
}
$candidateHost = 'candidate.vietstar.test'
function Get-TestMapping([string[]] $Lines) {
    $file = New-HostsFile $Lines
    try { Get-HostsMapping $candidateHost $file } finally { Remove-Item -LiteralPath $file -Force }
}

Test-Case 'a warning is reported with its fix but is not a failure' {
    $warning = New-SetupWarning 'Candidate host' 'not mapped' 'fix it'
    Assert-Equal $true $warning.Ok
    Assert-Equal $true $warning.Warn
    Assert-Equal 'fix it' $warning.Fix
    Assert-Equal $false (New-SetupCheck 'Git' $true 'ok').Warn
}

Test-Case 'the hosts file maps the candidate when an active line gives it 127.0.0.1' {
    Assert-Equal 'mapped' (Get-TestMapping @('127.0.0.1 localhost', '127.0.0.1 candidate.vietstar.test')).State
    Assert-Equal 'mapped' (Get-TestMapping @("127.0.0.1`tlocalhost`tcandidate.vietstar.test`t# the candidate")).State
    Assert-Equal 'mapped' (Get-TestMapping @('  127.0.0.1   other.test Candidate.Vietstar.Test other2.test')).State
    Assert-Equal 'mapped' (Get-TestMapping @("127.0.0.1 candidate.vietstar.test`r")).State
}

Test-Case 'a missing, commented-out or look-alike hosts line is a missing mapping' {
    Assert-Equal 'missing' (Get-TestMapping @('127.0.0.1 localhost', '::1 localhost')).State
    Assert-Equal 'missing' (Get-TestMapping @('# 127.0.0.1 candidate.vietstar.test', ' #127.0.0.1 candidate.vietstar.test')).State
    Assert-Equal 'missing' (Get-TestMapping @('127.0.0.1 localhost # candidate.vietstar.test')).State
    Assert-Equal 'missing' (Get-TestMapping @('127.0.0.1 bench.candidate.vietstar.test candidate.vietstar.test.example')).State
    Assert-Equal 'missing' (Get-TestMapping @()).State
    Assert-Equal 'missing' (Get-HostsMapping $candidateHost (Join-Path ([IO.Path]::GetTempPath()) "vietstar-absent-$([Guid]::NewGuid().ToString('N'))")).State
}

Test-Case 'the IPv6 loopback alone does not map the candidate, and beside 127.0.0.1 it is harmless' {
    $only = Get-TestMapping @('::1 candidate.vietstar.test')
    Assert-Equal 'missing' $only.State
    Assert-Equal $true $only.LoopbackV6
    Assert-Equal 'mapped' (Get-TestMapping @('::1 candidate.vietstar.test', '127.0.0.1 candidate.vietstar.test')).State
}

Test-Case 'another address for the candidate is a conflict wherever the correct line is' {
    $wrong = Get-TestMapping @('127.0.0.1 localhost', '10.0.0.5 candidate.vietstar.test')
    Assert-Equal 'conflict' $wrong.State
    Assert-Equal 2 $wrong.Line
    Assert-Equal '10.0.0.5' $wrong.Address
    $after = Get-TestMapping @('127.0.0.1 candidate.vietstar.test', '192.168.1.9 candidate.vietstar.test')
    Assert-Equal 'conflict' $after.State
    Assert-Equal 2 $after.Line
    $before = Get-TestMapping @('127.0.1.1 kyros candidate.vietstar.test', '127.0.0.1 candidate.vietstar.test')
    Assert-Equal 'conflict' $before.State
    Assert-Equal 1 $before.Line
    Assert-Equal '127.0.1.1' $before.Address
}

Test-Case 'a missing mapping names the line and an append command for the platform' {
    $missing = Get-TestMapping @('127.0.0.1 localhost')
    $missing.File = '/etc/hosts'
    $linux = Get-HostsRemediation 'Linux' $missing
    if (-not $linux.Contains('127.0.0.1 candidate.vietstar.test')) { throw "Linux: $linux" }
    if (-not $linux.Contains("| sudo tee -a /etc/hosts >/dev/null")) { throw "Linux: $linux" }
    if (-not $linux.Contains('sudoedit /etc/hosts')) { throw "Linux: $linux" }
    if ($linux -match 'dscacheutil|administrator') { throw "Linux: $linux" }
    $mac = Get-HostsRemediation 'MacOS' $missing
    if (-not $mac.Contains("| sudo tee -a /etc/hosts >/dev/null")) { throw "macOS: $mac" }
    if (-not $mac.Contains('sudo -e /etc/hosts') -or $mac.Contains('sudoedit')) { throw "macOS: $mac" }
    if (-not $mac.Contains('sudo dscacheutil -flushcache')) { throw "macOS: $mac" }
    $missing.File = 'C:\Windows\System32\drivers\etc\hosts'
    $windows = Get-HostsRemediation 'Windows' $missing
    if ($windows -match 'sudo|grep|tee') { throw "Windows: $windows" }
    if (-not $windows.Contains('task setup') -or -not $windows.Contains('C:\Windows\System32\drivers\etc\hosts')) { throw "Windows: $windows" }
    $v6 = Get-TestMapping @('::1 candidate.vietstar.test')
    $v6.File = '/etc/hosts'
    if (-not (Get-HostsRemediation 'Linux' $v6).Contains('::1')) { throw 'the ::1 line is not explained' }
    # The append command would match the ::1 line and add nothing: only the editor is offered.
    if ((Get-HostsRemediation 'Linux' $v6) -match 'tee -a' -or -not (Get-HostsRemediation 'Linux' $v6).Contains('sudoedit')) { throw 'a ::1-only mapping is offered an append that does nothing' }
    Assert-Equal '' (Get-HostsRemediation 'Linux' (Get-TestMapping @('127.0.0.1 candidate.vietstar.test')))
}

Test-Case 'a conflicting mapping names the line to fix and never an append command' {
    $conflict = Get-TestMapping @('127.0.0.1 localhost', '10.0.0.5 candidate.vietstar.test')
    $conflict.File = '/etc/hosts'
    foreach ($platform in 'Linux', 'MacOS', 'Windows') {
        $text = Get-HostsRemediation $platform $conflict
        if ($text -match 'tee|grep|printf') { throw "$platform`: $text" }
        if (-not $text.Contains('Line 2') -or -not $text.Contains('10.0.0.5') -or -not $text.Contains('127.0.0.1')) { throw "$platform`: $text" }
    }
    if (-not (Get-HostsRemediation 'Linux' $conflict).Contains('sudoedit /etc/hosts')) { throw 'Linux names no editor command' }
    if (-not (Get-HostsRemediation 'MacOS' $conflict).Contains('sudo -e /etc/hosts')) { throw 'macOS names no editor command' }
}

Test-Case 'the append command adds the line once and leaves an existing mapping alone' {
    if ($IsWindows) { return }
    foreach ($shell in 'sh', 'bash', 'zsh', 'fish') {
        if (-not (Get-Command $shell -CommandType Application -ErrorAction SilentlyContinue)) { continue }
        $file = New-HostsFile @('127.0.0.1 localhost', '# 127.0.0.1 candidate.vietstar.test', '::1 localhost')
        $other = New-HostsFile @("10.0.0.5`tcandidate.vietstar.test")
        try {
            # The command as printed, without sudo, on a temporary file.
            $command = Get-HostsAppendCommand $candidateHost $file ''
            & $shell -c $command; & $shell -c $command
            if ($LASTEXITCODE -ne 0) { throw "$shell exit $LASTEXITCODE" }
            $lines = @(Get-Content -LiteralPath $file | Where-Object { $_ -eq '127.0.0.1 candidate.vietstar.test' })
            Assert-Equal 1 $lines.Count
            Assert-Equal 'mapped' (Get-HostsMapping $candidateHost $file).State
            & $shell -c (Get-HostsAppendCommand $candidateHost $other '')
            Assert-Equal 1 @(Get-Content -LiteralPath $other).Count
        } finally { Remove-Item -LiteralPath $file, $other -Force }
    }
    if (-not (Get-HostsAppendCommand $candidateHost).Contains('| sudo tee -a /etc/hosts >/dev/null')) { throw 'the default command does not append to /etc/hosts through sudo tee' }
}

Test-Case 'the candidate host check warns in doctor, fails for a started full stack and accepts a resolver' {
    $missing = Get-TestMapping @('127.0.0.1 localhost')
    $warning = Get-CandidateHostCheck 'Candidate host' 'Linux' $missing @() $false
    Assert-Equal $true $warning.Ok
    Assert-Equal $true $warning.Warn
    if (-not $warning.Detail.Contains('candidate.vietstar.test')) { throw $warning.Detail }
    if (-not $warning.Fix.Contains('sudo tee -a')) { throw $warning.Fix }
    Assert-Equal $false (Get-CandidateHostCheck 'Full stack host' 'Linux' $missing @() $true).Ok
    $resolver = Get-CandidateHostCheck 'Candidate host' 'Linux' $missing @('::1', '127.0.0.1') $false
    Assert-Equal $false $resolver.Warn
    Assert-Equal $true (Get-CandidateHostCheck 'Candidate host' 'Linux' $missing @('::1') $false).Warn
    $conflict = Get-TestMapping @('10.0.0.5 candidate.vietstar.test')
    Assert-Equal $true (Get-CandidateHostCheck 'Candidate host' 'Linux' $conflict @('127.0.0.1') $false).Warn
    $mapped = Get-CandidateHostCheck 'Candidate host' 'MacOS' (Get-TestMapping @('127.0.0.1 candidate.vietstar.test')) @() $true
    Assert-Equal $true $mapped.Ok
    Assert-Equal $false $mapped.Warn
}

# A systemctl stand-in: answers is-enabled and is-active and records every call.
function New-SystemctlFake([string] $Enabled, [string] $Active) {
    $calls = [Collections.Generic.List[string]]::new()
    [pscustomobject] @{
        Calls = $calls
        Run = { param([string[]] $Arguments) $calls.Add($Arguments -join ' '); if ($Arguments -contains 'is-enabled') { $Enabled } else { $Active } }.GetNewClosure()
    }
}

Test-Case 'the Podman socket check tells enabled from active and names the command' {
    $socket = New-HostsFile @('')
    $absent = "$socket-absent"
    $fix = 'systemctl --user enable --now podman.socket'
    try {
        $fake = New-SystemctlFake 'enabled' 'active'
        $ready = Test-PodmanSocket 'Linux' $true $fake.Run $socket
        Assert-Equal $true $ready.Ok
        Assert-Equal $false $ready.Warn
        Assert-Equal '--user is-enabled podman.socket,--user is-active podman.socket' ($fake.Calls -join ',')

        $inactive = Test-PodmanSocket 'Linux' $true (New-SystemctlFake 'enabled' 'inactive').Run $absent
        Assert-Equal $false $inactive.Ok
        if ($inactive.Detail -notmatch 'enabled but inactive') { throw $inactive.Detail }
        Assert-Equal $fix $inactive.Fix

        $notEnabled = Test-PodmanSocket 'Linux' $true (New-SystemctlFake 'disabled' 'active').Run $socket
        Assert-Equal $true $notEnabled.Ok
        Assert-Equal $true $notEnabled.Warn
        if ($notEnabled.Detail -notmatch 'active but disabled') { throw $notEnabled.Detail }
        Assert-Equal $fix $notEnabled.Fix

        $disabled = Test-PodmanSocket 'Linux' $true (New-SystemctlFake 'disabled' 'inactive').Run $absent
        Assert-Equal $false $disabled.Ok
        if ($disabled.Detail -notmatch 'disabled and inactive') { throw $disabled.Detail }
        Assert-Equal $fix $disabled.Fix

        $stale = Test-PodmanSocket 'Linux' $true (New-SystemctlFake 'enabled' 'active').Run $absent
        Assert-Equal $false $stale.Ok
        if (-not $stale.Fix.Contains('systemctl --user restart podman.socket')) { throw $stale.Fix }
    } finally { Remove-Item -LiteralPath $socket -Force }
}

Test-Case 'a Linux machine without systemd or without a user session gets a message, not an error' {
    $socket = New-HostsFile @('')
    $absent = "$socket-absent"
    try {
        $fake = New-SystemctlFake 'enabled' 'active'
        $none = Test-PodmanSocket 'Linux' $false $fake.Run $absent
        Assert-Equal $false $none.Ok
        if ($none.Detail -notmatch 'no systemctl') { throw $none.Detail }
        if (-not $none.Fix.Contains('podman system service')) { throw $none.Fix }
        Assert-Equal $true (Test-PodmanSocket 'Linux' $false $fake.Run $socket).Ok
        Assert-Equal 0 $fake.Calls.Count
        # systemctl --user without a user bus prints only an error: no state on standard output.
        $noSession = Test-PodmanSocket 'Linux' $true (New-SystemctlFake '' '').Run $absent
        Assert-Equal $false $noSession.Ok
        if ($noSession.Detail -notmatch 'user session') { throw $noSession.Detail }
        Assert-Equal $true (Test-PodmanSocket 'Linux' $true (New-SystemctlFake '' '').Run $socket).Ok
        $throwing = Test-PodmanSocket 'Linux' $true { throw 'systemctl broke' } $absent
        Assert-Equal $false $throwing.Ok
    } finally { Remove-Item -LiteralPath $socket -Force }
}

Test-Case 'Windows and macOS never run systemctl' {
    foreach ($platform in 'Windows', 'MacOS') {
        $fake = New-SystemctlFake 'enabled' 'active'
        Assert-Equal $null (Test-PodmanSocket $platform $true $fake.Run '/run/user/1000/podman/podman.sock')
        Assert-Equal 0 $fake.Calls.Count
    }
    $setup = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../setup.ps1') -Raw
    if ($setup -notmatch '(?s)function Get-PodmanSocketCheck \{\s+if \(-not \$IsLinux\) \{ return \}') { throw 'setup.ps1 reaches systemctl without the $IsLinux guard' }
    if ($setup -match '\bsudo\b') { throw 'setup.ps1 mentions sudo: it must only print what setup-checks.ps1 composes' }
}

Test-Case 'a state directory names where its value came from' {
    Assert-Equal 'VIETSTAR_DEMO_STATE_DIR in the environment' (Get-StateDirectorySource 'VIETSTAR_DEMO_STATE_DIR' '/srv/state/demo' 'D:\State\demo')
    Assert-Equal 'VIETSTAR_DEMO_STATE_DIR in the Windows user environment' (Get-StateDirectorySource 'VIETSTAR_DEMO_STATE_DIR' '' 'D:\State\demo')
    Assert-Equal 'default, VIETSTAR_DEMO_STATE_DIR is not set' (Get-StateDirectorySource 'VIETSTAR_DEMO_STATE_DIR' '' '')
}

Complete-TestRun
