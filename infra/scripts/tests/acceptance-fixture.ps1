# What the acceptance tests (acceptance-*.tests.ps1) share: infra/scripts/demo.ps1
# and every file it dot-sources, loaded as the script loads them, around a
# process boundary of stand-ins. The tests then run the script's own actions
# and judge them by what an operator could observe: the calls that reached the
# engine and Terraform, the files of the instance and what Caddy would answer.
#
# Loaded from demo.ps1 itself: its parameters with their defaults and every
# statement before the dispatch, so a function the script gains, loses or
# moves to another file is gained, lost or moved here too. A missing function
# is the failure of the test that needs it; nothing here answers for it.
#
# Stand-ins, each of which records its call ($fx.log) and can be made to fail (Set-FakeFault):
#   docker, terraform     functions named like the executables (acceptance-engine.ps1, acceptance-terraform.ps1)
#   Initialize-Garage     runs the separate script garage.ps1
#   Invoke-Backup         dumps the database and encrypts the archive with age
#   Invoke-Smoke          HTTP requests through an origin; here it fails unless the edge is up and
#                         routes that origin to the slot whose containers run
#   Invoke-Http, Assert-FreePort, Start-Sleep   the network and the clock
# The preamble of demo.ps1's dispatch (operation lock, runtime selection, engine ownership) is not run:
# it probes the host's engines. The instance is a verification one with a random name in a scratch directory.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'test-harness.ps1')

$acceptanceScripts = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$acceptanceScratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar acceptance $([Guid]::NewGuid().ToString('N'))"
$acceptanceEnvironment = @{}
foreach ($name in 'VIETSTAR_DEMO_STATE_DIR', 'VIETSTAR_DEMO_INSTANCE', 'VIETSTAR_DEMO_DEPLOY_FAULT', 'VIETSTAR_CONTAINER_RUNTIME', 'TF_DATA_DIR', 'TF_WORKSPACE', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DATABASE_URL') {
    $acceptanceEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
}
$null = New-Item -ItemType Directory -Path $acceptanceScratch
$env:VIETSTAR_DEMO_STATE_DIR = Join-Path $acceptanceScratch 'state'
$env:VIETSTAR_DEMO_DEPLOY_FAULT = $null
# Invoke-Checked writes a failing command's diagnostics to the console; here they are injected, and asserted through what is thrown.
$acceptanceConsoleError = [Console]::Error
[Console]::SetError([IO.TextWriter]::Null)

$acceptanceAst = [Management.Automation.Language.Parser]::ParseFile((Join-Path $acceptanceScripts 'demo.ps1'), [ref] $null, [ref] $null)
foreach ($parameter in $acceptanceAst.ParamBlock.Parameters) {
    $value = if ($parameter.DefaultValue) { & ([scriptblock]::Create($parameter.DefaultValue.Extent.Text)) } elseif ($parameter.StaticType -eq [switch]) { $false } elseif ($parameter.StaticType -eq [int]) { 0 } else { '' }
    Set-Variable -Name $parameter.Name.VariablePath.UserPath -Value $value
}
$Action = 'status'
$Instance = "a8$([Guid]::NewGuid().ToString('N').Substring(0, 10))"
$PublicUrl = 'https://acceptance.example.test'
$ObserveSeconds = 0
$acceptanceStatements = @($acceptanceAst.EndBlock.Statements)
$acceptanceDispatchAt = -1
for ($i = 0; $i -lt $acceptanceStatements.Count; $i++) { if ($acceptanceStatements[$i].Extent.Text -match '^\$exclusive\s*=') { $acceptanceDispatchAt = $i; break } }
$acceptanceSwitch = $acceptanceStatements[-1]
if ($acceptanceDispatchAt -lt 1 -or $acceptanceSwitch -isnot [Management.Automation.Language.SwitchStatementAst]) {
    throw 'demo.ps1 no longer ends with "$exclusive = ..." and the switch over $Action: the acceptance fixture cannot tell its definitions from its dispatch.'
}
# $PSScriptRoot is the script's own folder there, and this one's here.
. ([scriptblock]::Create((@($acceptanceStatements[0..($acceptanceDispatchAt - 1)] | ForEach-Object { $_.Extent.Text }) -join "`n").Replace('$PSScriptRoot', '$acceptanceScripts')))
$acceptanceDispatch = [scriptblock]::Create($acceptanceSwitch.Extent.Text)

if ($Instance -eq 'default' -or $prefix -eq 'vietstar-one-demo' -or -not $privateDir.StartsWith($acceptanceScratch)) { throw "The acceptance fixture resolved the real DEMO ($prefix, $privateDir)." }

