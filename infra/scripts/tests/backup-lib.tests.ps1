#Requires -Version 7.4
# Tests infra/scripts/lib/postgres.ps1 and lib/backup.ps1 against a fake
# docker: credentials reach containers by name from this process's
# environment and never on a command line, they are removed again even when
# the call fails, SQL goes through standard input with ON_ERROR_STOP, and a
# dump is copied out of the container as a file instead of through a pipeline.
# Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/common.ps1')
$dockerArgs = @()
$scriptsDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$failures = [Collections.Generic.List[string]]::new()
$passed = 0
$secret = 'S3cret-' + (New-HexSecret 8)

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-True([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }

function Assert-Throws([scriptblock] $Body) {
    try { & $Body } catch { return }
    throw 'expected an error'
}

# The fake records every call (arguments, standard input and the credential
# variables visible to the child) and answers through $script:respond, which
# returns the output and sets the exit code.
$script:calls = [Collections.Generic.List[object]]::new()
$script:respond = { param($Arguments) $global:LASTEXITCODE = 0 }
function docker {
    $stdin = @($input)
    $script:calls.Add([pscustomobject] @{
            Arguments = @($args | ForEach-Object { "$_" })
            Input = $stdin -join "`n"
            PGPASSWORD = $env:PGPASSWORD; POSTGRES_PASSWORD = $env:POSTGRES_PASSWORD
            GarageKey = $env:VIETSTAR_GARAGE_SECRET_KEY; GarageRpc = $env:GARAGE_RPC_SECRET
        })
    & $script:respond $args
}

function Reset-Docker([scriptblock] $Respond = { param($Arguments) $global:LASTEXITCODE = 0 }) {
    $script:calls.Clear()
    $script:respond = $Respond
}

function Assert-NoSecretInArguments {
    foreach ($call in $script:calls) {
        Assert-True (-not ($call.Arguments -join ' ').Contains($secret)) "a credential reached the command line: docker $($call.Arguments -join ' ')"
    }
}

function Assert-EnvironmentCleared {
    foreach ($name in 'PGPASSWORD', 'POSTGRES_PASSWORD', 'VIETSTAR_GARAGE_ACCESS_KEY', 'VIETSTAR_GARAGE_SECRET_KEY', 'GARAGE_RPC_SECRET', 'GARAGE_ADMIN_TOKEN') {
        Assert-True (-not (Test-Path "Env:$name")) "$name is still set"
    }
}

Test-Case 'a client tool gets the password by name and the environment is cleared' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 0; 'out' }
    $output = Invoke-PgTool app vietstar $secret appdb pg_restore @('--clean', '/tmp/x.dump')
    Assert-True ($output -ceq 'out') "output '$output'"
    $call = $script:calls[0]
    Assert-True ($call.PGPASSWORD -ceq $secret) 'the child did not see PGPASSWORD'
    Assert-True (($call.Arguments -join ' ') -ceq 'exec -e PGPASSWORD app pg_restore --no-password --host 127.0.0.1 --username vietstar --dbname appdb --clean /tmp/x.dump') ($call.Arguments -join ' ')
    Assert-NoSecretInArguments
    Assert-EnvironmentCleared
}

Test-Case 'a failing client tool throws and still clears the password' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 1 }
    Assert-Throws { Invoke-PgTool app vietstar $secret appdb psql @('-c', 'select 1') }
    Assert-EnvironmentCleared
}

Test-Case 'SQL goes through standard input with ON_ERROR_STOP and variables; rows come back as one array' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 0; 'only|row'; '' }
    $rows = Invoke-Psql app vietstar $secret appdb "select :'issuer'" @{ issuer = 'https://example.test/realms/x' }
    Assert-True ($rows -is [array] -and $rows.Count -eq 1 -and $rows[0] -ceq 'only|row') "rows: $($rows -join ',')"
    $call = $script:calls[0]
    Assert-True ($call.Input -ceq "select :'issuer'") "stdin: $($call.Input)"
    $line = $call.Arguments -join ' '
    Assert-True ($line -match '-v ON_ERROR_STOP=1' -and $line -match '-v issuer=https://example.test/realms/x' -and $line -match '-f -$') $line
    Assert-NoSecretInArguments
    Assert-EnvironmentCleared
}

Test-Case 'a failing query throws and clears the password' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 3 }
    Assert-Throws { Invoke-Psql app vietstar $secret appdb 'select 1' }
    Assert-EnvironmentCleared
}

Test-Case 'a dump is written inside the container and copied out with docker cp' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 0; if ($Arguments -contains 'mktemp') { "/tmp/vietstar-dump.abc`n" } }
    Save-PgDump app vietstar $secret appdb 'C:/backups/app.dump'
    $lines = @($script:calls | ForEach-Object { $_.Arguments -join ' ' })
    Assert-True ($lines[1] -like '*pg_dump --no-password*--format=custom --file=/tmp/vietstar-dump.abc') $lines[1]
    Assert-True ($lines[2] -ceq 'cp app:/tmp/vietstar-dump.abc C:/backups/app.dump') $lines[2]
    Assert-True ($lines[3] -ceq 'exec app rm -f -- /tmp/vietstar-dump.abc') $lines[3]
    Assert-NoSecretInArguments
    Assert-EnvironmentCleared
}

