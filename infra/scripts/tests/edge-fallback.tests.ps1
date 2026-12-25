#Requires -Version 7.4
# Tests the fallback page of the edge (issue #59, docs/deployment/blue-green.md, "When an upstream is down") with the
# pinned Caddy image on a disposable internal Docker network: who gets the page, its status and headers, what every
# other client gets, how long each failure takes, and recovery without restarting Caddy. The upstreams are stand-ins
# that fail on request (fault-service.ts). The live origin uses slot blue; the preview origin uses slot green, whose
# renderer does not exist. Also checks that Terraform and the tests' own renderer produce the same Caddyfile, and what
# Caddy makes of it. Prints the measured matrix. Takes about a minute, since one case waits out the
# renderer's 30 s. Needs Docker and Terraform. Run: task test:proxy:fallback
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. (Join-Path $PSScriptRoot 'edge-template.ps1')
Initialize-EdgeTest 'edge-fallback' '172.31.245' 'fallback.example.ts.net'
. (Join-Path $PSScriptRoot 'test-harness.ps1')

$browser = @{ Accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8' }
$navigation = $browser + @{ 'Sec-Fetch-Dest' = 'document'; 'Sec-Fetch-Mode' = 'navigate' }
$pageFile = Join-Path $root 'infra/config/caddy/unavailable.html'
$pageText = (Get-Content -LiteralPath $pageFile -Raw) -replace "`r`n", "`n"
$slots = @(@{ name = 'blue'; server = 'server:8001'; web = 'web:4000' }, @{ name = 'green'; server = 'server:8001'; web = 'web-green:4000' })
$sites = @(@{ port = 8080; source = 'blue' }, @{ port = 8081; source = 'green' })
$values = @{ live = 'blue'; hosts = "$publicHost 127.0.0.1 localhost"; forwarder = "$forwarderIp/32"; keycloak = 'keycloak' }
$matrix = [Collections.Generic.List[object]]::new()

function Assert-Equal($Actual, $Expected, [string] $What) {
    if ("$Actual" -cne "$Expected") { throw "$What was '$Actual', expected '$Expected'" }
}

# Starts a client that sends every request of the set at once; Receive-Answers waits for it.
function Send-Requests([string] $Name, [hashtable] $Requests) {
    [IO.File]::WriteAllText((Join-Path $work "$Name.json"), ($Requests | ConvertTo-Json -Depth 5))
    docker run --detach --name "$tag-$Name" --label $label --network $tag -e "TARGET=$caddyIp" -e "HOST=$publicHost" `
        -e "REQUESTS=/test/$Name.json" -v "${work}:/test:ro" $bunImage bun /test/fault-client.ts | Out-Null
}
function Receive-Answers([string] $Name) {
    $null = docker wait "$tag-$Name"
    docker logs "$tag-$Name" 2>$null | Out-String | ConvertFrom-Json -AsHashtable
}

function Get-Kind($Answer) {
    if ($Answer.ended -in 'none', 'closed') { $Answer.ended } elseif ($Answer.body.Contains('Trang web tạm thời gián đoạn')) { 'fallback' }
    elseif ($Answer.ended -eq 'cut') { 'cut off' } elseif ($Answer.body) { 'upstream' } else { 'empty' }
}

# One row of the matrix: the answer must have this status and kind, within these milliseconds.
function Assert-Answer($Answers, [string] $Name, [int] $Status, [string] $Kind, [int] $From = 0, [int] $To = 4000) {
    $answer = $Answers[$Name]
    $actual = Get-Kind $answer
    $matrix.Add([pscustomobject] @{ Scenario = $Name; Expected = "$Status $Kind"; Actual = "$($answer.status) $actual"; Ms = $answer.ms })
    Assert-Equal "$($answer.status) $actual" "$Status $Kind" $Name
    if ($answer.ms -lt $From -or $answer.ms -gt $To) { throw "$Name took $($answer.ms) ms, expected $From to $To" }
}

function Get-ServiceLog([string] $Service) { docker logs "$tag-$Service" 2>&1 | Out-String }

# Closes or opens the port of stand-ins and waits until they did.
function Set-Listening([string[]] $Services, [bool] $Up) {
    $word = if ($Up) { 'listening' } else { 'closed' }
    $before = @{}
    foreach ($service in $Services) {
        $before[$service] = [regex]::Matches((Get-ServiceLog $service), "$service $word").Count
        $file = Join-Path $work "down-$service"
        if ($Up) { Remove-Item -LiteralPath $file } else { $null = New-Item -ItemType File -Path $file }
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    foreach ($service in $Services) {
        while ([regex]::Matches((Get-ServiceLog $service), "$service $word").Count -le $before[$service]) {
            if ([DateTime]::UtcNow -gt $deadline) { throw "$service is not $word." }
            Start-Sleep -Milliseconds 100
        }
    }
}

try {
    $null = New-Item -ItemType Directory -Path $work
    $caddyfile = Format-EdgeCaddyfile $root $values $slots $sites -Noindex
    [IO.File]::WriteAllText((Join-Path $work 'Caddyfile'), $caddyfile)
    foreach ($file in 'fault-service.ts', 'fault-client.ts') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) (Join-Path $work $file) }
    Write-Host "Edge fallback tests on $tag ($caddyImage)"

    Test-Case 'the page is self-contained and uses the colors of the design tokens' {
        $tokens = (Get-Content -LiteralPath (Join-Path $root 'packages/design-tokens/tokens.json') -Raw | ConvertFrom-Json -AsHashtable).color.Values
        foreach ($color in [regex]::Matches($pageText, '#[0-9a-fA-F]{3,8}\b').Value) { if ($color -notin $tokens) { throw "$color is not a design token" } }
        if ($pageText -match '(?i)<script|\son\w+=|\ssrc=|url\(|@import|https?:|http-equiv|gradient|animation') { throw "the page has '$($Matches[0])'" }
        Assert-Equal ([regex]::Matches($pageText, 'href="([^"]*)"').ForEach({ $_.Groups[1].Value }) -join ' ') 'data:,  /' 'links'
    }

    Test-Case 'Terraform and the test renderer produce the same Caddyfile, with and without noindex' {
        $module = Join-Path $work 'render'
        $null = New-Item -ItemType Directory -Path $module
        $template = (Join-Path $root 'infra/config/caddy/Caddyfile.candidate.tftpl') -replace '\\', '/'
        foreach ($noindex in $true, $false) {
            $arguments = $values + @{ slots = $slots; sites = $sites; noindex = $noindex } | ConvertTo-Json -Depth 5
            [IO.File]::WriteAllText((Join-Path $module 'values.json'), $arguments)
            $expression = "base64encode(replace(templatefile(`"$template`", merge(jsondecode(file(`"values.json`")), { unavailable_page = file(`"$($pageFile -replace '\\', '/')`") })), `"\r\n`", `"\n`"))"
            $encoded = ($expression | terraform "-chdir=$module" console | Out-String).Trim().Trim('"')
            $rendered = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))
            Assert-Equal $rendered (Format-EdgeCaddyfile $root $values $slots $sites -Noindex:$noindex) "the Caddyfile with noindex $noindex"
        }
    }

    Test-Case 'Caddy accepts the configuration: one error route a site, a time limit for the renderer only' {
        $mount = "$(Join-Path $work 'Caddyfile'):/etc/caddy/Caddyfile:ro"
        docker run --rm --label $label --network none -v $mount $caddyImage caddy validate --config /etc/caddy/Caddyfile 2>&1 | Out-Null
        $adapted = docker run --rm --label $label --network none -v $mount $caddyImage caddy adapt --config /etc/caddy/Caddyfile 2>$null | Out-String
        $servers = ($adapted | ConvertFrom-Json -AsHashtable -Depth 100).apps.http.servers
        Assert-Equal (($servers.Values | Where-Object { $_['errors'] } | ForEach-Object { $_.listen }) -join ' ') ':8080 :8081' 'listeners with an error route'
        $limits = [regex]::Matches($adapted, '"response_header_timeout":(\d+)').ForEach({ $_.Groups[1].Value }) -join ' '
        Assert-Equal $limits '30000000000 30000000000' 'response header time limits'
        Assert-Equal ($adapted -match '"flush_interval":-1') $true 'gRPC-Web still streams'
    }

    docker network create --internal --subnet "$subnet.0/24" --label $label $tag | Out-Null
    $address = 20
    foreach ($service in @{ web = 4000; server = 8001; keycloak = 8080 }.GetEnumerator()) {
        docker run --detach --name "$tag-$($service.Key)" --network-alias $service.Key --label $label --network $tag --ip "$subnet.$address" --read-only `
            -e "SERVICE=$($service.Key)" -e "PORT=$($service.Value)" -v "${work}:/test:ro" $bunImage bun /test/fault-service.ts | Out-Null
        $address++
    }
    docker run --detach --name "$tag-caddy" --label $label --network $tag --ip $caddyIp --read-only --tmpfs /data --tmpfs /config `
        -v "$(Join-Path $work 'Caddyfile'):/etc/caddy/Caddyfile:ro" $caddyImage | Out-Null
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    foreach ($service in 'web', 'server', 'keycloak') {
        while (-not (Get-ServiceLog $service).Contains("$service listening")) {
            if ([DateTime]::UtcNow -gt $deadline) { throw "The $service stand-in did not start." }
            Start-Sleep -Milliseconds 200
        }
    }
    $started = docker inspect --format '{{.State.StartedAt}}' "$tag-caddy"
    $login = '/auth/realms/vietstar/login'

    # --- Every upstream listens; some requests fail ------------------------------------
    Send-Requests 'faults' @{
        'page' = @{ path = '/products'; headers = $navigation }
        'renderer slow, 3 s' = @{ path = '/slow'; headers = $navigation }
        'renderer slow, 28 s' = @{ path = '/boundary'; headers = $navigation }
        'renderer never answers' = @{ path = '/hang'; headers = $navigation }
        'renderer never answers, script' = @{ path = '/fetch/hang'; headers = @{ Accept = '*/*' } }
        'renderer drops the request' = @{ path = '/dropped'; headers = $navigation }
        'renderer drops the first attempt' = @{ path = '/dropped-once'; headers = $navigation }
        'renderer drops a POST' = @{ path = '/post/dropped'; method = 'POST'; headers = $navigation }
        'renderer disconnects after its headers' = @{ path = '/no-body'; headers = $navigation }
        'renderer disconnects in the page' = @{ path = '/partial'; headers = $navigation }
        'application''s own 502' = @{ path = '/own-502'; headers = $navigation }
        'application''s own 503' = @{ path = '/own-503'; headers = $navigation }
        'application''s own 504' = @{ path = '/own-504'; headers = $navigation }
        'renderer has no address' = @{ path = '/'; headers = $navigation; port = 8081 }
        'API never answers' = @{ path = '/api/hang'; timeout = 35000 }
        'gRPC-Web never answers' = @{ path = '/vietstar.a.v1.B/hang'; method = 'POST'; headers = @{ 'Content-Type' = 'application/grpc-web+proto' }; timeout = 35000 }
        'sign-in redirect' = @{ path = '/auth/realms/vietstar/redirect?code=ONE-TIME'; headers = $navigation }
        'Keycloak slow, 3 s' = @{ path = '/auth/realms/vietstar/slow'; headers = $navigation }
        'Keycloak never answers' = @{ path = '/auth/realms/vietstar/hang'; headers = $navigation; timeout = 35000 }
        'Keycloak drops a sign-in' = @{ path = '/auth/realms/vietstar/dropped'; method = 'POST'; headers = $navigation }
    }
    $faults = Receive-Answers 'faults'

    Test-Case 'a renderer that answers within 30 s is waited for' {
        Assert-Answer $faults 'page' 200 'upstream'
        Assert-Answer $faults 'renderer slow, 3 s' 200 'upstream' 3000 6000
        Assert-Answer $faults 'renderer slow, 28 s' 200 'upstream' 28000 29900
    }
    Test-Case 'a renderer that never answers gives 504 after 30 s, with the page for a browser' {
        Assert-Answer $faults 'renderer never answers' 504 'fallback' 29900 33000
        Assert-Answer $faults 'renderer never answers, script' 504 'empty' 29900 33000
        Assert-Equal ([regex]::Matches((Get-ServiceLog 'web'), 'GET /hang\b').Count) 1 'requests sent to the renderer'
    }
    Test-Case 'a renderer without an address gives 502 on the preview origin, with the page' {
        Assert-Answer $faults 'renderer has no address' 502 'fallback' 4500 8000
    }
    Test-Case 'a dropped GET is tried again, a dropped POST is not' {
        Assert-Answer $faults 'renderer drops the request' 502 'fallback' 4500 8000
        Assert-Answer $faults 'renderer drops the first attempt' 200 'upstream'
        Assert-Equal ([regex]::Matches((Get-ServiceLog 'web'), 'GET /dropped-once').Count) 2 'attempts sent to the renderer'
        Assert-Answer $faults 'renderer drops a POST' 502 'empty'
        Assert-Equal ([regex]::Matches((Get-ServiceLog 'web'), 'POST /post/dropped').Count) 1 'POSTs sent to the renderer'
        Assert-Answer $faults 'Keycloak drops a sign-in' 502 'empty'
        Assert-Equal ([regex]::Matches((Get-ServiceLog 'keycloak'), 'POST ').Count) 1 'POSTs sent to Keycloak'
    }
    Test-Case 'an answer that already began cannot be replaced: the connection breaks, nothing is added' {
        # Caddy had not sent the headers on yet, so the browser sees a closed connection instead of a status.
        Assert-Answer $faults 'renderer disconnects after its headers' 0 'closed'
        Assert-Answer $faults 'renderer disconnects in the page' 200 'cut off'
        # How much of it arrives depends on timing; it is never anything but the renderer's own text.
        $body = $faults['renderer disconnects in the page'].body
        Assert-Equal ('half a page ' * 8000).StartsWith($body, [StringComparison]::Ordinal) $true 'only the renderer''s text in the body'
    }
    Test-Case 'an answer of the application passes through, whatever its status' {
        foreach ($status in 502, 503, 504) { Assert-Answer $faults "application's own $status" $status 'upstream' }
        Assert-Equal $faults["application's own 503"].headers.ContainsKey('retry-after') $false 'Retry-After added'
    }
    Test-Case 'sign-in redirects as before, and API, gRPC-Web and Keycloak got no time limit' {
        Assert-Answer $faults 'sign-in redirect' 302 'empty'
        Assert-Equal $faults['sign-in redirect'].headers.location '/auth/realms/vietstar/login?state=ONE-TIME' 'Location'
        Assert-Answer $faults 'Keycloak slow, 3 s' 200 'upstream' 3000 6000
        foreach ($name in 'API never answers', 'gRPC-Web never answers', 'Keycloak never answers') { Assert-Answer $faults $name 0 'none' 34900 37000 }
    }

    # --- Nothing listens: connections are refused --------------------------------------
    Set-Listening 'web', 'server', 'keycloak' $false
    # Keycloak comes back while this request is still being retried (for up to 30 s).
    Send-Requests 'signin' @{ 'Keycloak back during the retry' = @{ path = $login; headers = $navigation } }
    $json = @{ Accept = 'application/json' }
    $any = @{ Accept = '*/*' }
    $page = @{
        'browser' = @{ path = '/products?q=ONE-TIME'; headers = $navigation }
        'browser without Fetch Metadata' = @{ path = '/'; headers = $browser }
        'Accept: text/html' = @{ path = '/'; headers = @{ Accept = 'text/html' } }
        'Accept: Text/HTML;q=0.5' = @{ path = '/'; headers = @{ Accept = 'Text/HTML;q=0.5' } }
        'HTML after a lower quality' = @{ path = '/'; headers = @{ Accept = 'application/json;q=0.1, text/html;q=1.0' } }
        'HEAD' = @{ path = '/'; method = 'HEAD'; headers = $navigation }
    }
    $empty = @{
        'Accept: */*' = @{ path = '/'; headers = $any }
        'Accept: application/json' = @{ path = '/'; headers = $json }
        'text/html refused with q=0' = @{ path = '/'; headers = @{ Accept = 'application/json, text/html;q=0' } }
        'text/html;q=0.0 first' = @{ path = '/'; headers = @{ Accept = 'text/html;q=0.0, */*' } }
        'JSON preferred to HTML' = @{ path = '/'; headers = @{ Accept = 'application/json, text/html;q=0.5' } }
        'JSON preferred, HTML first' = @{ path = '/'; headers = @{ Accept = 'text/html;q=0.1,application/json' } }
        'JSON first, same quality' = @{ path = '/'; headers = @{ Accept = 'application/json, text/html' } }
        'fetch() that accepts HTML' = @{ path = '/'; headers = $browser + @{ 'Sec-Fetch-Dest' = 'empty'; 'Sec-Fetch-Mode' = 'cors' } }
        'frame' = @{ path = '/'; headers = $browser + @{ 'Sec-Fetch-Dest' = 'iframe'; 'Sec-Fetch-Mode' = 'navigate' } }
        'lazy chunk' = @{ path = '/chunk-BT_7bJSX.js'; headers = $any + @{ 'Sec-Fetch-Dest' = 'script' } }
        'stylesheet' = @{ path = '/styles-BT_7bJSX.css'; headers = @{ Accept = 'text/css,*/*;q=0.1'; 'Sec-Fetch-Dest' = 'style' } }
        'font' = @{ path = '/media/be-vietnam.woff2'; headers = $any + @{ 'Sec-Fetch-Dest' = 'font' } }
        'image' = @{ path = '/images/storefront/a.webp'; headers = @{ Accept = 'image/avif,image/webp,*/*;q=0.8' } }
        'favicon opened as a page' = @{ path = '/favicon.svg'; headers = $navigation }
        'source map' = @{ path = '/main-BT_7bJSX.js.map'; headers = $browser }
        'API opened as a page' = @{ path = '/api/auth/login'; headers = $navigation }
        'readiness' = @{ path = '/api/readyz' }
        'media opened as a page' = @{ path = '/media/catalog/x/display'; headers = $navigation }
        'sitemap opened as a page' = @{ path = '/sitemaps/products-1.xml'; headers = $navigation }
        'gRPC-Web' = @{ path = '/vietstar.a.v1.B/C'; method = 'POST'; headers = $browser + @{ 'Content-Type' = 'application/grpc-web+proto' } }
        'gRPC-Web text' = @{ path = '/vietstar.a.v1.B/C'; method = 'POST'; headers = @{ 'Content-Type' = 'application/grpc-web-text' } }
        'gRPC-Web as GET' = @{ path = '/vietstar.a.v1.B/C'; headers = $browser + @{ 'Content-Type' = 'application/grpc-web+proto' } }
    }
    foreach ($method in 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS') { $empty[$method] = @{ path = '/'; method = $method; headers = $navigation } }
    $steady = @{
        '/healthz' = @{ path = '/healthz' }
        'robots.txt' = @{ path = '/robots.txt'; headers = $navigation }
        'native gRPC' = @{ path = '/vietstar.a.v1.B/C'; method = 'POST'; headers = @{ 'Content-Type' = 'application/grpc' } }
        'Keycloak admin console' = @{ path = '/auth/admin/'; headers = $navigation }
    }
    $crowd = @{}
    foreach ($i in 1..30) { $crowd["visitor $i"] = @{ path = "/products/$i"; headers = $navigation } }
    Send-Requests 'refused' ($page + $empty + $steady + $crowd)
    $refused = Receive-Answers 'refused'

    Test-Case 'a browser that opens a page gets the fallback with the status 502' {
        foreach ($name in $page.Keys | Where-Object { $_ -ne 'HEAD' }) { Assert-Answer $refused $name 502 'fallback' 4500 8000 }
        Assert-Equal $refused['browser'].body $pageText.TrimEnd("`n").Replace('{http.error.status_code}', '502') 'the page'
        Assert-Equal ($faults['renderer never answers'].body -match 'Mã lỗi HTTP 504') $true 'the page names 504'
        foreach ($i in 1..30) { Assert-Equal "$($refused["visitor $i"].status) $(Get-Kind $refused["visitor $i"])" '502 fallback' "visitor $i" }
    }
    Test-Case 'the page has its headers once, the site''s headers, and no Server' {
        $expected = [ordered] @{
            'content-type' = 'text/html; charset=utf-8'; 'cache-control' = 'no-store'; 'retry-after' = '30'
            'x-content-type-options' = 'nosniff'; 'strict-transport-security' = 'max-age=31536000'; 'x-robots-tag' = 'noindex, nofollow'
            'x-frame-options' = 'DENY'; 'referrer-policy' = 'no-referrer'
            'content-security-policy' = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        }
        foreach ($answer in $refused['browser'], $refused['HEAD'], $faults['renderer never answers'], $faults['renderer has no address']) {
            foreach ($name in $expected.Keys) { Assert-Equal $answer.headers[$name] $expected[$name] $name }
            foreach ($name in 'server', 'set-cookie', 'location') { Assert-Equal $answer.headers.ContainsKey($name) $false "$name sent" }
        }
        Assert-Answer $refused 'HEAD' 502 'empty' 4500 8000
    }
    Test-Case 'nobody else gets HTML: the same status and an empty body, with the site''s headers' {
        foreach ($name in $empty.Keys) {
            Assert-Answer $refused $name 502 'empty' 0 8000
            foreach ($header in 'content-type', 'retry-after', 'server') { Assert-Equal $refused[$name].headers.ContainsKey($header) $false "$header for $name" }
            Assert-Equal $refused[$name].headers['strict-transport-security'] 'max-age=31536000' "HSTS for $name"
        }
    }
    Test-Case 'what the edge answers itself stays as it is' {
        Assert-Answer $refused '/healthz' 200 'upstream'
        Assert-Answer $refused 'robots.txt' 200 'upstream'
        Assert-Answer $refused 'native gRPC' 415 'empty'
        Assert-Answer $refused 'Keycloak admin console' 404 'empty'
    }

    # --- Recovery ----------------------------------------------------------------------
    Set-Listening 'web', 'server', 'keycloak' $true
    $signin = Receive-Answers 'signin'
    $after = @{ 'page after recovery' = @{ path = '/products'; headers = $navigation }; 'readiness after recovery' = @{ path = '/api/readyz' }; 'sign-in after recovery' = @{ path = $login; headers = $navigation } }
    foreach ($i in 1..30) { $after["visitor $i"] = @{ path = "/products/$i"; headers = $navigation } }
    Send-Requests 'recovered' $after
    $recovered = Receive-Answers 'recovered'

    Test-Case 'a request that is being retried succeeds when the upstream comes back' {
        # The stand-in answers at once, so the seconds before it are attempts that were refused.
        Assert-Answer $signin 'Keycloak back during the retry' 200 'upstream' 4000 29000
    }
    Test-Case 'the next request after a fallback reaches the application, without restarting Caddy' {
        foreach ($name in $after.Keys | Where-Object { $_ -notlike 'visitor*' }) { Assert-Answer $recovered $name 200 'upstream' }
        foreach ($i in 1..30) { Assert-Equal "$($recovered["visitor $i"].status) $(Get-Kind $recovered["visitor $i"])" '200 upstream' "visitor $i" }
        Assert-Equal (docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$tag-caddy") "$started 0" 'start time and restarts of Caddy'
    }
    Test-Case 'neither the page nor the log holds a query string' {
        Assert-Equal ($refused['browser'].body -match 'ONE-TIME|products') $false 'the address is in the page'
        $log = Get-ServiceLog 'caddy'
        Assert-Equal ($log -match '"logger":"http.log.error[^\n]*"uri":"/products"') $true 'the failure is logged with its path'
        Assert-Equal ($log -match 'ONE-TIME') $false 'a one-time value is logged'
    }
} catch {
    $failures.Add("setup: $($_.Exception.Message)")
    Write-Host "  FAIL  $($_.Exception.Message)"
} finally {
    foreach ($id in @(docker ps --all --quiet --filter "label=$label")) { docker rm --force $id 2>$null | Out-Null }
    docker network rm $tag 2>$null | Out-Null
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

$matrix | Sort-Object Scenario | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
Complete-TestRun
