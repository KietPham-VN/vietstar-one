# Tailscale Serve, Funnel and doctor actions for demo.ps1, dot-sourced by it:
# the functions read the script's parameters and state ($Instance, $prefix,
# $privateDir, ...) and are not meant to be loaded on their own. What is not
# about an instance is in lib/tailscale.ps1.

function Get-ServePort([string] $PublicUrlValue) {
    $uri = [uri] $PublicUrlValue
    if ($HttpsPort -and $HttpsPort -ne $uri.Port) { throw "-HttpsPort $HttpsPort differs from the instance public URL port $($uri.Port)." }
    $uri.Port
}

function Invoke-TailscaleStatus {
    $status = Get-TailscaleStatus
    $deviceHost = "$($status.Self.DNSName)".TrimEnd('.').ToLowerInvariant()
    Write-Host "Tailscale $($status.Version.Split('-')[0]): $($status.BackendState); this device: $deviceHost"
    Write-Host "  HTTPS certificates: $([bool] ($status.Self['CapMap'] -and $status.Self.CapMap.ContainsKey('https')))"
    Write-Host "  Peers online: $(@($status.Peer.Values | ForEach-Object { $_ } | Where-Object { $_.Online }).Count) of $(@($status.Peer.Values | ForEach-Object { $_ }).Count) (names omitted)"
    $config = Get-ServeConfig
    $web = $config['Web'] ?? @{}
    if (-not $web.Count) { Write-Host '  Serve: no mappings.' }
    foreach ($site in $web.Keys) {
        $proxy = $web[$site].Handlers['/']['Proxy']
        $public = [bool] ($config['AllowFunnel'] -and $config.AllowFunnel[$site])
        Write-Host "  Serve https://$site -> $proxy $(if ($public) { '[FUNNEL: PUBLIC INTERNET]' } else { '[tailnet only]' })"
    }
}

function Invoke-TailscaleServe {
    Assert-Initialized
    $settings = Get-Settings
    $deviceHost = Get-DeviceHost
    $uri = [uri] $settings.public_url
    if ($uri.Host -cne $deviceHost) { throw "The instance public URL host $($uri.Host) is not this device ($deviceHost). Run init with -PublicUrl." }
    $port = Get-ServePort $settings.public_url
    if ($port -notin 443, 8443, 10000) { Write-Warning "Port $port works for tailnet Serve but could never be used with Funnel (443, 8443, 10000)." }
    $target = "http://127.0.0.1:$($settings.http_port)"
    Enable-TailnetServe $deviceHost $port $target
}

function Invoke-TailscaleStop {
    Assert-Initialized
    $settings = Get-Settings
    $deviceHost = Get-DeviceHost
    $port = Get-ServePort $settings.public_url
    $target = "http://127.0.0.1:$($settings.http_port)"
    Disable-TailnetServe $deviceHost $port $target
}

function Invoke-TailscaleFunnel {
    Assert-Initialized
    $settings = Get-Settings
    $deviceHost = Get-DeviceHost
    $port = Get-ServePort $settings.public_url
    $target = "http://127.0.0.1:$($settings.http_port)"
    if ($Off) {
        if (-not (Test-FunnelOn (Get-ServeConfig) $deviceHost $port)) { Write-Host "Funnel is not enabled on port $port."; return }
        & $tailscale funnel "--https=$port" off | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'tailscale funnel off failed.' }
        Write-Host "Funnel disabled on port $port. Restore private access with task demo:tailscale:serve."
        return
    }
    if (-not $ConfirmPublicExposure) {
        throw @"
Funnel publishes $($settings.public_url) to the whole internet. It is prepared but not enabled.
Before enabling it: the owner approves public exposure; the tailnet policy grants the funnel attribute;
noindex is reviewed; real SMTP is configured; the free Personal plan is for non-commercial use only.
Then run: task demo:tailscale:funnel -- -ConfirmPublicExposure
"@
    }
    if ($port -notin 443, 8443, 10000) { throw "Funnel supports only ports 443, 8443 and 10000 (instance uses $port)." }
    & $tailscale funnel --bg --yes "--https=$port" $target | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'tailscale funnel failed (the tailnet policy may not grant the funnel attribute).' }
    Write-Warning "PUBLIC: $($settings.public_url) is reachable from the internet. Disable with task demo:tailscale:funnel -- -Off."
}

function Invoke-TailscaleDoctor {
    Assert-Initialized
    $settings = Get-Settings
    function Report([string] $Name, [bool] $Ok, [string] $Detail = '') {
        Write-Host ('  [{0}] {1}{2}' -f ($Ok ? 'ok' : 'FAIL'), $Name, ($Detail ? " ($Detail)" : ''))
        if (-not $Ok) { $script:doctorFailures++ }
    }
    $script:doctorFailures = 0
    $status = Get-TailscaleStatus
    $prefs = & $tailscale debug prefs 2>$null | Out-String | ConvertFrom-Json -AsHashtable
    $deviceHost = "$($status.Self.DNSName)".TrimEnd('.').ToLowerInvariant()
    Write-Host "Tailscale checks for '$Instance' ($($settings.public_url)):"
    Report 'Client running' ($status.BackendState -eq 'Running') $status.BackendState
    Report 'MagicDNS name matches the public URL' (([uri] $settings.public_url).Host -ceq $deviceHost)
    Report 'HTTPS certificates enabled for the tailnet' ([bool] ($status.Self['CapMap'] -and $status.Self.CapMap.ContainsKey('https')))
    Report 'Not an exit node' (-not $prefs['AdvertiseRoutes'] -or -not (@($prefs.AdvertiseRoutes) | Where-Object { $_ -in '0.0.0.0/0', '::/0' }))
    Report 'Tailscale SSH not enabled by this wrapper' (-not $prefs['RunSSH'])
    $config = Get-ServeConfig
    $port = ([uri] $settings.public_url).Port
    $target = Get-ServeTarget $config $deviceHost $port
    Report 'Serve maps the public URL to this instance' ($target -ceq "http://127.0.0.1:$($settings.http_port)") ($target ?? 'no mapping')
    Report 'Funnel disabled (tailnet only)' (-not (Test-FunnelOn $config $deviceHost $port))
    if ($prefs['ForceDaemon']) { Write-Host '  [ok] Unattended mode: Serve keeps running while signed out' }
    else { Write-Host '  [note] Unattended mode is off: the tailnet URL is unreachable until the owner signs in to Windows (owner decision, see docs/deployment/windows-host.md)' }
    try {
        $response = Invoke-WebRequest -Uri "$($settings.public_url)/api/readyz" -TimeoutSec 15 -SkipHttpErrorCheck
        Report 'HTTPS through Tailscale from this device' ($response.StatusCode -eq 200) "HTTP $($response.StatusCode), certificate valid"
        $page = Invoke-WebRequest -Uri "$($settings.public_url)/" -TimeoutSec 15 -SkipHttpErrorCheck
        Report 'Website through Tailscale' ($page.StatusCode -eq 200)
    } catch {
        Report 'HTTPS through Tailscale from this device' $false $_.Exception.Message
    }
    Write-Host 'Only this device was tested. Check a second tailnet device with docs/deployment/tailscale.md (checklist).'
    if ($script:doctorFailures) { throw "$($script:doctorFailures) check(s) failed." }
}
