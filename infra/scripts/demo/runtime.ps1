# Container runtime and object ownership of a DEMO instance. Dot-sourced by
# infra/scripts/demo.ps1 after lib/common.ps1 and lib/container-runtime.ps1;
# reads the script's $Instance, $prefix, $privateDir, $settingsFile and $secretsFile.
#
# ADR 0017: Docker Desktop on Windows, rootless Podman by default on Linux,
# Docker Engine on Linux when selected (VIETSTAR_CONTAINER_RUNTIME=docker) or
# when a Docker host or context is configured. init records the choice in
# <instance>/runtime.json and it never changes afterwards: each runtime has its
# own volumes, and the instance's Terraform state describes one engine's
# objects. An instance initialized before the record existed is a Docker one.
# The record names the family; which engine of it holds the instance is
# proven from the Terraform state (demo/ownership.ps1).

$runtime = $null
$podmanCapabilities = $null

function Get-DemoRuntimeFile { Join-Path $privateDir 'runtime.json' }

function Read-DemoRuntimeRecord {
    $file = Get-DemoRuntimeFile
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    $name = "$((Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable)['runtime'])"
    if ($name -notin 'docker', 'podman') { throw "$file names runtime '$name'; expected docker or podman." }
    $name
}

# The runtime an instance uses. Recorded: that one, and an explicit different
# choice is refused. Initialized without a record: Docker, the only runtime
# DEMO had then. New: the explicit choice, or the platform default.
function Get-DemoRuntimeChoice([string] $Recorded, [bool] $Initialized, [string] $Preference, [bool] $DockerConfigured, [bool] $Linux = $IsLinux) {
    if ($Recorded) {
        if ($Preference -ne 'auto' -and $Preference -cne $Recorded) {
            throw "Instance '$Instance' runs on $Recorded (recorded at init). VIETSTAR_CONTAINER_RUNTIME=$Preference would switch it to another engine's volumes and state; unset it (docs/deployment/demo.md#container-runtime)."
        }
        return $Recorded
    }
    if ($Initialized) {
        if ($Preference -eq 'podman') {
            throw "Instance '$Instance' was initialized before runtimes were recorded, so it runs on Docker. It cannot switch to Podman (docs/deployment/demo.md#container-runtime)."
        }
        return 'docker'
    }
    if ($Preference -ne 'auto') { return $Preference }
    if (-not $Linux -or $DockerConfigured) { return 'docker' }
    # A new Linux instance tries rootless Podman first, then Docker (ADR 0017).
    'podman', 'docker'
}

# What the other runtime holds of this instance, asked while the runtime is
# not recorded: objects in both engines mean that nobody can tell which one
# the state describes. State is present or absent only when the engine
# answered (or cannot exist here); unknown means the check itself failed, which
# never counts as proof that the engine holds nothing.
function Find-ForeignRuntimeObjects([string] $Chosen) {
    $other = if ($Chosen -eq 'podman') { 'docker' } else { 'podman' }
    $result = { param($State, $Reason, $Objects = @()) [pscustomobject] @{ Runtime = $other; State = $State; Reason = $Reason; Objects = @($Objects) } }
    if ($other -eq 'podman' -and -not $IsLinux) { return & $result absent 'rootless Podman is not supported on this platform' }
    if (-not (Get-Command $other -CommandType Application -ErrorAction SilentlyContinue)) { return & $result absent "$other is not installed" }
    $base = @(if ($other -eq 'podman') { '--remote=false' })
    $probe = if ($other -eq 'podman') { Invoke-NativeCapture podman ($base + @('info', '--format', '{{.Host.Security.Rootless}}')) }
    else { Invoke-NativeCapture docker @('version', '--format', '{{.Server.Version}}') }
    if ($probe.ExitCode -ne 0) {
        $detail = "exit $($probe.ExitCode): $(($probe.Errors + $probe.Output) -join ' ')".Trim()
        $why = if ("$detail" -match 'permission denied') { 'its endpoint is not accessible' } else { 'its engine is not available' }
        return & $result unknown "$other is installed but $why ($detail)"
    }
    $found = [Collections.Generic.List[string]]::new()
    foreach ($kind in 'container', 'volume') {
        $listArgs = $base + @($kind, 'ls', '--quiet', '--filter', "label=io.vietstar-one.instance=$prefix") + @(if ($kind -eq 'container') { '--all' })
        $list = Invoke-NativeCapture $other $listArgs
        if ($list.ExitCode -ne 0) {
            # Objects already found prove the instance is there; a later failure cannot undo that.
            if ($found.Count) { return & $result present "$other holds $($found.Count) object(s) of $prefix (listing its $($kind)s then failed)" $found }
            return & $result unknown "$other could not list its $($kind)s (exit $($list.ExitCode): $($list.Errors -join ' '))"
        }
        foreach ($id in @($list.Output | Where-Object { $_ })) { $found.Add("$kind $id") }
    }
    if ($found.Count) { & $result present "$other holds $($found.Count) object(s) of $prefix" $found } else { & $result absent "$other holds no object of $prefix" }
}

