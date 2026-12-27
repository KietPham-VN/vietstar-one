# DEV credentials live in the owner-only secrets.json next to the local
# Terraform state (task secrets:sync -- -Environment dev materializes it from
# Doppler), never in Terraform: PostgreSQL and Garage read their own files from
# mounted-secrets/, and the scripts on the host compose connection settings
# here. Needs lib/common.ps1, lib/private-files.ps1 and lib/secret-schema.ps1.

if (-not (Get-Variable localEnvironmentDir -ErrorAction SilentlyContinue)) {
    $localEnvironmentDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../terraform/environments/local'))
}
$localSecretsFile = Join-Path $localEnvironmentDir 'secrets.json'
# Name before Phase 05.4: Terraform loaded it automatically as variables.
$legacyLocalSecretsFile = Join-Path $localEnvironmentDir 'secrets.auto.tfvars.json'
$localSecretDirectoriesFile = Join-Path $localEnvironmentDir 'secret-directories.auto.tfvars.json'

# Moves the secrets file to its current name once; the ACL moves with it.
function Move-LegacyLocalSecrets {
    if (-not (Test-Path -LiteralPath $legacyLocalSecretsFile)) { return }
    if (Test-Path -LiteralPath $localSecretsFile) {
        throw "Both $localSecretsFile and $legacyLocalSecretsFile exist. Keep the one that matches the running stack and move the other to protected storage."
    }
    Move-Item -LiteralPath $legacyLocalSecretsFile -Destination $localSecretsFile
    Write-Host 'Renamed the DEV secrets file to secrets.json: Terraform no longer reads credentials.'
}

function Read-LocalSecrets {
    $file = if (Test-Path -LiteralPath $localSecretsFile) { $localSecretsFile } else { $legacyLocalSecretsFile }
    if (-not (Test-Path -LiteralPath $file)) {
        throw "The DEV secrets file $localSecretsFile is missing. Run task infra:up for a new stack, task secrets:sync -- -Environment dev, or recover it from protected storage."
    }
    $values = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable
    Assert-SecretValues $values 'dev' $file
    $values
}

# Credentials for scripts on the host, shaped like the Terraform output they
# replace; $Postgres is the non-secret 'postgres' output (host, port, database,
# user), and database_url is null while PostgreSQL is not published.
function Get-LocalCredentials($Postgres) {
    $secrets = Read-LocalSecrets
    @{
        postgres_password = $secrets.postgres_password
        database_url = if ($Postgres.port) {
            New-PostgresUrl $Postgres.user $secrets.postgres_password $Postgres.host $Postgres.database $Postgres.port
        }
        garage_access_key = $secrets.garage_access_key
        garage_secret_key = $secrets.garage_secret_key
        garage_admin_token = $secrets.garage_admin_token
    }
}

# Writes the PostgreSQL and Garage credential files and the generated
# variables file naming their directories (paths only).
function Sync-LocalSecretFiles {
    $secrets = Read-LocalSecrets
    $stale = Get-SecretSyncWarning $localSecretsFile
    if ($stale) { Write-Warning $stale }
    $base = Join-Path $localEnvironmentDir 'mounted-secrets'
    # A file inside: the ignore rule names the directory, which may not exist yet.
    Assert-GitIgnoredPath (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path (Join-Path $base 'postgres/postgres_password') '{0} must be Git-ignored before credential files are written there.'
    $directories = Write-MountedSecretFiles $base ([ordered] @{
            postgres = [ordered] @{ postgres_password = $secrets.postgres_password }
            garage = [ordered] @{ rpc_secret = $secrets.garage_rpc_secret; admin_token = $secrets.garage_admin_token }
        })
    foreach ($role in 'postgres', 'garage') { $directories[$role] = ConvertTo-DockerSourcePath $directories[$role] }
    $json = @{ secret_directories = $directories } | ConvertTo-Json
    if (-not (Test-Path -LiteralPath $localSecretDirectoriesFile) -or
        (Get-Content -LiteralPath $localSecretDirectoriesFile -Raw) -cne "$json`n") {
        $temp = "$localSecretDirectoriesFile.$([Guid]::NewGuid().ToString('N')).tmp"
        New-PrivateFile $temp "$json`n"
        Move-Item -LiteralPath $temp -Destination $localSecretDirectoriesFile -Force
    }
}
