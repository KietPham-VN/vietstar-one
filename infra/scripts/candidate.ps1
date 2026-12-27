#Requires -Version 7.4
# Operates the Phase 05.6 migration candidate (infra/terraform/environments/candidate):
# the .NET backend, the Angular renderer and Keycloak on an isolated stack with
# synthetic credentials. It never touches DEV or DEMO: its own prefix
# (vietstar-candidate), network, volumes, ports, Terraform state and secrets.
#
# Private files (Terraform state, the generated synthetic secrets, the mounted
# credential files and the rendered realm) live in an owner-only directory
# outside the repository:
#   $VIETSTAR_CANDIDATE_STATE_DIR (process, then user scope on Windows), else
#   a `candidate` directory next to the DEMO state directory (for example
#   D:\State\vietstar-one\candidate beside D:\State\vietstar-one\demo).
# No value comes from Doppler or any other secret store, and none is printed.
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('build', 'up', 'seed', 'status', 'logs', 'stop', 'start', 'bootstrap-admin', 'recover-admin', 'e2e-admin', 'backup', 'restore-verify', 'remove')]
    [string] $Action,
    # logs: one service (server, worker, keycloak, web, caddy, tls, postgres, garage, mailpit).
    [string] $Service,
    # bootstrap-admin: the first administrator; recover-admin: an existing account made administrator again;
    # e2e-admin: the Playwright administrator, either of the two as the database requires.
    # All three read the temporary Keycloak password from standard input.
    [string] $Username,
    [string] $Email,
    # restore-verify: a sealed candidate backup (.tar.age) from backup.
    [string] $Path,
    # restore-verify: restore into another local PostgreSQL image (an upgrade candidate) instead of the pinned one.
    [string] $PostgresImage,
    # remove: required; deletes the candidate's containers, volumes, network and state.
    [switch] $Confirm,
    # up: send metrics and traces to a monitoring stack watching this candidate (docs/infrastructure/monitoring.md).
    [switch] $Telemetry,
    # build: use the images vietstar-{backend,web,keycloak}:local-ci that CI's images job built from this commit and
    # web-e2e loaded, instead of building them again.
    [switch] $Prebuilt,
    # Another candidate stack beside the default one (for example `bench`), with its own prefix, network, ports,
    # host name, Terraform state and synthetic credentials. Select one with -Instance or VIETSTAR_CANDIDATE_INSTANCE.
    [ValidatePattern('\A[a-z0-9]+\z')]
    [string] $Instance = $(if ($env:VIETSTAR_CANDIDATE_INSTANCE) { $env:VIETSTAR_CANDIDATE_INSTANCE } else { 'default' })
)
Set-StrictMode -Version Latest
# ValidatePattern does not run on a default value: a name from the environment is checked here, before any path or
# container name is derived from it.
if ($Instance -cnotmatch '\A[a-z0-9]+\z') { throw "The candidate instance name '$Instance' must be lower-case letters and digits only." }
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

