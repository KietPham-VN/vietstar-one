#Requires -Version 7.4
# Tests the Docker Desktop path of the developer setup without an engine: which context, pipe and engine the local
# stack uses, that task setup waits for that same engine, and what task doctor reports. A stand-in docker answers as
# Docker Desktop's CLI does, on Windows as docker.cmd, so the Windows CI job runs this path too, from the Windows
# PowerShell 5.1 bootstrap on. It proves no container, mount or published port: that needs a real Docker Desktop.
# Run with: task test:scripts
[CmdletBinding()] param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. "$PSScriptRoot/test-harness.ps1"
. "$PSScriptRoot/../lib/container-runtime.ps1"
. "$PSScriptRoot/../lib/local-runtime.ps1"
. "$PSScriptRoot/../lib/setup-checks.ps1"
. "$PSScriptRoot/../lib/docker-desktop.ps1"

$scripts = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$checkoutSettings = Get-LocalSettings
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar docker $([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$linuxPipe = 'npipe:////./pipe/dockerDesktopLinuxEngine'
$windowsPipe = 'npipe:////./pipe/dockerDesktopWindowsEngine'
$defaultPipe = 'npipe:////./pipe/docker_engine'
$inputs = 'PATH', 'DOCKER_CONTEXT', 'DOCKER_HOST', 'VIETSTAR_CONTAINER_RUNTIME', 'TF_VAR_docker_context', 'TF_VAR_docker_host', 'VIETSTAR_TEST_DOCKER'
$saved = @{}
foreach ($name in $inputs) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }

# What the stand-in answers: the current context, the endpoint of each context and the engine behind each endpoint.
function Set-Docker([string] $Current, [hashtable] $Engines, [string] $Failure = 'open //./pipe: The system cannot find the file specified.') {
    @{ current = $Current; engines = $Engines; failure = $Failure
        contexts = @{ default = $defaultPipe; 'desktop-linux' = $linuxPipe; 'desktop-windows' = $windowsPipe; remote = 'ssh://build.example.test' }
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $env:VIETSTAR_TEST_DOCKER
}
$linuxEngine = @{ Version = '29.1.2'; ApiVersion = '1.52'; Os = 'linux'; Platform = @{ Name = 'Docker Desktop' }; Components = @(@{ Name = 'Engine' }) }

function Invoke-Doctor {
    $options = '-NoLogo', '-NoProfile'
    if ($IsWindows) { $lines = & powershell.exe @options -ExecutionPolicy Bypass -File (Join-Path $scripts 'bootstrap/windows.ps1') -CheckOnly -SkipFullStack -SkipBrowsers 2>&1 }
    else { $lines = & ([Environment]::ProcessPath) @options -File (Join-Path $scripts 'setup.ps1') -CheckOnly -SkipFullStack -SkipBrowsers 2>&1 }
    [pscustomobject] @{ ExitCode = $LASTEXITCODE; Text = ($lines | Out-String -Width 400) }
}

try {
    $null = New-Item -ItemType Directory -Path $scratch, (Join-Path $scratch 'local')
    $localConfigDir = Join-Path $scratch 'local'
    $localPodmanDir = Join-Path $localConfigDir '.podman'
    $env:VIETSTAR_TEST_DOCKER = Join-Path $scratch 'docker.json'
    Set-Content -LiteralPath (Join-Path $scratch 'stand-in.ps1') -Value @'
$state = Get-Content -LiteralPath $env:VIETSTAR_TEST_DOCKER -Raw | ConvertFrom-Json -AsHashtable
function Stop-Docker([string] $Message) { [Console]::Error.WriteLine($Message); exit 1 }
switch -CaseSensitive ("$($args[0]) $($args[1])") {
    'context show' { $state.current; exit 0 }
    'context inspect' {
        if (-not $state.contexts.ContainsKey($args[2])) { Stop-Docker "context `"$($args[2])`": context not found" }
        $state.contexts[$args[2]]; exit 0
    }
}
if ($args[0] -cne '--host' -or $args[2] -cne 'version' -or $args[3] -cne '--format') { Stop-Docker "unexpected call: $args" }
if ($env:DOCKER_CONTEXT) { Stop-Docker 'conflicting options: cannot specify both --host and --context' }
$engine = $state.engines[$args[1]]
if (-not $engine) { Stop-Docker "error during connect: $($state.failure)" }
if ($args[4] -ceq '{{json .Server}}') { $engine | ConvertTo-Json -Compress -Depth 5 } else { "$($engine.Version) $($engine.Os)" }
'@
    $pwsh = [Environment]::ProcessPath
    if ($IsWindows) {
        Set-Content -LiteralPath (Join-Path $scratch 'docker.cmd') -Value "@`"$pwsh`" -NoLogo -NoProfile -File `"%~dp0stand-in.ps1`" %*"
    } else {
        $docker = Join-Path $scratch 'docker'
        Set-Content -LiteralPath $docker -Value "#!/bin/sh`nexec '$pwsh' -NoLogo -NoProfile -File '$scratch/stand-in.ps1' `"`$@`""
        [IO.File]::SetUnixFileMode($docker, 'UserRead, UserWrite, UserExecute')
    }
    $env:PATH = $scratch + [IO.Path]::PathSeparator + $env:PATH
    foreach ($name in 'DOCKER_CONTEXT', 'DOCKER_HOST', 'TF_VAR_docker_context', 'TF_VAR_docker_host') { Set-Item -LiteralPath "Env:$name" -Value $null }
    $env:VIETSTAR_CONTAINER_RUNTIME = 'docker'

    Test-Case "Docker Desktop's current context is resolved to its named pipe, and the runtime names both" {
        Set-Docker 'desktop-linux' @{ $linuxPipe = $linuxEngine }
        $runtime = Resolve-LocalRuntime
        Assert-Equal $runtime.Name 'docker'
        Assert-Equal $runtime.Endpoint $linuxPipe
        Assert-Equal ($runtime.Arguments -join ' ') "--host $linuxPipe"
        Assert-Equal $runtime.Detail "29.1.2, Linux containers, API 1.52, context desktop-linux ($linuxPipe)"
    }
    Test-Case 'DOCKER_CONTEXT selects the engine, wins over DOCKER_HOST and is there again afterwards' {
        Set-Docker 'default' @{ $linuxPipe = $linuxEngine }
        $env:DOCKER_CONTEXT = 'desktop-linux'
        $env:DOCKER_HOST = $defaultPipe
        try {
            Assert-Equal (Resolve-LocalRuntime).Endpoint $linuxPipe
            Assert-Equal $env:DOCKER_CONTEXT 'desktop-linux'
        } finally { $env:DOCKER_CONTEXT = $null; $env:DOCKER_HOST = $null }
    }
    Test-Case 'DOCKER_HOST with a named pipe is used as it is' {
        Set-Docker 'default' @{ $linuxPipe = $linuxEngine }
        $env:DOCKER_HOST = $linuxPipe
        try { Assert-Equal (Resolve-LocalRuntime).Detail "29.1.2, Linux containers, API 1.52, explicit host ($linuxPipe)" }
        finally { $env:DOCKER_HOST = $null }
    }
    Test-Case 'a remote context, Windows containers and an old engine are refused' {
        Set-Docker 'remote' @{}
        Assert-Fails { Resolve-LocalRuntime } '*local named pipe or Unix socket*'
        Set-Docker 'desktop-windows' @{ $windowsPipe = $linuxEngine + @{} | ForEach-Object { $_.Os = 'windows'; $_ } }
        Assert-Fails { Resolve-LocalRuntime } '*Linux container mode*'
        Set-Docker 'desktop-linux' @{ $linuxPipe = $linuxEngine + @{} | ForEach-Object { $_.Version = '27.5.1'; $_ } }
        Assert-Fails { Resolve-LocalRuntime } '*Docker Engine 28 or newer*'
    }
    Test-Case "an engine that does not answer is named with Docker's own reason" {
        Set-Docker 'desktop-linux' @{} 'open //./pipe/dockerDesktopLinuxEngine: Access is denied.'
        Assert-Fails { Resolve-LocalRuntime } "docker: Docker is unreachable at $linuxPipe (context desktop-linux). *Docker reports: *Access is denied."
    }
    Test-Case 'task setup waits for the engine the local stack will use, not for the current context' {
        '{"docker_context":"desktop-linux"}' | Set-Content -LiteralPath (Join-Path $localConfigDir 'local.auto.tfvars.json')
        try {
            Set-Docker 'default' @{ $linuxPipe = $linuxEngine }
            Assert-Equal (Get-LocalDockerVersion) '29.1.2 linux'
            Set-Docker 'default' @{ $defaultPipe = $linuxEngine }
            Assert-Equal (Get-LocalDockerVersion) ''
        } finally { Remove-Item -LiteralPath (Join-Path $localConfigDir 'local.auto.tfvars.json') }
        $setup = Get-Content -LiteralPath (Join-Path $scripts 'setup.ps1') -Raw
        if ($setup -match '(?m)^[^#\r\n]*\bdocker version\b') { throw 'setup.ps1 asks the ambient docker instead of Get-LocalDockerVersion.' }
    }
    Test-Case 'task setup does not wait for a selection that can never work' {
        Set-Docker 'remote' @{}
        Assert-Fails { Get-LocalDockerVersion } '*local named pipe or Unix socket*'
        $env:DOCKER_CONTEXT = 'missing'
        try { Assert-Fails { Get-LocalDockerVersion } '*inspect the selected Docker context*' } finally { $env:DOCKER_CONTEXT = $null }
    }
    # What setup does with an engine that is not ready: the calls it makes, with a check that passes the third time.
    function Invoke-Start([string] $Detail, [bool] $Running, [int] $TimeoutSeconds = 60, [int] $ReadyAt = 3) {
        $script:calls = [Collections.Generic.List[string]]::new()
        $script:checks = 0
        function Find-StandIn { if ($Running) { 'running' } }
        function Add-Start([string] $FilePath) { $script:calls.Add("start $(Split-Path -Leaf $FilePath)") }
        function Skip-Wait { $script:calls.Add('wait') }
        Set-Alias -Name Get-Process -Value Find-StandIn -Scope Local
        Set-Alias -Name Start-Process -Value Add-Start -Scope Local
        Set-Alias -Name Start-Sleep -Value Skip-Wait -Scope Local
        $final = Start-DockerDesktop (New-SetupCheck 'Docker Engine' $false $Detail) $TimeoutSeconds $desktopFolder {
            $script:checks++
            $answer = if ($script:checks -ge $ReadyAt) { Get-LocalDockerVersion } else { '' }
            Test-DockerServer $answer
        } 6>$null
        "$($script:calls -join ', ') -> $($final.Ok)"
    }
    $desktopFolder = Join-Path $scratch 'Docker Desktop folder'
    $null = New-Item -ItemType Directory -Path $desktopFolder
    Test-Case 'task setup starts Docker Desktop and asks until the engine answers, also before its contexts exist' {
        Set-Docker 'default' @{ $linuxPipe = $linuxEngine }
        $env:DOCKER_CONTEXT = 'desktop-linux'
        try {
            Assert-Equal (Invoke-Start 'not reachable' $false) ' -> False'
            Set-Content -LiteralPath (Join-Path $desktopFolder 'Docker Desktop.exe') -Value ''
            Assert-Equal (Invoke-Start 'not reachable' $false) 'start Docker Desktop.exe, wait, wait, wait -> True'
            Assert-Equal (Invoke-Start 'not reachable' $true) 'wait, wait, wait -> True'
            Assert-Equal (Invoke-Start 'not reachable' $true -TimeoutSeconds 0 -ReadyAt 9) 'wait -> False'
            $state = Get-Content -LiteralPath $env:VIETSTAR_TEST_DOCKER -Raw | ConvertFrom-Json -AsHashtable
            $state.contexts.Remove('desktop-linux')
            $state | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $env:VIETSTAR_TEST_DOCKER
            Assert-Equal (Get-LocalDockerVersion) ''
            Assert-Fails { Resolve-LocalRuntime } '*inspect the selected Docker context desktop-linux*'
            $env:DOCKER_CONTEXT = 'desktop-typo'
            Assert-Fails { Get-LocalDockerVersion } '*inspect the selected Docker context desktop-typo*'
        } finally { $env:DOCKER_CONTEXT = $null }
    }
    if (-not $IsWindows) {
        # Windows does not run a script named .exe.
        Test-Case 'task setup switches Docker Desktop to Linux containers instead of starting it' {
            Set-Docker 'desktop-linux' @{ $linuxPipe = $linuxEngine }
            $client = Join-Path $desktopFolder 'DockerCli.exe'
            Set-Content -LiteralPath $client -Value "#!/bin/sh`necho `"`$@`" > '$scratch/switched'"
            [IO.File]::SetUnixFileMode($client, 'UserRead, UserWrite, UserExecute')
            Assert-Equal (Invoke-Start '29.1.2 runs windows containers' $true) 'wait, wait, wait -> True'
            Assert-Equal (Get-Content -LiteralPath (Join-Path $scratch 'switched')) '-SwitchLinuxEngine'
        }
    }
    # The checkout's own choice of engine wins over the environment: the stand-in cannot answer for it.
    if ($checkoutSettings['docker_context'] -or $checkoutSettings['docker_host']) {
        Write-Host '  skip  task doctor: local.auto.tfvars.json of this checkout selects a Docker engine'
    } else {
        Test-Case 'task doctor names the engine, its context and its pipe' {
            Set-Docker 'desktop-linux' @{ $linuxPipe = $linuxEngine }
            $doctor = Invoke-Doctor
            foreach ($line in "  ok    Container runtime    docker 29.1.2, Linux containers, API 1.52, context desktop-linux ($linuxPipe)", '  ok    DEV loopback ports ') {
                if (-not $doctor.Text.Contains($line)) { throw "'$line' is missing (exit $($doctor.ExitCode)): $($doctor.Text)" }
            }
        }
        Test-Case 'task doctor fails and says why when Docker Desktop is stopped' {
            Set-Docker 'desktop-linux' @{}
            $doctor = Invoke-Doctor
            Assert-Equal $doctor.ExitCode 1
            if ($doctor.Text -notmatch 'FAIL  Container runtime .*unreachable at npipe:.*context desktop-linux.*cannot find the file specified') { throw $doctor.Text }
        }
    }
} finally {
    foreach ($name in $inputs) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
