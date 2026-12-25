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
. (Join-Path $PSScriptRoot 'edge-template.ps1')
Initialize-EdgeTest 'candidate-edge' '172.31.247' 'candidate.example.ts.net'
. (Join-Path $PSScriptRoot 'test-harness.ps1')

function Assert-Equal($Actual, $Expected, [string] $What) {
    if ("$Actual" -cne "$Expected") { throw "$What was '$Actual', expected '$Expected'" }
}

# The private-demo robots override is exercised by the DEMO tests; render the public variant.
function Get-RenderedCaddyfile {
    Format-SingleSlotEdge $root 'server:8000' 'web:4000' @{ hosts = "$publicHost 127.0.0.1 localhost"; forwarder = "$forwarderIp/32"; keycloak = 'keycloak' }
}

# Sends one request from the forwarder's address; returns the status and the upstream's report (if any).
function Invoke-Edge([string] $Path, [hashtable] $Headers = @{}, [string] $Method = 'GET', [int] $BodyBytes = 0, [string] $HostName = $publicHost, [int] $Port = 8080) {
    $request = @{ url = "http://${caddyIp}:$Port$Path"; method = $Method; headers = $Headers + @{ Host = $HostName }; bodyBytes = $BodyBytes } | ConvertTo-Json -Compress
    $script = 'const q=JSON.parse(process.env.Q);const r=await fetch(q.url,{method:q.method,headers:q.headers,body:q.bodyBytes?new Uint8Array(q.bodyBytes):undefined,decompress:false});const a=new Uint8Array(await r.arrayBuffer());let b=null;try{b=JSON.parse(new TextDecoder().decode(a))}catch{}console.log(JSON.stringify({status:r.status,body:b,bytes:a.length,encoding:r.headers.get("content-encoding")??"",vary:r.headers.get("vary")??""}))'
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
    Test-Case 'the renderer''s text is compressed with gzip, with Vary' {
        $page = '/products?pad=20000&type=text/html'
        $browser = Invoke-Edge $page @{ 'Accept-Encoding' = 'gzip, deflate, br, zstd' }
        Assert-Equal $browser.encoding 'gzip' 'encoding for a current browser'
        Assert-Equal $browser.vary 'Accept-Encoding' 'Vary'
        if ($browser.bytes -ge 2000) { throw "a 20000-byte page was sent as $($browser.bytes) bytes" }
        Assert-Equal (Invoke-Edge $page @{ 'Accept-Encoding' = 'zstd, br' }).encoding '' 'encoding for a client without gzip'
        Assert-Equal (Invoke-Edge '/main-ABC.js?pad=20000&type=text/javascript' @{ 'Accept-Encoding' = 'gzip' }).encoding 'gzip' 'encoding for a script without a precompressed copy'
        $copy = Invoke-Edge '/main-ABC.js?pad=20000&type=text/javascript&encoding=br' @{ 'Accept-Encoding' = 'gzip, br' }
        Assert-Equal $copy.encoding 'br' 'encoding of an answer the renderer compressed'
        Assert-Equal $copy.bytes 20000 'bytes of an answer the renderer compressed'
        $plain = Invoke-Edge $page @{ 'Accept-Encoding' = 'identity' }
        Assert-Equal $plain.encoding '' 'encoding for a client that accepts none'
        Assert-Equal $plain.bytes 20000 'bytes for a client that accepts none'
    }
    Test-Case 'images, fonts, small answers and every other upstream are sent as they are' {
        $accept = @{ 'Accept-Encoding' = 'gzip, deflate, br, zstd' }
        foreach ($path in '/images/a.webp?pad=20000&type=image/webp', '/media/font.woff2?pad=20000&type=font/woff2', '/?pad=600&type=text/html',
            '/api/large?pad=20000&type=application/json', '/media/catalog/x/thumbnail?pad=20000&type=image/svg%2Bxml', '/sitemap.xml?pad=20000&type=application/xml',
            '/auth/resources/a.css?pad=20000&type=text/css') {
            $result = Invoke-Edge $path $accept
            Assert-Equal $result.encoding '' "encoding for $path"
            Assert-Equal $result.bytes ([int] ($path -replace '.*pad=(\d+).*', '$1')) "bytes for $path"
        }
        $frames = Invoke-Edge '/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts?pad=20000&type=application/grpc-web%2Bproto' ($accept + @{ 'Content-Type' = 'application/grpc-web+proto' }) 'POST'
        Assert-Equal $frames.encoding '' 'encoding for gRPC-Web frames'
        Assert-Equal $frames.bytes 20000 'bytes for gRPC-Web frames'
    }
    Test-Case 'the log has no request header, query string or health probe, for a failed request either' {
        Assert-Equal (Invoke-Edge '/healthz').status 200 'status for /healthz'
        $headers = @{ 'X-Vietstar-Csrf' = 'ONE-TIME'; 'Sec-Ch-Ua' = '"ONE-TIME"'; 'User-Agent' = 'ONE-TIME'; 'X-Unknown-Tomorrow' = 'ONE-TIME' }
        $null = Invoke-Edge '/products/logged-marker?q=0912345678&code=ONE-TIME' $headers
        $null = Invoke-Edge '/products/logged-marker?redirect=/logged-redirect%3Fcode=ONE-TIME' $headers
        docker stop --time 1 "$tag-keycloak" | Out-Null
        try { Assert-Equal (Invoke-Edge '/auth/realms/vietstar/logged-failure?code=ONE-TIME' $headers).status 502 'status without an upstream' }
        finally { docker start "$tag-keycloak" | Out-Null }
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        do {
            Start-Sleep -Milliseconds 200
            $log = docker logs "$tag-caddy" 2>&1 | Out-String
        } until ([regex]::Matches($log, 'vietstar/logged-failure').Count -ge 2 -or [DateTime]::UtcNow -gt $deadline)
        Assert-Equal ($log -match '"uri":"/products/logged-marker"') $true 'a page request is logged, without its query string'
        Assert-Equal ($log -match '"Location":\["/logged-redirect"\]') $true 'a redirect is logged, without its query string'
        Assert-Equal ($log -match '"logger":"http.log.error[^\n]*"uri":"/auth/realms/vietstar/logged-failure"') $true 'a failed request is logged with its error'
        Assert-Equal ($log -match '0912345678|ONE-TIME') $false 'a query string or request header is logged'
        Assert-Equal ($log -match '"uri":"/healthz"') $false 'the probe is logged'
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

Complete-TestRun
