# Starting one DEMO instance again after a reboot (vietstar-docs:demo-runbook#start-after-a-reboot): the text of its
# systemd user unit, the unit file, and what the unit runs. Dot-sourced by demo-autostart.ps1; reads its $Instance,
# $prefix, $privateDir, $settingsFile, $root, $scriptsDir, $stateBase and $demoScript.
#
# Rootless containers end with the user's session and nothing starts them at boot. podman-restart.service is no
# answer: it starts every container of the user that has a restart policy, in no order, without a health check. The
# unit here runs what an operator would run for one instance: task demo:start, then task demo:smoke. It deploys,
# applies, pulls and routes nothing, and it runs once per boot: a failure is reported, not repeated.
#
# Only a file is written here. Whether user services run without a login (lingering), whether the unit is enabled
# and whether the Podman socket is are the owner's decisions: the scripts name those commands and never run them.

$autostartMarker = "# Written by task demo:autostart:install for DEMO instance '$Instance'."

function Get-UserUnitDirectory {
    $config = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $HOME '.config' }
    Join-Path $config 'systemd/user'
}
function Get-AutostartUnitFile { Join-Path (Get-UserUnitDirectory) "$prefix.service" }

# Enabled for boot: the link systemctl --user enable makes. A link whose unit is gone counts too.
function Test-UnitEnabled([string] $Name) {
    [bool] [IO.FileInfo]::new((Join-Path (Get-UserUnitDirectory) "default.target.wants/$Name")).LinkTarget
}

# A path as the unit's text: % starts a specifier everywhere in it. What systemd reads in one way in a command and in
# another in WorkingDirectory (a quote, a backslash, a dollar sign, a space at an end) is refused, not escaped.
function ConvertTo-UnitText([string] $Value) {
    if ($Value -match '[\x00-\x1f\x7f"\\$]|^\s|\s$') { throw "The unit cannot hold the path '$($Value -replace '\p{Cc}', '?')' safely: a quote, a backslash, a dollar sign, a control character or a space at an end. Move it, then repeat. Nothing was changed." }
    $Value.Replace('%', '%%')
}

function Get-ToolDirectory([string] $Name) {
    $tool = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $tool) { throw "$Name is not on PATH, and the unit needs its directory. Run this where task demo:start works." }
    Split-Path -Parent $tool.Source
}

