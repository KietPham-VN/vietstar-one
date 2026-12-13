#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('init', 'fmt', 'validate', 'plan', 'apply', 'replace', 'status', 'outputs', 'logs',
        'up', 'stop', 'restart', 'destroy', 'smoke', 'migrate', 'migrate-info', 'backup', 'restore',
        'restore-verify', 'garage-backup', 'garage-restore-verify')]
    [string] $Action,
    [string] $Path,
    # Terraform address of the single container to replace (replace action).
    [string] $Replace,
    # Loopback port for the disposable Garage used by garage-restore-verify.
    [ValidateRange(1024, 65535)]
    [int] $Port = 13910,
    # Keep the disposable database or Garage resources for inspection.
    [switch] $Keep,
    [switch] $ConfirmDestroy,
    [switch] $ConfirmRestore,
    [switch] $ConfirmReplace
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
# The operator scripts' directory. Files dot-sourced from demo/ and local/ use
# it: inside them $PSScriptRoot names their own folder.
$scriptsDir = $PSScriptRoot
$infra = Join-Path $root 'infra/terraform'
$local = Join-Path $infra 'environments/local'
$migrations = Join-Path $root 'crates/database/migrations'
. (Join-Path $PSScriptRoot 'lib/common.ps1')
. (Join-Path $PSScriptRoot 'lib/private-files.ps1')
. (Join-Path $PSScriptRoot 'lib/secret-schema.ps1')
. (Join-Path $PSScriptRoot 'lib/local-credentials.ps1')
$dockerArgs = @()
$endpoint = $null
$instance = 'vietstar-one-local'
# Databases that verification and disposable restores must never touch.
$protectedDatabases = @('vietstar_one', 'vietstar_e2e', 'postgres', 'template0', 'template1')
# Containers the replace action may recreate: their data lives in separate volumes.
$replaceableContainers = '^module\.(garage|caddy|mailpit|postgres)\.docker_container\.[a-z_]+$'
$garageImage = $pinnedImages.garage
# Cached by the postgres module; provides tar and a shell for volume copies. The
# tmpfs mount replaces the image's declared data volume, so helpers never leave
# anonymous volumes behind.
$helperImage = $pinnedImages.postgres
$helperArgs = @('--network', 'none', '--mount', 'type=tmpfs,destination=/var/lib/postgresql/data', '--entrypoint', 'sh')

function Invoke-Terraform {
    Invoke-Checked terraform (@("-chdir=$local") + $args)
}

function Read-Outputs {
    $output = Invoke-Terraform output -json | Out-String | ConvertFrom-Json -AsHashtable
    if (-not $output -or -not $output.Contains('containers')) {
        throw 'No provisioned Vietstar One stack in the selected Terraform state. Run task infra:up.'
    }
    # Credentials come from secrets.json, never from Terraform.
    $output['credentials'] = @{ value = Get-LocalCredentials $output.postgres.value }
    return $output
}

function Select-DockerEndpoint {
    $settingsFile = Join-Path $local 'local.auto.tfvars.json'
    $settings = @{}
    if (Test-Path -LiteralPath $settingsFile) {
        $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json -AsHashtable
    }
    $script:instance = $settings['name_prefix'] ?? $env:TF_VAR_name_prefix ?? $instance
    $context = $settings['docker_context'] ?? $env:TF_VAR_docker_context
    $dockerHost = $settings['docker_host'] ?? $env:TF_VAR_docker_host
    if ($context -and $dockerHost) {
        throw 'Choose a Docker context or host.'
    }
    if (-not $context -and -not $dockerHost) {
        $context = $env:DOCKER_CONTEXT
        if (-not $context) { $dockerHost = $env:DOCKER_HOST }
        if (-not $context -and -not $dockerHost) {
            $context = Invoke-Checked docker @('context', 'show')
        }
    }
    if ($context) {
        $dockerHost = Invoke-Checked docker @('context', 'inspect', $context, '--format', '{{.Endpoints.docker.Host}}')
    }
    if ($dockerHost -notmatch '^(npipe|unix)://') {
        throw 'Select a Docker context backed by a local named pipe or Unix socket.'
    }
    Remove-Item Env:DOCKER_CONTEXT -ErrorAction SilentlyContinue
    $env:DOCKER_HOST = $dockerHost
    $script:endpoint = $dockerHost
    $script:dockerArgs = @('--host', $dockerHost)
    $engine = Invoke-Docker version --format '{{.Server.Os}} {{.Server.Version}}'
    if ($engine -notmatch '^linux (\d+)\.') {
        throw 'Select a Linux Docker Engine before running infrastructure tasks.'
    }
    if ([int] $Matches[1] -lt 28) {
        throw 'Use Docker Engine 28 or newer for loopback-only port publishing.'
    }
}

