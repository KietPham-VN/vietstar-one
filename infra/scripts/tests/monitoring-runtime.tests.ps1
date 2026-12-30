#Requires -Version 7.4
# Tests of the engine a monitoring stack runs on (infra/scripts/lib/monitoring-runtime.ps1): that of the stack it
# watches, a mismatch refused before anything changes. No engine: the records are files in a temporary directory.
# Run with: task test:scripts
[CmdletBinding()] param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/test-harness.ps1"
. "$PSScriptRoot/../lib/common.ps1"
. "$PSScriptRoot/../lib/container-runtime.ps1"
. "$PSScriptRoot/../lib/candidate-runtime.ps1"
. "$PSScriptRoot/../lib/monitoring-runtime.ps1"

$work = Join-Path ([IO.Path]::GetTempPath()) "vietstar-monitoring-runtime-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$own = Join-Path $work 'monitoring/stack'
$names = 'VIETSTAR_DEMO_STATE_DIR', 'VIETSTAR_CANDIDATE_STATE_DIR', 'VIETSTAR_CONTAINER_RUNTIME'
$saved = @{}
foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }

function Set-File([string] $Path, [string] $Text = '{}') {
    $file = Join-Path $work $Path
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $file) -Force
    Set-Content -LiteralPath $file -Value $Text
}
# A monitoring stack that exists: Terraform recorded something it created.
function Set-CreatedStack([string] $Variables) {
    Set-File 'monitoring/stack/terraform.tfstate' '{ "resources": [{ "mode": "data" }, { "mode": "managed" }] }'
    if ($Variables) { Set-File 'monitoring/stack/variables.tfvars.json' $Variables }
}
function Reset-Work { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue; $env:VIETSTAR_CONTAINER_RUNTIME = $null }

