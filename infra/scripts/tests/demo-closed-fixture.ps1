# The stand-in instance of demo-closed.tests.ps1, which dot-sources it: containers that run or not, PostgreSQL clusters
# by version, Keycloak's database and the objects, each holding the data of one backup, with functions of demo.ps1 and
# its parts that work on it. Each step of an operation can be failed, before or after its effect ($failAt, $failAfter),
# and is held against the record on the disk. Reads $scratch, $Instance, $prefix, $privateDir, $settingsFile,
# $closedFile, $canSyncDirectory and $helperImage. No engine or instance is used.

$dataServices = 'pod', 'postgres', 'garage'
$applicationServices = 'caddy', 'keycloak', 'server', 'worker', 'web'
$extra = 'mailpit', 'cloudflared'
$secret = 'synthetic-password-0123456789'
$backupB = Join-Path $scratch 'backups/B'

# A healthy instance on PostgreSQL $Major with data A; backup B holds other data.
function Reset-World([int] $Major = 18) {
    Remove-Item -LiteralPath $privateDir -Recurse -Force -ErrorAction Ignore
    $null = New-Item -ItemType Directory -Path $privateDir -Force
    $settings = @{ images = @{ backend = 'backend:a' } }
    if ($Major -ne 18) { $settings.postgres_image = "cluster-image:$Major" }
    [IO.File]::WriteAllText($settingsFile, ($settings | ConvertTo-Json))
    $script:world = @{ major = $Major; clusters = @{ $Major = 'A' }; keycloak = 'A'; objects = 'A'; gone = $false; running = [Collections.Generic.HashSet[string]]::new([string[]] ($dataServices + $applicationServices + $extra)) }
    Remove-Item -LiteralPath (Join-Path $scratch 'backups') -Recurse -Force -ErrorAction Ignore
    $script:backups = @{}
    New-StandInBackup $backupB @{ database = 'B'; keycloak = 'B'; objects = 'B' }
    $script:history, $script:doubt = @(), $null
    $script:steps = [Collections.Generic.List[string]]::new()
    $script:failAt, $script:failAfter, $script:copied, $script:durable = 0, $false, $null, ''
}
# The record that a power loss leaves for certain: what the directory held when it was last flushed.
function sync([string] $Directory) {
    if ($Directory -cne $privateDir) { throw "flushed $Directory" }
    $script:durable = if (Test-Path -LiteralPath $closedFile) { Get-Content -LiteralPath $closedFile -Raw } else { '' }
    $global:LASTEXITCODE = 0
}
# One backup's data throughout, on the PostgreSQL version that the settings name.
function New-StandInBackup([string] $File, $Data) { $null = New-Item -ItemType File -Path $File -Force; $script:backups[$File] = $Data }
function Test-Whole { $world.major -eq (Get-PostgresMajor ((Get-Settings)['postgres_image'] ?? $helperImage)) -and $world.clusters[$world.major] -ceq $world.keycloak -and $world.keycloak -ceq $world.objects }
# Everything runs, the containers outside the service order too.
function Test-Open { -not @($applicationServices + $extra | Where-Object { -not $world.running.Contains($_) }).Count }