# A stand-in replaces something that exists: one whose original is gone would hide that.
foreach ($name in 'Initialize-Garage', 'Invoke-Backup', 'Invoke-Smoke', 'Invoke-Http', 'Start-LiveWatch', 'Complete-LiveWatch', 'Assert-FreePort', 'Start-Sleep') {
    if (-not (Get-Command $name -CommandType Function, Cmdlet -ErrorAction Ignore)) { throw "The operator scripts no longer define $name, which the acceptance fixture stands in for." }
}
. (Join-Path $PSScriptRoot 'acceptance-engine.ps1')
. (Join-Path $PSScriptRoot 'acceptance-terraform.ps1')
$runtime = [pscustomobject] @{ Name = 'docker'; Executable = 'docker'; Arguments = @(); Endpoint = 'unix:///acceptance/no-engine.sock'; Detail = 'acceptance stand-in' }
$containerExecutable, $dockerArgs, $dockerHost = 'docker', @(), $runtime.Endpoint

function Invoke-Boundary([string] $Line, [string] $Effect) {
    $fx.log.Add($Line)
    $failure = Get-FakeFault $Line
    if ($failure) { throw $failure }
    if ($Effect) { $fx.effects.Add($Effect) }
}
function Initialize-Garage($State, [string] $Container) {
    Invoke-Boundary "garage init $Container"
    if (-not $fx.containers.Contains($Container) -or $fx.containers[$Container].Status -ne 'running') { throw "garage.ps1: $Container is not running." }
    $fx.effects.Add('garage')
}
function Invoke-Backup([string] $Label = 'manual') { Invoke-Boundary "backup $Label" 'backup'; Join-Path (Join-Path $privateDir 'backups') "acceptance-$Label.tar.age" }
function Invoke-Http { throw "acceptance tests: an HTTP request was attempted ($args)." }
# The real watch probes from a thread that these stand-ins do not reach (live-watch.tests.ps1 runs it). The observation time is 0 here.
function Start-LiveWatch([string] $Slot) { $fx.log.Add("watch $Slot"); @{ Slot = $Slot; FirstProbeAt = $null; Probes = 0; Failures = [Collections.Generic.List[object]]::new() } }
function Complete-LiveWatch($Report, $Watch) { $fx.log.Add("watched $($Watch.Slot)") }
function Assert-FreePort([int] $Number) { $fx.log.Add("port $Number") }
# The actions' waits are counted, not slept: an alias, which PowerShell resolves before the cmdlet of that name.
# A wait that lasts ends, for a container in $fx.sick with the message Wait-Healthy has at its deadline.
function Skip-Wait {
    $fx.log.Add('sleep')
    if (@($fx.log | Where-Object { $_ -eq 'sleep' }).Count -le 200) { return }
    throw "$(if ($fx['sick']) { "$(@($fx.sick)[0]) did not become ready (unhealthy). " })acceptance tests: the action keeps waiting."
}
Set-Alias -Name Start-Sleep -Value Skip-Wait
function Invoke-Smoke([int] $Port, [string] $Slot, [string] $Fault, [string] $Scope = 'full') {
    $script:smokeUnsafe = @(); $script:smokeDegraded = @()
    $settings = Get-Settings
    if (-not $Port) { $Port = $settings.http_port }
    if (-not $Slot) { $Slot = (Get-SlotState)?.active ?? 'blue' }
    $origin = if ($Port -eq $settings.http_port) { 'live' } elseif ($Port -eq (Get-PreviewPort)) { 'preview' } else { throw "The smoke test was pointed at port $Port, which is neither origin of the edge." }
    Invoke-Boundary "smoke $Scope $Slot $origin"
    $served = "$(Invoke-FakeExec @("$prefix-caddy", 'cat', "/etc/caddy/live/$origin") 2> $null)".Trim()
    $problems = @(
        if ($Fault) { "Injected fault: $Fault" }
        if ($served -cne $Slot) { "the $origin origin answers from '$served', not from slot $Slot" }
        foreach ($name in "$prefix-server-$Slot", "$prefix-web-$Slot") { if (-not $fx.containers.Contains($name) -or $fx.containers[$name].Status -ne 'running') { "$name is not running" } }
    )
    if ($problems.Count) { throw "Smoke test failed: $($problems -join ', ')." }
    $fx.log.Add("smoke passed $Scope $Slot")
}

# --- What the tests do and look at --------------------------------------------------------