. "$PSScriptRoot/lib/common.ps1"
. "$PSScriptRoot/lib/private-files.ps1"
. "$PSScriptRoot/lib/container-runtime.ps1"

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$scriptsDir = $PSScriptRoot
$environmentDir = Join-Path $root 'infra/terraform/environments/candidate'
$named = $Instance -ne 'default'
$prefix = if ($named) { "vietstar-candidate-$Instance" } else { 'vietstar-candidate' }
$realm = 'vietstar'
# One named instance runs beside the default one: it takes the next subnet and the next loopback ports.
$httpsPort = if ($named) { 18444 } else { 18443 }
$mailpitSmtpPort = if ($named) { 11027 } else { 11026 }
$mailpitWebPort = if ($named) { 18027 } else { 18026 }
$subnet = if ($named) { '172.31.253.0/24' } else { '172.31.252.0/24' }
# Not loopback (the server refuses loopback origins in production); clients map
# it to 127.0.0.1 themselves (curl --resolve, Chromium --host-resolver-rules).
$publicHost = if ($named) { "$Instance.candidate.vietstar.test" } else { 'candidate.vietstar.test' }
$publicUrl = "https://${publicHost}:$httpsPort"
$stateBase = $env:VIETSTAR_CANDIDATE_STATE_DIR
if (-not $stateBase -and $IsWindows) { $stateBase = [Environment]::GetEnvironmentVariable('VIETSTAR_CANDIDATE_STATE_DIR', 'User') }
if (-not $stateBase) { $stateBase = Join-Path ([IO.Path]::GetDirectoryName((Resolve-DemoStateBase))) 'candidate' }
if ($named) { $stateBase = "$($stateBase.TrimEnd('\', '/'))-$Instance" }
$stateBase = [IO.Path]::GetFullPath($stateBase)
if ((Split-Path -Leaf $stateBase) -like '*-podman') { throw 'The -podman state suffix is reserved for the runtime selector.' }
$runtime = Resolve-ContainerRuntime (Join-Path $stateBase 'terraform.tfstate') (Join-Path "$stateBase-podman" 'terraform.tfstate') `
    $env:TF_VAR_docker_context $env:TF_VAR_docker_host
if ($runtime.Name -eq 'podman') { $stateBase = "$stateBase-podman" }
Use-ContainerRuntime $runtime

$secretsFile = Join-Path $stateBase 'secrets.json'
$imagesFile = Join-Path $stateBase 'images.json'
$terraformData = Join-Path $stateBase 'terraform-data'
$services = 'postgres', 'garage', 'mailpit', 'keycloak', 'server', 'worker', 'web', 'caddy', 'tls'
# The candidate runs the server and the renderer in one deployment slot, blue (DEMO switches between blue and green).
function Get-ContainerName([string] $Service) { if ($Service -in 'server', 'web') { "$prefix-$Service-blue" } else { "$prefix-$Service" } }

function Read-Json([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable }

function Write-PrivateJson([string] $File, $Value) {
    $temp = "$File.$([Guid]::NewGuid().ToString('N')).tmp"
    New-PrivateFile $temp (($Value | ConvertTo-Json -Depth 10) + "`n")
    Move-Item -LiteralPath $temp -Destination $File -Force
}

# The state directory is owner-only and never inside the working tree unless ignored.
function Initialize-State {
    Assert-GitIgnoredPath $root $stateBase 'The candidate state directory {0} must be outside the repository or Git-ignored.'
    New-PrivateDirectory $stateBase -AllowExisting
    Assert-PrivateDirectory $stateBase
    if (-not (Test-Path -LiteralPath $secretsFile)) {
        # Synthetic, generated on this machine for the candidate only.
        $secrets = New-HexSecretSet 'postgres_password', 'keycloak_db_password', 'garage_rpc_secret', 'garage_admin_token'
        $secrets['garage_access_key'] = 'GK' + (New-HexSecret 16)
        foreach ($name in 'garage_secret_key', 'oidc_client_secret', 'provisioner_secret') { $secrets[$name] = New-HexSecret }
        $secrets['data_protection_key'] = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
        Write-PrivateJson $secretsFile $secrets
        Write-Host "Generated synthetic candidate credentials in $secretsFile."
    } elseif (-not (Test-PrivateFile $secretsFile)) {
        throw "$secretsFile is not restricted to the current user."
    }
}

function Get-DatabaseUrl($Secrets) {
    New-PostgresUrl 'vietstar_candidate' $Secrets.postgres_password "$prefix-postgres" 'vietstar_candidate'
}

