# The addresses of an instance network (environments/demo, var.dynamic_range).
# Dot-sourced by demo/runtime.ps1.
#
# The pod and Caddy have fixed addresses in the lower half of the /24. With
# dynamic_range every other container gets one from the upper half; without it
# the engine gives out any free address, that of a fixed container at rest
# included. The range is a property the network is created with: changing the
# setting replaces the network, which Assert-PlanSafety refuses, so an
# instance keeps the setting it was created with until task
# demo:network-migrate (demo/network-migration.ps1) moves it.

# The addresses that containers ask for by name, and which one asks (environments/demo, local.address).
function Get-FixedAddresses {
    $base = (Get-Settings).subnet -replace '\.\d+/24$', ''
    @{ "$base.10" = "$prefix-caddy"; "$base.20" = "$prefix-app" }
}

# For a container that took its address from the engine while Caddy was at rest: PostgreSQL after an upgrade or its
# rollback. Without a dynamic range that can be Caddy's own, and Caddy could not start on the data that was changed.
# One restart asks the engine for another address; where that gives a fixed one again, this stops before the
# application starts. $Next is what to do once the address is free. Not for Garage or a server: they share the pod's
# network and have no address of their own.
function Assert-DynamicAddress([string] $Container, [string] $Next) {
    $fixed = Get-FixedAddresses
    foreach ($attempt in 1, 2) {
        $answer = "$(Invoke-Docker container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' $Container)"
        $addresses = @(-split $answer | Where-Object { $_ })
        if (-not $addresses.Count) { throw "The engine names no address of $Container, so it cannot be compared with the fixed ones. The application was not started. Next: task demo:status, then $Next." }
        $taken = $addresses | Where-Object { $fixed.Contains($_) } | Select-Object -First 1
        if (-not $taken) { return }
        if ($attempt -eq 2) { break }
        Write-Host "$Container was given $taken, the fixed address of $($fixed[$taken]): restarting it once for another one."
        Invoke-Docker restart $Container | Out-Null
        Wait-Healthy @($Container)
    }
    $owner = $fixed[$taken]
    throw "$Container holds $taken, the fixed address of $owner, also after a restart, so $owner could not start. The application was not started. Next: free the address (stop $Container, start $owner, start $Container), then $Next, which compares the addresses again."
}

# The upper half of a /24, as Terraform's cidrsubnet(var.subnet, 1, 1).
function Get-DynamicRange([string] $Subnet) { $Subnet -replace '\.\d+/24$', '.128/25' }

# The instance network as the Terraform state records it; nothing when it was not created yet.
function Get-StateNetwork($Document) {
    $module = @(${Document}?['values']?['root_module']?['child_modules'] | Where-Object { $_ -and $_['address'] -ceq 'module.network' })
    @($module | ForEach-Object { $_['resources'] } | Where-Object { $_ -and $_['type'] -ceq 'docker_network' } | ForEach-Object { $_['values'] }) | Select-Object -First 1
}

# Whether a network was created with a range for the addresses the engine gives out.
function Test-NetworkRange($Network) { [bool] @(${Network}?['ipam_config'] | Where-Object { $_ -and $_['ip_range'] }).Count }

# dynamic_range for the settings init writes for the first time: on, unless the state already records a network
# (its settings file was lost), which keeps what it has.
function Get-InitialDynamicRange {
    $network = Get-StateNetwork (Get-WorkspaceDocument)
    -not $network -or (Test-NetworkRange $network)
}

# What a network migration that is under way or was interrupted left (demo/network-migration.ps1).
function Get-MigrationFile { Join-Path $privateDir 'network-migration.json' }

function Get-MigrationCommand([bool] $Range) { "task demo:network-migrate -- -Instance $Instance$(if (-not $Range) { ' -Off' })" }

# Said before an action that could be taken for the way on: until the migration's own command has ended it, nobody has
# compared the volumes and the database cluster with its record. No refusal: one of these can be the only way out.
# Data that is closed half changed comes first, and its own message names the repair.
function Show-UnfinishedMigration([string] $Name) {
    if ($Name -notin 'up', 'deploy', 'rollback', 'start', 'restart' -or -not (Test-Path -LiteralPath (Get-MigrationFile)) -or (Get-ClosedState)?['changed']) { return }
    $next = try {
        $record = Read-Json (Get-MigrationFile)
        if (-not $record.Contains('to')) { throw 'it names no direction' }
        "Finish it first: $(Get-MigrationCommand $record['to']) checks and changes nothing, and with -ConfirmNetworkReplacement as well it goes on."
    } catch { "Its record $(Get-MigrationFile) cannot be read; how to go on without it: vietstar-docs:demo-runbook#network-migration." }
    Write-Warning "A network migration of instance '$Instance' did not finish. $next"
}

# By the network where the state holds one: the setting alone can be edited, and gives an existing network no range.
function Get-NetworkSummary($Settings) {
    if (Test-Path -LiteralPath (Get-MigrationFile)) {
        $next = try { Get-MigrationCommand (Read-Json (Get-MigrationFile))['to'] } catch { "the record $(Get-MigrationFile) cannot be read ($_)" }
        return "$($Settings.subnet); a network migration did not finish. Next: $next"
    }
    $network = try { Get-StateNetwork (Get-WorkspaceDocument) } catch { $null }
    if ($network -and (Test-NetworkRange $network) -ne [bool] $Settings['dynamic_range']) {
        $has, $asks = if ($Settings['dynamic_range']) { 'without', 'with' } else { 'with', 'without' }
        return "$($Settings.subnet), $has a reserved range for containers without a fixed address, but the settings ask for one $($asks): demo:plan and demo:up refuse to replace the network, and $(Get-MigrationCommand ([bool] $Settings['dynamic_range'])) moves the instance"
    }
    if ($Settings['dynamic_range']) { "$($Settings.subnet); containers without a fixed address get theirs from $(Get-DynamicRange $Settings.subnet)" }
    else { "$($Settings.subnet), without a reserved range for containers without a fixed address" }
}
