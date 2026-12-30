#Requires -Version 7.4
# Tests the first deployment of the real DEMO as vietstar-docs:demo-runbook
# orders it (task secrets:sync, then demo:init, then demo:deploy) and what an
# interruption at each step leaves for the next run (issue #139): init keeps
# credentials that were synchronized first, records Podman without touching
# the engine and can be repeated after stopping at any of its writes; a first
# deploy that stopped is finished by the next deploy or up, with the same
# credentials and slot; and which engine each kind of instance is given on a
# host that has only Podman. demo.ps1's own Invoke-Init, Invoke-Up and the deploy
# of demo/slots.ps1 run here, with the routing checks of demo/switch.ps1 where
# the tree has it; Terraform, the engine and the operator CLI are stand-ins.
# Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
. (Join-Path $PSScriptRoot '../lib/container-runtime.ps1')

# The demo.ps1 state the dot-sourced files and its own functions use: the real DEMO's instance name and purpose (what
# init does with synchronized secrets depends on them) in a scratch directory, under a prefix no real container has.
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar demo first deploy $([Guid]::NewGuid().ToString('N'))"
$scriptsDir = Join-Path $PSScriptRoot '..'
$root = Join-Path $scratch 'repository'
$demoDir = Join-Path $root 'infra/terraform/environments/demo'
$stateBase = Join-Path $scratch 'state/demo'
$Instance = 'default'
$prefix = "vietstar-test-first-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$purpose = 'demo'
$privateDir = Join-Path $stateBase $Instance
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$secretsFile = Join-Path $privateDir 'secrets.tfvars.json'
$historyFile = Join-Path $privateDir 'deployments.jsonl'
$Subnet = ''; $HttpPort = 0; $PreviewPort = 0; $HttpsPort = 0; $TestMailboxPort = 0; $NotifyGitHubRepo = ''
$PublicUrl = 'https://demo.example.test'
$Image = ''
$ConfirmSlotConversion = $false; $ConfirmEngineReplaced = $false; $ConfirmContract = $false; $UpdateKeycloak = $false
$ObserveSeconds = -1; $RetainMinutes = -1
$dockerArgs = @(); $Action = 'up'; $Force = $false
. (Join-Path $PSScriptRoot '../demo/runtime.ps1')
. (Join-Path $PSScriptRoot '../demo/stack.ps1')
. (Join-Path $PSScriptRoot '../demo/history.ps1')
. (Join-Path $PSScriptRoot '../demo/slots.ps1')
# What demo.ps1 loads after it once the tree has it: the checks of the saved slot state against Caddy.
if (Test-Path -LiteralPath ($switchFile = Join-Path $PSScriptRoot '../demo/switch.ps1')) { . $switchFile }

$demoAst = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot '../demo.ps1'), [ref] $null, [ref] $null)
foreach ($name in 'Write-PrivateJson', 'Read-Json', 'Get-Settings', 'Get-DefaultHttpsPort', 'Assert-Initialized', 'Invoke-Init', 'Save-Release', 'Invoke-Up') {
    $definition = $demoAst.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true)
    if (-not $definition) { throw "demo.ps1 has no function $name." }
    . ([scriptblock]::Create($definition.Extent.Text))
}

