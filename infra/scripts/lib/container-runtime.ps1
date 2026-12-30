# Container runtimes of DEV, the candidate and DEMO (ADR 0017): Docker Desktop on Windows and macOS, rootless Podman
# by default on Linux, Docker Engine on Linux when selected or when a Docker host or context is configured.
function Get-ContainerRuntimePreference {
    $choice = $env:VIETSTAR_CONTAINER_RUNTIME ?? 'auto'
    if ($choice -notin 'auto', 'docker', 'podman') {
        throw 'Set VIETSTAR_CONTAINER_RUNTIME to auto, docker or podman.'
    }
    $choice.ToLowerInvariant()
}

function Get-RuntimeCandidates([string] $DockerState, [string] $PodmanState, [bool] $Linux = $IsLinux) {
    $choice = Get-ContainerRuntimePreference
    if ($choice -ne 'auto') { return $choice }
    if (-not $Linux) { return 'docker' }
    $dockerExists = $DockerState -and (Test-Path -LiteralPath $DockerState)
    $podmanExists = $PodmanState -and (Test-Path -LiteralPath $PodmanState)
    if ($dockerExists -and $podmanExists) {
        throw 'This environment has Docker and Podman state. Set VIETSTAR_CONTAINER_RUNTIME explicitly.'
    }
    if ($dockerExists) { return 'docker' }
    if ($podmanExists) { return 'podman' }
    'podman', 'docker'
}

# Why the remote probe failed. Access to the user socket is the host's to grant: nothing here changes socket modes,
# AppArmor or SELinux.
function Get-PodmanSocketFailure([string] $Socket, [string[]] $Output, [int] $ExitCode) {
    $guide = 'See vietstar-docs:container-runtime#podman-runtime-discovery.'
    $reason = ($Output | Where-Object { $_ -match '\S' } | Select-Object -Last 1) -replace '^Error:\s*', ''
    if (-not $reason) { $reason = "exit $ExitCode" }
    if ($reason -match 'permission denied|operation not permitted') {
        return "The rootless Podman socket $Socket exists but access was denied. Check that your user owns it and that no AppArmor or SELinux policy confines the podman client. These scripts never change host security policy. $guide"
    }
    "The rootless Podman socket $Socket is inaccessible ($reason). Check systemctl --user status podman.socket and socket permissions. $guide"
}

# Why there is no socket file. A listening podman.socket without its file means another program served the same path
# and removed it on exit: enabling the unit again changes nothing, restarting it binds the path again. The one read
# of the unit's state needs no privileges; a host without systemctl or a user session gets the activation command.
function Get-PodmanSocketMissing([string] $Socket) {
    $listening = $false
    if (Get-Command systemctl -CommandType Application -ErrorAction SilentlyContinue) {
        try {
            $answer = @(& systemctl --user is-active podman.socket 2>$null)
            $listening = $LASTEXITCODE -eq 0 -and $answer.Count -eq 1 -and $answer[0] -ceq 'active'
        } catch { $listening = $false }
    }
    if (-not $listening) { return 'The rootless Podman socket is missing. Run systemctl --user enable --now podman.socket.' }
    "The rootless Podman socket $Socket is missing although podman.socket is active (listening). Most likely another program served the same path and removed it when it exited, for example a desktop application's own podman system service. Once that program has stopped, run systemctl --user restart podman.socket from your normal user session. These scripts never change the socket unit."
}

