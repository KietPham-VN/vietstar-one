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
. (Join-Path $PSScriptRoot '../demo/closed.ps1')
$demoTerraform = Join-Path $PSScriptRoot '../../terraform/environments/demo/main.tf'
. (Join-Path $PSScriptRoot '../demo/network.ps1')

# The engine: $script:held maps an address (the last octet) to the running container that has it.
$fixed = @{ "$prefix-app" = 20; "$prefix-caddy" = 10 }
$wholeSubnet, $reservedRange = @(2, 254), @(129, 254)
function Reset-Engine([int] $Last, [int[]] $Range = $wholeSubnet) { $script:range = $Range; $script:held = @{}; $script:last = $Last; $script:started = [Collections.Generic.List[string]]::new(); $script:stopped = [Collections.Generic.List[string]]::new() }
function Start-Container([string] $Name) {
    if ($script:held.ContainsValue($Name)) { return }
    $address = $fixed[$Name]
    if ($address) {
        if ($script:held.ContainsKey($address)) { throw "IPAM error: requested ip address 172.31.251.$address is already allocated to container $($script:held[$address])" }
    } else {
        $address = $script:last
        do { $address = if ($address -ge $script:range[1] -or $address -lt $script:range[0]) { $script:range[0] } else { $address + 1 } } while ($script:held.ContainsKey($address))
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
    if ("$args" -notlike 'container ls --all *') { throw "unexpected engine call: $args" }
    @((Get-InstanceContainers (Get-AbsentServices)).Values) + $extra
}
function Get-InstanceContainers([string[]] $Without) {
    $ordered = [ordered] @{}
    foreach ($service in Get-ServiceOrder | Where-Object { $_ -cnotin $Without }) { $ordered[$service] = if ($service -eq 'pod') { "$prefix-app" } else { "$prefix-$service" } }
    $ordered
}
function Initialize-Garage($State, [string] $Container) { if (-not $script:held.ContainsValue($Container)) { throw "$Container is not running." } }
$script:sick = @()
function Wait-Healthy([string[]] $Names) { foreach ($name in $Names) { if (-not $script:held.ContainsValue($name)) { throw "$name is not running." }; if ($name -cin $script:sick) { throw "$name did not become ready (unhealthy)." } } }
$ast = [Management.Automation.Language.Parser]::ParseFile($demoScript, [ref] $null, [ref] $null)
foreach ($name in 'Invoke-Start', 'Invoke-Stop') {
    . ([scriptblock]::Create($ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true).Extent.Text))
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

    Test-Case 'a start for a repair leaves Caddy its address wherever the allocator stands, and the application starts after it' {
        Reset-Instance -Standby 'release-a'
        Set-ClosedState 'restore' @{ backup = 'a' } -Changed
        $failed = [Collections.Generic.List[string]]::new()
        try {
            foreach ($last in 1..254) {
                # After a reboot, and with a PostgreSQL that a cut-off version change left on Caddy's address.
                foreach ($taken in $false, $true) {
                    Reset-Engine $last
                    if ($taken) { Start-Container "$prefix-app"; $script:held[10] = "$prefix-postgres" }
                    $said = try { Start-Instance 6>&1 3>&1 } catch { $_.Exception.Message }
                    if ($said -notlike 'PostgreSQL and Garage run; the rest was not started*') { $failed.Add("after .$last, $said") }
                    $running = @($script:held.Values | Sort-Object) -join ' '
                    if ($running -cne "$prefix-app $prefix-garage $prefix-postgres") { $failed.Add("after .$last, $running run") }
                    try { Start-Application (Get-InstanceContainers) } catch { $failed.Add("after .$last, $($_.Exception.Message)") }
                    if ("$($script:held[20]) $($script:held[10])" -cne "$prefix-app $prefix-caddy") { $failed.Add("after .$last, .10 is $($script:held[10])") }
                }
            }
        } finally { Clear-ClosedState }
        Assert-Equal "$($failed.Count) $($failed | Select-Object -First 2)" '0 '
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

    # Issue #151: an unfinished first deployment, whose slot has no container yet.
    Test-Case 'the containers that exist of an unfinished first deployment start in the same order' {
        Reset-Instance
        $complete = @(Get-ServiceOrder)
        $script:settings.release = $null; $script:settings.images = $null
        $script:containers = @()
        Reset-Engine 19
        $said = "$(Invoke-Start 3>&1 6>&1)"
        $exist = @($complete | Where-Object { $_ -notin 'server-green', 'web-green' } | ForEach-Object { if ($_ -eq 'pod') { "$prefix-app" } else { "$prefix-$_" } })
        Assert-Equal "$($script:started)" "$($exist + $extra)"
        if ($said -notmatch "Without a container: $prefix-server-green, $prefix-web-green\." -or $said -match 'is running') { throw "The start said: $said" }
    }

    Test-Case 'a store that does not become healthy is named and passed over by the start of an unfinished first deployment only' {
        $script:sick = "$prefix-postgres", "$prefix-garage"
        try {
            Reset-Instance
            Reset-Engine 19
            Assert-Fails { Invoke-Start 6>&1 } "$prefix-postgres did not become ready*"
            Assert-Equal "$($script:started)" "$prefix-app $prefix-caddy $prefix-postgres $prefix-garage"
            $script:settings.release = $null; $script:settings.images = $null
            Reset-Engine 19
            $said = "$(Invoke-Start 3>&1 6>&1)"
            Assert-Equal "$($script:started)" "$(@((Get-InstanceContainers).Values) + $extra)"
            foreach ($part in "$prefix-postgres is not healthy.", "$prefix-garage is not healthy.", 'repeat the first deployment') { if (-not $said.Contains($part)) { throw "The start does not say '$part': $said" } }
        } finally { $script:sick = @() }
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
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