# The user's service manager has its own short PATH, so the unit carries the directories of the tools the start uses.
# Without INVOCATION_ID Podman gives each container's monitor a scope of its own, as in an operator's start. With it
# (systemd sets it for every service) the monitors stay in the unit: their logs would mix with the unit's, and ending
# the unit would end the containers. KillMode=process holds the same for any helper that still lands there.
# Restart=no: a start that failed once needs a person, not a loop.
function Get-AutostartUnit([string] $PowerShell = [Environment]::ProcessPath) {
    if ($PowerShell.Contains("'")) { throw "systemd refuses a unit whose executable has an apostrophe in its path ($PowerShell). Install PowerShell elsewhere, then repeat. Nothing was changed." }
    $path = @(@(Get-ToolDirectory terraform) + @(Get-ToolDirectory podman) + @(Get-ToolDirectory setpriv) + '/usr/local/bin', '/usr/bin', '/bin' | Select-Object -Unique) -join ':'
    $command = @($PowerShell, '-NoProfile', '-NonInteractive', '-File', (Join-Path $scriptsDir 'demo-autostart.ps1'), 'run', '-Instance', $Instance | ForEach-Object { "`"$(ConvertTo-UnitText $_)`"" }) -join ' '
    @"
$autostartMarker
# Do not edit it: install writes it again, task demo:autostart:remove deletes it.
# See vietstar-docs:demo-runbook#start-after-a-reboot.
[Unit]
Description=Ordered start and smoke test of the Vietstar One DEMO instance '$Instance'
After=podman.socket

[Service]
Type=oneshot
RemainAfterExit=yes
Restart=no
KillMode=process
TimeoutStartSec=20min
UnsetEnvironment=INVOCATION_ID
SyslogIdentifier=$prefix-autostart
WorkingDirectory=$(ConvertTo-UnitText $root)
Environment="PATH=$(ConvertTo-UnitText $path)"
Environment="VIETSTAR_DEMO_STATE_DIR=$(ConvertTo-UnitText $stateBase)"
Environment=NO_COLOR=1
ExecStart=$command

[Install]
WantedBy=default.target

"@ -replace "`r`n", "`n"
}

function Assert-AutostartHost {
    if (-not $IsLinux) { throw 'The start after a reboot is a systemd user unit for rootless Podman on Linux. Docker starts its containers itself.' }
}

function Assert-AutostartInstance {
    if (-not (Test-Path -LiteralPath $settingsFile)) { throw "Instance '$Instance' is not initialized in $stateBase. Run task demo:init first." }
    $record = Join-Path $privateDir 'runtime.json'
    $name = if (Test-Path -LiteralPath $record) { (Get-Content -LiteralPath $record -Raw | ConvertFrom-Json -AsHashtable)['runtime'] } else { 'docker' }
    if ($name -cne 'podman') { throw "Instance '$Instance' runs on Docker, whose daemon starts its containers after a reboot. The unit is for rootless Podman." }
}

# missing, current, outdated (this instance's unit with another text: a tool or a directory moved, or a tool was updated) or foreign.
function Get-AutostartUnitState([string] $Text) {
    $file = Get-AutostartUnitFile
    if (-not (Test-Path -LiteralPath $file)) { return 'missing' }
    $found = Get-Content -LiteralPath $file -Raw
    if ($found -ceq $Text) { return 'current' }
    if ("$found".StartsWith("$autostartMarker`n", [StringComparison]::Ordinal)) { 'outdated' } else { 'foreign' }
}

function Write-OwnerSteps {
    Write-Host 'The owner decides on these; no script runs them:'
    Write-Host '  loginctl enable-linger                      user services run from boot, without a login (once per user)'
    Write-Host '  systemctl --user enable --now podman.socket the engine socket exists after a boot (once per user)'
    Write-Host '  systemctl --user daemon-reload              systemd reads the unit file'
    Write-Host "  systemctl --user enable $prefix.service"
    if (Test-UnitEnabled 'podman-restart.service') {
        Write-Warning "podman-restart.service is enabled for this user: at boot it starts every container that has a restart policy, in no order, beside this unit. Disable it (systemctl --user disable podman-restart.service) before enabling $prefix.service."
    }
}

function Show-Autostart {
    Assert-AutostartHost
    $text = Get-AutostartUnit
    $state = switch (Get-AutostartUnitState $text) {
        'missing' { 'not installed' }
        'current' { 'installed, and as shown here' }
        'outdated' { 'installed with another text: task demo:autostart:install writes the one shown here' }
        'foreign' { 'the file there was not written by this task and is left alone' }
    }
    Write-Host "$(Get-AutostartUnitFile): $state; $(if (Test-UnitEnabled "$prefix.service") { 'enabled' } else { 'not enabled' })."
    Write-Host ''
    Write-Host $text
    Write-OwnerSteps
}

function Install-Autostart {
    Assert-AutostartHost
    Assert-AutostartInstance
    $text = Get-AutostartUnit
    $file = Get-AutostartUnitFile
    $state = Get-AutostartUnitState $text
    if ($state -eq 'foreign') { throw "$file exists and was not written by this task. Nothing was changed: move it away first." }
    if ($state -eq 'current') { Write-Host "$file is up to date." } else {
        $null = New-Item -ItemType Directory -Path (Split-Path -Parent $file) -Force
        $temp = "$file.$([Guid]::NewGuid().ToString('N')).tmp"
        try { [IO.File]::WriteAllText($temp, $text); Move-Item -LiteralPath $temp -Destination $file -Force }
        finally { Remove-Item -LiteralPath $temp -ErrorAction Ignore }
        Write-Host "Wrote $file. Nothing was enabled or started."
    }
    Write-OwnerSteps
}

function Remove-Autostart {
    Assert-AutostartHost
    $file = Get-AutostartUnitFile
    if (Test-UnitEnabled "$prefix.service") { throw "$prefix.service is still enabled. Run systemctl --user disable $prefix.service first (the containers keep running), then repeat. Nothing was changed." }
    switch (Get-AutostartUnitState '') {
        'missing' { Write-Host "$file does not exist; nothing to remove."; return }
        'foreign' { throw "$file was not written by this task. Nothing was changed." }
    }
    Remove-Item -LiteralPath $file
    Write-Host "Removed $file. Its instance keeps running; lingering and the Podman socket are unchanged. Let systemd forget the unit: systemctl --user daemon-reload"
}

# --- What the unit runs ---------------------------------------------------------------

# The engine answers, not only its socket unit: an active podman.socket can have lost its file (Get-PodmanSocketMissing,
# lib/container-runtime.ps1). A bounded wait, then the resolver's own diagnosis.
function Wait-Engine([int] $Attempts = 20, [int] $PauseSeconds = 3) {
    for ($attempt = 1; ; $attempt++) {
        try { return Get-PodmanRuntime } catch {
            if ($attempt -ge $Attempts) { throw "the engine did not answer after $Attempts attempts, and no container was started. $($_.Exception.Message)" }
            Start-Sleep -Seconds $PauseSeconds
        }
    }
}

# Each action is a process of its own, as task demo:* runs it: it takes the instance's lock and gives it back. Under
# KillMode=process systemd signals this script alone, at a stop or at the start timeout; the kernel then passes it on
# (setpriv, util-linux), so that no action goes on with the lock behind a unit that ended. The shell between them ends
# the action in order: it halts the action, which still holds the lock, lets the engine command that runs finish, and
# only then ends the action. An interrupted podman start can leave a container that does not start again, so a command
# is told to end after half a minute only, and killed after a whole one. A shell that is killed itself takes the action
# with it (the second setpriv), so that none is left halted with the lock. The containers' monitors are not its children
# and go on.
$endInOrder = @'
trap '
    [ -n "$!" ] || exit 143
    kill -STOP "$!"
    turns=0
    while ps -o stat= --ppid "$!" | grep -qv "^Z"; do
        sleep 0.2
        turns=$((turns + 1))
        case $turns in
            150) kill -TERM $(ps -o pid= --ppid "$!") 2>/dev/null ;;
            300) kill -KILL $(ps -o pid= --ppid "$!") 2>/dev/null ;;
        esac
    done
    kill -KILL "$!"
    exit 143
