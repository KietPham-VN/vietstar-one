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
$infra = Join-Path $root 'infra/terraform'
$local = Join-Path $infra 'environments/local'
$migrations = Join-Path $root 'crates/database/migrations'
$dockerArgs = @()
$endpoint = $null
$instance = 'vietstar-one-local'
# Databases that verification and disposable restores must never touch.
$protectedDatabases = @('vietstar_one', 'vietstar_e2e', 'postgres', 'template0', 'template1')
# Containers the replace action may recreate: their data lives in separate volumes.
$replaceableContainers = '^module\.(garage|caddy|mailpit|postgres)\.docker_container\.[a-z_]+$'
$garageImage = 'dxflrs/garage:v2.6.0'
# Cached by the postgres module; provides tar and a shell for volume copies. The
# tmpfs mount replaces the image's declared data volume, so helpers never leave
# anonymous volumes behind.
$helperImage = 'postgres:17.12-alpine3.24'
$helperArgs = @('--network', 'none', '--mount', 'type=tmpfs,destination=/var/lib/postgresql/data', '--entrypoint', 'sh')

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

function Format-Duration([TimeSpan] $Elapsed) {
    '{0:N1} s' -f $Elapsed.TotalSeconds
}

function Format-Size([long] $Bytes) {
    if ($Bytes -ge 1MB) { return '{0:N1} MiB' -f ($Bytes / 1MB) }
    '{0:N1} KiB' -f ($Bytes / 1KB)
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

# --- Owner-only backup files -------------------------------------------------

function Get-CurrentUserSid {
    [Security.Principal.WindowsIdentity]::GetCurrent().User
}

function New-PrivateDirectory([string] $Directory) {
    if (Test-Path -LiteralPath $Directory) { throw "$Directory already exists." }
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
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            (Get-CurrentUserSid), 'FullControl', 'Allow'))
        [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($File), $security)
    } else {
        [IO.File]::SetUnixFileMode($File, [IO.UnixFileMode] 'UserRead, UserWrite')
    }
}

function Get-PermissionSummary([string] $File) {
    if ($IsWindows) {
        $acl = [IO.FileSystemAclExtensions]::GetAccessControl([IO.FileInfo]::new($File))
        $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
        $owner = Get-CurrentUserSid
        if ($acl.AreAccessRulesProtected -and $rules.Count -eq 1 -and $rules[0].IdentityReference -eq $owner) {
            return 'owner-only ACL (inheritance disabled, current user only)'
        }
        throw "$File is not restricted to the current user."
    }
    $mode = [IO.File]::GetUnixFileMode($File)
    if ($mode -ne [IO.UnixFileMode] 'UserRead, UserWrite') { throw "$File has mode $mode instead of 0600." }
    'mode 0600'
}

function Resolve-UserPath([string] $Value) {
    if (-not $Value) { throw 'Pass a path using -Path.' }
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Value)
}

