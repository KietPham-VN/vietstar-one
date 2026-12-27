#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('worker', 'status', 'dead-letters', 'replay', 'skip', 'adopt-registry', 'integration', 'security', 'server', 'admin')]
    [string] $Action,

    [Parameter(Position = 1, ValueFromRemainingArguments)]
    [string[]] $Arguments = @()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $PSScriptRoot 'lib/common.ps1')
. (Join-Path $PSScriptRoot 'lib/private-files.ps1')
. (Join-Path $PSScriptRoot 'lib/secret-schema.ps1')
. (Join-Path $PSScriptRoot 'lib/container-runtime.ps1')
. (Join-Path $PSScriptRoot 'lib/local-runtime.ps1')

# Application tasks use DATABASE_URL when the shell supplies one and otherwise
# the local Terraform stack. The chosen target (never the credentials) is
# printed to stderr before anything runs, so stdout stays machine-readable.
function Write-DatabaseTarget([string] $Url, [string] $Source) {
    $target = try {
        $uri = [Uri] $Url
        $port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
        "$($uri.Host):$port/$($uri.AbsolutePath.TrimStart('/'))"
    } catch { '<unparseable URL>' }
    [Console]::Error.WriteLine("Database target: $target ($Source)")
}

function Use-ApplicationDatabase {
    if ($env:DATABASE_URL) {
        Write-DatabaseTarget $env:DATABASE_URL 'DATABASE_URL from the environment'
    } else {
        $env:DATABASE_URL = Get-LocalDatabaseUrl
        Write-DatabaseTarget $env:DATABASE_URL 'local Terraform stack'
    }
}

# Non-secret connection settings from the local Terraform stack.
function Get-LocalOutput([string] $Name) {
    $raw = & terraform "-chdir=$localConfigDir" output -json $Name
    if ($LASTEXITCODE -ne 0) { throw 'Start the local Terraform stack or supply the settings in the environment.' }
    $raw | Out-String | ConvertFrom-Json -AsHashtable
}

function Get-LocalDatabaseUrl {
    $connection = (Get-LocalCredentials (Get-LocalOutput postgres)).database_url
    if (-not $connection) { throw 'Publish PostgreSQL on loopback or supply a database URL.' }
    return $connection
}

# Garage S3 settings for catalog photographs, from the local Terraform stack.
# Credentials stay in the process environment and never reach the command line.
function Set-LocalGarageEnvironment {
    if ($env:VIETSTAR_S3_ENDPOINT) { return }
    $garage = Get-LocalOutput garage
    $credentials = Read-LocalSecrets
    $env:VIETSTAR_S3_ENDPOINT = $garage.endpoint
    $env:VIETSTAR_S3_BUCKET = $garage.bucket
    $env:VIETSTAR_S3_REGION = $garage.region
    $env:VIETSTAR_S3_ACCESS_KEY_ID = $credentials.garage_access_key
    $env:VIETSTAR_S3_SECRET_ACCESS_KEY = $credentials.garage_secret_key
}

function Get-TestDatabaseUrl {
    $database = $env:VIETSTAR_TEST_DATABASE_URL
    $source = 'VIETSTAR_TEST_DATABASE_URL; tests create their own databases'
    if (-not $database) {
        $source = 'local Terraform stack maintenance database; tests create their own databases'
        # The test harness (tests/Vietstar.TestSupport) creates and drops separate databases. Use the
        # local maintenance database for that so the application's database stays untouched.
        $url = [UriBuilder]::new((Get-LocalDatabaseUrl))
        $url.Path = '/postgres'
        $database = $url.Uri.AbsoluteUri
    }
    Write-DatabaseTarget $database $source
    return $database
}

# The .NET hosts run from source (dotnet run builds them first). Arguments after
# -- reach the program unchanged; passwords never appear among them.
function Invoke-Project([string] $Project, [string[]] $ProgramArguments = @()) {
    & dotnet run --project (Join-Path $root "src/$Project") -- @ProgramArguments
}

