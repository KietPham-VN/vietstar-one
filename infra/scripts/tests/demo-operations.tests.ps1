#Requires -Version 7.4
# Tests DEMO operator safeguards that need no running instance (audit defect
# D12): log redaction, and the per-instance lock that keeps changing
# operations from interleaving. The lock cases run infra/scripts/demo.ps1
# against a temporary state directory; they stop at the lock or before any
# change because the instance is not initialized. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/redaction.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
$demo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../demo.ps1'))
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-demo-tests-$([Guid]::NewGuid().ToString('N'))"
$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-True([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }

function Invoke-Demo([string[]] $Arguments) {
    $env:VIETSTAR_DEMO_STATE_DIR = $scratch
    try {
        $output = & pwsh -NoProfile -NonInteractive -File $demo @Arguments 2>&1 | Out-String
        [pscustomobject] @{ Exit = $LASTEXITCODE; Output = $output }
    } finally { Remove-Item Env:VIETSTAR_DEMO_STATE_DIR -ErrorAction SilentlyContinue }
}

try {
    Test-Case 'generated secrets and their URL-escaped forms are masked' {
        $redact = New-LogRedactor @('0f3c9a1b2d4e5f60718293a4b5c6d7e8', 'p@ss/word+=1234', 'short')
        $line = & $redact 'connecting with 0f3c9a1b2d4e5f60718293a4b5c6d7e8 and p%40ss%2Fword%2B%3D1234; status short'
        Assert-True ($line -ceq 'connecting with [redacted] and [redacted]; status short') $line
    }

    Test-Case 'credential shapes are masked and ordinary text is kept' {
        $redact = New-LogRedactor @()
        $cases = [ordered] @{
            'postgresql://vietstar_demo:hunter2hunter2@vietstar-one-demo-postgres:5432/db' = 'postgresql://vietstar_demo:[redacted]@vietstar-one-demo-postgres:5432/db'
            'authorization: Bearer abc.DEF-123_~+/=' = 'authorization: Bearer [redacted]'
            'cookie: __Host-vietstar_session=s3ss10n; theme=light' = 'cookie: __Host-vietstar_session=[redacted]; theme=light'
            'PGPASSWORD=topsecret garage token: "tok-1" api_key=k' = 'PGPASSWORD=[redacted] garage token: "[redacted]" api_key=[redacted]'
            'GARAGE_SECRET_KEY=abc123 GARAGE_ADMIN_TOKEN=def456' = 'GARAGE_SECRET_KEY=[redacted] GARAGE_ADMIN_TOKEN=[redacted]'
            '2026-12-13T10:00:00Z INFO request finished status=200 elapsed_ms=4' = '2026-12-13T10:00:00Z INFO request finished status=200 elapsed_ms=4'
        }
        foreach ($case in $cases.GetEnumerator()) {
            $actual = & $redact $case.Key
            Assert-True ($actual -ceq $case.Value) "'$($case.Key)' became '$actual'"
        }
    }

    New-PrivateDirectory $scratch

    Test-Case 'every value of an instance secrets file is masked' {
        $file = Join-Path $scratch 'secrets.tfvars.json'
        [ordered] @{ postgres_password = 'aaaaaaaabbbbbbbb'; garage_access_key = 'GKcccccccccccccccc'; garage_rpc_secret = 'dddddddd/eeee' } |
            ConvertTo-Json | Set-Content -LiteralPath $file
        $redact = New-SecretFileRedactor $file
        $line = & $redact 'pg aaaaaaaabbbbbbbb key GKcccccccccccccccc rpc dddddddd%2Feeee'
        Assert-True ($line -ceq 'pg [redacted] key [redacted] rpc [redacted]') $line
    }

    Test-Case 'a changing action refuses to run while another holds the instance lock' {
        $lock = [IO.File]::Open((Join-Path $scratch 'locktest.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        try {
            foreach ($action in @('backup', 'deploy', 'restore', 'stop')) {
                $result = Invoke-Demo @($action, '-Instance', 'locktest')
                Assert-True ($result.Exit -ne 0) "$action exited 0"
                Assert-True ($result.Output -match 'Another DEMO operation is running') "$action`: $($result.Output)"
            }
        } finally { $lock.Dispose() }
    }

    Test-Case 'the lock is per instance and released when its holder exits' {
        $other = [IO.File]::Open((Join-Path $scratch 'other.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        try {
            $result = Invoke-Demo @('backup', '-Instance', 'locktest')
            Assert-True ($result.Output -notmatch 'Another DEMO operation') "blocked by another instance: $($result.Output)"
        } finally { $other.Dispose() }
        # The previous runs exited, so their locks are gone.
        $result = Invoke-Demo @('backup', '-Instance', 'locktest')
        Assert-True ($result.Output -notmatch 'Another DEMO operation') "stale lock: $($result.Output)"
        Assert-True ($result.Exit -ne 0) 'an uninitialized instance must still fail'
    }

    Test-Case 'read-only actions do not take the lock' {
        $lock = [IO.File]::Open((Join-Path $scratch 'locktest.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        try {
            $result = Invoke-Demo @('history', '-Instance', 'locktest')
            Assert-True ($result.Output -notmatch 'Another DEMO operation') $result.Output
        } finally { $lock.Dispose() }
    }

    Test-Case 'a state directory marked as moved refuses every action' {
        $marker = Join-Path $scratch 'MOVED.txt'
        Set-Content -LiteralPath $marker -Value 'D:\State\vietstar-one\demo' -Encoding utf8NoBOM
        try {
            foreach ($action in 'history', 'deploy') {
                $result = Invoke-Demo @($action, '-Instance', 'locktest')
                Assert-True ($result.Exit -ne 0) "$action ran on a moved state"
                $flat = $result.Output -replace '[\s|]+', ' '
                Assert-True ($flat -match 'was moved to D:\\State\\vietstar-one\\demo') "$action`: $flat"
            }
        } finally { Remove-Item -LiteralPath $marker }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
