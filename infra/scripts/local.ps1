#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('init', 'fmt', 'validate', 'plan', 'apply', 'status', 'outputs', 'logs',
        'up', 'stop', 'restart', 'destroy', 'smoke', 'migrate', 'migrate-info', 'backup', 'restore')]
    [string] $Action,
    [string] $Path,
    [switch] $ConfirmDestroy,
    [switch] $ConfirmRestore
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$infra = Join-Path $root 'infra/terraform'
$local = Join-Path $infra 'environments/local'
$dockerArgs = @()
$endpoint = $null
$instance = 'vietstar-one-local'

function Invoke-Checked {
    param([string] $Executable, [string[]] $Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Executable failed (exit $LASTEXITCODE)."
    }
}

function Invoke-Terraform {
    Invoke-Checked terraform (@("-chdir=$local") + $args)
}

function Invoke-Docker {
    Invoke-Checked docker ($dockerArgs + $args)
}

function Read-Outputs {
    $output = Invoke-Terraform output -json | Out-String | ConvertFrom-Json -AsHashtable
    if (-not $output -or -not $output.Contains('containers')) {
        throw 'No provisioned Vietstar One stack in the selected Terraform state. Run task infra:up.'
    }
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

function New-HexSecret([int] $Bytes = 32) {
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes($Bytes)).ToLowerInvariant()
}

function Initialize-Secrets {
    $file = Join-Path $local 'secrets.auto.tfvars.json'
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
    $options = [IO.FileStreamOptions]::new()
    $options.Mode = [IO.FileMode]::CreateNew
    $options.Access = [IO.FileAccess]::Write
    if (-not $IsWindows) { $options.UnixCreateMode = 'UserRead, UserWrite' }
    $writer = [IO.StreamWriter]::new([IO.File]::Open($file, $options))
    try { $writer.WriteLine($secret) } finally { $writer.Dispose() }
    Write-Host 'Created local Terraform credentials.'
}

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
        if ($existing.ContainsKey($resource.type) -and $resource.change.after.name -in $existing[$resource.type]) {
            throw "Docker resource $($resource.change.after.name) already exists outside this plan."
        }
        if ($resource.type -ne 'docker_container') { continue }
        foreach ($mapping in $resource.change.after.ports) {
            $address = [Net.IPAddress]::Parse($mapping.ip)
            if (-not [Net.IPAddress]::IsLoopback($address) -or $mapping.protocol -ne 'tcp') {
                throw "Unexpected host port binding on $($resource.address)."
            }
            if (@($published | Where-Object {
                $_.HostPort -eq $mapping.external -and $_.HostIp -in @('', '0.0.0.0', '::', $mapping.ip)
            }).Count) {
                throw "Docker is using port $($mapping.external). Choose a free port in local.auto.tfvars.json."
            }
            $listener = [Net.Sockets.TcpListener]::new($address, [int] $mapping.external)
            try {
                $listener.Server.ExclusiveAddressUse = $true
                $listener.Start()
            } catch {
                throw "Host port $($mapping.ip):$($mapping.external) is unavailable. Choose a free port in local.auto.tfvars.json."
            } finally {
                $listener.Stop()
            }
        }
    }
}

function Invoke-Plan([switch] $Apply, [switch] $Destroy) {
    Assert-TrackedStorage
    $file = Join-Path $local "local-$([Guid]::NewGuid().ToString('N')).tfplan"
    try {
        $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$file",
            '-var=docker_context=', "-var=docker_host=$endpoint")
        if ($Destroy) { $options += '-destroy' }
        Invoke-Terraform @options
        $plan = Invoke-Terraform show -json $file | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
        if (-not $Destroy) {
            if ($Apply -and @($plan['resource_changes'] | Where-Object { 'delete' -in $_.change.actions }).Count) {
                throw 'Applying this plan would remove or replace existing resources. Review it and use an explicit Terraform maintenance procedure.'
            }
            Assert-PlannedResources $plan
        }
        if ($Apply) { Invoke-Terraform apply -input=false -lock-timeout=30s $file }
    } finally {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}

function Assert-TrackedStorage {
    $snapshot = Invoke-Terraform show -json | Out-String | ConvertFrom-Json -AsHashtable -Depth 100
    if (-not $snapshot['values'] -or -not $snapshot.values['root_module']) { return }
    $tracked = @($snapshot.values.root_module['child_modules'] | ForEach-Object { $_['resources'] })
    foreach ($resource in $tracked | Where-Object { $_.type -in @('docker_network', 'docker_volume') }) {
        $kind = if ($resource.type -eq 'docker_network') { 'network' } else { 'volume' }
        $expected = @{}
        foreach ($label in $resource.values.labels) { $expected[$label.label] = $label.value }
        $actual = Invoke-Docker $kind inspect --format '{{json .Labels}}' $resource.values.id |
            ConvertFrom-Json -AsHashtable
        Assert-Labels $actual $expected $resource.values.name
    }
}

