#Requires -Version 7.4
# Tests the DEMO container runtime record, crash-safe init, the ownership
# check of the other engine and the effective hardening comparison
# (infra/scripts/demo/runtime.ps1, demo/hardening.ps1; ADR 0017) without a
# container engine. Removal: demo-removal.tests.ps1. The selection on a host
# with one engine, after a secrets sync: demo-first-deploy.tests.ps1. Run: task test:scripts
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
# The proof that the engine holds an existing instance has its own tests (demo-ownership.tests.ps1).
function Connect-StateBackend { }
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo runtime $([Guid]::NewGuid().ToString('N'))"
$scriptsDir = Join-Path $PSScriptRoot '..'
$Instance = 'verify'
$prefix = 'vietstar-one-demo-verify'
$privateDir = Join-Path $scratch 'verify'
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$secretsFile = Join-Path $privateDir 'secrets.tfvars.json'
$ConfirmEngineReplaced = $false
. (Join-Path $PSScriptRoot '../demo/runtime.ps1')
. (Join-Path $PSScriptRoot '../demo/hardening.ps1')
function Assert-InstanceEngine { }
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

    # init writes the runtime record, then the secrets, then the settings
    # (Invoke-Init). Stopped after any of these writes, the instance keeps the
    # engine it was given; only one written before the record existed is Docker.
    Test-Case 'an init interrupted after any metadata write keeps its runtime' {
        $runtime = [pscustomobject] @{ Name = 'podman'; Detail = 'test' }
        $choice = { (Get-DemoRuntimeChoice (Read-DemoRuntimeRecord) (Test-DemoInitialized) 'auto' $false $true) -join ',' }
        Assert-Equal (& $choice) 'podman,docker'
        Save-DemoRuntime
        Assert-Equal (& $choice) 'podman'
        Set-Content -LiteralPath $secretsFile -Value '{}'
        Assert-Equal (& $choice) 'podman'
        Set-Content -LiteralPath $settingsFile -Value '{}'
        Assert-Equal (& $choice) 'podman'
        $runtime = [pscustomobject] @{ Name = 'docker'; Detail = 'test' }
        Save-DemoRuntime
        Assert-Equal (& $choice) 'podman'
        Remove-Item -LiteralPath (Get-DemoRuntimeFile), $secretsFile, $settingsFile
    }

    # What no record leaves to go by (issue #139). The settings, which init writes last, and the Terraform state are
    # evidence of an instance from before the record: Docker. The secrets file is not: for the real DEMO it comes
    # from Doppler before the first init.
    $stateFile = Get-DemoStateFile
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $stateFile) -Force
    $unrecorded = { param($Preference = 'auto', $Linux = $true) (Get-DemoRuntimeChoice (Read-DemoRuntimeRecord) (Test-DemoInitialized) $Preference $false $Linux) -join ',' }

    Test-Case 'an instance with settings or Terraform state but no record is a legacy Docker one' {
        foreach ($files in @($settingsFile), @($stateFile), @($secretsFile, $settingsFile), @($secretsFile, $stateFile), @($secretsFile, $settingsFile, $stateFile)) {
            foreach ($path in $files) { Set-Content -LiteralPath $path -Value '{}' }
            try {
                Assert-Equal (& $unrecorded) 'docker'
                Assert-Equal (& $unrecorded 'docker') 'docker'
                Assert-Fails { & $unrecorded 'podman' } '*initialized before runtimes were recorded*cannot switch to Podman*'
                Assert-Equal (Get-ActionImpact 'init') 'persist'
            } finally { Remove-Item -LiteralPath $files }
        }
    }

    Test-Case 'the Terraform state of an instance is found where the backend keeps it' {
        Assert-Equal $stateFile (Join-Path $scratch 'instances/verify/terraform.tfstate')
        & {
            $Instance = 'default'; $privateDir = Join-Path $scratch 'default'
            Assert-Equal (Get-DemoStateFile) (Join-Path $scratch 'default/terraform.tfstate')
        }
    }

    Test-Case 'an instance with nothing but synchronized secrets is new and chooses its runtime' {
        Assert-Equal (& $unrecorded) 'podman,docker'
        Set-Content -LiteralPath $secretsFile -Value '{}'
        try {
            if (Test-DemoInitialized) { throw 'The secrets file alone marked the instance initialized.' }
            Assert-Equal (& $unrecorded) 'podman,docker'
            Assert-Equal (& $unrecorded 'podman') 'podman'
            Assert-Equal (& $unrecorded 'docker') 'docker'
            # Docker Desktop on Windows stays the only choice there.
            Assert-Equal (& $unrecorded 'auto' $false) 'docker'
            Assert-Equal (Get-DemoRuntimeChoice $null (Test-DemoInitialized) 'auto' $true $true) 'docker'
            Assert-Equal (Get-ActionImpact 'init') 'new'
        } finally { Remove-Item -LiteralPath $secretsFile }
    }

    # secrets:sync, then init stopped after each of its writes: record, (Terraform workspace,) settings.
    Test-Case 'an init interrupted at any point after a secrets sync keeps Podman and can be repeated' {
        $runtime = [pscustomobject] @{ Name = 'podman'; Detail = 'test' }
        Set-Content -LiteralPath $secretsFile -Value '{"postgres_password":"synthetic"}'
        $bytes = [IO.File]::ReadAllBytes($secretsFile)
        try {
            Assert-Equal (& $unrecorded) 'podman,docker'
            Save-DemoRuntime
            foreach ($next in $null, $stateFile, $settingsFile) {
                if ($next) { Set-Content -LiteralPath $next -Value '{}' }
                Assert-Equal (& $unrecorded) 'podman'
                Assert-Equal (& $unrecorded 'podman') 'podman'
                Assert-Fails { & $unrecorded 'docker' } '*runs on podman*would switch it*'
                Save-DemoRuntime
                Assert-Equal (Read-DemoRuntimeRecord) 'podman'
            }
            Assert-Equal ([Convert]::ToHexString([IO.File]::ReadAllBytes($secretsFile))) ([Convert]::ToHexString($bytes))
        } finally { Remove-Item -LiteralPath (Get-DemoRuntimeFile), $secretsFile, $settingsFile, $stateFile -ErrorAction SilentlyContinue }
    }

    # The real DEMO of a Podman host: record, settings, secrets and state.
    Test-Case 'an existing Podman instance stays a Podman instance' {
        Set-Content -LiteralPath (Get-DemoRuntimeFile) -Value '{"runtime":"podman"}'
        foreach ($path in $secretsFile, $settingsFile, $stateFile) { Set-Content -LiteralPath $path -Value '{}' }
        try {
            Assert-Equal (& $unrecorded) 'podman'
            Assert-Equal (& $unrecorded 'podman') 'podman'
            Assert-Equal (& $unrecorded 'auto' $false) 'podman'
            Assert-Fails { & $unrecorded 'docker' } '*runs on podman (recorded at init)*'
            Assert-Equal (Get-ActionImpact 'init') 'persist'
            Assert-Equal (Get-ActionImpact 'deploy') 'change'
        } finally { Remove-Item -LiteralPath (Get-DemoRuntimeFile), $secretsFile, $settingsFile, $stateFile }
    }

    $demoAst = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot '../demo.ps1'), [ref] $null, [ref] $null)
    $function = { param($Name) $demoAst.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $Name }, $true) }

    Test-Case 'init writes the runtime record before anything that marks the instance initialized' {
        $calls = @((& $function 'Invoke-Init').FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() })
        $record = [array]::IndexOf($calls, 'Save-DemoRuntime')
        if ($record -lt 0) { throw 'Invoke-Init does not write the runtime record.' }
        foreach ($later in 'Write-PrivateJson', 'Connect-StateBackend') {
            $first = [array]::IndexOf($calls, $later)
            if ($first -ge 0 -and $first -lt $record) { throw "Invoke-Init calls $later before Save-DemoRuntime." }
        }
        if (@($calls | Where-Object { $_ -ceq 'Save-DemoRuntime' }).Count -ne 1) { throw 'Invoke-Init writes the runtime record more than once.' }
    }

    # demo.ps1's own Write-PrivateJson, not the stand-in above.
    & {
        . ([scriptblock]::Create((& $function 'Write-PrivateJson').Extent.Text))
        $target = Join-Path $privateDir 'atomic.json'
        Test-Case 'a private JSON file is owner-only and replaced whole' {
            Write-PrivateJson $target @{ runtime = 'podman' }
            Write-PrivateJson $target @{ runtime = 'docker' }
            Assert-Equal ((Get-Content -LiteralPath $target -Raw | ConvertFrom-Json).runtime) 'docker'
            if (-not (Test-PrivateFile $target)) { throw "$target is not owner-only." }
        }
        Test-Case 'an interrupted JSON write keeps the previous content and leaves no temporary file' {
            # An alias outranks the cmdlet inside this test only: the rename is interrupted.
            function Stop-Rename { throw 'interrupted' }
            Set-Alias -Name Move-Item -Value Stop-Rename -Scope Local
            Assert-Fails { Write-PrivateJson $target @{ runtime = 'podman' } } 'interrupted'
            Assert-Equal ((Get-Content -LiteralPath $target -Raw | ConvertFrom-Json).runtime) 'docker'
            Assert-Equal @(Get-ChildItem -LiteralPath $privateDir -Filter 'atomic.json.*.tmp').Count 0
        }
        Remove-Item -LiteralPath $target
    }

    $declared = @{
        name = "$prefix-server-blue"; capabilities = @(@{ drop = @('ALL') }); read_only = $true; user = '1654:1654'; memory = 256
        security_opts = @('no-new-privileges:true'); ports = @(); log_driver = 'local'
    }
    $docker = @{ Name = "/$prefix-server-blue"; Privileged = $false; CapAdd = $null; CapDrop = @('ALL'); ReadonlyRootfs = $true; User = '1654:1654'
        Memory = 268435456; SecurityOpt = @('no-new-privileges:true'); PortBindings = @{}; LogType = 'local' }

    $messages = { param($Findings, $Severity) @($Findings | Where-Object { -not $Severity -or $_.Severity -eq $Severity } | ForEach-Object Message) -join '; ' }

    Test-Case 'matching Docker hardening has no finding' {
        Assert-Equal (@(Get-HardeningFindings $declared $docker 'docker').Count) 0
    }

    Test-Case 'Docker hardening differences are each reported' {
        $weak = $docker.Clone()
        $weak.CapDrop = @('NET_RAW'); $weak.ReadonlyRootfs = $false; $weak.User = 'root'; $weak.Memory = 0; $weak.SecurityOpt = @(); $weak.Privileged = $true
        $weak.CapAdd = @('SYS_ADMIN'); $weak.LogType = 'json-file'
        $findings = @(Get-HardeningFindings $declared $weak 'docker')
        $critical, $operational = (& $messages $findings critical), (& $messages $findings operational)
        foreach ($expected in 'runs privileged', 'adds capabilities SYS_ADMIN', 'does not drop ALL', 'writable root', "runs as 'root'", 'lacks no-new-privileges') {
            if (-not $critical.Contains($expected)) { throw "Missing critical '$expected' in: $critical" }
        }
        foreach ($expected in 'memory limit 0', 'logs with json-file') {
            if (-not $operational.Contains($expected)) { throw "Missing operational '$expected' in: $operational" }
        }
    }

    Test-Case 'Podman hardening is judged by the effective bounding set' {
        $podDeclared = $declared.Clone(); $podDeclared.capabilities = @(@{ drop = @('CHOWN', 'KILL') }); $podDeclared.security_opts = @('no-new-privileges'); $podDeclared.log_driver = 'journald'
        $podman = $docker.Clone(); $podman.CapDrop = @('CAP_CHOWN', 'CAP_KILL'); $podman.SecurityOpt = @('no-new-privileges'); $podman.LogType = 'journald'; $podman.BoundingCaps = @()
        Assert-Equal (@(Get-HardeningFindings $podDeclared $podman 'podman').Count) 0
        $podman.BoundingCaps = @('CAP_NET_BIND_SERVICE')
        Assert-Equal (& $messages @(Get-HardeningFindings $podDeclared $podman 'podman') critical) "$prefix-server-blue keeps capabilities CAP_NET_BIND_SERVICE"
    }

    Test-Case 'only the declared loopback address may publish ports' {
        $edge = @{ name = "$prefix-caddy"; capabilities = @(); ports = @(@{ ip = '127.0.0.1'; external = 18090 }) }
        $bound = @{ Name = "$prefix-caddy"; Privileged = $false; CapAdd = @(); CapDrop = @(); PortBindings = @{ '8080/tcp' = @(@{ HostIp = '127.0.0.1'; HostPort = '18090' }) } }
        Assert-Equal (@(Get-HardeningFindings $edge $bound 'podman').Count) 0
        $bound.PortBindings['8081/tcp'] = @(@{ HostIp = ''; HostPort = '18091' })
        Assert-Equal (& $messages @(Get-HardeningFindings $edge $bound 'podman') critical) "$prefix-caddy publishes 8081/tcp on ''"
    }

    Test-Case 'declared containers are found in nested modules' {
        $state = @{ values = @{ root_module = @{
                    resources = @(@{ type = 'docker_container'; mode = 'managed'; values = @{ name = 'pod' } }, @{ type = 'docker_image'; mode = 'managed'; values = @{ name = 'img' } })
                    child_modules = @(@{ resources = @(); child_modules = @(@{ resources = @(@{ type = 'docker_container'; mode = 'managed'; values = @{ name = 'server' } }) }) })
                } } }
        Assert-Equal ((Get-DeclaredContainers $state).Keys | Sort-Object) 'pod server'
    }

    & {
        $runtime = [pscustomobject] @{ Name = 'docker' }
        $declaredState = @{ values = @{ root_module = @{ resources = @(
                        @{ type = 'docker_container'; mode = 'managed'; values = $declared + @{ start = $true } }
                        @{ type = 'docker_container'; mode = 'managed'; values = @{ name = "$prefix-worker"; start = $true } }
                        @{ type = 'docker_container'; mode = 'managed'; values = @{ name = "$prefix-mailpit"; start = $true } }
                        @{ type = 'docker_container'; mode = 'managed'; values = @{ name = "$prefix-parked"; start = $false } }) } } }
        function Invoke-Terraform { $declaredState | ConvertTo-Json -Depth 10 }
        function Invoke-Docker {
            if ($args[1] -eq 'ls') { return "$prefix-server-blue", "$prefix-worker", "$prefix-parked" }
            foreach ($name in @($args | Select-Object -Skip 4)) {
                $status = if ($name -eq "$prefix-worker") { 'exited' } elseif ($name -eq "$prefix-parked") { 'exited' } else { 'running' }
                $effective = $docker.Clone(); $effective.Name = "/$name"; $effective.Status = $status
                $effective | ConvertTo-Json -Compress
            }
        }
        Test-Case 'a declared container that is missing or stopped is a state finding, one declared stopped is not' {
            $findings = @(Get-RuntimeHardeningFindings)
            Assert-Equal (& $messages $findings state) "$prefix-mailpit is declared but does not exist; $prefix-worker is exited, not running"
            Assert-Equal (& $messages $findings critical) ''
        }
    }

    if ($IsLinux) {
        $bin = Join-Path $scratch 'bin'
        $null = New-Item -ItemType Directory -Path $bin, (Join-Path $scratch 'empty')
        $fake = Join-Path $bin 'podman'
        $script = @'
#!/bin/sh
case "$FAKE_PODMAN:$*" in
  unavailable:*info*) echo 'Error: cannot set up namespace using "/usr/bin/newuidmap"' >&2; exit 125 ;;
  denied:*info*) echo 'Error: open /run/user/1000/libpod/tmp/alive.lck: permission denied' >&2; exit 125 ;;
  listfails:*" ls "*) echo 'Error: database is locked' >&2; exit 125 ;;
  volumefails:*"volume ls"*) echo 'Error: database is locked' >&2; exit 125 ;;
  empty:*" ls "*) exit 0 ;;
  *"label=io.vietstar-one.instance=vietstar-one-demo-verify"*) [ "$2" = container ] && echo 0123abcd ;;
