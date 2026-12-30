#Requires -Version 7.4
# Tests of the monitoring operator helpers (infra/scripts/lib/alertmanager.ps1,
# lib/backup-metrics.ps1, lib/mounted-generations.ps1). No Docker, no network: everything runs in a
# temporary directory. Run with: task test:scripts
[CmdletBinding()] param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/test-harness.ps1"
. "$PSScriptRoot/../lib/private-files.ps1"
. "$PSScriptRoot/../lib/backup-metrics.ps1"
. "$PSScriptRoot/../lib/alertmanager.ps1"
. "$PSScriptRoot/../lib/mounted-generations.ps1"

function Assert-Equal($Expected, $Actual, [string] $What) {
    if ("$Expected" -cne "$Actual") { throw "$What`: expected '$Expected', got '$Actual'." }
}
function Assert-Throws([scriptblock] $Body, [string] $Pattern) {
    try { & $Body } catch { if ($_.Exception.Message -match $Pattern) { return }; throw }
    throw "Expected an error matching '$Pattern'."
}

$channels = @{
    telegramChatId = '-100123'; emailTo = 'owner@example.test'
    telegramToken = '1:synthetic-telegram-token'
    smtpUrl = 'smtp://alerts%40example.test:synthetic%2Fpassword@mail.example.test:587'
    heartbeatUrl = 'https://heartbeat.example.test/synthetic-id'
}

Test-Case 'the Alertmanager configuration names secret files and holds no credential' {
    $config = New-AlertmanagerConfig $channels DEMO
    foreach ($value in 'synthetic-telegram-token', 'synthetic/password', 'synthetic%2Fpassword', 'synthetic-id') {
        if ($config.Contains($value)) { throw "The configuration contains $value." }
    }
    $owner = ($config | ConvertFrom-Json).receivers[0]
    Assert-Equal '/run/secrets/telegram_token' $owner.telegram_configs[0].bot_token_file 'Telegram token file'
    Assert-Equal -100123 $owner.telegram_configs[0].chat_id 'chat'
    Assert-Equal 'mail.example.test:587' $owner.email_configs[0].smarthost 'smarthost'
    Assert-Equal 'alerts@example.test' $owner.email_configs[0].from 'default sender'
    if ($owner.telegram_configs[0].message -notmatch 'VIETSTAR ONE · DEMO') { throw 'The message does not name the environment.' }
}

Test-Case 'a channel missing one of its two settings is left out' {
    $config = New-AlertmanagerConfig @{ emailTo = 'owner@example.test'; telegramToken = '1:synthetic'; smtpUrl = ''; telegramChatId = $null } DEMO | ConvertFrom-Json
    foreach ($receiver in $config.receivers) { Assert-Equal 'name' ($receiver.PSObject.Properties.Name -join ',') $receiver.name }
}

Test-Case 'an empty sender, as Doppler returns a name without a value, is the SMTP user' {
    $config = New-AlertmanagerConfig ($channels + @{ emailFrom = '' }) DEMO | ConvertFrom-Json
    Assert-Equal 'alerts@example.test' $config.receivers[0].email_configs[0].from 'sender'
}

Test-Case 'the watchdog goes to the heartbeat only, never to the owner' {
    $config = New-AlertmanagerConfig $channels DEMO | ConvertFrom-Json
    Assert-Equal 'owner' $config.route.receiver 'default receiver'
    Assert-Equal 'heartbeat' $config.route.routes[0].receiver 'watchdog receiver'
    Assert-Equal 'alertname="Watchdog"' $config.route.routes[0].matchers[0] 'watchdog matcher'
}

Test-Case 'the SMTP address gives the port, the encryption and the decoded password' {
    $smtp = ConvertFrom-SmtpUrl $channels.smtpUrl
    Assert-Equal 'synthetic/password' $smtp.password 'password'
    Assert-Equal 'mail.example.test:587' (ConvertFrom-SmtpUrl 'smtp://u:p@mail.example.test').smarthost 'default port'
    Assert-Equal 'mail.example.test:465' (ConvertFrom-SmtpUrl 'smtps://u:p@mail.example.test').smarthost 'implicit TLS port'
    Assert-Throws { ConvertFrom-SmtpUrl 'smtps://u:p@mail.example.test:587' } 'port 465'
    Assert-Throws { ConvertFrom-SmtpUrl 'smtp://mail.example.test' } 'user:password'
}

