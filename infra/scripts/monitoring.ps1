#Requires -Version 7.4
# Operates the monitoring stack (infra/terraform/environments/monitoring):
# metrics, logs, traces and alerts of one running Vietstar One stack. It is
# separate from what it watches: its own prefix, network, volumes and state.
# See vietstar-docs:monitoring.
#
# Private files (Terraform state, credentials, the mounted configuration) live
# in an owner-only directory outside the repository:
#   $VIETSTAR_MONITORING_STATE_DIR (process, then user scope on Windows), else
#   a `monitoring` directory next to the DEMO state directory.
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('plan', 'up', 'status', 'logs', 'stop', 'start', 'configure', 'password', 'test-alert', 'tailscale', 'remove')]
    [string] $Action,
    # The container prefix of the stack to watch: the DEMO, or a candidate stack (vietstar-candidate[-<instance>]).
    [ValidatePattern('\Avietstar-(one-demo|candidate)(-[a-z0-9]{1,16})?\z')]
    [string] $Watch = 'vietstar-one-demo',
    [ValidateSet('', 'alloy', 'prometheus', 'alertmanager', 'loki', 'tempo', 'grafana', 'socket-proxy')]
    [string] $Service = '',
    # configure: what to set; the value is read from standard input, and an empty one removes it.
    [ValidateSet('', 'telegram-token', 'telegram-chat', 'smtp-url', 'email-to', 'email-from', 'heartbeat-url')]
    [string] $Name = '',
    # up: loopback port of Grafana, remembered for the next run.
    [ValidateRange(0, 65535)] [int] $GrafanaPort,
    # password: replace Grafana's password in the running stack.
    [switch] $New,
    # tailscale: stop serving Grafana to the tailnet.
    [switch] $Off,
    # remove: required; deletes the collected data as well.
    [switch] $Confirm
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. "$PSScriptRoot/lib/common.ps1"
. "$PSScriptRoot/lib/private-files.ps1"
. "$PSScriptRoot/lib/secret-schema.ps1"
. "$PSScriptRoot/lib/backup-metrics.ps1"
. "$PSScriptRoot/lib/alertmanager.ps1"
. "$PSScriptRoot/lib/mounted-generations.ps1"
. "$PSScriptRoot/lib/tailscale.ps1"
. "$PSScriptRoot/lib/container-runtime.ps1"
. "$PSScriptRoot/lib/candidate-runtime.ps1"
. "$PSScriptRoot/lib/monitoring-runtime.ps1"

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$environmentDir = Join-Path $root 'infra/terraform/environments/monitoring'
$configDir = Join-Path $root 'infra/config/monitoring'
$watchesDemo = $Watch -eq 'vietstar-one-demo'
$suffix = if ($watchesDemo) { '' } else { $Watch -replace '\Avietstar-(one-)?', '-' }
$prefix = "vietstar-one-monitoring$suffix"
$stateDir = Join-Path (Resolve-MonitoringStateBase) $prefix
$settingsFile = Join-Path $stateDir 'settings.json'
$secretsFile = Join-Path $stateDir 'secrets.json'
# task secrets:sync wrote the credentials: Doppler is where they change.
$fromDoppler = Test-Path -LiteralPath (Get-SecretSyncRecordPath $secretsFile)
$mountedDir = Join-Path $stateDir 'mounted'
$mountedSecretsDir = Join-Path $stateDir 'mounted-secrets'
$dockerArgs = @()

function Read-Json([string] $File) {
    if (Test-Path -LiteralPath $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable } else { @{} }
}

function Write-PrivateJson([string] $File, $Value) {
    $temp = "$File.$([Guid]::NewGuid().ToString('N')).tmp"
    New-PrivateFile $temp (($Value | ConvertTo-Json -Depth 10) + "`n")
    Move-Item -LiteralPath $temp -Destination $File -Force
}

# Every action that writes in the state directory, the first run's credentials included.
function Invoke-InState([scriptblock] $Script) {
    Assert-GitIgnoredPath $root $stateDir 'The monitoring state directory {0} must be outside the repository or Git-ignored.'
    New-PrivateDirectory $stateDir -AllowExisting
    Assert-PrivateDirectory $stateDir
    Invoke-Exclusively $stateDir $Script
}

