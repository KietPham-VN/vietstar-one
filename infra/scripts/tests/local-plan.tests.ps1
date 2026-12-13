#Requires -Version 7.4
# Tests the DEV replacement guard in infra/scripts/local/plan-safety.ps1
# without Docker or Terraform. infra:replace once refused the Caddy replacement it
# recommended, because Caddy has no volume and keeps the provider's default
# remove_volumes = true. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../local/plan-safety.ps1')

$failures = [Collections.Generic.List[string]]::new()
$passed = 0
function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}
function Assert-True([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }

$volume = @{ source = 'vietstar-one-local-postgres-data'; target = '/var/lib/postgresql/data'; type = 'volume' }

Test-Case 'a container that keeps its volumes may be replaced' {
    $side = @{ remove_volumes = $false; mounts = @($volume); volumes = @() }
    Assert-True (Test-ContainerKeepsVolumes $side $side 1) 'refused remove_volumes = false'
}
Test-Case 'a container without any volume may be replaced (Caddy)' {
    $side = @{ remove_volumes = $true; mounts = @(); volumes = $null }
    Assert-True (Test-ContainerKeepsVolumes $side $side 0) 'refused a volumeless container'
}
Test-Case 'a planned mount with remove_volumes = true is refused' {
    $side = @{ remove_volumes = $true; mounts = @($volume); volumes = @() }
    Assert-True (-not (Test-ContainerKeepsVolumes $side $side 1)) 'accepted a container whose volumes would be removed'
}
Test-Case 'a live anonymous volume outside the plan is refused' {
    $side = @{ remove_volumes = $true; mounts = @(); volumes = @() }
    Assert-True (-not (Test-ContainerKeepsVolumes $side $side 1)) 'accepted a container with a live mount'
}
Test-Case 'remove_volumes = false only before the change is refused when mounts exist' {
    $before = @{ remove_volumes = $false; mounts = @($volume); volumes = @() }
    $after = @{ remove_volumes = $true; mounts = @($volume); volumes = @() }
    Assert-True (-not (Test-ContainerKeepsVolumes $before $after 1)) 'accepted a change to remove_volumes = true'
}

$secrets = @{ source = 'D:/State/vietstar-one/dev/mounted-secrets/postgres'; target = '/run/secrets'; type = 'bind'; read_only = $true }
Test-Case 'adding the read-only credential mount keeps the data volumes' {
    Assert-True (Test-SameVolumeMounts @{ mounts = @($volume) } @{ mounts = @($volume, $secrets) }) 'refused an added bind mount'
}
Test-Case 'a different data volume is refused' {
    $other = @{ source = 'vietstar-one-local-postgres-copy'; target = '/var/lib/postgresql/data'; type = 'volume' }
    Assert-True (-not (Test-SameVolumeMounts @{ mounts = @($volume) } @{ mounts = @($other, $secrets) })) 'accepted a changed volume'
}
Test-Case 'a removed data volume is refused' {
    Assert-True (-not (Test-SameVolumeMounts @{ mounts = @($volume) } @{ mounts = @($secrets) })) 'accepted a removed volume'
}

Write-Host "$passed passed, $($failures.Count) failed"
if ($failures.Count) { exit 1 }