# Fills the realm-as-code placeholders (VIETSTAR_* only; Keycloak's own
# ${...} message keys stay) with the candidate's values.
function Format-Realm($Secrets) {
    $values = @{
        VIETSTAR_KEYCLOAK_REALM = $realm
        VIETSTAR_KEYCLOAK_SSL_REQUIRED = 'external'
        VIETSTAR_SMTP_HOST = "$prefix-mailpit"; VIETSTAR_SMTP_PORT = '1025'
        VIETSTAR_SMTP_FROM = 'no-reply@candidate.invalid'
        VIETSTAR_SMTP_STARTTLS = 'false'; VIETSTAR_SMTP_AUTH = 'false'
        VIETSTAR_SMTP_USER = ''; VIETSTAR_SMTP_PASSWORD = ''
        VIETSTAR_OIDC_CLIENT_SECRET = $Secrets.oidc_client_secret
        VIETSTAR_KEYCLOAK_PROVISIONER_SECRET = $Secrets.provisioner_secret
        VIETSTAR_PUBLIC_URL = $publicUrl
        VIETSTAR_BACKCHANNEL_LOGOUT_URL = 'http://server:8000/api/auth/backchannel-logout'
    }
    $template = Get-Content -LiteralPath (Join-Path $root 'infra/keycloak/realm/vietstar.json') -Raw
    [regex]::Replace($template, '\$\{(VIETSTAR_[A-Z0-9_]+)(?::([^}]*))?\}', {
            param($match)
            $name = $match.Groups[1].Value
            if ($values.ContainsKey($name)) { return $values[$name] }
            if ($match.Groups[2].Success) { return $match.Groups[2].Value }
            throw "The realm file needs $name, which the candidate does not set."
        })
}

# Writes every container's credential files; Terraform receives only paths.
function Sync-SecretFiles {
    $secrets = Read-Json $secretsFile
    $databaseUrl = Get-DatabaseUrl $secrets
    $keycloakConf = @(
        'db=postgres'
        "db-password=$($secrets.keycloak_db_password)"
    ) -join "`n"
    $values = [ordered] @{
        postgres = [ordered] @{ postgres_password = $secrets.postgres_password; keycloak_db_password = $secrets.keycloak_db_password }
        garage = [ordered] @{ rpc_secret = $secrets.garage_rpc_secret; admin_token = $secrets.garage_admin_token }
        keycloak = [ordered] @{ 'keycloak.conf' = $keycloakConf }
        realm = [ordered] @{ 'vietstar-realm.json' = Format-Realm $secrets }
        server = [ordered] @{
            database_url = $databaseUrl
            oidc_client_secret = $secrets.oidc_client_secret
            data_protection_key = $secrets.data_protection_key
            s3_access_key_id = $secrets.garage_access_key
            s3_secret_access_key = $secrets.garage_secret_key
        }
        worker = [ordered] @{ database_url = $databaseUrl; keycloak_provisioner_secret = $secrets.provisioner_secret }
    }
    $directories = Write-MountedSecretFiles (Join-Path $stateBase 'mounted-secrets') $values
    # Containers with volumes besides the bind mount need the /host_mnt form on Docker Desktop.
    foreach ($role in 'postgres', 'garage') { $directories[$role] = ConvertTo-DockerSourcePath $directories[$role] }
    Write-PrivateJson (Join-Path $stateBase 'secret-directories.auto.tfvars.json') ([ordered] @{ secret_directories = $directories })
}

function Connect-StateBackend {
    $env:TF_DATA_DIR = $terraformData
    $env:TF_WORKSPACE = 'default'
    if (-not (Test-Path -LiteralPath (Join-Path $terraformData 'terraform.tfstate'))) {
        Invoke-Checked terraform @("-chdir=$environmentDir", 'init', '-input=false', '-reconfigure',
            "-backend-config=path=$(Join-Path $stateBase 'terraform.tfstate')") | Out-Null
    }
}

# Podman's API expands CapDrop=ALL into the running engine's default bounding
# set. Declare that same set so Terraform can detect any later drift.
function Get-DefaultPodmanCapabilities([string] $Image) {
    $probe = Invoke-Docker create --network none --pull never --label 'io.vietstar-one.purpose=capability-probe' $Image
    try {
        $caps = Invoke-Docker container inspect --format '{{json .BoundingCaps}}' $probe | ConvertFrom-Json
        @($caps | Where-Object { $_ } | ForEach-Object { $_ -creplace '^CAP_', '' })
    } finally { Invoke-Docker rm $probe | Out-Null }
}

