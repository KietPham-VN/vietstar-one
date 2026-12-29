#Requires -Version 7.4
# Tests that the containers with a fixed address start before every container that takes its address from the
# engine, and that Caddy still stops first (infra/scripts/demo/slots.ps1, Get-ServiceOrder and Get-StopOrder;
# demo.ps1, Invoke-Start and Invoke-Stop): rootless Podman hands out the
# address after the last one it gave, the fixed address of a container at rest included, and the container that
# asks for that address then cannot start. The engine here is a stand-in that allocates as Podman 6.2 with
# Netavark was measured to (2 to 254 in rising order, wrapping, skipping what is held; an address is held only
# while its container runs), out of the whole subnet or, with a dynamic range (demo/network.ps1), out of its upper
# half only. The fixture is demo-switch-fixture.ps1. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot 'demo-switch-fixture.ps1')
$demoScript = Join-Path $PSScriptRoot '../demo.ps1'
$demoTerraform = Join-Path $PSScriptRoot '../../terraform/environments/demo/main.tf'
. (Join-Path $PSScriptRoot '../demo/network.ps1')
. (Join-Path $PSScriptRoot '../demo/postgres-upgrade.ps1')

# The engine: $script:held maps an address (the last octet) to the running container that has it.
$fixed = @{ "$prefix-app" = 20; "$prefix-caddy" = 10 }
$wholeSubnet, $reservedRange = @(2, 254), @(129, 254)
function Reset-Engine([int] $Last, [int[]] $Range = $wholeSubnet) { $script:range = $Range; $script:held = @{}; $script:last = $Last; $script:started = [Collections.Generic.List[string]]::new(); $script:stopped = [Collections.Generic.List[string]]::new(); $script:restarted = [Collections.Generic.List[string]]::new(); $script:stuck = 0 }
function Start-Container([string] $Name) {
    if ($script:held.ContainsValue($Name)) { return }
    $address = $fixed[$Name]
    if ($address) {
        if ($script:held.ContainsKey($address)) { throw "IPAM error: requested ip address 172.31.251.$address is already allocated to container $($script:held[$address])" }
    } else {
        $address = $script:last
        do { $address = if ($address -ge $script:range[1] -or $address -lt $script:range[0]) { $script:range[0] } else { $address + 1 } } while ($script:held.ContainsKey($address))
        # An engine that gives the same address out again, whatever was held before.
        if ($script:stuck -and -not $script:held.ContainsKey($script:stuck)) { $address = $script:stuck }
        $script:last = $address
    }
    $script:held[$address] = $Name
    $script:started.Add($Name)
}
function Stop-Container([string] $Name) { $script:stopped.Add($Name); foreach ($address in @($script:held.Keys | Where-Object { $script:held[$_] -ceq $Name })) { $script:held.Remove($address) } }
$extra = "$prefix-mailpit", "$prefix-cloudflared"
function Invoke-Docker {
    if ($args[0] -eq 'start') { Start-Container $args[1]; return }
    if ($args[0] -eq 'stop') { Stop-Container $args[1]; return }
    if ($args[0] -eq 'restart') { $script:restarted.Add($args[1]); Stop-Container $args[1]; Start-Container $args[1]; return }
    if ($args[0] -in 'cp', 'exec') { return }
    if ("$args" -like 'container inspect --format *IPAddress*') {
        $asked = $args[-1]
        return @($script:held.Keys | Where-Object { $script:held[$_] -ceq $asked } | ForEach-Object { "172.31.251.$_" })
    }
    if ("$args" -notlike 'container ls --all *') { throw "unexpected engine call: $args" }
    @((Get-InstanceContainers).Values) + $extra
}
function Get-InstanceContainers {
    $ordered = [ordered] @{}
    foreach ($service in Get-ServiceOrder) { $ordered[$service] = if ($service -eq 'pod') { "$prefix-app" } else { "$prefix-$service" } }
    $ordered
}
function Initialize-Garage($State, [string] $Container) { if (-not $script:held.ContainsValue($Container)) { throw "$Container is not running." } }
function Wait-Healthy([string[]] $Names) { foreach ($name in $Names) { if (-not $script:held.ContainsValue($name)) { throw "$name is not running." } } }
$ast = [Management.Automation.Language.Parser]::ParseFile($demoScript, [ref] $null, [ref] $null)
foreach ($name in 'Invoke-Start', 'Invoke-Stop') {
    . ([scriptblock]::Create($ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true).Extent.Text))
}

