# Helpers for infra/scripts/setup.ps1 (task setup and task doctor) and the
# Windows bootstrap, so they must also run in Windows PowerShell 5.1. They only
# parse tool output and files and compare versions, and take the platform
# ('Windows', 'Linux' or 'MacOS') as a parameter, so
# infra/scripts/tests/setup.tests.ps1 tests them without the tools and tests
# every platform's branch on one machine.

# One line of the doctor report. Fix is the command that repairs a failed check
# (one line each when it holds several). A warning is reported with its Fix
# and does not fail task doctor.
function New-SetupCheck([string] $Name, [bool] $Ok, [string] $Detail, [string] $Fix = '', [bool] $Warn = $false) {
    [pscustomobject] @{ Name = $Name; Ok = $Ok; Detail = $Detail; Fix = $Fix; Warn = $Warn }
}

function New-SetupWarning([string] $Name, [string] $Detail, [string] $Fix = '') { New-SetupCheck $Name $true $Detail $Fix $true }

# True when the leading dotted number of $Actual (e.g. "29.10.1" or "28.0.4-rd")
# is at least $Minimum. Text without a version is never new enough.
function Test-MinimumVersion([string] $Actual, [string] $Minimum) {
    if ($Actual -notmatch '^\s*v?(\d+(\.\d+){0,3})') { return $false }
    $parts = $Matches[1].Split('.')
    while ($parts.Count -lt 2) { $parts += '0' }
    return [version] ($parts -join '.') -ge [version] $Minimum
}

# Judges the output of docker version --format '{{.Server.Version}} {{.Server.Os}}'.
# The local stack needs Linux containers and Docker Engine 28.0 or newer for
# loopback-only port publishing.
function Test-DockerServer([string] $VersionOutput, [string] $Minimum = '28.0') {
    $fields = @("$VersionOutput".Trim() -split '\s+' | Where-Object { $_ })
    if ($fields.Count -lt 2) {
        return New-SetupCheck 'Docker Engine' $false 'not reachable' 'Start Docker Desktop (or the Docker service) and run the task again'
    }
    $version, $os = $fields[0], $fields[1]
    if ($os -ne 'linux') {
        return New-SetupCheck 'Docker Engine' $false "$version runs $os containers" 'Switch Docker Desktop to Linux containers'
    }
    if (-not (Test-MinimumVersion $version $Minimum)) {
        return New-SetupCheck 'Docker Engine' $false "$version is older than $Minimum" 'Update Docker Desktop or Docker Engine'
    }
    New-SetupCheck 'Docker Engine' $true "$version, Linux containers"
}

# Tool names from mise ls --current --missing (one "<tool> <version> ..." line each).
function ConvertFrom-MiseMissing([string[]] $Lines) {
    @($Lines | ForEach-Object { "$_".Trim() } | Where-Object { $_ } | ForEach-Object { ($_ -split '\s+')[0] })
}

# The .NET SDK version pinned in global.json (sdk.version).
function Get-PinnedDotnetSdk([string] $GlobalJson) {
    if ($GlobalJson -match '"version"\s*:\s*"(\d+\.\d+\.\d+)"') { return $Matches[1] }
    throw 'global.json pins no SDK version.'
}

# Judges the output of dotnet --version run in the repository, where global.json
# selects the SDK (rollForward latestPatch: the pinned feature band, same or a
# newer patch, e.g. 11.0.101 accepts 11.0.105 but not 11.0.200).
function Test-DotnetSdk([string] $VersionOutput, [string] $Pinned) {
    $actual = "$VersionOutput".Trim()
    if ($actual -notmatch '^(\d+)\.(\d+)\.(\d+)$') {
        return New-SetupCheck '.NET SDK' $false "SDK $Pinned (global.json) not found" 'task setup (mise installs the pinned SDK)'
    }
    $want = $Pinned.Split('.')
    $sameBand = $Matches[1] -eq $want[0] -and $Matches[2] -eq $want[1] -and [Math]::Floor([int] $Matches[3] / 100) -eq [Math]::Floor([int] $want[2] / 100)
    if (-not $sameBand -or [int] $Matches[3] -lt [int] $want[2]) {
        return New-SetupCheck '.NET SDK' $false "$actual does not satisfy $Pinned (global.json)" 'task setup (mise installs the pinned SDK)'
    }
    New-SetupCheck '.NET SDK' $true "$actual (global.json pins $Pinned)"
}

# The oldest mise that understands mise.toml (its min_version), or $null.
function Get-MiseMinimumVersion([string] $MiseToml) {
    if ($MiseToml -match '(?m)^\s*min_version\s*=\s*"([^"]+)"') { return $Matches[1] }
    $null
}

