# PostgreSQL client calls inside a PostgreSQL container, shared by the operator
# scripts (local.ps1, candidate.ps1, demo.ps1). Dot-sourced by lib/common.ps1;
# Invoke-Docker reads the calling script's $dockerArgs.
#
# The password reaches the client as PGPASSWORD: it is set in this process's
# environment, handed to `docker exec` by name (-e PGPASSWORD) and removed
# again, even after a failure. It never appears on a command line. Every call
# connects over TCP to 127.0.0.1 inside the container, so it authenticates
# like the application does.

# Runs a PostgreSQL client tool (psql, pg_dump, pg_restore) as $User on
# $Database; throws when it exits non-zero and returns its standard output.
function Invoke-PgTool([string] $Container, [string] $User, [string] $Password, [string] $Database, [string] $Tool, [string[]] $Arguments = @()) {
    $env:PGPASSWORD = $Password
    try {
        Invoke-Docker exec -e PGPASSWORD $Container $Tool --no-password --host 127.0.0.1 --username $User --dbname $Database @Arguments
    } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

# Runs SQL read from standard input (psql expands :'name' variables only
# there, never in -c) with ON_ERROR_STOP, and returns the non-empty rows as one
# array, the fields unaligned and separated by '|'. $Variables are psql
# variables (-v name=value): names and identifiers, never credentials.
function Invoke-Psql([string] $Container, [string] $User, [string] $Password, [string] $Database, [string] $Sql, [hashtable] $Variables = @{}) {
    $options = @('-X', '-A', '-t', '-q', '-F', '|', '-v', 'ON_ERROR_STOP=1')
    foreach ($name in $Variables.Keys) { $options += @('-v', "$name=$($Variables[$name])") }
    $env:PGPASSWORD = $Password
    try {
        $rows = $Sql | & $containerExecutable @dockerArgs exec -i -e PGPASSWORD $Container psql @options --no-password --host 127.0.0.1 --username $User --dbname $Database -f -
        if ($LASTEXITCODE -ne 0) { throw "psql on $Database failed (exit $LASTEXITCODE)." }
        , @($rows | Where-Object { $_ -ne '' })
    } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

# Writes a custom-format dump of $Database to $File. pg_dump writes it to a
# temporary file inside the container and docker cp copies it out, so the
# binary archive never passes through a PowerShell pipeline. The caller owns
# the permissions of $File (an owner-only directory).
function Save-PgDump([string] $Container, [string] $User, [string] $Password, [string] $Database, [string] $File) {
    $temp = "$(Invoke-Docker exec $Container mktemp /tmp/vietstar-dump.XXXXXXXX)".Trim()
    try {
        Invoke-PgTool $Container $User $Password $Database pg_dump @('--format=custom', "--file=$temp") | Out-Null
        Invoke-Docker cp "${Container}:$temp" $File 2>$null | Out-Null
    } finally { Invoke-Docker exec $Container rm -f '--' $temp | Out-Null }
}

# Starts a throwaway PostgreSQL ($Image) on $Network with its data directory
# in memory, so nothing outlives the container, and a random superuser
# password passed by name. Waits until it accepts TCP connections and returns
# the password. The caller removes the container (it carries $Label).
function Start-DisposablePostgres([string] $Name, [string] $Label, [string] $Network, [string] $Image, [string] $Memory) {
    $superuserSecret = New-HexSecret
    # The data directory is the image's declared volume (17 and 18 differ).
    $dataPath = Get-PostgresDataPath $Image
    $env:POSTGRES_PASSWORD = $superuserSecret
    try {
        Invoke-Docker run --detach --name $Name --label $Label --network $Network --memory $Memory -e POSTGRES_PASSWORD `
            --mount "type=tmpfs,destination=$dataPath" (Resolve-ContainerImage $Image) | Out-Null
    } finally { Remove-Item Env:POSTGRES_PASSWORD -ErrorAction SilentlyContinue }
    # TCP readiness: the image's first-start initialisation listens on the socket only.
    Wait-Until { & $containerExecutable @dockerArgs exec $Name pg_isready -U postgres -h 127.0.0.1 2>$null | Out-Null; $LASTEXITCODE -eq 0 } 'Disposable PostgreSQL'
    $superuserSecret
}

# Restores a custom-format dump into a new database of a disposable
# PostgreSQL, as its superuser, in one transaction, without the original
# owners and grants.
function Restore-DisposableDatabase([string] $Container, [string] $Dump, [string] $Database) {
    Invoke-Docker cp $Dump "${Container}:/tmp/$Database.dump" 2>$null | Out-Null
    Invoke-Docker exec $Container createdb -U postgres $Database | Out-Null
    Invoke-Docker exec $Container pg_restore -U postgres --no-owner --no-acl --exit-on-error --single-transaction -d $Database "/tmp/$Database.dump" | Out-Null
}
