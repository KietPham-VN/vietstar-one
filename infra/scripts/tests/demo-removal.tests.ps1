#Requires -Version 7.4
# Tests removing a verification instance (infra/scripts/demo/removal.ps1)
# against an in-memory engine and Terraform: the preflight refuses before
# anything is deleted, deletion goes by ID, and a failed workspace deletion
# keeps the private state for a retry. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo removal $([Guid]::NewGuid().ToString('N'))"
$Instance = 'verify'
$purpose = 'verify'
$prefix = 'vietstar-one-demo-verify'
$privateDir = Join-Path $scratch 'verify'
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$demoDir = Join-Path $scratch 'terraform'
$ConfirmRemove = $true
$ConfirmEngineReplaced = $false
$runtime = [pscustomobject] @{ Name = 'docker'; Endpoint = 'unix:///run/other.sock' }
$script:runtimeUnverified = $null
. (Join-Path $PSScriptRoot '../demo/ownership.ps1')
. (Join-Path $PSScriptRoot '../demo/removal.ps1')
. (Join-Path $PSScriptRoot '../demo/hardening.ps1')

$owned = @{ 'io.vietstar-one.instance' = $prefix; 'io.vietstar-one.purpose' = 'verify' }
function New-Container([string] $Id, [string] $Name, [string] $NetworkMode = 'bridge', $Labels = $owned, $Mounts = @(), $Networks = @{}) {
    @{ Id = $Id; Name = "/$Name"; NetworkMode = $NetworkMode; Labels = $Labels; Mounts = $Mounts; Networks = $Networks }
}
# The instance as both engines show it: a pod, containers joining it, a volume and a network.
function New-Inventory {
    @{
        Containers = @(
            New-Container 'a1b2c3d4e5f6a7b8c9d0' "$prefix-app" "$prefix-network" -Networks @{ "$prefix-network" = @{} }
            New-Container 'ffff0000aaaa1111' "$prefix-garage" 'container:a1b2c3d4e5f6a7b8c9d0' -Mounts @(@{ Type = 'volume'; Name = "$prefix-garage-data" })
            New-Container 'eeee1111bbbb2222' "$prefix-server-blue" 'container:a1b2c3d4e5f6'
            New-Container 'dddd2222cccc3333' "$prefix-caddy" 'bridge' -Networks @{ "$prefix-network" = @{} }
            New-Container '123412341234aaaa' 'vietstar-candidate-app' 'bridge' @{ 'io.vietstar-one.instance' = 'vietstar-candidate' } @(@{ Type = 'volume'; Name = 'vietstar-candidate-data' }) @{ 'vietstar-candidate-network' = @{} }
            New-Container '432143214321bbbb' 'vietstar-candidate-server' 'container:123412341234' @{ 'io.vietstar-one.instance' = 'vietstar-candidate' }
            New-Container '555566667777cccc' "$prefix-x-app" 'bridge' @{ 'io.vietstar-one.instance' = "$prefix-x"; 'io.vietstar-one.purpose' = 'verify' }
        )
        Volumes = @(@{ Id = "$prefix-garage-data"; Name = "$prefix-garage-data"; Labels = $owned }, @{ Id = 'vietstar-candidate-data'; Name = 'vietstar-candidate-data'; Labels = $null })
        Networks = @(@{ Id = 'net0000aaaa'; Name = "$prefix-network"; Labels = $owned }, @{ Id = 'net1111bbbb'; Name = 'podman'; Labels = $null })
    }
}