try {
    $env:VIETSTAR_DEMO_STATE_DIR = Join-Path $work 'demo'
    $env:VIETSTAR_CANDIDATE_STATE_DIR = Join-Path $work 'candidate'
    Reset-Work

    Test-Case 'the engine is the one the watched DEMO instance recorded' {
        Set-File 'demo/default/runtime.json' '{ "runtime": "podman" }'
        Set-File 'demo/check/runtime.json' '{ "runtime": "docker" }'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes) 'podman'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo-check' $own -Changes) 'docker'
    }

    Test-Case 'an instance from before the record is a Docker one, and one without any state is not guessed' {
        Reset-Work
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes) ''
        Set-File 'demo/default/settings.tfvars.json'
        Set-File 'demo/instances/check/terraform.tfstate'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes) 'docker'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo-check' $own -Changes) 'docker'
    }

    Test-Case 'a damaged record stops instead of falling back to an engine' {
        Reset-Work
        Set-File 'demo/default/runtime.json' '{ "runtime": "other" }'
        Assert-Fails { Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes } "*names runtime 'other'*"
        foreach ($empty in '', 'null') {
            Set-File 'demo/default/runtime.json' $empty
            Assert-Fails { Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes } "*runtime.json names runtime ''*"
        }
    }

    Test-Case 'a candidate runs where its state is; with state on both, the named one' {
        Reset-Work
        Set-File 'candidate-podman/terraform.tfstate'
        Set-File 'candidate-bench/terraform.tfstate'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-candidate' $own -Changes) 'podman'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-candidate-bench' $own -Changes) 'docker'
        Set-File 'candidate-bench-podman/terraform.tfstate'
        Assert-Fails { Get-MonitoringRuntimeChoice 'vietstar-candidate-bench' $own -Changes } '*Docker and Podman state*'
        $env:VIETSTAR_CONTAINER_RUNTIME = 'podman'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-candidate-bench' $own -Changes) 'podman'
    }

    Test-Case 'another engine named for a recorded instance is refused, for every action' {
        Reset-Work
        Set-File 'demo/default/runtime.json' '{ "runtime": "podman" }'
        $env:VIETSTAR_CONTAINER_RUNTIME = 'docker'
        foreach ($changes in $true, $false) {
            Assert-Fails { Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes:$changes } 'vietstar-one-demo runs on podman, and VIETSTAR_CONTAINER_RUNTIME=docker*Nothing was changed.'
        }
        $env:VIETSTAR_CONTAINER_RUNTIME = 'podman'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes) 'podman'
    }

    Test-Case 'a monitoring stack on another engine than the watched one is not changed, but still operated and removed' {
        Reset-Work
        Set-File 'demo/default/runtime.json' '{ "runtime": "podman" }'
        # From before the inputs named the engine.
        Set-CreatedStack '{ "watched": "vietstar-one-demo" }'
        Assert-Fails { Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes } '*runs on podman, but its monitoring stack was created on docker*monitoring:remove*Nothing was changed.'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own) 'docker'
    }

    Test-Case 'a stack is operated on its own engine once the watched instance is gone' {
        Reset-Work
        Set-CreatedStack '{ "container_runtime": "podman" }'
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo-check' $own) 'podman'
        Reset-Work
        Set-CreatedStack
        Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo-check' $own) 'docker'
    }

    Test-Case 'a first up that created nothing does not tie the stack to its engine' {
        # The inputs are written before Terraform starts; a state may follow that holds only what was read.
        foreach ($state in $null, '{ "resources": [] }', '{ "resources": [{ "mode": "data" }] }') {
            Reset-Work
            Set-File 'demo/default/runtime.json' '{ "runtime": "docker" }'
            Set-File 'monitoring/stack/variables.tfvars.json' '{ "container_runtime": "podman" }'
            if ($state) { Set-File 'monitoring/stack/terraform.tfstate' $state }
            Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes) 'docker'
        }
    }

    Test-Case 'a stack whose state is damaged or lost is still operated and removed on its own engine' {
        foreach ($state in $null, '{ "resources": []', '{ "resources": [] }') {
            Reset-Work
            Set-File 'demo/default/runtime.json' '{ "runtime": "docker" }'
            Set-File 'monitoring/stack/variables.tfvars.json' '{ "container_runtime": "podman" }'
            if ($state) { Set-File 'monitoring/stack/terraform.tfstate' $state }
            Assert-Equal (Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own) 'podman'
        }
        # A state that cannot be read was written by a stack: no change goes past it to the other engine.
        foreach ($damaged in '{ "resources": [', '', 'null') {
            Set-File 'monitoring/stack/terraform.tfstate' $damaged
            Assert-Fails { Get-MonitoringRuntimeChoice 'vietstar-one-demo' $own -Changes } '*its monitoring stack was created on podman*'
        }
    }

    Test-Case 'a command that waited for the lock does not go past a stack made on the other engine meanwhile' {
        foreach ($changes in $true, $false) {
            Reset-Work
            Assert-RuntimeStillRight @{ Name = 'podman' } 'vietstar-one-demo' $own -Changes:$changes
            Set-CreatedStack '{ "container_runtime": "docker" }'
            Assert-RuntimeStillRight @{ Name = 'docker' } 'vietstar-one-demo' $own -Changes:$changes
            Assert-Fails { Assert-RuntimeStillRight @{ Name = 'podman' } 'vietstar-one-demo' $own -Changes:$changes } '*was created on docker meanwhile*Nothing was changed.*'
        }
    }

    Test-Case 'the recorded engine is used or its absence said; the other one is never tried' {
        Reset-Work
        Set-File 'demo/default/runtime.json' '{ "runtime": "podman" }'
        function Get-PodmanRuntime { throw 'The rootless Podman socket is missing.' }
        function Get-DockerRuntime { throw 'Docker was asked.' }
        Assert-Fails { Resolve-MonitoringRuntime 'vietstar-one-demo' $own -Changes } '*needs podman: The rootless Podman socket is missing.*vietstar-docs:container-runtime#tasks-and-container-runtimes.'
        Set-File 'demo/default/runtime.json' '{ "runtime": "docker" }'
        Assert-Fails { Resolve-MonitoringRuntime 'vietstar-one-demo' $own -Changes } '*needs docker: Docker was asked.*'
    }

    Test-Case 'Podman gets its socket directory and capabilities' {
        $podman = @{ Name = 'podman'; Endpoint = 'unix:///run/user/1000/podman/podman.sock' }
        # Stands in for the engine: the image check calls the executable itself, and finds the image.
        function Test-Engine { $global:LASTEXITCODE = 0 }
        $containerExecutable, $dockerArgs = 'Test-Engine', @()
        function Invoke-Docker { throw "unexpected: $args" }
        function Get-DefaultPodmanCapabilities { 'CHOWN', 'KILL' }
        $variables = Get-MonitoringRuntimeVariables $podman
        Assert-Equal $variables.podman_socket_directory '/run/user/1000/podman'
        Assert-Equal ($variables.capabilities_to_drop -join ',') 'CHOWN,KILL'
        if ($variables.ContainsKey('docker_socket_group')) { throw 'Podman has no socket group.' }
    }

    Test-Case 'Docker keeps its inputs: no Podman socket, the default capabilities' {
        function stat { 988 }
        $variables = Get-MonitoringRuntimeVariables @{ Name = 'docker'; Endpoint = 'unix:///var/run/docker.sock' }
        Assert-Equal (($variables.Keys | Sort-Object) -join ',') $(if ($IsLinux) { 'container_runtime,docker_host,docker_socket_group' } else { 'container_runtime,docker_host' })
    }

    Test-Case 'plan and up stop on an engine that does not have the network of the watched stack' {
        $script:asked = ''
        function Test-Engine { $script:asked = "$args"; $global:LASTEXITCODE = [int] ("$args" -notmatch 'vietstar-one-demo-check-network\z') }
        $containerExecutable, $dockerArgs = 'Test-Engine', @('--url', 'unix:///selected.sock')
        Assert-Watched @{ Name = 'podman' } 'vietstar-one-demo-check'
        Assert-Equal $script:asked '--url unix:///selected.sock network inspect vietstar-one-demo-check-network'
        Assert-Fails { Assert-Watched @{ Name = 'podman' } 'vietstar-one-demo-other' } 'podman has no network vietstar-one-demo-other-network*Nothing was changed.'
    }
} finally {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Complete-TestRun
