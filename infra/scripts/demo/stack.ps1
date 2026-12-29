# The release stack of a DEMO instance (.NET backend, Angular renderer,
# Keycloak): its three images, the realm file and every container's credential
# files. Dot-sourced by demo.ps1; uses its instance state and helpers.

$releaseImages = @('backend', 'web', 'keycloak')
$realm = 'vietstar'

# Docker cannot change the healthcheck of a container that exists, but the
# provider plans such a change as an update in place that changes nothing. The
# plan then stays open, and every later blue-green step stops on it
# (Assert-PlanSafety). These containers have to be replaced instead.
function Get-HealthcheckUpdates($Plan) {
    @($Plan['resource_changes'] | Where-Object {
            $_ -and $_.type -ceq 'docker_container' -and ($_.change.actions -join ',') -ceq 'update' -and
            ($_.change.before.healthcheck | ConvertTo-Json -Depth 5 -Compress) -cne ($_.change.after.healthcheck | ConvertTo-Json -Depth 5 -Compress)
        } | ForEach-Object { $_.address })
}

# Writes the plan to $File and returns it as data, planned again with a
# replacement for every container whose healthcheck changes.
function New-Plan([string] $File, [string[]] $Options) {
    Invoke-Terraform @Options | Out-Null
    $plan = Invoke-Terraform show -json $File | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
    $replaced = @(Get-HealthcheckUpdates $plan)
    if (-not $replaced.Count) { return $plan }
    Write-Host "Healthcheck changed, which Docker applies only to a new container: replacing $($replaced -join ', ')."
    $again = $Options + @($replaced | ForEach-Object { "-replace=$_" })
    Invoke-Terraform @again | Out-Null
    Invoke-Terraform show -json $File | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
}

# A release names the three images by repository and tag: <repo>:sha-<commit>
# (published by the release workflow as <repo>-backend, -web and -keycloak) or
# <repo>:local-<tag> (local builds named the same way).
function Assert-Image([string] $Reference) {
    if ($Reference -notmatch '^[a-z0-9][a-z0-9./_-]*:(sha-[0-9a-f]{7,40}|local-[a-z0-9.-]+)$') {
        throw "Invalid release '$Reference'. Use <repo>:sha-<commit> (e.g. ghcr.io/<owner>/vietstar-one:sha-<commit>, in lower case) or <repo>:local-<tag>."
    }
}

# The three image tags of a release, unresolved (a plan preview needs no pull).
function Get-ImageTags([string] $Reference) {
    Assert-Image $Reference
    $repository, $tag = $Reference -split ':', 2
    $tags = [ordered] @{}
    foreach ($name in $releaseImages) { $tags[$name] = "${repository}-${name}:$tag" }
    $tags
}

# The images of a release, as immutable references: published images by
# digest (pulled first), local builds by their local tag.
function Get-Image([string] $Reference) {
    $tags = Get-ImageTags $Reference
    $repository, $tag = $Reference -split ':', 2
    $images = [ordered] @{}
    foreach ($name in $releaseImages) {
        $image = $tags[$name]
        if ($tag.StartsWith('local-')) {
            & $containerExecutable @dockerArgs image inspect --format '{{.Id}}' $image 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Local image $image is not present." }
            $images[$name] = $image
            continue
        }
        Write-Host "Pulling $image ..."
        & $containerExecutable @dockerArgs pull --quiet $image | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Could not pull $image. For private GHCR images run '$containerExecutable login ghcr.io' once with a read:packages token (see docs/deployment/demo.md, Pull access to GHCR)."
        }
        $digests = @(Invoke-Docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' $image |
            Where-Object { $_ -like "$repository-$name@sha256:*" })
        if (-not $digests.Count) { throw "$image has no registry digest." }
        $images[$name] = "$($digests[0])".Trim()
    }
    $images
}

