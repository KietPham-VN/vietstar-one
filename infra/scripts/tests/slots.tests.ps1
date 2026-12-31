#Requires -Version 7.4
# Tests the blue-green decisions of infra/scripts/demo/slots.ps1 that need no
# running instance (vietstar-docs:blue-green): a release that changes shared
# containers is refused before the backup and leaves no slot behind; the schema guards (a deploy
# refuses an unconfirmed contraction before any backup or migration; a rollback
# is refused when the database has a contraction, or a migration the live
# release does not classify, that the target release does not know), the
# routing files, the service order with slots, how long cleanup keeps the
# standby, and the rehearsal fault switch.
# vietstar-admin and Terraform are stand-ins here; blue-green-rehearsal.ps1
# exercises the real ones. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-slots-tests-$([Guid]::NewGuid().ToString('N'))"
$failures = [Collections.Generic.List[string]]::new()
$passed = 0

# The demo.ps1 state the dot-sourced files use.
$privateDir = $scratch
$prefix = 'vietstar-one-demo-test'
$Instance = 'test'
$purpose = 'verify'
$dockerArgs = @()
$ObserveSeconds = -1
$RetainMinutes = -1
$scriptsDir = Join-Path $PSScriptRoot '..'
$ConfirmContract = $false
$UpdateKeycloak = $false
$Force = $false
$Image = 'vietstar-one:local-new'
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
. (Join-Path $PSScriptRoot '../demo/stack.ps1')
. (Join-Path $PSScriptRoot '../demo/history.ps1')
. (Join-Path $PSScriptRoot '../demo/slots.ps1')
. (Join-Path $PSScriptRoot '../demo/switch.ps1')
. (Join-Path $PSScriptRoot '../demo/report.ps1')