# How an error says that the action left everything as it was.
$saysUnchanged = '(?i)nothing (was|has been|is|will be) (changed|applied|removed|done)|no change|was not changed|were not changed|unchanged'
$releaseA, $releaseB, $releaseC = 'vietstar-one:local-a8one', 'vietstar-one:local-a8two', 'vietstar-one:local-a8three'

# One action as demo.ps1 dispatches it: what it threw and what it said, warnings included.
function Invoke-DemoAction([string] $Name, [string] $Release = '', [switch] $Forced) {
    $Action, $Image, $Force = $Name, $Release, [bool] $Forced
    $thrown = ''; $said = ''
    try { $said = "$(& $acceptanceDispatch 2> $null 3>&1 6>&1)" } catch { $thrown = $_.Exception.Message }
    [pscustomobject] @{ Thrown = $thrown; Said = $said }
}
function Assert-Done($Run, [string] $What) { if ($Run.Thrown) { throw "$What failed: $($Run.Thrown)" } }

# A new, initialized instance on an empty engine.
function Reset-Acceptance {
    if (Test-Path -LiteralPath $stateBase) { Remove-Item -LiteralPath $stateBase -Recurse -Force }
    New-FakeWorld
    Assert-Done (Invoke-DemoAction 'init') 'fixture: init'
    $fx.log.Clear(); $fx.effects.Clear()
}
# Release A deployed for the first time: slot blue live.
function New-DeployedInstance {
    Reset-Acceptance
    Assert-Done (Invoke-DemoAction 'deploy' $releaseA) 'fixture: the first deployment'
    $fx.log.Clear(); $fx.effects.Clear()
}
# A second slot as a deploy leaves its standby, constructed: state, containers, Terraform state and the preview origin.
function Add-Slot([string] $Slot, [string] $Release, [string] $Role = 'standby') {
    $state = Get-SlotState
    $images = Get-ImageTags $Release
    $state.slots[$Slot] = New-SlotEntry $Release $images $Role
    if ($Role -eq 'standby') { $state.slots[$Slot].retainUntil = [DateTime]::UtcNow.AddMinutes(60).ToString('o') }
    Save-SlotState $state
    Add-FakeContainer "$prefix-server-$Slot" $images.backend
    Add-FakeContainer "$prefix-web-$Slot" $images.web
    $fx.tfState["module.backend.docker_container.server[`"$Slot`"]"] = "$prefix-server-$Slot"
    $fx.tfState["module.web.docker_container.web[`"$Slot`"]"] = "$prefix-web-$Slot"
    Write-EdgeRouting $state.active $Slot
}

# Saved state: blue live with release A, green the standby with release B; Caddy runs and serves blue.
function New-RunningInstance([switch] $WithoutStandby) {
    New-DeployedInstance
    if (-not $WithoutStandby) { Add-Slot 'green' $releaseB }
    $fx.log.Clear(); $fx.effects.Clear()
}

# One server and one renderer without a slot in their names, no slot state and no routing files.
function New-InstanceBeforeSlots {
    New-DeployedInstance
    Remove-Item -LiteralPath $slotStateFile
    Remove-Item -LiteralPath (Get-EdgeDirectory) -Recurse
    foreach ($role in 'server', 'web') {
        $old = $fx.containers["$prefix-$role-blue"]; $fx.containers.Remove("$prefix-$role-blue")
        $old.Name = "$prefix-$role"; $old.Labels['io.vietstar-one.managed-by'] = 'terraform'; $fx.containers["$prefix-$role"] = $old
    }
    foreach ($address in @($fx.tfState.Keys | Where-Object { $_ -match '\["blue"\]$' })) { $fx.tfState.Remove($address) }
    $fx.tfState['module.backend.docker_container.server'] = "$prefix-server"; $fx.tfState['module.web.docker_container.web'] = "$prefix-web"
}