# Keycloak's mail server: the test mailbox of a verification instance, the
# relay of the settings and secrets (smtp://user:password@host:port with
# STARTTLS), or none (the realm's placeholders: email is not delivered).
function Get-RealmSmtp($Settings, $Secrets) {
    if ($Settings['test_mailbox_port']) {
        return @{ VIETSTAR_SMTP_HOST = "$prefix-mailpit"; VIETSTAR_SMTP_PORT = '1025'; VIETSTAR_SMTP_STARTTLS = 'false'
            VIETSTAR_SMTP_AUTH = 'false'; VIETSTAR_SMTP_USER = ''; VIETSTAR_SMTP_PASSWORD = ''; VIETSTAR_SMTP_FROM = 'no-reply@vietstar.test' }
    }
    # The relay URL is a credential (secrets file); the sender may also be a setting.
    $smtp = $Secrets['smtp'] ?? $Settings['smtp']
    if (-not $smtp -or -not $smtp['url'] -or -not $smtp['from']) { return @{} }
    # Two encrypted modes, both with certificate and host-name checks: smtp:// requires STARTTLS (Keycloak refuses
    # to send when the relay does not offer it) and smtps:// is implicit TLS. Nothing falls back to plain SMTP.
    $relay = [uri] $smtp['url']
    $implicit = switch ($relay.Scheme) {
        'smtp' { $false }
        'smtps' { $true }
        default { throw "SMTP_URL must be smtp:// (STARTTLS, port 587 by default) or smtps:// (implicit TLS, port 465 by default)." }
    }
    $user, $password = if ($relay.UserInfo) { @($relay.UserInfo -split ':', 2 | ForEach-Object { [uri]::UnescapeDataString($_) }) } else { '', '' }
    $from = [regex]::Match($smtp['from'], '<([^>]+)>').Groups[1].Value
    @{ VIETSTAR_SMTP_HOST = $relay.Host; VIETSTAR_SMTP_PORT = "$(if ($relay.Port -gt 0) { $relay.Port } elseif ($implicit) { 465 } else { 587 })"
        VIETSTAR_SMTP_STARTTLS = "$(-not $implicit)".ToLowerInvariant(); VIETSTAR_SMTP_SSL = "$implicit".ToLowerInvariant(); VIETSTAR_SMTP_AUTH = $(if ($user) { 'true' } else { 'false' })
        VIETSTAR_SMTP_USER = $user; VIETSTAR_SMTP_PASSWORD = "$password"; VIETSTAR_SMTP_FROM = $(if ($from) { $from } else { $smtp['from'] }) }
}

# Fills the realm-as-code placeholders (VIETSTAR_* only; Keycloak's own
# ${...} message keys stay) with the instance's values.
function Format-Realm($Settings, $Secrets) {
    $values = @{
        VIETSTAR_KEYCLOAK_REALM = $realm
        VIETSTAR_KEYCLOAK_SSL_REQUIRED = 'external'
        VIETSTAR_OIDC_CLIENT_SECRET = $Secrets.oidc_client_secret
        VIETSTAR_KEYCLOAK_PROVISIONER_SECRET = $Secrets.provisioner_secret
        VIETSTAR_PUBLIC_URL = $Settings.public_url
        VIETSTAR_BACKCHANNEL_LOGOUT_URL = 'http://server:8000/api/auth/backchannel-logout'
    }
    $smtp = Get-RealmSmtp $Settings $Secrets
    foreach ($key in $smtp.Keys) { $values[$key] = $smtp[$key] }
    $template = Get-Content -LiteralPath (Join-Path $root 'infra/keycloak/realm/vietstar.json') -Raw
    [regex]::Replace($template, '\$\{(VIETSTAR_[A-Z0-9_]+)(?::([^}]*))?\}', {
            param($match)
            $name = $match.Groups[1].Value
            # JSON-escaped: the placeholders sit inside string literals.
            if ($values.ContainsKey($name)) { $json = [string] ($values[$name] | ConvertTo-Json -Compress); return $json.Substring(1, $json.Length - 2) }
            if ($match.Groups[2].Success) { return $match.Groups[2].Value }
            throw "The realm file needs $name, which demo.ps1 does not set."
        })
}

