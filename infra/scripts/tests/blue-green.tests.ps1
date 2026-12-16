#Requires -Version 7.4
# Tests the blue-green switch at the edge (docs/deployment/blue-green.md) with
# the pinned Caddy image, the edge template as environments/demo renders it and
# the routing files demo.ps1 writes (Set-EdgeRouting, demo/slots.ps1), on a
# disposable internal Docker network with stand-in slots:
#
#   app        servers of both slots in one network namespace (8001 blue, 8002 green)
#   web-blue, web-green, keycloak
#
# While a client sends continuous API, gRPC-Web and page requests, the live slot
# is switched back and forth by Set-EdgeRouting itself (an atomic file
# replacement, no reload). Checks that no request fails, that both slots
# answered, that a request in flight during a switch completes on its slot,
# that the preview origin and the back-channel listener follow the routing, that
# an unknown slot is refused before anything changes and fails closed if it
# reaches the file anyway, and that Caddy never restarts. Needs Docker.
# Run: task test:blue-green
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$images = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/images.json') -Raw | ConvertFrom-Json -AsHashtable
$caddyImage, $bunImage = $images.caddy, $images.bun
$tag = "vietstar-blue-green-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$label = "io.vietstar-one.disposable=$tag"
$subnet = '172.31.246'
$forwarderIp, $caddyIp = "$subnet.2", "$subnet.10"
$publicHost = 'demo.example.ts.net'
$work = Join-Path ([IO.Path]::GetTempPath()) $tag
$failures = [Collections.Generic.List[string]]::new()
$passed = 0
. (Join-Path $PSScriptRoot 'edge-template.ps1')

# The routing helpers under test, without the rest of demo.ps1.
$prefix = $tag
$privateDir = $work
$dockerArgs = @()
. (Join-Path $root 'infra/scripts/lib/private-files.ps1')
. (Join-Path $root 'infra/scripts/demo/slots.ps1')

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-Equal($Actual, $Expected, [string] $What) {
    if ("$Actual" -cne "$Expected") { throw "$What was '$Actual', expected '$Expected'" }
}

# One request from the forwarder's address; returns the status and the answering service.
function Invoke-Edge([string] $Path, [int] $Port = 8080, [string] $HostName = $publicHost, [string] $Method = 'GET') {
    $script = "const r=await fetch('http://${caddyIp}:$Port$Path',{method:'$Method',headers:{Host:'$HostName'}});const t=await r.text();let s=null;try{s=JSON.parse(t).service}catch{}console.log(JSON.stringify({status:r.status,service:s}))"
    docker run --rm --label $label --network $tag --ip $forwarderIp $bunImage bun -e $script | Out-String | ConvertFrom-Json -AsHashtable
}

# Set-EdgeRouting against the test's Caddy: the files through the mount, checked from inside Caddy.
function Switch-Edge([string] $Live, [string] $Preview) {
    Set-EdgeRouting $Live $Preview | Out-Null
}