function Initialize-Secrets {
    Move-LegacyLocalSecrets
    $file = $localSecretsFile
    if (Test-Path -LiteralPath $file) { return }

    $existingStorage = @(Invoke-Docker volume ls --filter "label=io.vietstar-one.instance=$instance" --quiet)
    $existingState = @(Get-ChildItem -Path $local -Filter 'terraform.tfstate*' -File |
        Where-Object Length -GT 0)
    if ($existingState.Count -or $existingStorage.Count) {
        throw 'The local secrets file is missing. Recover it from protected storage before managing existing data.'
    }

    $secret = @{
        postgres_password = New-HexSecret
        garage_rpc_secret = New-HexSecret
        garage_admin_token = New-HexSecret
        garage_access_key = "GK$(New-HexSecret 16)"
        garage_secret_key = New-HexSecret
    } | ConvertTo-Json
    New-PrivateFile $file ($secret + "`n")
    Write-Host 'Created local credentials in secrets.json (owner-only).'
}

# Terraform writes state and plans with the directory's inherited ACL (or the
# umask), and earlier releases created the secrets file the same way on
# Windows (audit defect D11). Files holding credentials are made owner-only
# before every operation and after Terraform writes them.
function Protect-LocalSecrets {
    $files = @(Get-ChildItem -LiteralPath $local -File | Where-Object {
            $_.Name -in @('secrets.json', 'secrets.auto.tfvars.json', 'terraform.tfstate', 'terraform.tfstate.backup') -or
            $_.Name -like 'terraform.tfstate.*.backup' -or $_.Extension -eq '.tfplan'
        })
    foreach ($file in $files) {
        if (-not (Test-PrivateFile $file.FullName)) { Protect-PrivateFile $file.FullName }
    }
}

# --- Owner-only backup files -------------------------------------------------

# Get-CurrentUserSid, New-PrivateDirectory, New-PrivateFile, Protect-PrivateFile,
# Get-PermissionSummary and Assert-GitIgnoredPath come from lib/private-files.ps1.

# Backups inside the repository must be Git-ignored so they never reach a commit.
function Assert-IgnoredPath([string] $Target) {
    Assert-GitIgnoredPath $root $Target 'Write backups outside the repository or to a Git-ignored path such as backups/ ({0} is not ignored).'
}

function Initialize-BackupDirectory([string] $Directory) {
    if (-not (Test-Path -LiteralPath $Directory)) {
        $parent = [IO.Path]::GetDirectoryName($Directory)
        if ($parent -and -not (Test-Path -LiteralPath $parent)) { Initialize-BackupDirectory $parent }
        New-PrivateDirectory $Directory
    }
}

# --- Terraform plan safety -----------------------------------------------------

function Assert-Labels($Actual, $Expected, [string] $Name) {
    foreach ($label in $Expected.Keys) {
        if ($null -eq $Actual -or $Actual[$label] -ne $Expected[$label]) {
            throw "Ownership label mismatch for $Name."
        }
    }
}

function Get-OwnedContainers($State) {
    $snapshot = Invoke-Terraform show -json | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
    $trackedIds = @($snapshot.values.root_module.child_modules.resources |
        Where-Object type -EQ 'docker_container' | ForEach-Object { $_.values.id })
    $owned = @{}
    foreach ($service in $State.containers.value.Keys) {
        $name = $State.containers.value[$service]
        $result = Invoke-Docker container inspect $name | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate
        $container = $result[0]
        Assert-Labels $container.Config.Labels $State.labels.value $name
        if ($container.Id -notin $trackedIds) { throw "$name does not match the Terraform container ID." }
        $owned[$service] = $container
    }
    return $owned
}

