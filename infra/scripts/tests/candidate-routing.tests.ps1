#Requires -Version 7.4
# Tests the Phase 05.6 candidate edge (infra/config/caddy/Caddyfile.candidate.tftpl)
# with the pinned Caddy image on a disposable internal Docker network: stand-in
# upstreams named server (8000), keycloak (8080) and web (4000) report which
# one answered. Checks the routing table, that Keycloak's admin console, master
# realm, health and metrics never leave the network, that native gRPC is
# refused, the host allow-list, the request body limit and the forwarding
# headers. Needs Docker. Run: task test:proxy:candidate
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$images = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/images.json') -Raw | ConvertFrom-Json -AsHashtable
$caddyImage, $bunImage = $images.caddy, $images.bun
$tag = "vietstar-candidate-edge-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$label = "io.vietstar-one.disposable=$tag"
$subnet = '172.31.247'
$forwarderIp, $caddyIp = "$subnet.2", "$subnet.10"
$publicHost = 'candidate.example.ts.net'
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

. (Join-Path $PSScriptRoot 'edge-template.ps1')

# The private-demo robots override is exercised by the DEMO tests; render the public variant.
function Get-RenderedCaddyfile {
    Format-SingleSlotEdge $root 'server:8000' 'web:4000' @{ hosts = "$publicHost 127.0.0.1 localhost"; forwarder = "$forwarderIp/32"; keycloak = 'keycloak' }
}

# Sends one request from the forwarder's address; returns the status and the upstream's report (if any).
function Invoke-Edge([string] $Path, [hashtable] $Headers = @{}, [string] $Method = 'GET', [int] $BodyBytes = 0, [string] $HostName = $publicHost, [int] $Port = 8080) {
    $request = @{ url = "http://${caddyIp}:$Port$Path"; method = $Method; headers = $Headers + @{ Host = $HostName }; bodyBytes = $BodyBytes } | ConvertTo-Json -Compress
    $script = 'const q=JSON.parse(process.env.Q);const r=await fetch(q.url,{method:q.method,headers:q.headers,body:q.bodyBytes?new Uint8Array(q.bodyBytes):undefined});const t=await r.text();let b=null;try{b=JSON.parse(t)}catch{}console.log(JSON.stringify({status:r.status,body:b}))'
    $json = docker run --rm --label $label --network $tag --ip $forwarderIp -e "Q=$request" $bunImage bun -e $script
    $json | Out-String | ConvertFrom-Json -AsHashtable
}

function Assert-Routed([string] $Path, [string] $Service, [hashtable] $Headers = @{}, [string] $Method = 'GET') {
    $result = Invoke-Edge $Path $Headers $Method
    Assert-Equal $result.status 200 "status for $Path"
    Assert-Equal $result.body.service $Service "upstream for $Path"
    Assert-Equal $result.body.path $Path "path seen by $Service"
}