# Bun hard-links packages from its cache when the cache is on the checkout's
# drive and copies them otherwise; on Windows that copy fails for the long
# schematic paths of ng-zorro-antd ("failed to link package ... (copyfile)").
# Returns the cache directory setup should use on the checkout's drive, or ''
# when the default cache is there already or BUN_INSTALL_CACHE_DIR is set.
# Drive letters are parsed from the text, so the tests also run on Linux.
function Get-BunCacheChoice([string] $Root, [string] $Configured, [string] $DefaultCache) {
    if ($Configured -or $Root -notmatch '^([A-Za-z]):') { return '' }
    $drive = $Matches[1].ToUpperInvariant()
    if ($DefaultCache -match '^([A-Za-z]):' -and $Matches[1].ToUpperInvariant() -eq $drive) { return '' }
    "${drive}:\.cache\bun"
}

# How a hosts file maps $Name. State is 'mapped' (an active line gives it
# 127.0.0.1 and no line gives it another address), 'conflict' (Line and Address
# name the first line that gives it another address) or 'missing'. The
# candidate publishes its port on 127.0.0.1 only, so:
# - any other address is a conflict even beside a correct line, whichever comes
#   first: the resolver hands out every address the file gives a name, and a
#   client may try the one where nothing listens;
# - ::1 is neither sufficient nor a conflict: a client that tries it is refused
#   at once and falls back to 127.0.0.1 when that line exists too.
# Comments, tabs, several names on a line and letter case are handled as the
# resolver handles them. A file that cannot be read maps nothing.
function Get-HostsMapping([string] $Name, [string] $HostsFile) {
    $result = [pscustomobject] @{ State = 'missing'; Name = $Name; File = $HostsFile; Line = 0; Address = ''; LoopbackV6 = $false }
    $lines = @()
    try { if (Test-Path -LiteralPath $HostsFile) { $lines = @(Get-Content -LiteralPath $HostsFile -ErrorAction Stop) } } catch { $lines = @() }
    $mapped = $false
    $number = 0
    foreach ($text in $lines) {
        $number++
        $fields = @(("$text" -replace '#.*$', '').Trim() -split '\s+' | Where-Object { $_ })
        if ($fields.Count -lt 2 -or @($fields | Select-Object -Skip 1 | Where-Object { $_ -ieq $Name }).Count -eq 0) { continue }
        if ($fields[0] -eq '127.0.0.1') { $mapped = $true }
        elseif ($fields[0] -eq '::1') { $result.LoopbackV6 = $true }
        elseif (-not $result.Line) { $result.Line = $number; $result.Address = $fields[0] }
    }
    if ($result.Line) { $result.State = 'conflict' } elseif ($mapped) { $result.State = 'mapped' }
    $result
}

# The shell command (sh, Bash, Zsh and Fish) that appends the mapping to a
# Linux or macOS hosts file unless an active line already names $Name, so
# running it again never adds a second line. The operator runs it: the scripts
# never run sudo. $Elevation is empty only in the tests, on a temporary file.
function Get-HostsAppendCommand([string] $Name, [string] $HostsFile = '/etc/hosts', [string] $Elevation = 'sudo ') {
    $active = '^[[:space:]]*[^#[:space:]]+[[:space:]]+([^#]*[[:space:]])?' + [regex]::Escape($Name) + '([[:space:]#]|$)'
    "grep -Eiq '$active' $HostsFile || printf '\n127.0.0.1 $Name\n' | $($Elevation)tee -a $HostsFile >/dev/null"
}

# What the operator does about a mapping from Get-HostsMapping, one step per
# line; '' when it is mapped. A conflict gets the line to change and no append
# command: appending would leave the wrong address in place.
function Get-HostsRemediation([string] $Platform, $Mapping) {
    if ($Mapping.State -eq 'mapped') { return '' }
    $line = "127.0.0.1 $($Mapping.Name)"
    $editor = "sudoedit $($Mapping.File)"
    if ($Platform -eq 'MacOS') { $editor = "sudo -e $($Mapping.File)" }
    if ($Platform -eq 'Windows') { $editor = "edit $($Mapping.File) as administrator" }
    if ($Mapping.State -eq 'conflict') {
        return "Line $($Mapping.Line) of $($Mapping.File) maps $($Mapping.Name) to $($Mapping.Address), where the candidate does not listen. " +
            "Change that address to 127.0.0.1 or remove the name from that line and add '$line': $editor"
    }
    if ($Platform -eq 'Windows') {
        return "task setup adds '$line' to the hosts file (Windows asks for administrator rights once), or add it yourself: $editor"
    }
    $steps = @("Add '$line' to $($Mapping.File). Run this yourself (it appends the line once; the scripts never run sudo):")
    if ($Mapping.LoopbackV6) {
        # The append command would find the ::1 line and add nothing.
        $steps = @("$($Mapping.File) maps $($Mapping.Name) to ::1 only; the candidate listens on 127.0.0.1.", "Add '$line' in an editor (the scripts never run sudo): $editor")
    } else {
        $steps += "  $(Get-HostsAppendCommand $Mapping.Name $Mapping.File)"
        $steps += "or add the line in an editor: $editor"
    }
    if ($Platform -eq 'MacOS') { $steps += 'then flush the resolver cache: sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder' }
    $steps -join [Environment]::NewLine
}