esac
exit 0
'@
        Set-Content -LiteralPath $fake -Value ($script -replace "\r\n", "`n")
        [IO.File]::SetUnixFileMode($fake, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
        $env:PATH = "$bin$([IO.Path]::PathSeparator)$savedPath"
        Test-Case 'objects of the instance in the other engine are found' {
            $found = Find-ForeignRuntimeObjects 'docker'
            Assert-Equal "$($found.State) $($found.Objects -join ',')" 'present container 0123abcd'
        }
        Test-Case 'each outcome of the ownership check is told apart' {
            $cases = [ordered] @{ empty = 'absent*holds no object*'; unavailable = 'unknown*installed but its engine is not available*newuidmap*'
                denied = 'unknown*endpoint is not accessible*permission denied*'; listfails = 'unknown*could not list its containers*database is locked*'
                volumefails = 'present*holds 1 object(s)*listing its volumes then failed*' }
            try {
                foreach ($mode in $cases.Keys) {
                    $env:FAKE_PODMAN = $mode
                    $found = Find-ForeignRuntimeObjects 'docker'
                    if ("$($found.State) $($found.Reason)" -notlike $cases[$mode]) { throw "$($mode): got '$($found.State) $($found.Reason)'" }
                }
            } finally { $env:FAKE_PODMAN = $null }
            $saved = $env:PATH
            try {
                $env:PATH = Join-Path $scratch 'empty'
                $found = Find-ForeignRuntimeObjects 'docker'
                Assert-Equal "$($found.State) $($found.Reason)" 'absent podman is not installed'
            } finally { $env:PATH = $saved }
        }
        Test-Case 'a failed check of the other engine is a warning for a read, and an unverified choice for anything else' {
            $env:VIETSTAR_CONTAINER_RUNTIME = 'auto'; $env:FAKE_PODMAN = 'unavailable'
            $saved = $env:DOCKER_HOST, $env:DOCKER_CONTEXT
            # Settings without a record: an instance from before it, so Docker is the choice being checked.
            Set-Content -LiteralPath $settingsFile -Value '{}'
            function Get-DockerRuntime { [pscustomobject] @{ Name = 'docker'; Executable = 'docker'; Arguments = @(); Endpoint = 'unix:///fake.sock' } }
            try {
                $env:DOCKER_HOST = $null; $env:DOCKER_CONTEXT = $null
                $warned = @(Select-ContainerRuntime 'read' 3>&1)
                Assert-Equal $runtime.Name 'docker'
                if ("$warned" -notlike '*Continuing with docker*') { throw "No warning: $warned" }
                Assert-Equal "$script:runtimeUnverified" ''
                foreach ($impact in 'persist', 'change', 'recovery', 'destructive') {
                    $env:DOCKER_HOST = $null
                    Assert-Equal @(Select-ContainerRuntime $impact 3>&1).Count 0
                    if ("$script:runtimeUnverified" -notlike '*could not be confirmed that podman holds none*') { throw "$impact was not left unverified: $script:runtimeUnverified" }
                }
                # Without a Terraform state to prove the engine, the action stops (demo-ownership.tests.ps1).
                Assert-Fails { Assert-EngineOwnership @() } '*could not be confirmed that podman holds none*Refusing to act on a guess*VIETSTAR_CONTAINER_RUNTIME=docker*'
                $env:DOCKER_HOST = $null; $env:VIETSTAR_CONTAINER_RUNTIME = 'docker'
                Select-ContainerRuntime 'destructive'
                Assert-Equal "$($runtime.Name) $script:runtimeUnverified" 'docker '
            } finally {
                $env:VIETSTAR_CONTAINER_RUNTIME = $null; $env:FAKE_PODMAN = $null; $env:DOCKER_HOST, $env:DOCKER_CONTEXT = $saved
                Remove-Item -LiteralPath $settingsFile
            }
        }
        Test-Case 'a new Linux instance falls back to Docker when Podman is unavailable' {
            $env:VIETSTAR_CONTAINER_RUNTIME = 'auto'
            function Get-PodmanRuntime { throw 'The rootless Podman socket is missing.' }
            function Get-DockerRuntime { [pscustomobject] @{ Name = 'docker'; Executable = 'docker'; Arguments = @(); Endpoint = 'unix:///fake.sock' } }
            function Find-ForeignRuntimeObjects { [pscustomobject] @{ Runtime = 'docker'; State = 'absent'; Reason = 'test'; Objects = @() } }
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