# What a crash at this moment would leave must be recorded already.
function Assert-Recorded([string] $Step) {
    $closed = Get-ClosedState
    if (-not (Test-Whole) -and -not ($closed -and $closed.changed)) { throw "INVARIANT: the data is half changed at '$Step', and the record does not say so." }
    if ($canSyncDirectory -and -not (Test-Whole) -and $durable -notmatch '"changed": true') { throw "INVARIANT: the data is half changed at '$Step', and a power loss could leave a record that does not say so." }
    # The repair of half-changed data drops what the application writes. Where no directory is flushed the record never says less.
    if ($canSyncDirectory -and (($closed -and $closed.changed) -or $durable -match '"changed": true') -and @('server', 'worker', 'keycloak' | Where-Object { $world.running.Contains($_) }).Count) { throw "INVARIANT: the application runs at '$Step' on data that the record calls half changed, or would after a power loss." }
    if (-not (Test-Open) -and -not $closed) { throw "INVARIANT: the application is closed at '$Step', and there is no record." }
}
# One step of an operation: fails when its turn has come, before or after its effect.
function Step([string] $Label, [scriptblock] $Effect = {}) {
    $steps.Add($Label)
    Assert-Recorded $Label
    $fails = $steps.Count -eq $failAt
    if ($fails -and -not $failAfter) { throw "injected before $Label" }
    & $Effect
    Assert-Recorded $Label
    if ($fails) { throw "injected after $Label" }
}
function Assert-Running([string[]] $Names) { foreach ($name in $Names) { if (-not $world.running.Contains($name)) { throw "$name is not running." } } }

