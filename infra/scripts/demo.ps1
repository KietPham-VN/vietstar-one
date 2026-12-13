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
#   $VIETSTAR_DEMO_STATE_DIR, default ~/.local/state/vietstar-one/demo/<instance>/
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('init', 'validate', 'plan', 'up', 'status', 'outputs', 'logs', 'stop', 'start', 'restart',
        'bootstrap-admin', 'migrate-status', 'deploy', 'rollback', 'history', 'backup', 'restore',
        'restore-verify', 'smoke', 'remove-instance', 'image-build',
        'tailscale-status', 'tailscale-serve', 'tailscale-stop', 'tailscale-doctor', 'tailscale-funnel')]
    [string] $Action,
    [ValidatePattern('^(default|[a-z0-9]{1,16})$')]
    [string] $Instance = $(if ($env:VIETSTAR_DEMO_INSTANCE) { $env:VIETSTAR_DEMO_INSTANCE } else { 'default' }),
    # Release image: repo@sha256:<digest>, repo:sha-<commit> or a local build repo:local-<name>.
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
    [ValidateSet('', 'postgres', 'pod', 'garage', 'server', 'worker', 'caddy', 'test-mailbox')]
    [string] $Service = '',
    [ValidateRange(1, 10000)] [int] $Tail = 100,
    [string] $Username,
    [string] $Email,
    [string] $DisplayName,
    [switch] $PasswordStdin,
    [switch] $Off,
    [switch] $Keep,
    [switch] $ConfirmRestore,
    [switch] $ConfirmRemove,
    [switch] $ConfirmPublicExposure
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$demoDir = Join-Path $root 'infra/terraform/environments/demo'
. (Join-Path $PSScriptRoot 'lib/redaction.ps1')
$stateBase = if ($env:VIETSTAR_DEMO_STATE_DIR) { $env:VIETSTAR_DEMO_STATE_DIR } else {
    Join-Path $HOME '.local/state/vietstar-one/demo' }
$stateBase = [IO.Path]::GetFullPath($stateBase)
if ($Instance -eq 'instances') { throw "'instances' is reserved; choose another instance name." }
$privateDir = Join-Path $stateBase $Instance
# Terraform's working directory data (backend location, workspace, providers)
# lives with the state it points at, not in the shared repository checkout:
# a run with another VIETSTAR_DEMO_STATE_DIR must never redirect later runs
# to a different state (audit defect D20).
$terraformData = Join-Path $stateBase 'terraform-data'
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$secretsFile = Join-Path $privateDir 'secrets.tfvars.json'
$historyFile = Join-Path $privateDir 'deployments.jsonl'
$prefix = if ($Instance -eq 'default') { 'vietstar-one-demo' } else { "vietstar-one-demo-$Instance" }
$purpose = if ($Instance -eq 'default') { 'demo' } else { 'verify' }
$imagePattern = '^[a-z0-9][a-z0-9./_-]*(@sha256:[0-9a-f]{64}|:sha-[0-9a-f]{7,40}|:local-[a-z0-9.-]+)$'
$tailscale = if ($IsWindows) { Join-Path $env:ProgramFiles 'Tailscale/tailscale.exe' } else { 'tailscale' }
$helperImage = 'postgres:17.12-alpine3.24'
$helperArgs = @('--network', 'none', '--mount', 'type=tmpfs,destination=/var/lib/postgresql/data', '--entrypoint', 'sh')
$bunImage = 'oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643'
$garageImage = 'dxflrs/garage:v2.6.0'
$dockerArgs = @()
$dockerHost = $null
# Containers in start order; stop runs in reverse.
# The pod holds the network namespace that Garage, the server and the test
# mailbox join, so it starts before them and stops after them.
$services = @('postgres', 'pod', 'garage', 'server', 'worker', 'caddy')

# --- Small helpers -----------------------------------------------------------------

function Invoke-Checked([string] $Executable, [string[]] $Arguments) {
    # Standard output is returned; diagnostics on standard error go to the console.
    & $Executable @Arguments 2>&1 | ForEach-Object {
        if ($_ -is [Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($_.ToString()) } else { $_ }
    }
    if ($LASTEXITCODE -ne 0) { throw "$Executable $($Arguments[0]) failed (exit $LASTEXITCODE)." }
}

function Invoke-Docker { Invoke-Checked docker ($dockerArgs + $args) }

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

function Format-Duration([TimeSpan] $Elapsed) { '{0:N1} s' -f $Elapsed.TotalSeconds }

function Format-Size([long] $Bytes) {
    if ($Bytes -ge 1MB) { return '{0:N1} MiB' -f ($Bytes / 1MB) }
    '{0:N1} KiB' -f ($Bytes / 1KB)
}

function New-HexSecret([int] $Bytes = 32) {
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes($Bytes)).ToLowerInvariant()
}

function Get-CurrentUserSid { [Security.Principal.WindowsIdentity]::GetCurrent().User }

function New-PrivateDirectory([string] $Directory) {
    if (Test-Path -LiteralPath $Directory) { return }
    $parent = [IO.Path]::GetDirectoryName($Directory)
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { $null = New-Item -ItemType Directory -Path $parent }
    if ($IsWindows) {
        $security = [Security.AccessControl.DirectorySecurity]::new()
        $security.SetAccessRuleProtection($true, $false)
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            (Get-CurrentUserSid), 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
        [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($Directory), $security)
    } else {
        $null = [IO.Directory]::CreateDirectory($Directory, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
    }
}

function Protect-PrivateFile([string] $File) {
    if ($IsWindows) {
        $security = [Security.AccessControl.FileSecurity]::new()
        $security.SetAccessRuleProtection($true, $false)
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new((Get-CurrentUserSid), 'FullControl', 'Allow'))
        [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($File), $security)
    } else {
        [IO.File]::SetUnixFileMode($File, [IO.UnixFileMode] 'UserRead, UserWrite')
    }
}

function Assert-PrivateDirectory([string] $Directory) {
    if (-not $IsWindows) { return }
    $acl = [IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]::new($Directory))
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if (-not $acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne (Get-CurrentUserSid)) {
        throw "$Directory is not restricted to the current user. Restore its owner-only ACL before continuing."
    }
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

function Resolve-UserPath([string] $Value) {
    if (-not $Value) { throw 'Pass a path using -Path.' }
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Value)
}

