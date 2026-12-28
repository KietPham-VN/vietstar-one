#Requires -Version 7.4
# Tests who may name the client at the DEMO edge, on the engine this machine
# runs (rootless Podman or Docker), through a real published loopback port:
#
#   this process (stands in for Tailscale Serve, which also connects to the
#   loopback port) -> the engine's port forwarder -> Caddy -> echo upstream
#   direct client (any other container on the network)       -> Caddy
#
# The engine decides which peer Caddy sees for the loopback port: the network
# gateway on Docker, Caddy's own address behind rootless Podman's rootlessport.
# Terraform renders that peer as the only trusted one (modules/caddy,
# published_port_peer; forwarder.tftest.hcl); the first case fails on an
# engine that delivers the connections from anywhere else, so the rule cannot
# drift from what the engine does. A second edge is rendered as an instance
# with edge_forwarders renders it (two listed peers, the engine's not among
# them): a listed peer names the client, its neighbours do not.
# proxy-chain.tests.ps1 covers the same template with a stand-in forwarder on
# an internal network.
# Needs Podman or Docker. Run: task test:proxy:client-ip
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/container-runtime.ps1')
. (Join-Path $PSScriptRoot 'edge-template.ps1')
Initialize-EdgeTest 'client-ip-test' '172.31.244' 'demo.example.ts.net'
$directIp, $gatewayIp = "$subnet.3", "$subnet.1"
# The edge with edge_forwarders, its two listed peers and the address after them.
$listedEdgeIp, $listedIp, $secondListedIp, $unlistedIp = "$subnet.11", "$subnet.4", "$subnet.5", "$subnet.6"
. (Join-Path $PSScriptRoot 'test-harness.ps1')

$runtime = Resolve-ContainerRuntime
Use-ContainerRuntime $runtime
$caddyImage, $bunImage = (Resolve-ContainerImage $caddyImage), (Resolve-ContainerImage $bunImage)
# The rule of modules/caddy (published_port_peer).
$forwarderIp = if ($runtime.Name -eq 'podman') { $caddyIp } else { $gatewayIp }

function Assert-Equal($Actual, $Expected, [string] $What) {
    if ("$Actual" -cne "$Expected") { throw "$What was '$Actual', expected '$Expected'" }
}

function Get-FreePort {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { $listener.LocalEndpoint.Port } finally { $listener.Stop() }
}

# The Caddyfile as Terraform renders it for the DEMO: the live and the preview site; every upstream is the echo.
function Get-RenderedCaddyfile([string] $Forwarder = "$forwarderIp/32") {
    $values = @{ live = 'blue'; hosts = "$publicHost 127.0.0.1 localhost"; forwarder = $Forwarder; keycloak = 'echo' }
    $sites = @{ port = 8080; source = 'blue' }, @{ port = 8081; source = 'blue' }
    Format-EdgeCaddyfile $root $values @(@{ name = 'blue'; server = 'echo:8000'; web = 'echo:4000' }) $sites -Noindex
}

# One request to a published loopback port, as Tailscale Serve sends it.
function Invoke-Edge([hashtable] $Headers = @{}, [string] $Path = '/api/echo', [int] $Port = $livePort, [string] $HostName = $publicHost) {
    $request = @{ Uri = "http://127.0.0.1:$Port$Path"; Headers = @{ Host = $HostName } + $Headers; SkipHeaderValidation = $true; SkipHttpErrorCheck = $true; TimeoutSec = 15 }
    # A call has a body, and its content type is the request's, not a header of a GET.
    if ($Headers['Content-Type']) { $request.Headers.Remove('Content-Type'); $request += @{ Method = 'Post'; ContentType = $Headers['Content-Type']; Body = [byte[]] @(0, 0, 0, 0, 0) } }
    Invoke-WebRequest @request
}

# What the upstream received for a request through the loopback port.
function Get-Seen([hashtable] $Headers = @{}, [string] $Path = '/api/echo', [int] $Port = $livePort) {
    $response = Invoke-Edge $Headers $Path $Port
    if ($response.StatusCode -ne 200) { throw "$Path answered $($response.StatusCode)" }
    $response.Content | ConvertFrom-Json -AsHashtable
}

