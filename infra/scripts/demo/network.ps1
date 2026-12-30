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

function Get-NetworkSummary($Settings) {
    if (Test-Path -LiteralPath (Get-MigrationFile)) { return "$($Settings.subnet); a network migration did not finish: repeat task demo:network-migrate" }
    if ($Settings['dynamic_range']) { "$($Settings.subnet); containers without a fixed address get theirs from $(Get-DynamicRange $Settings.subnet)" }
    else { "$($Settings.subnet), without a reserved range for containers without a fixed address" }
}