function Invoke-Apply([string[]] $Targets = @()) {
    Sync-SecretFiles
    Connect-StateBackend
    $options = @("-chdir=$environmentDir", 'apply', '-input=false', '-auto-approve', '-lock-timeout=30s', '-compact-warnings',
        "-var-file=$(Join-Path $stateBase 'secret-directories.auto.tfvars.json')", "-var-file=$imagesFile",
        '-var', "name_prefix=$prefix", '-var', "subnet=$subnet", '-var', "public_host=$publicHost", '-var', "https_port=$httpsPort",
         '-var=docker_context=', "-var=docker_host=$($runtime.Endpoint)", "-var=container_runtime=$($runtime.Name)",
        '-var', "mailpit_smtp_port=$mailpitSmtpPort", '-var', "mailpit_web_port=$mailpitWebPort")
    if ($runtime.Name -eq 'podman') {
        $options += "-var=capabilities_to_drop=$(ConvertTo-Json -InputObject $podmanCapabilities -Compress)"
    }
    if ($Telemetry) { $options += '-var', 'otlp_endpoint=http://telemetry:4318' }
    foreach ($target in $Targets) { $options += "-target=$target" }
    Invoke-Checked terraform $options | Out-Host
}

function Wait-Healthy([string[]] $Names, [int] $Seconds = 180) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    foreach ($name in $Names) {
        do {
            $status = Invoke-Docker container inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $name
            if ($status -in @('healthy', 'running')) { break }
            if ([DateTime]::UtcNow -gt $deadline) { throw "$name did not become ready ($status). See task candidate:logs -- -Service <name>." }
            Start-Sleep -Seconds 2
        } while ($true)
    }
}

# Keycloak reports healthy once it listens, then creates its schema and imports
# the realm while answering 503: wait until the realm serves its discovery document.
function Wait-Realm([int] $Seconds = 180) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    $probe = "exec 3<>/dev/tcp/127.0.0.1/8080 && printf 'GET /auth/realms/$realm/.well-known/openid-configuration HTTP/1.0\r\nHost: localhost\r\n\r\n' >&3 && head -1 <&3"
    while ($true) {
        $line = & $containerExecutable @dockerArgs container exec "$prefix-keycloak" bash -c $probe 2>$null
        if ("$line" -match '^HTTP/\S+ 200') { return }
        if ([DateTime]::UtcNow -gt $deadline) { throw "Keycloak did not serve the $realm realm ($line). See task candidate:logs -- -Service keycloak." }
        Start-Sleep -Seconds 2
    }
}

# Runs vietstar-admin in a throwaway container on the candidate network with
# the worker's credential files; standard input is passed through.
# -Network and -SecretsDirectory point it at a disposable restored database instead.
function Invoke-Admin([string[]] $Arguments, $InputText, [string] $Network = "$prefix-network",
    [string] $SecretsDirectory = (Join-Path $stateBase 'mounted-secrets/worker'), [switch] $PassThru) {
    $images = Read-Json $imagesFile
    $secrets = $SecretsDirectory -replace '\\', '/'
    $runArgs = @('run', '--rm', '-i', '--network', $Network, '--read-only', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges:true', '--user', '1654:1654',
        '--mount', "type=bind,source=$secrets,target=/run/secrets,readonly",
        '-e', 'VIETSTAR_ENVIRONMENT=production', '-e', 'DATABASE_URL_FILE=/run/secrets/database_url',
        '-e', "VIETSTAR_OIDC_AUTHORITY=$publicUrl/auth/realms/$realm",
        '-e', 'VIETSTAR_KEYCLOAK_INTERNAL_URL=http://keycloak:8080/auth/',
        '-e', 'VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE=/run/secrets/keycloak_provisioner_secret',
        '--label', "io.vietstar-one.instance=$prefix", '--label', 'io.vietstar-one.role=admin-task',
        $images.images.backend, '/app/vietstar-admin') + $Arguments
    $output = @(if ($null -ne $InputText) { $InputText | & $containerExecutable @dockerArgs @runArgs 2>&1 } else { & $containerExecutable @dockerArgs @runArgs 2>&1 }) | ForEach-Object { "$_" }
    $exit = $LASTEXITCODE
    $output | Out-Host
    if ($exit -ne 0) { throw "vietstar-admin $($Arguments[0]) failed (exit $exit)." }
    if ($PassThru) { , @($output) }
}

function Initialize-Garage {
    $secrets = Read-Json $secretsFile
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $secrets.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $secrets.garage_secret_key
    try { & "$PSScriptRoot/garage.ps1" -Action init -Container "$prefix-garage" -Environment candidate -Runtime $runtime }
    finally { Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue }
}