# An instance is initialized once init has written its secrets or settings.
# init writes the runtime record before either (Invoke-Init), so an instance
# with one of them and no record predates the record: a Docker instance.
function Test-DemoInitialized { (Test-Path -LiteralPath $settingsFile) -or (Test-Path -LiteralPath $secretsFile) }

# $Impact is the action's (Get-ActionImpact). When the other engine of an
# unrecorded instance cannot be asked, the choice is a guess: read actions
# and a new instance's init continue with a warning, every other action
# continues only once the Terraform state proves the chosen engine
# (Assert-EngineOwnership reads $runtimeUnverified).
function Select-ContainerRuntime([string] $Impact = 'read') {
    $script:runtimeUnverified = $null
    $recorded = Read-DemoRuntimeRecord
    $preference = Get-ContainerRuntimePreference
    $choices = @(Get-DemoRuntimeChoice $recorded (Test-DemoInitialized) $preference ([bool] ($env:DOCKER_HOST -or $env:DOCKER_CONTEXT)))
    $errors = [Collections.Generic.List[string]]::new()
    $script:runtime = $null
    foreach ($choice in $choices) {
        try { $script:runtime = if ($choice -eq 'podman') { Get-PodmanRuntime } else { Get-DockerRuntime }; break }
        catch { $errors.Add("$($choice): $($_.Exception.Message)") }
    }
    if (-not $script:runtime) { throw ($errors -join ' | ') }
    $name = $script:runtime.Name
    if (-not $recorded -and $preference -eq 'auto') {
        $foreign = Find-ForeignRuntimeObjects $name
        if ($foreign.State -eq 'present') {
            throw "Instance '$Instance' has no recorded runtime, and both engines hold objects of $prefix ($($foreign.Reason); chosen: $name). Refusing to guess: set VIETSTAR_CONTAINER_RUNTIME to the engine whose volumes hold the instance's data."
        }
        if ($foreign.State -eq 'unknown') {
            $message = "Instance '$Instance' has no recorded runtime and it could not be confirmed that $($foreign.Runtime) holds none of its objects: $($foreign.Reason)."
            if ($Impact -in 'read', 'new') { Write-Warning "$message Continuing with $name." } else { $script:runtimeUnverified = $message }
        }
    }
    Use-ContainerRuntime $script:runtime
    $script:dockerHost = $script:runtime.Endpoint
    if ($name -eq 'docker') { $env:DOCKER_HOST = $script:runtime.Endpoint }
}

# The first step of init. An existing instance, recorded or not, is touched
# only on the engine that its Terraform state proves: init rewrites its
# settings, may generate credentials, and writes the record once, never from
# a guess that would then be permanent.
function Save-DemoRuntime {
    if (Test-DemoInitialized) { Connect-StateBackend; Assert-InstanceEngine }
    if (Read-DemoRuntimeRecord) { return }
    Write-PrivateJson (Get-DemoRuntimeFile) ([ordered] @{ runtime = $runtime.Name })
    Write-Host "Instance '$Instance' runs on $($runtime.Name) ($($runtime.Detail))."
}

# Terraform inputs that depend on the runtime (environments/demo/variables.tf).
function Get-RuntimeVarArgs {
    $varArgs = @("-var=container_runtime=$($runtime.Name)")
    if ($runtime.Name -eq 'podman') {
        if ($null -eq $script:podmanCapabilities) {
            $pause = Resolve-ContainerImage $pinnedImages.pause
            & $containerExecutable @dockerArgs image inspect $pause 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) { Invoke-Docker pull --quiet $pause | Out-Null }
            $script:podmanCapabilities = @(Get-DefaultPodmanCapabilities $pause)
        }
        $varArgs += "-var=capabilities_to_drop=$(ConvertTo-Json -InputObject $script:podmanCapabilities -Compress)"
    }
    $varArgs
}

# --- Engine ownership and action classes: demo/ownership.ps1. Removing a verification instance: demo/removal.ps1

. (Join-Path $scriptsDir 'demo/ownership.ps1')
. (Join-Path $scriptsDir 'demo/removal.ps1')
