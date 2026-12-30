#Requires -Version 7.4
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'test-harness.ps1')
$helper = Join-Path $PSScriptRoot '../lib/container-runtime.ps1'
. $helper

function Assert-Equal($Actual, $Expected) {
    if ("$Actual" -cne "$Expected") { throw "Expected '$Expected', got '$Actual'." }
}

function Assert-Fails([scriptblock] $Action, [string] $Pattern) {
    try { $null = & $Action } catch {
        if ($_.Exception.Message -like $Pattern) { return }
        throw
    }
    throw "Expected failure matching '$Pattern'."
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar runtime $([guid]::NewGuid())"
$inputs = @('VIETSTAR_CONTAINER_RUNTIME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'XDG_RUNTIME_DIR', 'PATH',
    'VIETSTAR_TEST_SOCKET_CASE', 'VIETSTAR_TEST_SOCKET_UNIT', 'VIETSTAR_TEST_SYSTEMCTL_LOG', 'TF_DATA_DIR', 'VIETSTAR_CANDIDATE_INSTANCE', 'VIETSTAR_CANDIDATE_STATE_DIR',
    'TF_VAR_docker_context', 'TF_VAR_docker_host')
$saved = @{}
foreach ($name in $inputs) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }
try {
    $null = New-Item -ItemType Directory -Path $scratch
    $dockerState = Join-Path $scratch 'Docker state'
    $podmanState = Join-Path $scratch 'Podman state'
    $env:DOCKER_CONTEXT = $null
    $env:DOCKER_HOST = $null
    $env:VIETSTAR_CONTAINER_RUNTIME = 'auto'
    Test-Case 'Windows and macOS auto select Docker' {
        Assert-Equal ((Get-RuntimeCandidates $dockerState $podmanState $false) -join ',') 'docker'
    }
    Test-Case 'New Linux environment probes Podman then Docker' {
        Assert-Equal ((Get-RuntimeCandidates $dockerState $podmanState $true) -join ',') 'podman,docker'
    }
    Test-Case 'Existing runtime state prevents fallback and dual state needs explicit selection' {
        New-Item -ItemType File -Path $dockerState | Out-Null
        Assert-Equal (Get-RuntimeCandidates $dockerState $podmanState $true) 'docker'
        New-Item -ItemType File -Path $podmanState | Out-Null
        Assert-Fails { Get-RuntimeCandidates $dockerState $podmanState $true } '*explicitly*'
        $env:VIETSTAR_CONTAINER_RUNTIME = 'podman'
        Assert-Equal (Get-RuntimeCandidates $dockerState $podmanState $true) 'podman'
        $env:VIETSTAR_CONTAINER_RUNTIME = 'auto'
        Remove-Item -LiteralPath $dockerState
        Assert-Equal (Get-RuntimeCandidates $dockerState $podmanState $true) 'podman'
        Remove-Item -LiteralPath $podmanState
    }
    Test-Case 'Docker refuses a Podman Terraform data directory' {
        . (Join-Path $PSScriptRoot '../lib/local-runtime.ps1')
        $env:TF_DATA_DIR = Join-Path $localPodmanDir 'terraform-data'
        try { Assert-Fails { Set-LocalBackend @{ Name = 'docker' } } '*points to the Podman backend*' }
        finally { $env:TF_DATA_DIR = $null }
    }
    Test-Case 'Unknown runtime is rejected' {
        $env:VIETSTAR_CONTAINER_RUNTIME = 'other'
        try { Assert-Fails { Get-RuntimeCandidates } '*auto, docker or podman*' }
        finally { $env:VIETSTAR_CONTAINER_RUNTIME = 'auto' }
    }
    & {
        . (Join-Path $PSScriptRoot '../lib/local-runtime.ps1')
        $localConfigDir = Join-Path $scratch 'dev'
        $localPodmanDir = Join-Path $localConfigDir '.podman'
        $null = New-Item -ItemType Directory -Path $localPodmanDir -Force
        if ($IsLinux) {
            function Resolve-LocalRuntime { @{ Name = 'podman' } }
            Test-Case 'a DEV secret write follows provisioning on a fresh Linux checkout' {
                Assert-Equal (Get-LocalSecretDirectory -ResolveAmbiguous) $localPodmanDir
            }
        }
        function Resolve-LocalRuntime { throw 'An explicit choice should work offline.' }
        if ($IsLinux) {
            Test-Case 'offline DEV secret checks follow the directory that sync wrote' {
                $synced = Join-Path $localConfigDir 'secrets.json'
                $null = New-Item -ItemType File -Path $synced
                try { Assert-Equal (Get-LocalSecretDirectory) $localConfigDir }
                finally { Remove-Item -LiteralPath $synced }
                Assert-Equal (Get-LocalSecretDirectory) $localPodmanDir
            }
        }
        Test-Case 'a DEV secret write honors explicit runtime without probing the engine' {
            $env:VIETSTAR_CONTAINER_RUNTIME = 'podman'
            try { Assert-Equal (Get-LocalSecretDirectory -ResolveAmbiguous) $localPodmanDir }
            finally { $env:VIETSTAR_CONTAINER_RUNTIME = 'auto' }
        }
        if ($IsLinux) {
            Test-Case 'existing DEV state selects the secret directory offline' {
                $null = New-Item -ItemType File -Path (Join-Path $localPodmanDir 'terraform.tfstate')
                Assert-Equal (Get-LocalSecretDirectory -ResolveAmbiguous) $localPodmanDir
            }
        }
    }
    & {
        . (Join-Path $PSScriptRoot '../lib/candidate-runtime.ps1')
        function Resolve-ContainerRuntime($DockerState, $PodmanState, $Context, $Endpoint) {
            Assert-Equal $DockerState (Join-Path "$scratch/named state-bench" 'terraform.tfstate')
            Assert-Equal $PodmanState (Join-Path "$scratch/named state-bench-podman" 'terraform.tfstate')
            Assert-Equal $Context 'candidate-context'
            Assert-Equal $Endpoint ''
            @{ Name = 'podman' }
        }
        Test-Case 'candidate setup and commands use the named state and candidate context' {
            $env:VIETSTAR_CANDIDATE_STATE_DIR = Join-Path $scratch 'named state'
            $env:VIETSTAR_CANDIDATE_INSTANCE = 'bench'
            $env:TF_VAR_docker_context = 'candidate-context'
            $env:TF_VAR_docker_host = $null
            $target = Resolve-CandidateTarget
            Assert-Equal $target.StateBase (Join-Path $scratch 'named state-bench-podman')
            Assert-Equal $target.Prefix 'vietstar-candidate-bench'
            Assert-Equal $target.PublicHost 'bench.candidate.vietstar.test'
            Assert-Equal $target.HttpsPort 18444
        }
    }
    & {
        $availability = @{ docker = $false; podman = $false }
        function Get-DockerRuntime { if ($availability.docker) { 'docker' } else { throw 'Docker unreachable' } }
        function Get-PodmanRuntime { if ($availability.podman) { 'podman' } else { throw 'Podman unreachable' } }
        Test-Case 'Neither runtime available returns actionable errors' {
            $want = if ($IsLinux) { '*Podman unreachable*Docker unreachable*' } else { '*Docker unreachable*' }
            Assert-Fails { Resolve-ContainerRuntime } $want
        }
        Test-Case 'Docker-only installations use Docker; dual Linux installations prefer Podman' {
            $availability.docker = $true
            Assert-Equal (Resolve-ContainerRuntime) 'docker'
            $availability.podman = $true
            Assert-Equal (Resolve-ContainerRuntime) $(if ($IsLinux) { 'podman' } else { 'docker' })
            Assert-Equal (Resolve-ContainerRuntime -DockerEndpoint 'unix:///example.sock') 'docker'
        }
        if ($IsLinux) {
            Test-Case 'Podman-only auto selection returns one runtime result' {
                $availability.docker = $false
                Assert-Equal (Resolve-ContainerRuntime) 'podman'
            }
        }
        Test-Case 'An explicit unreachable Docker host cannot fall back to Podman' {
            $availability.docker = $false
            Assert-Fails { Resolve-ContainerRuntime -DockerEndpoint 'unix:///example.sock' } 'docker: Docker unreachable'
        }
    }
    if ($IsLinux) {
        $env:XDG_RUNTIME_DIR = $scratch
        $env:PATH = "$scratch$([IO.Path]::PathSeparator)$($saved.PATH)"
        $fixture = @'
#!/bin/sh
if [ "$1" = --remote ]; then
  [ "$2" = --url ] && [ "$3" = "unix://$XDG_RUNTIME_DIR/podman/podman.sock" ] && [ "$4" = info ] || exit 2
  case "$VIETSTAR_TEST_SOCKET_CASE" in
    inaccessible) echo 'Error: unable to connect to Podman socket: dial unix: connect: connection refused' >&2; exit 125 ;;
    silent) exit 125 ;;
    denied) echo 'Error: unable to connect to Podman socket: dial unix: connect: permission denied' >&2; exit 125 ;;
    invalid) echo '{}' ;;
    remote-rootful) echo '{"version":{"Os":"linux","Version":"6.2.1","APIVersion":"6.2.1"},"host":{"security":{"rootless":false}}}' ;;
    outdated) echo '{"version":{"Os":"linux","Version":"5.0.0","APIVersion":"5.0.0"}}' ;;
    *)
      echo 'time="now" level=warning msg="a warning beside the JSON"' >&2
      store=/store
      if [ "$VIETSTAR_TEST_SOCKET_CASE" = mismatch ]; then store=/other; fi
      printf '{"version":{"Os":"linux","Version":"6.2.1","APIVersion":"6.2.1"},"host":{"security":{"rootless":true}},"store":{"graphRoot":"%s"}}\n' "$store" ;;
  esac
  exit