function Get-PodmanRuntime {
    if (-not $IsLinux) { throw 'Native rootless Podman is supported on Linux.' }
    if (-not (Get-Command podman -CommandType Application -ErrorAction SilentlyContinue)) {
        throw 'Podman is not installed. On CachyOS or Arch install podman, netavark, aardvark-dns and passt with pacman.'
    }
    if (-not $env:XDG_RUNTIME_DIR -or -not [IO.Path]::IsPathRooted($env:XDG_RUNTIME_DIR)) {
        throw 'XDG_RUNTIME_DIR is missing. Run from your regular Linux user session.'
    }
    $socket = Join-Path $env:XDG_RUNTIME_DIR 'podman/podman.sock'
    if (-not (Test-Path -LiteralPath $socket)) { throw (Get-PodmanSocketMissing $socket) }
    $infoJson = & podman --remote=false info --format json 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Local Podman info failed (exit $LASTEXITCODE). Run podman info to check user namespaces and storage." }
    $info = ($infoJson | Out-String) | ConvertFrom-Json
    if (-not $info.host.security.rootless) { throw 'Run Podman as an unprivileged user.' }
    if ($info.host.networkBackend -ne 'netavark') { throw 'Use Podman with Netavark and aardvark-dns for service aliases.' }
    $endpoint = "unix://$socket"
    $remoteOutput = @(& podman --remote --url $endpoint info --format json 2>&1)
    $remoteErrors, $remoteJson = $remoteOutput.Where({ $_ -is [Management.Automation.ErrorRecord] }, 'Split')
    if ($LASTEXITCODE -ne 0) { throw (Get-PodmanSocketFailure $socket @($remoteErrors | ForEach-Object { "$_" }) $LASTEXITCODE) }
    $remote = ($remoteJson | Out-String) | ConvertFrom-Json -AsHashtable
    $version = $remote['version']
    if (-not $version -or $version['Os'] -ne 'linux' -or $version['APIVersion'] -notmatch '^\d+\.\d+\.\d+$') {
        throw 'The compatibility socket does not identify itself as a Linux Podman API.'
    }
    if ($version['Version'] -notmatch '^(\d+\.\d+\.\d+)' -or [version] $Matches[1] -lt [version] '6.2.1') {
        throw 'Use Podman 6.2.1 or newer.'
    }
    if (-not ($remote['host']?['security']?['rootless'])) { throw 'The socket must serve a rootless Podman API.' }
    $remoteStore = $remote['store']?['graphRoot']
    if (-not $remoteStore -or $remoteStore -cne $info.store.graphRoot) {
        throw 'The Podman CLI and API socket use different container stores.'
    }
    [pscustomobject] @{
        Name = 'podman'; Executable = 'podman'; Arguments = @('--remote=false'); Endpoint = $endpoint
        Detail = "$($version['Version']), rootless, Podman API $($version['APIVersion']), $($info.host.networkBackend), $($info.store.graphDriverName)"
    }
}

# The engine a Docker selection means: the given context or host, else DOCKER_CONTEXT, DOCKER_HOST or the CLI's current
# context, which Docker Desktop names desktop-linux and serves on a named pipe on Windows.
function Resolve-DockerEndpoint([string] $Context, [string] $Endpoint) {
    if (-not (Get-Command docker -CommandType Application -ErrorAction SilentlyContinue)) { throw 'Docker CLI is not installed.' }
    if ($Context -and $Endpoint) { throw 'Choose a Docker context or host.' }
    if (-not $Context -and -not $Endpoint) {
        $Context = $env:DOCKER_CONTEXT
        if (-not $Context) { $Endpoint = $env:DOCKER_HOST }
        if (-not $Context -and -not $Endpoint) {
            $Context = & docker context show 2>$null
            if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the Docker context.' }
        }
    }
    if ($Context) {
        $Endpoint = & docker context inspect $Context --format '{{.Endpoints.docker.Host}}' 2>$null
        if ($LASTEXITCODE -ne 0) { throw "Could not inspect the selected Docker context $Context." }
    }
    if ($Endpoint -notmatch '^(npipe|unix)://') { throw 'Select a Docker context backed by a local named pipe or Unix socket.' }
    [pscustomobject] @{ Endpoint = $Endpoint; Source = $(if ($Context) { "context $Context" } else { 'explicit host' }) }
}

# docker version of that engine: its output, its errors and its exit code. Docker gives DOCKER_CONTEXT precedence over
# DOCKER_HOST and refuses an explicit host alongside it, so it is cleared for this probe and restored.
function Get-DockerVersion([string] $Endpoint, [string] $Format) {
    $previous = $env:DOCKER_CONTEXT
    try {
        $env:DOCKER_CONTEXT = $null
        $all = @(& docker --host $Endpoint version --format $Format 2>&1)
        $exitCode = $LASTEXITCODE
    } finally { $env:DOCKER_CONTEXT = $previous }
    $errors, $output = $all.Where({ $_ -is [Management.Automation.ErrorRecord] }, 'Split')
    [pscustomobject] @{ ExitCode = $exitCode; Output = ($output | Out-String).Trim(); Errors = @($errors | ForEach-Object { "$_" }) }
}