function Initialize-State {
    $secrets = Read-Json $secretsFile
    if (-not $secrets['grafanaPassword'] -or -not $secrets['generationKey']) {
        $secrets['grafanaPassword'] ??= New-HexSecret 16
        $secrets['generationKey'] ??= New-HexSecret
        Write-PrivateJson $secretsFile $secrets
    }
}

# The watched server's own public address: asked from its container, so no
# file of that stack is read.
function Get-PublicUrl {
    $names = @(Invoke-Docker ps --filter "label=io.vietstar-one.instance=$Watch" --filter 'label=io.vietstar-one.role=server' --format '{{.Names}}')
    if (-not $names.Count) { Write-Warning "$Watch runs no server; its public address and certificate are not probed."; return $null }
    $setting = Invoke-Docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $names[0] | Where-Object { $_ -like 'VIETSTAR_PUBLIC_URL=https://*' }
    if ($setting) { $setting.Substring('VIETSTAR_PUBLIC_URL='.Length) }
}

function Get-ConfigText([string] $File) { (Get-Content -LiteralPath (Join-Path $configDir $File) -Raw) -replace "`r`n", "`n" }

# What the containers mount: Terraform's directory for each role. Only -Write
# creates the files, and never in a directory that is in use
# (lib/mounted-generations.ps1).
function Get-MountedDirectories([string] $PublicUrl, [switch] $Write) {
    $secrets = Read-Json $secretsFile
    $environment = ($Watch -replace '\Avietstar-(one-)?' -replace '-', ' ').ToUpperInvariant()
    $configuration = [ordered] @{
        alloy = [ordered] @{
            'monitoring.alloy' = Get-ConfigText 'alloy/monitoring.alloy'
            'public.alloy' = $(if ($PublicUrl) { Get-ConfigText 'alloy/public.alloy' })
        }
        prometheus = [ordered] @{ 'prometheus.yml' = Get-ConfigText 'prometheus/prometheus.yml'; 'alerts.yml' = Get-ConfigText 'prometheus/alerts.yml' }
        alertmanager = [ordered] @{
            'alertmanager.json' = New-AlertmanagerConfig $secrets $environment
            'messages.tmpl' = Get-ConfigText 'alertmanager/messages.tmpl'
        }
        loki = [ordered] @{ 'loki.yml' = Get-ConfigText 'loki/loki.yml' }
        tempo = [ordered] @{ 'tempo.yml' = Get-ConfigText 'tempo/tempo.yml' }
        grafana_datasources = [ordered] @{ 'datasources.yml' = Get-ConfigText 'grafana/datasources.yml' }
        grafana_dashboards = [ordered] @{ 'dashboards.yml' = Get-ConfigText 'grafana/dashboards.yml'; 'overview.json' = Get-ConfigText 'grafana/overview.json' }
    }
    $smtpPassword = if ($secrets['smtpUrl']) { (ConvertFrom-SmtpUrl $secrets['smtpUrl']).password }
    $credentials = [ordered] @{
        alertmanager_secrets = [ordered] @{ telegram_token = $secrets['telegramToken']; smtp_password = $smtpPassword; heartbeat_url = $secrets['heartbeatUrl'] }
        grafana_secrets = [ordered] @{ admin_password = $secrets['grafanaPassword'] }
    }
    $directories = Resolve-MountedGeneration $mountedDir $configuration $secrets['generationKey'] -Write:$Write
    $mountedSecrets = Resolve-MountedGeneration $mountedSecretsDir $credentials $secrets['generationKey'] -Write:$Write
    foreach ($role in $mountedSecrets.Keys) { $directories[$role] = $mountedSecrets[$role] }
    $directories
}

# The directory of metric files the collector reads. It is live and shared:
# the DEMO writes its backup results into its own state directory
# (demo/backup.ps1). So only up writes there, after everything else succeeded.
function Get-MetricsDirectory {
    $metrics = if ($watchesDemo) { Join-Path (Resolve-DemoStateBase) 'default/metrics' } else { Join-Path $stateDir 'metrics' }
    if (-not (Test-Path -LiteralPath ([IO.Path]::GetDirectoryName($metrics)))) { throw "The DEMO has no state directory for $metrics; set VIETSTAR_DEMO_STATE_DIR as for task demo:up." }
    $metrics
}

