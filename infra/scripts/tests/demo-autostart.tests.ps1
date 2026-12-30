#Requires -Version 7.4
# Tests the start of a DEMO instance after a reboot (infra/scripts/demo-autostart.ps1, demo/autostart.ps1) in a
# scratch home: the text of the systemd user unit, the file that install and remove touch, and what the unit runs
# against a stand-in engine and a stand-in demo.ps1 that records its calls. No systemd, engine or instance is used.
# Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/container-runtime.ps1')

$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar autostart $([Guid]::NewGuid().ToString('N'))"
$entry = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../demo-autostart.ps1'))
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$scriptsDir = Join-Path $root 'infra/scripts'
$Instance, $prefix = 'verify', 'vietstar-one-demo-verify'
$stateBase = Join-Path $scratch 'state'
$privateDir = Join-Path $stateBase $Instance
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$demoScript = Join-Path $scratch 'demo.ps1'
$callLog = Join-Path $scratch 'calls'
. (Join-Path $PSScriptRoot '../demo/closed.ps1')
. (Join-Path $PSScriptRoot '../demo/autostart.ps1')

$saved = @{}
foreach ($name in 'XDG_CONFIG_HOME', 'VIETSTAR_TEST_CALLS', 'VIETSTAR_TEST_FAIL') { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }
function Skip-Wait { $script:pauses++ }
Set-Alias -Name Start-Sleep -Value Skip-Wait
function Get-PodmanRuntime {
    $script:asked++
    if ($script:engine) { throw $script:engine }
    [pscustomobject] @{ Detail = 'stand-in engine' }
}
function Get-Calls { if (Test-Path -LiteralPath $callLog) { (Get-Content -LiteralPath $callLog) -join ',' } }