function Get-DockerRuntime([string] $Context, [string] $Endpoint) {
    $selected = Resolve-DockerEndpoint $Context $Endpoint
    $Endpoint = $selected.Endpoint
    $probe = Get-DockerVersion $Endpoint '{{json .Server}}'
    if ($probe.ExitCode -ne 0 -or -not $probe.Output) {
        # Docker's own reason: a stopped engine and one that denies this user need different fixes.
        $reason = $probe.Errors | Where-Object { $_ -match '\S' } | Select-Object -Last 1
        throw "Docker is unreachable at $Endpoint ($($selected.Source)). Start Docker Desktop or the Docker service.$(if ($reason) { " Docker reports: $($reason.Trim())" })"
    }
    $server = $probe.Output | ConvertFrom-Json -AsHashtable
    if (@($server['Components'] | Where-Object { $_['Name'] -match 'podman' }).Count -or ($server['Platform'] | ConvertTo-Json -Compress) -match 'podman') {
        throw 'The Docker endpoint belongs to Podman. Select VIETSTAR_CONTAINER_RUNTIME=podman.'
    }
    if ($server['Os'] -ne 'linux' -or $server['Version'] -notmatch '^(\d+)\.' -or [int] $Matches[1] -lt 28) {
        throw 'Use Docker Engine 28 or newer in Linux container mode.'
    }
    [pscustomobject] @{
        Name = 'docker'; Executable = 'docker'; Arguments = @('--host', $Endpoint); Endpoint = $Endpoint
        Detail = "$($server['Version']), Linux containers, API $($server['ApiVersion']), $($selected.Source) ($Endpoint)"
    }
}

function Resolve-ContainerRuntime([string] $DockerState, [string] $PodmanState, [string] $DockerContext, [string] $DockerEndpoint) {
    $choices = @(Get-RuntimeCandidates $DockerState $PodmanState)
    if ($choices.Count -gt 1 -and ($DockerContext -or $DockerEndpoint -or $env:DOCKER_CONTEXT -or $env:DOCKER_HOST)) {
        $choices = @('docker')
    }
    $errors = [Collections.Generic.List[string]]::new()
    foreach ($choice in $choices) {
        try {
            if ($choice -eq 'podman') { return Get-PodmanRuntime }
            return Get-DockerRuntime $DockerContext $DockerEndpoint
        } catch { $errors.Add("${choice}: $($_.Exception.Message)") }
    }
    throw ($errors -join ' | ')
}

# Podman's API expands CapDrop=ALL into the running engine's default bounding
# set. Declare that same set so Terraform can detect any later drift; the
# effective bounding set stays empty (checked after each start).
function Get-DefaultPodmanCapabilities([string] $Image) {
    $probe = Invoke-Docker create --network none --pull never --label 'io.vietstar-one.purpose=capability-probe' $Image
    try {
        $caps = Invoke-Docker container inspect --format '{{json .BoundingCaps}}' $probe | ConvertFrom-Json
        @($caps | Where-Object { $_ } | ForEach-Object { $_ -creplace '^CAP_', '' })
    } finally { Invoke-Docker rm $probe | Out-Null }
}

# The runtime an instance recorded (runtime.json), or $null without a record.
function Read-RuntimeRecord([string] $File) {
    if (-not (Test-Path -LiteralPath $File)) { return $null }
    # An empty file gives $null, which has no index.
    $record = Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable
    $name = "$(${record}?['runtime'])"
    if ($name -notin 'docker', 'podman') { throw "$File names runtime '$name'; expected docker or podman." }
    $name
}

function Use-ContainerRuntime($Runtime) {
    $script:containerExecutable = $Runtime.Executable
    $script:dockerArgs = $Runtime.Arguments
    if ($Runtime.Name -eq 'docker') { $env:DOCKER_CONTEXT = $null }
}