# The PostgreSQL upgrade and its rollback around that engine: Terraform's targeted apply replaces the container, the
# operator CLI runs in one that takes and leaves an address, and what moves or checks the data succeeds.
$settingsFile, $ConfirmUpgrade = (Join-Path $scratch 'settings.tfvars.json'), $true
$containerExecutable = 'Invoke-Docker'
function Invoke-Plan([switch] $Apply, [string[]] $Targets) {
    Assert-Equal "$Apply $Targets" 'True module.postgres'
    Stop-Container "$prefix-postgres"; Start-Container "$prefix-postgres"
}
function Test-Admin { Start-Container 'operator-cli'; Stop-Container 'operator-cli'; $true }
# As in common.tests.ps1: versions of this test, not image pins (scripts/fitness/images.ts).
$pg = 'postgres'
function Get-ContainerPostgres { @{ Major = 17; Image = "${pg}:17.12-alpine3.24" } }
function Assert-OnlyApplicationDatabase { $script:calls.Add('one database') }
function Assert-EmptyVolume { $script:calls.Add('empty volume') }
function New-RestoreWork { Join-Path $scratch 'work' }
function Open-Backup { $scratch }
function Assert-BackupFiles { @{} }
function Test-BackupStaged { $script:calls.Add('staged') }
function Get-DatabaseFingerprint { 'same' }
function Invoke-Pg { $script:calls.Add('restored') }
function Add-DemoHistory([string] $Reference, [string] $Kind) { $script:history.Add(@{ action = $Kind; postgres_from = "${pg}:17.12-alpine3.24"; postgres_to = "${pg}:18.7-alpine3.24" }) }

# A running instance whose last PostgreSQL change is an upgrade, with the allocator at $Last; then the action.
function Invoke-PostgresAction([string] $Name, [int] $Last, [int[]] $Range = $wholeSubnet, [int] $Stuck = 0) {
    Reset-Instance -Standby 'release-a'
    $script:settings.subnet = '172.31.251.0/24'
    $script:history.Add(@{ action = 'postgres-upgrade'; postgres_from = "${pg}:17.12-alpine3.24"; postgres_to = "${pg}:18.7-alpine3.24" })
    Reset-Engine 1 $Range
    $null = Invoke-Start 6>&1
    $script:last, $script:stuck = $Last, $Stuck
    $script:started.Clear()
    $script:thrown = ''
    try { $null = & $Name 3>&1 6>&1 } catch { $script:thrown = $_.Exception.Message }
}

