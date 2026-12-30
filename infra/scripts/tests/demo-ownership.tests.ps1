#Requires -Version 7.4
# Tests which engine an action may run on (infra/scripts/demo/ownership.ps1):
# the class of every action, the proof that the selected engine holds the
# instance (the IDs in its Terraform state, not the endpoint's name), and
# that a guessed runtime is never acted on or recorded without that proof.
# The engines are stand-ins: no host here has two Docker engines. Removal:
# demo-removal.tests.ps1. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/container-runtime.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo ownership $([Guid]::NewGuid().ToString('N'))"
$scriptsDir = Join-Path $PSScriptRoot '..'
$Instance = 'verify'
$purpose = 'verify'
$prefix = 'vietstar-one-demo-verify'
$privateDir = Join-Path $scratch 'verify'
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$secretsFile = Join-Path $privateDir 'secrets.tfvars.json'
$demoDir = Join-Path $scratch 'terraform'
$ConfirmEngineReplaced = $false
. (Join-Path $PSScriptRoot '../demo/runtime.ps1')
. (Join-Path $PSScriptRoot '../demo/hardening.ps1')
$runtime = [pscustomobject] @{ Name = 'docker'; Endpoint = 'unix:///var/run/docker.sock'; Detail = 'test' }

function Write-PrivateJson([string] $File, $Value) { Set-Content -LiteralPath $File -Value ($Value | ConvertTo-Json -Depth 10) }
function Connect-StateBackend { }

# Engine A holds what Terraform created; engine B, of the same runtime, holds something else.
$state = @{ values = @{ root_module = @{
            resources = @(@{ type = 'docker_network'; mode = 'managed'; values = @{ id = 'net-a'; name = "$prefix-network" } }
                @{ type = 'docker_volume'; mode = 'managed'; values = @{ id = "$prefix-data"; name = "$prefix-data" } }
                @{ type = 'docker_network'; mode = 'data'; values = @{ id = 'net-host'; name = 'host' } })
            child_modules = @(@{ resources = @(@{ type = 'docker_image'; mode = 'managed'; values = @{ id = 'sha256:1'; name = 'caddy' } })
                    child_modules = @(@{ resources = @(@{ type = 'docker_container'; mode = 'managed'; values = @{ id = 'ctr-a'; name = "$prefix-app" } }) }) })
        } } }
$engineA = @{ container = @('ctr-a', 'ctr-other'); network = @('net-a', 'net-bridge'); volume = @("$prefix-data") }
$engineB = @{ container = @('ctr-b'); network = @('net-bridge-b'); volume = @() }
$script:engine = $engineA
$script:stateJson = $null
$script:workspaces = @('verify')
$script:terraformCalls = 0
function Invoke-Docker {
    if ($null -eq $script:engine) { throw 'Cannot connect to the Docker daemon.' }
    @($script:engine[$args[0]])
}
function terraform {
    $script:terraformCalls++
    $global:LASTEXITCODE = 0
    switch -Wildcard (@($args | Select-Object -Skip 1) -join ' ') {
        'workspace list' { '* default'; foreach ($name in $script:workspaces) { "  $name" } }
        'show -json' { $script:stateJson }
        default { throw "unexpected terraform $args" }
    }
}
function Reset-Instance {
    $script:engine = $engineA
    $script:stateJson = $state | ConvertTo-Json -Depth 12 -Compress
    $script:workspaces = @('verify')
    $script:terraformCalls = 0
    $script:runtimeUnverified = $null
    if (Test-Path -LiteralPath $privateDir) { Remove-Item -LiteralPath $privateDir -Recurse -Force }
    $null = New-Item -ItemType Directory -Path $privateDir -Force
}