# The engine and Terraform the removal talks to, recording every deletion.
$script:inventory = $null
$script:deleted = [Collections.Generic.List[string]]::new()
$script:workspaces = [Collections.Generic.List[string]]::new()
$script:failDelete = $false
$script:stateJson = '{}'
function Get-RemovalInventory { $script:inventory }
function Connect-StateBackend { }
$script:engineDown = $false
$script:failRemove = ''
function Invoke-Docker {
    $kind, $verb = $args[0], $args[1]
    if ($script:engineDown) { throw 'Cannot connect to the Docker daemon at unix:///run/other.sock.' }
    if ($verb -eq 'ls') { return @($script:inventory[@{ container = 'Containers'; network = 'Networks'; volume = 'Volumes' }[$kind]] | ForEach-Object { $_['Id'] }) }
    $target = if ($kind -eq 'rm') { $args[2] } elseif ($verb -eq 'rm') { $args[2] }
    if ($target) {
        if ($target -ceq $script:failRemove) { throw "$target is in use" }
        $script:deleted.Add("$(if ($kind -eq 'rm') { 'container' } else { $kind }) $target")
        # Gone from the engine, as a retry will find it.
        foreach ($list in 'Containers', 'Volumes', 'Networks') { $script:inventory[$list] = @($script:inventory[$list] | Where-Object { $_['Id'] -cne $target }) }
        return
    }
    $id = $args[4]
    $all = @($script:inventory.Containers) + @($script:inventory.Volumes) + @($script:inventory.Networks)
    $object = $all | Where-Object { $_['Id'] -ceq $id } | Select-Object -First 1
    if ($object) { $object['Labels'] | ConvertTo-Json -Compress } else { 'null' }
}
function terraform {
    $rest = @($args | Select-Object -Skip 1)
    $global:LASTEXITCODE = 0
    switch -Wildcard ($rest -join ' ') {
        'workspace list' { '* default'; foreach ($name in $script:workspaces) { "  $name" } }
        'show -json' { $script:stateJson }
        'workspace select default' { }
        'workspace delete*' {
            if ($script:failDelete) { 'Error: Error acquiring the state lock'; $global:LASTEXITCODE = 1; return }
            $script:deleted.Add("workspace $($rest -join ' ')")
            $null = $script:workspaces.Remove($rest[-1])
        }
        default { throw "unexpected terraform $rest" }
    }
}
# What Terraform created: the IDs its state records are the engine's.
$provisioned = @{ values = @{ root_module = @{
            resources = @(@{ type = 'docker_network'; mode = 'managed'; values = @{ id = 'net0000aaaa'; name = "$prefix-network" } }
                @{ type = 'docker_volume'; mode = 'managed'; values = @{ id = "$prefix-garage-data"; name = "$prefix-garage-data" } })
            child_modules = @(@{ resources = @(
                        @{ type = 'docker_container'; mode = 'managed'; values = @{ id = 'a1b2c3d4e5f6a7b8c9d0'; name = "$prefix-app" } }
                        @{ type = 'docker_container'; mode = 'managed'; values = @{ id = 'ffff0000aaaa1111'; name = "$prefix-garage" } }
                        @{ type = 'docker_container'; mode = 'managed'; values = @{ id = 'eeee1111bbbb2222'; name = "$prefix-server-blue" } }
                        @{ type = 'docker_container'; mode = 'managed'; values = @{ id = 'dddd2222cccc3333'; name = "$prefix-caddy" } }
                        @{ type = 'docker_image'; mode = 'managed'; values = @{ id = 'sha256:1234'; name = 'caddy' } }) })
        } } } | ConvertTo-Json -Depth 10 -Compress
