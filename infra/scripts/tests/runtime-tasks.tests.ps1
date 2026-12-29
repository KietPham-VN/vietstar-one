#Requires -Version 7.4
# Tests that the operator tasks and local test suites either run on the selected container runtime or stop at once
# naming Docker (issue #132, docs/infrastructure/container-runtime.md, "Tasks and container runtimes"), without a
# running engine:
#
#   - the scripts that run on either runtime never start a bare docker or podman executable: every call goes through
#     the runtime resolver (lib/container-runtime.ps1, Invoke-Docker in lib/common.ps1, Invoke-Engine in
#     edge-template.ps1, scripts/perf/runtime.ts). A finding names file:line.
#   - the Docker-only entry points (task monitoring:*, task test:monitoring, the CI blue-green step) say so before
#     they do anything, when the docker CLI is not on PATH or Podman is selected: never "command not found".
#   - the edge tests name the runtimes they can use when there is none.
#
# The performance scripts' own choice of engine is scripts/perf/runtime.test.ts (task test:ci).
# Run with: task test:scripts
[CmdletBinding()] param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/test-harness.ps1"
. "$PSScriptRoot/../lib/common.ps1"

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$pwsh = [Environment]::ProcessPath
# The CI step scripts are Bash on Linux (on Windows `bash` may be the WSL launcher): checked where they run.
$bash = if (-not $IsWindows) { (Get-Command bash -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)?.Source }
$work = Join-Path ([IO.Path]::GetTempPath()) "vietstar-runtime-tasks-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$empty = Join-Path $work 'empty'
$standIn = Join-Path $work 'docker on path'
$guide = 'docs/infrastructure/container-runtime.md'

# PowerShell: every command whose name is the bare executable, wherever it stands (a pipeline, a subexpression,
# after the call operator). Comments, strings and arguments are not commands.
function Find-BareEngineCall([string] $Path, [string] $Text) {
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseInput($Text, [ref] $null, [ref] $errors)
    foreach ($command in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true)) {
        if ($command.GetCommandName() -in 'docker', 'podman') { "$($Path):$($command.Extent.StartLineNumber): $($command.GetCommandName())" }
    }
}

# TypeScript: a process started with the executable written out, instead of the engine runtime.ts selected.
function Find-BareEngineSpawn([string] $Path, [string] $Text) {
    $number = 0
    foreach ($line in $Text -split "`n") {
        $number++
        if ($line -match '\b(execFile|execFileSync|exec|execSync|spawn|spawnSync)\(\s*\[?\s*[''"`](docker|podman)\b') { "$($Path):$($number): $($Matches[2])" }
    }
}

# Runs a script with these environment changes and returns its exit code and everything it printed.
function Invoke-Script([string] $Executable, [string[]] $Arguments, [hashtable] $Environment) {
    $saved = @{}
    # A null removes the variable; an empty string would set it.
    $set = { param($name, $value) [Environment]::SetEnvironmentVariable($name, ($null -eq $value ? [NullString]::Value : "$value")) }
    foreach ($name in $Environment.Keys) { $saved[$name] = [Environment]::GetEnvironmentVariable($name); & $set $name $Environment[$name] }
    try {
        $output = & $Executable @Arguments 2>&1 | Out-String
        # PowerShell wraps an error at the console width, each further line behind a bar: one line again.
        [pscustomobject] @{ ExitCode = $LASTEXITCODE; Output = ($output -replace '\s*\r?\n[\s|]*', ' ') }
    } finally { foreach ($name in $saved.Keys) { & $set $name $saved[$name] } }
}

# The run stopped, said what it needs and where to read about it, and never got as far as a missing command.
function Assert-Precondition($Run, [string[]] $Names) {
    if ($Run.ExitCode -eq 0) { throw "It exited 0: $($Run.Output)" }
    foreach ($name in $Names + $guide) { if (-not $Run.Output.Contains($name)) { throw "The message does not name '$name': $($Run.Output)" } }
    if ($Run.Output -match '(?i)command not found|is not recognized|No such file or directory') { throw "A missing command got through: $($Run.Output)" }
    if ($Run.Output -match 'the stand-in docker was run') { throw "It went on to Docker: $($Run.Output)" }
}