# The steps of up behind its record of the slot state, each failing once. $Reads is how many times up read the
# routing before the record (twice where Caddy runs, never on a first deployment).
$upSteps = [ordered] @{
    'the storage plan' = { Set-FakeFault 'terraform plan storage' }
    'the storage apply' = { Set-FakeFault 'terraform apply' }
    'the wait for PostgreSQL' = { Set-FakeFault '*State.Health*-postgres' 'the engine did not answer' -Times -1 }
    'the Garage layout' = { Set-FakeFault 'garage init*' }
    'the migrations' = { Set-FakeFault 'engine run --rm -i*' 'the migration failed (injected)' }
    'the full plan' = { Set-FakeFault 'terraform plan' }
    'the full apply, before its first change' = { $fx.interrupt = @{ Apply = $fx.applies + 2; After = 0 } }
    'the full apply, between two changes' = { $fx.interrupt = @{ Apply = $fx.applies + 2; After = 1 } }
    'the routing after the apply' = { param($Reads) $script:routingReads = 0; $script:routingKept = $Reads; $fx.caddyRead = { $script:routingReads++; if ($script:routingReads -gt $script:routingKept) { @{ Exit = 1; Out = @(); Err = 'exec failed' } } } }
    'the wait for the instance' = { Set-FakeFault '*State.Health*-worker' 'the engine did not answer' -Times -1 }
    'the smoke test' = { Set-FakeFault 'smoke full*' }
}
# The two ups of an instance that runs: the recorded release again, and another one in place (-Force).
$upKinds = @(@{ Name = 'the recorded release'; Asked = ''; Applied = $releaseA }, @{ Name = 'another release in place'; Asked = $releaseC; Applied = $releaseC })
# The failure is over: what it left is what the next action finds.
function Clear-UpFault { $fx.faults.Clear(); $fx.caddyRead = $null; $fx.interrupt = $null; $fx.log.Clear(); $fx.effects.Clear() }

# Every file of the instance with its content, and every object of the engine with its identity.
function Get-FileSnapshot {
    @(Get-ChildItem -LiteralPath $privateDir -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
            "$([IO.Path]::GetRelativePath($privateDir, $_.FullName) -replace '\\', '/') $((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash)" }) -join "`n"
}
function Get-EngineSnapshot {
    (@($fx.containers.Values | ForEach-Object { "$($_.Name) $($_.Id) $($_.Status) $($_.Image)" } | Sort-Object) + @($fx.volumes | Sort-Object) + @($fx.networks | Sort-Object)) -join "`n"
}
function Get-SlotIds([string] $Slot) { @("$prefix-server-$Slot", "$prefix-web-$Slot" | ForEach-Object { if ($fx.containers.Contains($_)) { $fx.containers[$_].Id } else { 'gone' } }) -join ' ' }
# live/preview as Caddy answers now, or why it does not.
function Get-CaddyView {
    @(foreach ($role in 'live', 'preview') {
            $read = "$(Invoke-FakeExec @("$prefix-caddy", 'cat', "/etc/caddy/live/$role") 2> $null)".Trim()
            if ($LASTEXITCODE -eq 0) { $read } else { "unreadable($LASTEXITCODE)" }
        }) -join '/'
}
function Get-SlotSummary {
    $state = Get-SlotState
    "$($state.active): $(@($state.slots.Keys | Sort-Object | ForEach-Object { "$_ $($state.slots[$_].release) $($state.slots[$_].role) $(Get-SlotStanding $state.slots[$_])" }) -join ', ')"
}
# What changed slot containers, volumes or the network; the worker and the other shared services are not a slot.
function Get-Removals { @($fx.effects | Where-Object { $_ -match "^(remove|replace) " }) }
function Get-Changes { @($fx.effects | Where-Object { $_ -notmatch '^(garage|backup)$' }) }

# What an action that had to stop without changing anything did instead; $Files and $Engine are the snapshots before it.
function Get-ChangeProblems($Run, [string] $Files, [string] $Engine) {
    if (-not $Run.Thrown) { 'it went on to the end instead of stopping' }
    if ((Get-FileSnapshot) -cne $Files) { 'files of the instance changed' }
    $crossed = @($fx.log | Where-Object { $_ -match '^terraform (plan|apply)|^garage|^backup|^engine (run|rm|stop|start|restart|kill|container rm)\b' })
    if ($crossed.Count) { "it planned, applied or ran: $(@($crossed | ForEach-Object { $_ -replace '^(\S+ \S+).*$', '$1' } | Select-Object -Unique) -join '; ')" }
    if (Get-Changes) { "the engine changed: $((Get-Changes) -join '; ')" }
    if ((Get-EngineSnapshot) -cne $Engine) { 'containers, volumes or the network are not what they were' }
    if ($Run.Thrown -and $Run.Thrown -notmatch $saysUnchanged) { "the error does not say that nothing was changed: $($Run.Thrown)" }
}

function Complete-Acceptance {
    [Console]::SetError($acceptanceConsoleError)
    foreach ($name in $acceptanceEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $acceptanceEnvironment[$name]) }
    if (Test-Path -LiteralPath $acceptanceScratch) { Remove-Item -LiteralPath $acceptanceScratch -Recurse -Force }
}