$emptyEngine = @{ Containers = @(); Volumes = @(); Networks = @() }
function Write-PrivateJson([string] $File, $Value) { Set-Content -LiteralPath $File -Value ($Value | ConvertTo-Json -Depth 10) }
function Reset-Instance([string] $State = $provisioned) {
    $script:engineDown = $false; $script:failRemove = ''
    if (Test-Path -LiteralPath $privateDir) { Remove-Item -LiteralPath $privateDir -Recurse -Force }
    $script:inventory = New-Inventory
    $script:deleted.Clear()
    $script:workspaces.Clear(); $script:workspaces.Add('verify'); $script:workspaces.Add('other')
    $script:failDelete = $false
    $script:stateJson = $State
    $null = New-Item -ItemType Directory -Path $privateDir -Force
    Set-Content -LiteralPath $settingsFile -Value (@{ name_prefix = $prefix; instance_purpose = 'verify' } | ConvertTo-Json)
    Set-Content -LiteralPath (Join-Path $privateDir 'runtime.json') -Value '{"runtime":"podman"}'
}
# A refusal deletes no container, volume, network or workspace, keeps the private state and announces no removal.
function Assert-Refused([scriptblock] $Change, [string] $Pattern) {
    Reset-Instance
    & $Change
    $workspaces = $script:workspaces -join ','
    $said = [Collections.Generic.List[string]]::new()
    Assert-Fails { Invoke-RemoveInstance *>&1 | ForEach-Object { $said.Add("$_") } } $Pattern
    Assert-Equal $script:deleted.Count 0
    foreach ($file in 'runtime.json', 'settings.tfvars.json') { if (-not (Test-Path -LiteralPath (Join-Path $privateDir $file))) { throw "The private state lost $file." } }
    Assert-Equal ($script:workspaces -join ',') $workspaces
    if ($said | Where-Object { $_ -like 'Removed *' -or $_ -like '* removed.' }) { throw "A removal was announced: $said" }
}
# Another engine's instance of the same name: the same names and labels, other IDs.
function Get-Namesake([string[]] $Kinds) {
    $all = New-Inventory
    $engine = $emptyEngine.Clone()
    foreach ($kind in $Kinds) { $engine[$kind] = @($all[$kind] | Where-Object { $_['Labels'] -and $_['Labels']['io.vietstar-one.instance'] -ceq $prefix }) }
    $engine
}

