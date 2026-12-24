#Requires -Version 7.4
# Tests of the monitoring operator helpers (infra/scripts/lib/alertmanager.ps1,
# lib/backup-metrics.ps1). No Docker, no network: everything runs in a
# temporary directory. Run with: task test:scripts
[CmdletBinding()] param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/test-harness.ps1"
. "$PSScriptRoot/../lib/private-files.ps1"
. "$PSScriptRoot/../lib/backup-metrics.ps1"
. "$PSScriptRoot/../lib/alertmanager.ps1"

function Assert-Equal($Expected, $Actual, [string] $What) {
    if ("$Expected" -cne "$Actual") { throw "$What`: expected '$Expected', got '$Actual'." }
}
function Assert-Throws([scriptblock] $Body, [string] $Pattern) {
    try { & $Body } catch { if ($_.Exception.Message -match $Pattern) { return }; throw }
    throw "Expected an error matching '$Pattern'."
}

$settings = @{ telegramChatId = '-100123'; emailTo = 'owner@example.test' }
$secrets = @{
    telegramToken = '1:synthetic-telegram-token'
    smtpUrl = 'smtp://alerts%40example.test:synthetic%2Fpassword@mail.example.test:587'
    heartbeatUrl = 'https://heartbeat.example.test/synthetic-id'
}

Test-Case 'the Alertmanager configuration names secret files and holds no credential' {
    $config = New-AlertmanagerConfig $settings $secrets
    foreach ($value in 'synthetic-telegram-token', 'synthetic/password', 'synthetic%2Fpassword', 'synthetic-id') {
        if ($config.Contains($value)) { throw "The configuration contains $value." }
    }
    $owner = ($config | ConvertFrom-Json).receivers[0]
    Assert-Equal '/run/secrets/telegram_token' $owner.telegram_configs[0].bot_token_file 'Telegram token file'
    Assert-Equal -100123 $owner.telegram_configs[0].chat_id 'chat'
    Assert-Equal 'mail.example.test:587' $owner.email_configs[0].smarthost 'smarthost'
    Assert-Equal 'alerts@example.test' $owner.email_configs[0].from 'default sender'
}

Test-Case 'a channel missing one of its two settings is left out' {
    $config = New-AlertmanagerConfig @{ emailTo = 'owner@example.test' } @{ telegramToken = '1:synthetic' } | ConvertFrom-Json
    foreach ($receiver in $config.receivers) { Assert-Equal 'name' ($receiver.PSObject.Properties.Name -join ',') $receiver.name }
}

Test-Case 'the watchdog goes to the heartbeat only, never to the owner' {
    $config = New-AlertmanagerConfig $settings $secrets | ConvertFrom-Json
    Assert-Equal 'owner' $config.route.receiver 'default receiver'
    Assert-Equal 'heartbeat' $config.route.routes[0].receiver 'watchdog receiver'
    Assert-Equal 'alertname="Watchdog"' $config.route.routes[0].matchers[0] 'watchdog matcher'
}

Test-Case 'the SMTP address gives the port, the encryption and the decoded password' {
    $smtp = ConvertFrom-SmtpUrl $secrets.smtpUrl
    Assert-Equal 'synthetic/password' $smtp.password 'password'
    Assert-Equal 'mail.example.test:587' (ConvertFrom-SmtpUrl 'smtp://u:p@mail.example.test').smarthost 'default port'
    Assert-Equal 'mail.example.test:465' (ConvertFrom-SmtpUrl 'smtps://u:p@mail.example.test').smarthost 'implicit TLS port'
    Assert-Throws { ConvertFrom-SmtpUrl 'smtps://u:p@mail.example.test:587' } 'port 465'
    Assert-Throws { ConvertFrom-SmtpUrl 'smtp://mail.example.test' } 'user:password'
}

$directory = Join-Path ([IO.Path]::GetTempPath()) "vietstar-monitoring-tests-$([Guid]::NewGuid().ToString('N'))"
try {
    Test-Case 'a failed backup keeps the time of the last good one' {
        $metrics = Join-Path $directory 'metrics'
        Write-BackupMetric $metrics -Succeeded -At ([DateTimeOffset]::FromUnixTimeSeconds(1000))
        Write-BackupMetric $metrics -At ([DateTimeOffset]::FromUnixTimeSeconds(2000))
        $text = Get-Content -LiteralPath (Join-Path $metrics 'backup.prom') -Raw
        if ($text -notmatch '(?m)^vietstar_backup_last_success_timestamp_seconds 1000$') { throw 'The last success was lost.' }
        if ($text -notmatch '(?m)^vietstar_backup_last_failure_timestamp_seconds 2000$') { throw 'The failure was not recorded.' }
        if ($text.Contains("`r")) { throw 'The collector needs LF line ends.' }
        Assert-Equal 1 @(Get-ChildItem -LiteralPath $metrics).Count 'files left'
    }

    Test-Case 'a result that cannot be recorded warns and does not fail the backup' {
        $file = Join-Path $directory 'not-a-directory'
        New-PrivateFile $file 'x'
        Save-BackupResult $file -Succeeded 3>$null
    }
} finally {
    if (Test-Path -LiteralPath $directory) { Remove-Item -LiteralPath $directory -Recurse -Force }
}

Complete-TestRun
