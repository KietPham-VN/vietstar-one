# Helpers for infra/scripts/setup.ps1 (task setup and task doctor) and the
# Windows bootstrap, so they must also run in Windows PowerShell 5.1. They only
# parse tool output and compare versions, so
# infra/scripts/tests/setup.tests.ps1 tests them without the tools.

# One line of the doctor report. Fix is the command that repairs a failed check.
function New-SetupCheck([string] $Name, [bool] $Ok, [string] $Detail, [string] $Fix = '') {
    [pscustomobject] @{ Name = $Name; Ok = $Ok; Detail = $Detail; Fix = $Fix }
}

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