# The report line for the candidate's host name. $Resolved holds the addresses
# the system resolver returns for it, for a machine that maps the name outside
# the hosts file (a local DNS server). $Required fails the check (task setup
# after it started the candidate); otherwise it is a warning (task doctor: the
# DEV stack does not need the name).
function Get-CandidateHostCheck([string] $Check, [string] $Platform, $Mapping, [string[]] $Resolved, [bool] $Required) {
    if ($Mapping.State -eq 'mapped') { return New-SetupCheck $Check $true "$($Mapping.Name) -> 127.0.0.1 ($($Mapping.File))" }
    if ($Mapping.State -eq 'missing' -and @($Resolved) -contains '127.0.0.1') {
        return New-SetupCheck $Check $true "$($Mapping.Name) -> 127.0.0.1 (resolver, not $($Mapping.File))"
    }
    $detail = "$($Mapping.Name) is not mapped to 127.0.0.1 (the candidate's address)"
    if ($Mapping.State -eq 'conflict') { $detail = "$($Mapping.Name) is mapped to $($Mapping.Address), not 127.0.0.1 (the candidate's address)" }
    New-SetupCheck $Check (-not $Required) $detail (Get-HostsRemediation $Platform $Mapping) (-not $Required)
}

# Rootless Podman's API socket on Linux, for when Podman is the runtime:
# 'enabled' (systemd starts it at every login) and 'active' (it listens now)
# are separate states. $Run runs systemctl with the given arguments and returns
# the first line of its standard output. Other platforms get no check and
# $Run is never called; nor is it on a Linux machine without systemctl.
function Test-PodmanSocket([string] $Platform, [bool] $HasSystemctl, [scriptblock] $Run, [string] $SocketPath) {
    if ($Platform -ne 'Linux') { return }
    $name = 'Podman socket'
    $fix = 'systemctl --user enable --now podman.socket'
    $manual = "podman system service --time=0 unix://$SocketPath (keep it running in your user session)"
    $present = [bool] ($SocketPath -and (Test-Path -LiteralPath $SocketPath))
    if (-not $HasSystemctl) {
        if ($present) { return New-SetupCheck $name $true "$SocketPath present (no systemctl: started outside systemd)" }
        return New-SetupCheck $name $false 'missing, and this machine has no systemctl to start podman.socket' $manual
    }
    $enabled = ''
    $active = ''
    try {
        $enabled = "$(& $Run @('--user', 'is-enabled', 'podman.socket'))".Trim()
        $active = "$(& $Run @('--user', 'is-active', 'podman.socket'))".Trim()
    } catch { $enabled = ''; $active = '' }
    if (-not $enabled -and -not $active) {
        if ($present) { return New-SetupCheck $name $true "$SocketPath present (systemctl --user gave no answer: started outside the systemd user session)" }
        return New-SetupCheck $name $false 'missing, and systemctl --user reaches no systemd user session' "From your regular login session: $fix. Without one: $manual"
    }
    if (-not $enabled) { $enabled = 'not installed' }
    if (-not $active) { $active = 'inactive' }
    if ($active -eq 'active') {
        if (-not $present) { return New-SetupCheck $name $false "active but $SocketPath is missing" 'systemctl --user restart podman.socket' }
        if ($enabled -eq 'enabled') { return New-SetupCheck $name $true "enabled and active ($SocketPath)" }
        return New-SetupWarning $name "active but $enabled, so it will not start at your next login" $fix
    }
    if ($enabled -eq 'enabled') { return New-SetupCheck $name $false "enabled but $active" $fix }
    New-SetupCheck $name $false "$enabled and $active" $fix
}

# Where a state directory setting came from: the process environment wins,
# then the user environment (read on Windows only), else the default.
function Get-StateDirectorySource([string] $Variable, [string] $ProcessValue, [string] $UserValue) {
    if ($ProcessValue) { return "$Variable in the environment" }
    if ($UserValue) { return "$Variable in the Windows user environment" }
    "default, $Variable is not set"
}