try {
    $null = New-Item -ItemType Directory -Path $scratch

    Test-Case 'the containers Terraform gives a fixed address are the first to start, and Caddy is still the first to stop' {
        # Every top-level block of the DEMO environment that sets ipv4_address, by its header.
        $blocks = [regex]::Matches((Get-Content -LiteralPath $demoTerraform -Raw), '(?ms)^(?<header>(?:resource|module) [^\n{]+)\{.*?^\}')
        $withAddress = @($blocks | Where-Object { $_.Value -match '(?m)^\s*ipv4_address\s*=' } | ForEach-Object { $_.Groups['header'].Value.Trim() })
        Assert-Equal ($withAddress -join ', ') 'resource "docker_container" "pod", module "caddy"'
        # Each of them is one of local.address, which the network refuses inside its dynamic range (modules/network).
        $named = @([regex]::Matches((Get-Content -LiteralPath $demoTerraform -Raw), '(?m)^\s*ipv4_address\s*=\s*(\S+)') | ForEach-Object { $_.Groups[1].Value })
        Assert-Equal ($named -join ', ') 'local.address.server, local.address.caddy'
        Reset-Instance -Standby 'release-a'
        Assert-Equal (@(Get-ServiceOrder)[0..1] -join ',') 'pod,caddy'
        # Restore and the PostgreSQL upgrade stop the services that use the data and start them again: Caddy first.
        Assert-Equal ((Get-ApplicationServices -Reverse) -join ',') 'caddy,keycloak,server-blue,server-green,worker,web-blue,web-green'
        # A stop takes no address: Caddy stops first, so the requests in flight finish while the services behind it run.
        Assert-Equal ((Get-ApplicationServices) -join ',') 'caddy,web-green,web-blue,worker,server-green,server-blue,keycloak'
        Reset-Engine 1
        $null = Invoke-Start 6>&1
        $null = Invoke-Stop 6>&1
        Assert-Equal "$($script:stopped -join ' ') | $($script:held.Count)" "$(@($extra + @('caddy', 'web-green', 'web-blue', 'worker', 'server-green', 'server-blue', 'keycloak', 'garage', 'postgres', 'app' | ForEach-Object { "$prefix-$_" })) -join ' ') | 0"
    }

    Test-Case 'task demo:start succeeds wherever the allocator stands, and every fixed address goes to its container' {
        Reset-Instance -Standby 'release-a'
        $failed = [Collections.Generic.List[string]]::new()
        foreach ($last in 1..254) {
            Reset-Engine $last
            try { $null = Invoke-Start 6>&1 } catch { $failed.Add("after .$last, $($_.Exception.Message)"); continue }
            if ("$($script:held[20]) $($script:held[10])" -cne "$prefix-app $prefix-caddy") { $failed.Add("after .$last, .20 is $($script:held[20]) and .10 is $($script:held[10])") }
            if ($script:held.Count -ne (Get-InstanceContainers).Count + $extra.Count) { $failed.Add("after .$last, $($script:held.Count) containers run") }
        }
        Assert-Equal "$($failed.Count) $($failed | Select-Object -First 2)" '0 '
        # The case that was seen (R45): the allocator stood at .19, PostgreSQL started first and took the pod's .20.
        Reset-Engine 19
        $null = Invoke-Start 6>&1
        Assert-Equal "$($script:started[0..2])" "$prefix-app $prefix-caddy $prefix-postgres"
        Assert-Equal "$($script:held[20]) $($script:held[21])" "$prefix-app $prefix-postgres"
    }

    # Without the order: the engine or Terraform decides it after a restart or a replacement (issue #152).
    Test-Case 'with a dynamic range the containers start in any order, wherever the allocator stands; without it they do not' {
        Reset-Instance -Standby 'release-a'
        $names = @((Get-InstanceContainers).Values)
        $worst = @($names | Where-Object { -not $fixed.Contains($_) }) + @($fixed.Keys)
        $failures = @{ whole = 0; reserved = 0 }
        foreach ($last in 1..254) {
            foreach ($kind in 'whole', 'reserved') {
                Reset-Engine $last $(if ($kind -eq 'whole') { $wholeSubnet } else { $reservedRange })
                try { foreach ($name in $worst) { Start-Container $name } } catch { $failures[$kind]++; continue }
                if ($kind -eq 'whole') { continue }
                $low = @($script:held.Keys | Where-Object { $_ -lt 128 } | Sort-Object)
                Assert-Equal "after .$($last): $($low -join ',')" "after .$($last): 10,20"
            }
        }
        Assert-Equal "reserved $($failures.reserved), whole $($failures.whole -gt 0)" 'reserved 0, whole True'
        Assert-Equal (Get-DynamicRange '172.31.251.0/24') '172.31.251.128/25'
    }

    Test-Case 'the services that use the data start again after a restore wherever the allocator stands' {
        Reset-Instance -Standby 'release-a'
        $containers = Get-InstanceContainers
        $failed = [Collections.Generic.List[string]]::new()
        foreach ($last in 1..254) {
            Reset-Engine 1
            $null = Invoke-Start 6>&1
            foreach ($service in @(Get-ApplicationServices)) { Invoke-Docker stop $containers[$service] }
            $script:last = $last
            try { foreach ($service in @(Get-ApplicationServices -Reverse)) { Invoke-Docker start $containers[$service] } } catch { $failed.Add("after .$last, $($_.Exception.Message)") }
        }
        Assert-Equal "$($failed.Count) $($failed | Select-Object -First 2)" '0 '
    }

    Test-Case 'the fixed addresses the scripts compare with are the ones Terraform gives out' {
        Reset-Instance
        $script:settings.subnet = '172.31.251.0/24'
        $terraform = Get-Content -LiteralPath $demoTerraform -Raw
        $declared = @{}
        foreach ($name in 'caddy', 'server') { $declared[$name] = [regex]::Match($terraform, "(?m)^\s*$name\s*=\s*cidrhost\(var\.subnet, (\d+)\)").Groups[1].Value }
        $addresses = Get-FixedAddresses
        Assert-Equal "$($addresses.Count) $($addresses["172.31.251.$($declared.caddy)"]) $($addresses["172.31.251.$($declared.server)"])" "2 $prefix-caddy $prefix-app"
    }

    # PostgreSQL is replaced while Caddy is at rest: the engine can give it Caddy's address (issue #153).
    Test-Case 'the PostgreSQL upgrade and its rollback end with Caddy on its address wherever the allocator stands' {
        foreach ($action in 'Invoke-PostgresUpgrade', 'Invoke-PostgresRollback') {
            $failed, $moved = [Collections.Generic.List[string]]::new(), 0
            foreach ($last in 1..254) {
                Invoke-PostgresAction $action $last
                if ($script:thrown) { $failed.Add("after .$last, $($script:thrown)"); continue }
                if ("$($script:held[10]) $($script:held[20])" -cne "$prefix-caddy $prefix-app") { $failed.Add("after .$last, .10 is $($script:held[10])") }
                if ($script:restarted.Count) { $moved++; Assert-Equal "$($script:restarted)" "$prefix-postgres" }
            }
            Assert-Equal "$action $($failed.Count) $($failed | Select-Object -First 2)" "$action 0 "
            if (-not $moved) { throw "$($action): no position gave PostgreSQL Caddy's address, so nothing was tested." }
        }
    }

    Test-Case 'without a conflict the upgrade and the rollback stop and start what they did before, in the same order' {
        $services = 'caddy', 'keycloak', 'server-blue', 'server-green', 'worker', 'web-blue', 'web-green' | ForEach-Object { "$prefix-$_" }
        $expected = @("$prefix-postgres", 'operator-cli') + $services
        foreach ($action in 'Invoke-PostgresUpgrade', 'Invoke-PostgresRollback') {
            Invoke-PostgresAction $action 100
            Assert-Equal "$($script:thrown)|$($script:started -join ' ')|$($script:restarted.Count)" "|$($expected -join ' ')|0"
        }
    }

    Test-Case 'a conflict that a restart does not clear stops both before the application starts and names the container and the address' {
        foreach ($action in 'Invoke-PostgresUpgrade', 'Invoke-PostgresRollback') {
            Invoke-PostgresAction $action 100 -Stuck 10
            Assert-Equal $script:thrown "$prefix-postgres holds 172.31.251.10, the fixed address of $prefix-caddy, also after a restart, so $prefix-caddy could not start. The application was not started."
            Assert-Equal "$($script:started -join ' ')|$($script:restarted)" "$prefix-postgres $prefix-postgres|$prefix-postgres"
            Assert-Equal ($script:calls -contains 'restored') $false
        }
    }

    Test-Case 'with a dynamic range the PostgreSQL address is never a fixed one' {
        foreach ($action in 'Invoke-PostgresUpgrade', 'Invoke-PostgresRollback') {
            foreach ($last in 1..254) {
                Invoke-PostgresAction $action $last $reservedRange
                Assert-Equal "after .$($last): $($script:thrown)|$($script:restarted.Count)|$($script:held[10])" "after .$($last): |0|$prefix-caddy"
            }
        }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
