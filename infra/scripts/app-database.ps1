#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('worker', 'status', 'dead-letters', 'replay', 'integration')]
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

if ($Action -eq 'integration') {
    $database = $env:VIETSTAR_TEST_DATABASE_URL
    if (-not $database) {
        # The SQLx test harness creates separate databases. Use the local maintenance database
        # for its bookkeeping so the application's database stays untouched.
        $url = [UriBuilder]::new((Get-LocalDatabaseUrl))
        $url.Path = '/postgres'
        $database = $url.Uri.AbsoluteUri
    }
    $env:DATABASE_URL = $database
    & cargo test --locked -p vietstar-foundation-tests --features postgres-tests --test foundation
} else {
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
exit $LASTEXITCODE