function Wait-ForContainers($Containers) {
    $deadline = [DateTime]::UtcNow.AddSeconds(100)
    foreach ($container in $Containers.Values) {
        do {
            $status = Invoke-Docker container inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $container.Id
            if ($status -in @('healthy', 'running')) { break }
            if ([DateTime]::UtcNow -gt $deadline) {
                throw "$($container.Name) did not become ready ($status). Check task infra:logs."
            }
            Start-Sleep -Seconds 1
        } while ($true)
    }
}

function Invoke-Garage($State, [string] $Mode, [string] $ContainerId) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $State.credentials.value.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $State.credentials.value.garage_secret_key
    try {
        if ($Mode -eq 'init') {
            & "$PSScriptRoot/garage.ps1" -Action init -Container $ContainerId
        } else {
            & "$PSScriptRoot/garage.ps1" -Action smoke -Endpoint $State.garage.value.endpoint
        }
    } finally {
        Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue
    }
}

function Get-ResourceChanges($Plan) {
    @($Plan['resource_changes'] | Where-Object {
        $_ -and (($_.change.actions -join ',') -notin @('no-op', 'read'))
    })
}

function Test-Replacement($Change) {
    'delete' -in $Change.change.actions -and 'create' -in $Change.change.actions
}

function Get-ChangeKind($Change) {
    $actions = $Change.change.actions
    if (Test-Replacement $Change) { return 'replace' }
    if ('delete' -in $actions) { return 'delete' }
    if ('create' -in $actions) { return 'create' }
    $actions -join '+'
}

function Write-PlanReport($Plan) {
    $changes = @(Get-ResourceChanges $Plan) # an empty result unrolls to $null
    if (-not $changes.Count) {
        Write-Host 'Plan summary: no changes. The local infrastructure matches the configuration.'
        return
    }
    Write-Host 'Plan summary:'
    foreach ($change in $changes) {
        $kind = Get-ChangeKind $change
        $detail = ''
        if ($kind -eq 'replace') {
            $reason = $change['action_reason'] ?? 'unspecified'
            $paths = @($change.change['replace_paths'] | ForEach-Object { (@($_) | ForEach-Object { "$_" }) -join '.' }) -join ', '
            $detail = " (reason: $reason$(if ($paths) { "; forced by: $paths" }))"
        }
        Write-Host ('  {0,-8} {1}{2}' -f $kind, $change.address, $detail)
    }
}

# A replacement keeps the data when the provider leaves the volumes in place
# (remove_volumes = false), or when the container has none to remove: no planned
# mount or volume and no live mount (Caddy, whose image declares no VOLUME).
function Test-ContainerKeepsVolumes($Before, $After, [int] $LiveMounts) {
    if ($Before['remove_volumes'] -eq $false -and $After['remove_volumes'] -eq $false) { return $true }
    $planned = @(foreach ($side in $Before, $After) {
        foreach ($key in 'mounts', 'volumes') { @($side[$key]) | Where-Object { $_ } }
    })
    return $planned.Count -eq 0 -and $LiveMounts -eq 0
}

# The data volumes a container mounts must survive its replacement unchanged;
# bind mounts (the read-only credential directory) may be added or changed.
function Test-SameVolumeMounts($Before, $After) {
    $volumes = { param($Side) @($Side['mounts'] | Where-Object { $_ -and $_.type -eq 'volume' } |
            ForEach-Object { "$($_.source)=$($_.target)" }) | Sort-Object }
    ((& $volumes $Before) -join ';') -ceq ((& $volumes $After) -join ';')
}

