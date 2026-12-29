#Requires -Version 7.4
# Operates the self-hosted DEMO deployment (infra/terraform/environments/demo):
# a production-configured Vietstar One on this machine, separate from the
# local development stack in every resource. See vietstar-docs:demo-runbook.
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
        'network-migrate', 'cleanup', 'tailscale-status', 'tailscale-serve', 'tailscale-stop', 'tailscale-doctor', 'tailscale-funnel')]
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
    # init: loopback port of the edge's preview origin (blue-green); default -HttpPort + 100.
    [ValidateRange(0, 65535)] [int] $PreviewPort,
    # init: owner/repository where a failed deploy or rollback opens an issue (opt-in, needs gh).
    [ValidatePattern('^([A-Za-z0-9-]+/[A-Za-z0-9._-]+)?$')] [string] $NotifyGitHubRepo,
    # Tailscale Serve/Funnel HTTPS port: 443 for the real demo, 8443 for verification.
    [ValidateRange(0, 65535)] [int] $HttpsPort,
    [string] $Path,
    # server and web are the live slot's; server-blue, web-green etc. name a slot.
    [ValidateSet('', 'postgres', 'pod', 'garage', 'keycloak', 'server', 'worker', 'web', 'caddy', 'test-mailbox',
        'server-blue', 'server-green', 'web-blue', 'web-green')]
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
    # network-migrate: replace the network and every container (an outage); -Off goes back to a network without the range.
    [switch] $ConfirmNetworkReplacement,
    [switch] $ConfirmRemove, [switch] $ConfirmEngineReplaced,
    [switch] $ConfirmPublicExposure,
    # Blue-green (vietstar-docs:blue-green). deploy and rollback: how long the
    # new live slot is watched before it counts as healthy, and how long the previous
    # slot stays ready for an instant rollback (task demo:cleanup removes it afterwards).
    [ValidateRange(0, 3600)] [int] $ObserveSeconds = -1,
    [ValidateRange(0, 10080)] [int] $RetainMinutes = -1,
    # deploy: run a pending contraction (it breaks the previous release; rollback past it is refused).
    [switch] $ConfirmContract,
    # deploy: also replace Keycloak with the release's image (sign-in pauses while it starts).
    [switch] $UpdateKeycloak,
    # up: convert an instance from before blue-green (Garage and Caddy are recreated once).
    [switch] $ConfirmSlotConversion,
    # cleanup: remove the previous slot before its retention ends. rollback: return to a standby that is not a verified release,
    # or redeploy from the history a release whose last attempt failed.
    # up: apply the saved slot state although the routing names another slot (no Caddy, or a slot the state does not hold), or
    # replace the live slot in place with the release -Image names.
    [switch] $Force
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
. (Join-Path $PSScriptRoot 'lib/backup-metrics.ps1')
. (Join-Path $PSScriptRoot 'lib/secret-schema.ps1')
. (Join-Path $PSScriptRoot 'lib/tailscale.ps1')
. (Join-Path $PSScriptRoot 'lib/container-runtime.ps1')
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
$garageImage = $pinnedImages.garage
$dockerArgs = @()
$dockerHost = $null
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