fi
[ "$1" = --remote=false ] && [ "$2" = info ] || exit 2
case "$VIETSTAR_TEST_SOCKET_CASE" in
  cli) exit 125 ;;
  network) printf '%s\n' '{"host":{"security":{"rootless":true},"networkBackend":"other"},"store":{}}' ;;
  rootful) printf '%s\n' '{"host":{"security":{"rootless":false},"networkBackend":"netavark"},"store":{}}' ;;
  *) printf '%s\n' '{"host":{"security":{"rootless":true},"networkBackend":"netavark"},"store":{"graphRoot":"/store","graphDriverName":"overlay"}}' ;;
esac
'@
        $file = Join-Path $scratch 'podman'
        Set-Content -LiteralPath $file -Value ($fixture -replace "\r\n", "`n")
        [IO.File]::SetUnixFileMode($file, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
        # A stand-in systemctl: the host's own would answer for the real podman.socket of whoever runs the tests.
        # It answers the one read the resolver may make and records every call.
        $unitTools = Join-Path $scratch 'unit tools'
        $null = New-Item -ItemType Directory -Path $unitTools
        $env:VIETSTAR_TEST_SYSTEMCTL_LOG = Join-Path $scratch 'systemctl calls'
        $systemctl = @'
#!/bin/sh
echo "$*" >> "$VIETSTAR_TEST_SYSTEMCTL_LOG"
[ "$*" = '--user is-active podman.socket' ] || exit 64
case "$VIETSTAR_TEST_SOCKET_UNIT" in
  active) echo active ;;
  inactive) echo inactive; exit 3 ;;
  failed) echo failed; exit 3 ;;
  activating) echo activating; exit 3 ;;
  deactivating) echo deactivating; exit 3 ;;
  unknown) echo unknown; exit 4 ;;
  no-session) echo 'Failed to connect to user scope bus via local transport: No medium found' >&2; exit 1 ;;
  silent) exit 0 ;;
  active-but-failed) echo active; exit 1 ;;
  two-answers) echo active; echo inactive ;;