function Invoke-Pg([string] $Executable, [string] $ContainerId, $State, [string[]] $Arguments) {
    $pg = $State.postgres.value
    $env:PGPASSWORD = $State.credentials.value.postgres_password
    try {
        Invoke-Docker exec -e PGPASSWORD $ContainerId $Executable --no-password --host 127.0.0.1 --username $pg.user --dbname $pg.database @Arguments
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
}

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
        if (-not @(($Containers.Values | ForEach-Object { $_.Mounts }) | Where-Object { $_.Name -eq $volume.Name }).Count) {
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

function Invoke-DatabaseArchive($State, $Containers, [switch] $Restore) {
    if (-not $Path) { throw 'Pass a .dump path using -Path.' }
    $archive = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    if ([IO.Path]::GetExtension($archive) -ine '.dump') { throw 'Use a .dump path.' }

    $postgresId = $Containers.postgres.Id
    $tempArchive = Invoke-Docker exec $postgresId mktemp /tmp/vietstar-one.XXXXXXXX
    $hostTemp = $null
    try {
        if ($Restore) {
            $file = Get-Item -LiteralPath $archive
            if ($file.PSIsContainer -or $file.Length -lt 5) { throw 'Supply a nonempty PostgreSQL custom archive.' }
            Invoke-Docker cp $archive "${postgresId}:$tempArchive"
            Invoke-Docker exec $postgresId pg_restore --list $tempArchive | Out-Null
            Invoke-Pg pg_restore $postgresId $State @('--clean', '--if-exists', '--single-transaction', '--exit-on-error', $tempArchive)
        } else {
            if (Test-Path -LiteralPath $archive) { throw 'Backup destination already exists.' }
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($archive)) | Out-Null
            $hostTemp = "$archive.$([Guid]::NewGuid().ToString('N')).tmp"
            Invoke-Pg pg_dump $postgresId $State @('--format=custom', "--file=$tempArchive")
            Invoke-Docker cp "${postgresId}:$tempArchive" $hostTemp
            [IO.File]::Move($hostTemp, $archive)
        }
        Write-Host "Database $Action completed."
    } finally {
        Invoke-Docker exec $postgresId rm -f -- $tempArchive
        if ($hostTemp -and (Test-Path -LiteralPath $hostTemp)) { Remove-Item -LiteralPath $hostTemp }
    }
}

$operationLock = $null
try {
    if ($Action -eq 'destroy' -and -not $ConfirmDestroy) {
        throw 'Destroy requires -ConfirmDestroy and can remove persistent data.'
    }
    if ($Action -eq 'restore' -and -not $ConfirmRestore) {
        throw 'Restore replaces database objects and requires -ConfirmRestore.'
    }
    if ($Action -eq 'fmt') { Invoke-Checked terraform @("-chdir=$infra", 'fmt', '-recursive'); exit 0 }
    if ($Action -eq 'init') { Invoke-Terraform init -input=false -lockfile=readonly; exit 0 }
    if ($Action -eq 'validate') { Invoke-Terraform validate; exit 0 }

    Select-DockerEndpoint
    $operationLock = [IO.File]::Open((Join-Path $local 'local-operation.lock'), 'OpenOrCreate', 'ReadWrite', 'None')

    if ($Action -in @('plan', 'apply', 'up')) {
        Invoke-Terraform init -input=false -lockfile=readonly
        Initialize-Secrets
    }
    if ($Action -eq 'plan') { Invoke-Plan; exit 0 }
    if ($Action -in @('apply', 'up')) {
        Invoke-Plan -Apply
        $state = Read-Outputs
        $containers = Get-OwnedContainers $state
        foreach ($container in $containers.Values) {
            if (-not $container.State.Running) { Invoke-Docker start $container.Id | Out-Null }
        }
        Wait-ForContainers $containers
        Invoke-Garage $state init $containers.garage.Id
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
            $secretValues = @($state.credentials.value.Values)
            $secretFile = Join-Path $local 'secrets.auto.tfvars.json'
            if (Test-Path -LiteralPath $secretFile) {
                $settings = Get-Content -LiteralPath $secretFile -Raw | ConvertFrom-Json -AsHashtable
                $secretValues += $settings.Values
            }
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
        destroy { Invoke-Plan -Apply -Destroy }
        smoke { Test-Stack $state $containers }
        { $_ -in @('migrate', 'migrate-info') } {
            if (-not $state.ports.value['postgres']) { throw 'SQLx CLI requires a published loopback PostgreSQL port.' }
            $env:DATABASE_URL = $state.credentials.value.database_url
            $mode = if ($Action -eq 'migrate') { 'run' } else { 'info' }
            try {
                $bin = Join-Path $root 'target/phase01-sqlx/bin'
                if (Test-Path $bin) { $env:PATH = "$bin$([IO.Path]::PathSeparator)$env:PATH" }
                Invoke-Checked cargo @('sqlx', 'migrate', $mode, '--source', (Join-Path $root 'crates/database/migrations'))
            } finally { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
        }
        backup { Invoke-DatabaseArchive $state $containers }
        restore { Invoke-DatabaseArchive $state $containers -Restore }
    }
} finally {
    if ($operationLock) { $operationLock.Dispose() }
}
