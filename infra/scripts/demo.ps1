#Requires -Version 7.4
# Operates the self-hosted DEMO deployment (infra/terraform/environments/demo):
# a production-configured Vietstar One on this machine, separate from the
# local development stack in every resource. See docs/deployment/demo.md.
#
# Instances: `default` is the real demo; any other name (e.g. `verify`) is a
# disposable verification instance with its own prefix, network, volumes,
# state and secrets. Select one with -Instance or VIETSTAR_DEMO_INSTANCE.
#
# Private files (Terraform state, generated secrets, settings, deployment
# history) live in an owner-only directory outside the repository:
#   $VIETSTAR_DEMO_STATE_DIR (process, then user scope on Windows), default
#   ~/.local/state/vietstar-one/demo/<instance>/
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('init', 'validate', 'plan', 'up', 'status', 'outputs', 'logs', 'stop', 'start', 'restart',
        'bootstrap-admin', 'recover-admin', 'migrate-status', 'deploy', 'rollback', 'history', 'backup', 'restore',
        'restore-verify', 'smoke', 'remove-instance', 'image-build', 'postgres-upgrade', 'postgres-rollback',
        'tailscale-status', 'tailscale-serve', 'tailscale-stop', 'tailscale-doctor', 'tailscale-funnel')]
    [string] $Action,
    [ValidatePattern('^(default|[a-z0-9]{1,16})$')]
    [string] $Instance = $(if ($env:VIETSTAR_DEMO_INSTANCE) { $env:VIETSTAR_DEMO_INSTANCE } else { 'default' }),
    # Release: <repo>:sha-<commit> (the three published images <repo>-backend, -web
    # and -keycloak, deployed by digest) or <repo>:local-<tag> (local builds).
    [string] $Image,
    # init: the https origin users reach; default https://<this device's MagicDNS name>[:port].
    [string] $PublicUrl,
    # init: loopback port of the demo Caddy (Tailscale Serve proxies to it).
    [ValidateRange(0, 65535)] [int] $HttpPort,
    # init: dedicated /24 for the instance network.
    [string] $Subnet,
    # init (verification instances only): loopback port of a private test mailbox.
    [ValidateRange(0, 65535)] [int] $TestMailboxPort,
    # Tailscale Serve/Funnel HTTPS port: 443 for the real demo, 8443 for verification.
    [ValidateRange(0, 65535)] [int] $HttpsPort,
    [string] $Path,
    [ValidateSet('', 'postgres', 'pod', 'garage', 'keycloak', 'server', 'worker', 'web', 'caddy', 'test-mailbox')]
    [string] $Service = '',
    [ValidateRange(1, 10000)] [int] $Tail = 100,
    [string] $Username,
    [string] $Email,
    [string] $DisplayName,
    [switch] $PasswordStdin,
    [switch] $Off,
    [switch] $Keep,
    [switch] $ConfirmRestore,
    [switch] $ConfirmRecover,
    [switch] $ConfirmUpgrade,
    [switch] $ConfirmRemove,
    [switch] $ConfirmPublicExposure
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
# The operator scripts' directory. Files dot-sourced from demo/ and local/ use
# it: inside them $PSScriptRoot names their own folder.
$scriptsDir = $PSScriptRoot
$demoDir = Join-Path $root 'infra/terraform/environments/demo'
. (Join-Path $PSScriptRoot 'lib/common.ps1')
. (Join-Path $PSScriptRoot 'lib/private-files.ps1')
. (Join-Path $PSScriptRoot 'lib/redaction.ps1')
. (Join-Path $PSScriptRoot 'lib/secret-schema.ps1')
$stateBase = Resolve-DemoStateBase
if ($Instance -eq 'instances') { throw "'instances' is reserved; choose another instance name." }
$privateDir = Join-Path $stateBase $Instance
# Terraform's working directory data (backend location, workspace, providers)
# lives with the state it points at, not in the shared repository checkout:
# a run with another VIETSTAR_DEMO_STATE_DIR must never redirect later runs
# to a different state (audit defect D20).
$terraformData = Join-Path $stateBase 'terraform-data'
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$secretsFile = Join-Path $privateDir 'secrets.tfvars.json'
$secretDirectoriesFile = Join-Path $privateDir 'secret-directories.tfvars.json'
$historyFile = Join-Path $privateDir 'deployments.jsonl'
$prefix = if ($Instance -eq 'default') { 'vietstar-one-demo' } else { "vietstar-one-demo-$Instance" }
$purpose = if ($Instance -eq 'default') { 'demo' } else { 'verify' }
$tailscale = if ($IsWindows) { Join-Path $env:ProgramFiles 'Tailscale/tailscale.exe' } else { 'tailscale' }
$bunImage = $pinnedImages.bun
$garageImage = $pinnedImages.garage
$dockerArgs = @()
$dockerHost = $null
# Containers in start order; stop runs in reverse.
# The pod holds the network namespace that Garage and the server join, so it
# starts before them and stops after them.
$services = @('postgres', 'pod', 'garage', 'keycloak', 'server', 'worker', 'web', 'caddy')
$releaseFile = Join-Path $privateDir 'release.tfvars.json'

# --- Small helpers -----------------------------------------------------------------

# Points Terraform at this state directory's backend, initializing the data
# directory on first use and whenever its recorded backend is not this one.
function Connect-StateBackend([switch] $Force) {
    $env:TF_DATA_DIR = $terraformData
    $statePath = Join-Path $stateBase 'default/terraform.tfstate'
    $workspaceDir = Join-Path $stateBase 'instances'
    $marker = Join-Path $terraformData 'terraform.tfstate'
    $current = if (Test-Path -LiteralPath $marker) { (Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json -AsHashtable)['backend']['config'] }
    if ($Force -or -not $current -or $current['path'] -cne $statePath -or $current['workspace_dir'] -cne $workspaceDir) {
        Invoke-Checked terraform @("-chdir=$demoDir", 'init', '-input=false', '-reconfigure',
            "-backend-config=path=$statePath", "-backend-config=workspace_dir=$workspaceDir") | Out-Null
    }
}

