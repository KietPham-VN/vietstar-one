# Builds Alertmanager's configuration from the owner's settings. Dot-source it.
# Credentials are never part of it: it names files in /run/secrets. JSON is
# YAML, so no value needs quoting rules of its own.

# smtp://user:password@host[:587] (STARTTLS required) or smtps://...[:465]
# (implicit TLS), as SMTP_URL of the DEMO (vietstar-docs:smtp).
function ConvertFrom-SmtpUrl([string] $Url) {
    $uri = $null
    if (-not [uri]::TryCreate($Url, [UriKind]::Absolute, [ref] $uri) -or $uri.Scheme -notin 'smtp', 'smtps' -or $uri.UserInfo -notmatch '^[^:]+:.+$') {
        throw 'The SMTP address must be smtp://user:password@host:port or smtps://user:password@host:port.'
    }
    $user, $password = $uri.UserInfo -split ':', 2
    $implicit = $uri.Scheme -eq 'smtps'
    $port = if ($uri.Port -gt 0 -and -not $uri.IsDefaultPort) { $uri.Port } elseif ($implicit) { 465 } else { 587 }
    # Alertmanager chooses implicit TLS by the port alone.
    if ($implicit -ne ($port -eq 465)) { throw 'Use smtps:// with port 465 and smtp:// with any other port.' }
    @{ smarthost = "$($uri.Host):$port"; user = [uri]::UnescapeDataString($user); password = [uri]::UnescapeDataString($password) }
}

# $Channels: telegramToken, telegramChatId, smtpUrl, emailTo, emailFrom, heartbeatUrl.
# A channel exists only when everything it needs is set. $Environment names the
# watched stack in every message; their text is messages.tmpl.
function New-AlertmanagerConfig($Channels, [string] $Environment) {
    $status = '{{ template "vietstar.status" . }}'
    $body = '{{ template "vietstar.body" . }}'
    $owner = [ordered] @{ name = 'owner' }
    if ($Channels['telegramChatId'] -and $Channels['telegramToken']) {
        $owner['telegram_configs'] = @([ordered] @{
                bot_token_file = '/run/secrets/telegram_token'; chat_id = [long] $Channels['telegramChatId']
                # Plain text: a summary can hold characters that are markup elsewhere.
                parse_mode = ''; message = "$status VIETSTAR ONE · $Environment`n`n$body"; send_resolved = $true
            })
    }
    if ($Channels['emailTo'] -and $Channels['smtpUrl']) {
        $smtp = ConvertFrom-SmtpUrl $Channels['smtpUrl']
        $owner['email_configs'] = @([ordered] @{
                to = $Channels['emailTo']; from = $Channels['emailFrom'] ? $Channels['emailFrom'] : $smtp.user; smarthost = $smtp.smarthost
                auth_username = $smtp.user; auth_password_file = '/run/secrets/smtp_password'; require_tls = $true
                headers = @{ Subject = "$status Vietstar One $Environment`: {{ .GroupLabels.alertname }}, {{ template `"vietstar.count`" . }}" }
                html = ''; text = "$status VIETSTAR ONE · $Environment`n`n$body"; send_resolved = $true
            })
    }
    $heartbeat = [ordered] @{ name = 'heartbeat' }
    if ($Channels['heartbeatUrl']) {
        $heartbeat['webhook_configs'] = @([ordered] @{ url_file = '/run/secrets/heartbeat_url'; send_resolved = $false })
    }
    [ordered] @{
        templates = @('/etc/monitoring/messages.tmpl')
        route = [ordered] @{
            receiver = 'owner'; group_by = @('alertname'); group_wait = '30s'; group_interval = '5m'; repeat_interval = '4h'
            routes = @([ordered] @{
                    receiver = 'heartbeat'; matchers = @('alertname="Watchdog"')
                    group_wait = '0s'; group_interval = '1m'; repeat_interval = '4m'
                })
        }
        # The worse alert says it: a full disk is also almost full, and a stuck outbox also grows.
        inhibit_rules = @(
            [ordered] @{ source_matchers = @('alertname="DiskFull"'); target_matchers = @('alertname="DiskAlmostFull"'); equal = @('mountpoint') }
            [ordered] @{ source_matchers = @('alertname="OutboxStuck"'); target_matchers = @('alertname="OutboxBacklogGrowing"') }
        )
        receivers = @($owner, $heartbeat)
    } | ConvertTo-Json -Depth 10
}

# One line of `monitoring:status`. An alert has only the labels of its metric: BackupFailed names neither a probe nor a
# container.
function Format-FiringAlert([Collections.IDictionary] $Labels) {
    $subject = 'probe', 'name', 'component', 'integration', 'mountpoint', 'job' | Where-Object { $Labels[$_] } | Select-Object -First 1
    "FIRING $($Labels['severity']): $($Labels['alertname']) $(if ($subject) { $Labels[$subject] })".TrimEnd()
}