# Refuses any plan that deletes or replaces a volume or the network, and returns
# the other deleting changes (container replacements) for the caller to judge.
function Assert-PlanSafety($Plan, [string] $AllowedReplacement) {
    $deleting = @()
    foreach ($change in Get-ResourceChanges $Plan) {
        if ('delete' -notin $change.change.actions) { continue }
        if ($change.type -in @('docker_volume', 'docker_network')) {
            throw "The plan would $(Get-ChangeKind $change) $($change.address). The wrapper never removes the persistent volumes or the network; inspect the configuration and Docker state first."
        }
        $deleting += $change
    }
    if (-not $AllowedReplacement) { return , $deleting }

    $target = @(Get-ResourceChanges $Plan | Where-Object address -CEQ $AllowedReplacement)
    if ($target.Count -ne 1 -or -not (Test-Replacement $target[0])) {
        throw "The plan does not replace $AllowedReplacement."
    }
    $others = @(Get-ResourceChanges $Plan | Where-Object address -CNE $AllowedReplacement)
    if ($others.Count) {
        throw "The plan also changes $(@($others.address) -join ', '). Reconcile those first; infra:replace changes one container only."
    }
    $before = $target[0].change.before
    $after = $target[0].change.after
    if ($target[0].type -ne 'docker_container') { throw "$AllowedReplacement is not a container." }
    $liveMounts = [int] (Invoke-Docker container inspect --format '{{len .Mounts}}' $before['name'])
    if (-not (Test-ContainerKeepsVolumes $before $after $liveMounts)) {
        throw "$AllowedReplacement must be a container that keeps its volumes (remove_volumes = false) or has none."
    }
    if (-not (Test-SameVolumeMounts $before $after)) {
        throw "Replacing $AllowedReplacement would change its volume mounts."
    }
    return , @()
}

function Assert-PlannedResources($Plan) {
    $existing = @{
        docker_container = @(Invoke-Docker container ls --all --format '{{.Names}}')
        docker_network = @(Invoke-Docker network ls --format '{{.Name}}')
        docker_volume = @(Invoke-Docker volume ls --format '{{.Name}}')
    }
    $published = @(foreach ($id in @(Invoke-Docker ps --quiet)) {
        $bindings = Invoke-Docker container inspect --format '{{json .HostConfig.PortBindings}}' $id |
            ConvertFrom-Json -AsHashtable
        if ($bindings) { $bindings.Values | ForEach-Object { $_ } }
    })
    foreach ($resource in $Plan['resource_changes']) {
        if ('create' -notin $resource.change.actions) { continue }
        $replacing = Test-Replacement $resource
        $name = $resource.change.after.name
        if ($existing.ContainsKey($resource.type) -and $name -in $existing[$resource.type]) {
            if (-not $replacing) {
                throw "Docker resource $name already exists outside this plan."
            }
            # A replacement recreates the tracked object under the same name.
            $actualId = Invoke-Docker container inspect --format '{{.Id}}' $name
            if ($resource.type -ne 'docker_container' -or $actualId -ne $resource.change.before.id) {
                throw "Docker resource $name is not the object Terraform tracks for $($resource.address)."
            }
        }
        if ($resource.type -ne 'docker_container') { continue }
        $heldByReplaced = @(if ($replacing) { $resource.change.before['ports'] | ForEach-Object { "$($_.ip):$($_.external)" } })
        foreach ($mapping in $resource.change.after.ports) {
            if ("$($mapping.ip):$($mapping.external)" -in $heldByReplaced) { continue }
            $address = [Net.IPAddress]::Parse($mapping.ip)
            if (-not [Net.IPAddress]::IsLoopback($address) -or $mapping.protocol -ne 'tcp') {
                throw "Unexpected host port binding on $($resource.address)."
            }
            if (@($published | Where-Object {
                $_.HostPort -eq $mapping.external -and $_.HostIp -in @('', '0.0.0.0', '::', $mapping.ip)
            }).Count) {
                throw "Docker is using port $($mapping.external). Choose a free port in local.auto.tfvars.json."
            }
            Assert-FreePort $mapping.ip $mapping.external
        }
    }
}

function Assert-FreePort([string] $Ip, [int] $Number) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse($Ip), $Number)
    try {
        $listener.Server.ExclusiveAddressUse = $true
        $listener.Start()
    } catch {
        throw "Host port ${Ip}:$Number is unavailable. Choose a free port."
    } finally {
        $listener.Stop()
    }
}