esac
'@
        $file = Join-Path $unitTools 'systemctl'
        Set-Content -LiteralPath $file -Value ($systemctl -replace "\r\n", "`n")
        [IO.File]::SetUnixFileMode($file, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
        $env:PATH = "$unitTools$([IO.Path]::PathSeparator)$env:PATH"
        # No wildcard: the message is the one from before the unit was read, unchanged.
        $activation = 'The rootless Podman socket is missing. Run systemctl --user enable --now podman.socket.'
        foreach ($state in 'inactive', 'failed', 'activating', 'deactivating', 'unknown', 'no-session', 'silent', 'active-but-failed', 'two-answers') {
            Test-Case "Missing socket reports activation command without writing files when the socket unit is $state" {
                $env:VIETSTAR_TEST_SOCKET_UNIT = $state
                Remove-Item -LiteralPath $env:VIETSTAR_TEST_SYSTEMCTL_LOG -ErrorAction SilentlyContinue
                Assert-Fails { Get-PodmanRuntime } $activation
                Assert-Equal ((Get-Content -LiteralPath $env:VIETSTAR_TEST_SYSTEMCTL_LOG) -join ',') '--user is-active podman.socket'
                if (Test-Path -LiteralPath (Join-Path $scratch 'podman/podman.sock')) { throw 'Probe created a socket.' }
            }
        }
        Test-Case 'A missing socket file behind a listening socket unit names the restart and the likely cause' {
            $env:VIETSTAR_TEST_SOCKET_UNIT = 'active'
            Remove-Item -LiteralPath $env:VIETSTAR_TEST_SYSTEMCTL_LOG -ErrorAction SilentlyContinue
            $want = "*$scratch/podman/podman.sock is missing*podman.socket is active*another program*same path*removed it*systemctl --user restart podman.socket*never change*"
            Assert-Fails { Get-PodmanRuntime } $want
            Assert-Equal ((Get-Content -LiteralPath $env:VIETSTAR_TEST_SYSTEMCTL_LOG) -join ',') '--user is-active podman.socket'
            try { $null = Get-PodmanRuntime } catch { if ($_.Exception.Message -like '*enable --now*') { throw "A no-op was advised: $($_.Exception.Message)" } }
            if (Test-Path -LiteralPath (Join-Path $scratch 'podman/podman.sock')) { throw 'Probe created a socket.' }
        }
        Test-Case 'A missing socket file behind a listening unit fails an explicit Podman selection with the restart' {
            $env:VIETSTAR_TEST_SOCKET_UNIT = 'active'
            $env:VIETSTAR_CONTAINER_RUNTIME = 'podman'
            try { Assert-Fails { Resolve-ContainerRuntime } 'podman: *systemctl --user restart podman.socket*' }
            finally { $env:VIETSTAR_CONTAINER_RUNTIME = 'auto' }
        }
        Test-Case 'A missing socket reports the activation command on a host without systemctl' {
            $env:VIETSTAR_TEST_SOCKET_UNIT = 'active'
            $path = $env:PATH
            $env:PATH = $scratch
            try {
                if (Get-Command systemctl -CommandType Application -ErrorAction SilentlyContinue) { throw 'systemctl is still on PATH.' }
                Assert-Fails { Get-PodmanRuntime } $activation
            } finally { $env:PATH = $path }
        }
        # From here on the path exists. An active unit must not matter: its state is read only for an absent file.
        $env:VIETSTAR_TEST_SOCKET_UNIT = 'active'
        Remove-Item -LiteralPath $env:VIETSTAR_TEST_SYSTEMCTL_LOG -ErrorAction SilentlyContinue
        # Simulate a separate runtime directory because the mock CLI is a file.
        $env:XDG_RUNTIME_DIR = Join-Path $scratch 'runtime dir'
        $null = New-Item -ItemType Directory -Path (Join-Path $env:XDG_RUNTIME_DIR 'podman')
        $null = New-Item -ItemType File -Path (Join-Path $env:XDG_RUNTIME_DIR 'podman/podman.sock')
        foreach ($case in @{
                inaccessible = '*inaccessible*'; invalid = '*Linux Podman API*'; rootful = '*unprivileged*'
                'remote-rootful' = '*must serve a rootless*'; outdated = '*6.2.1 or newer*'
                network = '*Netavark*'; cli = '*exit 125*'; mismatch = '*different container stores*'
                denied = '*exists but access was denied*AppArmor*never change host security policy*vietstar-docs:container-runtime#podman-runtime-discovery*'
            }.GetEnumerator()) {
            Test-Case "Podman probe rejects $($case.Key)" {
                $env:VIETSTAR_TEST_SOCKET_CASE = $case.Key
                Assert-Fails { Get-PodmanRuntime } $case.Value
            }
        }
        Test-Case 'Rootless Podman accepts Unix socket paths with spaces' {
            $env:VIETSTAR_TEST_SOCKET_CASE = 'ok'
            $result = Get-PodmanRuntime
            Assert-Equal $result.Endpoint "unix://$env:XDG_RUNTIME_DIR/podman/podman.sock"
            Assert-Equal $result.Arguments[0] '--remote=false'
        }
        Test-Case 'An inaccessible socket reports the Podman error and the guide section' {
            $env:VIETSTAR_TEST_SOCKET_CASE = 'inaccessible'
            Assert-Fails { Get-PodmanRuntime } '*is inaccessible (*connection refused)*vietstar-docs:container-runtime#podman-runtime-discovery*'
        }
        Test-Case 'An inaccessible socket without Podman output reports the exit code' {
            $env:VIETSTAR_TEST_SOCKET_CASE = 'silent'
            Assert-Fails { Get-PodmanRuntime } '*is inaccessible (exit 125)*'
        }
        Test-Case 'A denied socket fails an explicit Podman selection with the AppArmor hint' {
            $env:VIETSTAR_TEST_SOCKET_CASE = 'denied'
            $env:VIETSTAR_CONTAINER_RUNTIME = 'podman'
            try { Assert-Fails { Resolve-ContainerRuntime } 'podman: *access was denied*AppArmor*' }
            finally { $env:VIETSTAR_CONTAINER_RUNTIME = 'auto' }
        }
        Test-Case 'A socket path that exists never leads to a question about the unit' {
            foreach ($case in 'denied', 'inaccessible', 'ok') {
                $env:VIETSTAR_TEST_SOCKET_CASE = $case
                try { $null = Get-PodmanRuntime } catch { if ($_.Exception.Message -like '*is missing*') { throw } }
            }
            if (Test-Path -LiteralPath $env:VIETSTAR_TEST_SYSTEMCTL_LOG) { throw "systemctl ran: $(Get-Content -LiteralPath $env:VIETSTAR_TEST_SYSTEMCTL_LOG)" }
        }
        # Issue #134: an AppArmor profile for /usr/bin/curl denies it the user socket. Discovery uses the Podman CLI only.
        Test-Case 'Podman discovery succeeds when curl is confined and never runs it' {
            $env:VIETSTAR_TEST_SOCKET_CASE = 'ok'
            $curl = Join-Path $scratch 'curl'
            $marker = Join-Path $scratch 'curl-ran'
            Set-Content -LiteralPath $curl -Value "#!/bin/sh\n: > '$marker'\necho 'curl: (7) Permission denied' >&2\nexit 7\n".Replace('\n', "`n") -NoNewline
            [IO.File]::SetUnixFileMode($curl, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
            try {
                Assert-Equal (Get-Command curl -CommandType Application)[0].Source $curl
                Assert-Equal (Resolve-ContainerRuntime).Name 'podman'
                if (Test-Path -LiteralPath $marker) { throw 'Discovery ran curl.' }
            } finally { Remove-Item -LiteralPath $curl }
        }
        Test-Case 'Podman discovery succeeds without curl on PATH' {
            $env:VIETSTAR_TEST_SOCKET_CASE = 'ok'
            $path = $env:PATH
            $env:PATH = $scratch
            try {
                if (Get-Command curl -CommandType Application -ErrorAction SilentlyContinue) { throw 'curl is still on PATH.' }
                Assert-Equal (Resolve-ContainerRuntime).Name 'podman'
            } finally { $env:PATH = $path }
        }
        Test-Case 'A Docker endpoint served by Podman is refused' {
            $docker = Join-Path $scratch 'docker'
            Set-Content -LiteralPath $docker -Value "#!/bin/sh`necho '{`"Components`":[{`"Name`":`"Podman Engine`"}],`"Os`":`"linux`",`"Version`":`"6.2.1`"}'`n" -NoNewline
            [IO.File]::SetUnixFileMode($docker, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
            try { Assert-Fails { Get-DockerRuntime -Endpoint 'unix:///run/user/1000/podman/podman.sock' } '*belongs to Podman*VIETSTAR_CONTAINER_RUNTIME=podman*' }
            finally { Remove-Item -LiteralPath $docker }
        }
    }
    Test-Case 'Runtime discovery only reads the state of the socket unit' {
        $ast = [Management.Automation.Language.Parser]::ParseFile($helper, [ref] $null, [ref] $null)
        $calls = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -match '^(systemctl|loginctl|journalctl)$' }, $true))
        if (-not $calls.Count) { throw 'container-runtime.ps1 no longer asks systemctl for the unit state.' }
        foreach ($call in $calls) {
            $text = ($call.CommandElements | ForEach-Object { $_.Extent.Text }) -join ' '
            if ($text -cne 'systemctl --user is-active podman.socket') { throw "Line $($call.Extent.StartLineNumber) runs '$text'." }
        }
    }
    Test-Case 'Runtime discovery never calls curl' {
        $files = 'container-runtime.ps1', 'common.ps1', 'local-runtime.ps1', 'candidate-runtime.ps1', '../demo/runtime.ps1'
        foreach ($name in $files) {
            $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot "../lib/$name"), [ref] $null, [ref] $null)
            $calls = $ast.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -match '^curl(\.exe)?$' }, $true)
            if ($calls.Count) { throw "$name calls curl at line $($calls[0].Extent.StartLineNumber)." }
        }
        if ((Get-Content -Raw -LiteralPath $helper) -match '(?i)\bcurl\b') { throw 'container-runtime.ps1 mentions curl.' }
    }
} finally {
    foreach ($name in $inputs) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