try {
    Test-Case 'an isolated instance is removed by ID, dependents first, then its workspace and private state' {
        Reset-Instance
        Invoke-RemoveInstance *> $null
        $containers = @($script:deleted | Where-Object { $_ -like 'container *' })
        Assert-Equal $containers.Count 4
        if ([array]::IndexOf($containers, 'container a1b2c3d4e5f6a7b8c9d0') -lt [array]::IndexOf($containers, 'container ffff0000aaaa1111') -or
            [array]::IndexOf($containers, 'container a1b2c3d4e5f6a7b8c9d0') -lt [array]::IndexOf($containers, 'container eeee1111bbbb2222')) { throw "Pod removed too early: $containers" }
        Assert-Equal (@($script:deleted | Select-Object -Skip 4) -join '|') "volume $prefix-garage-data|network net0000aaaa|workspace workspace delete -force verify"
        Assert-Equal ($script:workspaces -join ',') 'other'
        if (Test-Path -LiteralPath $privateDir) { throw 'The private state was kept.' }
    }

    Test-Case 'an instance that was initialized and never provisioned is removed without force or confirmation' {
        Reset-Instance '{"format_version":"1.0"}'
        $script:inventory = $emptyEngine.Clone()
        Invoke-RemoveInstance *> $null
        Assert-Equal ($script:deleted -join '|') 'workspace workspace delete verify'
        if (Test-Path -LiteralPath $privateDir) { throw 'The private state was kept.' }
    }

    Test-Case 'labels alone do not prove ownership: without a state, labelled objects refuse the removal' {
        $pattern = "*no Terraform state that proves docker at unix:///run/other.sock holds it*object(s) with its labels*-ConfirmEngineReplaced*"
        # The workspace is gone (a removal was interrupted before the private state) and the engine is another one.
        foreach ($kind in 'Containers', 'Volumes', 'Networks') {
            Assert-Refused { $script:workspaces.Remove('verify') | Out-Null; $script:inventory = Get-Namesake $kind } $pattern
        }
        # The same, with the finished record of that removal still in the private state.
        Assert-Refused {
            $script:workspaces.Remove('verify') | Out-Null
            $script:inventory = Get-Namesake 'Containers', 'Volumes', 'Networks'
            Set-Content -LiteralPath (Join-Path $privateDir 'removal.json') -Value '{"removed":["a1b2c3d4e5f6a7b8c9d0","ffff0000aaaa1111","eeee1111bbbb2222","dddd2222cccc3333","vietstar-one-demo-verify-garage-data","net0000aaaa"]}'
        } $pattern
        # An empty state proves as little as a missing one.
        Assert-Refused { $script:stateJson = '{"format_version":"1.0"}' } $pattern
    }

    Test-Case 'objects without a state are removed once the operator confirms they are the instance''s' {
        Reset-Instance
        $script:workspaces.Remove('verify') | Out-Null
        $ConfirmEngineReplaced = $true
        Invoke-RemoveInstance *> $null
        Assert-Equal @($script:deleted | Where-Object { $_ -like 'container *' }).Count 4
        Assert-Equal @($script:deleted | Where-Object { $_ -like 'workspace *' }).Count 0
        if (Test-Path -LiteralPath $privateDir) { throw 'The private state was kept.' }
    }

    Test-Case 'an unrelated container attached to the instance network refuses the removal' {
        Assert-Refused { $script:inventory.Containers += New-Container '9999aaaa0000' 'debug-shell' 'bridge' $null -Networks @{ "$prefix-network" = @{} } } '*debug-shell, which is not part of it, is attached to network vietstar-one-demo-verify-network*'
    }

    Test-Case 'an unrelated stopped container mounting an instance volume refuses the removal' {
        Assert-Refused { $script:inventory.Containers += (New-Container '9999aaaa0001' 'old-probe' 'none' $null @(@{ Type = 'volume'; Name = "$prefix-garage-data" })) + @{ State = 'exited' } } '*old-probe, which is not part of it, mounts volume vietstar-one-demo-verify-garage-data*'
    }

    Test-Case 'an unrelated container joining an instance namespace refuses the removal, by name, ID or short ID' {
        foreach ($mode in "container:$prefix-app", 'container:a1b2c3d4e5f6a7b8c9d0', 'container:a1b2c3d4e5f6') {
            Assert-Refused { $script:inventory.Containers += New-Container '9999aaaa0002' 'joiner' $mode $null } '*joiner, which is not part of it, joins a namespace of*'
        }
        # Not only the network namespace: a debugger in a member's PID, IPC or UTS namespace too.
        foreach ($kind in 'PidMode', 'IpcMode', 'UtsMode') {
            Assert-Refused { $script:inventory.Containers += (New-Container '9999aaaa0003' 'debugger' 'bridge' $null) + @{ $kind = "container:$prefix-app" } } '*debugger, which is not part of it, joins a namespace of*'
        }
    }

    Test-Case 'a name that only starts like an instance container is not a dependency' {
        Reset-Instance
        $script:inventory.Containers += New-Container '9999aaaa0003' 'other' "container:$prefix-ap" $null
        Invoke-RemoveInstance *> $null
        Assert-Equal @($script:deleted | Where-Object { $_ -like 'container *' }).Count 4
    }

    Test-Case 'an object named like the instance without its labels refuses the removal' {
        Assert-Refused { $script:inventory.Volumes += @{ Id = "$prefix-stray"; Name = "$prefix-stray"; Labels = $null } } "*$prefix-stray is named like it but has no io.vietstar-one.instance label*"
        Assert-Refused { $script:inventory.Containers += New-Container '9999aaaa0004' "$prefix-manual" 'bridge' @{} } "*$prefix-manual is named like it*"
    }

    Test-Case 'an object labelled for the instance with another purpose refuses the removal' {
        Assert-Refused { $script:inventory.Networks[0].Labels = @{ 'io.vietstar-one.instance' = $prefix; 'io.vietstar-one.purpose' = 'demo' } } "*$prefix-network carries its instance label with purpose 'demo'*"
    }

    Test-Case 'an instance container joining a container outside it refuses the removal' {
        Assert-Refused { $script:inventory.Containers += New-Container '9999aaaa0005' "$prefix-sidecar" 'container:123412341234aaaa' } "*its container $prefix-sidecar joins 123412341234aaaa, which is not part of it*"
    }

    Test-Case 'a cycle among the instance containers refuses the removal' {
        Assert-Refused {
            $script:inventory.Containers += New-Container '9999aaaa0006' "$prefix-a" "container:$prefix-b"
            $script:inventory.Containers += New-Container '9999aaaa0007' "$prefix-b" "container:$prefix-a"
        } '*cycle*'
    }

    Test-Case 'settings or a workspace of another instance refuse the removal' {
        Assert-Refused { Set-Content -LiteralPath $settingsFile -Value (@{ name_prefix = 'vietstar-one-demo'; instance_purpose = 'demo' } | ConvertTo-Json) } "*describes 'vietstar-one-demo' with purpose 'demo'*"
        Assert-Refused { $script:stateJson = '{"values":{"root_module":{"resources":[{"type":"docker_container","mode":"managed","values":{"name":"vietstar-one-demo-app"}}]}}}' } '*declares containers of another prefix (vietstar-one-demo-app)*'
    }

    Test-Case 'an object whose labels change after the preflight is not deleted' {
        Reset-Instance
        function Get-RemovalInventory { $plan = $script:inventory; $script:inventory = New-Inventory; $script:inventory.Volumes[0].Labels = @{}; $plan }
        try {
            Assert-Fails { Invoke-RemoveInstance *> $null } "*Refusing to remove $prefix-garage-data*labels changed since the preflight*"
            if (@($script:deleted | Where-Object { $_ -like 'volume *' }).Count) { throw 'A relabelled volume was deleted.' }
        } finally { Remove-Item Function:Get-RemovalInventory }
    }

    Test-Case 'a failed workspace deletion keeps the private state and reports it; a retry completes the removal' {
        Reset-Instance
        $script:failDelete = $true
        Assert-Fails { Invoke-RemoveInstance *> $null } '*terraform workspace delete verify failed (exit 1)*state lock*'
        if (-not (Test-Path -LiteralPath (Join-Path $privateDir 'runtime.json'))) { throw 'The private state was removed after a failure.' }
        Assert-Equal ($script:workspaces -join ',') 'verify,other'
        # The engine objects are gone now, as the removal record says; the retry finishes the rest.
        Assert-Equal @($script:inventory.Containers | Where-Object { $_['Labels'] -and $_['Labels']['io.vietstar-one.instance'] -ceq $prefix }).Count 0
        $script:deleted.Clear(); $script:failDelete = $false
        Invoke-RemoveInstance *> $null
        Assert-Equal ($script:deleted -join '|') 'workspace workspace delete -force verify'
        if (Test-Path -LiteralPath $privateDir) { throw 'The private state was kept after the retry.' }
    }

    Test-Case 'a retry after the workspace is gone only removes the private state' {
        Reset-Instance
        $script:inventory = $emptyEngine.Clone()
        $script:workspaces.Remove('verify') | Out-Null
        Invoke-RemoveInstance *> $null
        Assert-Equal $script:deleted.Count 0
        if (Test-Path -LiteralPath $privateDir) { throw 'The private state was kept.' }
    }

    Test-Case 'another engine of the same runtime, which holds none of the state''s objects, refuses the removal' {
        Assert-Refused { $script:inventory = $emptyEngine.Clone() } "*holds none of the 6 objects that the Terraform state of instance 'verify' records*-ConfirmEngineReplaced*"
        # Volumes are known by name only, which another engine can repeat: no proof.
        Assert-Refused { $script:inventory = @{ Containers = @(); Networks = @(); Volumes = @(@{ Id = "$prefix-garage-data"; Name = "$prefix-garage-data"; Labels = $owned }) } } '*holds none of the 6 objects*'
    }

    Test-Case 'an engine that cannot be asked refuses the removal' {
        Assert-Refused { $script:engineDown = $true } "*Could not list the containers*so it cannot be shown to hold instance 'verify'*Cannot connect*"
    }

    Test-Case 'a removal that stopped half way resumes on the same engine, and is refused on another' {
        Reset-Instance
        $script:failRemove = "$prefix-garage-data"
        Assert-Fails { Invoke-RemoveInstance *> $null } '*garage-data is in use*'
        Assert-Equal @($script:deleted | Where-Object { $_ -like 'container *' }).Count 4
        $left = $script:inventory
        # Another engine: the containers are known to be removed, the volume and the network are not.
        $script:inventory = $emptyEngine.Clone(); $script:deleted.Clear(); $script:failRemove = ''
        Assert-Fails { Invoke-RemoveInstance *> $null } '*holds none of the 6 objects*'
        Assert-Equal $script:deleted.Count 0
        Assert-Equal ($script:workspaces -join ',') 'verify,other'
        $script:inventory = $left
        Invoke-RemoveInstance *> $null
        Assert-Equal ($script:deleted -join '|') "volume $prefix-garage-data|network net0000aaaa|workspace workspace delete -force verify"
        if (Test-Path -LiteralPath $privateDir) { throw 'The private state was kept after the retry.' }
    }

    Test-Case 'a finished removal record does not authorize deleting what another engine holds under the same labels' {
        Reset-Instance
        $script:failDelete = $true
        Assert-Fails { Invoke-RemoveInstance *> $null } '*terraform workspace delete verify failed*'
        # Another engine: every object of the state is in the record, and a volume of the same name and labels is here.
        $script:inventory = @{ Containers = @(); Networks = @(); Volumes = @(@{ Id = "$prefix-garage-data"; Name = "$prefix-garage-data"; Labels = $owned }) }
        $script:deleted.Clear(); $script:failDelete = $false
        Assert-Fails { Invoke-RemoveInstance *> $null } "*an earlier removal deleted every object in its Terraform state, yet docker at unix:///run/other.sock holds 1 object(s) with its labels*-ConfirmEngineReplaced*"
        Assert-Equal $script:deleted.Count 0
        Assert-Equal ($script:workspaces -join ',') 'verify,other'
        $ConfirmEngineReplaced = $true
        Invoke-RemoveInstance *> $null
        Assert-Equal ($script:deleted -join '|') "volume $prefix-garage-data|workspace workspace delete -force verify"
    }

    Test-Case 'an engine that was replaced is forgotten only with -ConfirmEngineReplaced' {
        Reset-Instance
        $script:inventory = $emptyEngine.Clone()
        $ConfirmEngineReplaced = $true
        Invoke-RemoveInstance *> $null
        Assert-Equal ($script:deleted -join '|') 'workspace workspace delete -force verify'
        if (Test-Path -LiteralPath $privateDir) { throw 'The private state was kept.' }
    }

    Test-Case 'objects removed by hand do not block the removal while the engine still holds the rest' {
        Reset-Instance
        $script:inventory.Containers = @($script:inventory.Containers | Where-Object { $_['Name'] -cne "/$prefix-caddy" })
        Invoke-RemoveInstance *> $null
        Assert-Equal @($script:deleted | Where-Object { $_ -like 'container *' }).Count 3
        Assert-Equal ($script:workspaces -join ',') 'other'
    }

    Test-Case 'the default instance and workspace are never removed' {
        Assert-Fails { Remove-InstanceWorkspace @{ Name = 'default'; Resources = $true } } '*default Terraform workspace*'
        & { $Instance = 'default'; $purpose = 'demo'; $prefix = 'vietstar-one-demo'; Assert-Fails { Invoke-RemoveInstance } '*Only verification instances*' }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