# Backups inside the repository must be Git-ignored so they never reach a commit.
function Assert-IgnoredPath([string] $Target) {
    $relative = [IO.Path]::GetRelativePath($root, $Target)
    if ($relative -eq '..' -or $relative.StartsWith("..$([IO.Path]::DirectorySeparatorChar)") -or
        [IO.Path]::IsPathRooted($relative)) { return }
    & git -C $root check-ignore --quiet --no-index -- ($relative -replace '\\', '/')
    if ($LASTEXITCODE -ne 0) {
        throw "Write backups outside the repository or to a Git-ignored path such as backups/ ($relative is not ignored)."
    }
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
    if ($target[0].type -ne 'docker_container' -or $before['remove_volumes'] -ne $false -or $after['remove_volumes'] -ne $false) {
        throw "$AllowedReplacement must be a container that keeps its volumes (remove_volumes = false)."
    }
    $mountsBefore = @($before['mounts'] | ForEach-Object { "$($_.source)=$($_.target)" }) | Sort-Object
    $mountsAfter = @($after['mounts'] | ForEach-Object { "$($_.source)=$($_.target)" }) | Sort-Object
    if (($mountsBefore -join ';') -cne ($mountsAfter -join ';')) {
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
    try {
        $options = @('plan', '-input=false', '-lock-timeout=30s', "-out=$file",
            '-var=docker_context=', "-var=docker_host=$endpoint")
        if ($Destroy) { $options += '-destroy' }
        if ($ReplaceAddress) { $options += "-replace=$ReplaceAddress" }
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

# --- PostgreSQL ------------------------------------------------------------------

function Invoke-Pg([string] $Executable, [string] $ContainerId, $State, [string[]] $Arguments, [string] $Database) {
    $pg = $State.postgres.value
    if (-not $Database) { $Database = $pg.database }
    $env:PGPASSWORD = $State.credentials.value.postgres_password
    try {
        Invoke-Docker exec -e PGPASSWORD $ContainerId $Executable --no-password --host 127.0.0.1 --username $pg.user --dbname $Database @Arguments
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
}

# Runs SQL from stdin as the application role over TCP inside the container.
function Invoke-PgQuery($State, [string] $ContainerId, [string] $Database, [string] $Sql) {
    $pg = $State.postgres.value
    $env:PGPASSWORD = $State.credentials.value.postgres_password
    try {
        $output = $Sql | & docker @dockerArgs exec -i -e PGPASSWORD $ContainerId psql --no-password --host 127.0.0.1 `
            --username $pg.user --dbname $Database -X -A -t -q -F '|' -v ON_ERROR_STOP=1 -f -
        if ($LASTEXITCODE -ne 0) { throw "psql failed on database $Database (exit $LASTEXITCODE)." }
        return @($output | Where-Object { $_ -ne '' })
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
}

function Write-DatabaseTarget($State, [string] $Verb, [string] $Database) {
    $pg = $State.postgres.value
    $published = if ($pg.port) { "$($pg.host):$($pg.port)" } else { 'unpublished' }
    Write-Host "$Verb database '$Database' as role '$($pg.user)' in container $($State.containers.value.postgres) (host endpoint $published, local Terraform stack)."
}

function Write-AmbientDatabaseNotice {
    if ($env:DATABASE_URL) {
        Write-Warning 'DATABASE_URL is set in this shell but ignored: db:* and infra:* tasks always target the local Terraform stack.'
    }
}

function Assert-DisposableDatabase($State, [string] $Name) {
    if ($Name -cnotmatch '^vietstar_restore_[a-z0-9_]{1,40}$' -or
        $Name -in ($protectedDatabases + $State.postgres.value.database)) {
        throw "Refusing to use '$Name' as a disposable restore database."
    }
}

$migrationsSql = @'
select to_regclass('public._sqlx_migrations') is not null as has_migrations \gset
\if :has_migrations
select version, encode(checksum, 'hex'), success from public._sqlx_migrations order by version;
\endif
'@

# Exact row counts and an order-independent content digest for every user table.
$tableSql = @'
select format('%I.%I', n.nspname, c.relname),
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text,
  (xpath('/row/h/text()', query_to_xml(format(
    'select md5(coalesce(string_agg(vietstar_row::text, E''\n'' order by vietstar_row::text collate "C"), '''')) as h from %I.%I vietstar_row',
    n.nspname, c.relname), false, true, '')))[1]::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_toast'
order by 1;
'@

$sequenceSql = @'
select format('%I.%I', schemaname, sequencename), coalesce(last_value::text, 'unset')
from pg_sequences order by 1;
'@

function Get-SchemaDump($State, [string] $ContainerId, [string] $Database) {
    # pg_dump 17.6+ writes random \restrict keys; comments and blank lines carry no schema.
    @(Invoke-Pg pg_dump $ContainerId $State @('--schema-only') -Database $Database |
        Where-Object { $_ -and $_ -notmatch '^(--|\\restrict |\\unrestrict )' })
}

function Compare-Lines([string] $What, [string[]] $Expected, [string[]] $Actual) {
    $Expected = @($Expected | Where-Object { $null -ne $_ })
    $Actual = @($Actual | Where-Object { $null -ne $_ })
    if (($Expected -join "`n") -ceq ($Actual -join "`n")) { return $true }
    Write-Host "$What differs (expected <=, restored =>):"
    $missing = @($Expected | Where-Object { $_ -cnotin $Actual } | ForEach-Object { "  <= $_" })
    $extra = @($Actual | Where-Object { $_ -cnotin $Expected } | ForEach-Object { "  => $_" })
    @($missing + $extra) | Select-Object -First 20 | ForEach-Object { Write-Host $_ }
    if (-not ($missing.Count + $extra.Count)) { Write-Host '  (same lines, different order)' }
    return $false
}

# pg_dump output is not idempotent across a restore: PostgreSQL re-parses
# CHECK and predicate expressions and flattens nested AND groups, e.g.
# (((a) AND (b)) AND (c)) becomes ((a) AND (b) AND (c)). Lines that differ
# only in parentheses are reported individually; any other difference fails.
function Compare-Schema([string[]] $Expected, [string[]] $Actual) {
    if (($Expected -join "`n") -ceq ($Actual -join "`n")) {
        Write-Host "Schema identical: $($Actual.Count) normalised pg_dump --schema-only lines."
        return $true
    }
    $strip = { param([string] $Line) $Line -replace '[()]', '' }
    if ($Expected.Count -eq $Actual.Count) {
        $reparsed = @()
        $other = $false
        for ($i = 0; $i -lt $Expected.Count; $i++) {
            if ($Expected[$i] -ceq $Actual[$i]) { continue }
            if ((& $strip $Expected[$i]) -ceq (& $strip $Actual[$i]) -and $Expected[$i] -match '\b(CHECK|WHERE)\b') {
                $reparsed += ($Actual[$i] -replace '^\s*CONSTRAINT (\S+).*$', '$1').Trim()
            } else { $other = $true; break }
        }
        if (-not $other) {
            Write-Host "Schema equivalent: $($Actual.Count) normalised lines; $($Expected.Count - $reparsed.Count) identical, $($reparsed.Count) differ only in redundant parentheses that PostgreSQL drops when it re-parses the expression ($($reparsed -join ', '))."
            return $true
        }
    }
    $null = Compare-Lines 'Schema' $Expected $Actual
    return $false
}

function Get-RepositoryMigrations {
    @(Get-ChildItem -LiteralPath $migrations -Filter '*.sql' -File | Sort-Object Name | ForEach-Object {
        $version = ($_.Name -split '_', 2)[0]
        "$version|$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA384).Hash.ToLowerInvariant())"
    })
}

function Get-ArchiveMigrationVersions([string] $ContainerId, [string] $ContainerArchive) {
    $script = Invoke-Docker exec $ContainerId pg_restore --data-only --table=_sqlx_migrations --file=- $ContainerArchive
    $versions = @()
    $inCopy = $false
    foreach ($line in $script) {
        if ($line -match '^COPY \S*_sqlx_migrations ') { $inCopy = $true; continue }
        if ($inCopy -and $line -eq '\.') { break }
        if ($inCopy) { $versions += [long] ($line -split "`t", 2)[0] }
    }
    return , $versions
}

function Save-DatabaseArchive($State, $Containers, [string] $Archive, [string] $Database) {
    if ([IO.Path]::GetExtension($Archive) -ine '.dump') { throw 'Use a .dump path.' }
    if (Test-Path -LiteralPath $Archive) { throw "Backup destination $Archive already exists." }
    Assert-IgnoredPath $Archive
    $directory = [IO.Path]::GetDirectoryName($Archive)
    Initialize-BackupDirectory $directory
    Write-DatabaseTarget $State 'Backing up' $Database

    $postgresId = $Containers.postgres.Id
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $tempArchive = Invoke-Docker exec $postgresId mktemp /tmp/vietstar-one.XXXXXXXX
    # The dump lands in an owner-only directory first, so it is never readable by others.
    $staging = Join-Path $directory ".backup-$([Guid]::NewGuid().ToString('N'))"
    try {
        New-PrivateDirectory $staging
        Invoke-Pg pg_dump $postgresId $State @('--format=custom', "--file=$tempArchive") -Database $Database
        $staged = Join-Path $staging 'archive.dump'
        Invoke-Docker cp "${postgresId}:$tempArchive" $staged 2>$null | Out-Null
        Protect-PrivateFile $staged
        [IO.File]::Move($staged, $Archive)
        Protect-PrivateFile $Archive
    } finally {
        Invoke-Docker exec $postgresId rm -f -- $tempArchive
        if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
    }
    $timer.Stop()
    $size = (Get-Item -LiteralPath $Archive).Length
    Write-Host "Backup written to $Archive ($(Format-Size $size), $(Get-PermissionSummary $Archive)) in $(Format-Duration $timer.Elapsed)."
}

# Copies a dump into the container, checks that pg_restore can read it, and
# returns the container path. The caller removes it.
function Copy-ArchiveToContainer([string] $ContainerId, [string] $Archive) {
    $file = Get-Item -LiteralPath $Archive
    if ($file.PSIsContainer -or $file.Length -lt 5) { throw 'Supply a nonempty PostgreSQL custom archive.' }
    $tempArchive = Invoke-Docker exec $ContainerId mktemp /tmp/vietstar-one.XXXXXXXX
    Invoke-Docker cp $Archive "${ContainerId}:$tempArchive" 2>$null | Out-Null
    Invoke-Docker exec $ContainerId pg_restore --list $tempArchive | Out-Null
    return $tempArchive
}

function Restore-DatabaseArchive($State, $Containers) {
    $archive = Resolve-UserPath $Path
    $database = $State.postgres.value.database
    $postgresId = $Containers.postgres.Id
    Write-DatabaseTarget $State 'Restoring over' $database
    $tempArchive = Copy-ArchiveToContainer $postgresId $archive
    try {
        # Restoring an older dump over a newer schema would silently roll the
        # schema back while _sqlx_migrations claims otherwise.
        $dumpVersions = Get-ArchiveMigrationVersions $postgresId $tempArchive
        $dumpLatest = ($dumpVersions | Measure-Object -Maximum).Maximum ?? 0
        $targetLatest = (@(Invoke-PgQuery $State $postgresId $database $migrationsSql | ForEach-Object { [long] ($_ -split '\|')[0] }) |
            Measure-Object -Maximum).Maximum ?? 0
        if ($targetLatest -gt $dumpLatest) {
            throw "Refusing to restore: '$database' has migration $targetLatest, newer than the dump's latest ($dumpLatest). Restore into a disposable database with task db:restore:verify, or recreate the database deliberately."
        }

        $stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')
        $preRestore = Join-Path $root "backups/pre-restore/$database-$stamp.dump"
        Write-Host 'Taking an automatic pre-restore dump.'
        Save-DatabaseArchive $State $Containers $preRestore $database

        $timer = [Diagnostics.Stopwatch]::StartNew()
        Invoke-Pg pg_restore $postgresId $State @('--clean', '--if-exists', '--single-transaction', '--exit-on-error', $tempArchive) -Database $database
        $timer.Stop()
        Write-Host "Restored $archive over '$database' in $(Format-Duration $timer.Elapsed). The previous contents are in $preRestore."
        Write-Host 'Next: task db:migrate:info and task infra:smoke.'
    } finally {
        Invoke-Docker exec $postgresId rm -f -- $tempArchive
    }
}

function Test-RestoredDatabase($State, $Containers) {
    $archive = Resolve-UserPath $Path
    $pg = $State.postgres.value
    $source = $pg.database
    $postgresId = $Containers.postgres.Id
    $name = "vietstar_restore_$([DateTime]::UtcNow.ToString('yyyyMMdd_HHmmss'))"
    Assert-DisposableDatabase $State $name
    Write-DatabaseTarget $State 'Comparing against source' $source
    Write-DatabaseTarget $State 'Restoring into disposable' $name

    $total = [Diagnostics.Stopwatch]::StartNew()
    $tempArchive = Copy-ArchiveToContainer $postgresId $archive
    $created = $false
    $failures = @()
    try {
        Invoke-Pg psql $postgresId $State @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', "create database $name") -Database 'postgres'
        $created = $true

        $timer = [Diagnostics.Stopwatch]::StartNew()
        Invoke-Pg pg_restore $postgresId $State @('--exit-on-error', '--single-transaction', $tempArchive) -Database $name
        $timer.Stop()
        Write-Host "Restore duration: $(Format-Duration $timer.Elapsed)."

        $sourceMigrations = @(Invoke-PgQuery $State $postgresId $source $migrationsSql)
        $restoredMigrations = @(Invoke-PgQuery $State $postgresId $name $migrationsSql)
        if (Compare-Lines 'Migration history' $sourceMigrations $restoredMigrations) {
            Write-Host "Migration history identical: $($restoredMigrations.Count) entries (version, checksum, success)."
        } else { $failures += 'migration history' }

        $sourceSchema = Get-SchemaDump $State $postgresId $source
        $restoredSchema = Get-SchemaDump $State $postgresId $name
        if (-not (Compare-Schema $sourceSchema $restoredSchema)) { $failures += 'schema' }

        $sourceTables = @(Invoke-PgQuery $State $postgresId $source $tableSql)
        $restoredTables = @(Invoke-PgQuery $State $postgresId $name $tableSql)
        $rows = ($restoredTables | ForEach-Object { [long] ($_ -split '\|')[1] } | Measure-Object -Sum).Sum
        if (Compare-Lines 'Table rows' $sourceTables $restoredTables) {
            Write-Host "Data identical: $($restoredTables.Count) tables, $rows rows, matching per-table row counts and content digests."
        } else { $failures += 'table data' }

        $sourceSequences = @(Invoke-PgQuery $State $postgresId $source $sequenceSql)
        $restoredSequences = @(Invoke-PgQuery $State $postgresId $name $sequenceSql)
        if (Compare-Lines 'Sequences' $sourceSequences $restoredSequences) {
            Write-Host "Sequences identical: $($restoredSequences.Count)."
        } else { $failures += 'sequences' }

        $identity = @(Invoke-PgQuery $State $postgresId $name 'select current_user, current_database();')
        if (($identity -join "`n") -cne "$($pg.user)|$name") { $failures += 'connectivity' }
        else { Write-Host "Connectivity: authenticated TCP query as role '$($pg.user)' on '$name' passed." }
        if ($pg.port) {
            $url = [UriBuilder]::new($State.credentials.value.database_url)
            $url.Path = "/$name"
            $env:DATABASE_URL = $url.Uri.AbsoluteUri
            try {
                & bun --no-env-file "$PSScriptRoot/postgres-smoke.ts"
                if ($LASTEXITCODE -ne 0) { $failures += 'host connectivity' }
                else { Write-Host "Connectivity: authenticated query through the published port $($pg.host):$($pg.port) passed." }
            } finally { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
        }

        # Application compatibility: every applied migration is a repository
        # migration with the same SHA-384 checksum SQLx records.
        $repository = Get-RepositoryMigrations
        $applied = @($restoredMigrations | ForEach-Object { $parts = $_ -split '\|'; "$($parts[0])|$($parts[1])" })
        $unknown = @($applied | Where-Object { $_ -notin $repository })
        $pending = @($repository | Where-Object { $_ -notin $applied })
        if ($unknown.Count) {
            Write-Host "Restored migrations missing from or changed in the repository: $(@($unknown | ForEach-Object { ($_ -split '\|')[0] }) -join ', ')"
            $failures += 'application compatibility'
        } else {
            Write-Host "Application compatibility: $($applied.Count) applied migrations match crates/database/migrations; $($pending.Count) pending."
        }
    } finally {
        Invoke-Docker exec $postgresId rm -f -- $tempArchive
        if ($created -and -not $Keep) {
            Assert-DisposableDatabase $State $name
            Invoke-Pg psql $postgresId $State @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', "drop database $name with (force)") -Database 'postgres'
            Write-Host "Dropped disposable database '$name'."
        } elseif ($created) {
            Write-Host "Kept disposable database '$name'. Drop it with: drop database $name;"
        }
    }
    $total.Stop()
    if ($failures.Count) { throw "Restore verification failed: $($failures -join ', ')." }
    Write-Host "Restore verification passed in $(Format-Duration $total.Elapsed) total."
    Write-Host 'Row comparisons assume no writes to the source between backup and verification.'
}

# --- Garage --------------------------------------------------------------------

function Get-GarageInventory($State, [string] $Endpoint) {
    $env:VIETSTAR_GARAGE_ACCESS_KEY = $State.credentials.value.garage_access_key
    $env:VIETSTAR_GARAGE_SECRET_KEY = $State.credentials.value.garage_secret_key
    try {
        $json = & bun --no-env-file "$PSScriptRoot/garage-inventory.ts" $Endpoint $State.garage.value.bucket
        if ($LASTEXITCODE -ne 0) { throw "Could not list the Garage bucket at $Endpoint." }
        return , @(($json | Out-String | ConvertFrom-Json -AsHashtable -NoEnumerate) |
            ForEach-Object { $_ } | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    } finally {
        Remove-Item Env:VIETSTAR_GARAGE_ACCESS_KEY, Env:VIETSTAR_GARAGE_SECRET_KEY -ErrorAction SilentlyContinue
    }
}

function Get-GarageSnapshots([string] $MetaVolume) {
    @(Invoke-Docker run --rm @helperArgs -v "${MetaVolume}:/meta:ro" $helperImage -c 'ls -1 /meta/snapshots 2>/dev/null || true')
}

function Get-FileSha256([string] $File) {
    (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Backup-Garage($State, $Containers) {
    $directory = Resolve-UserPath $Path
    Assert-IgnoredPath $directory
    $parent = [IO.Path]::GetDirectoryName($directory)
    Initialize-BackupDirectory $parent
    New-PrivateDirectory $directory
    $garageId = $Containers.garage.Id
    $metaVolume, $dataVolume = "$instance-garage-meta", "$instance-garage-data"
    if (-not @($Containers.garage.Mounts | Where-Object Name -EQ $metaVolume).Count -or
        -not @($Containers.garage.Mounts | Where-Object Name -EQ $dataVolume).Count) {
        throw 'The Garage container does not mount the expected volumes.'
    }
    Write-Host "Backing up Garage container $($State.containers.value.garage) (volumes $metaVolume, $dataVolume) to $directory."
    $timer = [Diagnostics.Stopwatch]::StartNew()

    $before = Get-GarageInventory $State $State.garage.value.endpoint
    # Garage's own online snapshot: a consistent copy of the metadata database.
    $existing = Get-GarageSnapshots $metaVolume
    Invoke-Docker exec $garageId /garage meta snapshot 2>$null | Out-Null
    $snapshot = @(Get-GarageSnapshots $metaVolume | Where-Object { $_ -notin $existing }) | Sort-Object | Select-Object -Last 1
    if (-not $snapshot -or $snapshot -cnotmatch '^[0-9T:Z.-]+$') { throw 'Garage did not report a new metadata snapshot.' }

    # Data blocks are immutable and content-addressed. Blocks the snapshot
    # references were written before it; Garage deletes unreferenced blocks only
    # after a delay of several minutes, so a prompt copy contains all of them.
    $helper = "vietstar-restore-garage-backup-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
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
        foreach ($part in 'meta.tar', 'data.tar') {
            $target = Join-Path $directory $part
            Invoke-Docker cp "${helper}:/out/$part" $target 2>$null | Out-Null
            Protect-PrivateFile $target
        }
    } finally {
        & docker @dockerArgs rm --force $helper 2>$null | Out-Null
    }
    $after = Get-GarageInventory $State $State.garage.value.endpoint
    if (($before -join "`n") -cne ($after -join "`n")) {
        throw 'Bucket objects changed during the backup. Stop the server and worker (quiesce writers) and retry.'
    }
    $timer.Stop()

    $manifest = [ordered] @{
        created = [DateTime]::UtcNow.ToString('o')
        garageImage = $garageImage
        container = $State.containers.value.garage
        bucket = $State.garage.value.bucket
        metadataSnapshot = $snapshot
        files = [ordered] @{
            'meta.tar' = Get-FileSha256 (Join-Path $directory 'meta.tar')
            'data.tar' = Get-FileSha256 (Join-Path $directory 'data.tar')
        }
        objects = @($after | ForEach-Object { $key, $size, $hash = $_ -split '\|'; [ordered] @{ key = $key; size = [long] $size; sha256 = $hash } })
    }
    $manifestFile = Join-Path $directory 'manifest.json'
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestFile -Encoding utf8NoBOM
    Protect-PrivateFile $manifestFile
    $bytes = (Get-ChildItem -LiteralPath $directory -File | Measure-Object Length -Sum).Sum
    Write-Host "Garage backup: $($after.Count) objects, metadata snapshot $snapshot, $(Format-Size $bytes), $(Get-PermissionSummary (Join-Path $directory 'meta.tar')), in $(Format-Duration $timer.Elapsed)."
}

function Test-GarageRestore($State, $Containers) {
    $directory = Resolve-UserPath $Path
    $manifestFile = Join-Path $directory 'manifest.json'
    if (-not (Test-Path -LiteralPath $manifestFile)) { throw "$directory is not a Garage backup (manifest.json missing)." }
    $manifest = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json -AsHashtable
    foreach ($part in 'meta.tar', 'data.tar') {
        if ((Get-FileSha256 (Join-Path $directory $part)) -cne $manifest.files[$part]) { throw "$part does not match the manifest checksum." }
    }
    $expected = @($manifest.objects | ForEach-Object { "$($_.key)|$($_.size)|$($_.sha256)" })
    if ($Port -eq [int] $State.ports.value.garage) { throw 'Choose a -Port different from the live Garage port.' }
    Assert-FreePort '127.0.0.1' $Port

    # Every disposable resource carries this prefix and label; cleanup removes only those.
    $tag = "vietstar-restore-garage-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))"
    $label = "io.vietstar-one.disposable=$tag"
    $volumes = @("$tag-meta", "$tag-data")
    $loader = "$tag-loader"
    Write-Host "Restoring $directory into disposable Garage $tag (volumes $($volumes -join ', '), http://127.0.0.1:$Port)."
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $config = Join-Path ([IO.Path]::GetTempPath()) "$tag.toml"
    try {
        foreach ($volume in $volumes) { Invoke-Docker volume create --label $label $volume | Out-Null }
        Invoke-Docker create --name $loader @helperArgs --label $label -v "$($volumes[0]):/meta" -v "$($volumes[1]):/data" `
            $helperImage -c 'set -eu; tar -xf /tmp/meta.tar -C /meta; tar -xf /tmp/data.tar -C /data' | Out-Null
        foreach ($part in 'meta.tar', 'data.tar') {
            Invoke-Docker cp (Join-Path $directory $part) "${loader}:/tmp/$part" 2>$null | Out-Null
        }
        Invoke-Docker start --attach $loader | Out-Null
        Invoke-Docker rm $loader | Out-Null

        # Fresh RPC secret and admin token: the copy cannot join the live node.
        $env:GARAGE_RPC_SECRET = New-HexSecret
        $env:GARAGE_ADMIN_TOKEN = New-HexSecret
        try {
            Invoke-Docker create --name $tag --label $label --network bridge --memory 192m `
                --publish "127.0.0.1:${Port}:3900" -e GARAGE_RPC_SECRET -e GARAGE_ADMIN_TOKEN -e NO_COLOR=1 `
                -v "$($volumes[0]):/var/lib/garage/meta" -v "$($volumes[1]):/var/lib/garage/data" `
                $garageImage /garage server --single-node | Out-Null
        } finally {
            Remove-Item Env:GARAGE_RPC_SECRET, Env:GARAGE_ADMIN_TOKEN -ErrorAction SilentlyContinue
        }
        $content = (Get-Content -LiteralPath (Join-Path $root 'infra/config/garage/garage.toml') -Raw) -replace "`r`n", "`n"
        [IO.File]::WriteAllText($config, $content)
        Invoke-Docker cp $config "${tag}:/etc/garage.toml" 2>$null | Out-Null
        Invoke-Docker start $tag | Out-Null

        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Seconds 1
            $health = & docker @dockerArgs exec $tag /garage json-api GetClusterHealth 2>$null
            $healthy = $false
            if ($LASTEXITCODE -eq 0) {
                try { $healthy = ($health | Out-String | ConvertFrom-Json).status -eq 'healthy' } catch { $healthy = $false }
            }
            if (-not $healthy -and [DateTime]::UtcNow -gt $deadline) { throw "Disposable Garage $tag did not become healthy." }
        } until ($healthy)

        $restored = Get-GarageInventory $State "http://127.0.0.1:$Port"
        $timer.Stop()
        if (-not (Compare-Lines 'Object inventory' $expected $restored)) {
            throw 'Restored Garage objects differ from the backup manifest.'
        }
        $bytes = ($manifest.objects | ForEach-Object { [long] $_.size } | Measure-Object -Sum).Sum
        Write-Host "Garage restore verified: $($restored.Count) objects ($(Format-Size $bytes)) listed and downloaded with the application key; keys, sizes and SHA-256 match the manifest. Restore took $(Format-Duration $timer.Elapsed)."
    } finally {
        if (Test-Path -LiteralPath $config) { Remove-Item -LiteralPath $config }
        if ($Keep) {
            Write-Host "Kept disposable resources labelled $label."
        } else {
            foreach ($container in @($loader, $tag)) {
                $owner = & docker @dockerArgs container inspect --format "{{index .Config.Labels `"io.vietstar-one.disposable`"}}" $container 2>$null
                if ($LASTEXITCODE -eq 0 -and $owner -ceq $tag) { & docker @dockerArgs rm --force $container 2>$null | Out-Null }
            }
            foreach ($volume in $volumes) {
                $owner = & docker @dockerArgs volume inspect --format "{{index .Labels `"io.vietstar-one.disposable`"}}" $volume 2>$null
                if ($LASTEXITCODE -eq 0 -and $owner -ceq $tag) { & docker @dockerArgs volume rm $volume 2>$null | Out-Null }
            }
            Write-Host "Removed disposable Garage container and volumes $tag."
        }
    }
}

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
    }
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
