#Requires -Version 7.4
# What the blue-green traffic harness (traffic-harness.ps1) decides before it builds its fixture, and what its
# scenarios declare as expected, tested without a container runtime: the selection of scenarios and of numbers of
# clients (traffic-scenarios.ps1), and the failures a failing deploy allows. The classification, the counts and the
# report are tested in scripts/perf/traffic.test.ts.
# Run: pwsh -NoProfile -File infra/scripts/tests/traffic-harness.tests.ps1
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
$scenarios = [Collections.Generic.List[object]]::new()
$prefix = 'vietstar-test'
. (Join-Path $PSScriptRoot 'traffic-scenarios.ps1')
. (Join-Path $PSScriptRoot 'traffic-scenarios-recovery.ps1')

Test-Case 'no scenario named selects all 22, in order' {
    Assert-Equal (@(Select-Scenario @()).Number -join ',') ((1..22) -join ',')
}
Test-Case 'named scenarios are selected, as one text or as several' {
    Assert-Equal (@(Select-Scenario '8, 2').Number -join ',') '2,8'
    Assert-Equal (@(Select-Scenario '2', '16').Number -join ',') '2,16'
}
Test-Case 'a scenario number that does not exist stops the run, also beside one that does' {
    Assert-Fails { Select-Scenario '999' } '*999*'
    Assert-Fails { Select-Scenario '2,999' } 'No scenario has the number 999.*'
    Assert-Fails { Select-Scenario '0,2,999' } 'No scenario has the number 0, 999.*'
}

Test-Case 'the numbers of clients are 1, 5, 10 and 20, each once and in order' {
    Assert-Equal ((Select-ClientLevel '10,1,5,10' 8192 6>$null) -join ',') '1,5,10'
    Assert-Equal ((Select-ClientLevel '1,20' 3072 6>$null) -join ',') '1,20'
    Assert-Fails { Select-ClientLevel '1,7' 8192 } '-Concurrency takes 1, 5, 10 and 20, not 7.'
}
Test-Case '20 clients are skipped without 3072 MiB when another number can run' {
    Assert-Equal ((Select-ClientLevel '10,20' 2048 6>$null) -join ',') '10'
    Assert-Equal ((Select-ClientLevel '5,20' $null 6>$null) -join ',') '5'
}
Test-Case 'a run in which no number of clients can run stops before the fixture' {
    Assert-Fails { Select-ClientLevel '20' 2048 6>$null } '*20 clients*3072 MiB*'
    Assert-Fails { Select-ClientLevel '20' $null 6>$null } '*20 clients*'
    Assert-Fails { Select-ClientLevel @() 8192 } '*-Concurrency*'
}

# Invoke-FailingDeploy with the product and the fixture replaced: what it injects and what it lets fail.
$phases = [Collections.Generic.List[object]]::new()
$injected = [Collections.Generic.List[string]]::new()
$run = @{ timings = @{} }
function Get-SlotState { @{ active = 'blue' } }
function Get-OtherSlot([string] $Slot) { if ($Slot -eq 'blue') { 'green' } else { 'blue' } }
function Set-StandInFailure([string] $Service, [bool] $Failing) { if ($Failing) { $script:injected.Add($Service) } }
function Set-Phase([string] $Name, [string[]] $Releases, [hashtable] $Allow = @{}) { $script:phases.Add([pscustomobject] @{ Name = $Name; Allow = $Allow }) }
function Invoke-Tracked([string] $Kind, [string] $Old, [string] $New, [hashtable] $Allow = @{}, [hashtable] $AllowAfter = @{}, [hashtable] $Hooks = @{}) {
    foreach ($step in 'step:observe', 'step:rollback') { & $Hooks[$step] }
    ''
}

Test-Case 'a failing deploy fails the server alone, and a page that fails stays unexpected' {
    $null = Invoke-FailingDeploy 'r1' 'r2'
    Assert-Equal ($injected -join ',') 'server-green'
    Assert-Equal ($phases.Name -join ',') 'failure,rollback'
    foreach ($phase in $phases) {
        Assert-Equal (@($phase.Allow.Keys | Sort-Object) -join ',') 'api,grpc-web,session'
        foreach ($kind in $phase.Allow.Keys) { Assert-Equal ($phase.Allow[$kind] -join ',') 'http-500' }
    }
}

Complete-TestRun