# An initialized instance on $Runtime ('': no record) that runs release-a ($Deployed), and nothing in the unit directory.
function Reset-Autostart([string] $Runtime = 'podman', [bool] $Deployed = $true) {
    Remove-Item -LiteralPath $stateBase, $env:XDG_CONFIG_HOME, $callLog -Recurse -Force -ErrorAction Ignore
    $null = New-Item -ItemType Directory -Path $privateDir -Force
    if ($Runtime) { [IO.File]::WriteAllText((Join-Path $privateDir 'runtime.json'), "{`"runtime`":`"$Runtime`"}") }
    $settings = @{ http_port = 18190 }
    if ($Deployed) { $settings.release = 'release-a'; $settings.images = @{ backend = 'a' } }
    [IO.File]::WriteAllText($settingsFile, ($settings | ConvertTo-Json))
    $script:engine = ''; $script:asked = 0; $script:pauses = 0; $env:VIETSTAR_TEST_FAIL = ''
}
# What a call said, on every stream.
function Get-Said([scriptblock] $Action) { "$(& $Action 3>&1 6>&1)" }
function Get-Tree { @(Get-ChildItem -LiteralPath $env:XDG_CONFIG_HOME -Recurse -Force -ErrorAction Ignore | Where-Object { -not $_.PSIsContainer } | ForEach-Object Name) -join ',' }
function Enable-StandIn([string] $Name) {
    $wants = Join-Path (Get-UserUnitDirectory) 'default.target.wants'
    $null = New-Item -ItemType Directory -Path $wants -Force
    $null = New-Item -ItemType SymbolicLink -Path (Join-Path $wants $Name) -Target "../$Name"
}

try {
    $null = New-Item -ItemType Directory -Path $scratch
    $env:XDG_CONFIG_HOME = Join-Path $scratch 'config'
    $env:VIETSTAR_TEST_CALLS = $callLog
    [IO.File]::WriteAllText($demoScript, @'
param([string] $Action, [string] $Instance)
Add-Content -LiteralPath $env:VIETSTAR_TEST_CALLS -Value "$Action $Instance"
if ($env:VIETSTAR_TEST_FAIL -eq $Action) { exit 1 }
'@)

    Test-Case 'no operator script enables, starts or stops a unit, or changes lingering' {
        $checked = 0
        foreach ($file in Get-ChildItem -LiteralPath $scriptsDir -Recurse -Filter '*.ps1' | Where-Object FullName -NotLike (Join-Path $scriptsDir 'tests/*')) {
            $ast = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref] $null, [ref] $null)
            foreach ($call in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -match '^(systemctl|loginctl)$' }, $true)) {
                $checked++
                if ($call.Extent.Text -match '\b(enable|disable|enable-linger|disable-linger|start|stop|restart|reenable|mask|link|daemon-reload)\b') { throw "$($file.Name):$($call.Extent.StartLineNumber) runs '$($call.Extent.Text)'." }
            }
        }
        if (-not $checked) { throw 'The check found no systemctl call at all, not even the reads.' }
    }

    Test-Case 'the operator tasks are show, install and remove; the run action is the unit''s alone' {
        $tasks = Get-Content -LiteralPath (Join-Path $root 'infra/tasks/demo.yml') -Raw
        Assert-Equal (@([regex]::Matches($tasks, 'demo-autostart\.ps1 (\S+)') | ForEach-Object { $_.Groups[1].Value }) -join ',') 'show,install,remove'
    }

    if (-not $IsLinux) {
        Test-Case 'every action is refused outside Linux' {
            foreach ($entryPoint in 'Show-Autostart', 'Install-Autostart', 'Remove-Autostart', 'Invoke-Autostart') { Assert-Fails { & $entryPoint } '*rootless Podman on Linux*' }
        }
        Write-Host '  skip  the unit, its installation and its run: systemd, setpriv and Unix paths are Linux only, and the case above shows that nothing else is reached here'
        Complete-TestRun
        return
    }

    # The tools' directories come from PATH; the unit's text must not depend on this machine's.
    function Get-ToolDirectory([string] $Name) { "/tools/$Name" }

    Test-Case 'the unit starts one instance once, after the socket, and carries what a service manager lacks' {
        $unit = Get-AutostartUnit '/opt/pwsh'
        # A percent sign in a path starts a specifier in a unit, so it is doubled there.
        $rootText, $stateText = $root.Replace('%', '%%'), $stateBase.Replace('%', '%%')
        foreach ($line in 'After=podman.socket', 'Type=oneshot', 'RemainAfterExit=yes', 'Restart=no', 'KillMode=process', 'TimeoutStartSec=20min', 'UnsetEnvironment=INVOCATION_ID', "SyslogIdentifier=$prefix-autostart", 'Environment=NO_COLOR=1', 'WantedBy=default.target', "WorkingDirectory=$rootText",
            'Environment="PATH=/tools/terraform:/tools/podman:/tools/setpriv:/usr/local/bin:/usr/bin:/bin"', "Environment=`"VIETSTAR_DEMO_STATE_DIR=$stateText`"",
            "ExecStart=`"/opt/pwsh`" `"-NoProfile`" `"-NonInteractive`" `"-File`" `"$($scriptsDir.Replace('%', '%%'))/demo-autostart.ps1`" `"run`" `"-Instance`" `"verify`"") {
            if (@($unit -split "`n" | Where-Object { $_ -ceq $line }).Count -ne 1) { throw "'$line' is not once in: $unit" }
        }
        # Without the checkout's and the state's paths, which may hold any word.
        $unit = $unit.Replace($rootText, '').Replace($stateText, '')
        if ($unit -match '(?im)^Exec\w+=.*(--all|podman|deploy|demo:up|apply|pull)' -or $unit -match 'podman-restart|\r' -or @([regex]::Matches($unit, '(?m)^Exec')).Count -ne 1) { throw $unit }
    }

    Test-Case 'a path with a space or a percent sign reaches systemd as it is, in every line that holds one' {
        $root, $scriptsDir, $stateBase = '/a b/100%h', '/a b/100%h/infra/scripts', '/st%t'
        $unit = (Get-AutostartUnit '/p%n/pwsh') -split "`n"
        foreach ($line in 'WorkingDirectory=/a b/100%%h', 'Environment="VIETSTAR_DEMO_STATE_DIR=/st%%t"') { if ($line -cnotin $unit) { throw "'$line' is not in: $unit" } }
        if (-not @($unit -clike 'ExecStart="/p%%n/pwsh" * "/a b/100%%h/infra/scripts/demo-autostart.ps1" *').Count) { throw "$unit" }
    }

    Test-Case 'install refuses a path the unit cannot hold safely, whichever it is, and writes nothing' {
        Reset-Autostart
        foreach ($bad in '/a"b', '/a\b', '/a\', '/a$b', "/a`nExecStart=/bin/x", '/a ') {
            foreach ($name in 'root', 'stateBase') {
                Assert-Fails { Set-Variable -Name $name -Value $bad; Install-Autostart } '*cannot hold the path*Nothing was changed*'
            }
            if ($bad -cne '/a ') { Assert-Fails { Get-AutostartUnit "$bad/pwsh" } '*cannot hold the path*' }
        }
        Assert-Fails { Get-AutostartUnit "/it's/pwsh" } '*executable has an apostrophe*Nothing was changed*'
        Assert-Equal (Get-Tree) ''
    }

    Test-Case 'install writes the unit file and nothing else, names the owner''s steps, and changes nothing the second time' {
        Reset-Autostart
        $said = Get-Said { Install-Autostart }
        foreach ($step in 'Nothing was enabled or started', 'loginctl enable-linger', 'systemctl --user enable --now podman.socket', "systemctl --user enable $prefix.service") { if (-not $said.Contains($step)) { throw "'$step' is not in: $said" } }
        Assert-Equal (Get-Tree) "$prefix.service"
        Assert-Equal ([IO.File]::ReadAllText((Get-AutostartUnitFile))) (Get-AutostartUnit)
        $written = (Get-Item -LiteralPath (Get-AutostartUnitFile)).LastWriteTimeUtc.Ticks
        if ((Get-Said { Install-Autostart }) -notlike '*is up to date*') { throw 'The second install did not find it up to date.' }
        Assert-Equal (Get-Item -LiteralPath (Get-AutostartUnitFile)).LastWriteTimeUtc.Ticks $written
        Assert-Equal "$(Get-Calls)$script:asked" '0'
    }

    Test-Case 'install brings an older text of this unit up to date, and leaves a file it did not write alone' {
        Reset-Autostart
        $null = Get-Said { Install-Autostart }
        $file = Get-AutostartUnitFile
        [IO.File]::WriteAllText($file, [IO.File]::ReadAllText($file).Replace('/tools/terraform', '/tools/old'))
        if ((Get-Said { Show-Autostart }) -notlike '*installed with another text*not enabled*') { throw 'show did not tell.' }
        $null = Get-Said { Install-Autostart }
        Assert-Equal ([IO.File]::ReadAllText($file)) (Get-AutostartUnit)
        [IO.File]::WriteAllText($file, "[Service]`nExecStart=/bin/true`n")
        Assert-Fails { Install-Autostart } '*was not written by this task*'
        Assert-Fails { Remove-Autostart } '*was not written by this task*'
        Assert-Equal ([IO.File]::ReadAllText($file)) "[Service]`nExecStart=/bin/true`n"
    }

    Test-Case 'install refuses an instance that is not initialized or runs on Docker' {
        foreach ($runtime in 'docker', '') { Reset-Autostart $runtime; Assert-Fails { Install-Autostart } '*runs on Docker*' }
        Reset-Autostart
        Remove-Item -LiteralPath $settingsFile
        Assert-Fails { Install-Autostart } '*not initialized*'
        Assert-Equal (Get-Tree) ''
    }

    Test-Case 'podman-restart.service beside the unit is warned about' {
        Reset-Autostart
        if ((Get-Said { Install-Autostart }) -like '*starts every container*') { throw 'Warned without a reason.' }
        Enable-StandIn 'podman-restart.service'
        if ((Get-Said { Install-Autostart }) -notlike '*podman-restart.service is enabled*starts every container*') { throw 'No warning.' }
    }

    Test-Case 'remove deletes this instance''s unit file once the owner disabled it, and nothing else' {
        Reset-Autostart
        $null = Get-Said { Install-Autostart }
        [IO.File]::WriteAllText((Join-Path (Get-UserUnitDirectory) 'vietstar-one-demo.service'), 'another instance')
        Enable-StandIn "$prefix.service"
        Assert-Fails { Remove-Autostart } "*still enabled*systemctl --user disable $prefix.service*"
        Assert-Equal (Test-Path -LiteralPath (Get-AutostartUnitFile)) 'True'
        Remove-Item -LiteralPath (Join-Path (Get-UserUnitDirectory) "default.target.wants/$prefix.service")
        if ((Get-Said { Remove-Autostart }) -notlike '*keeps running*') { throw 'It did not say what stays.' }
        Assert-Equal (Get-Tree) 'vietstar-one-demo.service'
        if ((Get-Said { Remove-Autostart }) -notlike '*nothing to remove*') { throw 'The second removal is not a no-op.' }
        Assert-Equal "$(Get-Calls)" ''
    }

    Test-Case 'the unit runs the ordered start, then the smoke test, each time it is started' {
        Reset-Autostart
        if ((Get-Said { Invoke-Autostart }) -notlike '*started in order and passed the smoke test*') { throw 'No success line.' }
        Assert-Equal (Get-Calls) 'start verify,smoke verify'
        $null = Get-Said { Invoke-Autostart }
        Assert-Equal (Get-Calls) 'start verify,smoke verify,start verify,smoke verify'
    }

    Test-Case 'an engine that comes late is waited for; one that never answers ends the run, with the resolver''s diagnosis' {
        Reset-Autostart
        function Get-PodmanRuntime { if (++$script:asked -lt 3) { throw 'not yet' }; [pscustomobject] @{ Detail = 'late engine' } }
        $null = Get-Said { Invoke-Autostart }
        Assert-Equal "$script:asked $script:pauses $(Get-Calls)" '3 2 start verify,smoke verify'
        foreach ($why in 'The rootless Podman socket is missing. Run systemctl --user enable --now podman.socket.',
            'The rootless Podman socket /run/x is missing although podman.socket is active (listening). Run systemctl --user restart podman.socket') {
            Reset-Autostart
            $script:engine = $why
            function Get-PodmanRuntime { $script:asked++; throw $script:engine }
            Assert-Fails { Invoke-Autostart } "*did not answer after 20 attempts, and no container was started. $why"
            Assert-Equal "$script:asked $script:pauses $(Get-Calls)" '20 19 '
        }
    }

    Test-Case 'an instance closed on purpose stays closed: nothing is asked or started, and the recovery is named' {
        foreach ($case in @{ changed = $false; next = 'its data is whole*Next: task demo:start -- -Instance verify starts it again*' },
            @{ changed = $true; next = 'half changed*Next: task demo:start -- -Instance verify *, then task demo:restore -- -Instance verify -Path "/backups/a" -ConfirmRestore' }) {
            Reset-Autostart
            [IO.File]::WriteAllText($closedFile, (@{ action = 'restore'; at = 'then'; changed = $case.changed; backup = '/backups/a' } | ConvertTo-Json))
            Assert-Fails { Invoke-Autostart } "*closed on purpose by restore (then)*No container was started*"
            Assert-Fails { Invoke-Autostart } "*$($case.next)"
            Assert-Equal "$script:asked$(Get-Calls)$(Test-Path -LiteralPath $closedFile)" '0True'
        }
    }

    Test-Case 'an action ends with the unit''s script, and keeps the instance''s lock until its engine command has ended' {
        Reset-Autostart
        $keep = [IO.File]::ReadAllText($demoScript)
        $lock, $begun, $ended, $run = 'lock', 'begun', 'ended', 'run.ps1' | ForEach-Object { Join-Path $scratch $_ }
        $env:VIETSTAR_TEST_CALLS = $scratch
        # An engine command that runs for a while, and must not be interrupted.
        [IO.File]::WriteAllText($demoScript, @'
$lock = [IO.File]::Open("$env:VIETSTAR_TEST_CALLS/lock", 'OpenOrCreate', 'ReadWrite', 'None')
& sh -c 'trap "exit 1" TERM; : > "$1/begun"; sleep 1; sleep 1; : > "$1/ended"' engine $env:VIETSTAR_TEST_CALLS
Set-Content -LiteralPath "$env:VIETSTAR_TEST_CALLS/went-on" -Value x
'@)
        $quoted = [Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($demoScript)
        [IO.File]::WriteAllText($run, "`$demoScript, `$Instance = '$quoted', 'verify'`n`$endInOrder = @'`n$endInOrder`n'@`nfunction Invoke-DemoAction { $((Get-Command Invoke-DemoAction).Definition) }`nInvoke-DemoAction start")
        $unit = Start-Process ([Environment]::ProcessPath) -ArgumentList '-NoProfile', '-File', "`"$run`"" -PassThru
        try {
            for ($i = 0; $i -lt 200 -and -not (Test-Path -LiteralPath $begun); $i++) { [Threading.Thread]::Sleep(100) }
            Assert-Fails { [IO.File]::Open($lock, 'Open', 'ReadWrite', 'None') } '*being used by another process*'
            # What systemd sends to the main process alone.
            & kill -TERM $unit.Id
            for ($i = 0; ; $i++) {
                try { [IO.File]::Open($lock, 'Open', 'ReadWrite', 'None').Dispose(); break } catch { if ($i -gt 400) { throw 'The action went on after the script had ended.' } }
                [Threading.Thread]::Sleep(50)
            }
            Assert-Equal "$(Test-Path -LiteralPath $ended) $(Test-Path -LiteralPath (Join-Path $scratch 'went-on'))" 'True False'
        } finally {
            if (-not $unit.HasExited) { $unit.Kill() }
            $env:VIETSTAR_TEST_CALLS = $callLog
            [IO.File]::WriteAllText($demoScript, $keep)
        }
    }

    Test-Case 'an engine command that hangs is told to end after half a minute, and then killed' {
        # Half a minute is 150 turns; here 5, and 10 for the kill.
        $short = $endInOrder.Replace(' 150)', ' 5)').Replace(' 300)', ' 10)')
        $script, $told = 'hang.sh', 'told' | ForEach-Object { Join-Path $scratch $_ }
        [IO.File]::WriteAllText($script, $short)
        $command = Join-Path $scratch 'hang-command.sh'
        [IO.File]::WriteAllText($command, 'trap ": > \"$1\"" TERM; : > "$1.begun"; while :; do sleep 0.1; done')
        $action = Join-Path $scratch 'hang.ps1'
        [IO.File]::WriteAllText($action, 'param($Command, $Told) & sh $Command $Told; Set-Content -LiteralPath "$Told.on" -Value x')
        $shell = Start-Process sh -ArgumentList "`"$script`"", "`"$([Environment]::ProcessPath)`"", '-NoProfile', '-File', "`"$action`"", "`"$command`"", "`"$told`"" -PassThru
        try {
            for ($i = 0; $i -lt 200 -and -not (Test-Path -LiteralPath "$told.begun"); $i++) { [Threading.Thread]::Sleep(100) }
            & kill -TERM $shell.Id
            if (-not $shell.WaitForExit(15000)) { throw 'The command was not killed.' }
            Assert-Equal "$($shell.ExitCode) $(Test-Path -LiteralPath $told) $(Test-Path -LiteralPath "$told.on")" '143 True False'
        } finally { if (-not $shell.HasExited) { $shell.Kill($true) } }
    }

    Test-Case 'an action without an engine command ends at once and quietly, and one whose shell is killed ends with it' {
        $begun, $script, $said = 'waiting', 'wait.sh', 'said' | ForEach-Object { Join-Path $scratch $_ }
        [IO.File]::WriteAllText($script, $endInOrder)
        foreach ($signal in 'TERM', 'KILL') {
            Remove-Item -LiteralPath $begun -ErrorAction Ignore
            $env:VIETSTAR_TEST_CALLS = $begun
            $shell = Start-Process sh -ArgumentList "`"$script`"", "`"$([Environment]::ProcessPath)`"", '-NoProfile', '-Command', '"[IO.File]::WriteAllText($env:VIETSTAR_TEST_CALLS + 1, $PID); [IO.File]::Move($env:VIETSTAR_TEST_CALLS + 1, $env:VIETSTAR_TEST_CALLS); [Threading.Thread]::Sleep(60000)"' -PassThru -RedirectStandardError $said
            try {
                for ($i = 0; $i -lt 200 -and -not (Test-Path -LiteralPath $begun); $i++) { [Threading.Thread]::Sleep(100) }
                $action = Get-Process -Id ([int] [IO.File]::ReadAllText($begun))
                & kill "-$signal" $shell.Id
                if (-not $action.WaitForExit(10000)) { $action.Kill(); throw "The action went on after $signal to its shell." }
                $null = $shell.WaitForExit(10000)
                Assert-Equal ([IO.File]::ReadAllText($said)) ''
            } finally {
                $env:VIETSTAR_TEST_CALLS = $callLog
                if (-not $shell.HasExited) { $shell.Kill() }
            }
        }
    }

    Test-Case 'a failed start or smoke test ends the run with its step and the next command, and nothing is repeated' {
        Reset-Autostart
        $env:VIETSTAR_TEST_FAIL = 'start'
        Assert-Fails { $null = Get-Said { Invoke-Autostart } } '*the ordered start failed (exit 1*task demo:status -- -Instance verify*a container already exists, task demo:restart -- -Instance verify*'
        Assert-Equal (Get-Calls) 'start verify'
        Reset-Autostart
        $env:VIETSTAR_TEST_FAIL = 'smoke'
        Assert-Fails { $null = Get-Said { Invoke-Autostart } } '*smoke test failed (exit 1*task demo:status -- -Instance verify*'
        Assert-Equal (Get-Calls) 'start verify,smoke verify'
    }

    Test-Case 'an unfinished first deployment is reported, and neither started nor deployed' {
        Reset-Autostart -Deployed $false
        Assert-Fails { $null = Get-Said { Invoke-Autostart } } '*first deployment of this instance never finished*No container was started*task demo:deploy -- -Instance verify -Image*'
        Assert-Equal "$script:asked$(Get-Calls)" '0'
    }

    Test-Case 'the script itself ends failed, and its last line names the instance, the reason and the next command' {
        $env:VIETSTAR_DEMO_STATE_DIR, $keep = (Join-Path $scratch 'nowhere'), $env:VIETSTAR_DEMO_STATE_DIR
        try { $said = @(& ([Environment]::ProcessPath) -NoProfile -File $entry run -Instance verify 2>&1 | ForEach-Object { "$_" }) } finally { $env:VIETSTAR_DEMO_STATE_DIR = $keep }
        Assert-Equal $LASTEXITCODE 1
        if ($said[-1] -notlike "DEMO instance 'verify' was not brought back: *not initialized*task demo:init*") { throw $said[-1] }
    }
} finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
Complete-TestRun
