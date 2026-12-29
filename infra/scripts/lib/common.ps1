# Small helpers shared by the operator scripts. Dot-source it; Invoke-Docker
# reads the calling script's $dockerArgs (the selected endpoint).

# Image pins shared with Terraform (infra/config/images.json).
$pinnedImages = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/images.json') -Raw | ConvertFrom-Json -AsHashtable

# Runs a native command and throws when it exits non-zero. Standard output is
# returned to the caller; standard error goes straight to the console, so a
# caller that captures the output never mixes diagnostics into it.
function Invoke-Checked([string] $Executable, [string[]] $Arguments) {
    & $Executable @Arguments 2>&1 | ForEach-Object {
        if ($_ -is [Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($_.ToString()) } else { $_ }
    }
    if ($LASTEXITCODE -ne 0) { throw "$Executable $($Arguments[0]) failed (exit $LASTEXITCODE)." }
}

# Runs a native command and keeps its streams apart: Output holds standard
# output for parsing, Errors the diagnostics (Podman, for one, writes warnings
# there), and ExitCode the command's own exit code. It never throws.
function Invoke-NativeCapture([string] $Executable, [string[]] $Arguments) {
    $output = [Collections.Generic.List[string]]::new()
    $errors = [Collections.Generic.List[string]]::new()
    & $Executable @Arguments 2>&1 | ForEach-Object {
        if ($_ -is [Management.Automation.ErrorRecord]) { $errors.Add($_.ToString()) } else { $output.Add("$_") }
    }
    [pscustomobject] @{ ExitCode = $LASTEXITCODE; Output = $output.ToArray(); Errors = $errors.ToArray() }
}

$containerExecutable = 'docker'
function Invoke-Docker { Invoke-Checked $containerExecutable ($dockerArgs + $args) }

# Native Podman resolves an uncached short name using host registry policy.
function Resolve-ContainerImage([string] $Image) {
    if ($containerExecutable -ne 'podman') { return $Image }
    if ($Image -notmatch '/') { return "docker.io/library/$Image" }
    if (($Image -split '/', 2)[0] -notmatch '[.:]' -and $Image -notlike 'localhost/*') { return "docker.io/$Image" }
    $Image
}

# The first line of a task that runs on Docker only (docs/infrastructure/container-runtime.md, "Tasks and container
# runtimes"): stops when the Docker CLI is missing or Podman is selected, before the task reads or starts anything.
function Assert-DockerOnly([string] $What, [string] $Why) {
    $reason = if ($env:VIETSTAR_CONTAINER_RUNTIME -eq 'podman') { 'VIETSTAR_CONTAINER_RUNTIME selects Podman' }
    elseif (-not (Get-Command docker -CommandType Application -ErrorAction SilentlyContinue)) { 'the docker CLI is not on PATH' }
    if ($reason) { throw "$What needs Docker, and $reason. $Why See docs/infrastructure/container-runtime.md#tasks-and-container-runtimes." }
}

function Format-Duration([TimeSpan] $Elapsed) { '{0:N1} s' -f $Elapsed.TotalSeconds }

# Polls $Ready once a second until it returns true; throws after $Seconds.
function Wait-Until([scriptblock] $Ready, [string] $What, [int] $Seconds = 60) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while (-not (& $Ready)) {
        if ([DateTime]::UtcNow -gt $deadline) { throw "$What did not become ready." }
        Start-Sleep -Seconds 1
    }
}

function Format-Size([long] $Bytes) {
    if ($Bytes -ge 1MB) { return '{0:N1} MiB' -f ($Bytes / 1MB) }
    '{0:N1} KiB' -f ($Bytes / 1KB)
}

function New-HexSecret([int] $Bytes = 32) {
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes($Bytes)).ToLowerInvariant()
}

# An ordered credential set with a new random hex value for each name, in the
# order given; callers add the entries of other shapes after it.
function New-HexSecretSet([string[]] $Names) {
    $set = [ordered] @{}
    foreach ($name in $Names) { $set[$name] = New-HexSecret }
    $set
}

function Get-FileSha256([string] $File) { (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }

function Resolve-UserPath([string] $Value) {
    if (-not $Value) { throw 'Pass a path using -Path.' }
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Value)
}

# postgresql://user:password@host:5432/database with the user-info
# percent-encoded (RFC 3986 unreserved characters only), so spaces and URL
# delimiters in a password or user name survive (audit defect D13).
# The DEMO state directory: VIETSTAR_DEMO_STATE_DIR from the process, then
# from the user scope on Windows (a terminal opened before the owner set it
# lacks it and must not fall back to an older location), else the default.
# A directory kept as a backup after a move holds MOVED.txt naming the new
# location; operating on it would deploy from stale state.
function Resolve-DemoStateBase {
    $base = $env:VIETSTAR_DEMO_STATE_DIR
    if (-not $base -and $IsWindows) { $base = [Environment]::GetEnvironmentVariable('VIETSTAR_DEMO_STATE_DIR', 'User') }
    if (-not $base) { $base = Join-Path $HOME '.local/state/vietstar-one/demo' }
    $base = [IO.Path]::GetFullPath($base)
    $marker = Join-Path $base 'MOVED.txt'
    if (Test-Path -LiteralPath $marker) {
        $target = (Get-Content -LiteralPath $marker -TotalCount 1).Trim()
        throw "The DEMO state in $base was moved to $target. Set VIETSTAR_DEMO_STATE_DIR to that directory (docs/deployment/demo.md, State directory)."
    }
    $base
}

# The monitoring stack's: beside the DEMO's unless set.
function Resolve-MonitoringStateBase {
    $base = $env:VIETSTAR_MONITORING_STATE_DIR
    if (-not $base -and $IsWindows) { $base = [Environment]::GetEnvironmentVariable('VIETSTAR_MONITORING_STATE_DIR', 'User') }
    if (-not $base) { $base = Join-Path ([IO.Path]::GetDirectoryName((Resolve-DemoStateBase))) 'monitoring' }
    [IO.Path]::GetFullPath($base)
}

function New-PostgresUrl([string] $User, [string] $Password, [string] $DatabaseHost, [string] $Database, [int] $Port = 5432) {
    "postgresql://$([uri]::EscapeDataString($User)):$([uri]::EscapeDataString($Password))@${DatabaseHost}:$Port/$Database"
}

. (Join-Path $PSScriptRoot 'postgres-version.ps1')
. (Join-Path $PSScriptRoot 'postgres.ps1')
. (Join-Path $PSScriptRoot 'backup.ps1')