function Invoke-Build {
    Initialize-State
    $commit = (Invoke-Checked git @('-C', $root, 'rev-parse', '--short=12', 'HEAD')).Trim()
    $dirty = (Invoke-Checked git @('-C', $root, 'status', '--porcelain')) -join ''
    $tag = if ($dirty) { "local-$commit-dirty" } else { "local-$commit" }
    $images = [ordered] @{}
    foreach ($name in 'backend', 'web', 'keycloak') {
        if ($Prebuilt) {
            $images[$name] = "vietstar-${name}:local-ci"
            Invoke-Docker image inspect --format '{{.Id}}' $images[$name] | Out-Null
            continue
        }
        $reference = "vietstar-candidate-${name}:$tag"
        $dockerfile = Join-Path $root "docker/$name.Dockerfile"
        $options = @()
        if ($runtime.Name -eq 'podman') {
            $reference = "localhost/$reference"
            $options = @('--layers', '--ignorefile', "$dockerfile.dockerignore")
        }
        Write-Host "Building $reference ..."
        $buildArgs = @('build', '-f', $dockerfile, '-t', $reference,
            '--label', 'io.vietstar-one.purpose=migration-candidate') + $options + $root
        Invoke-Docker @buildArgs | Out-Host
        $images[$name] = $reference
    }
    Write-PrivateJson $imagesFile ([ordered] @{ images = $images })
}

# Each PostgreSQL major version has its own volume: moving the candidate to
# another one would start it on an empty database beside the old. The data is
# synthetic, so the candidate is recreated instead (restore-verify
# -PostgresImage tests a backup on another version).
function Assert-CandidatePostgresMajor {
    $running = Get-ContainerPostgres "$prefix-postgres"
    if (-not $running) { return }
    $from, $to = $running.Major, (Get-PostgresMajor $pinnedImages.postgres)
    if ($from -ne $to) {
        throw "The candidate runs PostgreSQL $from and the pin is $to. Its data is synthetic: back it up if needed (task candidate:backup), then task candidate:remove -- -Confirm and task candidate:up."
    }
}

function Invoke-Up {
    Initialize-State
    if (-not (Test-Path -LiteralPath $imagesFile)) { throw 'Build the candidate images first: task candidate:build.' }
    $podmanCapabilities = @()
    if ($runtime.Name -eq 'podman') {
        $podmanCapabilities = @(Get-DefaultPodmanCapabilities (Read-Json $imagesFile).images.backend)
    }
    Assert-CandidatePostgresMajor
    Write-Host 'Provisioning the network, PostgreSQL and Garage ...'
    Invoke-Apply @('module.network', 'module.postgres', 'docker_container.pod', 'module.garage')
    Wait-Healthy @("$prefix-postgres", "$prefix-garage")
    Initialize-Garage
    Write-Host 'Applying migrations ...'
    Invoke-Admin @('migrate')
    Write-Host 'Applying the full configuration ...'
    Invoke-Apply
    Wait-Healthy @($services | ForEach-Object { (Get-ContainerName $_) }) 300
    Wait-Realm
    if ($runtime.Name -eq 'podman') {
        foreach ($name in @("$prefix-app") + @('keycloak', 'server', 'worker', 'web', 'tls' | ForEach-Object { Get-ContainerName $_ })) {
            $bounds = Invoke-Docker container inspect --format '{{json .BoundingCaps}}' $name | ConvertFrom-Json
            if (@($bounds | Where-Object { $_ }).Count) { throw "$name has an unexpected Linux capability in its bounding set." }
        }
    }
    Write-Host "Candidate ready at $publicUrl (map $publicHost to 127.0.0.1 in the client; internal CA). Test mailbox: http://127.0.0.1:$mailpitWebPort."
}

