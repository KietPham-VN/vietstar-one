#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('worker', 'status', 'dead-letters', 'replay', 'integration', 'security', 'server', 'admin')]
    [string] $Action,

    [Parameter(Position = 1, ValueFromRemainingArguments)]
    [string[]] $Arguments = @()
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function Get-LocalDatabaseUrl {
    $environment = Join-Path $PSScriptRoot '../terraform/environments/local'
    $raw = & terraform "-chdir=$environment" output -json credentials
    if ($LASTEXITCODE -ne 0) { throw 'Start the local Terraform stack or supply a database URL.' }
    $connection = ($raw | Out-String | ConvertFrom-Json).database_url
    if (-not $connection) { throw 'Publish PostgreSQL on loopback or supply a database URL.' }
    return $connection
}

function Get-TestDatabaseUrl {
    $database = $env:VIETSTAR_TEST_DATABASE_URL
    if (-not $database) {
        # The SQLx test harness creates separate databases. Use the local maintenance database
        # for its bookkeeping so the application's database stays untouched.
        $url = [UriBuilder]::new((Get-LocalDatabaseUrl))
        $url.Path = '/postgres'
        $database = $url.Uri.AbsoluteUri
    }
    return $database
}

switch ($Action) {
    'integration' {
        $env:DATABASE_URL = Get-TestDatabaseUrl
        & cargo test --locked -p vietstar-foundation-tests --features postgres-tests --test foundation
    }
    'security' {
        # Identity and transport security suites, each test in its own database.
        $env:DATABASE_URL = Get-TestDatabaseUrl
        & cargo test --locked -p vietstar-identity --features postgres-tests
        if ($LASTEXITCODE -eq 0) {
            & cargo test --locked -p vietstar-transport-grpc --features postgres-tests
        }
    }
    'server' {
        if (-not $env:DATABASE_URL) { $env:DATABASE_URL = Get-LocalDatabaseUrl }
        # Local Mailpit only accepts loopback SMTP; it is never a production mail provider.
        if (-not $env:VIETSTAR_SMTP_URL) { $env:VIETSTAR_SMTP_URL = 'smtp://127.0.0.1:11025' }
        if (-not $env:VIETSTAR_MAIL_FROM) { $env:VIETSTAR_MAIL_FROM = 'Vietstar One <no-reply@vietstar.test>' }
        if (-not $env:VIETSTAR_APP_BASE_URL) { $env:VIETSTAR_APP_BASE_URL = 'http://localhost:5173' }
        if (-not $env:VIETSTAR_GRPC_REFLECTION) { $env:VIETSTAR_GRPC_REFLECTION = '1' }
        & cargo run --locked -p vietstar-server
    }
    'admin' {
        if (-not $env:DATABASE_URL) { $env:DATABASE_URL = Get-LocalDatabaseUrl }
        # Passwords are prompted for or read from stdin, never passed as arguments.
        & cargo run --locked --quiet -p vietstar-admin -- @Arguments
    }
    default {
        if (-not $env:DATABASE_URL) { $env:DATABASE_URL = Get-LocalDatabaseUrl }
        $workerArguments = switch ($Action) {
            'status' { @('--status') }
            'dead-letters' { @('--dead-letters') }
            # The worker refuses to change the queue unless the operator also passes --confirm.
            'replay' { @('--replay') + $Arguments }
            default { @() }
        }
        & cargo run --locked -p vietstar-worker -- @workerArguments
    }
}
exit $LASTEXITCODE
