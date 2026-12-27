# PostgreSQL major versions for the operator scripts. Each major version keeps
# its cluster on its own volume (infra/terraform/modules/postgres), so a plan
# that changes the major version would start the stack on an empty database.
# The wrappers refuse such a plan unless the upgrade procedure runs it
# (docs/deployment/postgres-upgrade.md). Dot-sourced by lib/common.ps1.

# Helper containers for volume copies and dumps run the pinned image (cached by
# the postgres module; it has tar and a shell). Memory replaces its declared
# data volume (/var/lib/postgresql since 18), so no anonymous volume is left.
$helperImage = $pinnedImages.postgres
$helperArgs = @('--network', 'none', '--mount', 'type=tmpfs,destination=/var/lib/postgresql', '--entrypoint', 'sh')

# The major version of a postgres image reference: postgres:<major>.<minor>-<variant>
# (optionally @sha256:<digest>) gives <major>; anything else gives $null.
function Get-PostgresMajor([string] $Reference) {
    if ($Reference -match '(?:^|/)postgres:(\d+)[.-]') { return [int] $Matches[1] }
    $null
}

# The PostgreSQL a container runs, from its image's environment (Terraform
# records only the image ID in the container): Major (PG_MAJOR) and Image,
# the postgres:* tag of that image. An image pulled by digest only (the pin)
# may have no such tag; it is named postgres:<PG_VERSION>@<digest>, which
# pulls the same image. $null when the container does not exist.
function Get-ContainerPostgres([string] $Container) {
    $environment = & $containerExecutable @dockerArgs container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $Container 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    $major = @($environment | Where-Object { $_ -match '^PG_MAJOR=(\d+)$' } | ForEach-Object { [int] ($_ -replace '^PG_MAJOR=', '') })[0]
    if ($null -eq $major) { throw "$Container does not run a PostgreSQL image." }
    $id = "$(Invoke-Docker container inspect --format '{{.Image}}' $Container)".Trim()
    $names = @(Invoke-Docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}{{range .RepoDigests}}{{println .}}{{end}}' $id |
        ForEach-Object { "$_".Trim() } | Where-Object { $_ })
    $image = $names | Where-Object { (Get-PostgresMajor $_) -eq $major } | Select-Object -First 1
    $version = $environment | Where-Object { $_ -match '^PG_VERSION=\d' } | ForEach-Object { $_ -replace '^PG_VERSION=', '' } | Select-Object -First 1
    $digest = $names | Where-Object { $_ -match '(?:^|/)postgres@sha256:[0-9a-f]{64}$' } | ForEach-Object { $_ -replace '^.*@', '' } | Select-Object -First 1
    if (-not $image -and $version -and $digest) { $image = "postgres:$version@$digest" }
    @{ Major = $major; Image = $image }
}

# The data volume an image declares (17: /var/lib/postgresql/data,
# 18: /var/lib/postgresql). Disposable containers mount memory there, so no
# anonymous volume is left behind and PostgreSQL 18's check for an unused
# /var/lib/postgresql/data mount does not refuse to start.
function Get-PostgresDataPath([string] $Image) {
    $Image = Resolve-ContainerImage $Image
    & $containerExecutable @dockerArgs image inspect $Image 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { Invoke-Docker pull --quiet $Image | Out-Null }
    $declared = "$(Invoke-Docker image inspect --format '{{range $k, $v := .Config.Volumes}}{{$k}} {{end}}' $Image)".Trim()
    $path = @($declared -split ' ' | Where-Object { $_ })[0]
    if (-not $path) { throw "$Image declares no data volume." }
    $path
}

# The PostgreSQL image change in a Terraform plan (JSON), as before/after
# references, or $null when the plan keeps the image.
function Get-PostgresImageChange($Plan) {
    foreach ($change in @($Plan['resource_changes'])) {
        if (-not $change -or $change.type -ne 'docker_image' -or $change.address -notmatch '(^|\.)module\.postgres\.docker_image\.postgres$') { continue }
        $before = if ($change.change.before) { $change.change.before['name'] } else { $null }
        $after = if ($change.change.after) { $change.change.after['name'] } else { $null }
        if ($before -and $after -and $before -cne $after) { return @{ Before = $before; After = $after } }
    }
    $null
}

# Whether the plan creates the data volume of a major version, that is, the
# volume does not exist (modules/postgres: 17 on docker_volume.data, later
# versions on docker_volume.data_<major>).
function Test-PlanCreatesPostgresVolume($Plan, [int] $Major) {
    $resource = if ($Major -le 17) { 'docker_volume.data' } else { "docker_volume.data_$Major" }
    foreach ($change in @($Plan['resource_changes'])) {
        if ($change -and $change.address -match "(^|\.)module\.postgres\.$([regex]::Escape($resource))$" -and
            ($change.change.actions -join ',') -eq 'create') { return $true }
    }
    $false
}

# Refuses a plan that moves PostgreSQL to another major version, unless the
# upgrade (or its rollback) runs it with -Allow. A minor version change passes,
# and so does a stack whose previous cluster no longer exists: with its volume
# gone there is no data to leave behind (restore a backup afterwards).
function Assert-PostgresMajorPlan($Plan, [switch] $Allow, [string] $Procedure = 'docs/deployment/postgres-upgrade.md') {
    $change = Get-PostgresImageChange $Plan
    if (-not $change) { return }
    $from, $to = (Get-PostgresMajor $change.Before), (Get-PostgresMajor $change.After)
    if ($from -eq $to -or $Allow) { return }
    if ($null -ne $from -and (Test-PlanCreatesPostgresVolume $Plan $from)) {
        Write-Warning "PostgreSQL moves from $($change.Before) to $($change.After): the $from data volume does not exist, so the stack starts on an empty $to cluster. Restore a backup to bring data back."
        return
    }
    throw "The plan would move PostgreSQL from $($change.Before) to $($change.After). A new major version starts on its own, empty data volume: upgrade with the procedure in $Procedure, which copies the data across."
}