# --- Stand-ins. $fault names the step that fails once; $log is what ran, in order. ---
$script:fault, $script:engine = '', @{}
$script:log = [Collections.Generic.List[string]]::new()
$script:asked, $script:unanswered = [Collections.Generic.List[string]]::new(), [Collections.Generic.List[string]]::new()
function Step([string] $Name) {
    $script:log.Add($Name)
    if ($script:fault -ceq $Name) { $script:fault = ''; throw "interrupted at $Name" }
}
$writeJson = ${function:Write-PrivateJson}
function Write-PrivateJson([string] $File, $Value) { Step "write $(Split-Path -Leaf $File)"; & $writeJson $File $Value }
function Connect-StateBackend { Step 'backend' }
function Assert-InstanceEngine { Step 'engine proof' }
# The instance's Terraform state: nothing in it, or a network with or without a dynamic range (New-StateDocument).
function Get-WorkspaceDocument { Step 'terraform show'; $script:document }
function New-StateDocument([string] $Range) {
    $network = @{ type = 'docker_network'; mode = 'managed'; values = @{ id = 'n1'; ipam_config = @(@{ subnet = '172.31.250.0/24'; gateway = '172.31.250.1'; ip_range = $Range }) } }
    @{ values = @{ root_module = @{ resources = @(); child_modules = @(@{ address = 'module.postgres'; resources = @(@{ type = 'docker_volume'; values = @{ name = 'v' } }) }, @{ address = 'module.network'; resources = @($network) }) } } }
}
function Invoke-Checked([string] $Executable, [string[]] $Arguments) {
    if ($Executable -ceq $containerExecutable) { Invoke-TestEngine @Arguments; if ($LASTEXITCODE -ne 0) { throw "engine $($Arguments[0]) failed (exit $LASTEXITCODE)." }; return }
    if ($Executable -ne 'terraform') { throw "unexpected $Executable $Arguments" }
    Step "terraform $($Arguments[1..2] -join ' ')"
    if ($Arguments[1] -eq 'workspace' -and $Arguments[2] -eq 'list') { '* default' }
}
# The engine, however a script reaches it (Invoke-Docker, Invoke-NativeCapture, the executable itself): the pod once
# storage exists and, from the full apply on, Caddy and the slots' containers, all running. It lists containers by name
# and reads the routing files Caddy mounts; any other question, or a real executable, fails the run after the cases.
foreach ($real in 'podman', 'docker') { Set-Item "function:$real" { $script:unanswered.Add("the real engine: $args"); throw "A real engine was called: $args" } }
function Invoke-TestEngine {
    $script:asked.Add("$args")
    $caddy, $global:LASTEXITCODE = "$prefix-caddy", 0
    $names = @(if ($script:engine['pod']) { "$prefix-app" }) + @(if ($script:engine.ContainsKey('stack')) { $caddy; $script:engine['stack'] -split ',' | Where-Object { $_ } | ForEach-Object { "$prefix-server-$_"; "$prefix-web-$_" } })
    if ("$args" -cmatch "^exec $caddy cat /etc/caddy/live/(live|preview)$") {
        if ($caddy -in $names) { return Get-Content -LiteralPath (Join-Path (Get-EdgeDirectory) $Matches[1]) }
        $global:LASTEXITCODE = 1; Write-Error "Error: no such container $caddy" -ErrorAction Continue; return
    }
    $filter, $format = @($args | Where-Object { $_ -like 'name=^*$' }), $(if ('--format' -in $args) { $args[[array]::IndexOf($args, '--format') + 1] })
    if ("$args" -cnotmatch '^container ls --all ' -or $filter.Count -ne 1 -or -not $format -or $format -match '\{\{(?!\.(Names|ID|State)\}\})') {
        $script:unanswered.Add("$args"); throw "The engine stand-in has no answer for: $args"
    }
    $names | Where-Object { $_ -cmatch $filter[0].Substring(5) } | ForEach-Object { $format -replace '\{\{\.Names\}\}', $_ -replace '\{\{\.ID\}\}', "id-of-$_" -replace '\{\{\.State\}\}', 'running' }
}
$containerExecutable = 'Invoke-TestEngine'
function Test-Provisioned { [bool] $script:engine['pod'] }
function Get-Image([string] $Release) { Step 'image'; [ordered] @{ backend = "$Release-backend"; web = "$Release-web"; keycloak = "$Release-keycloak" } }
function Invoke-Plan([switch] $Apply, $ImageOverride, [string[]] $Targets = @(), $Slots, [string[]] $Allowed = @()) {
    if ($Allowed.Count) { throw 'a blue-green step ran' }
    # Every plan writes the routing files first (Get-TerraformVarArgs): Caddy reads them from its first request.
    $null = Initialize-EdgeRouting
    if ($Targets.Count) {
        # Terraform creates what its state lacks and keeps what it has: a volume is created once.
        Step 'storage volumes'
        if (-not $script:engine['volumes']) { $script:engine['volumes'] = [Guid]::NewGuid().ToString('N') }
        Step 'storage containers'
        $script:engine['pod'] = $true
        return
    }
    Step 'full apply'
    $script:engine['stack'] = @($Slots.Keys) -join ','
}
function Get-State { @{ containers = @{ value = @{ postgres = "$prefix-postgres"; garage = "$prefix-garage" } }; credentials = @{ value = @{ database_url = 'unused' } } } }
function Wait-Healthy { Step "healthy $($args[0].Count)" }
function Initialize-Garage { Step 'garage' }
function Test-Admin($State, [string] $Reference, [string[]] $Arguments) { Step "admin $Arguments"; $script:engine['schema'] = $Reference; $true }
$setRouting = ${function:Set-EdgeRouting}
function Set-EdgeRouting([string] $Live, [string] $Preview) { Step "routing $Live $Preview"; & $setRouting $Live $Preview }
function Get-InstanceContainers { [ordered] @{ postgres = "$prefix-postgres"; garage = "$prefix-garage"; caddy = "$prefix-caddy" } }
function Invoke-Smoke { Step 'smoke' }
function Add-ReleaseHistory([string] $Kind, [string] $Release, $Images, [string] $Backup, [hashtable] $Extra = @{}) {
    Step 'history'
    Add-Content -LiteralPath $historyFile -Value (@{ action = $Kind; release = $Release; slot = $Extra.slot; status = $Extra.status } | ConvertTo-Json -Compress)
}
# The blue-green deploy begins with its report: reaching it means the deploy took an existing instance's path.
function New-DeployReport { throw 'the blue-green path was taken' }

