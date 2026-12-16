# PostgreSQL backup, restore and verification for local.ps1, dot-sourced by it:
# the functions read the script's parameters and state ($root, $local,
# $instance, ...) and are not meant to be loaded on their own.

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

# Migration history, one row per migration: the legacy SQLx rows (written by the
# Rust release and by .NET releases before RetireRustCompatibility, which drops
# them) as sqlx|version|checksum|success, then the EF Core rows as
# ef|migration id|product version.
$migrationsSql = @'
select to_regclass('public._sqlx_migrations') is not null as has_migrations \gset
\if :has_migrations
select 'sqlx', version, encode(checksum, 'hex'), success from public._sqlx_migrations order by version;
\endif
select to_regclass('public."__EFMigrationsHistory"') is not null as has_ef_migrations \gset
\if :has_ef_migrations
select 'ef', "MigrationId", "ProductVersion" from public."__EFMigrationsHistory" order by "MigrationId";
\endif
'@

# The latest legacy version and the EF Core migration ids in the output of $migrationsSql.
function Split-MigrationRows([string[]] $Rows) {
    $legacy = @($Rows | Where-Object { $_ -like 'sqlx|*' } | ForEach-Object { [long] ($_ -split '\|')[1] })
    [pscustomobject] @{
        LegacyLatest = ($legacy | Measure-Object -Maximum).Maximum ?? 0
        Ef = @($Rows | Where-Object { $_ -like 'ef|*' } | ForEach-Object { ($_ -split '\|')[1] })
    }
}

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

# The EF Core migration ids this checkout knows.
function Get-RepositoryMigrations {
    @(Get-ChildItem -LiteralPath $efMigrations -Filter '*.cs' -File | Where-Object { $_.Name -match '^\d{14}_\w+\.cs$' } |
        Sort-Object Name | ForEach-Object { "ef|$($_.BaseName)" })
}

# The first column of a table's rows in a custom-format archive.
function Get-ArchiveTableKeys([string] $ContainerId, [string] $ContainerArchive, [string] $Table) {
    $script = Invoke-Docker exec $ContainerId pg_restore --data-only "--table=$Table" --file=- $ContainerArchive
    $keys = @()
    $inCopy = $false
    foreach ($line in $script) {
        if ($line -match "^COPY \S*\b$([regex]::Escape($Table))`"? ") { $inCopy = $true; continue }
        if ($inCopy -and $line -eq '\.') { break }
        if ($inCopy) { $keys += ($line -split "`t", 2)[0] }
    }
    return , $keys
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
        # schema back while the migration history claims otherwise.
        $dumpLegacy = @(Get-ArchiveTableKeys $postgresId $tempArchive '_sqlx_migrations' | ForEach-Object { [long] $_ })
        $dumpLatest = ($dumpLegacy | Measure-Object -Maximum).Maximum ?? 0
        $dumpEf = Get-ArchiveTableKeys $postgresId $tempArchive '__EFMigrationsHistory'
        $target = Split-MigrationRows @(Invoke-PgQuery $State $postgresId $database $migrationsSql)
        $newer = @($target.Ef | Where-Object { $_ -cnotin $dumpEf })
        if ($target.LegacyLatest -gt $dumpLatest -or $newer.Count) {
            $what = if ($newer.Count) { "EF Core migrations the dump lacks ($($newer -join ', '))" } else { "legacy migration $($target.LegacyLatest), newer than the dump's latest ($dumpLatest)" }
            throw "Refusing to restore: '$database' has $what. Restore into a disposable database with task db:restore:verify, or recreate the database deliberately."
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
            Write-Host "Migration history identical: $($restoredMigrations.Count) entries (legacy version, checksum, success; EF Core migration id, product version)."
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
                & bun --no-env-file "$scriptsDir/postgres-smoke.ts"
                if ($LASTEXITCODE -ne 0) { $failures += 'host connectivity' }
                else { Write-Host "Connectivity: authenticated query through the published port $($pg.host):$($pg.port) passed." }
            } finally { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
        }

        # Application compatibility: every applied EF Core migration is one this
        # checkout knows. SQLx rows are ignored (RetireRustCompatibility drops
        # them), but a database with only SQLx history is the Rust release's,
        # which this release refuses.
        $repository = Get-RepositoryMigrations
        $applied = @($restoredMigrations | Where-Object { $_ -like 'ef|*' } | ForEach-Object { ($_ -split '\|' | Select-Object -First 2) -join '|' })
        $unknown = @($applied | Where-Object { $_ -notin $repository })
        $pending = @($repository | Where-Object { $_ -notin $applied })
        if (-not $applied.Count -and @($restoredMigrations | Where-Object { $_ -like 'sqlx|*' }).Count) {
            Write-Host 'The restored database was migrated only by the Rust release; this release refuses it (migrate it first with a release from before RetireRustCompatibility).'
            $failures += 'application compatibility'
        } elseif ($unknown.Count) {
            Write-Host "Restored migrations missing from or changed in the repository: $(@($unknown | ForEach-Object { ($_ -split '\|')[1] }) -join ', ')"
            $failures += 'application compatibility'
        } else {
            Write-Host "Application compatibility: $($applied.Count) applied migrations match src/Vietstar.Migrations; $($pending.Count) pending."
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