# The client the upstream is told about when the loopback peer sends this X-Forwarded-For.
function Get-Client([string] $Forwarded) { (Get-Seen @{ 'X-Forwarded-For' = $Forwarded })['x-forwarded-for'] }

# The same from a container at $Ip on the network: a peer that is not the port forwarder.
function Get-SeenDirectly([string] $Ip, [hashtable] $Headers, [string] $Edge = $caddyIp) {
    $headerArgs = foreach ($name in $Headers.Keys) { '--header'; "${name}: $($Headers[$name])" }
    $name = "$tag-client-$([Guid]::NewGuid().ToString('N').Substring(0, 6))"
    $json = Invoke-Docker run --rm --name $name --label $label --network $tag --ip $Ip --entrypoint wget $caddyImage -q -O - --header "Host: $publicHost" @headerArgs "http://${Edge}:8080/api/echo"
    $json | Out-String | ConvertFrom-Json -AsHashtable
}

try {
    $null = New-Item -ItemType Directory -Path $work
    [IO.File]::WriteAllText((Join-Path $work 'Caddyfile'), (Get-RenderedCaddyfile))
    [IO.File]::WriteAllText((Join-Path $work 'Caddyfile.listed'), (Get-RenderedCaddyfile "$listedIp/32 $secondListedIp/32"))
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'echo-headers.ts') (Join-Path $work 'echo-headers.ts')
    $livePort, $previewPort = (Get-FreePort), (Get-FreePort)
    # Not internal: a port is published. Loopback only, as DEMO publishes it.
    Invoke-Docker network create --subnet "$subnet.0/24" --label $label $tag | Out-Null
    Invoke-Docker run --detach --name "$tag-echo" --network-alias echo --label $label --network $tag --ip "$subnet.20" --read-only `
        -v "${work}:/test:ro" $bunImage bun /test/echo-headers.ts | Out-Null
    Invoke-Docker run --detach --name "$tag-caddy" --label $label --network $tag --ip $caddyIp --read-only --tmpfs /data --tmpfs /config `
        --publish "127.0.0.1:${livePort}:8080" --publish "127.0.0.1:${previewPort}:8081" `
        -v "$(Join-Path $work 'Caddyfile'):/etc/caddy/Caddyfile:ro" $caddyImage | Out-Null
    Invoke-Docker run --detach --name "$tag-caddy-listed" --label $label --network $tag --ip $listedEdgeIp --read-only --tmpfs /data --tmpfs /config `
        -v "$(Join-Path $work 'Caddyfile.listed'):/etc/caddy/Caddyfile:ro" $caddyImage | Out-Null
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 500
        if ([DateTime]::UtcNow -gt $deadline) { throw 'The edge did not start.' }
        $ready = try { (Invoke-Edge).StatusCode -eq 200 } catch { $false }
    } until ($ready)
    do {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'The edge with edge_forwarders did not start.' }
        $ready = try { $null -ne (Get-SeenDirectly $unlistedIp @{} $listedEdgeIp) } catch { $false }
    } until ($ready)
    Write-Host "Client-address tests on $tag ($($runtime.Name), $caddyImage)"

    Test-Case "the loopback port's connections reach Caddy from the peer Terraform trusts ($($runtime.Name))" {
        # Without a forwarded address the client is the peer itself.
        Assert-Equal (Get-Seen)['x-forwarded-for'] $forwarderIp 'the peer of the published port'
    }
    Test-Case 'two clients behind the forwarder arrive as two addresses' {
        Assert-Equal (Get-Client '100.101.102.103') '100.101.102.103' 'the first client'
        Assert-Equal (Get-Client '100.101.102.104') '100.101.102.104' 'the second client'
    }
    Test-Case 'the preview listener resolves the client the same way' {
        Assert-Equal (Get-Seen @{ 'X-Forwarded-For' = '100.101.102.103' } '/api/echo' $previewPort)['x-forwarded-for'] '100.101.102.103' 'the client on the preview port'
    }
    Test-Case 'a peer that is not the forwarder cannot name a client' {
        Assert-Equal (Get-SeenDirectly $directIp @{ 'X-Forwarded-For' = '100.101.102.103' })['x-forwarded-for'] $directIp 'the client of a direct request'
        Assert-Equal (Get-SeenDirectly $directIp @{ 'X-Forwarded-For' = "100.101.102.103, $forwarderIp" })['x-forwarded-for'] $directIp 'the client of a direct request that names the forwarder'
    }
    Test-Case 'no other header names a client, from the forwarder or from anyone' {
        $others = @{
            'Forwarded' = 'for=198.51.100.7;proto=http'; 'X-Real-IP' = '198.51.100.7'; 'CF-Connecting-IP' = '198.51.100.7'
            'True-Client-IP' = '198.51.100.7'; 'X-Client-IP' = '198.51.100.7'; 'X-Forwarded' = 'for=198.51.100.7'; 'X-Cluster-Client-IP' = '198.51.100.7'
        }
        Assert-Equal (Get-Seen $others)['x-forwarded-for'] $forwarderIp 'the client of a forwarder request with other headers only'
        Assert-Equal (Get-Seen ($others + @{ 'X-Forwarded-For' = '100.101.102.103' }))['x-forwarded-for'] '100.101.102.103' 'the client beside other headers'
        $direct = Get-SeenDirectly $directIp ($others + @{ 'X-Forwarded-For' = '100.101.102.103' })
        Assert-Equal $direct['x-forwarded-for'] $directIp 'the client of a direct request with every header'
        foreach ($name in 'forwarded', 'x-real-ip') { if ($direct.ContainsKey($name)) { throw "$name of a direct request reached the upstream" } }
    }
    Test-Case 'a peer listed in edge_forwarders names the client, and only a listed one' {
        $named = @{ 'X-Forwarded-For' = '100.101.102.103' }
        Assert-Equal (Get-SeenDirectly $listedIp $named $listedEdgeIp)['x-forwarded-for'] '100.101.102.103' 'the client behind the first listed peer'
        Assert-Equal (Get-SeenDirectly $secondListedIp @{ 'X-Forwarded-For' = '100.101.102.104' } $listedEdgeIp)['x-forwarded-for'] '100.101.102.104' 'the client behind the second listed peer'
        # The address after the listed ones, and the one before: a list is not a range.
        Assert-Equal (Get-SeenDirectly $unlistedIp $named $listedEdgeIp)['x-forwarded-for'] $unlistedIp 'the client of the address after the listed peers'
        Assert-Equal (Get-SeenDirectly $directIp $named $listedEdgeIp)['x-forwarded-for'] $directIp 'the client of the address before the listed peers'
        # A listed peer's own chain: forged entries lose, a listed hop is skipped, an unlisted hop is the client.
        Assert-Equal (Get-SeenDirectly $listedIp @{ 'X-Forwarded-For' = '203.0.113.9, 100.101.102.103' } $listedEdgeIp)['x-forwarded-for'] '100.101.102.103' 'the client behind a forged hop'
        Assert-Equal (Get-SeenDirectly $listedIp @{ 'X-Forwarded-For' = "100.101.102.103, $secondListedIp" } $listedEdgeIp)['x-forwarded-for'] '100.101.102.103' 'the client before a listed hop'
        Assert-Equal (Get-SeenDirectly $listedIp @{ 'X-Forwarded-For' = "100.101.102.103, $unlistedIp" } $listedEdgeIp)['x-forwarded-for'] $unlistedIp 'the client when the last hop is not listed'
    }
    Test-Case 'the engine''s own peer is not trusted once edge_forwarders leaves it out' {
        # The derived peer of this engine, as a hop in a listed peer's chain: an ordinary client.
        Assert-Equal (Get-SeenDirectly $listedIp @{ 'X-Forwarded-For' = "100.101.102.103, $forwarderIp" } $listedEdgeIp)['x-forwarded-for'] $forwarderIp 'the client when the last hop is the unlisted engine peer'
    }
    Test-Case 'of several hops the last untrusted one counts' {
        Assert-Equal (Get-Client '203.0.113.9, 100.101.102.103') '100.101.102.103' 'the client behind one forged hop'
        Assert-Equal (Get-Client '198.51.100.1,203.0.113.9 ,  100.101.102.103') '100.101.102.103' 'the client behind two forged hops'
        Assert-Equal (Get-Client "100.101.102.103, $forwarderIp") '100.101.102.103' 'the client before a trusted hop'
    }
    Test-Case 'an IPv6 client arrives as one IPv6 address' {
        Assert-Equal (Get-Client '2001:db8::17') '2001:db8::17' 'the IPv6 client'
        Assert-Equal (Get-Client '203.0.113.9, fd7a:115c:a1e0::1234') 'fd7a:115c:a1e0::1234' 'the tailnet IPv6 client'
    }
    Test-Case 'the upstream is told an address, never the text a request carried' {
        $malformed = 'not-an-address', '100.101.102.103, not-an-address', '999.1.1.1', '100.101.102.103;drop', '"100.101.102.103"',
            '100.101.102.103 100.101.102.104', ',', ' ', '<script>', "$('1' * 600)"
        foreach ($value in $malformed) {
            $client = Get-Client $value
            $parsed = $null
            if (-not [Net.IPAddress]::TryParse($client, [ref] $parsed)) { throw "'$value' reached the upstream as '$client'" }
            if ($client -match ',') { throw "'$value' reached the upstream as several addresses" }
        }
    }
    Test-Case 'a request with no usable address is the forwarder itself' {
        Assert-Equal (Get-Client 'not-an-address') $forwarderIp 'the client of a malformed header'
        Assert-Equal (Get-Client $forwarderIp) $forwarderIp 'the client of a header naming only the forwarder'
    }
    Test-Case 'identity and other forwarding headers never reach the upstream' {
        $seen = Get-Seen @{
            'X-Forwarded-For' = '100.101.102.103'; 'X-Forwarded-Proto' = 'http'; 'Tailscale-User-Login' = 'owner@example.com'
            'Tailscale-User-Name' = 'Owner'; 'Forwarded' = 'for=198.51.100.7'; 'X-Real-IP' = '198.51.100.7'
        }
        foreach ($name in 'tailscale-user-login', 'tailscale-user-name', 'forwarded', 'x-real-ip') {
            if ($seen.ContainsKey($name)) { throw "$name reached the upstream" }
        }
        Assert-Equal $seen['x-forwarded-for'] '100.101.102.103' 'X-Forwarded-For upstream'
        Assert-Equal $seen['x-forwarded-proto'] 'https' 'X-Forwarded-Proto upstream'
    }
    Test-Case 'API, gRPC-Web and health routing are unchanged' {
        $health = Invoke-Edge @{ 'X-Forwarded-For' = '100.101.102.103' } '/healthz'
        Assert-Equal "$($health.StatusCode) $($health.Content)" '200 ok' 'the health endpoint'
        $grpcWeb = Get-Seen @{ 'X-Forwarded-For' = '203.0.113.9, 100.101.102.103'; 'Content-Type' = 'application/grpc-web+proto' } '/vietstar.system.v1.SystemService/Ping'
        Assert-Equal $grpcWeb['x-forwarded-for'] '100.101.102.103' 'the client of a gRPC-Web call'
        Assert-Equal (Invoke-Edge @{ 'Content-Type' = 'application/grpc' } '/vietstar.system.v1.SystemService/Ping').StatusCode 415 'native gRPC from outside'
        Assert-Equal (Invoke-Edge @{} '/auth/admin/').StatusCode 404 'the Keycloak admin console'
        Assert-Equal (Invoke-Edge @{} '/api/echo' $livePort 'other.example').StatusCode 421 'another host name'
        $api = Invoke-Edge @{ 'X-Forwarded-For' = '100.101.102.103' }
        Assert-Equal $api.Headers['X-Content-Type-Options'] 'nosniff' 'X-Content-Type-Options'
        Assert-Equal $api.Headers['Strict-Transport-Security'] 'max-age=31536000' 'Strict-Transport-Security'
        Assert-Equal $api.Headers['X-Robots-Tag'] 'noindex, nofollow' 'X-Robots-Tag'
        if ($api.Headers.ContainsKey('Server')) { throw 'the Server header was sent' }
    }
} finally {
    foreach ($id in @(& $containerExecutable @dockerArgs ps --all --quiet --filter "label=$label" 2>$null)) { & $containerExecutable @dockerArgs rm --force $id 2>$null | Out-Null }
    & $containerExecutable @dockerArgs network rm $tag 2>$null | Out-Null
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Complete-TestRun
