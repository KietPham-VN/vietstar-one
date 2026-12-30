#Requires -Version 7.4
# Tests which release images cleanup keeps and removes (Remove-UnusedReleaseImages
# in infra/scripts/demo/report.ps1): the last three releases that succeeded stay
# whatever failed after them, a failed release's images go once nothing uses them,
# and the images of a slot or of an existing container are never removed. The
# engine, the history and the slot state are stand-ins. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')

$privateDir = Join-Path ([IO.Path]::GetTempPath()) 'vietstar-demo-retention-unused'
$prefix = 'vietstar-one-demo-verify'
$dockerArgs = @()
$containerExecutable = 'Invoke-FakeEngine'
. (Join-Path $PSScriptRoot '../demo/report.ps1')
. (Join-Path $PSScriptRoot '../demo/lifecycle.ps1')

# One history line as the history file gives it back; a release's backend and web images are its own, Keycloak is shared.
function New-Entry([string] $Release, [string] $Status, [string] $Action = 'deploy', [hashtable] $Extra = @{}) {
    $entry = @{ action = $Action; release = $Release; images = (Get-ReleaseImages $Release) } + $Extra
    if ($Status) { $entry.status = $Status }
    $entry | ConvertTo-Json -Compress | ConvertFrom-Json -AsHashtable
}
function Get-ReleaseImages([string] $Release) { [ordered] @{ backend = "$Release-backend"; web = "$Release-web"; keycloak = 'kc' } }
function New-Slot([string] $Release) { @{ release = $Release; images = (Get-ReleaseImages $Release) } }

# The instance: its history, its slots, the images of its containers, and the engine's images.
function Reset-Instance([object[]] $History, [hashtable] $Slots, [string[]] $Containers = @(), [string[]] $Refused = @()) {
    $script:history = $History
    $script:state = @{ active = @($Slots.Keys)[0]; keycloak = 'kc'; slots = $Slots }
    $script:containers = $Containers
    $script:refused = $Refused
    $script:asked = [Collections.Generic.List[string]]::new()
    $script:present = [Collections.Generic.HashSet[string]]::new([string[]] @('kc', 'other-app', 'postgres'))
    foreach ($entry in $History) { if ($entry['images']) { foreach ($image in $entry['images'].Values) { $null = $script:present.Add($image) } } }
}
function Get-DemoHistory { $script:history }
function Get-SlotState { $script:state }
function Invoke-Docker { if ($args[0] -eq 'ps' -and $args -contains '--all') { $script:containers } else { throw "unexpected engine call $args" } }
# image inspect: exit 1 for an image that is gone. image rm: exit 1 when the engine refuses.
function Invoke-FakeEngine {
    $reference = $args[-1]
    $global:LASTEXITCODE = 1
    if ("$args" -like 'image inspect *') { if ($script:present.Contains($reference)) { $global:LASTEXITCODE = 0 } ; return }
    if ("$args" -notlike 'image rm *') { throw "unexpected engine call $args" }
    $script:asked.Add($reference)
    if ($reference -notin $script:refused) { $null = $script:present.Remove($reference); $global:LASTEXITCODE = 0 }
}
# What cleanup reports as removed, after checking that it is exactly what the engine no longer has.
function Get-Removed {
    $before = @($script:present)
    $removed = @(Remove-UnusedReleaseImages 6> $null | Sort-Object)
    Assert-Equal ($removed -join ' ') (@($before | Where-Object { -not $script:present.Contains($_) } | Sort-Object) -join ' ')
    $removed -join ' '
}

$live = @{ green = (New-Slot 'c') }
$succeeded = @('a', 'b', 'c' | ForEach-Object { New-Entry $_ 'succeeded' })

Test-Case 'failed deploys do not displace the last three successful releases' {
    $failed = 'd', 'e', 'f', 'g' | ForEach-Object { New-Entry $_ 'failed' -Extra @{ recovery = 'rollback-failed'; live = 'green' } }
    Reset-Instance ($succeeded + $failed) $live
    Assert-Equal (Get-Removed) 'd-backend d-web e-backend e-web f-backend f-web g-backend g-web'
}

Test-Case 'a release that an interrupted switch left live takes no place among the last three either' {
    Reset-Instance ($succeeded + @(New-Entry 'd' 'interrupted' -Action 'reconcile' -Extra @{ recovery = 'reconciled'; live = 'blue' })) $live
    Assert-Equal (Get-Removed) 'd-backend d-web'
}