$synchronized = '{"postgres_password":"synthetic-0123456789abcdef","garage_rpc_secret":"synthetic"}' + "`n"
$release = 'vietstar-one:local-first'
function Get-FileState([string] $File) {
    $mode = if ($IsWindows) { Test-PrivateFile $File } else { [IO.File]::GetUnixFileMode($File) }
    "$([Convert]::ToHexString([IO.File]::ReadAllBytes($File))) $mode $((Get-Item -LiteralPath $File).LastWriteTimeUtc.Ticks)"
}
# What task secrets:sync leaves on a new host: the owner-only directories and the secrets file, nothing else.
function Reset-Instance {
    if (Test-Path -LiteralPath $stateBase) { Remove-Item -LiteralPath $stateBase -Recurse -Force }
    New-PrivateDirectory $stateBase; New-PrivateDirectory $privateDir
    New-PrivateFile $secretsFile $synchronized
    $script:fault = ''; $script:log.Clear(); $script:engine = @{}; $script:document = $null; $script:asked.Clear(); $script:containerExecutable = 'Invoke-TestEngine'
    $script:runtime = [pscustomobject] @{ Name = 'podman'; Detail = 'test' }
    Get-FileState $secretsFile
}
function Invoke-QuietInit { Invoke-Init 6> $null; if ($script:asked.Count) { throw "init asked the engine: $($script:asked -join '; ')" } }
function Invoke-QuietDeploy { $script:Image, $script:Action = $release, 'deploy'; Invoke-Deploy 6> $null }
function Invoke-QuietUp { $script:Action = 'up'; Invoke-Up '' 6> $null }

