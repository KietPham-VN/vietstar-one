# What the lifecycle suites share: an up that stops at a step, failed or killed, from each starting state, and the record as
# text. Dot-sourced by acceptance-lifecycle.tests.ps1 and acceptance-lifecycle-guards.tests.ps1.
. (Join-Path $PSScriptRoot 'acceptance-fixture.ps1')

# While $script:killed, the process does not live to record its own failure.
$script:killed = $false
$writeRecord = ${function:Write-PrivateJson}
function Write-PrivateJson([string] $File, $Value) {
    if ($script:killed -and $File -ceq $slotStateFile -and $Value['operation'] -and $Value['operation'].state -ceq 'failed') { throw 'the process had ended' }
    & $writeRecord $File $Value
}
function Get-Applied { $state = Get-SlotState; $state.Remove('operation'); $state | ConvertTo-Json -Depth 10 }
function Get-OperationSummary {
    $operation = (Get-SlotState)['operation']
    if ($operation) { "$($operation.action) $($operation.slot) $($operation.release) $(Get-OperationState $operation) $($operation.step)$(if ($operation.partial) { ' partial' })" } else { 'none' }
}
function Get-RecordBytes { "$([Convert]::ToHexString([IO.File]::ReadAllBytes($slotStateFile))) $((Get-Item -LiteralPath $slotStateFile).LastWriteTimeUtc.Ticks)" }

# What a stop at each step of $upSteps (acceptance-fixture.ps1) is recorded as.
$recordedStep = @{
    'the storage plan' = 'storage-plan'; 'the storage apply' = 'storage-apply'; 'the wait for PostgreSQL' = 'storage-health'; 'the Garage layout' = 'storage-health'
    'the migrations' = 'migrations'; 'the full plan' = 'full-plan'; 'the full apply, before its first change' = 'full-apply partial'
    'the full apply, between two changes' = 'full-apply partial'; 'the routing after the apply' = 'routing'; 'the wait for the instance' = 'health'; 'the smoke test' = 'smoke-test'
}
$starts = [ordered] @{
    'a first deployment' = @{ Reads = 0; Asked = $releaseA; Action = 'deploy'; Kind = 'first-deployment'; Release = $releaseA; New = { Reset-Acceptance } }
    'the same release, with a standby' = @{ Reads = 2; Asked = ''; Action = 'up'; Kind = 'up'; Release = $releaseA; New = { New-RunningInstance } }
    'another release, with a standby' = @{ Reads = 2; Asked = $releaseC; Action = 'up'; Kind = 'up'; Release = $releaseC; New = { New-RunningInstance } }
    'another release, without a standby' = @{ Reads = 2; Asked = $releaseC; Action = 'up'; Kind = 'up'; Release = $releaseC; New = { New-RunningInstance -WithoutStandby } }
}
# The start, and the action stopped at one step: it failed, or its process was killed there.
function Stop-At($Start, [string] $Step, [bool] $Killed) {
    $script:killed = $false
    & $Start.New
    $script:before = if (Test-Path -LiteralPath $slotStateFile) { Get-Applied }
    & $upSteps[$Step] $Start.Reads
    $script:killed = $Killed
    try { $run = Invoke-DemoAction $Start.Action $Start.Asked -Forced:($Start.Action -eq 'up' -and [bool] $Start.Asked) } finally { $script:killed = $false }
    if (-not $run.Thrown) { throw "$($Step): the step did not stop the action." }
    Clear-UpFault
}
# A backup up to its first dump. Backups are written below the repository: here into the scratch directory, a new one each time.
function Invoke-ScratchBackup {
    $root = Join-Path $acceptanceScratch "root $([Guid]::NewGuid().ToString('N'))"
    $null = New-Item -ItemType Directory -Path $root
    New-InstanceBackup 'manual' 6> $null
}