' TERM
setpriv --pdeathsig KILL "$@" &
wait "$!"
'@ -replace "`r`n", "`n"
function Invoke-DemoAction([string] $Name) {
    & setpriv --pdeathsig TERM sh -c $endInOrder sh ([Environment]::ProcessPath) -NoProfile -NonInteractive -File $demoScript $Name -Instance $Instance | Out-Host
    $LASTEXITCODE
}

# The settings name a release only once a deployment was applied (Save-Release, demo.ps1).
function Test-NeverDeployed {
    $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json -AsHashtable
    -not $settings['images'] -and -not $settings['release'] -and -not $settings['image']
}

function Invoke-Autostart {
    Assert-AutostartHost
    Assert-AutostartInstance
    # Closed on purpose stays closed over a reboot, whether or not the data was changed: a person decides (demo/closed.ps1).
    if ($closed = Get-ClosedState) { throw "$(Get-ClosedReason $closed) No container was started. Next: $(Get-ClosedRecovery $closed)" }
    # Its containers may exist, on a release that no settings name: they stay at rest.
    if (Test-NeverDeployed) {
        throw "the first deployment of this instance never finished, so there is nothing to serve, and none is made here. No container was started. Next: repeat it with task demo:deploy -- -Instance $Instance -Image <release>"
    }
    Write-Host "Engine: $((Wait-Engine).Detail)"
    $exit = Invoke-DemoAction start
    if ($exit -ne 0) {
        throw "the ordered start failed (exit $exit; the reason is above). Next: task demo:status -- -Instance $Instance, then task demo:logs -- -Instance $Instance -Service <name>; when an address is already allocated or a container already exists, task demo:restart -- -Instance $Instance"
    }
    $exit = Invoke-DemoAction smoke
    if ($exit -ne 0) { throw "the containers were started, but the smoke test failed (exit $exit; the failed checks are above). Next: task demo:status -- -Instance $Instance" }
    Write-Host "Instance '$Instance' was started in order and passed the smoke test."
}
