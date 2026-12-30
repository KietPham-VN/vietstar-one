# Which engine holds a DEMO instance, and how sure an action must be of it.
# Dot-sourced by demo/runtime.ps1; reads demo.ps1's $Instance, $prefix,
# $privateDir, $demoDir, $runtime and $ConfirmEngineReplaced.
#
# The runtime record names a family, docker or podman, not an engine: two
# Docker contexts reach two engines. What ties an instance to one engine is
# its Terraform state, which records the IDs of the network and containers it
# created. Those IDs are random, so the engine that knows one of them is the
# engine that holds the instance, whatever endpoint or alias reaches it, and
# an engine that knows none is another engine, or one that was replaced.
# Volumes are known by name only, which another engine can repeat: they are
# never proof.

$runtimeUnverified = $null

# What an action can do to the instance (vietstar-docs:demo-runbook#container-runtime):
#   read         shows or checks; the Tailscale actions, which change the
#                host's Tailscale and no engine object, are here too.
#   new          init of an instance that does not exist yet (Test-DemoInitialized).
#   persist      init of an existing instance: it rewrites the settings and may
#                write the runtime record or new credentials.
#   change       starts, stops, creates or replaces the instance's containers
#                or its network, or writes its data.
#   recovery     rollback: returns to a release that ran before.
#   destructive  deletes or overwrites data: remove-instance, restore and the
#                PostgreSQL major upgrade and its rollback.
# read and new run on the selected engine as it is. Every other class runs
# only on the engine the Terraform state proves (Assert-EngineOwnership). An
# action nobody classified counts as a change.
function Get-ActionImpact([string] $Action) {
    if ($Action -eq 'init') { return $(if (Test-DemoInitialized) { 'persist' } else { 'new' }) }
    if ($Action -in 'validate', 'plan', 'status', 'outputs', 'logs', 'history', 'migrate-status', 'smoke', 'image-build' -or $Action.StartsWith('tailscale-')) { return 'read' }
    if ($Action -in 'remove-instance', 'restore', 'postgres-upgrade', 'postgres-rollback') { return 'destructive' }
    if ($Action -eq 'rollback') { return 'recovery' }
    'change'
}

function Invoke-TerraformCapture([string[]] $Arguments, [string] $Workspace) {
    if ($Workspace) { $env:TF_WORKSPACE = $Workspace }
    try { Invoke-NativeCapture terraform (@("-chdir=$demoDir") + $Arguments) }
    finally { if ($Workspace) { Remove-Item Env:TF_WORKSPACE -ErrorAction SilentlyContinue } }
}

function Assert-TerraformResult($Result, [string] $What) {
    if ($Result.ExitCode -ne 0) { throw "$What failed (exit $($Result.ExitCode)): $((@($Result.Errors) + @($Result.Output)) -join ' ')" }
}

function Get-TerraformWorkspaces {
    $list = Invoke-TerraformCapture @('workspace', 'list')
    Assert-TerraformResult $list 'terraform workspace list'
    @($list.Output | ForEach-Object { "$_".Trim(' ', '*') } | Where-Object { $_ })
}

# The instance's state as terraform show -json prints it; null without a workspace.
function Get-WorkspaceDocument {
    if ($Instance -cnotin @(Get-TerraformWorkspaces)) { return $null }
    $state = Invoke-TerraformCapture @('show', '-json') $Instance
    Assert-TerraformResult $state "terraform show in workspace $Instance"
    ($state.Output -join [Environment]::NewLine) | ConvertFrom-Json -AsHashtable -Depth 64
}

# The engine objects a state records: containers and networks by ID, volumes by name.
function Get-StateObjects($Document) {
    $kinds = @{ docker_container = 'container'; docker_network = 'network'; docker_volume = 'volume' }
    $modules = [Collections.Generic.Queue[object]]::new()
    if ($Document -and $Document['values'] -and $Document['values']['root_module']) { $modules.Enqueue($Document['values']['root_module']) }
    while ($modules.Count) {
        $module = $modules.Dequeue()
        foreach ($resource in @($module['resources'])) {
            if (-not $resource -or $resource['mode'] -cne 'managed' -or -not $kinds.ContainsKey("$($resource['type'])")) { continue }
            $kind = $kinds[$resource['type']]
            $id = "$($resource['values'][$(if ($kind -eq 'volume') { 'name' } else { 'id' })])"
            if ($id) { [pscustomobject] @{ Kind = $kind; Id = $id; Name = "$($resource['values']['name'])" } }
        }
        foreach ($child in @($module['child_modules'])) { if ($child) { $modules.Enqueue($child) } }
    }
}