function Invoke-Terraform {
    $env:TF_WORKSPACE = $Instance
    try { Invoke-Checked terraform (@("-chdir=$demoDir") + $args) }
    finally { Remove-Item Env:TF_WORKSPACE -ErrorAction SilentlyContinue }
}

function Write-PrivateJson([string] $File, $Value) {
    $json = $Value | ConvertTo-Json -Depth 10
    $temp = "$File.$([Guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temp, $json + "`n")
    Protect-PrivateFile $temp
    Move-Item -LiteralPath $temp -Destination $File -Force
}

function Read-Json([string] $File) {
    Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable
}

function Assert-FreePort([int] $Number) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Number)
    try { $listener.Server.ExclusiveAddressUse = $true; $listener.Start() }
    catch { throw "Port 127.0.0.1:$Number is in use. Choose another with -HttpPort or -TestMailboxPort." }
    finally { $listener.Stop() }
}

# --- Docker, Terraform and Tailscale context -----------------------------------------

function Select-DockerEndpoint {
    $context = $env:DOCKER_CONTEXT
    $hostValue = $env:DOCKER_HOST
    if (-not $context -and -not $hostValue) { $context = Invoke-Checked docker @('context', 'show') }
    if ($context) { $hostValue = Invoke-Checked docker @('context', 'inspect', $context, '--format', '{{.Endpoints.docker.Host}}') }
    if ($hostValue -notmatch '^(npipe|unix)://') { throw 'Select a Docker context backed by a local named pipe or Unix socket.' }
    Remove-Item Env:DOCKER_CONTEXT -ErrorAction SilentlyContinue
    $env:DOCKER_HOST = $hostValue
    $script:dockerHost = $hostValue
    $script:dockerArgs = @('--host', $hostValue)
    $engine = Invoke-Docker version --format '{{.Server.Os}} {{.Server.Version}}'
    if ($engine -notmatch '^linux (\d+)\.' -or [int] $Matches[1] -lt 28) { throw 'Use a Linux Docker Engine 28 or newer.' }
}

function Assert-Initialized {
    foreach ($file in $settingsFile, $secretsFile) {
        if (-not (Test-Path -LiteralPath $file)) { throw "Instance '$Instance' is not initialized. Run task demo:init first." }
    }
    Assert-PrivateDirectory $privateDir
}

function Get-Settings { Read-Json $settingsFile }

# Credentials reach every container as files in owner-only directories that
# Terraform mounts read-only at /run/secrets, so they are neither in the
# containers' environment (docker inspect) nor in Terraform's state and plans;
# anyone who administers Docker can still read them. Written from the
# instance's secrets file before every plan (Sync-SecretFiles, demo/stack.ps1);
# a running container keeps the value it started with until it is recreated.
# The secrets file is the local copy that task secrets:sync materializes from
# Doppler for the default instance.
# -Images (the three references of a release) overrides the deployed ones
# for this plan only; the settings change once it has been applied.
function Get-TerraformVarArgs($Images) {
    Sync-SecretFiles
    $varArgs = @("-var-file=$settingsFile", "-var-file=$secretDirectoriesFile",
        '-var=docker_context=', "-var=docker_host=$dockerHost")
    if ($Images) {
        Write-PrivateJson $releaseFile ([ordered] @{ images = $Images })
        $varArgs += "-var-file=$releaseFile"
    }
    $varArgs
}

# Names and credentials of the instance, from its private settings and
# secrets (the same inputs Terraform uses). Works before the first full apply.
function Get-State {
    $settings = Get-Settings
    $secrets = Read-Json $secretsFile
    $database = $settings['postgres_database'] ?? 'vietstar_demo'
    $user = $settings['postgres_user'] ?? 'vietstar_demo'
    @{
        network = @{ value = "$prefix-network" }
        containers = @{ value = @{
                postgres = "$prefix-postgres"; pod = "$prefix-app"; garage = "$prefix-garage"; keycloak = "$prefix-keycloak"
                server = "$prefix-server"; worker = "$prefix-worker"; web = "$prefix-web"; caddy = "$prefix-caddy"
            } }
        postgres = @{ value = @{ database = $database; user = $user } }
        garage = @{ value = @{ bucket = 'vietstar-assets' } }
        credentials = @{ value = @{
                database_url = New-PostgresUrl $user $secrets.postgres_password "$prefix-postgres" $database
                postgres_password = $secrets.postgres_password
                garage_access_key = $secrets.garage_access_key
                garage_secret_key = $secrets.garage_secret_key
            } }
    }
}

function Test-Provisioned {
    & docker @dockerArgs container inspect --format '{{.Id}}' "$prefix-server" 2>$null | Out-Null
    $LASTEXITCODE -eq 0
}

function Read-Outputs {
    $output = Invoke-Terraform output -json | Out-String | ConvertFrom-Json -AsHashtable
    if (-not $output -or -not $output.Contains('containers')) { throw "Instance '$Instance' is not provisioned. Run task demo:up." }
    $output
}

function Get-TailscaleStatus {
    if (-not (Get-Command $tailscale -ErrorAction SilentlyContinue)) { throw 'The Tailscale CLI was not found.' }
    $status = & $tailscale status --json 2>$null | Out-String | ConvertFrom-Json -AsHashtable
    if ($LASTEXITCODE -ne 0 -or -not $status) { throw 'tailscale status failed. Is the Tailscale client running and signed in?' }
    $status
}

function Get-DeviceHost {
    $status = Get-TailscaleStatus
    if ($status.BackendState -ne 'Running') { throw "Tailscale is $($status.BackendState); sign in with the Tailscale app first." }
    $name = "$($status.Self.DNSName)".TrimEnd('.').ToLowerInvariant()
    if ($name -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$') { throw 'This device has no MagicDNS name; enable MagicDNS in the tailnet.' }
    $name
}

function Get-DefaultHttpsPort { if ($Instance -eq 'default') { 443 } else { 8443 } }

# --- Plan safety ---------------------------------------------------------------------

# Names every Docker object a plan creates must carry: the instance prefix.
function Assert-PlanSafety($Plan) {
    $changes = @($Plan['resource_changes'] | Where-Object { $_ -and (($_.change.actions -join ',') -notin @('no-op', 'read')) })
    if (-not $changes.Count) { Write-Host "Plan summary: no changes. Instance '$Instance' matches the configuration."; return }
    Write-Host 'Plan summary:'
    $existing = @{
        docker_container = @(Invoke-Docker container ls --all --format '{{.Names}}')
        docker_network = @(Invoke-Docker network ls --format '{{.Name}}')
        docker_volume = @(Invoke-Docker volume ls --format '{{.Name}}')
    }
    foreach ($change in $changes) {
        $actions = $change.change.actions
        $kind = if ('delete' -in $actions -and 'create' -in $actions) { 'replace' } elseif ('delete' -in $actions) { 'delete' } elseif ('create' -in $actions) { 'create' } else { $actions -join '+' }
        Write-Host ('  {0,-8} {1}' -f $kind, $change.address)
        if ($change.type -in @('docker_volume', 'docker_network') -and 'delete' -in $actions) {
            throw "The plan would $kind $($change.address). Volumes and the network are never removed by this wrapper."
        }
        if ($change.type -in @('docker_container', 'docker_volume', 'docker_network') -and 'create' -in $actions) {
            $name = $change.change.after.name
            if ($name -cne $prefix -and -not $name.StartsWith("$prefix-")) {
                throw "Refusing to create ${name}: it is outside the $prefix namespace."
            }
            if ($kind -eq 'create' -and $name -in $existing[$change.type]) {
                throw "Docker object $name already exists but is not in this instance's state. Inspect it before continuing."
            }
            if ($change.type -eq 'docker_container') {
                foreach ($mapping in @($change.change.after['ports'])) {
                    if (-not $mapping) { continue }
                    if ($mapping.ip -ne '127.0.0.1') { throw "$($change.address) would publish a port beyond loopback." }
                    $held = @(if ($kind -eq 'replace') { $change.change.before['ports'] | ForEach-Object { $_.external } })
                    if ($mapping.external -notin $held) { Assert-FreePort $mapping.external }
                }
            }
        }
    }
}

function Get-PodId {
    $id = & docker @dockerArgs container inspect --format '{{.Id}}' "$prefix-app" 2>$null
    if ($LASTEXITCODE -eq 0) { $id } else { $null }
}

function Invoke-Plan([switch] $Apply, $ImageOverride, [string[]] $Targets = @()) {
    $podBefore = Get-PodId
    $file = Join-Path $privateDir "plan-$([Guid]::NewGuid().ToString('N')).tfplan"
    try {
        $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$file") + (Get-TerraformVarArgs $ImageOverride)
        foreach ($target in $Targets) { $options += "-target=$target" }
        Invoke-Terraform @options | Out-Null
        $plan = Invoke-Terraform show -json $file | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
        Assert-PlanSafety $plan
        Assert-PostgresMajorPlan $plan -Allow:$script:allowPostgresMajorChange
        if ($Apply) {
            Invoke-Terraform apply -input=false -lock-timeout=30s -compact-warnings $file
            # A new pod means a new network namespace behind the same name and
            # address; Caddy's pooled upstream connections must not outlive it.
            $podAfter = Get-PodId
            if ($podBefore -and $podAfter -and $podBefore -ne $podAfter) {
                $caddy = "$prefix-caddy"
                & docker @dockerArgs container inspect $caddy 2>$null | Out-Null
                if ($LASTEXITCODE -eq 0) { Invoke-Docker restart $caddy | Out-Null; Write-Host 'Pod replaced: restarted Caddy to drop pooled connections.' }
            }
        }
    } finally {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}

# --- Containers -----------------------------------------------------------------------

function Get-InstanceContainers {
    $state = Get-State
    $names = $state.containers.value
    $result = [ordered] @{}
    foreach ($service in $services) {
        $name = $names[$service]
        $labels = Invoke-Docker container inspect --format '{{json .Config.Labels}}' $name | ConvertFrom-Json -AsHashtable
        if ($labels['io.vietstar-one.environment'] -cne 'demo' -or $labels['io.vietstar-one.instance'] -cne $prefix) {
            throw "Container $name does not carry this instance's labels."
        }
        $result[$service] = $name
    }
    $result
}

function Wait-Healthy([string[]] $Names, [int] $Seconds = 120) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    foreach ($name in $Names) {
        do {
            $status = Invoke-Docker container inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $name
            if ($status -in @('healthy', 'running')) { break }
            if ([DateTime]::UtcNow -gt $deadline) { throw "$name did not become ready ($status). See task demo:logs -- -Service <name>." }
            Start-Sleep -Seconds 1
        } while ($true)
    }
}

function Set-DatabaseUrl($State) { $env:DATABASE_URL = $State.credentials.value.database_url }
function Clear-DatabaseUrl { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }

# Runs the operator CLI (vietstar-admin) from the release's backend image on
# the instance network. The database URL travels as an environment variable
# name, never as an argument; Keycloak commands read the provisioner secret
# from the worker's credential files. -Network and -DatabaseUrl point it at a
# disposable staging database instead (no Keycloak there).
function Invoke-Admin($State, [string] $Reference, [string[]] $Arguments, $InputText, [string] $Network, [string] $DatabaseUrl) {
    $adminNetwork = if ($Network) { $Network } else { $State.network.value }
    $runArgs = @('run', '--rm', '-i', '--network', $adminNetwork, '--read-only', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges:true', '--user', '1654:1654', '-e', 'DATABASE_URL', '-e', 'VIETSTAR_ENVIRONMENT=production',
        '--label', "io.vietstar-one.instance=$prefix", '--label', 'io.vietstar-one.role=admin-task')
    if (-not $Network) {
        $secrets = (Join-Path $privateDir 'mounted-secrets/worker') -replace '\\', '/'
        $runArgs += @('--mount', "type=bind,source=$secrets,target=/run/secrets,readonly",
            '-e', "VIETSTAR_OIDC_AUTHORITY=$((Get-Settings).public_url)/auth/realms/$realm",
            '-e', 'VIETSTAR_KEYCLOAK_INTERNAL_URL=http://keycloak:8080/auth/',
            '-e', 'VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE=/run/secrets/keycloak_provisioner_secret')
    }
    if ($DatabaseUrl) { $env:DATABASE_URL = $DatabaseUrl } else { Set-DatabaseUrl $State }
    try {
        if ($null -ne $InputText) {
            $InputText | & docker @dockerArgs @runArgs $Reference /app/vietstar-admin @Arguments 2>&1 | Out-Host
        } else {
            & docker @dockerArgs @runArgs $Reference /app/vietstar-admin @Arguments 2>&1 | Out-Host
        }
        $script:adminExit = $LASTEXITCODE
    } finally { Clear-DatabaseUrl }
}

function Test-Admin($State, [string] $Reference, [string[]] $Arguments) {
    Invoke-Admin $State $Reference $Arguments
    $script:adminExit -eq 0
}

function Initialize-Garage($State, [string] $Container) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $State.credentials.value.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $State.credentials.value.garage_secret_key
    try { & "$PSScriptRoot/garage.ps1" -Action init -Container $Container -Environment demo }
    finally { Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue }
}

function Add-History([string] $Reference, [string] $Kind, [string] $Backup, [hashtable] $Extra = @{}) {
    $id = Invoke-Docker image inspect --format '{{.Id}}' $Reference
    $revision = Invoke-Docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' $Reference
    $entry = [ordered] @{ at = [DateTime]::UtcNow.ToString('o'); action = $Kind; image = $Reference; imageId = $id; revision = $revision; backup = $Backup }
    foreach ($key in $Extra.Keys) { $entry[$key] = $Extra[$key] }
    if (-not (Test-Path -LiteralPath $historyFile)) { [IO.File]::WriteAllText($historyFile, ''); Protect-PrivateFile $historyFile }
    Add-Content -LiteralPath $historyFile -Value ($entry | ConvertTo-Json -Compress) -Encoding utf8NoBOM
}

# Emits the entries one by one (oldest first); wrap calls in @() for an array.
function Get-History {
    if (-not (Test-Path -LiteralPath $historyFile)) { return }
    Get-Content -LiteralPath $historyFile | Where-Object { $_ } | ForEach-Object { $_ | ConvertFrom-Json -AsHashtable }
}

# --- Actions: lifecycle --------------------------------------------------------------

function Invoke-Init {
    New-PrivateDirectory $stateBase -AllowExisting
    Assert-PrivateDirectory $stateBase
    New-PrivateDirectory $privateDir -AllowExisting
    Assert-PrivateDirectory $privateDir

    Connect-StateBackend -Force
    $workspaces = @(Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'list') | ForEach-Object { $_.Trim(' ', '*') })
    if ($Instance -notin $workspaces) { Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'new', '-lock-timeout=30s', $Instance) | Out-Null }
    Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'select', 'default') | Out-Null

    if (-not (Test-Path -LiteralPath $secretsFile)) {
        $existing = @(Invoke-Docker volume ls --quiet --filter "label=io.vietstar-one.instance=$prefix")
        if ($existing.Count) { throw "Volumes of $prefix exist but its secrets file is missing. Recover $secretsFile from protected storage." }
        $secrets = [ordered] @{
            postgres_password = New-HexSecret
            garage_rpc_secret = New-HexSecret
            garage_admin_token = New-HexSecret
            garage_access_key = "GK$(New-HexSecret 16)"
            garage_secret_key = New-HexSecret
        }
        if ($purpose -eq 'verify') { $generated = New-StackSecrets; foreach ($key in $generated.Keys) { $secrets[$key] = $generated[$key] } }
        # Never reuse development credentials, even by accident.
        foreach ($name in 'secrets.json', 'secrets.auto.tfvars.json') {
            $devSecrets = Join-Path $root "infra/terraform/environments/local/$name"
            if (-not (Test-Path -LiteralPath $devSecrets)) { continue }
            $dev = Read-Json $devSecrets
            foreach ($key in $secrets.Keys) { if ($dev[$key] -and $dev[$key] -ceq $secrets[$key]) { throw 'Generated a secret equal to a development secret; run init again.' } }
        }
        Write-PrivateJson $secretsFile $secrets
        Write-Host "Generated new DEMO credentials in $secretsFile (owner-only)."
    } elseif ($purpose -eq 'verify') {
        # Verification instances made before the cutover gain the Keycloak and BFF credentials.
        $secrets = Read-Json $secretsFile
        $generated = New-StackSecrets
        $missing = @($generated.Keys | Where-Object { -not $secrets[$_] })
        foreach ($key in $missing) { $secrets[$key] = $generated[$key] }
        if ($missing.Count) { Write-PrivateJson $secretsFile $secrets; Write-Host "Generated $($missing -join ', ') in $secretsFile." }
    }

    $settings = if (Test-Path -LiteralPath $settingsFile) { Get-Settings } else { [ordered] @{} }
    $settings['name_prefix'] = $prefix
    $settings['instance_purpose'] = $purpose
    if ($Subnet) { $settings['subnet'] = $Subnet }
    if (-not $settings['subnet']) { $settings['subnet'] = if ($Instance -eq 'default') { '172.31.250.0/24' } else { '172.31.251.0/24' } }
    if ($HttpPort) { $settings['http_port'] = $HttpPort }
    if (-not $settings['http_port']) { $settings['http_port'] = if ($Instance -eq 'default') { 18090 } else { 18091 } }
    if ($PublicUrl) { $settings['public_url'] = $PublicUrl.TrimEnd('/') }
    if (-not $settings['public_url']) {
        $port = if ($HttpsPort) { $HttpsPort } else { Get-DefaultHttpsPort }
        $settings['public_url'] = "https://$(Get-DeviceHost)$(if ($port -ne 443) { ":$port" })"
    }
    if (-not $settings.Contains('noindex')) { $settings['noindex'] = $true }
    if ($Image) { Assert-Image $Image }
    # The single image of the Rust release; a release now names three (Save-Release).
    $settings.Remove('image')
    if ($TestMailboxPort) {
        if ($purpose -ne 'verify') { throw 'The test mailbox is for verification instances only; the real demo uses a real SMTP relay or none.' }
        $settings['test_mailbox_port'] = $TestMailboxPort
        # Keycloak sends to it (Get-RealmSmtp); nothing leaves the instance network.
        $settings.Remove('smtp')
    }
    Write-PrivateJson $settingsFile $settings
    Write-Host "Instance '$Instance' ($prefix): $($settings.public_url) -> http://127.0.0.1:$($settings.http_port), subnet $($settings.subnet)."
    Write-Host "Private state directory: $privateDir"
    if (-not $settings['images']) { Write-Host 'Next: task demo:deploy -- -Image <repo>:sha-<commit>' }
}

# Records a release as deployed: its name and its three image references.
function Save-Release([string] $Release, $Images) {
    $settings = Get-Settings
    $settings.Remove('image')
    $settings['release'] = $Release
    $settings['images'] = $Images
    Write-PrivateJson $settingsFile $settings
}

function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup) {
    Add-History $Images.backend $Kind $Backup @{ release = $Release; images = $Images }
}

# A new instance (or one without a running stack): storage first, so the
# schema exists before the server starts, then everything else.
function Invoke-Up([string] $Release) {
    Assert-Initialized
    $settings = Get-Settings
    if (-not $Release) { $Release = $settings['release'] }
    if (-not $Release) { throw 'Pass the release with -Image <repo>:sha-<commit>.' }
    $images = Get-Image $Release
    Write-Host 'Provisioning network, PostgreSQL and Garage ...'
    Invoke-Plan -Apply -ImageOverride $images -Targets @('module.network', 'module.postgres', 'module.garage')
    $state = Get-State
    Wait-Healthy @($state.containers.value.postgres, $state.containers.value.garage)
    Initialize-Garage $state $state.containers.value.garage
    Write-Host "Applying migrations with $($images.backend) ..."
    if (-not (Test-Admin $state $images.backend @('migrate'))) { throw 'Migrations failed; the application was not started.' }
    Write-Host 'Applying the full configuration ...'
    Invoke-Plan -Apply -ImageOverride $images
    Save-Release $Release $images
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.Values) 300
    Invoke-Smoke
}

function Invoke-Deploy {
    Assert-Initialized
    Assert-Image $Image
    $state = Get-State
    if (-not (Test-Provisioned)) {
        Invoke-Up $Image
        Add-ReleaseHistory 'deploy' $Image (Get-Settings).images $null
        return
    }
    $images = Get-Image $Image
    # The new release must recognise every migration the database has applied.
    Write-Host 'Checking schema compatibility ...'
    if (-not (Test-Admin $state $images.backend @('migrate-status'))) {
        throw "$Image does not recognise this database's schema (it is older than the deployed release). Deploy a newer release instead."
    }
    Write-Host 'Taking a pre-deploy backup ...'
    $backup = Invoke-Backup -Label 'pre-deploy'
    Write-Host "Applying migrations with $($images.backend) ..."
    if (-not (Test-Admin $state $images.backend @('migrate'))) { throw "Migrations failed. Nothing was redeployed; the backup is $backup." }
    Invoke-Plan -Apply -ImageOverride $images
    Save-Release $Image $images
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.Values) 300
    Add-ReleaseHistory 'deploy' $Image $images $backup
    Invoke-Smoke
    Write-Host "Deployed $Image to $prefix."
}

function Invoke-Rollback {
    Assert-Initialized
    $current = (Get-Settings)['release']
    $entry = if ($Image) { $null } else {
        @(@(Get-History) | Where-Object { $_['images'] -and $_['release'] -cne $current }) | Select-Object -Last 1
    }
    if (-not $Image -and -not $entry) { throw 'No earlier release in the history. Pass -Image <repo>:sha-<commit>.' }
    $release = if ($Image) { $Image } else { $entry['release'] }
    $images = if ($Image) { Get-Image $Image } else { $entry['images'] }
    $state = Get-State
    # Code-only rollback: the database is never rolled back automatically.
    Write-Host "Checking that $release understands the current schema ..."
    if (-not (Test-Admin $state $images.backend @('migrate-status'))) {
        throw "Rollback refused: the database has migrations that $release does not know. Roll forward with a fix, or restore a pre-deploy backup deliberately (task demo:restore, owner decision)."
    }
    Invoke-Plan -Apply -ImageOverride $images
    Save-Release $release $images
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.Values) 300
    Add-ReleaseHistory 'rollback' $release $images $null
    Invoke-Smoke
    Write-Host "Rolled $prefix back to $release (schema unchanged)."
}

function Invoke-Status {
    Assert-Initialized
    $settings = Get-Settings
    Write-Host "Instance '$Instance' ($prefix, purpose $purpose)"
    Write-Host "  Public URL : $($settings.public_url)"
    Write-Host "  Origin     : http://127.0.0.1:$($settings.http_port)"
    Write-Host "  Release    : $($settings['release'] ?? $settings['image'])"
    $rows = @(Invoke-Docker ps --all --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Names}}|{{.Status}}|{{.Ports}}')
    if (-not $rows.Count) { Write-Host '  No containers.'; return }
    $stats = @{}
    # Only running containers have statistics; names are passed one per argument.
    $running = @($rows | Where-Object { ($_ -split '\|')[1] -like 'Up*' } | ForEach-Object { ($_ -split '\|')[0] })
    $lines = if ($running.Count) { @(Invoke-Docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.CPUPerc}}' @running) } else { @() }
    foreach ($line in $lines) {
        $name, $memory, $cpu = $line -split '\|'
        $stats[$name] = "$memory, CPU $cpu"
    }
    foreach ($row in $rows) {
        $name, $status, $ports = $row -split '\|'
        Write-Host ('  {0,-38} {1,-28} {2}' -f $name, $status, ($stats[$name] ?? ''))
        if ($ports) { Write-Host "      ports: $ports" }
    }
}

# `demo logs` masks the instance's generated secrets and common credential
# shapes (audit defect D12); see lib/redaction.ps1.
function Get-LogRedactor { New-SecretFileRedactor $secretsFile }

function Invoke-Logs {
    Assert-Initialized
    $state = Get-State
    $redact = Get-LogRedactor
    $targets = if ($Service) {
        if ($Service -eq 'test-mailbox') { @("$prefix-mailpit") } else { @($state.containers.value[$Service]) }
    } else { @($services | ForEach-Object { $state.containers.value[$_] }) }
    foreach ($name in $targets) {
        Write-Host "==> $name"
        & docker @dockerArgs logs --tail $Tail --timestamps $name 2>&1 | ForEach-Object { & $redact "$_" }
    }
}

function Invoke-Stop {
    $containers = Get-InstanceContainers
    foreach ($service in @($services[($services.Count - 1)..0])) {
        Invoke-Docker stop $containers[$service] | Out-Null
        Write-Host "Stopped $($containers[$service])."
    }
}

function Invoke-Start {
    $state = Get-State
    $containers = Get-InstanceContainers
    foreach ($service in $services) {
        Invoke-Docker start $containers[$service] | Out-Null
        if ($service -eq 'garage') { Wait-Healthy @($containers.postgres, $containers.garage) }
    }
    Wait-Healthy @($containers.Values) 300
    Initialize-Garage $state $containers.garage
    Write-Host "Instance '$Instance' is running."
}

# The first administrator (bootstrap-admin: the account and its Keycloak user),
# or break-glass for an existing one (recover-admin: signed out everywhere and a
# global administrator again). With -PasswordStdin the line read is a temporary
# password that Keycloak replaces at the first sign-in, and no email is sent;
# without it bootstrap-admin has Keycloak send a set-password email.
function Invoke-AdminAccount([string] $Command) {
    Assert-Initialized
    $state = Get-State
    $arguments = if ($Command -eq 'bootstrap-admin') {
        if (-not $Username -or -not $Email) { throw 'Pass -Username and -Email (and -PasswordStdin with a temporary password on standard input).' }
        @('bootstrap-admin', '--username', $Username, '--email', $Email) + @(if ($DisplayName) { '--display-name', $DisplayName })
    } else {
        if (-not $Username) { throw 'Pass -Username (and -PasswordStdin with a temporary password on standard input).' }
        if (-not $ConfirmRecover) { throw "recover-admin signs $Username out everywhere and makes it a global administrator; repeat with -ConfirmRecover." }
        @('recover-admin', '--username', $Username, '--confirm')
    }
    $reference = (Get-Settings).images.backend
    if ($PasswordStdin) {
        $line = [Console]::In.ReadLine()
        if (-not $line) { throw 'Pipe the temporary password on standard input.' }
        Invoke-Admin $state $reference ($arguments + '--password-stdin') -InputText $line
    } else {
        Invoke-Admin $state $reference $arguments
    }
    if ($script:adminExit -ne 0) { throw "$Command failed." }
}

function Invoke-MigrateStatus {
    Assert-Initialized
    $state = Get-State
    $reference = if ($Image) { (Get-Image $Image).backend } else { (Get-Settings).images.backend }
    if (-not (Test-Admin $state $reference @('migrate-status'))) { throw "The database does not match $reference's migrations." }
}

function Invoke-History {
    foreach ($entry in @(Get-History)) {
        Write-Host ('{0}  {1,-17} {2}  revision {3}' -f $entry.at, $entry.action, ($entry['release'] ?? $entry.image), $entry.revision)
    }
}

# --- Smoke ---------------------------------------------------------------------------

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

function Invoke-Smoke {
    Assert-Initialized
    $settings = Get-Settings
    $state = Get-State
    $origin = "http://127.0.0.1:$($settings.http_port)"
    $publicHost = ([uri] $settings.public_url).Authority
    $failures = [Collections.Generic.List[string]]::new()
    function Check([string] $Name, [bool] $Ok, [string] $Detail = '') {
        Write-Host ('  [{0}] {1}{2}' -f ($Ok ? 'ok' : 'FAIL'), $Name, ($Detail ? " ($Detail)" : ''))
        if (-not $Ok) { $failures.Add($Name) }
    }
    Wait-Realm
    Write-Host "Smoke test of '$Instance' through $origin as ${publicHost}:"

    $edge = Invoke-Http GET "$origin/healthz" $publicHost
    Check 'Caddy answers' ($edge.Status -eq 200)
    $ready = Invoke-Http GET "$origin/api/readyz" $publicHost
    Check 'Server ready (database reachable)' ($ready.Status -eq 200 -and $ready.Body -eq 'ready')
    $page = Invoke-Http GET "$origin/" $publicHost
    Check 'Storefront rendered by the web container' ($page.Status -eq 200 -and $page.Headers['content-type'] -like 'text/html*') "HTTP $($page.Status)"
    $canonical = [regex]::Match($page.Body, '<link rel="canonical" href="([^"]+)"').Groups[1].Value
    Check 'Canonical links use the public URL' ($canonical -eq '' -or $canonical.StartsWith($settings.public_url)) $canonical
    if ($settings.noindex) { Check 'Private demo is noindex' ($page.Headers['x-robots-tag'] -match 'noindex') }
    Check 'HSTS on the public host' ($page.Headers['strict-transport-security'] -match 'max-age=')
    Check 'No Server header' (-not $page.Headers.ContainsKey('server'))
    Check 'Frame and content-type protection' ($page.Headers['x-frame-options'] -eq 'DENY' -and $page.Headers['x-content-type-options'] -eq 'nosniff')
    Check 'Content-Security-Policy on pages' ($page.Headers['content-security-policy'] -match "frame-ancestors 'none'")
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
    Check 'Untrusted Origin refused' ($forgedStatus -eq '7') "grpc-status $forgedStatus"
    $native = Invoke-Http POST $method $publicHost 'application/grpc' $frame
    Check 'Native gRPC is not exposed' ($native.Status -eq 415)
    $reflection = Invoke-Http POST "$origin/grpc.reflection.v1.ServerReflection/ServerReflectionInfo" $publicHost 'application/grpc-web+proto' $frame
    $reflectionStatus = $reflection.Headers['grpc-status'] ?? ([regex]::Match($reflection.Body, 'grpc-status:\s*(\d+)').Groups[1].Value)
    Check 'Reflection disabled' ($reflectionStatus -eq '12' -or $reflection.Status -ne 200) "grpc-status $reflectionStatus"
    $foreign = Invoke-Http GET "$origin/" 'attacker.example'
    Check 'Unknown hosts refused' ($foreign.Status -eq 421)
    Check 'Documents revalidate (no shared caching)' ($page.Headers['cache-control'] -match 'no-cache|no-store') $page.Headers['cache-control']
    $staff = Invoke-Http GET "$origin/dashboard" $publicHost
    Check 'Staff pages are not publicly cached' ($staff.Headers['cache-control'] -notmatch 'public') $staff.Headers['cache-control']
    $internal = Invoke-Http GET "$origin/internal/catalog-revision" $publicHost
    Check 'Internal endpoints are not routed' ($internal.Status -eq 404) "HTTP $($internal.Status)"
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
        Check "Keycloak $path not exposed" ($private.Status -eq 404) "HTTP $($private.Status)"
    }
    $login = Invoke-Http GET "$origin/api/auth/login" $publicHost
    Check 'Sign-in redirects to the realm' ($login.Status -eq 302 -and "$($login.Headers['location'])".StartsWith("$issuer/protocol/openid-connect/auth?")) "HTTP $($login.Status)"

    # Only Caddy (and a verification mailbox) publish ports, on loopback only.
    # Published bindings look like 127.0.0.1:18090->8080/tcp; bare 8000/tcp is only EXPOSEd.
    $bindings = @(Invoke-Docker ps --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Names}}={{.Ports}}' | Where-Object { $_ -match '->' })
    $allowed = @("$prefix-caddy") + @(if ($purpose -eq 'verify') { "$prefix-mailpit" })
    $unexpected = @($bindings | Where-Object { ($_ -split '=')[0] -notin $allowed -or ($_ -split '=', 2)[1] -match '(^|, )(0\.0\.0\.0|\[::\]):' })
    Check 'Only loopback ports published' (-not $unexpected.Count) (($bindings -join '; '))
    foreach ($service in 'postgres', 'pod', 'garage', 'keycloak', 'server', 'worker', 'web') {
        $ports = Invoke-Docker ps --filter "name=^$($state.containers.value[$service])$" --format '{{.Ports}}'
        Check "$service not published on the host" ($ports -notmatch '->') $ports
    }
    $serverEnv = Invoke-Docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $state.containers.value.server
    Check 'Server runs with VIETSTAR_ENVIRONMENT=production' ([bool] ($serverEnv | Where-Object { $_ -ceq 'VIETSTAR_ENVIRONMENT=production' }))
    Check 'Reflection and insecure cookies not configured' (-not ($serverEnv | Where-Object { $_ -match '^VIETSTAR_(GRPC_REFLECTION=1|INSECURE_DEV_COOKIES=1)' }))
    # Credentials are mounted files (Sync-SecretFiles), never environment values
    # or command-line arguments.
    $secrets = Read-Json $secretsFile
    $secretValues = @(@($secrets.Values) + @(Get-SecretValue $secrets 'smtp.url') |
        Where-Object { $_ -is [string] -and $_.Length -ge 8 })
    $fileSetting = [ordered] @{ postgres = 'POSTGRES_PASSWORD_FILE'; garage = 'GARAGE_RPC_SECRET_FILE'; keycloak = $null
        server = 'DATABASE_URL_FILE'; worker = 'DATABASE_URL_FILE'; web = $null }
    foreach ($service in $fileSetting.Keys) {
        $exposed = Invoke-Docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}{{range .Config.Cmd}}{{println .}}{{end}}{{range .Config.Entrypoint}}{{println .}}{{end}}' $state.containers.value[$service]
        $leaked = @($exposed | Where-Object { $line = $_; $secretValues | Where-Object { $line.Contains($_) } })
        $fileOk = -not $fileSetting[$service] -or ($exposed -match "^$($fileSetting[$service])=/run/secrets/")
        Check "No credential in the $service environment or command" (-not $leaked.Count -and $fileOk) "$($leaked.Count) leaked"
    }
    if ($failures.Count) { throw "Smoke test failed: $($failures -join ', ')." }
    Write-Host 'Smoke test passed (from this machine through the loopback origin).'
}

# --- Backup and restore: demo/backup.ps1 ----------------------------------------------

. (Join-Path $PSScriptRoot 'demo/backup.ps1')

# Removes a verification instance entirely. Never the real demo.
function Invoke-RemoveInstance {
    if ($Instance -eq 'default' -or $purpose -ne 'verify') { throw 'Only verification instances can be removed with this command.' }
    if (-not $ConfirmRemove) { throw "This deletes every container, volume and the network of $prefix and its private state. Repeat with -ConfirmRemove." }
    foreach ($kind in 'container', 'volume', 'network') {
        $names = @(Invoke-Docker $kind ls $(if ($kind -eq 'container') { '--all' }) --quiet --filter "label=io.vietstar-one.instance=$prefix" --filter 'label=io.vietstar-one.purpose=verify')
        foreach ($name in $names) {
            $labels = Invoke-Docker $kind inspect --format $(if ($kind -eq 'container') { '{{json .Config.Labels}}' } else { '{{json .Labels}}' }) $name | ConvertFrom-Json -AsHashtable
            if ($labels['io.vietstar-one.instance'] -cne $prefix -or $labels['io.vietstar-one.purpose'] -cne 'verify') { throw "Refusing to remove $name." }
            if ($kind -eq 'container') { Invoke-Docker rm --force $name | Out-Null } else { Invoke-Docker $kind rm $name | Out-Null }
        }
        Write-Host "Removed $($names.Count) $kind(s) of $prefix."
    }
    if (Test-Path -LiteralPath $privateDir) { Remove-Item -LiteralPath $privateDir -Recurse -Force }
    Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'select', 'default') | Out-Null
    & terraform "-chdir=$demoDir" workspace delete -force $Instance 2>$null | Out-Null
    Write-Host "Verification instance $prefix removed."
}

# Builds the three release images locally as vietstar-one-<image>:local-<commit>;
# deploy them with -Image vietstar-one:local-<commit>[-dirty<stamp>].
function Invoke-ImageBuild {
    $revision = (Invoke-Checked git @('-C', $root, 'rev-parse', 'HEAD')).Trim()
    $dirty = [bool] (Invoke-Checked git @('-C', $root, 'status', '--porcelain', '--untracked-files=no'))
    $tag = "local-$($revision.Substring(0, 12))$(if ($dirty) { "-dirty$([DateTime]::UtcNow.ToString('MMddHHmm'))" })"
    $created = (Invoke-Checked git @('-C', $root, 'log', '-1', '--format=%cI', $revision)).Trim()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    foreach ($name in $releaseImages) {
        $reference = "vietstar-one-${name}:$tag"
        Write-Host "Building $reference ..."
        # A SemVer pre-release label, valid as an assembly version too.
        Invoke-Docker buildx build --load -f (Join-Path $root "docker/$name.Dockerfile") --build-arg "VERSION=0.1.0-$tag" `
            --build-arg "REVISION=$revision$(if ($dirty) { '-dirty' })" --build-arg "CREATED=$created" -t $reference $root | Out-Host
        $size = Invoke-Docker image inspect --format '{{.Size}}' $reference
        Write-Host "Built $reference ($(Format-Size ([long] $size)) uncompressed)."
    }
    $timer.Stop()
    Write-Host "Release vietstar-one:$tag built in $(Format-Duration $timer.Elapsed). Deploy: task demo:deploy -- -Image vietstar-one:$tag"
    if ($dirty) { Write-Warning 'The working tree has uncommitted changes; these images are for local verification only.' }
}