# Private from its first byte, then renamed over the file: a reader sees the old or the new content, never a part.
function Write-PrivateJson([string] $File, $Value) {
    $temp = "$File.$([Guid]::NewGuid().ToString('N')).tmp"
    New-PrivateFile $temp (($Value | ConvertTo-Json -Depth 10) + "`n")
    try { Move-Item -LiteralPath $temp -Destination $File -Force } catch { Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue; throw }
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

# --- Container runtime, Terraform and Tailscale context -----------------------------------------

# Select-ContainerRuntime (demo/runtime.ps1) chooses the engine and its endpoint.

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
# and -Slots (slot -> release and images) the running slots, for this plan
# only; the settings and slot state change once it has been applied. The
# edge's routing files are written first: Caddy reads them on every request.
function Get-TerraformVarArgs($Images, $Slots) {
    Sync-SecretFiles
    $edge = Initialize-EdgeRouting
    $varArgs = @("-var-file=$settingsFile", "-var-file=$secretDirectoriesFile",
        '-var=docker_context=', "-var=docker_host=$dockerHost", "-var=live_directory=$edge", "-var=preview_port=$(Get-PreviewPort)") + (Get-RuntimeVarArgs)
    $release = Get-SlotVariables $Images $Slots
    if ($release) {
        Write-PrivateJson $releaseFile $release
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
        containers = @{ value = (Get-ContainerNames) }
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

# Whether the instance's pod exists, by the engine's own answer: an engine that does not answer stops the action
# (Get-ContainerState, demo/switch.ps1) and is never read as an instance that was not provisioned yet.
function Test-Provisioned { try { (Get-ContainerState "$prefix-app") -cne 'absent' } catch { throw "$_ Nothing was changed. Repeat once the engine answers; task doctor checks it." } }

function Read-Outputs {
    $output = Invoke-Terraform output -json | Out-String | ConvertFrom-Json -AsHashtable
    if (-not $output -or -not $output.Contains('containers')) { throw "Instance '$Instance' is not provisioned. Run task demo:up." }
    $output
}

function Get-DefaultHttpsPort { if ($Instance -eq 'default') { 443 } else { 8443 } }

# --- Plan safety ---------------------------------------------------------------------

# Names every Docker object a plan creates must carry: the instance prefix.
# -Allowed (address patterns) confines a blue-green step to its own resources:
# anything else in the plan is drift, and the step stops before applying.
# -ReplaceNetwork is demo:network-migrate's alone (demo/network-migration.ps1).
function Assert-PlanSafety($Plan, [string[]] $Allowed = @(), [switch] $ReplaceNetwork) {
    $changes = @($Plan['resource_changes'] | Where-Object { $_ -and (($_.change.actions -join ',') -notin @('no-op', 'read')) })
    if (-not $changes.Count) { Write-Host "Plan summary: no changes. Instance '$Instance' matches the configuration."; return }
    $outside = @($changes | Where-Object { $address = $_.address; $Allowed.Count -and -not ($Allowed | Where-Object { $address -match $_ }) })
    if ($outside.Count) {
        throw "This step may change only its own slot, but the plan also changes $(($outside | ForEach-Object { $_.address }) -join ', '). Nothing was applied; shared containers change with one full apply (vietstar-docs:blue-green, 'Changes to shared containers')."
    }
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
        if ('delete' -in $actions -and ($change.type -eq 'docker_volume' -or ($change.type -eq 'docker_network' -and -not $ReplaceNetwork))) {
            throw "The plan would $kind $($change.address). Volumes and the network are never removed by this wrapper; only task demo:network-migrate replaces a network, to give it a dynamic range."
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
    $id = & $containerExecutable @dockerArgs container inspect --format '{{.Id}}' "$prefix-app" 2>$null
    if ($LASTEXITCODE -eq 0) { $id } else { $null }
}

function Invoke-Plan([switch] $Apply, $ImageOverride, [string[]] $Targets = @(), $Slots, [string[]] $Allowed = @()) {
    $podBefore = Get-PodId
    $file = Join-Path $privateDir "plan-$([Guid]::NewGuid().ToString('N')).tfplan"
    try {
        $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$file") + (Get-TerraformVarArgs $ImageOverride $Slots)
        foreach ($target in $Targets) { $options += "-target=$target" }
        $plan = New-Plan $file $options
        Assert-PlanSafety $plan $Allowed
        Assert-PostgresMajorPlan $plan -Allow:$script:allowPostgresMajorChange
        if ($Apply) {
            Invoke-Terraform apply -input=false -lock-timeout=30s -compact-warnings $file
            # A new pod means a new network namespace behind the same name and
            # address; Caddy's pooled upstream connections must not outlive it.
            $podAfter = Get-PodId
            if ($podBefore -and $podAfter -and $podBefore -ne $podAfter) {
                $caddy = "$prefix-caddy"
                & $containerExecutable @dockerArgs container inspect $caddy 2>$null | Out-Null
                if ($LASTEXITCODE -eq 0) { Invoke-Docker restart $caddy | Out-Null; Write-Host 'Pod replaced: restarted Caddy to drop pooled connections.' }
            }
        }
    } finally {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}

# --- Containers -----------------------------------------------------------------------

function Get-InstanceContainers([string[]] $Without) {
    $names = Get-ContainerNames
    $result = [ordered] @{}
    foreach ($service in @(Get-ServiceOrder | Where-Object { $_ -cnotin $Without })) {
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
# disposable staging database instead (no Keycloak there). -Capture keeps the
# output in $script:adminOutput instead of showing it.
function Invoke-Admin($State, [string] $Reference, [string[]] $Arguments, $InputText, [string] $Network, [string] $DatabaseUrl, [switch] $Capture) {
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
        if ($Capture) {
            $result = Invoke-NativeCapture $containerExecutable ($dockerArgs + $runArgs + @($Reference, '/app/vietstar-admin') + $Arguments)
            # Parsed output stays apart from diagnostics, which are still shown.
            $script:adminOutput, $script:adminErrors = $result.Output, $result.Errors
            foreach ($line in $result.Errors) { [Console]::Error.WriteLine($line) }
        } elseif ($null -ne $InputText) {
            $InputText | & $containerExecutable @dockerArgs @runArgs $Reference /app/vietstar-admin @Arguments 2>&1 | Out-Host
        } else {
            & $containerExecutable @dockerArgs @runArgs $Reference /app/vietstar-admin @Arguments 2>&1 | Out-Host
        }
        $script:adminExit = if ($Capture) { $result.ExitCode } else { $LASTEXITCODE }
    } finally { Clear-DatabaseUrl }
}

function Test-Admin($State, [string] $Reference, [string[]] $Arguments) {
    Invoke-Admin $State $Reference $Arguments
    $script:adminExit -eq 0
}

function Initialize-Garage($State, [string] $Container) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $State.credentials.value.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $State.credentials.value.garage_secret_key
    try { & "$PSScriptRoot/garage.ps1" -Action init -Container $Container -Environment demo -Runtime $runtime }
    finally { Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue }
}

function Add-DemoHistory([string] $Reference, [string] $Kind, [string] $Backup, [hashtable] $Extra = @{}) {
    $id = Invoke-Docker image inspect --format '{{.Id}}' $Reference
    $revision = Invoke-Docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' $Reference
    $entry = [ordered] @{ at = [DateTime]::UtcNow.ToString('o'); action = $Kind; image = $Reference; imageId = $id; revision = $revision; backup = $Backup }
    foreach ($key in $Extra.Keys) { $entry[$key] = $Extra[$key] }
    if (-not (Test-Path -LiteralPath $historyFile)) { [IO.File]::WriteAllText($historyFile, ''); Protect-PrivateFile $historyFile }
    # On a line of its own, also after a write that was cut before its line end.
    Add-Content -LiteralPath $historyFile -Value "$(if ("$(Get-Content -LiteralPath $historyFile -Raw)" -match '[^\n]\z') { "`n" })$($entry | ConvertTo-Json -Compress)" -Encoding utf8NoBOM
}

# Emits the entries one by one (oldest first); wrap calls in @() for an array. A line that is not an entry (a
# write that was cut) is skipped and said once: the history decides rollback targets, so it must stay readable.
function Get-DemoHistory {
    if (-not (Test-Path -LiteralPath $historyFile)) { return }
    foreach ($line in Get-Content -LiteralPath $historyFile | Where-Object { $_.Trim() }) {
        try { $line | ConvertFrom-Json -AsHashtable }
        catch { if (-not (Get-Variable -Name historyWarned -Scope Script -ErrorAction Ignore)) { $script:historyWarned = $true; Write-Warning "A line of $historyFile is not an entry (a write that was cut) and is skipped." } }
    }
}

# --- Actions: lifecycle --------------------------------------------------------------

function Invoke-Init {
    New-PrivateDirectory $stateBase -AllowExisting
    Assert-PrivateDirectory $stateBase
    New-PrivateDirectory $privateDir -AllowExisting
    Assert-PrivateDirectory $privateDir
    # Before the workspace and settings that mark the instance initialized: an
    # interrupted init must keep its runtime, never fall back to Docker.
    Save-DemoRuntime

    Connect-StateBackend -Force
    $workspaces = @(Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'list') | ForEach-Object { $_.Trim(' ', '*') })
    if ($Instance -notin $workspaces) { Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'new', '-lock-timeout=30s', $Instance) | Out-Null }
    Invoke-Checked terraform @("-chdir=$demoDir", 'workspace', 'select', 'default') | Out-Null

    if (-not (Test-Path -LiteralPath $secretsFile)) {
        $existing = @(Invoke-Docker volume ls --quiet --filter "label=io.vietstar-one.instance=$prefix")
        if ($existing.Count) { throw "Volumes of $prefix exist but its secrets file is missing. Recover $secretsFile from protected storage." }
        $secrets = New-HexSecretSet 'postgres_password', 'garage_rpc_secret', 'garage_admin_token'
        $secrets['garage_access_key'] = "GK$(New-HexSecret 16)"
        $secrets['garage_secret_key'] = New-HexSecret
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

    # A new instance reserves a range for dynamic addresses; an existing one keeps its network (demo/network.ps1).
    $settings = if (Test-Path -LiteralPath $settingsFile) { Get-Settings } else { [ordered] @{ dynamic_range = Get-InitialDynamicRange } }
    $settings['name_prefix'] = $prefix
    $settings['instance_purpose'] = $purpose
    if ($Subnet) { $settings['subnet'] = $Subnet }
    if (-not $settings['subnet']) { $settings['subnet'] = if ($Instance -eq 'default') { '172.31.250.0/24' } else { '172.31.251.0/24' } }
    if ($HttpPort) { $settings['http_port'] = $HttpPort }
    if (-not $settings['http_port']) { $settings['http_port'] = if ($Instance -eq 'default') { 18090 } else { 18091 } }
    if ($PreviewPort) { $settings['preview_port'] = $PreviewPort }
    if ($NotifyGitHubRepo) { $settings['notify_github_repo'] = $NotifyGitHubRepo }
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
    Write-Host "Instance '$Instance' ($prefix): $($settings.public_url) -> http://127.0.0.1:$($settings.http_port), subnet $(Get-NetworkSummary $settings)."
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

function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup, [hashtable] $Extra = @{}) {
    Add-DemoHistory $Images.backend $Kind $Backup (@{ release = $Release; images = $Images } + $Extra)
}

# A new instance (or one without a running stack): storage first, so the
# schema exists before the server starts, then everything else in slot blue.
# An instance from before blue-green is converted with one full apply instead
# (the pod changes its alias, so Garage and Caddy are recreated): a short
# interruption, the owner's decision for the real demo.
function Invoke-Up([string] $Release) {
    Assert-Initialized
    $settings = Get-Settings
    $asked, $Release = $Release, (Get-UpRelease $Release $settings['release'])
    if (-not $Release) { throw 'Pass the release with -Image <repo>:sha-<commit>.' }
    # Before anything else asks the engine or writes: an engine that does not answer is said as that.
    Assert-UpRouting $asked
    $images = Get-Image $Release
    $converting = (Test-Provisioned) -and -not (Get-SlotState)
    if ($converting -and $Instance -eq 'default' -and -not $ConfirmSlotConversion) {
        throw 'This DEMO predates blue-green slots. Converting it recreates Garage and Caddy once (a short interruption): repeat with -ConfirmSlotConversion (owner decision).'
    }
    $slot = (Get-SlotState)?.active ?? 'blue'
    $slots = [ordered] @{ $slot = [ordered] @{ release = $Release; images = $images } }
    Save-SlotState (New-UpState $slot $Release $images)
    if (-not $converting) {
        Write-Host 'Provisioning network, PostgreSQL and Garage ...'
        Invoke-Plan -Apply -ImageOverride $images -Slots $slots -Targets @('module.network', 'module.postgres', 'module.garage')
    }
    $state = Get-State
    Wait-Healthy @($state.containers.value.postgres, $state.containers.value.garage)
    Initialize-Garage $state $state.containers.value.garage
    Write-Host "Applying migrations with $($images.backend) ..."
    if (-not (Test-Admin $state $images.backend @('migrate'))) { throw 'Migrations failed; the application was not started.' }
    Write-Host 'Applying the full configuration ...'
    Invoke-Plan -Apply -ImageOverride (Get-ServiceImages $images) -Slots $slots
    Save-Release $Release (Get-ServiceImages $images)
    Set-EdgeRouting $slot $slot
    $containers = Get-InstanceContainers
    Wait-Healthy @($containers.Values) 300
    Initialize-Garage $state $containers.garage
    Invoke-Smoke
}

function Invoke-Status {
    Assert-Initialized
    $settings = Get-Settings
    Write-Host "Instance '$Instance' ($prefix, purpose $purpose)"
    Write-Host "  Public URL : $($settings.public_url)"
    Write-Host "  Origin     : http://127.0.0.1:$($settings.http_port)"
    Write-Host "  Network    : $(Get-NetworkSummary $settings)"
    Write-Host "  Release    : $($settings['release'] ?? $settings['image'])"
    Show-SlotState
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
    $redact = Get-LogRedactor
    foreach ($name in @(Get-LogTargets $Service)) {
        Write-Host "==> $name"
        & $containerExecutable @dockerArgs logs --tail $Tail --timestamps $name 2>&1 | ForEach-Object { & $redact "$_" }
    }
}

function Invoke-Stop {
    $containers = Get-InstanceContainers (Get-GoneStandby)
    $null = Invoke-ExtraContainers stop @($containers.Values)
    foreach ($service in @(Get-StopOrder @($containers.Keys))) {
        Invoke-Docker stop $containers[$service] | Out-Null
        Write-Host "Stopped $($containers[$service])."
    }
}

function Invoke-Start {
    $state = Get-State
    $containers = Get-InstanceContainers (Get-GoneStandby)
    foreach ($service in @($containers.Keys)) {
        Invoke-Docker start $containers[$service] | Out-Null
        if ($service -eq 'garage') { Wait-Healthy @($containers.postgres, $containers.garage) }
    }
    Wait-Healthy (@($containers.Values) + @(Invoke-ExtraContainers start @($containers.Values))) 300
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

# --- History display and smoke test: demo/history.ps1, demo/smoke.ps1 -------------------

. (Join-Path $PSScriptRoot 'demo/history.ps1')
. (Join-Path $PSScriptRoot 'demo/smoke.ps1')

# --- Blue-green slots, deploy and rollback: demo/slots.ps1, demo/report.ps1 ------------

foreach ($part in 'slots', 'switch', 'recovery', 'report') { . (Join-Path $PSScriptRoot "demo/$part.ps1") }

# --- Backup and restore: demo/backup.ps1 ----------------------------------------------

. (Join-Path $PSScriptRoot 'demo/backup.ps1')

# --- Runtime, effective hardening and instance removal: demo/runtime.ps1, demo/hardening.ps1

. (Join-Path $PSScriptRoot 'demo/runtime.ps1')
. (Join-Path $PSScriptRoot 'demo/hardening.ps1')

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
        # Podman builds natively, with the per-image ignore file BuildKit reads beside the Dockerfile.
        $builder = if ($runtime.Name -eq 'podman') { @('build', '--layers', '--ignorefile', (Join-Path $root "docker/$name.Dockerfile.dockerignore")) } else { @('buildx', 'build', '--load') }
        Invoke-Docker @builder -f (Join-Path $root "docker/$name.Dockerfile") --build-arg "VERSION=0.1.0-$tag" `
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

# --- Moving an instance onto a network with a dynamic range: demo/network-migration.ps1 --

. (Join-Path $PSScriptRoot 'demo/network-migration.ps1')

# --- Dispatch ---------------------------------------------------------------------------

# Actions that change the instance hold an exclusive per-instance lock for
# their whole run, so a deploy, backup, restore or stop cannot interleave
# with another one (audit defect D12). Read-only actions do not take it. The
# operating system releases the lock when the process ends, also on a crash.
$exclusive = @('init', 'up', 'stop', 'start', 'restart', 'bootstrap-admin', 'recover-admin', 'deploy', 'rollback', 'cleanup', 'backup',
    'restore', 'restore-verify', 'smoke', 'remove-instance', 'postgres-upgrade', 'postgres-rollback', 'network-migrate', 'tailscale-serve', 'tailscale-stop', 'tailscale-funnel')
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

if ($Action -notin @('tailscale-status')) { Select-ContainerRuntime (Get-ActionImpact $Action) }
if ($Action -notin @('init', 'validate', 'image-build') -and -not $Action.StartsWith('tailscale-') -and
    (Test-Path -LiteralPath $privateDir)) {
    Connect-StateBackend; Assert-ActionEngine $Action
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
    'cleanup' { Invoke-SlotCleanup }
    'history' { Show-DemoHistory }
    'backup' { $null = Invoke-Backup -Label 'manual' }
    'restore' { Invoke-Restore }
    'restore-verify' { Invoke-RestoreVerify }
    'smoke' { Invoke-Smoke }
    'remove-instance' { Invoke-RemoveInstance }
    'postgres-upgrade' { Invoke-PostgresUpgrade }
    'postgres-rollback' { Invoke-PostgresRollback }
    'network-migrate' { Invoke-NetworkMigration }
    'image-build' { Invoke-ImageBuild }
    'tailscale-status' { Invoke-TailscaleStatus }
    'tailscale-serve' { Invoke-TailscaleServe }
    'tailscale-stop' { Invoke-TailscaleStop }
    'tailscale-doctor' { Invoke-TailscaleDoctor }
    'tailscale-funnel' { Invoke-TailscaleFunnel }
}