# The developer administrator that task setup seeds. Its first password is synthetic, generated once on this
# machine and kept in the owner-only accounts.json; Keycloak marks it temporary and asks for a new one at the first
# sign-in. Safe to run again: vietstar-admin changes nothing once an administrator exists.
function Invoke-Seed {
    Initialize-State
    $accountsFile = Join-Path $stateBase 'accounts.json'
    if (-not (Test-Path -LiteralPath $accountsFile)) {
        Write-PrivateJson $accountsFile ([ordered] @{
                url = $publicUrl
                username = 'admin'
                email = 'admin@example.test'
                first_password = 'dev-' + (New-HexSecret 16)
                note = 'Keycloak asks for a new password at the first sign-in; this file keeps only the first one.'
            })
    } elseif (-not (Test-PrivateFile $accountsFile)) {
        throw "$accountsFile is not restricted to the current user."
    }
    $account = Read-Json $accountsFile
    $output = Invoke-Admin @('bootstrap-admin', '--username', $account.username, '--email', $account.email, '--password-stdin') $account.first_password -PassThru
    if (($output -join "`n") -match 'already exists') {
        Write-Host "Nothing changed: an administrator already exists (task setup's, unless another one was bootstrapped first)."
    }
    Write-Host "Sign in at $publicUrl as '$($account.username)' with the first password in $accountsFile. Test mailbox: http://127.0.0.1:$mailpitWebPort."
}

# The Playwright administrator for this run's password (scripts/ci/e2e.sh). An empty database (a new or recreated
# stack) gets it as the first administrator. A stack that kept its database already has one: the named account is then
# made administrator again with this run's password, signing it out everywhere. Nothing keeps the password between
# runs, so no surviving file can disagree with a recreated database.
function Invoke-E2eAdmin([string] $Password) {
    $output = Invoke-Admin @('bootstrap-admin', '--username', $Username, '--email', $Email, '--password-stdin') $Password -PassThru
    if (($output -join "`n") -notmatch 'already exists') { return }
    $since = Get-CandidateClock
    try { Invoke-Admin @('recover-admin', '--username', $Username, '--confirm', '--password-stdin') $Password }
    catch {
        throw "An administrator exists but '$Username' could not be reset: $($_.Exception.Message) Use the administrator's own name as E2E_ADMIN_IDENTIFIER, or recreate the stack (remove -Confirm, then up)."
    }
    Wait-IdentityOutbox $since
}

function Invoke-CandidatePsql([string] $Sql, [hashtable] $Variables = @{}) {
    $secrets = Read-Json $secretsFile
    Invoke-Psql "$prefix-postgres" 'vietstar_candidate' $secrets.postgres_password 'vietstar_candidate' $Sql $Variables
}

# The database's clock, so events can be compared with the moment a recovery started.
function Get-CandidateClock {
    $rows = Invoke-CandidatePsql "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD`"T`"HH24:MI:SS.US`"Z`"');"
    [string] $rows[0]
}

# recover-admin signs the account out everywhere through the outbox: the worker calls Keycloak's user logout a moment
# later, and that call would also end a sign-in the suite made in between. So the run starts only once that sign-out
# (an identity event recorded since $Since) has completed, that is, reached Keycloak, and no identity event is pending
# or processing. The run fails if an event of this recovery is dead (a replay could end the suite's session) or
# skipped (an operator skipped it, so it never reached Keycloak). Dead events from earlier runs do not block it.
function Wait-IdentityOutbox([string] $Since, [int] $TimeoutSeconds = 120) {
    $sql = @"
SELECT count(*) FILTER (WHERE state IN ('pending', 'processing')),
       count(*) FILTER (WHERE state IN ('dead', 'skipped') AND created_at >= :'since'::timestamptz),
       count(*) FILTER (WHERE event_type = 'identity.user.sessions_revoked' AND created_at >= :'since'::timestamptz
                          AND state = 'completed')
FROM outbox_events WHERE event_type LIKE 'identity.%';
"@
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ($true) {
        $unfinished, $failed, $delivered = ([string] (Invoke-CandidatePsql $sql @{ since = $Since })[0]).Split('|') | ForEach-Object { [int] $_ }
        if ($failed -gt 0) {
            throw "The administrator's sign-out did not reach Keycloak (a dead or skipped outbox event); see task candidate:logs -- -Service worker, or recreate the stack (remove -Confirm, then up)."
        }
        if ($unfinished -eq 0 -and $delivered -gt 0) { return }
        if ((Get-Date) -gt $deadline) {
            throw "The worker has not delivered the administrator's sign-out within $TimeoutSeconds s; see task candidate:logs -- -Service worker."
        }
        Start-Sleep -Seconds 1
    }
}