# --- Release stack: demo/stack.ps1 ----------------------------------------------------

. (Join-Path $PSScriptRoot 'demo/stack.ps1')

# --- Tailscale: demo/tailscale.ps1 ----------------------------------------------------

. (Join-Path $PSScriptRoot 'demo/tailscale.ps1')

# --- PostgreSQL major versions: demo/postgres-upgrade.ps1 ------------------------------

$script:allowPostgresMajorChange = $false
. (Join-Path $PSScriptRoot 'demo/postgres-upgrade.ps1')

# --- Dispatch ---------------------------------------------------------------------------

# Actions that change the instance hold an exclusive per-instance lock for
# their whole run, so a deploy, backup, restore or stop cannot interleave
# with another one (audit defect D12). Read-only actions do not take it. The
# operating system releases the lock when the process ends, also on a crash.
$exclusive = @('init', 'up', 'stop', 'start', 'restart', 'bootstrap-admin', 'recover-admin', 'deploy', 'rollback', 'backup',
    'restore', 'restore-verify', 'smoke', 'remove-instance', 'postgres-upgrade', 'postgres-rollback', 'tailscale-serve', 'tailscale-stop', 'tailscale-funnel')
$operationLock = $null
if ($Action -in $exclusive) {
    if ($Action -eq 'init') { New-PrivateDirectory $stateBase -AllowExisting }
    if (-not (Test-Path -LiteralPath $stateBase)) { throw "Instance '$Instance' is not initialized. Run task demo:init first." }
    Assert-PrivateDirectory $stateBase
    $lockFile = Join-Path $stateBase "$Instance.lock"
    try {
        $operationLock = [IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None')
    } catch [IO.IOException] {
        throw "Another DEMO operation is running for instance '$Instance' (lock $lockFile). Wait for it to finish; the lock is released when that process exits."
    }
}

if ($Action -notin @('tailscale-status')) { Select-DockerEndpoint }
if ($Action -notin @('init', 'validate', 'image-build') -and -not $Action.StartsWith('tailscale-') -and
    (Test-Path -LiteralPath $privateDir)) {
    Connect-StateBackend
}
switch ($Action) {
    'init' { Invoke-Init }
    'validate' { Invoke-Checked terraform @("-chdir=$demoDir", 'validate') }
    'plan' {
        Assert-Initialized
        Invoke-Plan -ImageOverride $(if ($Image) { Get-ImageTags $Image } elseif (-not (Get-Settings)['images']) { throw 'Nothing is deployed yet: pass -Image <repo>:sha-<commit> to preview that release.' })
    }
    'up' { Invoke-Up $Image }
    'status' { Invoke-Status }
    'outputs' {
        $state = Read-Outputs
        $state.Remove('credentials')
        $state.Keys | Sort-Object | ForEach-Object { Write-Host "$_ = $($state[$_].value | ConvertTo-Json -Compress -Depth 5)" }
    }
    'logs' { Invoke-Logs }
    'stop' { Invoke-Stop }
    'start' { Invoke-Start }
    'restart' { Invoke-Stop; Invoke-Start }
    { $_ -in 'bootstrap-admin', 'recover-admin' } { Invoke-AdminAccount $Action }
    'migrate-status' { Invoke-MigrateStatus }
    'deploy' { Invoke-Deploy }
    'rollback' { Invoke-Rollback }
    'history' { Invoke-History }
    'backup' { $null = Invoke-Backup -Label 'manual' }
    'restore' { Invoke-Restore }
    'restore-verify' { Invoke-RestoreVerify }
    'smoke' { Invoke-Smoke }
    'remove-instance' { Invoke-RemoveInstance }
    'postgres-upgrade' { Invoke-PostgresUpgrade }
    'postgres-rollback' { Invoke-PostgresRollback }
    'image-build' { Invoke-ImageBuild }
    'tailscale-status' { Invoke-TailscaleStatus }
    'tailscale-serve' { Invoke-TailscaleServe }
    'tailscale-stop' { Invoke-TailscaleStop }
    'tailscale-doctor' { Invoke-TailscaleDoctor }
    'tailscale-funnel' { Invoke-TailscaleFunnel }
}