function Invoke-Docker {
    $call = "$args".Replace("$prefix-", '')
    # PostgreSQL's address and the fixed ones (demo/network.ps1); its own cases are in demo-start-order.tests.ps1.
    if ($call -like 'container inspect --format *IPAddress* postgres') { Step 'address'; return '172.31.251.30' }
    if ($call -match '^stop (\S+)$') { $name = $Matches[1]; Step $call { $null = $world.running.Remove($name) }; return }
    if ($call -match '^start (\S+)$') { $name = $Matches[1]; Step $call { $null = $world.running.Add($name) }; return }
    if ($call -match '^cp (.+)[\\/](database|keycloak)\.dump ') { $script:copied = $backups[$Matches[1]]; return }
    if ($call -match '^cp (.+)[\\/]garage-(meta|data)\.tar ') { $script:copied = $backups[$Matches[1]]; return }
    # The loader empties the volumes, then unpacks the metadata, then the blocks. A cut leaves no objects, metadata
    # that Garage does not start on, or objects that are listed and cannot be read.
    if ($call -like 'start --attach *') {
        foreach ($state in 'empty', 'broken', 'partial', $script:copied.objects) { Step "load $state" { $world.objects = $state } }
        return
    }
    if ($call -notmatch '^(create|rm|exec) ') { throw "unexpected engine call: $call" }
}
function Invoke-Pg($State, [string] $Container, [string[]] $Arguments, [string] $Database = 'app') {
    Assert-Running 'postgres'
    if ($Arguments[0] -cne 'pg_restore') { throw "unexpected client call: $Arguments" }
    Step "pg_restore $Database" { if ($Database -eq 'keycloak') { $world.keycloak = $script:copied.keycloak } else { $world.clusters[$world.major] = $script:copied.database } }
}
function Get-FixedAddresses { @{ '172.31.251.10' = "$prefix-caddy"; '172.31.251.20' = "$prefix-app" } }
function Get-DatabaseFingerprint { Assert-Running 'postgres'; Step 'fingerprint'; $world.clusters[$world.major] }
function Get-InstanceInventory { Assert-Running 'pod', 'garage'; if ($world.objects -in 'broken', 'partial') { throw 'Could not list the Garage bucket' }; Step 'inventory'; , @("object of $($world.objects)") }
function Get-ObjectLines($Manifest) { , @("object of $($Manifest.data.objects)") }
function Invoke-Backup([string] $Label) {
    Assert-Running $dataServices
    Step "backup $Label"
    # The dumps come first: they are what a backup leaves that cannot read the objects.
    $name = Join-Path $scratch "backups/$Label-$($backups.Count)"
    $script:backupDirectory = "$name.partial"
    $null = New-Item -ItemType File -Path (Join-Path $backupDirectory 'database.dump') -Force
    $null = Get-InstanceInventory
    Remove-Item -LiteralPath $backupDirectory -Recurse
    New-StandInBackup $name @{ database = $world.clusters[$world.major]; keycloak = $world.keycloak; objects = $world.objects }
    $name
}
function Open-Backup([string] $Source) { if (-not $backups[$Source]) { throw "$Source is not a DEMO backup." }; $Source }
function Assert-BackupFiles([string] $Directory) { @{ instance = $prefix; latestMigration = 'm'; bucket = 'b'; objects = @(); files = @{ 'database.dump' = ''; 'keycloak.dump' = ''; 'garage-meta.tar' = ''; 'garage-data.tar' = '' }; data = $backups[$Directory] } }
function Test-BackupStaged { Step 'staged' }
function Resolve-UserPath([string] $Value) { $Value }
function Resolve-ContainerImage([string] $Reference) { $Reference }
function Assert-Initialized { if (-not (Test-Path -LiteralPath $settingsFile)) { throw 'not initialized' } }
function Get-Settings { Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json -AsHashtable }
function Get-State { @{ credentials = @{ value = @{ postgres_password = $secret } } } }
function Get-ContainerState([string] $Name) { if ($Name -ceq "$prefix-postgres" -and $world.gone) { 'absent' } else { 'running' } }
function Get-InstanceContainers([string[]] $Without) { if ($world.gone -and 'postgres' -cnotin $Without) { throw 'podman container inspect failed (exit 125)' }; $all = [ordered] @{}; foreach ($name in 'pod', 'caddy', 'postgres', 'garage', 'keycloak', 'server', 'worker', 'web' | Where-Object { $_ -cnotin $Without }) { $all[$name] = $name }; $all }
function Get-ApplicationServices([switch] $Reverse) { if ($Reverse) { $applicationServices } else { $applicationServices[0, 4, 3, 2, 1] } }
function Wait-Healthy([string[]] $Names) { Step 'healthy' { Assert-Running $Names; if ('garage' -cin $Names -and $world.objects -ceq 'broken') { throw 'garage did not become ready' } } }
function Initialize-Garage { Step 'garage' { Assert-Running 'garage' } }
function Test-Admin { Assert-Running 'postgres'; Step 'admin'; $true }
function Invoke-Smoke { Step 'smoke' { if (-not (Test-Open)) { throw 'smoke failed' } } }
function Add-DemoHistory([string] $Reference, [string] $Kind, [string] $Backup, [hashtable] $Extra) { Step 'history' { $script:history += , (@{ action = $Kind; backup = $Backup } + $Extra) } }
function Get-DemoHistory { $history }
function Read-DemoHistory { [pscustomobject] @{ Entries = @($history); Cuts = @(); Doubt = $doubt } }
function Get-PostgresMajor([string] $Reference) { [int] ($Reference -split ':')[1] }
function Get-ContainerPostgres { [pscustomobject] @{ Image = "cluster-image:$($world.major)"; Major = $world.major } }
function Assert-OnlyApplicationDatabase { Assert-Running 'postgres' }
function Assert-EmptyVolume { if ($world.clusters.ContainsKey(18)) { throw 'already holds a cluster' } }
# Another major version runs on its own cluster, an empty one the first time.
function Switch-PostgresImage {
    # Terraform removes the container and creates the other one: a cut between leaves none.
    Step 'remove postgres' { $world.gone = $true; $null = $world.running.Remove('postgres') }
    Step 'create postgres' {
        $world.gone = $false
        $world.major = Get-PostgresMajor ((Get-Settings)['postgres_image'] ?? $helperImage)
        if (-not $world.clusters.ContainsKey($world.major)) { $world.clusters[$world.major] = 'empty' }
        $null = $world.running.Add('postgres')
    }
}
function Invoke-ExtraContainers([string] $Verb) { foreach ($name in $extra) { Invoke-Docker $Verb $name }; $extra }
function Invoke-Stop { foreach ($name in (Get-InstanceContainers).Values) { Invoke-Docker stop $name } }
function Invoke-Start { foreach ($name in (Get-InstanceContainers).Values) { Invoke-Docker start $name }; Wait-Healthy (@((Get-InstanceContainers).Values) + @(Invoke-ExtraContainers start)) }