# Every test project of a suite runs, even after a failure; the exit code reports any failure.
function Invoke-TestProjects([string[]] $Projects) {
    if (($Action -eq 'integration' -and -not $env:VIETSTAR_TEST_S3_ENDPOINT) -or
        ($Action -eq 'security' -and -not $env:VIETSTAR_TEST_KEYCLOAK_URL)) {
        $selected = $localRuntime ?? (Resolve-LocalRuntime)
        $env:VIETSTAR_TEST_CONTAINER_RUNTIME = $selected.Name
        if ($selected.Name -eq 'docker') {
            $env:DOCKER_CONTEXT = $null
            $env:DOCKER_HOST = $selected.Endpoint
        } else {
            $env:CONTAINER_HOST = $null
            $env:CONTAINER_CONNECTION = $null
        }
    }
    $failed = @()
    foreach ($project in $Projects) {
        & dotnet test --project (Join-Path $root "tests/$project")
        if ($LASTEXITCODE -ne 0) { $failed += $project }
    }
    if ($failed) { [Console]::Error.WriteLine("Failed: $($failed -join ', ')"); exit 1 }
    exit 0
}

$localRuntime = $null
if ((-not $env:DATABASE_URL -and $Action -notin 'integration', 'security') -or
    ($Action -eq 'server' -and -not $env:VIETSTAR_S3_ENDPOINT) -or
    ($Action -in 'integration', 'security' -and -not $env:VIETSTAR_TEST_DATABASE_URL)) {
    $localRuntime = Resolve-LocalRuntime
    Set-LocalBackend $localRuntime
    . (Join-Path $PSScriptRoot 'lib/local-credentials.ps1')
}

switch ($Action) {
    'integration' {
        # Pipeline, migrations, outbox engine, catalog and operations against PostgreSQL, each test in its own database.
        $env:VIETSTAR_TEST_DATABASE_URL = Get-TestDatabaseUrl
        Invoke-TestProjects @('Vietstar.Foundation.Tests', 'Vietstar.Migrations.Tests', 'Vietstar.Outbox.Tests', 'Vietstar.Catalog.Tests', 'Vietstar.Operations.Tests')
    }
    'security' {
        # Identity, authorization, sessions and transport security against PostgreSQL and a disposable
        # Keycloak container the tests start themselves (or VIETSTAR_TEST_KEYCLOAK_URL; never DEV or DEMO).
        $env:VIETSTAR_TEST_DATABASE_URL = Get-TestDatabaseUrl
        Invoke-TestProjects @('Vietstar.Identity.Tests')
    }
    'server' {
        Use-ApplicationDatabase
        # Without VIETSTAR_OIDC_* the server serves the public RPCs and nobody can sign in: the local
        # stack runs no Keycloak. Staff sign-in is exercised on the candidate stack (task candidate:*).
        if (-not $env:VIETSTAR_GRPC_REFLECTION) { $env:VIETSTAR_GRPC_REFLECTION = '1' }
        Set-LocalGarageEnvironment
        Invoke-Project 'Vietstar.Server'
    }
    'admin' {
        Use-ApplicationDatabase
        # Passwords are read from stdin (--password-stdin) and sent only to Keycloak, never passed as arguments.
        Invoke-Project 'Vietstar.Admin' $Arguments
    }
    default {
        Use-ApplicationDatabase
        # @() keeps a one-element result an array: a bare string would be
        # splatted one character per argument ("- - s t a t u s").
        $workerArguments = @(switch ($Action) {
                'status' { '--status' }
                'dead-letters' { '--dead-letters' }
                # The worker refuses to change the queue unless the operator also passes --confirm.
                'replay' { @('--replay') + $Arguments }
                'skip' { @('--skip') + $Arguments }
                'adopt-registry' { @('--adopt-registry') + $Arguments }
            })
        Invoke-Project 'Vietstar.Worker' $workerArguments
    }
}
exit $LASTEXITCODE
