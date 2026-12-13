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

function Get-LocalDatabaseUrl {
    $environment = Join-Path $PSScriptRoot '../terraform/environments/local'
    $raw = & terraform "-chdir=$environment" output -json credentials
    if ($LASTEXITCODE -ne 0) { throw 'Start the local Terraform stack or supply a database URL.' }
    $connection = ($raw | Out-String | ConvertFrom-Json).database_url
    if (-not $connection) { throw 'Publish PostgreSQL on loopback or supply a database URL.' }
    return $connection
}

# Garage S3 settings for catalog photographs, from the local Terraform stack.
# Credentials stay in the process environment and never reach the command line.
function Set-LocalGarageEnvironment {
    if ($env:VIETSTAR_S3_ENDPOINT) { return }
    $environment = Join-Path $PSScriptRoot '../terraform/environments/local'
    $garage = & terraform "-chdir=$environment" output -json garage
    if ($LASTEXITCODE -ne 0) { throw 'Start the local Terraform stack or supply VIETSTAR_S3_* settings.' }
    $credentials = & terraform "-chdir=$environment" output -json credentials
    if ($LASTEXITCODE -ne 0) { throw 'Start the local Terraform stack or supply VIETSTAR_S3_* settings.' }
    $garage = $garage | Out-String | ConvertFrom-Json
    $credentials = $credentials | Out-String | ConvertFrom-Json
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
        # The SQLx test harness creates separate databases. Use the local maintenance database
        # for its bookkeeping so the application's database stays untouched.
        $url = [UriBuilder]::new((Get-LocalDatabaseUrl))
        $url.Path = '/postgres'
        $database = $url.Uri.AbsoluteUri
    }
    Write-DatabaseTarget $database $source
    return $database
}

switch ($Action) {
    'integration' {
        $env:DATABASE_URL = Get-TestDatabaseUrl
        & cargo test --locked -p vietstar-foundation-tests --features postgres-tests --test foundation
    }
    'security' {
        # Identity, catalog and transport security suites, each test in its own database.
        $env:DATABASE_URL = Get-TestDatabaseUrl
        foreach ($package in 'vietstar-identity', 'vietstar-catalog', 'vietstar-transport-grpc') {
            & cargo test --locked -p $package --features postgres-tests
            if ($LASTEXITCODE -ne 0) { break }
        }
    }
    'server' {
        Use-ApplicationDatabase
        # Local Mailpit only accepts loopback SMTP; it is never a production mail provider.
        if (-not $env:VIETSTAR_SMTP_URL) { $env:VIETSTAR_SMTP_URL = 'smtp://127.0.0.1:11025' }
        if (-not $env:VIETSTAR_MAIL_FROM) { $env:VIETSTAR_MAIL_FROM = 'Vietstar One <no-reply@vietstar.test>' }
        if (-not $env:VIETSTAR_APP_BASE_URL) { $env:VIETSTAR_APP_BASE_URL = 'http://localhost:5173' }
        if (-not $env:VIETSTAR_GRPC_REFLECTION) { $env:VIETSTAR_GRPC_REFLECTION = '1' }
        Set-LocalGarageEnvironment
        & cargo run --locked -p vietstar-server
    }
    'admin' {
        Use-ApplicationDatabase
        # Passwords are prompted for or read from stdin, never passed as arguments.
        & cargo run --locked --quiet -p vietstar-admin -- @Arguments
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
        & cargo run --locked -p vietstar-worker -- @workerArguments
    }
}
exit $LASTEXITCODE