function Read-Json([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable }
function Write-PrivateJson([string] $File, $Value) { [IO.File]::WriteAllText($File, ($Value | ConvertTo-Json -Depth 10)) }

# Stand-ins: settings, images, the admin tool (answers per release) and every changing step (recorded).
$script:settings = @{ images = @{ backend = 'live-backend' }; release = 'vietstar-one:local-live'; http_port = 18190 }
function Get-Settings { $script:settings }
function Assert-Initialized {}
function Test-Provisioned { $true }
function Get-State { @{} }
function Get-Image([string] $Reference) { [ordered] @{ backend = "$Reference-backend"; web = "$Reference-web"; keycloak = "$Reference-keycloak" } }
function Get-ReleaseRevision { 'test' }
$script:admin = @{}
function Invoke-Admin($State, [string] $Reference, [string[]] $Arguments, [switch] $Capture) {
    $script:adminOutput = @($script:admin["$Reference $($Arguments[0])"])
}
$script:calls = [Collections.Generic.List[string]]::new()
function Invoke-Backup { $script:calls.Add('backup'); 'backup.tar.age' }
function Test-Admin { $script:calls.Add('migrate'); $true }
$realPublishSlot = ${function:Publish-Slot}
function Publish-Slot { $script:calls.Add('publish') }
# The plan: recorded with the slots it was given, then refused, or applied by -OnApply.
$script:refuse = $false
$script:onApply = {}
$script:containers = @{}
function Invoke-Plan([switch] $Apply, $Slots, [string[]] $Allowed) {
    $script:calls.Add($(if ($Apply) { 'apply' } else { 'plan' }))
    $script:planned = $Slots
    if ($script:refuse) { throw 'This step may change only its own slot, but the plan also changes module.caddy.docker_container.this.' }
    if ($Apply) { & $script:onApply }
}
# The edge agrees with the slot state here; demo-switch.tests.ps1 covers what happens when it does not.
function Confirm-LiveSlot { }
function Get-DemoHistory { @() }
function Read-DemoHistory { [pscustomobject] @{ Entries = @(Get-DemoHistory); Cuts = @(); Doubt = $null } }
function Get-EdgeRouting { @{ live = 'blue'; preview = 'blue' } }
function Invoke-Docker { if ("$args" -match "\{\{\.ID\}\} \{\{\.State\}\}.*name=\^$prefix-\(server\|web\)-(blue|green)\$") { $script:containers[$Matches[1]] } else { throw "unexpected docker $args" } }

function Test-Case([string] $Name, [scriptblock] $Body) {
    $script:calls.Clear()
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-Equal($Actual, $Expected, [string] $What) {
    if ("$Actual" -cne "$Expected") { throw "$What was '$Actual', expected '$Expected'" }
}

function Assert-Throws([scriptblock] $Body, [string] $Pattern) {
    try { & $Body } catch { if ($_.Exception.Message -match $Pattern) { return }; throw "threw '$($_.Exception.Message)', expected /$Pattern/" }
    throw "did not throw /$Pattern/"
}

function Set-MigratePlan([string] $Reference, [string[]] $Pending, [string[]] $Contract, [hashtable] $Phases) {
    $migrations = @($Phases.Keys | Sort-Object | ForEach-Object { [ordered] @{ id = $_; phase = $Phases[$_]; applied = $_ -notin $Pending } })
    $script:admin["$Reference migrate-plan"] = @('info', ([ordered] @{ state = 'Current'; compatible = $true; pending = @($Pending); unknown = @()
                pendingContract = @($Contract); migrations = $migrations } | ConvertTo-Json -Depth 5 -Compress))
}

function Set-MigrateStatus([string] $Reference, [string[]] $Pending, [string[]] $Unknown) {
    $script:admin["$Reference migrate-status"] = @("schema: Current; applied 3, pending [$($Pending -join ', ')], unknown to this release [$($Unknown -join ', ')]")
}

try {
    $null = New-Item -ItemType Directory -Path $scratch
    function Reset-SlotState { Save-SlotState (New-SlotState 'blue' 'vietstar-one:local-live' (Get-Image 'vietstar-one:local-live') 'kc') }
    Reset-SlotState
    Write-Host 'Blue-green slot logic'

    Test-Case 'a deploy that changes shared containers is refused before any backup or migration' {
        Set-MigratePlan 'vietstar-one:local-new-backend' @('B_Add') @() @{ A_Base = 'contract'; B_Add = 'expand' }
        $before = Get-Content -LiteralPath $slotStateFile -Raw
        $script:refuse = $true
        try { Assert-Throws { Invoke-Deploy } 'may change only its own slot' } finally { $script:refuse = $false }
        Assert-Equal ($script:calls -join ',') 'plan' 'steps run'
        Assert-Equal "$(($script:planned.Keys | Sort-Object) -join ',') $($script:planned['green'].release)" 'blue,green vietstar-one:local-new' 'planned slots'
        Assert-Equal (Get-Content -LiteralPath $slotStateFile -Raw) $before 'slot state'
    }

    Test-Case 'a replaced Keycloak is named in the settings too, where the next plan reads it' {
        function Save-Release([string] $Release, $Images) { $script:calls.Add('settings'); $script:saved = "$Release $($Images.backend) $($Images.keycloak)" }
        function Wait-Healthy([string[]] $Names) { $script:calls.Add("wait $($Names -join '+')") }
        $script:saved = ''
        try {
            $state = Get-SlotState
            Update-SharedServices $state $state.slots['blue'].images 'kc-new'
            Assert-Equal ($script:calls -join ',') "apply,wait $prefix-worker+$prefix-keycloak,settings" 'steps run'
            Assert-Equal (Get-SlotState).keycloak 'kc-new' 'the slot state'
            Assert-Equal $script:saved 'vietstar-one:local-live vietstar-one:local-live-backend kc-new' 'the settings'
        } finally { Reset-SlotState }
    }

    Test-Case 'a slot whose apply was refused is forgotten, and a standby in it stays the standby' {
        $script:refuse = $true
        try {
            $state = Get-SlotState
            Assert-Throws { & $realPublishSlot (New-DeployReport 'deploy' 'new' $state) $state 'new' (Get-Image 'new') 'kc' } 'Slot green was not changed.*may change only its own slot'
            Assert-Equal ((Get-SlotState).slots.Keys -join ',') 'blue' 'slots'

            $state.slots['green'] = New-SlotEntry 'old' (Get-Image 'old') 'standby'
            Save-SlotState $state
            $script:containers['green'] = 'c1 running', 'c2 running'
            Assert-Throws { & $realPublishSlot (New-DeployReport 'deploy' 'new' $state) $state 'new' (Get-Image 'new') 'kc' } 'Slot green was not changed'
            Assert-Equal "$((Get-SlotState).slots['green'].release) $((Get-SlotState).slots['green'].role)" 'old standby' 'the standby'
            Assert-Equal ($script:calls -join ',') 'apply,apply' 'steps run'
        } finally { $script:refuse = $false; $script:containers = @{}; Reset-SlotState }
    }

    Test-Case 'a slot whose apply failed half way is removed through Terraform' {
        function Set-EdgeRouting { $script:calls.Add('routing') }
        function Save-SlotLogs { $script:calls.Add('logs') }
        $script:onApply = { if (-not $script:containers['green']) { $script:containers['green'] = 'c1 running'; throw 'the renderer did not start' } }
        try {
            $state = Get-SlotState
            Assert-Throws { & $realPublishSlot (New-DeployReport 'deploy' 'new' $state) $state 'new' (Get-Image 'new') 'kc' } 'failed before the switch.*did not start'
            Assert-Equal ($script:calls -join ',') 'apply,logs,routing,apply' 'steps run'
            Assert-Equal ((Get-SlotState).slots.Keys -join ',') 'blue' 'slots'
        } finally { $script:onApply = {}; $script:containers = @{}; Reset-SlotState }
    }

    Test-Case 'a standby that a failed apply stopped is removed, not kept for a rollback' {
        function Set-EdgeRouting { $script:calls.Add('routing') }
        function Save-SlotLogs { $script:calls.Add('logs') }
        $script:containers['green'] = 'c1 running', 'c2 running'
        $script:onApply = { if ($script:containers['green'][0] -eq 'c1 running') { $script:containers['green'] = 'c1 exited', 'c2 running'; throw 'could not remove c1' } }
        try {
            $state = Get-SlotState
            $state.slots['green'] = New-SlotEntry 'old' (Get-Image 'old') 'standby'
            Assert-Throws { & $realPublishSlot (New-DeployReport 'deploy' 'new' $state) $state 'new' (Get-Image 'new') 'kc' } 'failed before the switch.*could not remove c1'
            Assert-Equal ($script:calls -join ',') 'apply,logs,routing,apply' 'steps run'
            Assert-Equal ((Get-SlotState).slots.Keys -join ',') 'blue' 'slots'
        } finally { $script:onApply = {}; $script:containers = @{}; Reset-SlotState }
    }

    Test-Case 'a slot that an interrupted deploy recorded but never started is dropped by the next action' {
        $state = Get-SlotState
        $state.slots['green'] = New-SlotEntry 'new' (Get-Image 'new') 'candidate'
        try {
            Save-SlotState $state
            $script:containers['green'] = 'c1 running'
            Assert-Equal ((Assert-SlotsReady).slots.Keys -join ',') 'blue,green' 'slots while a container exists'
            $script:containers = @{}
            Assert-Equal ((Assert-SlotsReady).slots.Keys -join ',') 'blue' 'slots returned'
            Assert-Equal ((Get-SlotState).slots.Keys -join ',') 'blue' 'slots saved'
        } finally { $script:containers = @{}; Reset-SlotState }
    }

    Test-Case 'a deploy refuses a pending contraction before any backup or migration' {
        Set-MigratePlan 'vietstar-one:local-new-backend' @('B_Drop') @('B_Drop') @{ A_Base = 'contract'; B_Drop = 'contract' }
        Assert-Throws { Invoke-Deploy } 'contracts the schema \(B_Drop\).*-ConfirmContract'
        Assert-Equal ($script:calls -join ',') '' 'steps run'
        $report = Get-ChildItem -LiteralPath (Join-Path $scratch 'reports') -Filter '*.json' | Select-Object -Last 1 | ForEach-Object { Read-Json $_.FullName }
        Assert-Equal $report.status 'failed' 'report status'
    }

    Test-Case 'a deploy runs a confirmed contraction, and expansions without confirmation' {
        $script:ConfirmContract = $true
        try { Invoke-Deploy } finally { $script:ConfirmContract = $false }
        Assert-Equal ($script:calls -join ',') 'plan,backup,migrate,publish' 'steps run'
        $script:calls.Clear()
        Set-MigratePlan 'vietstar-one:local-new-backend' @('B_Add') @() @{ A_Base = 'contract'; B_Add = 'expand' }
        Invoke-Deploy
        Assert-Equal ($script:calls -join ',') 'plan,backup,migrate,publish' 'steps run'
    }

    Test-Case 'a deploy refuses a release older than the database and one without migrate-plan' {
        $script:admin['vietstar-one:local-new-backend migrate-plan'] = @('{"state":"Current","compatible":false,"pending":[],"unknown":["C_New"],"pendingContract":[],"migrations":[]}')
        Assert-Throws { Invoke-Deploy } 'older than the deployed release'
        $script:admin['vietstar-one:local-new-backend migrate-plan'] = @('Unknown command migrate-plan')
        Assert-Throws { Invoke-Deploy } 'no migrate-plan'
        Assert-Equal ($script:calls -join ',') '' 'steps run'
    }

    Test-Case 'a rollback is allowed when the target knows every applied migration' {
        Set-MigrateStatus 'old-backend' @() @()
        Assert-RollbackSafe @{} 'old' @{ backend = 'old-backend' }
    }

    Test-Case 'a rollback is allowed past expansions the live release classified' {
        Set-MigrateStatus 'old-backend' @() @('B_Add', 'C_Index')
        Set-MigratePlan 'live-backend' @() @() @{ A_Base = 'contract'; B_Add = 'expand'; C_Index = 'expand' }
        Assert-RollbackSafe @{} 'old' @{ backend = 'old-backend' }
    }

    Test-Case 'a rollback past a contraction is refused' {
        Set-MigrateStatus 'old-backend' @() @('B_Add', 'C_Drop')
        Set-MigratePlan 'live-backend' @() @() @{ A_Base = 'contract'; B_Add = 'expand'; C_Drop = 'contract' }
        Assert-Throws { Assert-RollbackSafe @{} 'old' @{ backend = 'old-backend' } } 'refused.*C_Drop'
    }

    Test-Case 'a rollback is refused when the live release cannot classify what the target lacks' {
        Set-MigrateStatus 'old-backend' @() @('B_Add')
        $script:admin['live-backend migrate-plan'] = @('Unknown command migrate-plan')
        Assert-Throws { Assert-RollbackSafe @{} 'old' @{ backend = 'old-backend' } } 'refused.*B_Add'
    }

    Test-Case 'a release that cannot report the schema shows the tool''s diagnostics, line by line and redacted' {
        function Get-LogRedactor { { param($Line) $Line -replace 'hunter2', '[redacted]' } }
        $script:admin['silent-backend migrate-status'] = @('starting')
        $script:adminErrors = @('Npgsql.NpgsqlException: Failed to connect to 172.31.251.2:5432', ' ---> password hunter2 rejected')
        $script:adminExit = 134
        try {
            Assert-Throws { Get-UnknownMigrations @{} 'silent-backend' } 'did not report the schema \(exit 134\): starting Npgsql\.NpgsqlException: Failed to connect to 172\.31\.251\.2:5432  ---> password \[redacted\] rejected$'
        } finally { $script:adminErrors = @(); $script:adminExit = 0 }
    }

    Test-Case 'a rollback target with migrations the database lacks is refused' {
        Set-MigrateStatus 'new-backend' @('D_Next') @()
        Assert-Throws { Assert-RollbackSafe @{} 'new' @{ backend = 'new-backend' } } 'deploy it instead'
    }

    Test-Case 'routing files name a known slot each, written whole' {
        Write-EdgeRouting 'green' 'blue'
        $edge = Get-EdgeDirectory
        Assert-Equal (Get-Content -LiteralPath "$edge/live" -Raw) "green`n" 'live file'
        Assert-Equal (Get-Content -LiteralPath "$edge/preview" -Raw) "blue`n" 'preview file'
        Assert-Throws { Write-EdgeRouting 'purple' 'blue' } 'Unknown slot'
        Assert-Equal (Get-Content -LiteralPath "$edge/live" -Raw) "green`n" 'live file after the refusal'
        Assert-Equal @(Get-ChildItem -LiteralPath $edge -Filter '*.tmp').Count 0 'temporary files left'
    }

    Test-Case 'both slots start after the shared services, and stop before them' {
        $state = Get-SlotState
        $state.slots['green'] = New-SlotEntry 'next' (Get-Image 'next') 'standby'
        Save-SlotState $state
        Assert-Equal ((Get-ServiceOrder) -join ',') 'pod,caddy,postgres,garage,keycloak,server-blue,server-green,worker,web-blue,web-green' 'start order'
        Assert-Equal ((Get-ApplicationServices) -join ',') 'caddy,web-green,web-blue,worker,server-green,server-blue,keycloak' 'stop order'
        $names = Get-ContainerNames
        Assert-Equal "$($names.server) $($names.web)" "$prefix-server-blue $prefix-web-blue" 'live slot containers'
    }

    Test-Case 'cleanup keeps the standby for its whole retention, in a time zone ahead of UTC too' {
        function Set-EdgeRouting { $script:calls.Add('routing') }
        function Remove-Slot($State, [string] $Slot) { $script:calls.Add("remove $Slot") }
        function Remove-UnusedReleaseImages {}
        $retain = { param([int] $Minutes) $state = Get-SlotState
            $state.slots['green'].retainUntil = [DateTime]::UtcNow.AddMinutes($Minutes).ToString('o'); Save-SlotState $state; $script:calls.Clear() }
        # Read on Linux only, where CI runs in UTC; Windows keeps the machine's own zone.
        $zone = $env:TZ
        $env:TZ = 'Asia/Ho_Chi_Minh'
        [TimeZoneInfo]::ClearCachedData()
        try {
            & $retain 60
            $shown = "$(Invoke-SlotCleanup 6>&1)"
            Assert-Equal ($script:calls -join ',') '' 'steps before the retention passed'
            if ($shown -notmatch 'green .* is kept for rollback until \S+Z;') { throw "cleanup said '$shown'" }
            $status = "$(Show-SlotState 6>&1)"
            if ($status -notmatch 'standby .*\(kept until \S+Z\)') { throw "status said '$status'" }

            $Force = $true
            Invoke-SlotCleanup
            Assert-Equal ($script:calls -join ',') 'routing,remove green' 'steps with -Force'
            $Force = $false
            & $retain -1
            Invoke-SlotCleanup
            Assert-Equal ($script:calls -join ',') 'routing,remove green' 'steps after the retention passed'
        } finally { $env:TZ = $zone; [TimeZoneInfo]::ClearCachedData() }
    }

    Test-Case 'the resource snapshot sums the memory and limits of both slots' {
        function Invoke-Docker {
            switch ($args[0]) {
                'ps' { "$prefix-server-blue", "$prefix-server-green" }
                'container' { "/$prefix-server-blue|536870912", "/$prefix-server-green|536870912" }
                'stats' { "$prefix-server-blue|120.5MiB / 512MiB|1.50%", "$prefix-server-green|1.5GiB / 512MiB|0.20%" }
            }
        }
        $snapshot = Get-ResourceSnapshot
        Assert-Equal "$($snapshot.memoryMiB) $($snapshot.limitMiB)" '1656.5 1024' 'totals'
        Assert-Equal ($snapshot.containers.name -join ',') "$prefix-server-blue,$prefix-server-green" 'containers'
    }

    Test-Case 'a changed healthcheck replaces the container instead of a no-op update' {
        $container = { param($Address, $Actions, $Before, $After) @{ address = $Address; type = 'docker_container'
                change = @{ actions = $Actions; before = @{ healthcheck = @(@{ interval = '10s'; start_interval = $Before }) }
                    after = @{ healthcheck = @(@{ interval = '10s'; start_interval = $After }) } } } }
        $plans = [Collections.Generic.Queue[object]]::new()
        $plans.Enqueue(@{ resource_changes = @(
                    (& $container 'module.keycloak.docker_container.keycloak' @('update') '0s' '2s'),
                    (& $container 'module.backend.docker_container.server["green"]' @('update') '1s' '1s'),
                    (& $container 'module.caddy.docker_container.this' @('delete', 'create') '0s' '1s'),
                    @{ address = 'module.web.docker_image.web'; type = 'docker_image'; change = @{ actions = @('update'); before = @{}; after = @{} } }) })
        $plans.Enqueue(@{ resource_changes = @((& $container 'module.keycloak.docker_container.keycloak' @('delete', 'create') '0s' '2s')) })
        $script:terraform = [Collections.Generic.List[string]]::new()
        function Invoke-Terraform { if ($args[0] -eq 'show') { $plans.Dequeue() | ConvertTo-Json -Depth 10 } else { $script:terraform.Add($args -join ' ') } }
        $plan = New-Plan 'x.tfplan' @('plan', '-out=x.tfplan')
        Assert-Equal ($script:terraform -join ' | ') 'plan -out=x.tfplan | plan -out=x.tfplan -replace=module.keycloak.docker_container.keycloak' 'plans'
        Assert-Equal ($plan.resource_changes[0].change.actions -join '+') 'delete+create' 'returned plan'

        $plans.Enqueue(@{ resource_changes = @((& $container 'module.backend.docker_container.server["green"]' @('update') '1s' '1s')) })
        $script:terraform.Clear()
        New-Plan 'x.tfplan' @('plan') | Out-Null
        Assert-Equal $script:terraform.Count 1 'plans without a healthcheck change'
    }

    Test-Case 'deliberate faults apply to verification instances only' {
        $env:VIETSTAR_DEMO_DEPLOY_FAULT = 'post-switch'
        try {
            Assert-Equal (Get-DeployFault 'post-switch') 'post-switch' 'verify instance'
            Assert-Equal (Get-DeployFault 'pre-switch') '' 'other stage'
            $script:purpose = 'demo'
            Assert-Equal (Get-DeployFault 'post-switch') '' 'real demo'
        } finally { $script:purpose = 'verify'; Remove-Item Env:VIETSTAR_DEMO_DEPLOY_FAULT }
    }
} finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "$passed passed, $($failures.Count) failed."
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
