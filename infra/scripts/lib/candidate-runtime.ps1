# Requires common.ps1 and container-runtime.ps1.

# An instance's state directory on Docker; Podman's is the same with -podman behind it.
function Get-CandidateStateBase([string] $Instance) {
    $base = $env:VIETSTAR_CANDIDATE_STATE_DIR
    if (-not $base -and $IsWindows) { $base = [Environment]::GetEnvironmentVariable('VIETSTAR_CANDIDATE_STATE_DIR', 'User') }
    if (-not $base) { $base = Join-Path ([IO.Path]::GetDirectoryName((Resolve-DemoStateBase))) 'candidate' }
    if ($Instance -ne 'default') { $base = "$($base.TrimEnd('\', '/'))-$Instance" }
    $base = [IO.Path]::GetFullPath($base)
    if ((Split-Path -Leaf $base) -like '*-podman') { throw 'The -podman state suffix is reserved for the runtime selector.' }
    $base
}

# Resolve the candidate independently from the DEV workspace.
function Resolve-CandidateTarget([string] $Instance = $(if ($env:VIETSTAR_CANDIDATE_INSTANCE) { $env:VIETSTAR_CANDIDATE_INSTANCE } else { 'default' })) {
    if ($Instance -cnotmatch '\A[a-z0-9]+\z') { throw "The candidate instance name '$Instance' must be lower-case letters and digits only." }
    $named = $Instance -ne 'default'
    $base = Get-CandidateStateBase $Instance
    $runtime = Resolve-ContainerRuntime (Join-Path $base 'terraform.tfstate') (Join-Path "$base-podman" 'terraform.tfstate') `
        $env:TF_VAR_docker_context $env:TF_VAR_docker_host
    [pscustomobject] @{
        Runtime = $runtime
        StateBase = if ($runtime.Name -eq 'podman') { "$base-podman" } else { $base }
        Prefix = if ($named) { "vietstar-candidate-$Instance" } else { 'vietstar-candidate' }
        PublicHost = if ($named) { "$Instance.candidate.vietstar.test" } else { 'candidate.vietstar.test' }
        HttpsPort = if ($named) { 18444 } else { 18443 }
    }
}