function Invoke-Plan([switch] $Apply, [switch] $Destroy, [string] $ReplaceAddress) {
    Assert-TrackedStorage
    $file = Join-Path $local "local-$([Guid]::NewGuid().ToString('N')).tfplan"
    # Terraform truncates and rewrites the empty plan file, which keeps its
    # owner-only ACL or mode: plans hold no credentials since Phase 05.4, but
    # they describe the stack.
    New-PrivateFile $file ''
    try {
        $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$file",
            '-var=docker_context=', "-var=docker_host=$endpoint")
        if ($Destroy) { $options += '-destroy' }
        # One container per run: the target keeps other pending changes (another
        # container's new configuration) out of this plan.
        if ($ReplaceAddress) { $options += @("-replace=$ReplaceAddress", "-target=$ReplaceAddress") }
        Invoke-Terraform @options
        $plan = Invoke-Terraform show -json $file | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
        if (-not $Destroy) {
            Write-PlanReport $plan
            $deleting = Assert-PlanSafety $plan $ReplaceAddress
            Assert-PlannedResources $plan
            if ($deleting.Count) {
                $addresses = @($deleting | ForEach-Object address)
                $message = "Apply is blocked: the plan would $(@($deleting | ForEach-Object { "$(Get-ChangeKind $_) $($_.address)" }) -join ', '). " +
                    'Persistent volumes are not affected. With owner approval, replace a single stateless container through ' +
                    "the wrapper: task infra:replace -- -Replace $($addresses[0]) -ConfirmReplace"
                if ($Apply) { throw $message }
                Write-Warning $message
            }
        }
        if ($Apply) { Invoke-Terraform apply -input=false -lock-timeout=30s $file }
    } finally {
        Protect-LocalSecrets
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}

function Get-TrackedResources([string[]] $Types) {
    $snapshot = Invoke-Terraform show -json | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
    if (-not $snapshot['values'] -or -not $snapshot.values['root_module']) { return @() }
    @($snapshot.values.root_module['child_modules'] | ForEach-Object { $_['resources'] } |
        Where-Object { $_.type -in $Types })
}

function Assert-TrackedStorage {
    foreach ($resource in Get-TrackedResources @('docker_network', 'docker_volume')) {
        $kind = if ($resource.type -eq 'docker_network') { 'network' } else { 'volume' }
        $expected = @{}
        foreach ($label in $resource.values.labels) { $expected[$label.label] = $label.value }
        $actual = Invoke-Docker $kind inspect --format '{{json .Labels}}' $resource.values.id |
            ConvertFrom-Json -AsHashtable
        Assert-Labels $actual $expected $resource.values.name
    }
}

function Start-OwnedStack {
    $state = Read-Outputs
    $containers = Get-OwnedContainers $state
    foreach ($container in $containers.Values) {
        if (-not $container.State.Running) { Invoke-Docker start $container.Id | Out-Null }
    }
    Wait-ForContainers $containers
    Invoke-Garage $state init $containers.garage.Id
}

# --- PostgreSQL: local/postgres.ps1 -------------------------------------------

. (Join-Path $PSScriptRoot 'local/postgres.ps1')

# --- Garage: local/garage-backup.ps1 -------------------------------------------------

. (Join-Path $PSScriptRoot 'local/garage-backup.ps1')

# --- Smoke -----------------------------------------------------------------------

