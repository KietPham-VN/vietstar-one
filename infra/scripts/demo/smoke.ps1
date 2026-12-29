# The DEMO smoke test through a loopback origin of the edge, and the probe of
# the watch after a switch. Dot-sourced by demo.ps1; uses its instance state and helpers.

function Invoke-Http([string] $Method, [string] $Url, [string] $HostHeader, [string] $ContentType, [byte[]] $Body, [string] $Origin) {
    $handler = [Net.Http.SocketsHttpHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(15)
    try {
        $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($Method), $Url)
        if ($HostHeader) { $request.Headers.Host = $HostHeader }
        if ($Origin) { $request.Headers.TryAddWithoutValidation('Origin', $Origin) | Out-Null }
        if ($null -ne $Body) {
            $request.Content = [Net.Http.ByteArrayContent]::new($Body)
            $request.Content.Headers.TryAddWithoutValidation('Content-Type', $ContentType) | Out-Null
            $request.Headers.TryAddWithoutValidation('X-Grpc-Web', '1') | Out-Null
        }
        $response = $client.Send($request)
        $headers = @{}
        foreach ($pair in @($response.Headers) + @($response.Content.Headers)) { $headers[$pair.Key.ToLowerInvariant()] = $pair.Value -join ', ' }
        [pscustomobject] @{
            Status = [int] $response.StatusCode
            Headers = $headers
            Body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        }
    } finally { $client.Dispose() }
}

# The whole chain as a browser sees it: the edge, the slot's server and
# renderer, Keycloak's public endpoints, and what must never be exposed.
# -Port and -Slot point it at the preview listener and the slot a blue-green
# deploy validates before the switch (demo/slots.ps1); by default the live
# origin and the live slot. -Fault (verification instances) fails it on purpose.
# What a smoke test requires depends on why it runs (docs/deployment/blue-green.md):
#   full             every declared container: task demo:smoke, and after up.
#   candidate        before a deploy's switch, and rollback-target before a
#                    rollback's: the slot being validated and the shared
#                    services. The live slot may be down, which is often why
#                    one recovers, and so may the worker, which the switch
#                    replaces with the destination's release.
#   post-switch      after a deploy's switch, and post-rollback after a
#                    rollback's: the live slot, the shared services and the
#                    worker. The slot just left is the standby, maybe the
#                    broken one.
# A container a scope does not require is reported as degraded, never hidden,
# and hardening findings fail in every scope, for every container.
$smokeDegraded = @()
# The failed checks of the last smoke test that make a slot unsafe to serve,
# as opposed to unavailable: a control read from the engine (-Class
# container), or one seen in a response once the slot answers (-Class
# exposure). Publish-Slot takes such a slot out of service whatever else is up.
# Each smoke test empties it first and adds a finding as soon as it is
# confirmed, so a later inspection that throws does not lose it.
$smokeUnsafe = @()

function Get-SmokeOptional([string] $Scope, [string] $Slot) {
    if ($Scope -eq 'full') { return @() }
    $active = (Get-SlotState)?.active
    $other = Get-OtherSlot $Slot
    $left = @("$prefix-server-$other", "$prefix-web-$other")
    if ($Scope -in 'candidate', 'rollback-target') {
        if ($Slot -eq $active) { throw "Smoke scope $Scope validates the slot that is not live, not $Slot." }
        return $left + "$prefix-worker"
    }
    if ($Slot -ne $active) { throw "Smoke scope $Scope validates the live slot, not $Slot." }
    $left
}

# The declared containers as they run (demo/hardening.ps1), by severity. A
# check that cannot run fails as critical, rather than passing unseen.
function Get-SmokeContainerCheck([string] $Scope, [string] $Slot) {
    $optional = @(Get-SmokeOptional $Scope $Slot)
    try { $findings = @(Get-RuntimeHardeningFindings -Optional $optional) } catch { $findings = @(New-Finding critical "check failed: $($_.Exception.Message)") }
    $check = @{}
    foreach ($severity in 'state', 'critical', 'operational', 'degraded') { $check[$severity] = @($findings | Where-Object Severity -eq $severity | ForEach-Object Message) }
    $check
}