try {
    $null = New-Item -ItemType Directory -Path $root -Force

    # A function that demo.ps1 or demo/slots.ps1 starts to call is loaded above or given a stand-in that answers
    # for it: this names it, where the cases below would only fail with 'is not recognized', one by one.
    Test-Case 'every command that init, up and deploy call is loaded here or has a stand-in' {
        # Past where these cases stop: a Tailscale host name at init, the blue-green deploy after its report began.
        $beyond = 'Get-DeviceHost', 'Add-ReportStep', 'Invoke-Backup', 'Complete-DeployReport'
        foreach ($command in Get-Command Invoke-Init, Invoke-Up, Invoke-Deploy, Assert-SlotsReady, Assert-UpRouting, Confirm-LiveSlot -ErrorAction Ignore) {
            $calls = $command.ScriptBlock.Ast.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true)
            $missing = @($calls | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ -and $_ -notin $beyond -and -not (Get-Command $_ -ErrorAction Ignore) } | Sort-Object -Unique)
            if ($missing.Count) { throw "$($command.Name) calls $($missing -join ', '), which this test neither loads nor stands in for." }
        }
    }

    Test-Case 'init after a secrets sync records Podman, keeps the credentials and asks the engine nothing' {
        $secrets = Reset-Instance
        Assert-Equal (Get-ActionImpact 'init') 'new'
        Invoke-QuietInit
        Assert-Equal (Read-DemoRuntimeRecord) 'podman'
        Assert-Equal (Get-FileState $secretsFile) $secrets
        $settings = Get-Settings
        Assert-Equal "$($settings.name_prefix) $($settings.instance_purpose) $($settings.public_url) $($settings.http_port) $($settings.subnet)" "$prefix demo https://demo.example.test 18090 172.31.250.0/24"
        if (-not (Test-PrivateFile $settingsFile) -or -not (Test-PrivateFile (Get-DemoRuntimeFile))) { throw 'init wrote a file that is not owner-only.' }
        Assert-Equal ($script:log -join ', ') 'write runtime.json, backend, terraform workspace list, terraform workspace select, terraform show, write settings.tfvars.json, terraform show'
        Assert-Initialized
    }

    Test-Case 'init repeated on the initialized instance changes neither the record, the credentials nor the settings' {
        $secrets = Reset-Instance
        Invoke-QuietInit
        $record, $settings = (Get-FileState (Get-DemoRuntimeFile)), (Get-Content -LiteralPath $settingsFile -Raw)
        $script:log.Clear()
        Assert-Equal (Get-ActionImpact 'init') 'persist'
        # Another engine in the process cannot move the instance: the record is written once.
        $script:runtime = [pscustomobject] @{ Name = 'docker'; Detail = 'test' }
        Invoke-QuietInit
        Assert-Equal (Get-FileState (Get-DemoRuntimeFile)) $record
        Assert-Equal (Get-FileState $secretsFile) $secrets
        Assert-Equal (Get-Content -LiteralPath $settingsFile -Raw) $settings
        Assert-Equal $script:log[0..1] 'backend engine proof'
    }

    Test-Case 'init interrupted at any step is finished by running it again, with the same runtime and credentials' {
        foreach ($step in 'write runtime.json', 'backend', 'terraform workspace list', 'terraform workspace select', 'terraform show', 'write settings.tfvars.json') {
            $secrets = Reset-Instance
            $script:fault = $step
            Assert-Fails { Invoke-QuietInit } "interrupted at $step"
            if (Test-Path -LiteralPath $settingsFile) { throw "$($step): settings were written before the interruption." }
            # What the next run is given to choose from: the record once it is there, Podman first before that.
            $choice = (Get-DemoRuntimeChoice (Read-DemoRuntimeRecord) (Test-DemoInitialized) 'auto' $false $true) -join ','
            Assert-Equal "$step -> $choice" "$step -> $(if ($step -eq 'write runtime.json') { 'podman,docker' } else { 'podman' })"
            Invoke-QuietInit
            # Not deployed yet, so still a new instance: it gets the range for dynamic addresses.
            Assert-Equal "$step -> $(Read-DemoRuntimeRecord) $((Get-Settings).dynamic_range)" "$step -> podman True"
            Assert-Equal (Get-FileState $secretsFile) $secrets
            Assert-Initialized
            if (@(Get-ChildItem -LiteralPath $privateDir -Filter '*.tmp' -Force).Count) { throw "$($step): a temporary file was left." }
        }
    }

    # A network keeps the range it was created with, so the setting is what the network has: on for a new instance,
    # and never written into the settings of an instance that has none.
    Test-Case 'init reserves the dynamic range for a new instance only' {
        $null = Reset-Instance
        $said = "$(Invoke-Init 6>&1)"
        if ($said -notlike '*subnet 172.31.250.0/24; containers without a fixed address get theirs from 172.31.250.128/25.*') { throw "init said: $said" }
        Assert-Equal (Get-Settings).dynamic_range $true
        # Settings from before the range, whether the instance was deployed or not.
        foreach ($document in $null, (New-StateDocument '')) {
            $settings = Get-Settings; $settings.Remove('dynamic_range'); & $writeJson $settingsFile $settings
            $script:document = $document
            $said = "$(Invoke-Init 6>&1)"
            if ($said -notlike '*subnet 172.31.250.0/24, without a reserved range *') { throw "init said: $said" }
            if ((Get-Settings).Contains('dynamic_range')) { throw 'init gave an existing instance the range.' }
        }
        # The settings file was lost: the network in the state decides.
        foreach ($range in '', '172.31.250.128/25') {
            Remove-Item -LiteralPath $settingsFile
            $script:document = New-StateDocument $range
            Invoke-QuietInit
            Assert-Equal "'$range' -> $((Get-Settings).dynamic_range)" "'$range' -> $([bool] $range)"
        }
    }

    Test-Case 'the first deploy provisions storage, migrates, starts slot blue and records the release' {
        $secrets = Reset-Instance
        Invoke-QuietInit; $script:log.Clear()
        Invoke-QuietDeploy
        Assert-Equal ($script:log -join ', ') 'image, write slots.json, storage volumes, storage containers, write slots.json, healthy 2, garage, write slots.json, admin migrate, write slots.json, full apply, write slots.json, write settings.tfvars.json, routing blue blue, write slots.json, healthy 3, garage, write slots.json, smoke, write slots.json, history'
        Assert-Equal "$((Get-SlotState).active) $((Get-Settings).release) $((Get-Settings).images.backend)" "blue $release $release-backend"
        Assert-Equal (Get-FileState $secretsFile) $secrets
    }

    # Where a first deploy can stop, and what finishes it. Until the release is recorded (Save-Release) the instance
    # has no deployed release: the next deploy runs the first deployment again on what is there. After that it is
    # a deployed instance whose check failed: task demo:up repeats the check, and a deploy is a blue-green one.
    Test-Case 'a first deploy interrupted before its release is recorded is finished by the next deploy' {
        foreach ($step in 'image', 'write slots.json', 'storage volumes', 'storage containers', 'healthy 2', 'garage', 'admin migrate', 'full apply', 'write settings.tfvars.json') {
            $secrets = Reset-Instance
            Invoke-QuietInit; $script:log.Clear()
            $script:fault = $step
            Assert-Fails { Invoke-QuietDeploy } "interrupted at $step"
            $volumes, $record = $script:engine['volumes'], (Get-FileState (Get-DemoRuntimeFile))
            if ((Get-Settings)['images']) { throw "$($step): a release was recorded before the deployment finished." }
            if (Test-Path -LiteralPath $historyFile) { throw "$($step): the history records a deploy that did not finish." }
            $script:log.Clear()
            Invoke-QuietDeploy
            Assert-Equal "$step -> $($script:log[-1]) $((Get-SlotState).active) $((Get-Settings).release) $($script:engine['stack']) $($script:engine['schema'])" "$step -> history blue $release blue $release-backend"
            Assert-Equal "$step -> $(@(Get-Content -LiteralPath $historyFile).Count)" "$step -> 1"
            # The retry keeps the volumes, the credentials and the runtime of the first attempt.
            if ($volumes) { Assert-Equal "$step -> $($script:engine['volumes'])" "$step -> $volumes" }
            Assert-Equal (Get-FileState $secretsFile) $secrets
            Assert-Equal (Get-FileState (Get-DemoRuntimeFile)) $record
        }
    }

    Test-Case 'a first deploy that failed after recording its release is checked again with up, and deployed over blue-green' {
        foreach ($step in 'routing blue blue', 'healthy 3', 'smoke') {
            $null = Reset-Instance
            Invoke-QuietInit
            $script:fault = $step
            Assert-Fails { Invoke-QuietDeploy } "interrupted at $step"
            Assert-Equal "$step -> $((Get-Settings).release)" "$step -> $release"
            # It never passed its checks, so another deploy would keep it as the standby: only with -Force.
            Assert-Fails { Invoke-QuietDeploy } '*first deployment that never passed its validation and smoke test. Nothing was changed. task demo:up*repeats them*-Force*'
            $Force = $true
            Assert-Fails { Invoke-QuietDeploy } 'the blue-green path was taken'
            $Force = $false
            $script:log.Clear()
            Invoke-QuietUp
            Assert-Equal "$step -> $($script:log[-2]) $((Get-SlotState).active) $($script:engine['stack'])" "$step -> smoke blue blue"
        }
    }

    Test-Case 'a deploy to a running instance never repeats the first deployment' {
        $null = Reset-Instance
        Invoke-QuietInit; Invoke-QuietDeploy; $script:log.Clear()
        Assert-Fails { Invoke-QuietDeploy } 'the blue-green path was taken'
        Assert-Equal ($script:log -join ', ') ''
        # An instance from before blue-green slots has no slot state and no slot container: it is converted deliberately, never by a deploy.
        Remove-Item -LiteralPath (Join-Path $privateDir 'slots.json'); $script:engine['stack'] = ''
        $settings = Get-Settings; $settings.Remove('images'); & $writeJson $settingsFile $settings
        Assert-Fails { Invoke-QuietDeploy } '*predates blue-green slots*'
        Assert-Equal ($script:log -join ', ') ''
    }

    # The routing checks of demo/switch.ps1 themselves, in up (Assert-UpRouting) and in a deploy (Confirm-LiveSlot).
    if (Get-Command Assert-UpRouting -ErrorAction Ignore) {
        Test-Case 'up and deploy read the routing from Caddy and stop when it serves a slot the saved state does not name' {
            $null = Reset-Instance
            Invoke-QuietInit; Invoke-QuietDeploy
            $slots = Get-Content -LiteralPath (Join-Path $privateDir 'slots.json') -Raw
            Write-EdgeRouting 'green' 'green'
            foreach ($action in { Invoke-QuietUp }, { Invoke-QuietDeploy }) {
                $script:log.Clear(); $script:asked.Clear()
                Assert-Fails $action '*Caddy serves the live origin from slot green, but the saved slot state names slot blue*holds no release for slot green*nothing was changed*'
                Assert-Equal (@($script:log | Where-Object { $_ -ne 'image' }) -join ', ') ''
                if (-not ($script:asked -like "exec $prefix-caddy cat *")) { throw 'Caddy was not asked which slot it serves.' }
            }
            Assert-Equal (Get-Content -LiteralPath (Join-Path $privateDir 'slots.json') -Raw) $slots
        }
    } else { Write-Host '  skip  the routing checks of demo/switch.ps1: this tree does not have it' }

    Test-Case 'settings that lost their release on an instance that deployed before are refused, not deployed as a first deployment' {
        $null = Reset-Instance
        Invoke-QuietInit; Invoke-QuietDeploy
        $settings = Get-Settings; $settings.Remove('images'); $settings.Remove('release'); & $writeJson $settingsFile $settings
        $slots = Get-Content -LiteralPath (Join-Path $privateDir 'slots.json') -Raw
        $script:log.Clear()
        # One slot, but the history shows a completed deployment.
        Assert-Fails { Invoke-QuietDeploy } '*name no release*nothing was changed*'
        Assert-Equal "$($script:log -join ', ') $(Get-Content -LiteralPath (Join-Path $privateDir 'slots.json') -Raw)" " $slots"
        # Two slots, even without a history.
        Remove-Item -LiteralPath $historyFile
        $state = Get-SlotState; $state.slots['green'] = New-SlotEntry 'vietstar-one:local-second' (Get-Image 'vietstar-one:local-second') 'standby'
        & $writeJson (Join-Path $privateDir 'slots.json') $state
        $slots = Get-Content -LiteralPath (Join-Path $privateDir 'slots.json') -Raw
        $script:log.Clear()
        Assert-Fails { Invoke-QuietDeploy } '*name no release*nothing was changed*'
        Assert-Equal ($script:log -join ', ') ''
        Assert-Equal (Get-Content -LiteralPath (Join-Path $privateDir 'slots.json') -Raw) $slots
    }

    # --- The runtime each kind of instance is given (demo/runtime.ps1, Select-ContainerRuntime) ---

    # Selects the runtime as demo.ps1 does, on a host whose engines are stand-ins: Podman answers, Docker only
    # with -Docker, and the engine that was not chosen holds the instance's objects only with -Foreign present.
    function Select-TestRuntime([string] $Preference = 'auto', [string] $Impact = 'read', [switch] $Docker, [string] $Foreign = 'absent') {
        function Get-PodmanRuntime { [pscustomobject] @{ Name = 'podman'; Executable = 'podman'; Arguments = @('--remote=false'); Endpoint = 'unix:///fake-podman.sock'; Detail = 'test' } }
        function Get-DockerRuntime {
            if (-not $Docker) { throw 'Docker CLI is not installed.' }
            [pscustomobject] @{ Name = 'docker'; Executable = 'docker'; Arguments = @(); Endpoint = 'unix:///fake-docker.sock'; Detail = 'test' }
        }
        function Find-ForeignRuntimeObjects([string] $Chosen) {
            [pscustomobject] @{ Runtime = $(if ($Chosen -eq 'podman') { 'docker' } else { 'podman' }); State = $Foreign; Reason = "test: $Foreign"; Objects = @() }
        }
        $saved = $env:DOCKER_HOST, $env:DOCKER_CONTEXT, $env:VIETSTAR_CONTAINER_RUNTIME
        try {
            $env:DOCKER_HOST = $null; $env:DOCKER_CONTEXT = $null; $env:VIETSTAR_CONTAINER_RUNTIME = $Preference
            Select-ContainerRuntime $Impact
            $script:runtime.Name
        } finally { $env:DOCKER_HOST, $env:DOCKER_CONTEXT, $env:VIETSTAR_CONTAINER_RUNTIME = $saved }
    }
    $stateFile = Get-DemoStateFile
    # Rootless Podman is a Linux runtime: elsewhere the automatic choice is Docker (demo-runtime.tests.ps1).
    $podmanHost = [bool] $IsLinux

    Test-Case 'a new instance on a Podman-only host runs on Podman' {
        if (-not $podmanHost) { return }
        $null = Reset-Instance
        Remove-Item -LiteralPath $secretsFile
        Assert-Equal (Select-TestRuntime) 'podman'
        Assert-Equal (Select-TestRuntime 'podman') 'podman'
        Assert-Fails { Select-TestRuntime 'docker' } '*Docker CLI is not installed*'
    }

    # Issue #139: with the runtime on auto this asked for the docker CLI, and with podman it was refused as a switch.
    Test-Case 'secrets synchronized before init do not stop a Podman-only host from choosing Podman' {
        if (-not $podmanHost) { return }
        foreach ($preference in 'auto', 'podman') {
            $secrets = Reset-Instance
            Assert-Equal (Select-TestRuntime $preference (Get-ActionImpact 'init')) 'podman'
            Invoke-QuietInit
            Assert-Equal "$preference -> $(Read-DemoRuntimeRecord)" "$preference -> podman"
            Assert-Equal (Select-TestRuntime $preference 'change') 'podman'
            Assert-Fails { Select-TestRuntime 'docker' -Docker } '*runs on podman (recorded at init)*'
            Assert-Equal (Get-FileState $secretsFile) $secrets
        }
    }

    Test-Case 'secrets synchronized before init leave Docker to an operator who names it' {
        $null = Reset-Instance
        Assert-Equal (Select-TestRuntime 'docker' 'new' -Docker) 'docker'
        if ($podmanHost) { Assert-Equal (Select-TestRuntime 'auto' 'new' -Docker) 'podman' }
        # Docker Desktop on Windows: the only choice of a new instance there, secrets or not.
        Assert-Equal (Get-DemoRuntimeChoice $null (Test-DemoInitialized) 'auto' $false $false) 'docker'
    }

    Test-Case 'a legacy Docker instance on a host without Docker is refused with the reason, never moved to Podman' {
        foreach ($evidence in $settingsFile, $stateFile) {
            $null = Reset-Instance
            Set-Content -LiteralPath $evidence -Value '{}'
            Assert-Fails { Select-TestRuntime } "*Instance 'default' has settings or Terraform state but no runtime record*so it runs on Docker*Docker CLI is not installed*runtime.json*"
            Assert-Fails { Select-TestRuntime 'podman' } '*initialized before runtimes were recorded*cannot switch to Podman*'
            Assert-Equal (Select-TestRuntime -Docker) 'docker'
            if (Test-Path -LiteralPath (Get-DemoRuntimeFile)) { throw 'A refused selection wrote a runtime record.' }
        }
    }

    Test-Case 'an unrecorded instance is refused when the engine that was not chosen holds its objects' {
        foreach ($evidence in '', $settingsFile) {
            $null = Reset-Instance
            if ($evidence) { Set-Content -LiteralPath $evidence -Value '{}' }
            Assert-Fails { Select-TestRuntime -Docker -Foreign present } '*no recorded runtime*both engines hold objects*Refusing to guess*VIETSTAR_CONTAINER_RUNTIME*'
            # An explicit choice names the engine whose volumes hold the data.
            if ($evidence) { Assert-Equal (Select-TestRuntime 'docker' -Docker -Foreign present) 'docker' }
        }
        # Secrets alone prove no engine: naming one does not start an empty instance beside the other engine's objects.
        $null = Reset-Instance
        foreach ($choice in @('docker') + @(if ($podmanHost) { 'podman' })) {
            Assert-Fails { Select-TestRuntime $choice 'new' -Docker -Foreign present } "*has secrets but no settings, state or runtime record*holds objects*Nothing was changed*"
            Assert-Equal (Select-TestRuntime $choice 'new' -Docker) $choice
        }
        Remove-Item -LiteralPath $secretsFile
        Assert-Equal (Select-TestRuntime 'docker' 'new' -Docker -Foreign present) 'docker'
    }

    # The real DEMO of a Podman host: record, settings, secrets and state.
    Test-Case 'an existing Podman instance is selected on Podman whatever the other engine holds' {
        $null = Reset-Instance
        Invoke-QuietInit
        Set-Content -LiteralPath $stateFile -Value '{}'
        foreach ($impact in 'read', 'persist', 'change', 'recovery', 'destructive') {
            Assert-Equal (Select-TestRuntime 'auto' $impact -Docker -Foreign present) 'podman'
            Assert-Equal "$script:runtimeUnverified" ''
        }
        Assert-Equal (Select-TestRuntime 'podman') 'podman'
        Assert-Fails { Select-TestRuntime 'docker' -Docker } '*runs on podman (recorded at init)*'
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
if ($script:unanswered.Count) { $failures.Add("The engine stand-in was asked what it does not answer: $(@($script:unanswered | Sort-Object -Unique) -join '; ')") }
Complete-TestRun