function Test-Stack($State, $Containers) {
    $expectedPorts = @{
        postgres = @('postgres')
        garage = @('garage')
        mailpit = @('mailpit_smtp', 'mailpit_web')
        caddy = @('caddy')
    }
    foreach ($service in $Containers.Keys) {
        $container = $Containers[$service]
        if (-not $container.NetworkSettings.Networks.Contains($State.network.value)) {
            throw "$service is missing the Vietstar One network."
        }
        $ports = @($expectedPorts[$service] | ForEach-Object { $State.ports.value[$_] } |
            Where-Object { $_ }) | Sort-Object
        $published = @(if ($container.HostConfig['PortBindings']) {
            foreach ($bindings in $container.HostConfig.PortBindings.Values) {
                foreach ($binding in $bindings) {
                    if ($binding.HostIp -ne $State.host_ip.value) { throw "Unexpected $service bind address." }
                    [int] $binding.HostPort
                }
            }
        })
        if (($ports -join ',') -ne (($published | Sort-Object) -join ',')) {
            throw "Unexpected published ports for $service."
        }
    }

    $network = Invoke-Docker network inspect $State.network.value | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate
    Assert-Labels $network[0].Labels $State.labels.value $State.network.value
    $volumes = Invoke-Checked docker ($dockerArgs + @('volume', 'inspect') + $State.volumes.value) |
        Out-String | ConvertFrom-Json -AsHashtable
    foreach ($volume in $volumes) {
        Assert-Labels $volume.Labels $State.labels.value $volume.Name
        if (-not @(($Containers.Values | ForEach-Object { $_.Mounts }) | Where-Object { $_['Type'] -eq 'volume' -and $_['Name'] -eq $volume.Name }).Count) {
            throw "Expected volume $($volume.Name) is not attached."
        }
    }
    Write-Host 'Docker ownership, network, volume mounts and loopback bindings verified.'

    if ((Invoke-Pg psql $Containers.postgres.Id $State @('-XAt', '-v', 'ON_ERROR_STOP=1', '-c', 'select 1')) -ne '1') {
        throw 'PostgreSQL authenticated query returned an unexpected result.'
    }
    if ($State.ports.value['postgres']) {
        $env:DATABASE_URL = $State.credentials.value.database_url
        try { Invoke-Checked bun @('--no-env-file', "$PSScriptRoot/postgres-smoke.ts") } finally {
            Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
        }
    }
    Write-Host 'PostgreSQL authenticated query passed.'

    Invoke-Garage $State smoke $Containers.garage.Id
    & "$PSScriptRoot/mailpit-smoke.ps1" -Endpoint $State.endpoints.value.mailpit_web -SmtpPort $State.ports.value.mailpit_smtp -SmtpHost $State.host_ip.value
    $health = Invoke-WebRequest -Uri $State.endpoints.value.caddy_health -TimeoutSec 5 -MaximumRedirection 0 -NoProxy
    if ($health.StatusCode -ne 200) { throw 'Caddy health response was not HTTP 200.' }
    Write-Host 'Caddy health endpoint passed.'
}