function Assert-Image([string] $Reference) {
    if (-not $Reference) { throw 'Pass the release image with -Image (repo@sha256:<digest> preferred).' }
    if ($Reference -cnotmatch $imagePattern) {
        throw "Refusing image '$Reference': use repo@sha256:<digest>, repo:sha-<commit> or a local build repo:local-<name>. Mutable tags such as latest are never deployed."
    }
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

function Get-TerraformVarArgs([string] $ImageOverride) {
    $varArgs = @("-var-file=$settingsFile", "-var-file=$secretsFile", '-var=docker_context=', "-var=docker_host=$dockerHost")
    if ($ImageOverride) { $varArgs += "-var=image=$ImageOverride" }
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
                postgres = "$prefix-postgres"; pod = "$prefix-app"; garage = "$prefix-garage"; server = "$prefix-server"
                worker = "$prefix-worker"; caddy = "$prefix-caddy"
            } }
        postgres = @{ value = @{ database = $database; user = $user } }
        garage = @{ value = @{ bucket = 'vietstar-assets' } }
        credentials = @{ value = @{
                database_url = "postgresql://${user}:$([uri]::EscapeDataString($secrets.postgres_password))@${prefix}-postgres:5432/$database"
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

function Invoke-Plan([switch] $Apply, [string] $ImageOverride, [string[]] $Targets = @()) {
    $podBefore = Get-PodId
    $file = Join-Path $privateDir "plan-$([Guid]::NewGuid().ToString('N')).tfplan"
    try {
        $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$file") + (Get-TerraformVarArgs $ImageOverride)
        foreach ($target in $Targets) { $options += "-target=$target" }
        Invoke-Terraform @options | Out-Null
        $plan = Invoke-Terraform show -json $file | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
        Assert-PlanSafety $plan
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

# Runs the operator CLI from a release image on the instance network. The
# database URL travels as an environment variable name, never as an argument.
# -Network and -DatabaseUrl point it at a disposable staging database instead.
function Invoke-Admin($State, [string] $Reference, [string[]] $Arguments, [switch] $Interactive, $InputText,
    [string] $Network, [string] $DatabaseUrl) {
    $network = if ($Network) { $Network } else { $State.network.value }
    $runArgs = @('run', '--rm', '--network', $network, '--read-only', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges:true', '--user', '65532:65532', '-e', 'DATABASE_URL', '-e', 'RUST_LOG=warn',
        '--label', "io.vietstar-one.instance=$prefix", '--label', 'io.vietstar-one.role=admin-task')
    if ($DatabaseUrl) { $env:DATABASE_URL = $DatabaseUrl } else { Set-DatabaseUrl $State }
    try {
        if ($Interactive) {
            # Not captured: the password prompt needs the terminal.
            & docker @dockerArgs @runArgs -it $Reference /usr/local/bin/vietstar-admin @Arguments
        } elseif ($null -ne $InputText) {
            $InputText | & docker @dockerArgs @runArgs -i $Reference /usr/local/bin/vietstar-admin @Arguments 2>&1 | Out-Host
        } else {
            & docker @dockerArgs @runArgs $Reference /usr/local/bin/vietstar-admin @Arguments 2>&1 | Out-Host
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

function Get-ImagePresent([string] $Reference) {
    & docker @dockerArgs image inspect --format '{{.Id}}' $Reference 2>$null | Out-Null
    $LASTEXITCODE -eq 0
}

function Get-Image([string] $Reference) {
    if ($Reference -match ':local-') {
        if (-not (Get-ImagePresent $Reference)) { throw "Local image $Reference is not built. Run task demo:image:build." }
        return
    }
    Write-Host "Pulling $Reference ..."
    & docker @dockerArgs pull --quiet $Reference | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "Could not pull $Reference. For private GHCR images run 'docker login ghcr.io' once with a read:packages token (see docs/deployment/demo.md)."
    }
}

function Add-History([string] $Reference, [string] $Kind, [string] $Backup) {
    $id = Invoke-Docker image inspect --format '{{.Id}}' $Reference
    $revision = Invoke-Docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' $Reference
    $entry = [ordered] @{ at = [DateTime]::UtcNow.ToString('o'); action = $Kind; image = $Reference; imageId = $id; revision = $revision; backup = $Backup }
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
    New-PrivateDirectory $stateBase
    Assert-PrivateDirectory $stateBase
    New-PrivateDirectory $privateDir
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
        # Never reuse development credentials, even by accident.
        $devSecrets = Join-Path $root 'infra/terraform/environments/local/secrets.auto.tfvars.json'
        if (Test-Path -LiteralPath $devSecrets) {
            $dev = Read-Json $devSecrets
            foreach ($key in $secrets.Keys) { if ($dev[$key] -and $dev[$key] -ceq $secrets[$key]) { throw 'Generated a secret equal to a development secret; run init again.' } }
        }
        Write-PrivateJson $secretsFile $secrets
        Write-Host "Generated new DEMO credentials in $secretsFile (owner-only)."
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
    if ($Image) { Assert-Image $Image; $settings['image'] = $Image }
    if ($TestMailboxPort) {
        if ($purpose -ne 'verify') { throw 'The test mailbox is for verification instances only; the real demo uses a real SMTP relay or none.' }
        $settings['test_mailbox_port'] = $TestMailboxPort
        # The mailbox shares the pod, so plain SMTP stays on loopback.
        $settings['smtp'] = [ordered] @{ url = 'smtp://127.0.0.1:1025'; from = 'Vietstar One Verify <no-reply@vietstar.test>' }
    }
    Write-PrivateJson $settingsFile $settings
    Write-Host "Instance '$Instance' ($prefix): $($settings.public_url) -> http://127.0.0.1:$($settings.http_port), subnet $($settings.subnet)."
    Write-Host "Private state directory: $privateDir"
    if (-not $settings['image']) { Write-Host 'Next: task demo:deploy -- -Image <repo@sha256:digest>' }
}

function Invoke-Up([string] $Reference) {
    Assert-Initialized
    $settings = Get-Settings
    if (-not $Reference) { $Reference = $settings['image'] }
    Assert-Image $Reference
    Get-Image $Reference

    # Storage first, so the schema exists before the server starts. The server
    # does not check migration versions itself; it only fails at start when
    # the permission tables it synchronizes are missing.
    Write-Host 'Provisioning network, PostgreSQL and Garage ...'
    Invoke-Plan -Apply -ImageOverride $Reference -Targets @('module.network', 'module.postgres', 'module.garage')
    $state = Get-State
    Wait-Healthy @($state.containers.value.postgres, $state.containers.value.garage)
    Initialize-Garage $state $state.containers.value.garage
    Write-Host "Applying migrations with $Reference ..."
    if (-not (Test-Admin $state $Reference @('migrate'))) { throw 'Migrations failed; the application was not started.' }

    Write-Host 'Applying the full configuration ...'
    Invoke-Plan -Apply -ImageOverride $Reference
    $settings['image'] = $Reference
    Write-PrivateJson $settingsFile $settings
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.Values)
    Invoke-Smoke
}

function Invoke-Deploy {
    Assert-Initialized
    Assert-Image $Image
    $settings = Get-Settings
    $state = Get-State
    if (-not (Test-Provisioned)) {
        Invoke-Up $Image
        Add-History $Image 'deploy' $null
        return
    }
    Get-Image $Image
    if ($Image -ceq $settings['image']) { Write-Host "$Image is already deployed; reconciling."; }

    # The new release must recognise every migration the database has applied.
    Write-Host 'Checking schema compatibility ...'
    if (-not (Test-Admin $state $Image @('migrate-status'))) {
        throw "$Image does not recognise this database's schema (it is older than the deployed release). Deploy a newer image instead."
    }
    Write-Host 'Taking a pre-deploy backup ...'
    $backup = Invoke-Backup -Label 'pre-deploy'
    Write-Host "Applying migrations with $Image ..."
    if (-not (Test-Admin $state $Image @('migrate'))) { throw "Migrations failed. Nothing was redeployed; the backup is $backup." }
    Invoke-Plan -Apply -ImageOverride $Image
    $settings['image'] = $Image
    Write-PrivateJson $settingsFile $settings
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.Values)
    Add-History $Image 'deploy' $backup
    Invoke-Smoke
    Write-Host "Deployed $Image to $prefix."
}

function Invoke-Rollback {
    Assert-Initialized
    $settings = Get-Settings
    $current = $settings['image']
    $target = $Image
    if (-not $target) {
        $previous = @(@(Get-History) | Where-Object { $_.image -cne $current } | Select-Object -Last 1)
        if (-not $previous.Count) { throw 'No earlier deployment in the history. Pass -Image <reference>.' }
        $target = $previous[0].image
    }
    Assert-Image $target
    Get-Image $target
    $state = Get-State
    # Code-only rollback: the database is never rolled back automatically.
    Write-Host "Checking that $target understands the current schema ..."
    if (-not (Test-Admin $state $target @('migrate-status'))) {
        throw "Rollback refused: the database has migrations that $target does not know. Roll forward with a fix, or restore a pre-deploy backup deliberately (task demo:restore, owner decision)."
    }
    Invoke-Plan -Apply -ImageOverride $target
    $settings['image'] = $target
    Write-PrivateJson $settingsFile $settings
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.Values)
    Add-History $target 'rollback' $null
    Invoke-Smoke
    Write-Host "Rolled $prefix back to $target (schema unchanged)."
}

function Invoke-Status {
    Assert-Initialized
    $settings = Get-Settings
    Write-Host "Instance '$Instance' ($prefix, purpose $purpose)"
    Write-Host "  Public URL : $($settings.public_url)"
    Write-Host "  Origin     : http://127.0.0.1:$($settings.http_port)"
    Write-Host "  Image      : $($settings['image'])"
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
        if ($Service -eq 'test-mailbox') { @("$prefix-test-mailbox") } else { @($state.containers.value[$Service]) }
    } else { @($services | ForEach-Object { $state.containers.value[$_] }) }
    foreach ($name in $targets) {
        Write-Host "==> $name"
        & docker @dockerArgs logs --tail $Tail --timestamps $name 2>&1 | ForEach-Object { & $redact "$_" }
    }
}

function Invoke-Stop {
    $containers = Get-InstanceContainers
    # The verification mailbox lives in the server's network namespace.
    $mailbox = @(Invoke-Docker ps --quiet --filter "name=^$prefix-test-mailbox$")
    foreach ($id in $mailbox) { Invoke-Docker stop $id | Out-Null }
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
    Wait-Healthy @($containers.Values)
    $mailbox = "$prefix-test-mailbox"
    if (@(Invoke-Docker ps --all --quiet --filter "name=^$mailbox$").Count) { Invoke-Docker restart $mailbox | Out-Null }
    Initialize-Garage $state $containers.garage
    Write-Host "Instance '$Instance' is running."
}

function Invoke-BootstrapAdmin {
    Assert-Initialized
    $state = Get-State
    if (-not $Username -or -not $Email) { throw 'Pass -Username and -Email; the password is prompted for (or read with -PasswordStdin).' }
    $arguments = @('bootstrap-admin', '--username', $Username, '--email', $Email)
    if ($DisplayName) { $arguments += @('--display-name', $DisplayName) }
    $reference = (Get-Settings)['image']
    if ($PasswordStdin) {
        $line = [Console]::In.ReadLine()
        Invoke-Admin $state $reference ($arguments + '--password-stdin') -InputText $line
    } else {
        Invoke-Admin $state $reference $arguments -Interactive
    }
    if ($script:adminExit -ne 0) { throw 'bootstrap-admin failed.' }
}

function Invoke-MigrateStatus {
    Assert-Initialized
    $state = Get-State
    $reference = if ($Image) { Assert-Image $Image; $Image } else { (Get-Settings)['image'] }
    if (-not (Test-Admin $state $reference @('migrate-status'))) { throw "The database does not match $reference's migrations." }
}

function Invoke-History {
    foreach ($entry in @(Get-History)) {
        Write-Host ('{0}  {1,-8} {2}  revision {3}' -f $entry.at, $entry.action, $entry.image, $entry.revision)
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
    Write-Host "Smoke test of '$Instance' through $origin as ${publicHost}:"

    $edge = Invoke-Http GET "$origin/healthz" $publicHost
    Check 'Caddy answers' ($edge.Status -eq 200)
    $ready = Invoke-Http GET "$origin/api/readyz" $publicHost
    Check 'Server ready (database reachable)' ($ready.Status -eq 200 -and $ready.Body -eq 'ready')
    $page = Invoke-Http GET "$origin/" $publicHost
    Check 'Website served from the release build' ($page.Status -eq 200 -and $page.Headers['content-type'] -like 'text/html*') "HTTP $($page.Status)"
    $canonical = [regex]::Match($page.Body, '<link rel="canonical" href="([^"]+)"').Groups[1].Value
    Check 'Canonical links use the public URL' ($canonical -eq '' -or $canonical.StartsWith($settings.public_url)) $canonical
    if ($settings.noindex) { Check 'Private demo is noindex' ($page.Headers['x-robots-tag'] -match 'noindex') }
    Check 'HSTS on the public host' ($page.Headers['strict-transport-security'] -match 'max-age=')
    Check 'No Server header' (-not $page.Headers.ContainsKey('server'))
    Check 'Frame and content-type protection' ($page.Headers['x-frame-options'] -and $page.Headers['x-content-type-options'] -eq 'nosniff')
    $asset = [regex]::Match($page.Body, '(/assets/[A-Za-z0-9_.-]+\.js)').Groups[1].Value
    if ($asset) {
        $script = Invoke-Http GET "$origin$asset" $publicHost
        Check 'Hashed assets are cacheable' ($script.Status -eq 200 -and $script.Headers['cache-control'] -match 'immutable|max-age') $script.Headers['cache-control']
    }
    # gRPC-Web reaches Tonic: an empty ListPublishedProducts request.
    $frame = [byte[]] @(0, 0, 0, 0, 0)
    $method = "$origin/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts"
    $rpc = Invoke-Http POST $method $publicHost 'application/grpc-web+proto' $frame $settings.public_url
    $grpcStatus = $rpc.Headers['grpc-status'] ?? ([regex]::Match($rpc.Body, 'grpc-status:\s*(\d+)').Groups[1].Value)
    Check 'gRPC-Web routed to the API' ($rpc.Status -eq 200 -and $grpcStatus -eq '0') "HTTP $($rpc.Status), grpc-status $grpcStatus"
    $forged = Invoke-Http POST $method $publicHost 'application/grpc-web+proto' $frame 'https://attacker.example'
    $forgedStatus = $forged.Headers['grpc-status'] ?? ([regex]::Match($forged.Body, 'grpc-status:\s*(\d+)').Groups[1].Value)
    Check 'Untrusted Origin refused' ($forgedStatus -eq '7') "grpc-status $forgedStatus"
    $native = Invoke-Http POST "$origin/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts" $publicHost 'application/grpc' $frame
    Check 'Native gRPC is not exposed' ($native.Status -eq 415)
    $reflection = Invoke-Http POST "$origin/grpc.reflection.v1.ServerReflection/ServerReflectionInfo" $publicHost 'application/grpc-web+proto' $frame
    $reflectionStatus = $reflection.Headers['grpc-status'] ?? ([regex]::Match($reflection.Body, 'grpc-status:\s*(\d+)').Groups[1].Value)
    Check 'Reflection disabled' ($reflectionStatus -eq '12' -or $reflection.Status -ne 200) "grpc-status $reflectionStatus"
    $foreign = Invoke-Http GET "$origin/" 'attacker.example'
    Check 'Unknown hosts refused' ($foreign.Status -eq 421)
    Check 'Documents revalidate (no shared caching)' ($page.Headers['cache-control'] -match 'no-cache|no-store') $page.Headers['cache-control']
    $staff = Invoke-Http GET "$origin/admin" $publicHost
    Check 'Staff pages are not indexable or publicly cached' ($staff.Headers['cache-control'] -notmatch 'public' -and $staff.Headers['x-robots-tag'] -match 'noindex') $staff.Headers['cache-control']
    $pageJson = Invoke-Http GET "$origin/api/site/page?path=/" $publicHost
    Check 'Page data is no-store' ($pageJson.Headers['cache-control'] -match 'no-store') $pageJson.Headers['cache-control']
    if ($settings.noindex) {
        $robots = Invoke-Http GET "$origin/robots.txt" $publicHost
        Check 'robots.txt disallows crawling' ($robots.Status -eq 200 -and $robots.Body -match '(?m)^Disallow: /\s*$')
    }

    # Only Caddy (and a verification mailbox) publish ports, on loopback only.
    # Published bindings look like 127.0.0.1:18090->8080/tcp; bare 8000/tcp is only EXPOSEd.
    $bindings = @(Invoke-Docker ps --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Names}}={{.Ports}}' | Where-Object { $_ -match '->' })
    $allowed = @("$prefix-caddy", "$prefix-app")
    $unexpected = @($bindings | Where-Object { ($_ -split '=')[0] -notin $allowed -or ($_ -split '=', 2)[1] -match '(^|, )(0\.0\.0\.0|\[::\]):' })
    Check 'Only loopback ports published' (-not $unexpected.Count) (($bindings -join '; '))
    foreach ($service in 'postgres', 'garage', 'server', 'worker') {
        $ports = Invoke-Docker ps --filter "name=^$($state.containers.value[$service])$" --format '{{.Ports}}'
        Check "$service not published on the host" ($ports -notmatch '->') $ports
    }
    $podPorts = Invoke-Docker ps --filter "name=^$prefix-app$" --format '{{.Ports}}'
    Check 'Pod publishes nothing but a verification mailbox UI' (-not $podPorts -or ($purpose -eq 'verify' -and $podPorts -match '^127\.0\.0\.1:\d+->8025/tcp$')) $podPorts
    $serverEnv = Invoke-Docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $state.containers.value.server
    Check 'Server runs with VIETSTAR_ENVIRONMENT=production' ([bool] ($serverEnv | Where-Object { $_ -ceq 'VIETSTAR_ENVIRONMENT=production' }))
    Check 'Reflection and insecure cookies not configured' (-not ($serverEnv | Where-Object { $_ -match '^VIETSTAR_(GRPC_REFLECTION=1|INSECURE_DEV_COOKIES=1)' }))
    if ($failures.Count) { throw "Smoke test failed: $($failures -join ', ')." }
    Write-Host 'Smoke test passed (from this machine through the loopback origin).'
}

# --- Backup and restore ---------------------------------------------------------------

function Get-RecipientsFile {
    if ($env:VIETSTAR_BACKUP_RECIPIENTS) { return $env:VIETSTAR_BACKUP_RECIPIENTS }
    Join-Path $HOME '.config/vietstar-one/backup-recipients.txt'
}

function Get-FileSha256([string] $File) { (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }

function Get-GarageInventory($State, [string] $Container) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $State.credentials.value.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $State.credentials.value.garage_secret_key
    try {
        # Joins the namespace Garage listens in (the pod's, or a disposable
        # Garage's own), so the S3 API is on loopback and never published.
        $json = & docker @dockerArgs run --rm --network "container:$Container" --read-only --cap-drop ALL --user bun `
            --tmpfs /tmp -e BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 -e VIETSTAR_GARAGE_ACCESS_KEY -e VIETSTAR_GARAGE_SECRET_KEY -v "${PSScriptRoot}:/scripts:ro" `
            $bunImage bun --no-env-file /scripts/garage-inventory.ts http://127.0.0.1:3900 $State.garage.value.bucket
        if ($LASTEXITCODE -ne 0) { throw "Could not list the Garage bucket of $Container." }
        , @(($json | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate) | ForEach-Object { $_ } |
            ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    } finally {
        Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue
    }
}

function Invoke-Pg($State, [string] $Container, [string[]] $Arguments) {
    $env:PGPASSWORD = $State.credentials.value.postgres_password
    try {
        Invoke-Docker exec -e PGPASSWORD $Container @Arguments --no-password --host 127.0.0.1 --username $State.postgres.value.user --dbname $State.postgres.value.database
    } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

# Writes database.dump, garage-meta.tar, garage-data.tar and manifest.json into
# a new owner-only directory, then seals it with age when a recipient exists.
# Returns the path of the sealed file (or the plaintext directory).
function Invoke-Backup([string] $Label = 'manual') {
    Assert-Initialized
    $state = Get-State
    $containers = Get-InstanceContainers
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
    $base = Join-Path $root "backups/demo/$prefix"
    New-PrivateDirectory (Join-Path $root 'backups/demo')
    New-PrivateDirectory $base
    $directory = Join-Path $base "$stamp-$Label"
    if (Test-Path -LiteralPath $directory) { throw "$directory exists." }
    New-PrivateDirectory $directory
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Write-Host "Backing up $prefix to $directory ..."

    # PostgreSQL: a consistent online dump.
    $postgres = $containers.postgres
    $temp = Invoke-Docker exec $postgres mktemp /tmp/vietstar-demo.XXXXXXXX
    try {
        Invoke-Pg $state $postgres @('pg_dump', '--format=custom', "--file=$temp")
        Invoke-Docker cp "${postgres}:$temp" (Join-Path $directory 'database.dump') 2>$null | Out-Null
    } finally { Invoke-Docker exec $postgres rm -f -- $temp }
    $migrations = @(Invoke-Pg $state $postgres @('psql', '-X', '-A', '-t', '-c', 'select max(version) from _sqlx_migrations'))[0]

    # Garage: an online metadata snapshot plus the content-addressed blocks.
    $garage = $containers.garage
    $metaVolume, $dataVolume = "$prefix-garage-meta", "$prefix-garage-data"
    $before = Get-GarageInventory $state $containers.pod
    $existing = @(Invoke-Docker run --rm @helperArgs -v "${metaVolume}:/meta:ro" $helperImage -c 'ls -1 /meta/snapshots 2>/dev/null || true')
    Invoke-Docker exec $garage /garage meta snapshot 2>$null | Out-Null
    $snapshot = @(Invoke-Docker run --rm @helperArgs -v "${metaVolume}:/meta:ro" $helperImage -c 'ls -1 /meta/snapshots 2>/dev/null || true' |
        Where-Object { $_ -notin $existing }) | Sort-Object | Select-Object -Last 1
    if (-not $snapshot -or $snapshot -cnotmatch '^[0-9T:Z.-]+$') { throw 'Garage did not report a new metadata snapshot.' }
    $helper = "$prefix-backup-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
    $copy = @'
set -eu
mkdir -p /out/meta
for f in /meta/* ; do
  case "$(basename "$f")" in db.sqlite|db.sqlite-wal|db.sqlite-shm|snapshots) ;; *) cp -p "$f" /out/meta/ ;; esac
done
cp -p "/meta/snapshots/$SNAPSHOT/db.sqlite" /out/meta/db.sqlite
tar -C /out/meta -cf /out/meta.tar .
tar -C /data -cf /out/data.tar .
'@ -replace "`r", ''
    try {
        Invoke-Docker run --name $helper @helperArgs --label "io.vietstar-one.disposable=$helper" -e "SNAPSHOT=$snapshot" `
            -v "${metaVolume}:/meta:ro" -v "${dataVolume}:/data:ro" $helperImage -c $copy | Out-Null
        Invoke-Docker cp "${helper}:/out/meta.tar" (Join-Path $directory 'garage-meta.tar') 2>$null | Out-Null
        Invoke-Docker cp "${helper}:/out/data.tar" (Join-Path $directory 'garage-data.tar') 2>$null | Out-Null
    } finally { & docker @dockerArgs rm --force $helper 2>$null | Out-Null }
    $after = Get-GarageInventory $state $containers.pod
    if (($before -join "`n") -cne ($after -join "`n")) { throw 'Bucket objects changed during the backup; retry when uploads are idle.' }

    $files = [ordered] @{}
    foreach ($file in 'database.dump', 'garage-meta.tar', 'garage-data.tar') {
        Protect-PrivateFile (Join-Path $directory $file)
        $files[$file] = Get-FileSha256 (Join-Path $directory $file)
    }
    $manifest = [ordered] @{
        created = [DateTime]::UtcNow.ToString('o'); instance = $prefix; label = $Label
        image = (Get-Settings)['image']; latestMigration = $migrations; garageImage = $garageImage
        garageSnapshot = $snapshot; bucket = $state.garage.value.bucket; files = $files
        objects = @($after | ForEach-Object { $key, $size, $hash = $_ -split '\|'; [ordered] @{ key = $key; size = [long] $size; sha256 = $hash } })
    }
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $directory 'manifest.json') -Encoding utf8NoBOM
    Protect-PrivateFile (Join-Path $directory 'manifest.json')
    $timer.Stop()
    $bytes = (Get-ChildItem -LiteralPath $directory -File | Measure-Object Length -Sum).Sum
    Write-Host "Backup: database (migration $migrations), $($after.Count) objects, $(Format-Size $bytes), in $(Format-Duration $timer.Elapsed)."

    if (Test-Path -LiteralPath (Get-RecipientsFile)) {
        & "$PSScriptRoot/backup-crypt.ps1" seal -Path $directory | Out-Host
        $sealed = "$directory.tar.age"
        if (-not (Test-Path -LiteralPath $sealed)) { throw 'Sealing failed; the plaintext backup is kept.' }
        # The plaintext copy was created by this run only; the sealed archive replaces it.
        Remove-Item -LiteralPath $directory -Recurse -Force
        Write-Host "Sealed with age: $sealed (plaintext working copy removed)."
        return $sealed
    }
    Write-Warning "No age recipient ($(Get-RecipientsFile)); the backup stays in plaintext. Run task backup:keygen once."
    $directory
}

# Opens a backup (sealed or plain) into a new owner-only working directory.
function Open-Backup([string] $Source, [string] $Work) {
    if ($Source.EndsWith('.age')) {
        # backup-crypt seals a directory's contents, so they open into $Work itself.
        & "$PSScriptRoot/backup-crypt.ps1" open -Path $Source -Destination $Work | Out-Host
        if (-not (Test-Path -LiteralPath (Join-Path $Work 'manifest.json'))) { throw "$Source is not a DEMO backup." }
        return $Work
    }
    if (-not (Test-Path -LiteralPath (Join-Path $Source 'manifest.json'))) { throw "$Source is not a DEMO backup." }
    $Source
}

function Assert-BackupFiles([string] $Directory) {
    $manifest = Read-Json (Join-Path $Directory 'manifest.json')
    foreach ($file in $manifest.files.Keys) {
        if ((Get-FileSha256 (Join-Path $Directory $file)) -cne $manifest.files[$file]) { throw "$file does not match the manifest checksum." }
    }
    $manifest
}

# A fingerprint of the database contents: the latest migration plus the row
# count of every table. Used to prove that a failed restore left the data as
# it was before the service is restarted.
$fingerprintSql = @'
select coalesce((select max(version)::text from _sqlx_migrations), 'none') || ':' || coalesce(md5(string_agg(
  format('%I.%I=%s', table_schema, table_name,
    (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text),
  ',' order by table_schema, table_name)), 'empty')
from information_schema.tables
where table_schema not in ('pg_catalog', 'information_schema') and table_type = 'BASE TABLE'
'@ -replace "`r", ''

function Get-DatabaseFingerprint($State, [string] $Container) {
    "$(@(Invoke-Pg $State $Container @('psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', $fingerprintSql))[0])".Trim()
}

function Get-ObjectLines($Manifest) { , @($Manifest.objects | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" }) }

# DEMO backups name the instance they came from. Development backups (local.ps1)
# have another format and never restore into a DEMO instance, nor the reverse.
function Assert-DemoBackup($Manifest, [string] $Source) {
    foreach ($field in 'instance', 'latestMigration', 'files', 'objects', 'bucket') {
        if (-not $Manifest.Contains($field)) { throw "$Source is not a complete DEMO backup (manifest has no $field)." }
    }
    if ($Manifest.instance -cnotmatch '^vietstar-one-demo(-[a-z0-9]{1,16})?$') { throw "$Source comes from $($Manifest.instance), not a DEMO instance; refusing." }
    foreach ($file in 'database.dump', 'garage-meta.tar', 'garage-data.tar') {
        if (-not $Manifest.files.Contains($file)) { throw "$Source has no $file." }
    }
}

# Restores a backup into disposable PostgreSQL and Garage containers on an
# internal network and compares them with the manifest. With -CompatibleImage
# it also proves that release can run on the restored schema: every applied
# migration is one it knows, with the same checksum, and its pending
# migrations apply. Touches no instance.
function Test-BackupStaged([string] $Directory, $Manifest, [string] $Work, [string] $CompatibleImage) {
    $tag = "vietstar-restore-demo-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))-$([Guid]::NewGuid().ToString('N').Substring(0, 6))"
    $label = "io.vietstar-one.disposable=$tag"
    $created = @{ containers = @(); volumes = @(); networks = @() }
    try {
        Invoke-Docker network create --internal --label $label $tag | Out-Null; $created.networks += $tag

        # PostgreSQL
        $pg = "$tag-postgres"
        $password = New-HexSecret
        $env:POSTGRES_PASSWORD = $password
        try {
            Invoke-Docker run --detach --name $pg --label $label --network $tag --memory 384m -e POSTGRES_PASSWORD `
                --mount 'type=tmpfs,destination=/var/lib/postgresql/data' $helperImage | Out-Null
        } finally { Remove-Item Env:POSTGRES_PASSWORD -ErrorAction SilentlyContinue }
        $created.containers += $pg
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Seconds 1
            # TCP readiness: the image's first-start initialisation listens on the socket only.
            & docker @dockerArgs exec $pg pg_isready -U postgres -h 127.0.0.1 2>$null | Out-Null
            if ([DateTime]::UtcNow -gt $deadline) { throw 'Disposable PostgreSQL did not start.' }
        } until ($LASTEXITCODE -eq 0)
        Invoke-Docker cp (Join-Path $Directory 'database.dump') "${pg}:/tmp/database.dump" 2>$null | Out-Null
        Invoke-Docker exec $pg createdb -U postgres restored | Out-Null
        Invoke-Docker exec $pg pg_restore -U postgres --no-owner --no-acl --exit-on-error --single-transaction -d restored /tmp/database.dump | Out-Null
        $latest = @(Invoke-Docker exec $pg psql -U postgres -d restored -X -A -t -c 'select max(version) from _sqlx_migrations')[0]
        $tables = @(Invoke-Docker exec $pg psql -U postgres -d restored -X -A -t -c "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")[0]
        if ("$latest" -cne "$($Manifest.latestMigration)") { throw "Restored migration $latest differs from the manifest ($($Manifest.latestMigration))." }
        Write-Host "  PostgreSQL restored: latest migration $latest, $tables tables."
        if ($CompatibleImage) {
            $url = "postgresql://postgres:${password}@${pg}:5432/restored"
            Invoke-Admin $null $CompatibleImage @('migrate-status') -Network $tag -DatabaseUrl $url
            if ($script:adminExit -ne 0) {
                throw "Incompatible backup: $CompatibleImage does not recognise its migrations (the backup is newer than the release, or a migration changed). Deploy a release that knows them first."
            }
            Invoke-Admin $null $CompatibleImage @('migrate') -Network $tag -DatabaseUrl $url
            if ($script:adminExit -ne 0) { throw "Incompatible backup: $CompatibleImage could not migrate the restored schema." }
            Write-Host "  Schema compatible with ${CompatibleImage}: migration checksums match and pending migrations apply."
        }

        # Garage
        $volumes = @("$tag-meta", "$tag-data")
        foreach ($volume in $volumes) { Invoke-Docker volume create --label $label $volume | Out-Null; $created.volumes += $volume }
        $loader = "$tag-loader"
        Invoke-Docker create --name $loader @helperArgs --label $label -v "$($volumes[0]):/meta" -v "$($volumes[1]):/data" `
            $helperImage -c 'set -eu; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        $created.containers += $loader
        Invoke-Docker cp (Join-Path $Directory 'garage-meta.tar') "${loader}:/tmp/meta.tar" 2>$null | Out-Null
        Invoke-Docker cp (Join-Path $Directory 'garage-data.tar') "${loader}:/tmp/data.tar" 2>$null | Out-Null
        Invoke-Docker start --attach $loader | Out-Null
        $garage = "$tag-garage"
        $env:GARAGE_RPC_SECRET = New-HexSecret
        $env:GARAGE_ADMIN_TOKEN = New-HexSecret
        try {
            Invoke-Docker create --name $garage --label $label --network $tag --memory 192m -e GARAGE_RPC_SECRET -e GARAGE_ADMIN_TOKEN -e NO_COLOR=1 `
                -v "$($volumes[0]):/var/lib/garage/meta" -v "$($volumes[1]):/var/lib/garage/data" $garageImage /garage server --single-node | Out-Null
        } finally { Remove-Item Env:GARAGE_RPC_SECRET, Env:GARAGE_ADMIN_TOKEN -ErrorAction SilentlyContinue }
        $created.containers += $garage
        $config = Join-Path $Work "garage-$tag.toml"
        [IO.File]::WriteAllText($config, ((Get-Content -LiteralPath (Join-Path $root 'infra/config/garage/garage.toml') -Raw) -replace "`r`n", "`n"))
        Invoke-Docker cp $config "${garage}:/etc/garage.toml" 2>$null | Out-Null
        Invoke-Docker start $garage | Out-Null
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Seconds 1
            $health = & docker @dockerArgs exec $garage /garage json-api GetClusterHealth 2>$null
            $healthy = $LASTEXITCODE -eq 0 -and (($health | Out-String | ConvertFrom-Json).status -eq 'healthy')
            if (-not $healthy -and [DateTime]::UtcNow -gt $deadline) { throw 'Disposable Garage did not become healthy.' }
        } until ($healthy)
        $restored = Get-GarageInventory (Get-State) $garage
        if (((Get-ObjectLines $Manifest) -join "`n") -cne ($restored -join "`n")) { throw 'Restored Garage objects differ from the manifest.' }
        Write-Host "  Garage restored: $($restored.Count) objects downloaded; keys, sizes and SHA-256 match."
    } finally {
        if ($Keep) { Write-Host "Kept disposable resources labelled $label." }
        else {
            foreach ($name in $created.containers) { & docker @dockerArgs rm --force --volumes $name 2>$null | Out-Null }
            foreach ($name in $created.volumes) { & docker @dockerArgs volume rm $name 2>$null | Out-Null }
            foreach ($name in $created.networks) { & docker @dockerArgs network rm $name 2>$null | Out-Null }
        }
    }
}

# Fault injection for the restore failure paths, honoured by verification
# instances only (VIETSTAR_DEMO_RESTORE_FAULT=after-stop|after-database).
function Test-RestoreFault([string] $At) {
    if ($purpose -eq 'verify' -and $env:VIETSTAR_DEMO_RESTORE_FAULT -ceq $At) { throw "Injected restore fault at $At (verification instance)." }
}

function New-RestoreWork { Join-Path ([IO.Path]::GetTempPath()) "vietstar-demo-restore-$([Guid]::NewGuid().ToString('N'))" }

function Invoke-RestoreVerify {
    Assert-Initialized
    $source = Resolve-UserPath $Path
    $work = New-RestoreWork
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        $directory = Open-Backup $source $work
        $manifest = Assert-BackupFiles $directory
        Assert-DemoBackup $manifest $source
        $null = New-Item -ItemType Directory -Force -Path $work
        $image = if ($Image) { Assert-Image $Image; Get-Image $Image; $Image } else { (Get-Settings)['image'] }
        Write-Host "Verifying $source in disposable resources (compatibility with $image) ..."
        Test-BackupStaged $directory $manifest $work $image
        Write-Host "Restore verified in $(Format-Duration $timer.Elapsed). No instance was modified."
    } finally {
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

# Replaces an instance's database and objects with a backup. Owner decision:
# requires -ConfirmRestore. Before anything stops, the backup is staged in
# disposable resources (integrity, migration checksums, compatibility with
# the deployed release) and a pre-restore backup is taken and verified the
# same way. A failure before the database is replaced restarts the previous
# service once its data is proven unchanged; any later failure leaves the
# application stopped (fail closed) with recovery instructions. Database
# rollbacks are never automatic.
function Invoke-Restore {
    if (-not $ConfirmRestore) { throw "Restoring replaces all data of '$Instance'. Repeat with -ConfirmRestore (the backup is verified and a pre-restore backup is taken first)." }
    Assert-Initialized
    $source = Resolve-UserPath $Path
    $state = Get-State
    $containers = Get-InstanceContainers
    $image = (Get-Settings)['image']
    $work = New-RestoreWork
    $phase = 'checking'
    $preRestore = $null
    $before = $null
    try {
        $directory = Open-Backup $source $work
        $manifest = Assert-BackupFiles $directory
        Assert-DemoBackup $manifest $source
        if ($manifest.instance -cne $prefix) { Write-Warning "The backup comes from $($manifest.instance); restoring into $prefix." }
        $null = New-Item -ItemType Directory -Force -Path $work
        Write-Host "Staging $source in disposable resources ..."
        Test-BackupStaged $directory $manifest $work $image

        $preRestore = Invoke-Backup -Label 'pre-restore'
        Write-Host "Verifying the pre-restore backup $preRestore ..."
        $preWork = New-RestoreWork
        try {
            $preDirectory = Open-Backup $preRestore $preWork
            $preManifest = Assert-BackupFiles $preDirectory
            $null = New-Item -ItemType Directory -Force -Path $preWork
            Test-BackupStaged $preDirectory $preManifest $preWork $null
        } finally { if (Test-Path -LiteralPath $preWork) { Remove-Item -LiteralPath $preWork -Recurse -Force } }

        $postgres = $containers.postgres
        Invoke-Docker cp (Join-Path $directory 'database.dump') "${postgres}:/tmp/vietstar-restore.dump" 2>$null | Out-Null
        $before = @{ database = Get-DatabaseFingerprint $state $postgres; objects = Get-GarageInventory $state $containers.pod }
        $phase = 'stopped'
        foreach ($service in 'caddy', 'worker', 'server') { Invoke-Docker stop $containers[$service] | Out-Null }
        Test-RestoreFault 'after-stop'
        try {
            # One transaction: on any error PostgreSQL keeps the previous data.
            Invoke-Pg $state $postgres @('pg_restore', '--clean', '--if-exists', '--no-owner', '--single-transaction', '--exit-on-error', '/tmp/vietstar-restore.dump')
        } finally { & docker @dockerArgs exec $postgres rm -f /tmp/vietstar-restore.dump 2>$null | Out-Null }
        $phase = 'database'
        Write-Host "Applying migrations with $image ..."
        if (-not (Test-Admin $state $image @('migrate'))) { throw "Migrations failed on the restored database." }
        Test-RestoreFault 'after-database'

        $phase = 'objects'
        $garage = $containers.garage
        Invoke-Docker stop $garage | Out-Null
        $loader = "$prefix-restore-loader"
        Invoke-Docker create --name $loader @helperArgs --label "io.vietstar-one.disposable=$loader" `
            -v "${prefix}-garage-meta:/meta" -v "${prefix}-garage-data:/data" $helperImage `
            -c 'set -eu; find /meta /data -mindepth 1 -delete; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        try {
            Invoke-Docker cp (Join-Path $directory 'garage-meta.tar') "${loader}:/tmp/meta.tar" 2>$null | Out-Null
            Invoke-Docker cp (Join-Path $directory 'garage-data.tar') "${loader}:/tmp/data.tar" 2>$null | Out-Null
            Invoke-Docker start --attach $loader | Out-Null
        } finally { & docker @dockerArgs rm --force $loader 2>$null | Out-Null }
        Invoke-Docker start $garage | Out-Null
        Wait-Healthy @($garage)
        Initialize-Garage $state $garage
        $restored = Get-GarageInventory $state $containers.pod
        if (((Get-ObjectLines $manifest) -join "`n") -cne ($restored -join "`n")) { throw 'Restored objects differ from the manifest.' }

        $phase = 'starting'
        foreach ($service in 'server', 'worker', 'caddy') { Invoke-Docker start $containers[$service] | Out-Null }
        Wait-Healthy @($containers.Values)
        $phase = 'done'
        Write-Host "Restored $source into ${prefix}: migration $($manifest.latestMigration) (migrated with $image), $($restored.Count) objects."
        Invoke-Smoke
    } catch {
        $failure = $_
        if ($phase -eq 'stopped') { Restore-PreviousService $state $containers $before $preRestore }
        elseif ($phase -in 'database', 'objects', 'starting') {
            Write-Warning @"
Restore failed after the database was replaced ($phase). The application stays stopped (fail closed).
  Pre-restore backup (verified): $preRestore
  Inspect:  task demo:logs -- -Instance $Instance -Service postgres
  Recover:  task demo:restore -- -Instance $Instance -Path "$preRestore" -ConfirmRestore
  Or retry this restore once the cause is fixed. Nothing is rolled back automatically.
"@
        }
        throw $failure
    } finally {
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

# After a failure before the database was replaced: restart the previous
# service only when its database and objects are proven unchanged.
function Restore-PreviousService($State, $Containers, $Before, [string] $PreRestore) {
    try {
        $database = Get-DatabaseFingerprint $State $Containers.postgres
        $objects = Get-GarageInventory $State $Containers.pod
        if ($database -cne $Before.database -or ($objects -join "`n") -cne ($Before.objects -join "`n")) { throw 'the data changed' }
        foreach ($service in 'server', 'worker', 'caddy') { Invoke-Docker start $Containers[$service] | Out-Null }
        Wait-Healthy @($Containers.Values)
        Write-Warning "Restore failed before the database was replaced. The data was verified unchanged and the previous service restarted."
    } catch {
        Write-Warning @"
Restore failed and the previous data could not be verified unchanged ($($_.Exception.Message)). The application stays stopped (fail closed).
  Pre-restore backup (verified): $PreRestore
  Recover:  task demo:restore -- -Instance $Instance -Path "$PreRestore" -ConfirmRestore
"@
    }
}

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
    $mailbox = @(Invoke-Docker ps --all --quiet --filter "name=^$prefix-test-mailbox$")
    foreach ($id in $mailbox) { Invoke-Docker rm --force $id | Out-Null }
    if (Test-Path -LiteralPath $privateDir) { Remove-Item -LiteralPath $privateDir -Recurse -Force }
    Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'select', 'default') | Out-Null
    & terraform "-chdir=$demoDir" workspace delete -force $Instance 2>$null | Out-Null
    Write-Host "Verification instance $prefix removed."
}

function Invoke-ImageBuild {
    $revision = (Invoke-Checked git @('-C', $root, 'rev-parse', 'HEAD')).Trim()
    $dirty = [bool] (Invoke-Checked git @('-C', $root, 'status', '--porcelain', '--untracked-files=no'))
    $name = "vietstar-one:local-$($revision.Substring(0, 12))$(if ($dirty) { "-dirty$([DateTime]::UtcNow.ToString('MMddHHmm'))" })"
    $created = (Invoke-Checked git @('-C', $root, 'log', '-1', '--format=%cI', $revision)).Trim()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Invoke-Docker buildx build --load --build-arg "VERSION=$($name.Split(':')[1])" --build-arg "REVISION=$revision$(if ($dirty) { '-dirty' })" `
        --build-arg "CREATED=$created" -t $name $root
    $timer.Stop()
    $size = Invoke-Docker image inspect --format '{{.Size}}' $name
    Write-Host "Built $name ($(Format-Size ([long] $size)) uncompressed) in $(Format-Duration $timer.Elapsed)."
    if ($dirty) { Write-Warning 'The working tree has uncommitted changes; this image is for local verification only.' }
}

# --- Tailscale -------------------------------------------------------------------------

function Get-ServeConfig {
    $raw = & $tailscale serve status --json 2>$null | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'tailscale serve status failed.' }
    if (-not $raw.Trim() -or $raw.Trim() -eq '{}') { return @{} }
    $raw | ConvertFrom-Json -AsHashtable
}

function Get-ServeTarget($Config, [string] $DeviceHost, [int] $Port) {
    $web = $Config['Web']
    if (-not $web) { return $null }
    $site = $web["${DeviceHost}:$Port"]
    if (-not $site -or -not $site['Handlers']) { return $null }
    $site.Handlers['/']['Proxy']
}

function Test-FunnelOn($Config, [string] $DeviceHost, [int] $Port) {
    $funnel = $Config['AllowFunnel']
    [bool] ($funnel -and $funnel["${DeviceHost}:$Port"])
}

function Get-ServePort([string] $PublicUrlValue) {
    $uri = [uri] $PublicUrlValue
    if ($HttpsPort -and $HttpsPort -ne $uri.Port) { throw "-HttpsPort $HttpsPort differs from the instance public URL port $($uri.Port)." }
    $uri.Port
}

function Invoke-TailscaleStatus {
    $status = Get-TailscaleStatus
    $deviceHost = "$($status.Self.DNSName)".TrimEnd('.').ToLowerInvariant()
    Write-Host "Tailscale $($status.Version.Split('-')[0]): $($status.BackendState); this device: $deviceHost"
    Write-Host "  HTTPS certificates: $([bool] ($status.Self['CapMap'] -and $status.Self.CapMap.ContainsKey('https')))"
    Write-Host "  Peers online: $(@($status.Peer.Values | ForEach-Object { $_ } | Where-Object { $_.Online }).Count) of $(@($status.Peer.Values | ForEach-Object { $_ }).Count) (names omitted)"
    $config = Get-ServeConfig
    $web = $config['Web'] ?? @{}
    if (-not $web.Count) { Write-Host '  Serve: no mappings.' }
    foreach ($site in $web.Keys) {
        $proxy = $web[$site].Handlers['/']['Proxy']
        $public = [bool] ($config['AllowFunnel'] -and $config.AllowFunnel[$site])
        Write-Host "  Serve https://$site -> $proxy $(if ($public) { '[FUNNEL: PUBLIC INTERNET]' } else { '[tailnet only]' })"
    }
}

function Invoke-TailscaleServe {
    Assert-Initialized
    $settings = Get-Settings
    $deviceHost = Get-DeviceHost
    $uri = [uri] $settings.public_url
    if ($uri.Host -cne $deviceHost) { throw "The instance public URL host $($uri.Host) is not this device ($deviceHost). Run init with -PublicUrl." }
    $port = Get-ServePort $settings.public_url
    if ($port -notin 443, 8443, 10000) { Write-Warning "Port $port works for tailnet Serve but could never be used with Funnel (443, 8443, 10000)." }
    $target = "http://127.0.0.1:$($settings.http_port)"
    $config = Get-ServeConfig
    $current = Get-ServeTarget $config $deviceHost $port
    if ($current -and $current -cne $target) { throw "HTTPS port $port already serves $current. Remove that mapping deliberately first." }
    if (Test-FunnelOn $config $deviceHost $port) { throw "Funnel is enabled on port $port. Turn it off with task demo:tailscale:funnel -- -Off." }
    if ($current -ceq $target) { Write-Host "Already serving https://${deviceHost}$(if ($port -ne 443) { ":$port" }) -> $target (tailnet only)."; return }
    # --bg persists across reboots and client restarts.
    & $tailscale serve --bg --yes "--https=$port" $target | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'tailscale serve failed.' }
    $after = Get-ServeConfig
    if ((Get-ServeTarget $after $deviceHost $port) -cne $target -or (Test-FunnelOn $after $deviceHost $port)) { throw 'Serve did not record the expected private mapping.' }
    Write-Host "Serving $($settings.public_url) -> $target to this tailnet only."
}

function Invoke-TailscaleStop {
    Assert-Initialized
    $settings = Get-Settings
    $deviceHost = Get-DeviceHost
    $port = Get-ServePort $settings.public_url
    $target = "http://127.0.0.1:$($settings.http_port)"
    $current = Get-ServeTarget (Get-ServeConfig) $deviceHost $port
    if (-not $current) { Write-Host "No Serve mapping on port $port."; return }
    if ($current -cne $target) { throw "Port $port serves $current, not this instance; leaving it unchanged." }
    & $tailscale serve "--https=$port" off | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'tailscale serve off failed.' }
    Write-Host "Removed the Serve mapping on port $port; other mappings are unchanged."
}

function Invoke-TailscaleFunnel {
    Assert-Initialized
    $settings = Get-Settings
    $deviceHost = Get-DeviceHost
    $port = Get-ServePort $settings.public_url
    $target = "http://127.0.0.1:$($settings.http_port)"
    if ($Off) {
        if (-not (Test-FunnelOn (Get-ServeConfig) $deviceHost $port)) { Write-Host "Funnel is not enabled on port $port."; return }
        & $tailscale funnel "--https=$port" off | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'tailscale funnel off failed.' }
        Write-Host "Funnel disabled on port $port. Restore private access with task demo:tailscale:serve."
        return
    }
    if (-not $ConfirmPublicExposure) {
        throw @"
Funnel publishes $($settings.public_url) to the whole internet. It is prepared but not enabled.
Before enabling it: the owner approves public exposure; the tailnet policy grants the funnel attribute;
noindex is reviewed; real SMTP is configured; the free Personal plan is for non-commercial use only.
Then run: task demo:tailscale:funnel -- -ConfirmPublicExposure
"@
    }
    if ($port -notin 443, 8443, 10000) { throw "Funnel supports only ports 443, 8443 and 10000 (instance uses $port)." }
    & $tailscale funnel --bg --yes "--https=$port" $target | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'tailscale funnel failed (the tailnet policy may not grant the funnel attribute).' }
    Write-Warning "PUBLIC: $($settings.public_url) is reachable from the internet. Disable with task demo:tailscale:funnel -- -Off."
}

function Invoke-TailscaleDoctor {
    Assert-Initialized
    $settings = Get-Settings
    function Report([string] $Name, [bool] $Ok, [string] $Detail = '') {
        Write-Host ('  [{0}] {1}{2}' -f ($Ok ? 'ok' : 'FAIL'), $Name, ($Detail ? " ($Detail)" : ''))
        if (-not $Ok) { $script:doctorFailures++ }
    }
    $script:doctorFailures = 0
    $status = Get-TailscaleStatus
    $prefs = & $tailscale debug prefs 2>$null | Out-String | ConvertFrom-Json -AsHashtable
    $deviceHost = "$($status.Self.DNSName)".TrimEnd('.').ToLowerInvariant()
    Write-Host "Tailscale checks for '$Instance' ($($settings.public_url)):"
    Report 'Client running' ($status.BackendState -eq 'Running') $status.BackendState
    Report 'MagicDNS name matches the public URL' (([uri] $settings.public_url).Host -ceq $deviceHost)
    Report 'HTTPS certificates enabled for the tailnet' ([bool] ($status.Self['CapMap'] -and $status.Self.CapMap.ContainsKey('https')))
    Report 'Not an exit node' (-not $prefs['AdvertiseRoutes'] -or -not (@($prefs.AdvertiseRoutes) | Where-Object { $_ -in '0.0.0.0/0', '::/0' }))
    Report 'Tailscale SSH not enabled by this wrapper' (-not $prefs['RunSSH'])
    $config = Get-ServeConfig
    $port = ([uri] $settings.public_url).Port
    $target = Get-ServeTarget $config $deviceHost $port
    Report 'Serve maps the public URL to this instance' ($target -ceq "http://127.0.0.1:$($settings.http_port)") ($target ?? 'no mapping')
    Report 'Funnel disabled (tailnet only)' (-not (Test-FunnelOn $config $deviceHost $port))
    if ($prefs['ForceDaemon']) { Write-Host '  [ok] Unattended mode: Serve keeps running while signed out' }
    else { Write-Host '  [note] Unattended mode is off: the tailnet URL is unreachable until the owner signs in to Windows (owner decision, see docs/deployment/windows-host.md)' }
    try {
        $response = Invoke-WebRequest -Uri "$($settings.public_url)/api/readyz" -TimeoutSec 15 -SkipHttpErrorCheck
        Report 'HTTPS through Tailscale from this device' ($response.StatusCode -eq 200) "HTTP $($response.StatusCode), certificate valid"
        $page = Invoke-WebRequest -Uri "$($settings.public_url)/" -TimeoutSec 15 -SkipHttpErrorCheck
        Report 'Website through Tailscale' ($page.StatusCode -eq 200)
    } catch {
        Report 'HTTPS through Tailscale from this device' $false $_.Exception.Message
    }
    Write-Host 'Only this device was tested. Check a second tailnet device with docs/deployment/tailscale.md (checklist).'
    if ($script:doctorFailures) { throw "$($script:doctorFailures) check(s) failed." }
}

# --- Dispatch ---------------------------------------------------------------------------

# Actions that change the instance hold an exclusive per-instance lock for
# their whole run, so a deploy, backup, restore or stop cannot interleave
# with another one (audit defect D12). Read-only actions do not take it. The
# operating system releases the lock when the process ends, also on a crash.
$exclusive = @('init', 'up', 'stop', 'start', 'restart', 'bootstrap-admin', 'deploy', 'rollback', 'backup',
    'restore', 'restore-verify', 'smoke', 'remove-instance', 'tailscale-serve', 'tailscale-stop', 'tailscale-funnel')
$operationLock = $null
if ($Action -in $exclusive) {
    if ($Action -eq 'init') { New-PrivateDirectory $stateBase }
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
    (Test-Path -LiteralPath (Join-Path $stateBase 'default'))) {
    Connect-StateBackend
}
switch ($Action) {
    'init' { Invoke-Init }
    'validate' { Invoke-Checked terraform @("-chdir=$demoDir", 'validate') }
    'plan' { Assert-Initialized; Invoke-Plan -ImageOverride (Get-Settings)['image'] }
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
    'bootstrap-admin' { Invoke-BootstrapAdmin }
    'migrate-status' { Invoke-MigrateStatus }
    'deploy' { Invoke-Deploy }
    'rollback' { Invoke-Rollback }
    'history' { Invoke-History }
    'backup' { $null = Invoke-Backup -Label 'manual' }
    'restore' { Invoke-Restore }
    'restore-verify' { Invoke-RestoreVerify }
    'smoke' { Invoke-Smoke }
    'remove-instance' { Invoke-RemoveInstance }
    'image-build' { Invoke-ImageBuild }
    'tailscale-status' { Invoke-TailscaleStatus }
    'tailscale-serve' { Invoke-TailscaleServe }
    'tailscale-stop' { Invoke-TailscaleStop }
    'tailscale-doctor' { Invoke-TailscaleDoctor }
    'tailscale-funnel' { Invoke-TailscaleFunnel }
}