try {
    $null = New-Item -ItemType Directory -Path $work
    [IO.File]::WriteAllText((Join-Path $work 'Caddyfile'), (Get-RenderedCaddyfile))
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'echo-service.ts') (Join-Path $work 'echo-service.ts')
    docker network create --internal --subnet "$subnet.0/24" --label $label $tag | Out-Null
    $upstreams = @{ server = 8000; keycloak = 8080; web = 4000 }
    $address = 20
    foreach ($service in $upstreams.Keys) {
        # Fixed addresses keep the forwarder's address free for the clients.
        $ip = "$subnet.$address"; $address++
        docker run --detach --name "$tag-$service" --network-alias $service --label $label --network $tag --ip $ip --read-only `
            -e "SERVICE=$service" -e "PORT=$($upstreams[$service])" -v "${work}:/test:ro" $bunImage bun /test/echo-service.ts | Out-Null
    }
    docker run --detach --name "$tag-caddy" --label $label --network $tag --ip $caddyIp --read-only --tmpfs /data --tmpfs /config `
        -v "$(Join-Path $work 'Caddyfile'):/etc/caddy/Caddyfile:ro" $caddyImage | Out-Null
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    foreach ($service in $upstreams.Keys) {
        while (-not ((docker logs "$tag-$service" 2>&1 | Out-String) -match "$service ready")) {
            if ([DateTime]::UtcNow -gt $deadline) { throw "The $service stand-in did not start." }
            Start-Sleep -Milliseconds 300
        }
    }
    Write-Host "Candidate edge tests on $tag ($caddyImage)"

    Test-Case 'gRPC-Web goes to the backend HTTP/1.1 listener' {
        Assert-Routed '/vietstar.system.v1.SystemService/Ping' 'server' @{ 'Content-Type' = 'application/grpc-web+proto' } 'POST'
    }
    Test-Case 'native gRPC is refused at the edge' {
        Assert-Equal (Invoke-Edge '/vietstar.system.v1.SystemService/Ping' @{ 'Content-Type' = 'application/grpc' } 'POST').status 415 'status'
    }
    Test-Case 'API, media, robots and sitemaps go to the backend' {
        foreach ($path in '/api/healthz', '/api/auth/login', '/media/catalog/x/display', '/robots.txt', '/sitemap.xml', '/sitemaps/products-1.xml') { Assert-Routed $path 'server' }
    }
    Test-Case 'Keycloak realm endpoints and resources go to Keycloak' {
        foreach ($path in '/auth/realms/vietstar/protocol/openid-connect/auth', '/auth/realms/vietstar/.well-known/openid-configuration', '/auth/resources/abc/login/vietstar/css/login.css') { Assert-Routed $path 'keycloak' }
    }
    Test-Case 'Keycloak admin, master realm, health, metrics and other paths stay private' {
        foreach ($path in '/auth/admin/master/console/', '/auth/admin/realms/vietstar/users', '/auth/realms/master/protocol/openid-connect/token', '/auth/realms/master', '/auth/health/ready', '/auth/metrics', '/auth', '/auth/js/keycloak.js') {
            Assert-Equal (Invoke-Edge $path).status 404 "status for $path"
        }
    }
    Test-Case 'everything else is rendered by the web app' {
        foreach ($path in '/', '/products', '/products/may-phat-dien', '/contact', '/login', '/admin/users') { Assert-Routed $path 'web' }
    }
    Test-Case 'upstreams receive one client address and the https scheme, never client forwarding headers' {
        $result = Invoke-Edge '/api/healthz' @{ 'X-Forwarded-For' = '203.0.113.9, 100.101.102.103'; 'X-Forwarded-Proto' = 'http'; 'Forwarded' = 'for=198.51.100.7'; 'X-Real-IP' = '198.51.100.7'; 'Tailscale-User-Login' = 'owner@example.com' }
        Assert-Equal $result.body.headers['x-forwarded-for'] '100.101.102.103' 'X-Forwarded-For upstream'
        Assert-Equal $result.body.headers['x-forwarded-proto'] 'https' 'X-Forwarded-Proto upstream'
        foreach ($name in 'forwarded', 'x-real-ip', 'tailscale-user-login') { if ($result.body.headers.ContainsKey($name)) { throw "$name reached the upstream" } }
    }
    Test-Case "Keycloak's back-channel logout (http://server:8000) reaches the live server, and nothing else does" {
        $result = Invoke-Edge '/api/auth/backchannel-logout' @{} 'POST' -HostName 'server:8000' -Port 8000
        Assert-Equal $result.status 200 'status'
        Assert-Equal $result.body.service 'server' 'upstream'
        foreach ($path in '/api/readyz', '/', '/auth/realms/vietstar/.well-known/openid-configuration') {
            Assert-Equal (Invoke-Edge $path -HostName 'server:8000' -Port 8000).status 404 "status for $path"
        }
    }
    Test-Case 'unknown hosts are refused' {
        Assert-Equal (Invoke-Edge '/' -HostName 'attacker.example').status 421 'status'
    }
    Test-Case 'request bodies over 1 MiB stop at the edge except image uploads' {
        Assert-Equal (Invoke-Edge '/api/auth/backchannel-logout' @{} 'POST' (2MB)).status 413 'status for a 2 MiB body'
        Assert-Equal (Invoke-Edge '/vietstar.catalog.v1.ProductService/UploadProductImage' @{ 'Content-Type' = 'application/grpc-web+proto' } 'POST' (2MB)).status 200 'status for a 2 MiB upload'
    }
} finally {
    foreach ($id in @(docker ps --all --quiet --filter "label=$label")) { docker rm --force $id 2>$null | Out-Null }
    docker network rm $tag 2>$null | Out-Null
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "$passed passed, $($failures.Count) failed."
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