function Invoke-Smoke([int] $Port, [string] $Slot, [string] $Fault,
    [ValidateSet('full', 'candidate', 'rollback-target', 'post-switch', 'post-rollback')] [string] $Scope = 'full') {
    $script:smokeUnsafe = @()
    Assert-Initialized
    $settings = Get-Settings
    $names = Get-ContainerNames
    if (-not $Port) { $Port = $settings.http_port }
    if (-not $Slot) { $Slot = (Get-SlotState)?.active ?? 'blue' }
    $origin = "http://127.0.0.1:$Port"
    $publicHost = ([uri] $settings.public_url).Authority
    $failures = [Collections.Generic.List[string]]::new()
    $serving = $false
    function Check([string] $Name, [bool] $Ok, [string] $Detail = '', [string] $Class = 'function') {
        Write-Host ('  [{0}] {1}{2}' -f ($Ok ? 'ok' : 'FAIL'), $Name, ($Detail ? " ($Detail)" : ''))
        if ($Ok) { return }
        $failures.Add($Name)
        if ($Class -eq 'container' -or ($Class -eq 'exposure' -and $serving)) { $script:smokeUnsafe = @($script:smokeUnsafe) + $Name }
    }
    Wait-Realm
    Write-Host "Smoke test of '$Instance' (slot $Slot, scope $Scope) through $origin as ${publicHost}:"
    if ($Fault) { Check "Injected fault: $Fault" $false 'VIETSTAR_DEMO_DEPLOY_FAULT' }

    $edge = Invoke-Http GET "$origin/healthz" $publicHost
    Check 'Caddy answers' ($edge.Status -eq 200)
    $ready = Invoke-Http GET "$origin/api/readyz" $publicHost
    Check 'Server ready (database reachable)' ($ready.Status -eq 200 -and $ready.Body -eq 'ready')
    # A slot that does not answer fails the response checks for lack of a response, not for exposing anything.
    $serving = $edge.Status -eq 200 -and $ready.Status -eq 200
    $page = Invoke-Http GET "$origin/" $publicHost
    Check 'Storefront rendered by the web container' ($page.Status -eq 200 -and $page.Headers['content-type'] -like 'text/html*') "HTTP $($page.Status)"
    $canonical = [regex]::Match($page.Body, '<link rel="canonical" href="([^"]+)"').Groups[1].Value
    Check 'Canonical links use the public URL' ($canonical -eq '' -or $canonical.StartsWith($settings.public_url)) $canonical
    if ($settings.noindex) { Check 'Private demo is noindex' ($page.Headers['x-robots-tag'] -match 'noindex') }
    Check 'HSTS on the public host' ($page.Headers['strict-transport-security'] -match 'max-age=') -Class exposure
    Check 'No Server header' (-not $page.Headers.ContainsKey('server')) -Class exposure
    Check 'Frame and content-type protection' ($page.Headers['x-frame-options'] -eq 'DENY' -and $page.Headers['x-content-type-options'] -eq 'nosniff') -Class exposure
    Check 'Content-Security-Policy on pages' ($page.Headers['content-security-policy'] -match "frame-ancestors 'none'") -Class exposure
    $asset = [regex]::Match($page.Body, 'src="/?((?:main|chunk|polyfills)-[A-Za-z0-9_-]{8}\.js)"').Groups[1].Value
    Check 'Page loads a content-hashed bundle' ([bool] $asset) $asset
    if ($asset) {
        $script = Invoke-Http GET "$origin/$asset" $publicHost
        Check 'Hashed assets are cacheable' ($script.Status -eq 200 -and $script.Headers['cache-control'] -match 'immutable') $script.Headers['cache-control']
    }
    # gRPC-Web reaches the server: an empty ListPublishedProducts request.
    $frame = [byte[]] @(0, 0, 0, 0, 0)
    $method = "$origin/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts"
    $rpc = Invoke-Http POST $method $publicHost 'application/grpc-web+proto' $frame $settings.public_url
    $grpcStatus = $rpc.Headers['grpc-status'] ?? ([regex]::Match($rpc.Body, 'grpc-status:\s*(\d+)').Groups[1].Value)
    Check 'gRPC-Web routed to the API' ($rpc.Status -eq 200 -and $grpcStatus -eq '0') "HTTP $($rpc.Status), grpc-status $grpcStatus"
    $forged = Invoke-Http POST $method $publicHost 'application/grpc-web+proto' $frame 'https://attacker.example'
    $forgedStatus = $forged.Headers['grpc-status'] ?? ([regex]::Match($forged.Body, 'grpc-status:\s*(\d+)').Groups[1].Value)
    Check 'Untrusted Origin refused' ($forgedStatus -eq '7') "grpc-status $forgedStatus" -Class exposure
    $native = Invoke-Http POST $method $publicHost 'application/grpc' $frame
    Check 'Native gRPC is not exposed' ($native.Status -eq 415) -Class exposure
    $reflection = Invoke-Http POST "$origin/grpc.reflection.v1.ServerReflection/ServerReflectionInfo" $publicHost 'application/grpc-web+proto' $frame
    $reflectionStatus = $reflection.Headers['grpc-status'] ?? ([regex]::Match($reflection.Body, 'grpc-status:\s*(\d+)').Groups[1].Value)
    Check 'Reflection disabled' ($reflectionStatus -eq '12' -or $reflection.Status -ne 200) "grpc-status $reflectionStatus" -Class exposure
    $foreign = Invoke-Http GET "$origin/" 'attacker.example'
    Check 'Unknown hosts refused' ($foreign.Status -eq 421) -Class exposure
    Check 'Documents revalidate (no shared caching)' ($page.Headers['cache-control'] -match 'no-cache|no-store') $page.Headers['cache-control']
    $staff = Invoke-Http GET "$origin/dashboard" $publicHost
    Check 'Staff pages are not publicly cached' ($staff.Headers['cache-control'] -notmatch 'public') $staff.Headers['cache-control'] -Class exposure
    $internal = Invoke-Http GET "$origin/internal/catalog-revision" $publicHost
    Check 'Internal endpoints are not routed' ($internal.Status -eq 404) "HTTP $($internal.Status)" -Class exposure
    if ($settings.noindex) {
        $robots = Invoke-Http GET "$origin/robots.txt" $publicHost
        Check 'robots.txt disallows crawling' ($robots.Status -eq 200 -and $robots.Body -match '(?m)^Disallow: /\s*$')
    }

    # Keycloak: the realm's public endpoints under /auth, nothing else.
    $issuer = "$($settings.public_url)/auth/realms/$realm"
    $discovery = Invoke-Http GET "$origin/auth/realms/$realm/.well-known/openid-configuration" $publicHost
    $discovered = if ($discovery.Status -eq 200) { ($discovery.Body | ConvertFrom-Json).issuer }
    Check 'Keycloak realm published at the public URL' ($discovered -ceq $issuer) "HTTP $($discovery.Status), issuer $discovered"
    foreach ($path in '/auth/admin/', '/auth/realms/master/.well-known/openid-configuration', '/auth/metrics', '/auth/health') {
        $private = Invoke-Http GET "$origin$path" $publicHost
        Check "Keycloak $path not exposed" ($private.Status -eq 404) "HTTP $($private.Status)" -Class exposure
    }
    $login = Invoke-Http GET "$origin/api/auth/login" $publicHost
    Check 'Sign-in redirects to the realm' ($login.Status -eq 302 -and "$($login.Headers['location'])".StartsWith("$issuer/protocol/openid-connect/auth?")) "HTTP $($login.Status)"

    # Only Caddy (the live and preview origins, and a verification mailbox) publish ports, on loopback only.
    # Published bindings look like 127.0.0.1:18090->8080/tcp; bare 8000/tcp is only EXPOSEd.
    $bindings = @(Invoke-Docker ps --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Names}}={{.Ports}}' | Where-Object { $_ -match '->' })
    $allowed = @("$prefix-caddy") + @(if ($purpose -eq 'verify') { "$prefix-mailpit" })
    $unexpected = @($bindings | Where-Object { ($_ -split '=')[0] -notin $allowed -or ($_ -split '=', 2)[1] -match '(^|, )(0\.0\.0\.0|\[::\]):' })
    Check 'Only loopback ports published' (-not $unexpected.Count) (($bindings -join '; ')) -Class container
    # Every existing container but the edge, each slot's under its own name (server and web alias the live
    # slot's). A missing one fails, or is reported, in the container check below.
    $present = @(Invoke-Docker container ls --all --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Names}}')
    $internal = @($names.Keys | Where-Object { $_ -notin 'caddy', 'server', 'web' -and $names[$_] -cin $present })
    foreach ($service in $internal) {
        # Empty for a container that is not running; that one fails 'Declared containers are running'.
        $ports = "$(Invoke-Docker ps --filter "name=^$($names[$service])$" --format '{{.Ports}}')"
        Check "$service not published on the host" ($ports -notmatch '->') $ports -Class container
    }
    $serverEnv = Invoke-Docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $names["server-$Slot"]
    Check 'Server runs with VIETSTAR_ENVIRONMENT=production' ([bool] ($serverEnv | Where-Object { $_ -ceq 'VIETSTAR_ENVIRONMENT=production' })) -Class container
    Check 'Reflection and insecure cookies not configured' (-not ($serverEnv | Where-Object { $_ -match '^VIETSTAR_(GRPC_REFLECTION=1|INSECURE_DEV_COOKIES=1)' })) -Class container
    # Credentials are mounted files (Sync-SecretFiles), never environment values
    # or command-line arguments.
    $secrets = Read-Json $secretsFile
    $secretValues = @(@($secrets.Values) + @(Get-SecretValue $secrets 'smtp.url') |
        Where-Object { $_ -is [string] -and $_.Length -ge 8 })
    $fileSetting = [ordered] @{ postgres = 'POSTGRES_PASSWORD_FILE'; garage = 'GARAGE_RPC_SECRET_FILE'; keycloak = $null
        server = 'DATABASE_URL_FILE'; worker = 'DATABASE_URL_FILE'; web = $null }
    foreach ($service in @($internal | Where-Object { ($_ -replace '-(blue|green)$') -in $fileSetting.Keys })) {
        $setting = $fileSetting[$service -replace '-(blue|green)$']
        $exposed = Invoke-Docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}{{range .Config.Cmd}}{{println .}}{{end}}{{range .Config.Entrypoint}}{{println .}}{{end}}' $names[$service]
        $leaked = @($exposed | Where-Object { $line = $_; $secretValues | Where-Object { $line.Contains($_) } })
        $fileOk = -not $setting -or ($exposed -match "^$setting=/run/secrets/")
        Check "No credential in the $service environment or command" (-not $leaked.Count -and $fileOk) "$($leaked.Count) leaked" -Class container
    }
    # Every declared container as it runs, on both engines: critical and state
    # findings fail, operational and degraded ones are reported.
    $check = Get-SmokeContainerCheck $Scope $Slot
    Check 'Declared containers are running' (-not $check['state'].Count) ($check['state'] -join '; ')
    Check 'Effective container hardening matches the configuration' (-not $check['critical'].Count) ($check['critical'] -join '; ') -Class container
    if ($check['operational'].Count) { Write-Warning "Container settings differ from the configuration: $($check['operational'] -join '; ')" }
    $script:smokeDegraded = $check['degraded']
    if ($check['degraded'].Count) { Write-Warning "Not required by the $Scope check, and not running: $($check['degraded'] -join '; ')" }
    if ($failures.Count) { throw "Smoke test failed: $($failures -join ', ')." }
    Write-Host "Smoke test passed (slot $Slot, from this machine through $origin)."
}

