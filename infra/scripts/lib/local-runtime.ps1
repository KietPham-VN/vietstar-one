# Keep Docker's existing local backend. Podman has a separate backend directory
# including generated paths, credentials, plans and the operation lock.
$localConfigDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../terraform/environments/local'))
$localPodmanDir = Join-Path $localConfigDir '.podman'

function Get-LocalSettings {
    $settingsFile = Join-Path $localConfigDir 'local.auto.tfvars.json'
    if (Test-Path -LiteralPath $settingsFile) {
        Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json -AsHashtable
    } else { @{} }
}

function Get-LocalDockerSelection {
    $settings = Get-LocalSettings
    ($settings['docker_context'] ?? $env:TF_VAR_docker_context), ($settings['docker_host'] ?? $env:TF_VAR_docker_host)
}

function Resolve-LocalRuntime {
    $context, $endpoint = Get-LocalDockerSelection
    Resolve-ContainerRuntime (Join-Path $localConfigDir 'terraform.tfstate') (Join-Path $localPodmanDir 'terraform.tfstate') $context $endpoint
}

# "<version> <os>" of the engine the local stack will use, empty when it does not answer. A selection that can never
# work (a remote context, an unknown one) is an error, not an engine to wait for. Docker Desktop's own contexts are
# unknown until it has started once, so those are worth the start and the wait.
function Get-LocalDockerVersion {
    $context, $endpoint = Get-LocalDockerSelection
    try { $selected = Resolve-DockerEndpoint $context $endpoint }
    catch { if ("$_" -match 'inspect the selected Docker context desktop-(linux|windows)\.$') { return '' } else { throw } }
    $probe = Get-DockerVersion $selected.Endpoint '{{.Server.Version}} {{.Server.Os}}'
    if ($probe.ExitCode -eq 0) { $probe.Output } else { '' }
}

function Get-LocalSecretDirectory([switch] $ResolveAmbiguous) {
    $choices = @(Get-RuntimeCandidates (Join-Path $localConfigDir 'terraform.tfstate') (Join-Path $localPodmanDir 'terraform.tfstate'))
    $selected = $choices[0]
    if ($ResolveAmbiguous -and $choices.Count -gt 1) { $selected = (Resolve-LocalRuntime).Name }
    elseif ($choices.Count -gt 1) {
        # Offline checks follow the secrets that sync already wrote, whichever engine it resolved.
        $synced = @($choices | Where-Object { Test-Path -LiteralPath (Join-Path $(if ($_ -eq 'podman') { $localPodmanDir } else { $localConfigDir }) 'secrets.json') })
        if ($synced.Count -eq 1) { $selected = $synced[0] }
    }
    if ($selected -eq 'podman') { return $localPodmanDir }
    $localConfigDir
}

function Set-LocalBackend($Runtime) {
    $script:localEnvironmentDir = $localConfigDir
    if ($Runtime.Name -eq 'docker' -and $env:TF_DATA_DIR -and
        [IO.Path]::GetFullPath($env:TF_DATA_DIR) -eq (Join-Path $localPodmanDir 'terraform-data')) {
        throw 'TF_DATA_DIR points to the Podman backend. Clear it before using Docker.'
    }
    if ($Runtime.Name -eq 'podman') {
        $script:localEnvironmentDir = $localPodmanDir
        $env:TF_DATA_DIR = Join-Path $localPodmanDir 'terraform-data'
        $env:TF_WORKSPACE = 'default'
    }
}
