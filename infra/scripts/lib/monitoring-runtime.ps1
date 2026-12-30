# The container runtime of a monitoring stack: the one that holds the stack it watches (ADR 0017), since its collector
# joins that stack's network and reads that engine. Dot-source it after common.ps1, container-runtime.ps1 and
# candidate-runtime.ps1.

# What a DEMO instance recorded at init, or the engine that holds a candidate's Terraform state. An instance from
# before the record is a Docker one (demo/runtime.ps1); $null: this machine has no state of the watched stack.
function Get-WatchedRuntime([string] $Watch) {
    if ($Watch -match '\Avietstar-candidate(?:-(?<name>.+))?\z') {
        $base = Get-CandidateStateBase ($Matches['name'] ?? 'default')
        $held = @(@{ docker = $base; podman = "$base-podman" }.GetEnumerator() |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.Value 'terraform.tfstate') } | ForEach-Object Key)
        if ($held.Count -lt 2) { return $held | Select-Object -First 1 }
        $choice = Get-ContainerRuntimePreference
        if ($choice -eq 'auto') { throw "$Watch has Docker and Podman state. Set VIETSTAR_CONTAINER_RUNTIME to the one to watch." }
        return $choice
    }
    $instance = if ($Watch -eq 'vietstar-one-demo') { 'default' } else { $Watch -replace '\Avietstar-one-demo-' }
    $base = Resolve-DemoStateBase
    $directory = Join-Path $base $instance
    $recorded = Read-RuntimeRecord (Join-Path $directory 'runtime.json')
    if ($recorded) { return $recorded }
    $state = if ($instance -eq 'default') { Join-Path $directory 'terraform.tfstate' } else { Join-Path $base "instances/$instance/terraform.tfstate" }
    if ((Test-Path -LiteralPath (Join-Path $directory 'settings.tfvars.json')) -or (Test-Path -LiteralPath $state)) { return 'docker' }
}

# Whether Terraform created anything of the stack. A state that cannot be read, an empty file included, counts as
# created: something wrote it.
function Test-StackCreated([string] $StateFile) {
    if (-not (Test-Path -LiteralPath $StateFile)) { return $false }
    try { $state = Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json -AsHashtable } catch { return $true }
    if ($null -eq $state) { return $true }
    [bool] @($state['resources'] | Where-Object { $_ -and $_['mode'] -eq 'managed' })
}

# The engine that holds the monitoring stack itself, from the inputs of its last up; one from before them is Docker's.
# $null: there is no such stack. The inputs are written before Terraform starts, and a first up can fail without creating
# anything: for -Changes (plan, up) they alone do not prove a stack. Every other action follows them, so that a stack
# whose state is damaged or lost is still looked for, and removed, where it was made.
function Get-MonitoringRuntimeRecord([string] $StateDirectory, [switch] $Changes) {
    $state = Join-Path $StateDirectory 'terraform.tfstate'
    $inputs = Join-Path $StateDirectory 'variables.tfvars.json'
    if ($Changes -and -not (Test-StackCreated $state)) { return }
    if (Test-Path -LiteralPath $inputs) { return (Get-Content -LiteralPath $inputs -Raw | ConvertFrom-Json -AsHashtable)['container_runtime'] ?? 'docker' }
    if (Test-StackCreated $state) { 'docker' }
}

# docker, podman, or $null when nothing is recorded. An existing stack is operated where it is, also once the watched
# one is gone; -Changes (plan, up) needs both on one engine.
function Get-MonitoringRuntimeChoice([string] $Watch, [string] $StateDirectory, [switch] $Changes) {
    $own = Get-MonitoringRuntimeRecord $StateDirectory -Changes:$Changes
    $watched = if ($Changes -or -not $own) { Get-WatchedRuntime $Watch }
    if ($own -and $watched -and $own -cne $watched) {
        throw "$Watch runs on $watched, but its monitoring stack was created on $own. Remove that one first (task monitoring:remove -- -Confirm deletes what it collected), then run task monitoring:up. Nothing was changed."
    }
    $recorded = if ($own) { $own } else { $watched }
    $preference = Get-ContainerRuntimePreference
    if ($recorded -and $preference -ne 'auto' -and $preference -cne $recorded) {
        throw "$(if ($own) { "The monitoring stack of $Watch" } else { $Watch }) runs on $recorded, and VIETSTAR_CONTAINER_RUNTIME=$preference selects another engine. Unset it. Nothing was changed."
    }
    $recorded
}

# Inside the lock of plan, up and remove: the engine was chosen before it, and another up may have made the stack on the
# other one since.
function Assert-RuntimeStillRight($Runtime, [string] $Watch, [string] $StateDirectory, [switch] $Changes) {
    $choice = Get-MonitoringRuntimeChoice $Watch $StateDirectory -Changes:$Changes
    if ($choice -and $choice -cne $Runtime.Name) { throw "The monitoring stack of $Watch was created on $choice meanwhile, and this command chose $($Runtime.Name). Nothing was changed. Repeat it." }
}

function Resolve-MonitoringRuntime([string] $Watch, [string] $StateDirectory, [switch] $Changes) {
    $choice = Get-MonitoringRuntimeChoice $Watch $StateDirectory -Changes:$Changes
    try {
        if ($choice -eq 'podman') { return Get-PodmanRuntime }
        if ($choice -eq 'docker') { return Get-DockerRuntime }
        Resolve-ContainerRuntime
    } catch {
        throw "The monitoring stack of $Watch needs $(if ($choice) { $choice } else { 'Docker, or rootless Podman on Linux' }): $($_.Exception.Message) See vietstar-docs:container-runtime#tasks-and-container-runtimes."
    }
}

# Before plan and up write anything: this engine has the network of the watched stack. The only guard where nothing was
# recorded and the engine is a guess.
function Assert-Watched($Runtime, [string] $Watch) {
    & $containerExecutable @dockerArgs network inspect "$Watch-network" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "$($Runtime.Name) has no network $Watch-network: $Watch was not created there. Nothing was changed." }
}

# Terraform inputs that depend on the runtime (environments/monitoring/variables.tf).
function Get-MonitoringRuntimeVariables($Runtime) {
    $variables = @{ container_runtime = $Runtime.Name; docker_host = $Runtime.Endpoint }
    if ($Runtime.Name -eq 'podman') {
        # A path of the engine's Linux, whatever this runs on: Split-Path would write it the Windows way there.
        $variables['podman_socket_directory'] = $Runtime.Endpoint -replace '\Aunix://|/[^/]+\z'
        $pause = Resolve-ContainerImage $pinnedImages.pause
        & $containerExecutable @dockerArgs image inspect $pause 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { Invoke-Docker pull --quiet $pause | Out-Null }
        $variables['capabilities_to_drop'] = @(Get-DefaultPodmanCapabilities $pause)
    } elseif ($IsLinux) { $variables['docker_socket_group'] = [int] (& stat -c '%g' /var/run/docker.sock) }
    $variables
}