Test-Case 'a failed dump still removes the temporary file and the password' {
    Reset-Docker { param($Arguments) if ($Arguments -contains 'mktemp') { $global:LASTEXITCODE = 0; '/tmp/vietstar-dump.def' } elseif ($Arguments -contains 'pg_dump') { $global:LASTEXITCODE = 1 } else { $global:LASTEXITCODE = 0 } }
    Assert-Throws { Save-PgDump app vietstar $secret appdb 'C:/backups/app.dump' }
    Assert-True (@($script:calls | Where-Object { ($_.Arguments -join ' ') -ceq 'exec app rm -f -- /tmp/vietstar-dump.def' }).Count -eq 1) 'temporary file left behind'
    Assert-True (-not @($script:calls | Where-Object { $_.Arguments -contains 'cp' })) 'copied a failed dump'
    Assert-EnvironmentCleared
}

Test-Case 'a disposable PostgreSQL gets a generated password by name and its data in memory' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 0; if ($Arguments -contains 'inspect') { '/var/lib/postgresql ' } }
    $password = Start-DisposablePostgres restore-pg disposable=x restore-net 'postgres-image' 384m
    $run = @($script:calls | Where-Object { $_.Arguments[0] -ceq 'run' })[0]
    Assert-True ($run.POSTGRES_PASSWORD -ceq $password -and $password -match '^[0-9a-f]{64}$') 'password not handed over'
    Assert-True (-not ($run.Arguments -join ' ').Contains($password)) 'password on the command line'
    Assert-True (($run.Arguments -join ' ') -match '-e POSTGRES_PASSWORD --mount type=tmpfs,destination=/var/lib/postgresql postgres-image$') ($run.Arguments -join ' ')
    Assert-EnvironmentCleared
}

Test-Case 'the container inventory runs confined and gets the Garage keys by name' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 0; '[{"key":"a/1.bin","size":1,"sha256":"ab"},{"key":"b","size":20,"sha256":"cd"}]' }
    $lines = Get-GarageInventory 'GKaccess' $secret 'vietstar-assets' -Container pod
    Assert-True (($lines -join ',') -ceq 'a/1.bin|1|ab,b|20|cd') ($lines -join ',')
    $call = $script:calls[0]
    Assert-True ($call.GarageKey -ceq $secret) 'the child did not see the secret key'
    $line = $call.Arguments -join ' '
    Assert-True ($line -match '--network container:pod --read-only --cap-drop ALL --user bun' -and $line -match '-e VIETSTAR_GARAGE_SECRET_KEY ' -and
        $line -match [regex]::Escape($pinnedImages.bun) -and $line -match 'http://127\.0\.0\.1:3900 vietstar-assets$') $line
    Assert-NoSecretInArguments
    Assert-EnvironmentCleared
}

Test-Case 'a failed inventory throws and clears the Garage keys' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 1 }
    Assert-Throws { Get-GarageInventory 'GKaccess' $secret 'vietstar-assets' -Container pod }
    Assert-EnvironmentCleared
}

Test-Case 'manifest entries round-trip inventory lines' {
    $entries = ConvertTo-ObjectEntries @('a|1|ab', 'b c|20|cd')
    Assert-True ($entries[1].key -ceq 'b c' -and $entries[1].size -eq 20 -and $entries[1].size -is [long]) 'entry'
    Assert-True (((Get-ObjectLines @{ objects = $entries }) -join ',') -ceq 'a|1|ab,b c|20|cd') 'lines'
    Assert-True ((Get-ObjectLines @{ objects = @() }).Count -eq 0) 'empty manifest'
}

Test-Case 'a disposable Garage gets a fresh RPC secret by name and its loader is removed' {
    Reset-Docker { param($Arguments) $global:LASTEXITCODE = 0; if ($Arguments -contains 'json-api') { '{"status":"healthy"}' } }
    $meta, $data = (New-TemporaryFile).FullName, (New-TemporaryFile).FullName
    try { Start-DisposableGarage restore-x restore-x-garage disposable=x $meta $data @('--network', 'restore-x') }
    finally { Remove-Item -LiteralPath $meta, $data }
    $create = @($script:calls | Where-Object { $_.Arguments[0] -ceq 'create' -and $_.Arguments -contains 'restore-x-garage' })[0]
    Assert-True ($create.GarageRpc -match '^[0-9a-f]{64}$') 'RPC secret not handed over'
    Assert-True (-not ($create.Arguments -join ' ').Contains($create.GarageRpc)) 'RPC secret on the command line'
    Assert-True (($create.Arguments -join ' ') -match [regex]::Escape("--network restore-x --memory 192m -e GARAGE_RPC_SECRET -e GARAGE_ADMIN_TOKEN")) ($create.Arguments -join ' ')
    Assert-True (@($script:calls | Where-Object { ($_.Arguments -join ' ') -ceq 'rm restore-x-loader' }).Count -eq 1) 'loader kept'
    Assert-EnvironmentCleared
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