# Each service checks its own new files before a running container is replaced.
function Test-MountedConfiguration($Directories, [string] $PublicUrl) {
    $public = if ($PublicUrl) { @('-e', "PUBLIC_URL=$PublicUrl", '-e', 'PUBLIC_TLS_INSECURE=false') } else { @() }
    $checks = [ordered] @{
        prometheus = @('--entrypoint', 'promtool'), @('check', 'config', '/etc/monitoring/prometheus.yml')
        alertmanager = @('--entrypoint', 'amtool', '-v', "$($Directories.alertmanager_secrets):/run/secrets:ro"), @('check-config', '/etc/monitoring/alertmanager.json')
        loki = @(), @('-config.file=/etc/monitoring/loki.yml', '-verify-config')
        tempo = @(), @('-config.file=/etc/monitoring/tempo.yml', '-config.verify=true')
        alloy = (@('-e', "WATCHED=$Watch", '-e', "MONITORING=$prefix", '-e', 'UNMEASURED=none') + $public), @('validate', '--stability.level=public-preview', '/etc/monitoring')
    }
    foreach ($service in $checks.Keys) {
        $options, $command = $checks[$service]
        $output = & $containerExecutable @dockerArgs run --rm --network none -v "$($Directories[$service]):/etc/monitoring:ro" @options (Resolve-ContainerImage $pinnedImages[$service]) @command 2>&1
        if ($LASTEXITCODE -ne 0) { throw "$service refuses its new configuration, so nothing was changed:`n$($output -join "`n")" }
    }
}

function Get-GrafanaPort($Settings) { $Settings['grafanaPort'] ?? $(if ($watchesDemo) { 3300 } else { 3301 }) }

# Before anything is written: the runtime is that of the watched stack, and this engine has its network.
function Assert-Watched {
    & $containerExecutable @dockerArgs network inspect "$Watch-network" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "$($runtime.Name) has no network $Watch-network: $Watch was not created there. Nothing was changed." }
}

function Invoke-Terraform([switch] $Apply) {
    Initialize-State
    $settings = Read-Json $settingsFile
    if ($GrafanaPort) { $settings['grafanaPort'] = $GrafanaPort; if ($Apply) { Write-PrivateJson $settingsFile $settings } }
    $publicUrl = Get-PublicUrl
    $metrics = Get-MetricsDirectory
    $directories = Get-MountedDirectories $publicUrl -Write:$Apply
    if ($Apply) {
        Test-MountedConfiguration $directories $publicUrl
        New-PrivateDirectory $metrics -AllowExisting
    }
    $sources = [ordered] @{ metrics = ConvertTo-DockerSourcePath $metrics }
    foreach ($role in $directories.Keys) { $sources[$role] = ConvertTo-DockerSourcePath $directories[$role] }
    $variables = @{
        directories = $sources; name_prefix = $prefix; watched = $Watch; public_url = $publicUrl
        grafana_port = Get-GrafanaPort $settings
    } + (Get-MonitoringRuntimeVariables $runtime)
    $variablesFile = Join-Path $stateDir $(if ($Apply) { 'variables.tfvars.json' } else { 'plan.tfvars.json' })
    Write-PrivateJson $variablesFile $variables

    $env:TF_DATA_DIR = Join-Path $stateDir 'terraform-data'
    Invoke-Checked terraform @("-chdir=$environmentDir", 'init', '-input=false', '-reconfigure', '-lockfile=readonly',
        "-backend-config=path=$(Join-Path $stateDir 'terraform.tfstate')") | Out-Null
    $command = if ($Apply) { @('apply', '-auto-approve') } else { @('plan') }
    Invoke-Checked terraform (@("-chdir=$environmentDir") + $command + @('-input=false', '-lock-timeout=30s', '-compact-warnings', "-var-file=$variablesFile")) | Out-Host
    if (-not $Apply) { return }
    Write-MetricFile (Join-Path $metrics 'monitoring.prom') @(
        '# TYPE vietstar_backup_expected gauge', "vietstar_backup_expected $([int] $watchesDemo)"
        '# TYPE vietstar_public_probe_expected gauge', "vietstar_public_probe_expected $([int] [bool] $publicUrl)"
        '# TYPE vietstar_container_memory_measured gauge', "vietstar_container_memory_measured $([int] $variables.memory_measured)")
    Remove-OldGeneration $mountedDir @($directories.Values)
    Remove-OldGeneration $mountedSecretsDir @($directories.Values)
}

function Get-Query([string] $Expression) {
    $url = "http://127.0.0.1:9090/api/v1/query?query=$([uri]::EscapeDataString($Expression))"
    $answer = & $containerExecutable @dockerArgs exec "$prefix-prometheus" wget -q -O - $url 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    @(($answer | ConvertFrom-Json -AsHashtable).data.result)
}

function Get-Channels {
    $secrets = Read-Json $secretsFile
    [ordered] @{
        Telegram = [bool] ($secrets['telegramChatId'] -and $secrets['telegramToken'])
        Email = [bool] ($secrets['emailTo'] -and $secrets['smtpUrl'])
        'Outside heartbeat' = [bool] $secrets['heartbeatUrl']
    }
}

function Invoke-Up {
    $stale = Get-SecretSyncWarning $secretsFile
    if ($stale) { Write-Warning $stale }
    Invoke-Terraform -Apply
    # Every part answers the collector and the collector's writes arrive. Only an answer from after the change counts:
    # Prometheus still returns that of a replaced container for minutes.
    $applied = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Wait-Until { @(Get-Query "up{job=`"monitoring`"} == 1 and timestamp(up{job=`"monitoring`"}) > $applied" | Where-Object { $_ }).Count -eq 5 } 'The monitoring stack' 180
    $settings = Read-Json (Join-Path $stateDir 'variables.tfvars.json')
    Write-Host "Watching $Watch. Grafana: http://localhost:$($settings.grafana_port) (user admin; task monitoring:password)."
    $channels = Get-Channels
    foreach ($channel in $channels.Keys) { Write-Host "  $channel`: $(if ($channels[$channel]) { 'configured' } else { 'NOT configured' })" }
    if (-not ($channels['Telegram'] -or $channels['Email'])) { Write-Warning 'No alert reaches anyone yet: set a channel (vietstar-docs:monitoring, Set it up).' }
}

function Invoke-Configure {
    if (-not $Name) { throw 'Pass -Name; the value is read from standard input.' }
    Initialize-State
    $value = "$([Console]::In.ReadLine())".Trim()
    $key = @{ 'telegram-token' = 'telegramToken'; 'telegram-chat' = 'telegramChatId'; 'smtp-url' = 'smtpUrl'
        'email-to' = 'emailTo'; 'email-from' = 'emailFrom'; 'heartbeat-url' = 'heartbeatUrl' }[$Name]
    $definition = Get-SecretDefinitions 'monitoring' | Where-Object { $_.key -eq $key }
    # Never echoed, a wrong one included.
    if ($value -and $value -cnotmatch $definition.pattern) { throw "That is not a valid $Name." }
    if ($value -and $Name -eq 'smtp-url') { $null = ConvertFrom-SmtpUrl $value }
    $values = Read-Json $secretsFile
    if ($value) { $values[$key] = $value } else { $values.Remove($key) }
    Write-PrivateJson $secretsFile $values
    if ($fromDoppler) { Write-Warning "The credentials come from Doppler: set $($definition.name) there as well, or the next task secrets:sync stops at the difference." }
    Write-Host "$Name $(if ($value) { 'saved' } else { 'removed' }). Run task monitoring:up to apply it."
}

# Grafana reads the mounted password only when it creates its database, so a new
# one is set in the running Grafana, through standard input, and then kept. With
# Doppler the new one is what task secrets:sync wrote; otherwise it is generated.
function Update-GrafanaPassword {
    Initialize-State
    $secrets = Read-Json $secretsFile
    if (-not $fromDoppler) { $secrets['grafanaPassword'] = New-HexSecret 16 }
    $secrets['grafanaPassword'] | & $containerExecutable @dockerArgs exec -i "$prefix-grafana" grafana cli admin reset-admin-password --password-from-stdin 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Grafana did not accept a new password; the old one still applies. Is the stack running?' }
    Write-PrivateJson $secretsFile $secrets
}

# Through Alertmanager like a real alert, so it proves the channels.
function Invoke-TestAlert {
    $now = [DateTime]::UtcNow
    $starts, $ends = $now, $now.AddMinutes(1) | ForEach-Object { $_.ToString('yyyy-MM-ddTHH:mm:ssZ') }
    Invoke-Docker exec "$prefix-alertmanager" amtool --alertmanager.url=http://127.0.0.1:9093 alert add TestAlert severity=warning `
        "--annotation=summary=A test sent by task monitoring:test-alert. Nothing is wrong." "--start=$starts" "--end=$ends"
    Write-Host 'Sent. It arrives within a minute on every configured channel, and its recovery some minutes later.'
}

# Grafana for the owner's other devices, on the same port number: Serve only, so
# never the internet, and no other mapping of this device changes.
function Invoke-Tailscale {
    $port = Get-GrafanaPort (Read-Json $settingsFile)
    $deviceHost = Get-DeviceHost
    if ($Off) { Disable-TailnetServe $deviceHost $port "http://127.0.0.1:$port" } else { Enable-TailnetServe $deviceHost $port "http://127.0.0.1:$port" }
}

function Invoke-Remove {
    if (-not $Confirm) { throw "remove deletes $prefix with every metric, log and trace it collected; repeat with -Confirm. The watched stack is not touched." }
    $filter = "label=io.vietstar-one.instance=$prefix"
    $containers = @(Invoke-Docker ps -aq --filter $filter)
    if ($containers) { Invoke-Docker rm -f @containers | Out-Null }
    $volumes = @(Invoke-Docker volume ls -q --filter $filter)
    if ($volumes) { Invoke-Docker volume rm @volumes | Out-Null }
    $networks = @(Invoke-Docker network ls -q --filter $filter)
    if ($networks) { Invoke-Docker network rm @networks | Out-Null }
    foreach ($item in 'terraform.tfstate', 'terraform.tfstate.backup', 'terraform-data', 'variables.tfvars.json', 'plan.tfvars.json', 'mounted', 'mounted-secrets') {
        $path = Join-Path $stateDir $item
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }
    Write-Host "Removed $prefix; its settings and credentials stay in $stateDir."
}

# configure and tailscale ask no engine.
if ($Action -notin 'configure', 'tailscale') {
    $runtime = Resolve-MonitoringRuntime $Watch $stateDir -Changes:($Action -in 'plan', 'up')
    Use-ContainerRuntime $runtime
}
if ($Action -in 'plan', 'up') { Assert-Watched }

switch ($Action) {
    'plan' { Invoke-InState { Invoke-Terraform } }
    'up' { Invoke-InState { Invoke-Up } }
    'status' {
        Invoke-Docker ps -a --filter "label=io.vietstar-one.instance=$prefix" --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' | Out-Host
        foreach ($alert in @(Get-Query 'ALERTS{alertstate="firing",alertname!="Watchdog"}' | Where-Object { $_ })) {
            Write-Host "FIRING $($alert.metric.severity): $($alert.metric.alertname) $($alert.metric.probe)$($alert.metric.name)"
        }
    }
    'logs' {
        if (-not $Service) { throw 'Pass -Service.' }
        Invoke-Docker logs --tail 200 "$prefix-$Service" | Out-Host
    }
    { $_ -in 'stop', 'start' } {
        $names = @(Invoke-Docker ps -aq --filter "label=io.vietstar-one.instance=$prefix")
        if (-not $names) { throw "$prefix is not provisioned. Run task monitoring:up." }
        Invoke-Docker $Action @names | Out-Null
    }
    'configure' { Invoke-InState { Invoke-Configure } }
    'password' { Invoke-InState { if ($New) { Update-GrafanaPassword } else { Initialize-State }; (Read-Json $secretsFile)['grafanaPassword'] } }
    'test-alert' { Invoke-TestAlert }
    'tailscale' { Invoke-Tailscale }
    'remove' { Invoke-InState { Invoke-Remove } }
}