$operationLock = $null
try {
    if ($Action -eq 'restore' -and -not $ConfirmRestore) {
        throw 'Restore replaces database objects and requires -ConfirmRestore.'
    }
    if ($Action -eq 'replace') {
        if ($Replace -cnotmatch $replaceableContainers) {
            throw 'Pass -Replace with one container address, e.g. module.garage.docker_container.garage. Volumes, the network and images cannot be replaced.'
        }
        if (-not $ConfirmReplace) {
            throw "Replacing $Replace recreates the container (its volumes are kept) and requires owner approval and -ConfirmReplace."
        }
    }
    if ($Action -eq 'fmt') { Invoke-Checked terraform @("-chdir=$infra", 'fmt', '-recursive'); exit 0 }
    if ($Action -eq 'init') { Invoke-Terraform init -input=false -lockfile=readonly; exit 0 }
    if ($Action -eq 'validate') { Invoke-Terraform validate; exit 0 }

    Select-DockerEndpoint
    $operationLock = [IO.File]::Open((Join-Path $local 'local-operation.lock'), 'OpenOrCreate', 'ReadWrite', 'None')

    if ($Action -in @('plan', 'apply', 'up', 'replace')) {
        Invoke-Terraform init -input=false -lockfile=readonly
        Initialize-Secrets
        Sync-LocalSecretFiles
    }
    Protect-LocalSecrets
    if ($Action -eq 'plan') { Invoke-Plan; exit 0 }
    if ($Action -in @('apply', 'up')) {
        Invoke-Plan -Apply
        Start-OwnedStack
        exit 0
    }
    if ($Action -eq 'replace') {
        $null = Get-OwnedContainers (Read-Outputs)
        Write-Host "Replacing $Replace on $endpoint. Its volumes and the network are kept."
        Invoke-Plan -Apply -ReplaceAddress $Replace
        Start-OwnedStack
        Write-Host 'Replacement complete. Run task infra:smoke and check that existing objects are still served.'
        exit 0
    }
    if ($Action -eq 'destroy') {
        $volumes = @(Get-TrackedResources @('docker_volume') | ForEach-Object { $_.values.name })
        $protected = @(Select-String -Path (Join-Path $infra 'modules/*/main.tf') -Pattern '^\s*prevent_destroy\s*=\s*true')
        if ($volumes.Count -and $protected.Count) {
            throw ("The data volumes $($volumes -join ', ') are protected with lifecycle prevent_destroy, so Terraform " +
                'refuses to destroy this stack and infra:destroy stops here. To stop the services and keep the data, run task infra:stop. ' +
                'Deleting the data is an owner-only procedure (back up, then remove the protection deliberately): see ' +
                'docs/infrastructure/backup-and-recovery.md, "Removing the local stack and its data".')
        }
        if (-not $ConfirmDestroy) { throw 'Destroy requires -ConfirmDestroy.' }
        Invoke-Plan -Apply -Destroy
        exit 0
    }

    $state = Read-Outputs
    if ($Action -eq 'outputs') {
        $state.endpoints.value | ConvertTo-Json
        exit 0
    }
    $containers = Get-OwnedContainers $state
    switch ($Action) {
        status {
            foreach ($service in ($containers.Keys | Sort-Object)) {
                $container = $containers[$service]
                $health = $container.State['Health']
                [pscustomobject] @{ Service = $service; Name = $container.Name.TrimStart('/'); Status = $container.State.Status; Health = ${health}?.Status }
            }
        }
        logs {
            $secretValues = @($state.credentials.value.Values) + @((Read-LocalSecrets).Values)
            $redactions = @($secretValues | Where-Object { $_ } |
                Sort-Object -Property Length -Descending)
            foreach ($service in ($containers.Keys | Sort-Object)) {
                Write-Host "--- $service ---"
                Invoke-Docker logs --tail 100 $containers[$service].Id 2>&1 | ForEach-Object {
                    $line = [string] $_
                    foreach ($secret in $redactions) { $line = $line.Replace($secret, '<redacted>') }
                    $line
                }
            }
        }
        stop {
            foreach ($container in $containers.Values) {
                if ($container.State.Running) { Invoke-Docker stop $container.Id | Out-Null }
            }
        }
        restart {
            foreach ($container in $containers.Values) { Invoke-Docker restart $container.Id | Out-Null }
            Wait-ForContainers $containers
            Invoke-Garage $state init $containers.garage.Id
        }
        smoke { Test-Stack $state $containers }
        { $_ -in @('migrate', 'migrate-info') } {
            if (-not $state.ports.value['postgres']) { throw 'SQLx CLI requires a published loopback PostgreSQL port.' }
            $sqlx = Get-Command sqlx -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if (-not $sqlx) {
                throw 'SQLx CLI (sqlx) is not on PATH. Run mise install (mise.toml pins cargo:sqlx-cli 0.9.1, PostgreSQL only) in a shell with mise activated, or run the task through mise exec -- task ...'
            }
            Write-AmbientDatabaseNotice
            $mode = if ($Action -eq 'migrate') { 'run' } else { 'info' }
            Write-DatabaseTarget $state $(if ($mode -eq 'run') { 'Migrating' } else { 'Inspecting migrations of' }) $state.postgres.value.database
            $env:DATABASE_URL = $state.credentials.value.database_url
            try {
                Invoke-Checked $sqlx.Source @('migrate', $mode, '--source', $migrations)
            } finally { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
        }
        backup {
            Write-AmbientDatabaseNotice
            Save-DatabaseArchive $state $containers (Resolve-UserPath $Path) $state.postgres.value.database
        }
        restore {
            Write-AmbientDatabaseNotice
            Restore-DatabaseArchive $state $containers
        }
        restore-verify {
            Write-AmbientDatabaseNotice
            Test-RestoredDatabase $state $containers
        }
        garage-backup { Backup-Garage $state $containers }
        garage-restore-verify { Test-GarageRestore $state $containers }
    }
} finally {
    if ($operationLock) { $operationLock.Dispose() }
}