Test-Case 'a firing alert is named by the labels it has, also when it has none of its subject' {
    $line = { param($Json) Format-FiringAlert ($Json | ConvertFrom-Json -AsHashtable) }
    Assert-Equal 'FIRING critical: EndpointDown keycloak' (& $line '{ "alertname": "EndpointDown", "severity": "critical", "probe": "keycloak", "job": "probes" }') 'probe'
    Assert-Equal 'FIRING critical: BackupFailed host' (& $line '{ "alertname": "BackupFailed", "severity": "critical", "job": "host" }') 'job'
    Assert-Equal 'FIRING critical: WorkerDown' (& $line '{ "alertname": "WorkerDown", "severity": "critical" }') 'no subject'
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

    Test-Case 'a success after a failure, a damaged file and a missing one all lead to a readable file' {
        $metrics = Join-Path $directory 'metrics'
        $file = Join-Path $metrics 'backup.prom'
        Write-BackupMetric $metrics -Succeeded -At ([DateTimeOffset]::FromUnixTimeSeconds(3000))
        if ((Get-Content -LiteralPath $file -Raw) -notmatch 'success_timestamp_seconds 3000\n(.|\n)*failure_timestamp_seconds 2000\n') { throw 'The success or the earlier failure is missing.' }
        [IO.File]::WriteAllText($file, "vietstar_backup_last_success_timestamp_seconds 12 oops`0")
        Write-BackupMetric $metrics -At ([DateTimeOffset]::FromUnixTimeSeconds(4000))
        Assert-Equal "# TYPE vietstar_backup_last_failure_timestamp_seconds gauge`nvietstar_backup_last_failure_timestamp_seconds 4000`n" (Get-Content -LiteralPath $file -Raw) 'the file after damage'
        Remove-Item -LiteralPath $file
        Write-BackupMetric $metrics -At ([DateTimeOffset]::FromUnixTimeSeconds(5000))
        if ((Get-Content -LiteralPath $file -Raw) -match 'success') { throw 'A success was invented.' }
    }

    $key = '00' * 32
    $base = Join-Path $directory 'mounted-secrets'
    # Every file with its content: what a running container sees.
    function Get-Tree { @(Get-ChildItem -LiteralPath $base -Recurse -File | Sort-Object FullName | ForEach-Object { "$($_.FullName)=$(Get-FileHash -LiteralPath $_.FullName | ForEach-Object Hash)" }) -join ';' }

    Test-Case 'planning a changed credential names a new directory and writes nothing' {
        $script:running = Resolve-MountedGeneration $base @{ service = [ordered] @{ token = 'synthetic-old'; unset = $null } } $key -Write
        $before = Get-Tree
        $same = Resolve-MountedGeneration $base @{ service = [ordered] @{ token = 'synthetic-old'; unset = $null } } $key
        $planned = Resolve-MountedGeneration $base @{ service = [ordered] @{ token = 'synthetic-new'; unset = $null } } $key
        Assert-Equal $running.service $same.service 'an unchanged plan'
        if ($planned.service -eq $running.service) { throw 'A changed credential would not reach the container.' }
        if (Test-Path -LiteralPath $planned.service) { throw 'The plan wrote the new credential.' }
        Assert-Equal $before (Get-Tree) 'the files of the running container'
    }

    Test-Case 'applying keeps the running files until the old generation is removed' {
        $before = Get-Tree
        $next = Resolve-MountedGeneration $base @{ service = [ordered] @{ token = 'synthetic-new' } } $key -Write
        if (-not (Get-Tree).Contains($before)) { throw 'The running files changed.' }
        Assert-Equal "synthetic-new`n" (Get-Content -LiteralPath (Join-Path $next.service 'token') -Raw) 'the new credential'
        Remove-OldGeneration $base @($next.Values)
        Assert-Equal (Split-Path -Leaf $next.service) (Get-ChildItem -LiteralPath $base).Name 'directories left'
    }

    Test-Case 'a generation name depends on the key, so it does not reveal a guessed credential' {
        $files = [ordered] @{ token = 'synthetic' }
        if ((Get-GenerationName 'service' $files $key) -eq (Get-GenerationName 'service' $files ('11' * 32))) { throw 'The name is a plain hash.' }
    }

    Test-Case 'a second up is refused while one runs, and possible again after it, a failed one included' {
        $second = Invoke-Exclusively $directory { try { Invoke-Exclusively $directory { 'ran' } } catch { $_.Exception.Message } }
        if ($second -notlike 'Another monitoring command*') { throw "The second one: $second" }
        try { Invoke-Exclusively $directory { throw 'synthetic failure' } } catch { Assert-Equal 'synthetic failure' $_.Exception.Message 'the failure' }
        Assert-Equal 'ran' (Invoke-Exclusively $directory { 'ran' }) 'the next one'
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