try {
    $null = New-Item -ItemType Directory -Path $work
    New-PrivateDirectory (Join-Path $work 'mounted-secrets') -AllowExisting
    # Terraform would mount <state>/mounted-secrets/edge; the test mounts the same directory.
    Write-EdgeRouting 'blue' 'green'
    $live = Join-Path $work 'mounted-secrets/edge'
    # As environments/demo passes them (main.tf, module caddy).
    $slots = @(@{ name = 'blue'; server = 'app:8001'; web = 'web-blue:4000' }, @{ name = 'green'; server = 'app:8002'; web = 'web-green:4000' })
    $sites = @(@{ port = 8080; source = '{file./etc/caddy/live/live}' }, @{ port = 8081; source = '{file./etc/caddy/live/preview}' })
    $caddyfile = Format-EdgeCaddyfile $root @{ live = '{file./etc/caddy/live/live}'; hosts = "$publicHost 127.0.0.1 localhost"
        forwarder = "$forwarderIp/32"; keycloak = 'keycloak' } $slots $sites -Noindex
    [IO.File]::WriteAllText((Join-Path $work 'Caddyfile'), $caddyfile)
    foreach ($file in 'slot-service.ts', 'load-client.ts') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) (Join-Path $work $file) }
    docker network create --internal --subnet "$subnet.0/24" --label $label $tag | Out-Null
    $standIns = [ordered] @{ app = '8001=server-blue,8002=server-green'; 'web-blue' = '4000=web-blue'; 'web-green' = '4000=web-green'; keycloak = '8080=keycloak' }
    $address = 20
    foreach ($name in $standIns.Keys) {
        docker run --detach --name "$tag-$name" --network-alias $name --label $label --network $tag --ip "$subnet.$address" --read-only `
            -e "SERVICES=$($standIns[$name])" -v "${work}:/test:ro" $bunImage bun /test/slot-service.ts | Out-Null
        $address++
    }
    # As the caddy module runs it: the Caddyfile in the container, the routing directory mounted read-only.
    docker run --detach --name "$prefix-caddy" --label $label --network $tag --ip $caddyIp --read-only --tmpfs /data --tmpfs /config `
        -v "$(Join-Path $work 'Caddyfile'):/etc/caddy/Caddyfile:ro" -v "$($live -replace '\\', '/'):/etc/caddy/live:ro" $caddyImage | Out-Null
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    foreach ($name in $standIns.Keys) {
        while (-not ((docker logs "$tag-$name" 2>&1 | Out-String) -match 'slots ready')) {
            if ([DateTime]::UtcNow -gt $deadline) { throw "The $name stand-in did not start." }
            Start-Sleep -Milliseconds 300
        }
    }
    while ((Invoke-Edge '/healthz').status -ne 200) {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Caddy did not start.' }
        Start-Sleep -Milliseconds 300
    }
    $started = docker inspect --format '{{.State.StartedAt}}' "$prefix-caddy"
    Write-Host "Blue-green edge tests on $tag ($caddyImage)"

    Test-Case 'the live origin serves the live slot and the preview origin the other one' {
        Assert-Equal (Invoke-Edge '/api/x').service 'server-blue' 'live server'
        Assert-Equal (Invoke-Edge '/').service 'web-blue' 'live renderer'
        Assert-Equal (Invoke-Edge '/api/x' 8081).service 'server-green' 'preview server'
        Assert-Equal (Invoke-Edge '/' 8081).service 'web-green' 'preview renderer'
    }

    Test-Case 'switching back and forth under continuous traffic fails no request' {
        docker run --detach --name "$tag-load" --label $label --network $tag --ip "$subnet.4" -e "TARGET=http://${caddyIp}:8080" `
            -e "HOST=$publicHost" -e 'DURATION_MS=14000' -e 'CONCURRENCY=8' -v "${work}:/test:ro" $bunImage bun /test/load-client.ts | Out-Null
        Start-Sleep -Seconds 2
        foreach ($round in 1..3) {
            Switch-Edge 'green' 'blue'; Start-Sleep -Milliseconds 1500
            Switch-Edge 'blue' 'green'; Start-Sleep -Milliseconds 1500
        }
        Switch-Edge 'green' 'blue'
        $null = docker wait "$tag-load"
        $summary = docker logs "$tag-load" | Out-String | ConvertFrom-Json -AsHashtable
        Write-Host "      $($summary.total) requests: $(($summary.services.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name) $($_.Value)" }) -join ', ')"
        if ($summary.failures.Count) { throw "$($summary.failures.Count) of $($summary.total) failed, e.g. $($summary.failures[0] | ConvertTo-Json -Compress)" }
        if ($summary.total -lt 200) { throw "only $($summary.total) requests were sent" }
        foreach ($service in 'server-blue', 'server-green', 'web-blue', 'web-green') {
            if (-not $summary.services[$service]) { throw "$service never answered" }
        }
    }

    Test-Case 'the switch took effect, and the back-channel listener follows the live slot' {
        Assert-Equal (Invoke-Edge '/api/x').service 'server-green' 'live server'
        Assert-Equal (Invoke-Edge '/').service 'web-green' 'live renderer'
        Assert-Equal (Invoke-Edge '/api/x' 8081).service 'server-blue' 'preview server'
        Assert-Equal (Invoke-Edge '/api/auth/backchannel-logout' 8000 'server:8000' 'POST').service 'server-green' 'back-channel'
    }

    Test-Case 'a request in flight during a switch completes on the slot it started on' {
        docker run --detach --name "$tag-slow" --label $label --network $tag --ip "$subnet.3" $bunImage bun -e `
            "const r=await fetch('http://${caddyIp}:8080/api/slow',{headers:{Host:'$publicHost'}});console.log(JSON.stringify({status:r.status,service:(await r.json()).service}))" | Out-Null
        Start-Sleep -Milliseconds 800
        Switch-Edge 'blue' 'green'
        Assert-Equal (Invoke-Edge '/api/x').service 'server-blue' 'new requests after the switch'
        $null = docker wait "$tag-slow"
        $slow = docker logs "$tag-slow" | Out-String | ConvertFrom-Json -AsHashtable
        Assert-Equal "$($slow.status) $($slow.service)" '200 server-green' 'in-flight request'
    }

    Test-Case 'an unknown slot is refused before the routing changes' {
        $refused = $false
        try { Set-EdgeRouting 'purple' 'green' } catch { $refused = $_.Exception.Message -match 'Unknown slot' }
        if (-not $refused) { throw 'Set-EdgeRouting accepted an unknown slot' }
        Assert-Equal (Get-Content -LiteralPath (Join-Path $live 'live') -Raw).Trim() 'blue' 'live file'
        Assert-Equal (Invoke-Edge '/api/x').service 'server-blue' 'live server'
    }

    Test-Case 'an unknown slot in the file fails closed instead of reaching another upstream' {
        [IO.File]::WriteAllText((Join-Path $live 'live'), "purple`n")
        try {
            $response = Invoke-Edge '/api/x'
            Assert-Equal "$($response.status) $($response.service)" '502 ' 'response'
        } finally { Set-EdgeRouting 'blue' 'green' | Out-Null }
        Assert-Equal (Invoke-Edge '/api/x').service 'server-blue' 'live server after the repair'
    }

    Test-Case 'Caddy never restarted' {
        Assert-Equal (docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$prefix-caddy") "$started 0" 'start time and restarts'
    }
} finally {
    foreach ($id in @(docker ps --all --quiet --filter "label=$label")) { docker rm --force $id 2>$null | Out-Null }
    docker network rm $tag 2>$null | Out-Null
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "$passed passed, $($failures.Count) failed."
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
