# Helpers for infra/scripts/setup.ps1 (task setup and task doctor) and the
# Windows bootstrap, so they must also run in Windows PowerShell 5.1. Apart
# from Invoke-RustLinkProbe they only parse tool output and compare versions,
# so infra/scripts/tests/setup.tests.ps1 tests them without the tools.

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

# The channel pinned in rust-toolchain.toml.
function Get-PinnedRustChannel([string] $ToolchainToml) {
    if ($ToolchainToml -match '(?m)^\s*channel\s*=\s*"([^"]+)"') { return $Matches[1] }
    throw 'rust-toolchain.toml pins no channel.'
}

# True when rustup toolchain list names the pinned channel ("1.100.1-x86_64-pc-windows-msvc (active)").
function Test-RustToolchainListed([string[]] $ToolchainList, [string] $Channel) {
    $pattern = "^$([regex]::Escape($Channel))(-|\s|$)"
    @($ToolchainList | Where-Object { "$_".Trim() -match $pattern }).Count -gt 0
}

# The oldest mise that understands mise.toml (its min_version), or $null.
function Get-MiseMinimumVersion([string] $MiseToml) {
    if ($MiseToml -match '(?m)^\s*min_version\s*=\s*"([^"]+)"') { return $Matches[1] }
    $null
}

# Builds an empty crate with a build script in a temporary directory, the way
# cargo install (and so mise, for cargo: tools) builds, with the given
# toolchain. Returns $null when it links, otherwise cargo's output. Catches a
# missing, wrong-architecture or undiscoverable MSVC linker before a long
# build fails on it. Unlike the parsers above it runs cargo; it also runs in
# Windows PowerShell 5.1.
function Invoke-RustLinkProbe([string] $Toolchain) {
    if (-not (Get-Command cargo -CommandType Application -ErrorAction SilentlyContinue)) { return 'cargo is not on PATH.' }
    $dir = Join-Path ([IO.Path]::GetTempPath()) ('vietstar-link-' + [guid]::NewGuid().ToString('n'))
    New-Item -ItemType Directory -Path (Join-Path $dir 'src') | Out-Null
    $previous = $env:RUSTUP_TOOLCHAIN
    try {
        Set-Content -LiteralPath (Join-Path $dir 'Cargo.toml') -Encoding Ascii -Value @(
            '[package]', 'name = "vietstar-link-probe"', 'version = "0.0.0"', 'edition = "2021"', '', '[workspace]')
        Set-Content -LiteralPath (Join-Path $dir 'build.rs') -Encoding Ascii -Value 'fn main() {}'
        Set-Content -LiteralPath (Join-Path $dir 'src/main.rs') -Encoding Ascii -Value 'fn main() {}'
        if ($Toolchain) { $env:RUSTUP_TOOLCHAIN = $Toolchain }
        $ErrorActionPreference = 'Continue'
        $output = @(& cargo build --quiet --offline --manifest-path (Join-Path $dir 'Cargo.toml') 2>&1 | ForEach-Object { "$_" })
        if ($LASTEXITCODE -eq 0) { return $null }
        $text = ($output | Where-Object { $_.Trim() }) -join [Environment]::NewLine
        if ($text) { $text } else { "cargo build exited with $LASTEXITCODE." }
    }
    finally {
        $env:RUSTUP_TOOLCHAIN = $previous
        Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
