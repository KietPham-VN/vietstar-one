#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('init', 'smoke')]
    [string] $Action,

    [string] $Container,
    [string] $DockerContext,
    [object] $Runtime,
    [uri] $Endpoint,
    # Ownership label the container must carry: local (development), demo or candidate.
    [ValidateSet('local', 'demo', 'candidate')]
    [string] $Environment = 'local'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$accessKey = $env:VIETSTAR_GARAGE_ACCESS_KEY
$secretKey = $env:VIETSTAR_GARAGE_SECRET_KEY
if ($accessKey -cnotmatch '^GK[0-9a-f]{32}$' -or $secretKey -cnotmatch '^[0-9a-f]{64}$') {
    throw 'Load the generated Vietstar Garage credentials before running this command.'
}

if ($Action -eq 'smoke') {
    if (-not $Endpoint -or -not $Endpoint.IsAbsoluteUri -or -not $Endpoint.IsLoopback) {
        throw 'A loopback Garage S3 endpoint URL is required.'
    }
    & bun --no-env-file (Join-Path $PSScriptRoot 'garage-smoke.ts') $Endpoint.AbsoluteUri
    if ($LASTEXITCODE -ne 0) {
        throw 'Garage S3 smoke test failed.'
    }
    return
}

if ($Container -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_.-]+$') {
    throw 'A managed Garage container name or ID is required.'
}

$containerExecutable = 'docker'
$dockerArgs = @()
if ($Runtime) {
    $containerExecutable = $Runtime.Executable
    $dockerArgs = $Runtime.Arguments
} elseif ($DockerContext) {
    $dockerArgs = @('--context', $DockerContext)
}
$owner = & $containerExecutable @dockerArgs inspect --type container --format '{{index .Config.Labels "io.vietstar-one.project"}}/{{index .Config.Labels "io.vietstar-one.environment"}}' $Container 2>$null
if ($LASTEXITCODE -ne 0 -or $owner -cne "vietstar-one/$Environment") {
    throw "Garage initialization requires a Vietstar One $Environment container."
}

function Invoke-GarageApi([string] $Operation, [hashtable] $Body = @{}) {
    # Secret-bearing requests use stdin. Avoid echoing CLI output or errors.
    if ($Body.Count -gt 0) {
        $json = $Body | ConvertTo-Json -Depth 5 -Compress
        $response = $json | & $containerExecutable @dockerArgs exec -i $Container /garage json-api $Operation - 2>$null
    } else {
        $response = & $containerExecutable @dockerArgs exec $Container /garage json-api $Operation 2>$null
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Garage Admin API operation $Operation failed. Check the managed Garage container status and logs."
    }
    return ($response -join "`n") | ConvertFrom-Json -AsHashtable
}

$health = Invoke-GarageApi 'GetClusterHealth'
if ($health.status -cne 'healthy' -or $health.storageNodes -ne 1 -or
    $health.partitions -lt 1 -or $health.partitionsAllOk -ne $health.partitions) {
    throw 'Garage requires one healthy storage node with an active single-node layout.'
}

$keyName = 'vietstar-one-application'
$bucketName = 'vietstar-assets'
$keys = @(Invoke-GarageApi 'ListKeys')
if ($keys | Where-Object { $_.name -ceq $keyName -and $_.id -cne $accessKey }) {
    throw 'Garage already contains a different Vietstar application key. Recover the original local credentials.'
}
if (-not ($keys | Where-Object { $_.id -ceq $accessKey })) {
    $null = Invoke-GarageApi 'ImportKey' @{
        accessKeyId = $accessKey
        secretAccessKey = $secretKey
        name = $keyName
    }
}
$key = Invoke-GarageApi 'GetKeyInfo' @{ id = $accessKey; showSecretKey = $true }
if ($key.secretAccessKey -cne $secretKey -or $key.name -cne $keyName -or $key.expired) {
    throw 'Garage application key differs from the configured local credentials. Recover the original credentials.'
}
if ($key.permissions.createBucket) {
    throw 'Garage application key has unexpected bucket-creation permission.'
}

$buckets = @(Invoke-GarageApi 'ListBuckets')
if (-not ($buckets | Where-Object { $_.globalAliases -ccontains $bucketName })) {
    $bucket = Invoke-GarageApi 'CreateBucket' @{ globalAlias = $bucketName }
} else {
    $bucket = Invoke-GarageApi 'GetBucketInfo' @{ globalAlias = $bucketName }
}

if ($key.buckets | Where-Object { $_.id -cne $bucket.id }) {
    throw 'Garage application key has unexpected access to another bucket.'
}
$grant = $bucket.keys | Where-Object { $_.accessKeyId -ceq $accessKey }
if ($grant -and $grant.permissions.owner) {
    throw 'Garage application key has unexpected ownership of the application bucket.'
}
if (-not ($grant -and $grant.permissions.read -and $grant.permissions.write)) {
    $null = Invoke-GarageApi 'AllowBucketKey' @{
        bucketId = $bucket.id
        accessKeyId = $accessKey
        permissions = @{ read = $true; write = $true }
    }
}

Write-Host 'Garage single-node layout is healthy and the application bucket is initialized.'