try {
    Test-Case 'every action of demo.ps1 has a class' {
        Reset-Instance
        $expected = [ordered] @{
            read = 'validate', 'plan', 'status', 'outputs', 'logs', 'history', 'migrate-status', 'smoke', 'image-build', 'tailscale-status', 'tailscale-serve',
            'tailscale-stop', 'tailscale-doctor', 'tailscale-funnel'
            new = , 'init'
            change = 'up', 'stop', 'start', 'restart', 'bootstrap-admin', 'recover-admin', 'deploy', 'cleanup', 'backup', 'restore-verify', 'network-migrate'
            recovery = , 'rollback'
            destructive = 'remove-instance', 'restore', 'postgres-upgrade', 'postgres-rollback'
        }
        $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../demo.ps1') -Raw
        $actions = @([regex]::Matches([regex]::Match($source, '(?s)\[ValidateSet\((.*?)\)\]\s*\[string\] \$Action').Groups[1].Value, "'([a-z-]+)'") | ForEach-Object { $_.Groups[1].Value })
        if ($actions.Count -lt 30) { throw "Found only $($actions.Count) actions in demo.ps1." }
        foreach ($action in $actions) {
            $class = @($expected.Keys | Where-Object { $action -in $expected[$_] })
            if ($class.Count -ne 1) { throw "Action $action is in $($class.Count) classes of this test." }
            Assert-Equal "$action $(Get-ActionImpact $action)" "$action $($class[0])"
        }
        # init of an instance that exists may write its runtime record; an action nobody classified changes things.
        Set-Content -LiteralPath $settingsFile -Value '{}'
        Assert-Equal (Get-ActionImpact 'init') 'persist'
        Assert-Equal (Get-ActionImpact 'something-new') 'change'
    }

    Test-Case 'the state gives containers and networks by ID and volumes by name, from nested modules' {
        Assert-Equal (@(Get-StateObjects $state | ForEach-Object { "$($_.Kind)=$($_.Id)" } | Sort-Object) -join ' ') "container=ctr-a network=net-a volume=$prefix-data"
        Assert-Equal @(Get-StateObjects $null).Count 0
        Assert-Equal @(Get-StateObjects @{ format_version = '1.0' }).Count 0
    }

    Test-Case 'the engine that knows the state''s IDs holds the instance, under any endpoint alias' {
        foreach ($endpoint in 'unix:///var/run/docker.sock', 'unix:///run/docker.sock', 'npipe:////./pipe/docker_engine') {
            Reset-Instance
            $runtime = [pscustomobject] @{ Name = 'docker'; Endpoint = $endpoint }
            Assert-InstanceEngine
        }
    }

    Test-Case 'another engine of the same runtime is refused, with the endpoint and the way out' {
        Reset-Instance
        $script:engine = $engineB
        $runtime = [pscustomobject] @{ Name = 'docker'; Endpoint = 'unix:///run/b.sock' }
        Assert-Fails { Assert-InstanceEngine } "*docker at unix:///run/b.sock holds none of the 3 objects that the Terraform state of instance 'verify' records (*network $prefix-network*Select that engine*-ConfirmEngineReplaced*"
    }

    Test-Case 'a state that records only volumes proves no engine and locks no action out' {
        $volumes = @([pscustomobject] @{ Kind = 'volume'; Id = "$prefix-data"; Name = "$prefix-data" })
        $script:engine = @{ container = @('ctr-x'); network = @('net-x'); volume = @("$prefix-data") }
        Assert-Equal (Assert-EngineOwnership $volumes) 'none'
        Assert-Equal (Assert-EngineOwnership $volumes -Removal) 'none'
    }

    Test-Case 'a volume of the same name is no proof, an ID is, even when other objects are gone' {
        Reset-Instance
        $script:engine = @{ container = @(); network = @(); volume = @("$prefix-data") }
        Assert-Fails { Assert-InstanceEngine } '*holds none of the 3 objects*'
        # A container that was replaced or removed by hand: the network still identifies the engine.
        $script:engine = @{ container = @('ctr-new'); network = @('net-a'); volume = @() }
        Assert-InstanceEngine
        $evidence = Get-OwnershipEvidence @(Get-StateObjects $state) $script:engine @('ctr-a')
        Assert-Equal "$($evidence.Proof.Id) / $($evidence.Removed.Id) / $($evidence.Missing.Id)" "net-a / ctr-a / $prefix-data"
    }

    Test-Case 'an engine that cannot be asked is refused, not read as empty' {
        Reset-Instance
        $script:engine = $null
        Assert-Fails { Assert-InstanceEngine } "*Could not list the containers of docker at unix:///var/run/docker.sock*cannot be shown to hold instance 'verify'*Cannot connect*"
    }

    Test-Case 'an instance without a workspace or with an empty state has nothing to compare' {
        Reset-Instance
        $script:engine = $engineB
        $script:workspaces = @()
        Assert-InstanceEngine
        $script:workspaces = @('verify'); $script:stateJson = '{"format_version":"1.0"}'
        Assert-InstanceEngine
    }

    Test-Case '-ConfirmEngineReplaced continues on an engine without the objects, with a warning' {
        Reset-Instance
        $script:engine = $engineB
        $ConfirmEngineReplaced = $true
        $warned = @(Assert-InstanceEngine 3>&1)
        if ("$warned" -notlike '*holds none of the 3 objects*-ConfirmEngineReplaced*treated as gone*') { throw "No warning: $warned" }
    }

    Test-Case 'read actions and a new init run without the proof; changes, recovery and destructive actions need it' {
        Reset-Instance
        $script:engine = $engineB
        foreach ($action in 'status', 'logs', 'plan', 'smoke', 'history', 'tailscale-serve', 'init', 'remove-instance') { Assert-ActionEngine $action }
        Assert-Equal $script:terraformCalls 0
        foreach ($action in 'up', 'deploy', 'stop', 'backup', 'cleanup', 'rollback', 'restore', 'postgres-upgrade', 'postgres-rollback') {
            Assert-Fails { Assert-ActionEngine $action } '*holds none of the 3 objects*'
        }
        $script:engine = $engineA
        foreach ($action in 'up', 'deploy', 'rollback', 'restore') { Assert-ActionEngine $action }
    }

    Test-Case 'a guessed runtime is acted on only when the state proves the engine' {
        Reset-Instance
        $script:runtimeUnverified = "Instance 'verify' has no recorded runtime and it could not be confirmed that podman holds none of its objects: podman is installed but its engine is not available."
        Assert-ActionEngine 'deploy' 6> $null
        $script:engine = $engineB
        Assert-Fails { Assert-ActionEngine 'deploy' } '*holds none of the 3 objects*'
        $script:workspaces = @()
        Assert-Fails { Assert-ActionEngine 'rollback' } '*could not be confirmed that podman holds none*no Terraform state*Refusing to act on a guess*VIETSTAR_CONTAINER_RUNTIME=docker*'
        Assert-ActionEngine 'status'
    }

    Test-Case 'init of an existing instance touches it, and records its runtime, only on the proven engine' {
        # A legacy instance: settings, no runtime record and no engine metadata anywhere.
        Reset-Instance
        Set-Content -LiteralPath $settingsFile -Value '{}'
        $script:engine = $engineB
        Assert-Fails { Save-DemoRuntime 6> $null } '*holds none of the 3 objects*'
        $script:engine = $engineA
        $script:runtimeUnverified = 'The other engine could not be asked.'
        $script:workspaces = @()
        Assert-Fails { Save-DemoRuntime 6> $null } '*The other engine could not be asked.*no Terraform state*'
        if (Test-Path -LiteralPath (Get-DemoRuntimeFile)) { throw 'A guessed runtime was recorded.' }
        $script:workspaces = @('verify')
        Save-DemoRuntime 6> $null
        Assert-Equal (Read-DemoRuntimeRecord) 'docker'
        # Recorded: the record is written once, and init is still refused on another engine.
        $written = (Get-Item -LiteralPath (Get-DemoRuntimeFile)).LastWriteTimeUtc
        Save-DemoRuntime
        Assert-Equal (Get-Item -LiteralPath (Get-DemoRuntimeFile)).LastWriteTimeUtc $written
        $script:engine = $engineB
        Assert-Fails { Save-DemoRuntime } '*holds none of the 3 objects*'
        # An init that stopped after the record, before the secrets and settings: nothing to prove yet.
        Remove-Item -LiteralPath $settingsFile
        $script:terraformCalls = 0
        Save-DemoRuntime
        Assert-Equal $script:terraformCalls 0
    }

    Test-Case 'init of a new instance records its runtime at once' {
        Reset-Instance
        $script:engine = $engineB
        $runtime = [pscustomobject] @{ Name = 'podman'; Endpoint = 'unix:///run/user/1000/podman/podman.sock'; Detail = 'test' }
        Save-DemoRuntime 6> $null
        Assert-Equal (Read-DemoRuntimeRecord) 'podman'
        Assert-Equal $script:terraformCalls 0
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
