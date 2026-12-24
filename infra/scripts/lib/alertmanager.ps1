# Builds Alertmanager's configuration from the owner's settings. Dot-source it.
# Credentials are never part of it: it names files in /run/secrets. JSON is
# YAML, so no value needs quoting rules of its own.

# smtp://user:password@host[:587] (STARTTLS required) or smtps://...[:465]
# (implicit TLS), as SMTP_URL of the DEMO (docs/deployment/smtp.md).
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

# $Settings: telegramChatId, emailTo, emailFrom. $Secrets: telegramToken, smtpUrl, heartbeatUrl.
# A channel exists only when everything it needs is set.
function New-AlertmanagerConfig($Settings, $Secrets) {
    $summary = '{{ range .Alerts }}{{ .Annotations.summary }}{{ "\n" }}{{ end }}'
    $title = '[{{ .Status | toUpper }}] {{ .GroupLabels.alertname }}'
    $runbook = 'https://github.com/KietPham-VN/vietstar-one/blob/main/docs/infrastructure/monitoring.md#{{ .GroupLabels.alertname | toLower }}'
    $owner = [ordered] @{ name = 'owner' }
    if ($Settings['telegramChatId'] -and $Secrets['telegramToken']) {
        $owner['telegram_configs'] = @([ordered] @{
                bot_token_file = '/run/secrets/telegram_token'; chat_id = [long] $Settings['telegramChatId']
                # Plain text: a summary can hold characters that are markup elsewhere.
                parse_mode = ''; message = "$title`n$summary$runbook"; send_resolved = $true
            })
    }
    if ($Settings['emailTo'] -and $Secrets['smtpUrl']) {
        $smtp = ConvertFrom-SmtpUrl $Secrets['smtpUrl']
        $owner['email_configs'] = @([ordered] @{
                to = $Settings['emailTo']; from = $Settings['emailFrom'] ?? $smtp.user; smarthost = $smtp.smarthost
                auth_username = $smtp.user; auth_password_file = '/run/secrets/smtp_password'; require_tls = $true
                headers = @{ Subject = "Vietstar One $title" }; html = ''; text = "$summary`n$runbook"; send_resolved = $true
            })
    }
    $heartbeat = [ordered] @{ name = 'heartbeat' }
    if ($Secrets['heartbeatUrl']) {
        $heartbeat['webhook_configs'] = @([ordered] @{ url_file = '/run/secrets/heartbeat_url'; send_resolved = $false })
    }
    [ordered] @{
        route = [ordered] @{
            receiver = 'owner'; group_by = @('alertname'); group_wait = '30s'; group_interval = '5m'; repeat_interval = '4h'
            routes = @([ordered] @{
                    receiver = 'heartbeat'; matchers = @('alertname="Watchdog"')
                    group_wait = '0s'; group_interval = '1m'; repeat_interval = '4m'
                })
        }
        # The disk that is full is also almost full.
        inhibit_rules = @([ordered] @{
                source_matchers = @('alertname="DiskFull"'); target_matchers = @('alertname="DiskAlmostFull"'); equal = @('mountpoint')
            })
        receivers = @($owner, $heartbeat)
    } | ConvertTo-Json -Depth 10
}
