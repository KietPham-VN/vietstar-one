# Tailscale Serve for the operator scripts: read its state, and publish one
# loopback port to this tailnet. Dot-source it. A port that serves something
# else or has Funnel on (the public internet) is refused, never changed.

# The tests replace it with a fake CLI.
$tailscale = if ($IsWindows) { Join-Path $env:ProgramFiles 'Tailscale/tailscale.exe' } else { 'tailscale' }

function Get-TailscaleStatus {
    if (-not (Get-Command $tailscale -ErrorAction SilentlyContinue)) { throw 'The Tailscale CLI was not found.' }
    $status = & $tailscale status --json 2>$null | Out-String | ConvertFrom-Json -AsHashtable
    if ($LASTEXITCODE -ne 0 -or -not $status) { throw 'tailscale status failed. Is the Tailscale client running and signed in?' }
    $status
}

function Get-DeviceHost {
    $status = Get-TailscaleStatus
    if ($status.BackendState -ne 'Running') { throw "Tailscale is $($status.BackendState); sign in with the Tailscale app first." }
    $name = "$($status.Self.DNSName)".TrimEnd('.').ToLowerInvariant()
    if ($name -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$') { throw 'This device has no MagicDNS name; enable MagicDNS in the tailnet.' }
    $name
}

function Get-ServeConfig {
    $raw = & $tailscale serve status --json 2>$null | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'tailscale serve status failed.' }
    if (-not $raw.Trim() -or $raw.Trim() -eq '{}') { return @{} }
    $raw | ConvertFrom-Json -AsHashtable
}

function Get-ServeTarget($Config, [string] $DeviceHost, [int] $Port) {
    $web = $Config['Web']
    if (-not $web) { return $null }
    $site = $web["${DeviceHost}:$Port"]
    if (-not $site -or -not $site['Handlers']) { return $null }
    $site.Handlers['/']['Proxy']
}

function Test-FunnelOn($Config, [string] $DeviceHost, [int] $Port) {
    $funnel = $Config['AllowFunnel']
    [bool] ($funnel -and $funnel["${DeviceHost}:$Port"])
}

# $Target is a loopback address; --bg keeps the mapping across reboots.
function Enable-TailnetServe([string] $DeviceHost, [int] $Port, [string] $Target) {
    $url = "https://$DeviceHost$(if ($Port -ne 443) { ":$Port" })"
    $config = Get-ServeConfig
    $current = Get-ServeTarget $config $DeviceHost $Port
    if ($current -and $current -cne $Target) { throw "HTTPS port $Port already serves $current. Remove that mapping deliberately first." }
    if (Test-FunnelOn $config $DeviceHost $Port) { throw "Funnel publishes port $Port to the internet. Turn Funnel off for that port first." }
    if ($current -ceq $Target) { Write-Host "Already serving $url -> $Target (tailnet only)."; return }
    & $tailscale serve --bg --yes "--https=$Port" $Target | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'tailscale serve failed.' }
    $after = Get-ServeConfig
    if ((Get-ServeTarget $after $DeviceHost $Port) -cne $Target -or (Test-FunnelOn $after $DeviceHost $Port)) { throw 'Serve did not record the expected private mapping.' }
    Write-Host "Serving $url -> $Target to this tailnet only."
}

function Disable-TailnetServe([string] $DeviceHost, [int] $Port, [string] $Target) {
    $current = Get-ServeTarget (Get-ServeConfig) $DeviceHost $Port
    if (-not $current) { Write-Host "No Serve mapping on port $Port."; return }
    if ($current -cne $Target) { throw "Port $Port serves $current, not $Target; leaving it unchanged." }
    & $tailscale serve "--https=$Port" off | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'tailscale serve off failed.' }
    Write-Host "Removed the Serve mapping on port $Port; other mappings are unchanged."
}
