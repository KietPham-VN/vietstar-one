#Requires -Version 7.4
# Tests the arguments infra/scripts/app-database.ps1 passes to the outbox
# worker (audit defect D21: `status` and `dead-letters` were splatted one
# character per argument). A stand-in `dotnet` first on PATH records its
# arguments; no database or build is needed. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../app-database.ps1'))
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-appdb-tests-$([Guid]::NewGuid().ToString('N'))"
$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

# Runs the script with the stand-in dotnet; returns the arguments it received.
function Get-DotnetArguments([string[]] $Arguments) {
    $log = Join-Path $scratch 'dotnet-args.txt'
    if (Test-Path -LiteralPath $log) { Remove-Item -LiteralPath $log }
    $savedPath = $env:PATH
    $env:PATH = "$scratch$([IO.Path]::PathSeparator)$env:PATH"
    $env:DOTNET_ARGS_LOG = $log
    $env:DATABASE_URL = 'postgres://test@127.0.0.1:1/test'
    try {
        $null = & pwsh -NoProfile -NonInteractive -File $script @Arguments 2>&1
        if ($LASTEXITCODE -ne 0) { throw "app-database.ps1 exited $LASTEXITCODE" }
    } finally {
        $env:PATH = $savedPath
        Remove-Item Env:DOTNET_ARGS_LOG, Env:DATABASE_URL -ErrorAction SilentlyContinue
    }
    @(Get-Content -LiteralPath $log)
}

try {
    $null = New-Item -ItemType Directory -Path $scratch
    if ($IsWindows) {
        Set-Content -LiteralPath (Join-Path $scratch 'dotnet.cmd') -Value "@echo off`r`n:next`r`nif `"%~1`"==`"`" exit /b 0`r`necho %~1>>`"%DOTNET_ARGS_LOG%`"`r`nshift`r`ngoto next`r`n"
    } else {
        $fake = Join-Path $scratch 'dotnet'
        Set-Content -LiteralPath $fake -Value "#!/bin/sh`nfor a in `"`$@`"; do printf '%s\n' `"`$a`" >> `"`$DOTNET_ARGS_LOG`"; done`n"
        [IO.File]::SetUnixFileMode($fake, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
    }

    $cases = [ordered] @{
        'status' = @('status')
        'dead-letters' = @('dead-letters')
        'replay --reason x --confirm' = @('replay', 'evt-1', '--reason', 'x', '--confirm')
        'worker (no extra arguments)' = @('worker')
    }
    $expected = @{
        'status' = @('--status')
        'dead-letters' = @('--dead-letters')
        'replay --reason x --confirm' = @('--replay', 'evt-1', '--reason', 'x', '--confirm')
        'worker (no extra arguments)' = @()
    }
    foreach ($case in $cases.GetEnumerator()) {
        Test-Case "$($case.Key) reaches the worker as whole arguments" {
            $received = Get-DotnetArguments $case.Value
            $project = $received[[array]::IndexOf($received, '--project') + 1]
            if ($project -notmatch '[\\/]src[\\/]Vietstar\.Worker$') { throw "ran project '$project', expected src/Vietstar.Worker" }
            $worker = @($received | Select-Object -Skip ([array]::IndexOf($received, '--') + 1))
            $want = $expected[$case.Key]
            if (($worker -join '|') -cne ($want -join '|')) { throw "received '$($worker -join ' ')', expected '$($want -join ' ')'" }
        }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