# Writes every container's credential files from the instance's secrets;
# Terraform receives only their directories.
function Sync-SecretFiles {
    $secrets = Read-Json $secretsFile
    Assert-SecretValues $secrets 'demo' $secretsFile
    $stale = Get-SecretSyncWarning $secretsFile
    if ($stale) { Write-Warning $stale }
    $settings = Get-Settings
    $databaseUrl = (Get-State).credentials.value.database_url
    $values = [ordered] @{
        postgres = [ordered] @{ postgres_password = $secrets.postgres_password; keycloak_db_password = $secrets.keycloak_db_password }
        garage = [ordered] @{ rpc_secret = $secrets.garage_rpc_secret; admin_token = $secrets.garage_admin_token }
        keycloak = [ordered] @{ 'keycloak.conf' = "db=postgres`ndb-password=$($secrets.keycloak_db_password)" }
        realm = [ordered] @{ 'vietstar-realm.json' = Format-Realm $settings $secrets }
        server = [ordered] @{
            database_url = $databaseUrl
            oidc_client_secret = $secrets.oidc_client_secret
            data_protection_key = $secrets.data_protection_key
            s3_access_key_id = $secrets.garage_access_key
            s3_secret_access_key = $secrets.garage_secret_key
        }
        worker = [ordered] @{ database_url = $databaseUrl; keycloak_provisioner_secret = $secrets.provisioner_secret }
    }
    $directories = Write-StackSecretFiles (Join-Path $privateDir 'mounted-secrets') $values $secrets $secretsFile
    # Containers with volumes besides the bind mount need the /host_mnt form on Docker Desktop.
    foreach ($role in 'postgres', 'garage') { $directories[$role] = ConvertTo-DockerSourcePath $directories[$role] }
    Write-PrivateJson $secretDirectoriesFile ([ordered] @{ secret_directories = $directories })
}

# Writes the containers' credential files and returns their directories. The
# optional Cloudflare Tunnel connector gets its token file only when the
# secrets hold cloudflare_tunnel_token; otherwise its directory is null, so
# Terraform keeps the connector off, and a token file left from before is
# removed (docs/deployment/cloudflare-tunnel.md).
function Write-StackSecretFiles([string] $Base, $Values, $Secrets, [string] $Source) {
    $token = $Secrets['cloudflare_tunnel_token']
    if ($token -and ($token -isnot [string] -or $token -match '\s')) {
        throw "Invalid credentials in ${Source}: cloudflare_tunnel_token must be one word with no spaces or line breaks."
    }
    $Values['cloudflared'] = [ordered] @{ tunnel_token = $token }
    $directories = Write-MountedSecretFiles $Base $Values
    if (-not $token) { $directories.cloudflared = $null }
    $directories
}

# Keycloak reports healthy while it is still importing the realm at first
# start; sign-in works once the realm's discovery document is served.
function Wait-Realm([int] $Seconds = 180) {
    $settings = Get-Settings
    $url = "http://127.0.0.1:$($settings.http_port)/auth/realms/$realm/.well-known/openid-configuration"
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while ($true) {
        $status = (Invoke-Http GET $url ([uri] $settings.public_url).Authority).Status
        if ($status -eq 200) { return }
        if ([DateTime]::UtcNow -gt $deadline) { throw "Keycloak did not serve the $realm realm (HTTP $status). See task demo:logs -- -Service keycloak." }
        Start-Sleep -Seconds 2
    }
}

# Credentials a verification instance generates for itself (the real DEMO's
# come from Doppler, docs/security/secrets-management.md).
function New-StackSecrets {
    $secrets = New-HexSecretSet 'keycloak_db_password', 'oidc_client_secret', 'provisioner_secret'
    $secrets['data_protection_key'] = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $secrets
}