# One probe of the watch; what it returns are its problems. The containers first: one that the engine says does
# not run (stopped, restarting, paused, not healthy) has failed the probe, and the requests could only wait until
# the edge gives up on it (lb_try_duration, 5 s each) to say the same. Only on that answer: an engine that says
# nothing of a container (no status, or an inspect that failed) fails the probe too, as it always did, but nothing
# is concluded from silence, so the requests still go out and the report shows whether the slot served.
function Test-LiveSlot([string] $Origin, [string] $PublicHost, [string] $Slot, [string] $PublicUrl) {
    $down = @(); $silent = @()
    foreach ($name in "$prefix-server-$Slot", "$prefix-web-$Slot") {
        $read = Invoke-NativeCapture $containerExecutable ($dockerArgs + @('container', 'inspect', '--format', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', $name))
        $status = ($read.Output -join ' ').Trim()
        if ($read.ExitCode -ne 0 -or -not $status) { $silent += "the engine did not say whether $name runs (exit $($read.ExitCode))" }
        elseif ($status -notmatch '^running( healthy)?$') { $down += "$name is $status" }
    }
    if ($down.Count) { return $down + $silent }
    try {
        if ((Invoke-Http GET "$Origin/api/readyz" $PublicHost).Status -ne 200) { 'server not ready' }
        if ((Invoke-Http GET "$Origin/" $PublicHost).Status -ne 200) { 'storefront not rendered' }
        $rpc = Invoke-Http POST "$Origin/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts" $PublicHost 'application/grpc-web+proto' ([byte[]] @(0, 0, 0, 0, 0)) $PublicUrl
        if ($rpc.Status -ne 200 -or ($rpc.Headers['grpc-status'] ?? [regex]::Match($rpc.Body, 'grpc-status:\s*(\d+)').Groups[1].Value) -ne '0') { 'catalog call failed' }
    } catch { "request failed: $($_.Exception.Message)" }
    $silent
}
