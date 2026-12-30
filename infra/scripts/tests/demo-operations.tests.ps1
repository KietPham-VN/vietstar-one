#Requires -Version 7.4
# Tests DEMO operator safeguards that need no running instance (audit defect
# D12): log redaction, the per-instance lock that keeps changing operations
# from interleaving, and the optional Cloudflare Tunnel token file (audit
# finding SEC-03: the token is a mounted file, never a Terraform value), and the
# realm's SMTP transport (STARTTLS or implicit TLS, never plain SMTP). The
# lock cases run infra/scripts/demo.ps1 against a temporary state directory;
# they stop at the lock or before any change because the instance is not
# initialized. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/redaction.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
. (Join-Path $PSScriptRoot '../demo/stack.ps1')
$demo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../demo.ps1'))
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-demo-tests-$([Guid]::NewGuid().ToString('N'))"
. (Join-Path $PSScriptRoot 'test-harness.ps1')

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
        # A synthetic password, kept out of the URL literal so that no URL in the code carries a credential.
        $password = 'hunter2hunter2'
        $cases = [ordered] @{
            "postgresql://vietstar_demo:$password@vietstar-one-demo-postgres:5432/db" = 'postgresql://vietstar_demo:[redacted]@vietstar-one-demo-postgres:5432/db'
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

    Test-Case 'showing what a repair of the history would do takes no lock, and the repair does; no other action repairs' {
        $lock = [IO.File]::Open((Join-Path $scratch 'locktest.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        try {
            $result = Invoke-Demo @('history', '-Instance', 'locktest', '-Repair')
            Assert-True ($result.Output -notmatch 'Another DEMO operation') $result.Output
            $result = Invoke-Demo @('history', '-Instance', 'locktest', '-Repair', '-ConfirmRepair')
            Assert-True ($result.Exit -ne 0 -and $result.Output -match 'Another DEMO operation is running') $result.Output
        } finally { $lock.Dispose() }
        $calls = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..') -Filter '*.ps1' -Recurse | Where-Object { $_.Name -notlike '*.tests.ps1' } | Select-String -Pattern '^(?!\s*#|function ).*Repair-DemoHistory' | ForEach-Object { $_.Line.Trim() })
        Assert-True ($calls.Count -eq 1 -and $calls[0].StartsWith("'history' {")) ($calls -join '; ')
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

    # A synthetic value shaped like a connector token (base64 JSON); never a real one.
    $tunnelToken = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("{`"t`":`"$([Guid]::NewGuid().ToString('N'))`"}"))
    function Get-StackValues { [ordered] @{ server = [ordered] @{ database_url = 'postgres://example/db' } } }

    Test-Case 'without a tunnel token the connector gets no secret directory' {
        $base = Join-Path $scratch 'tunnel-off'
        $directories = Write-StackSecretFiles $base (Get-StackValues) @{} 'secrets.tfvars.json'
        Assert-True ($null -eq $directories.cloudflared) 'cloudflared directory passed to Terraform'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $base 'cloudflared/tunnel_token'))) 'token file written'
        Assert-True (Test-Path -LiteralPath (Join-Path $base 'server/database_url')) 'other credential files missing'
        $json = [ordered] @{ secret_directories = $directories } | ConvertTo-Json -Compress
        Assert-True ($json -match '"cloudflared":null') $json
    }

    Test-Case 'a tunnel token is a mounted file, and Terraform gets only its directory' {
        $base = Join-Path $scratch 'tunnel-on'
        $directories = Write-StackSecretFiles $base (Get-StackValues) @{ cloudflare_tunnel_token = $tunnelToken } 'secrets.tfvars.json'
        $file = Join-Path $base 'cloudflared/tunnel_token'
        Assert-True ((Get-Content -LiteralPath $file -Raw) -ceq "$tunnelToken`n") 'token file content differs'
        Assert-True ($directories.cloudflared -ceq ((Join-Path $base 'cloudflared') -replace '\\', '/')) "directory: $($directories.cloudflared)"
        $json = [ordered] @{ secret_directories = $directories } | ConvertTo-Json -Compress
        Assert-True (-not $json.Contains($tunnelToken)) 'the token reached the Terraform variables'
    }

    Test-Case 'removing the tunnel token deletes its file and turns the connector off' {
        $base = Join-Path $scratch 'tunnel-removed'
        $null = Write-StackSecretFiles $base (Get-StackValues) @{ cloudflare_tunnel_token = $tunnelToken } 'secrets.tfvars.json'
        $directories = Write-StackSecretFiles $base (Get-StackValues) @{} 'secrets.tfvars.json'
        Assert-True ($null -eq $directories.cloudflared) 'connector still on'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $base 'cloudflared/tunnel_token'))) 'stale token file kept'
    }

    Test-Case 'a malformed tunnel token is refused without writing it or echoing it' {
        $base = Join-Path $scratch 'tunnel-malformed'
        foreach ($bad in "$tunnelToken extra", "$tunnelToken`nsecond-line") {
            $message = $null
            try { $null = Write-StackSecretFiles $base (Get-StackValues) @{ cloudflare_tunnel_token = $bad } 'secrets.tfvars.json' }
            catch { $message = $_.Exception.Message }
            Assert-True ($null -ne $message -and $message -match 'cloudflare_tunnel_token') 'not refused'
            Assert-True (-not $message.Contains($tunnelToken)) 'the error message shows the token'
            Assert-True (-not (Test-Path -LiteralPath (Join-Path $base 'cloudflared/tunnel_token'))) 'token file written'
        }
    }

    # Synthetic relay credentials; never real ones.
    $relayPassword = "p@ss/$([Guid]::NewGuid().ToString('N'))"
    $escaped = [uri]::EscapeDataString($relayPassword)
    function Get-Smtp([string] $Url) { Get-RealmSmtp @{} @{ smtp = @{ url = $Url; from = 'Vietstar <no-reply@example.test>' } } }

    Test-Case 'smtp:// requires STARTTLS on port 587 unless a port is given' {
        $smtp = Get-Smtp "smtp://mailer:$escaped@relay.example.test"
        Assert-True ($smtp.VIETSTAR_SMTP_STARTTLS -eq 'true' -and $smtp.VIETSTAR_SMTP_SSL -eq 'false') "starttls=$($smtp.VIETSTAR_SMTP_STARTTLS) ssl=$($smtp.VIETSTAR_SMTP_SSL)"
        Assert-True ($smtp.VIETSTAR_SMTP_PORT -eq '587') "port $($smtp.VIETSTAR_SMTP_PORT)"
        Assert-True ($smtp.VIETSTAR_SMTP_USER -eq 'mailer' -and $smtp.VIETSTAR_SMTP_PASSWORD -eq $relayPassword -and $smtp.VIETSTAR_SMTP_AUTH -eq 'true') 'credentials not decoded'
        Assert-True ($smtp.VIETSTAR_SMTP_FROM -eq 'no-reply@example.test') "from $($smtp.VIETSTAR_SMTP_FROM)"
        Assert-True ((Get-Smtp 'smtp://relay.example.test:2525').VIETSTAR_SMTP_PORT -eq '2525') 'explicit port lost'
    }

    Test-Case 'smtps:// is implicit TLS on port 465, never plain SMTP' {
        $smtp = Get-Smtp "smtps://mailer:$escaped@relay.example.test"
        Assert-True ($smtp.VIETSTAR_SMTP_SSL -eq 'true' -and $smtp.VIETSTAR_SMTP_STARTTLS -eq 'false') "starttls=$($smtp.VIETSTAR_SMTP_STARTTLS) ssl=$($smtp.VIETSTAR_SMTP_SSL)"
        Assert-True ($smtp.VIETSTAR_SMTP_PORT -eq '465') "port $($smtp.VIETSTAR_SMTP_PORT)"
    }

    Test-Case 'any other relay scheme is refused without showing the URL' {
        foreach ($url in "http://mailer:$escaped@relay.example.test", "smtp+insecure://mailer:$escaped@relay.example.test") {
            $message = $null
            try { $null = Get-Smtp $url } catch { $message = $_.Exception.Message }
            Assert-True ($null -ne $message -and $message -match 'SMTP_URL') "not refused: $url"
            Assert-True (-not $message.Contains($escaped) -and -not $message.Contains($relayPassword)) 'the error message shows the password'
        }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}

Complete-TestRun