Test-Case 'the same failed release deployed again and again is removed once and keeps nothing' {
    Reset-Instance ($succeeded + @(1..4 | ForEach-Object { New-Entry 'd' 'failed' })) $live
    Assert-Equal (Get-Removed) 'd-backend d-web'
    Assert-Equal ($script:asked -join ' ') 'd-backend d-web'
}

Test-Case 'records without a status, and automatic rollbacks, count as successful' {
    $history = @((New-Entry 'old'), (New-Entry 'a'), (New-Entry 'b'), (New-Entry 'd' 'failed'),
        (New-Entry 'c' -Action 'auto-rollback' -Extra @{ failed = 'e' }), (New-Entry 'e' 'failed'))
    Reset-Instance $history $live
    Assert-Equal (Get-Removed) 'd-backend d-web e-backend e-web old-backend old-web'
}

Test-Case 'a successful rollback after a failed deploy keeps the release it returned to' {
    $history = $succeeded + @((New-Entry 'd' 'failed'), (New-Entry 'a' 'succeeded' -Action 'rollback'))
    Reset-Instance $history @{ blue = (New-Slot 'a') }
    Assert-Equal (Get-Removed) 'd-backend d-web'
}

Test-Case 'the active and the standby slot keep their images whatever the history says' {
    $history = @('x', 'y', 'a', 'b', 'c' | ForEach-Object { New-Entry $_ 'succeeded' })
    Reset-Instance $history @{ green = (New-Slot 'x'); blue = (New-Slot 'y') }
    Assert-Equal (Get-Removed) ''
    Reset-Instance $history $live
    Assert-Equal (Get-Removed) 'x-backend x-web y-backend y-web'
}

Test-Case 'a failed release that stayed live, or whose containers still exist, keeps its images' {
    $failed = New-Entry 'd' 'failed' -Extra @{ recovery = 'not-rolled-back'; live = 'blue' }
    Reset-Instance ($succeeded + $failed) @{ blue = (New-Slot 'd'); green = (New-Slot 'c') }
    Assert-Equal (Get-Removed) ''
    # Stopped containers are listed too (ps --all).
    Reset-Instance ($succeeded + $failed) $live -Containers 'd-backend', 'd-web', 'kc'
    Assert-Equal (Get-Removed) ''
    Reset-Instance ($succeeded + $failed) $live
    Assert-Equal (Get-Removed) 'd-backend d-web'
}

Test-Case 'an empty history, or one without release images, removes nothing' {
    Reset-Instance @() $live
    Assert-Equal (Get-Removed) ''
    Reset-Instance @(1..4 | ForEach-Object { @{ action = 'postgres-upgrade'; image = 'postgres' } }) $live
    Assert-Equal (Get-Removed) ''
    Assert-Equal $script:asked.Count 0
}

Test-Case 'an instance without slot state stops before any image is removed' {
    Reset-Instance (@(New-Entry 'old' 'succeeded') + $succeeded) $live
    $script:state = $null
    Assert-Fails { Remove-UnusedReleaseImages } '*slots*'
    Assert-Equal $script:asked.Count 0
}

Test-Case 'entries without release images take no place among the last three' {
    Reset-Instance ($succeeded + @(1..3 | ForEach-Object { @{ action = 'postgres-upgrade'; image = 'postgres'; status = 'succeeded' } })) $live
    Assert-Equal (Get-Removed) ''
}

Test-Case 'only images named in this instance''s history are ever removed' {
    Reset-Instance (@(New-Entry 'old' 'succeeded') + $succeeded + @(New-Entry 'd' 'failed')) $live
    Assert-Equal (Get-Removed) 'd-backend d-web old-backend old-web'
    foreach ($image in 'kc', 'other-app', 'postgres') { if (-not $script:present.Contains($image)) { throw "$image was removed." } }
}

Test-Case 'an image the engine refuses to remove, or no longer has, is not reported as removed' {
    Reset-Instance ($succeeded + @(New-Entry 'd' 'failed')) $live -Refused 'd-backend'
    $null = $script:present.Remove('d-web')
    Assert-Equal (Get-Removed) ''
    Assert-Equal ($script:asked -join ' ') 'd-backend'
}

Complete-TestRun