function Invoke-Remove {
    if (-not $Confirm) { throw 'remove deletes the candidate containers, volumes, network and state (synthetic data only); repeat with -Confirm.' }
    # This instance only: another candidate stack on the machine keeps its containers and data.
    $filter = "label=io.vietstar-one.instance=$prefix"
    $containers = @(Invoke-Docker ps -aq --filter $filter)
    if ($containers) { Invoke-Docker rm -f @containers | Out-Null }
    $volumes = @(Invoke-Docker volume ls -q --filter $filter)
    if ($volumes) { Invoke-Docker volume rm @volumes | Out-Null }
    $networks = @(Invoke-Docker network ls -q --filter $filter)
    # The collector of a monitoring stack that still watches this candidate is the one foreign member of its network.
    foreach ($network in $networks) {
        foreach ($collector in @(Invoke-Docker ps -aq --filter "network=$network" --filter 'label=io.vietstar-one.purpose=monitoring')) {
            Invoke-Docker network disconnect --force $network $collector | Out-Null
        }
    }
    if ($networks) { Invoke-Docker network rm @networks | Out-Null }
    foreach ($item in 'terraform.tfstate', 'terraform.tfstate.backup', 'terraform-data', 'mounted-secrets') {
        $path = Join-Path $stateBase $item
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }
    Write-Host "Removed the candidate's containers, volumes, network and state; the synthetic secrets and image list stay in $stateBase."
}

# --- Backup and restore verification: candidate/backup.ps1 -------------------------
. (Join-Path $PSScriptRoot 'candidate/backup.ps1')

switch ($Action) {
    'build' { Invoke-Build }
    'up' { Invoke-Up }
    'seed' { Invoke-Seed }
    'status' {
        Invoke-Docker ps -a --filter "label=io.vietstar-one.instance=$prefix" --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' | Out-Host
    }
    'logs' {
        if ($Service -notin $services) { throw "Pass -Service, one of: $($services -join ', ')." }
        Invoke-Docker logs --tail 200 (Get-ContainerName $Service) | Out-Host
    }
    # Splatted: a nested array would reach docker as one space-joined argument.
    'stop' { $names = @('stop') + @($services | ForEach-Object { (Get-ContainerName $_) }) + "$prefix-app"; Invoke-Docker @names | Out-Null }
    'start' {
        $starting = $services
        if ($runtime.Name -eq 'podman') {
            # Netavark can lease a stopped container's fixed IP to a dynamic client.
            $starting = @('caddy', 'tls') + @($services | Where-Object { $_ -notin 'caddy', 'tls' })
        }
        $names = @('start', "$prefix-app") + @($starting | ForEach-Object { Get-ContainerName $_ })
        Invoke-Docker @names | Out-Null
        Wait-Healthy @($services | ForEach-Object { (Get-ContainerName $_) }) 300
        Wait-Realm
    }
    'bootstrap-admin' {
        if (-not $Username -or -not $Email) { throw 'Pass -Username and -Email; the temporary password is read from standard input.' }
        $password = [Console]::In.ReadLine()
        if (-not $password) { throw 'Pipe the temporary password on standard input.' }
        Invoke-Admin @('bootstrap-admin', '--username', $Username, '--email', $Email, '--password-stdin') $password
    }
    'recover-admin' {
        if (-not $Username) { throw 'Pass -Username; the temporary password is read from standard input.' }
        $password = [Console]::In.ReadLine()
        if (-not $password) { throw 'Pipe the temporary password on standard input.' }
        Invoke-Admin @('recover-admin', '--username', $Username, '--confirm', '--password-stdin') $password
    }
    'e2e-admin' {
        if (-not $Username -or -not $Email) { throw 'Pass -Username and -Email; the password is read from standard input.' }
        $password = [Console]::In.ReadLine()
        if (-not $password) { throw 'Pipe the password on standard input.' }
        Invoke-E2eAdmin $password
    }
    'backup' { $null = Invoke-Backup }
    'restore-verify' { Invoke-RestoreVerify }
    'remove' { Invoke-Remove }
}