# Without Docker: a PATH with nothing on it, or Podman selected. The state directories are the test's own.
$withoutDocker = [ordered] @{
    'without the docker CLI' = @{ PATH = $empty; VIETSTAR_CONTAINER_RUNTIME = $null }
    # A docker that answers is on PATH, so only the selection can stop these two.
    'with Podman selected' = @{ PATH = $standIn; VIETSTAR_CONTAINER_RUNTIME = 'podman' }
    'with Podman selected in capitals' = @{ PATH = $standIn; VIETSTAR_CONTAINER_RUNTIME = 'PODMAN' }
}
$sandbox = @{ VIETSTAR_MONITORING_STATE_DIR = (Join-Path $work 'monitoring'); VIETSTAR_DEMO_STATE_DIR = (Join-Path $work 'demo'); DOCKER_HOST = $null; DOCKER_CONTEXT = $null }

try {
    $null = New-Item -ItemType Directory -Path $empty, $standIn -Force
    # It says so when it is run, and fails: a script that reaches it did not stop at its precondition.
    Set-Content -LiteralPath (Join-Path $standIn 'docker') -Value "#!/bin/sh`necho 'the stand-in docker was run'`nexit 1" -NoNewline
    Set-Content -LiteralPath (Join-Path $standIn 'docker.cmd') -Value "@echo the stand-in docker was run`r`n@exit /b 1" -NoNewline
    if (-not $IsWindows) { [IO.File]::SetUnixFileMode((Join-Path $standIn 'docker'), 'UserRead, UserWrite, UserExecute') }

    Test-Case 'the check finds a bare engine call by file and line, and nothing in a comment, a string or an argument' {
        $script = "# docker ps`n`$a = 'docker run'`nInvoke-Docker ps`n& docker ps`nif (docker ps -q) { podman rm x }`nInvoke-Checked docker @('ps')`n"
        Assert-Equal ((Find-BareEngineCall 'x.ps1' $script) -join ' | ') 'x.ps1:4: docker | x.ps1:5: docker | x.ps1:5: podman'
        $module = "// execFileSync('docker')`nexecFileSync(engine.executable, args)`nconst DOCKER = { executable: 'docker' }`nexecFile('docker', args)`nBun.spawn(['podman', 'ps'])`n"
        Assert-Equal ((Find-BareEngineSpawn 'x.ts' $module) -join ' | ') 'x.ts:1: docker | x.ts:4: docker | x.ts:5: podman'
    }

    Test-Case 'the edge tests, the rehearsal and the DEMO scripts reach the engine through the runtime resolver only' {
        # Every script beside this one, not a list of them: a test or a fixture added later is checked without being named here.
        $files = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1' | ForEach-Object FullName) + (Join-Path $root 'infra/scripts/demo.ps1') + @(Get-ChildItem -LiteralPath (Join-Path $root 'infra/scripts/demo') -Filter '*.ps1' | ForEach-Object FullName)
        foreach ($name in 'proxy-chain.tests.ps1', 'edge-template.ps1', 'blue-green-rehearsal.ps1') { if ((Join-Path $PSScriptRoot $name) -notin $files) { throw "$name was not found." } }
        if ($files.Count -lt 40) { throw "Only $($files.Count) scripts were found." }
        $found = @(foreach ($file in $files) { Find-BareEngineCall ([IO.Path]::GetRelativePath($root, $file) -replace '\\', '/') (Get-Content -LiteralPath $file -Raw) })
        if ($found) { throw "Bare engine calls: $($found -join ', ')" }
    }

    Test-Case 'the performance scripts start the engine that runtime.ts selected only' {
        $files = @(Get-ChildItem -LiteralPath (Join-Path $root 'scripts/perf') -Filter '*.ts' | Where-Object Name -NotLike '*.test.ts')
        if ($files.Count -lt 6) { throw "Only $($files.Count) scripts were found." }
        $found = @(foreach ($file in $files) { Find-BareEngineSpawn "scripts/perf/$($file.Name)" (Get-Content -LiteralPath $file.FullName -Raw) })
        if ($found) { throw "Bare engine calls: $($found -join ', ')" }
    }

    Test-Case 'a Docker-only task passes with the docker CLI and stops without it, or with Podman selected' {
        $bin = Join-Path $work 'bin'
        $null = New-Item -ItemType Directory -Path $bin
        if ($IsWindows) { [IO.File]::WriteAllText((Join-Path $bin 'docker.cmd'), "@exit /b 0`r`n") }
        else { [IO.File]::WriteAllText((Join-Path $bin 'docker'), "#!/bin/sh`nexit 0`n"); [IO.File]::SetUnixFileMode((Join-Path $bin 'docker'), 'UserRead, UserWrite, UserExecute') }
        $path, $choice = $env:PATH, $env:VIETSTAR_CONTAINER_RUNTIME
        try {
            $env:PATH = $bin
            foreach ($selected in $null, 'auto', 'docker') { $env:VIETSTAR_CONTAINER_RUNTIME = $selected; Assert-DockerOnly 'task example' 'Why.' }
            $env:VIETSTAR_CONTAINER_RUNTIME = 'podman'
            Assert-Fails { Assert-DockerOnly 'task example' 'Why.' } "task example needs Docker, and VIETSTAR_CONTAINER_RUNTIME selects Podman. Why. See $guide*"
            $env:VIETSTAR_CONTAINER_RUNTIME = $null
            $env:PATH = $empty
            Assert-Fails { Assert-DockerOnly 'task example' 'Why.' } "task example needs Docker, and the docker CLI is not on PATH. Why. See $guide*"
        } finally { $env:PATH, $env:VIETSTAR_CONTAINER_RUNTIME = $path, $choice }
    }

    foreach ($case in $withoutDocker.GetEnumerator()) {
        Test-Case "task monitoring:* stops $($case.Key), before it reads or resolves anything" {
            foreach ($action in 'status', 'up', 'plan', 'remove') {
                $run = Invoke-Script $pwsh @('-NoProfile', '-File', (Join-Path $root 'infra/scripts/monitoring.ps1'), $action) ($sandbox + $case.Value)
                Assert-Precondition $run "task monitoring:$action needs Docker", '#140'
            }
            if (Test-Path -LiteralPath $sandbox.VIETSTAR_MONITORING_STATE_DIR) { throw 'It created its state directory.' }
        }

        Test-Case "task test:monitoring and the CI blue-green step stop $($case.Key)" {
            if (-not $bash) { Write-Host '        (the Bash step scripts are checked on Linux: not run here)'; return }
            Assert-Precondition (Invoke-Script $bash @((Join-Path $root 'scripts/ci/monitoring.sh')) ($sandbox + $case.Value)) 'task test:monitoring needs Docker', '#140'
            Assert-Precondition (Invoke-Script $bash @((Join-Path $root 'scripts/ci/blue-green.sh')) ($sandbox + $case.Value)) 'scripts/ci/blue-green.sh needs Docker', 'task test:blue-green:rehearsal'
        }
    }

    Test-Case 'an edge test without a container runtime names the two it can use' {
        $run = Invoke-Script $pwsh @('-NoProfile', '-File', (Join-Path $PSScriptRoot 'proxy-chain.tests.ps1')) ($sandbox + @{ PATH = $empty; VIETSTAR_CONTAINER_RUNTIME = $null })
        Assert-Precondition $run 'needs a container runtime: Docker, or rootless Podman on Linux'
    }
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Complete-TestRun