# Every container and network ID and volume name of the selected engine. A
# list that fails is no answer: the caller must not read it as "none".
function Get-EngineObjects {
    $queries = [ordered] @{
        container = @('container', 'ls', '--all', '--no-trunc', '--format', '{{.ID}}')
        network = @('network', 'ls', '--no-trunc', '--format', '{{.ID}}')
        volume = @('volume', 'ls', '--format', '{{.Name}}')
    }
    $engine = @{}
    foreach ($kind in $queries.Keys) {
        $list = $queries[$kind]
        try { $engine[$kind] = @(Invoke-Docker @list | ForEach-Object { "$_".Trim() } | Where-Object { $_ }) }
        catch { throw "Could not list the $($kind)s of $($runtime.Name) at $($runtime.Endpoint), so it cannot be shown to hold instance '$Instance': $($_.Exception.Message)" }
    }
    $engine
}

# remove-instance records each object it deleted, so that a retry can tell
# "removed by the earlier attempt" from "never on this engine".
function Get-RemovalJournalFile { Join-Path $privateDir 'removal.json' }

function Read-RemovalJournal {
    $file = Get-RemovalJournalFile
    if (-not (Test-Path -LiteralPath $file)) { return @() }
    @((Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable)['removed'] | Where-Object { $_ })
}

function Add-RemovalJournal([string] $Id) {
    if (Test-Path -LiteralPath $privateDir) { Write-PrivateJson (Get-RemovalJournalFile) ([ordered] @{ removed = @(Read-RemovalJournal) + $Id }) }
}

# Sorts the state's objects: Proof (a container or network the engine knows
# by ID), Present (those and volumes it knows by name), Removed (recorded by
# an earlier removal) and Missing (neither).
function Get-OwnershipEvidence($Objects, $Engine, [string[]] $Removed = @()) {
    $evidence = @{ Proof = @(); Present = @(); Removed = @(); Missing = @() }
    foreach ($object in @($Objects)) {
        if ($object.Id -cin @($Engine[$object.Kind])) {
            $evidence.Present += $object
            if ($object.Kind -ne 'volume') { $evidence.Proof += $object }
        } elseif ($object.Id -cin $Removed) { $evidence.Removed += $object }
        else { $evidence.Missing += $object }
    }
    $evidence
}

# Stops an action that would run on an engine the instance's state does not
# describe. $Objects are the state's (Get-StateObjects). -Removal also accepts
# a state whose every object an earlier removal deleted. An instance without
# state has nothing to compare: it passes, unless its runtime was a guess
# (Select-ContainerRuntime), which only a state can confirm. Returns what
# the decision rests on: none (no state), proven, removed or confirmed.
function Assert-EngineOwnership($Objects, [switch] $Removal) {
    $Objects = @($Objects | Where-Object { $_ })
    # Volumes are recorded by name, which every engine's instance of this name shares: a state with
    # nothing else (a first apply that stopped at the network) proves no engine, like no state.
    if (-not @($Objects | Where-Object Kind -ne 'volume').Count) {
        if ($script:runtimeUnverified) {
            throw "$script:runtimeUnverified The instance has no Terraform state that would show which engine holds it. Refusing to act on a guess: set VIETSTAR_CONTAINER_RUNTIME=$($runtime.Name) if $($runtime.Name) holds the instance."
        }
        return 'none'
    }
    $evidence = Get-OwnershipEvidence $Objects (Get-EngineObjects) (Read-RemovalJournal)
    if ($evidence.Proof.Count) {
        if ($script:runtimeUnverified) { Write-Host "Instance '$Instance' is on $($runtime.Name): it holds $($evidence.Proof.Count) of the objects in the Terraform state." }
        return 'proven'
    }
    if ($Removal -and -not $evidence.Missing.Count) { return 'removed' }
    $summary = "$($runtime.Name) at $($runtime.Endpoint) holds none of the $($Objects.Count) objects that the Terraform state of instance '$Instance' records ($((@($Objects | Where-Object Kind -ne 'volume' | Select-Object -First 3 | ForEach-Object { "$($_.Kind) $($_.Name)" }) + '...') -join ', '))"
    if ($ConfirmEngineReplaced) { Write-Warning "$summary. Continuing because of -ConfirmEngineReplaced: the state's objects are treated as gone."; return 'confirmed' }
    throw "$summary. Another engine may hold them: a different Docker context or host, or the other runtime. Select that engine and repeat. If this engine was replaced or reset and the objects are gone for good, repeat with -ConfirmEngineReplaced (vietstar-docs:demo-runbook#engine-ownership)."
}

function Assert-InstanceEngine { $null = Assert-EngineOwnership @(Get-StateObjects (Get-WorkspaceDocument)) }

# After the state backend is connected: init and remove-instance check for themselves.
function Assert-ActionEngine([string] $Action) {
    if ((Get-ActionImpact $Action) -in 'read', 'new' -or $Action -in 'init', 'remove-instance') { return }
    Assert-InstanceEngine
}
