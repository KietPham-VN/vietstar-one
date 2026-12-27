#Requires -Version 7.4
# Tests the DEMO container runtime record, instance-scoped removal and the
# effective hardening comparison (infra/scripts/demo/runtime.ps1,
# demo/hardening.ps1; ADR 0017) without a container engine. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
. (Join-Path $PSScriptRoot '../lib/container-runtime.ps1')

function Write-PrivateJson([string] $File, $Value) { Set-Content -LiteralPath $File -Value ($Value | ConvertTo-Json -Depth 10) }
function Assert-Equal($Actual, $Expected) { if ("$Actual" -cne "$Expected") { throw "Expected '$Expected', got '$Actual'." } }
function Assert-Fails([scriptblock] $Action, [string] $Pattern) {
    try { $null = & $Action } catch {
        if ($_.Exception.Message -like $Pattern) { return }
        throw "Failed with '$($_.Exception.Message)', expected '$Pattern'."
    }
    throw "Expected a failure matching '$Pattern'."
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo runtime $([Guid]::NewGuid().ToString('N'))"
$Instance = 'verify'
$prefix = 'vietstar-one-demo-verify'
$privateDir = Join-Path $scratch 'verify'
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
. (Join-Path $PSScriptRoot '../demo/runtime.ps1')
. (Join-Path $PSScriptRoot '../demo/hardening.ps1')
$savedPath = $env:PATH
try {
    $null = New-Item -ItemType Directory -Path $privateDir -Force

    Test-Case 'a new instance takes the platform default unless Docker is configured' {
        Assert-Equal ((Get-DemoRuntimeChoice $null $false 'auto' $false $true) -join ',') 'podman,docker'
        Assert-Equal (Get-DemoRuntimeChoice $null $false 'auto' $true $true) 'docker'
        Assert-Equal (Get-DemoRuntimeChoice $null $false 'auto' $false $false) 'docker'
        Assert-Equal (Get-DemoRuntimeChoice $null $false 'docker' $false $true) 'docker'
        Assert-Equal (Get-DemoRuntimeChoice $null $false 'podman' $false $true) 'podman'
    }

    Test-Case 'an instance initialized before the record stays on Docker' {
        Assert-Equal (Get-DemoRuntimeChoice $null $true 'auto' $false $true) 'docker'
        Assert-Equal (Get-DemoRuntimeChoice $null $true 'docker' $false $true) 'docker'
        Assert-Fails { Get-DemoRuntimeChoice $null $true 'podman' $false $true } '*initialized before runtimes were recorded*'
    }

    Test-Case 'a recorded runtime is kept and an explicit switch is refused' {
        Assert-Equal (Get-DemoRuntimeChoice 'podman' $true 'auto' $true $true) 'podman'
        Assert-Equal (Get-DemoRuntimeChoice 'docker' $true 'auto' $false $true) 'docker'
        Assert-Fails { Get-DemoRuntimeChoice 'podman' $true 'docker' $false $true } '*runs on podman*would switch it*'
        Assert-Fails { Get-DemoRuntimeChoice 'docker' $true 'podman' $false $false } '*runs on docker*'
    }

    Test-Case 'the record is written once and an invalid record is refused' {
        $runtime = [pscustomobject] @{ Name = 'podman'; Detail = 'test' }
        Save-DemoRuntime
        Assert-Equal (Read-DemoRuntimeRecord) 'podman'
        $runtime = [pscustomobject] @{ Name = 'docker'; Detail = 'test' }
        Save-DemoRuntime
        Assert-Equal (Read-DemoRuntimeRecord) 'podman'
        Set-Content -LiteralPath (Get-DemoRuntimeFile) -Value '{"runtime":"lxc"}'
        Assert-Fails { Read-DemoRuntimeRecord } "*runtime 'lxc'*"
        Remove-Item -LiteralPath (Get-DemoRuntimeFile)
    }

    Test-Case 'native output and diagnostics are kept apart with the exit code' {
        $result = Invoke-NativeCapture 'pwsh' @('-NoProfile', '-Command', "[Console]::Out.WriteLine('blue'); [Console]::Error.WriteLine('level=warning msg=oom_score_adj'); exit 3")
        Assert-Equal $result.ExitCode 3
        Assert-Equal ($result.Output -join '|') 'blue'
        Assert-Equal ($result.Errors -join '|') 'level=warning msg=oom_score_adj'
    }

    $pod = @{ Id = 'a1b2c3d4e5f6a7b8c9d0'; Name = "$prefix-app"; NetworkMode = 'bridge'; Mounts = @() }
    $garage = @{ Id = 'ffff0000aaaa'; Name = "/$prefix-garage"; NetworkMode = "container:$($pod.Id)"; Mounts = @(@{ Type = 'volume'; Name = "$prefix-garage-data" }) }
    $server = @{ Id = 'eeee1111bbbb'; Name = "$prefix-server-blue"; NetworkMode = 'container:a1b2c3d4e5f6'; Mounts = @() }
    $caddy = @{ Id = 'dddd2222cccc'; Name = "$prefix-caddy"; NetworkMode = 'bridge'; Mounts = @() }

    Test-Case 'containers that join the pod are removed before it' {
        $order = @(Get-InstanceRemovalOrder @($pod, $garage, $server, $caddy) @() @("$prefix-garage-data"))
        Assert-Equal $order.Count 4
        if ([array]::IndexOf($order, "$prefix-app") -lt [array]::IndexOf($order, "$prefix-garage") -or
            [array]::IndexOf($order, "$prefix-app") -lt [array]::IndexOf($order, "$prefix-server-blue")) { throw "Pod removed too early: $($order -join ', ')" }
    }

    Test-Case 'a container of another instance joining this one refuses the removal' {
        $foreign = @{ Id = '999988887777'; Name = 'vietstar-candidate-garage'; NetworkMode = "container:$($pod.Id)"; Mounts = @() }
        Assert-Fails { Get-InstanceRemovalOrder @($pod, $caddy) @($foreign) @() } '*vietstar-candidate-garage, which is not part of it, joins*'
        $byName = @{ Id = '999988887776'; Name = 'other'; NetworkMode = "container:$prefix-app"; Mounts = @() }
        Assert-Fails { Get-InstanceRemovalOrder @($pod) @($byName) @() } '*other, which is not part of it*'
        $shortId = @{ Id = '999988887775'; Name = 'short'; NetworkMode = 'container:a1b2c3d4e5f6'; Mounts = @() }
        Assert-Fails { Get-InstanceRemovalOrder @($pod) @($shortId) @() } '*short, which is not part of it*'
    }

    Test-Case 'a name that only starts like an instance container does not refuse the removal' {
        $lookalike = @{ Id = '999988887773'; Name = 'other'; NetworkMode = "container:$prefix-ap"; Mounts = @() }
        Assert-Equal (@(Get-InstanceRemovalOrder @($pod) @($lookalike) @()).Count) 1
    }

    Test-Case 'a container of another instance using a volume refuses the removal' {
        $foreign = @{ Id = '999988887774'; Name = 'vietstar-one-probe-garage'; NetworkMode = 'bridge'; Mounts = @(@{ Type = 'volume'; Name = "$prefix-garage-data" }) }
        Assert-Fails { Get-InstanceRemovalOrder @($pod, $garage) @($foreign) @("$prefix-garage-data") } '*mounts volume vietstar-one-demo-verify-garage-data*'
    }

    Test-Case 'unrelated containers on the host do not block the removal' {
        $unrelated = @{ Id = '123412341234'; Name = 'vietstar-candidate-app'; NetworkMode = 'bridge'; Mounts = @(@{ Type = 'volume'; Name = 'vietstar-candidate-garage-data' }) }
        $joinsUnrelated = @{ Id = '432143214321'; Name = 'vietstar-candidate-server'; NetworkMode = 'container:123412341234'; Mounts = @() }
        Assert-Equal (@(Get-InstanceRemovalOrder @($pod, $garage) @($unrelated, $joinsUnrelated) @("$prefix-garage-data")).Count) 2
    }

    Test-Case 'a dependency cycle is refused' {
        $a = @{ Id = 'aaaaaaaaaaaa1'; Name = 'a'; NetworkMode = 'container:b'; Mounts = @() }
        $b = @{ Id = 'bbbbbbbbbbbb1'; Name = 'b'; NetworkMode = 'container:a'; Mounts = @() }
        Assert-Fails { Get-InstanceRemovalOrder @($a, $b) @() @() } '*cycle*'
    }

    Test-Case 'labels other than the verification instance refuse the removal' {
        Assert-InstanceLabels @{ Name = 'x'; Labels = @{ 'io.vietstar-one.instance' = $prefix; 'io.vietstar-one.purpose' = 'verify' } }
        Assert-Fails { Assert-InstanceLabels @{ Name = 'vietstar-one-demo-app'; Labels = @{ 'io.vietstar-one.instance' = 'vietstar-one-demo'; 'io.vietstar-one.purpose' = 'demo' } } } '*Refusing to remove vietstar-one-demo-app*'
        Assert-Fails { Assert-InstanceLabels @{ Name = 'bare'; Labels = $null } } '*Refusing to remove bare*'
    }

    $declared = @{
        name = "$prefix-server-blue"; capabilities = @(@{ drop = @('ALL') }); read_only = $true; user = '1654:1654'; memory = 256
        security_opts = @('no-new-privileges:true'); ports = @(); log_driver = 'local'
    }
    $docker = @{ Name = "/$prefix-server-blue"; Privileged = $false; CapAdd = $null; CapDrop = @('ALL'); ReadonlyRootfs = $true; User = '1654:1654'
        Memory = 268435456; SecurityOpt = @('no-new-privileges:true'); PortBindings = @{}; LogType = 'local' }

    Test-Case 'matching Docker hardening has no finding' {
        Assert-Equal (@(Get-HardeningFindings $declared $docker 'docker').Count) 0
    }

    Test-Case 'Docker hardening differences are each reported' {
        $weak = $docker.Clone()
        $weak.CapDrop = @('NET_RAW'); $weak.ReadonlyRootfs = $false; $weak.User = 'root'; $weak.Memory = 0; $weak.SecurityOpt = @(); $weak.Privileged = $true
        $weak.CapAdd = @('SYS_ADMIN'); $weak.LogType = 'json-file'
        $findings = @(Get-HardeningFindings $declared $weak 'docker') -join '; '
        foreach ($expected in 'runs privileged', 'adds capabilities SYS_ADMIN', 'does not drop ALL', 'writable root', "runs as 'root'", 'memory limit 0', 'lacks no-new-privileges', 'logs with json-file') {
            if (-not $findings.Contains($expected)) { throw "Missing '$expected' in: $findings" }
        }
    }

    Test-Case 'Podman hardening is judged by the effective bounding set' {
        $podDeclared = $declared.Clone(); $podDeclared.capabilities = @(@{ drop = @('CHOWN', 'KILL') }); $podDeclared.security_opts = @('no-new-privileges'); $podDeclared.log_driver = 'journald'
        $podman = $docker.Clone(); $podman.CapDrop = @('CAP_CHOWN', 'CAP_KILL'); $podman.SecurityOpt = @('no-new-privileges'); $podman.LogType = 'journald'; $podman.BoundingCaps = @()
        Assert-Equal (@(Get-HardeningFindings $podDeclared $podman 'podman').Count) 0
        $podman.BoundingCaps = @('CAP_NET_BIND_SERVICE')
        Assert-Equal (@(Get-HardeningFindings $podDeclared $podman 'podman') -join '') "$prefix-server-blue keeps capabilities CAP_NET_BIND_SERVICE"
    }

    Test-Case 'only the declared loopback address may publish ports' {
        $edge = @{ name = "$prefix-caddy"; capabilities = @(); ports = @(@{ ip = '127.0.0.1'; external = 18090 }) }
        $bound = @{ Name = "$prefix-caddy"; Privileged = $false; CapAdd = @(); CapDrop = @(); PortBindings = @{ '8080/tcp' = @(@{ HostIp = '127.0.0.1'; HostPort = '18090' }) } }
        Assert-Equal (@(Get-HardeningFindings $edge $bound 'podman').Count) 0
        $bound.PortBindings['8081/tcp'] = @(@{ HostIp = ''; HostPort = '18091' })
        Assert-Equal (@(Get-HardeningFindings $edge $bound 'podman') -join '') "$prefix-caddy publishes 8081/tcp on ''"
    }

    Test-Case 'declared containers are found in nested modules' {
        $state = @{ values = @{ root_module = @{
                    resources = @(@{ type = 'docker_container'; mode = 'managed'; values = @{ name = 'pod' } }, @{ type = 'docker_image'; mode = 'managed'; values = @{ name = 'img' } })
                    child_modules = @(@{ resources = @(); child_modules = @(@{ resources = @(@{ type = 'docker_container'; mode = 'managed'; values = @{ name = 'server' } }) }) })
                } } }
        Assert-Equal ((Get-DeclaredContainers $state).Keys | Sort-Object) 'pod server'
    }

    if ($IsLinux) {
        $bin = Join-Path $scratch 'bin'
        $null = New-Item -ItemType Directory -Path $bin
        $fake = Join-Path $bin 'podman'
        $script = @'
#!/bin/sh
case "$*" in
  *"label=io.vietstar-one.instance=vietstar-one-demo-verify"*) [ "$2" = container ] && echo 0123abcd ;;
esac
exit 0
'@
        Set-Content -LiteralPath $fake -Value ($script -replace "\r\n", "`n")
        [IO.File]::SetUnixFileMode($fake, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
        $env:PATH = "$bin$([IO.Path]::PathSeparator)$savedPath"
        Test-Case 'objects of the instance in the other engine are found' {
            Assert-Equal ((Find-ForeignRuntimeObjects 'docker') -join ',') 'container 0123abcd'
        }
        Test-Case 'a new Linux instance falls back to Docker when Podman is unavailable' {
            $env:VIETSTAR_CONTAINER_RUNTIME = 'auto'
            function Get-PodmanRuntime { throw 'The rootless Podman socket is missing.' }
            function Get-DockerRuntime { [pscustomobject] @{ Name = 'docker'; Executable = 'docker'; Arguments = @(); Endpoint = 'unix:///fake.sock' } }
            function Find-ForeignRuntimeObjects { @() }
            # A configured Docker host or context pins Docker, so neither may be set here.
            $saved = $env:DOCKER_HOST, $env:DOCKER_CONTEXT
            try {
                $env:DOCKER_HOST = $null; $env:DOCKER_CONTEXT = $null
                Select-ContainerRuntime
                Assert-Equal $runtime.Name 'docker'
                function Get-DockerRuntime { throw 'Docker is unreachable.' }
                $env:DOCKER_HOST = $null
                Assert-Fails { Select-ContainerRuntime } '*podman: The rootless Podman socket is missing.*docker: Docker is unreachable.*'
            } finally { $env:VIETSTAR_CONTAINER_RUNTIME = $null; $env:DOCKER_HOST, $env:DOCKER_CONTEXT = $saved }
        }

        Test-Case 'an unrecorded instance with objects in the other engine is refused' {
            $env:VIETSTAR_CONTAINER_RUNTIME = 'auto'
            $saved = $env:DOCKER_HOST, $env:DOCKER_CONTEXT
            $env:DOCKER_HOST = 'unix:///nonexistent.sock'; $env:DOCKER_CONTEXT = $null
            function Get-DockerRuntime { [pscustomobject] @{ Name = 'docker'; Executable = 'docker'; Arguments = @(); Endpoint = $env:DOCKER_HOST } }
            try { Assert-Fails { Select-ContainerRuntime } '*both engines hold objects*' }
            finally { $env:VIETSTAR_CONTAINER_RUNTIME = $null; $env:DOCKER_HOST, $env:DOCKER_CONTEXT = $saved }
        }
    }
} finally {
    $env:PATH = $savedPath
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
