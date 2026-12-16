#Requires -Version 7.4
# Tests the DEMO proxy chain (audit defect D4) with the pinned Caddy image and
# the Caddyfile template DEMO deploys (Caddyfile.candidate.tftpl, as
# environments/demo renders it) on a disposable internal Docker network:
#
#   forwarder (stands in for the Docker port forwarder that Tailscale Serve
#   and loopback clients arrive through) -> Caddy -> echo upstream
#   direct client (any other container on the network)    -> Caddy
#
# Checks that only the forwarder may name the client, that only its last
# untrusted entry counts, that the upstream receives exactly one address, and
# that Tailscale identity and other forwarding headers are removed. The
# server side (trust only Caddy, rightmost untrusted hop) is covered by
# Forwarded_addresses_are_read_only_from_trusted_proxies in Vietstar.Hosts.Tests.
# Routing and the private Keycloak paths are candidate-routing.tests.ps1.
# Needs Docker. Run: task test:proxy
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$images = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/images.json') -Raw | ConvertFrom-Json -AsHashtable
$caddyImage = $images.caddy
$bunImage = $images.bun
$tag = "vietstar-proxy-test-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$label = "io.vietstar-one.disposable=$tag"
$subnet = '172.31.248'
$forwarderIp, $caddyIp, $directIp = "$subnet.2", "$subnet.10", "$subnet.3"
$publicHost = 'demo.example.ts.net'
$work = Join-Path ([IO.Path]::GetTempPath()) $tag
$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-Equal($Actual, $Expected, [string] $What) {
    if ("$Actual" -cne "$Expected") { throw "$What was '$Actual', expected '$Expected'" }
}

# The Caddyfile as Terraform renders it for the DEMO, with test addresses; every upstream is the echo.
function Get-RenderedCaddyfile {
    $template = (Get-Content -LiteralPath (Join-Path $root 'infra/config/caddy/Caddyfile.candidate.tftpl') -Raw) -replace "`r`n", "`n"
    $rendered = $template.Replace('${hosts}', "$publicHost 127.0.0.1 localhost").Replace('${forwarder}', "$forwarderIp/32")
    $rendered = $rendered.Replace('${server}', 'echo').Replace('${keycloak}', 'echo').Replace('${web}', 'echo')
    $rendered = $rendered -replace '(?m)^%\{ (if noindex|endif) ~\}\n', ''
    if ($rendered -match '\$\{|%\{') { throw 'The test renderer does not know every template directive.' }
    $rendered
}

# Sends one request from a client container at $Ip and returns the upstream's view of the headers.
function Invoke-Through([string] $Ip, [hashtable] $Headers, [string] $Path = '/api/echo') {
    $headerArgs = foreach ($name in $Headers.Keys) { '-H'; "${name}: $($Headers[$name])" }
    $name = "$tag-client-$([Guid]::NewGuid().ToString('N').Substring(0, 6))"
    $json = docker run --rm --name $name --label $label --network $tag --ip $Ip --entrypoint wget $caddyImage `
        -q -O - --header "Host: $publicHost" @(($headerArgs | ForEach-Object { $_ }) -replace '^-H$', '--header') "http://${caddyIp}:8080$Path"
    $json | Out-String | ConvertFrom-Json -AsHashtable
}

try {
    $null = New-Item -ItemType Directory -Path $work
    [IO.File]::WriteAllText((Join-Path $work 'Caddyfile'), (Get-RenderedCaddyfile))
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'echo-headers.ts') (Join-Path $work 'echo-headers.ts')
    docker network create --internal --subnet "$subnet.0/24" --label $label $tag | Out-Null
    docker run --detach --name "$tag-echo" --network-alias echo --label $label --network $tag --ip "$subnet.20" --read-only `
        -v "${work}:/test:ro" $bunImage bun /test/echo-headers.ts | Out-Null
    docker run --detach --name "$tag-caddy" --label $label --network $tag --ip $caddyIp --read-only --tmpfs /data --tmpfs /config `
        -v "$(Join-Path $work 'Caddyfile'):/etc/caddy/Caddyfile:ro" $caddyImage | Out-Null
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 500
        $ready = (docker logs "$tag-echo" 2>&1 | Out-String) -match 'echo ready'
        if ([DateTime]::UtcNow -gt $deadline) { throw 'The echo upstream did not start.' }
    } until ($ready)
    Write-Host "Proxy-chain tests on $tag ($caddyImage)"

    Test-Case 'the forwarder names the tailnet client' {
        $seen = Invoke-Through $forwarderIp @{ 'X-Forwarded-For' = '100.101.102.103' }
        Assert-Equal $seen['x-forwarded-for'] '100.101.102.103' 'X-Forwarded-For upstream'
    }
    Test-Case 'only the last untrusted entry from the forwarder counts' {
        $seen = Invoke-Through $forwarderIp @{ 'X-Forwarded-For' = '203.0.113.9, 100.101.102.103' }
        Assert-Equal $seen['x-forwarded-for'] '100.101.102.103' 'X-Forwarded-For upstream'
    }
    Test-Case 'a forwarder request without a client address is the forwarder' {
        $seen = Invoke-Through $forwarderIp @{}
        Assert-Equal $seen['x-forwarded-for'] $forwarderIp 'X-Forwarded-For upstream'
    }
    Test-Case 'any other peer cannot name a client' {
        $seen = Invoke-Through $directIp @{ 'X-Forwarded-For' = '100.101.102.103' }
        Assert-Equal $seen['x-forwarded-for'] $directIp 'X-Forwarded-For upstream'
    }
    Test-Case 'identity and other forwarding headers never reach the server' {
        $seen = Invoke-Through $forwarderIp @{
            'X-Forwarded-For' = '100.101.102.103'; 'Tailscale-User-Login' = 'owner@example.com'; 'Tailscale-User-Name' = 'Owner'
            'Forwarded' = 'for=198.51.100.7'; 'X-Real-IP' = '198.51.100.7'
        }
        foreach ($name in 'tailscale-user-login', 'tailscale-user-name', 'forwarded', 'x-real-ip') {
            if ($seen.ContainsKey($name)) { throw "$name reached the upstream" }
        }
        Assert-Equal $seen['x-forwarded-for'] '100.101.102.103' 'X-Forwarded-For upstream'
    }
    Test-Case 'gRPC-Web requests get the same single address' {
        $seen = Invoke-Through $forwarderIp @{ 'X-Forwarded-For' = '203.0.113.9, 100.101.102.103'; 'Content-Type' = 'application/grpc-web+proto' } '/vietstar.system.v1.SystemService/Ping'
        Assert-Equal $seen['x-forwarded-for'] '100.101.102.103' 'X-Forwarded-For upstream'
    }
} finally {
    foreach ($id in @(docker ps --all --quiet --filter "label=$label")) { docker rm --force $id 2>$null | Out-Null }
    docker network rm $tag 2>$null | Out-Null
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "$passed passed, $($failures.Count) failed."
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
