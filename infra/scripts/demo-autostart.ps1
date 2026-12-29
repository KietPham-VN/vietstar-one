#Requires -Version 7.4
# Starts one DEMO instance on rootless Podman again after a reboot, through a systemd user unit
# (vietstar-docs:demo-runbook#start-after-a-reboot). show prints the unit, install writes its file, remove deletes
# it, and run is what the unit runs. Nothing here enables or starts a unit or changes lingering: demo/autostart.ps1.
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)] [ValidateSet('show', 'install', 'remove', 'run')] [string] $Action,
    [ValidatePattern('^(default|[a-z0-9]{1,16})$')]
    [string] $Instance = $(if ($env:VIETSTAR_DEMO_INSTANCE) { $env:VIETSTAR_DEMO_INSTANCE } else { 'default' })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$scriptsDir = $PSScriptRoot
$demoScript = Join-Path $PSScriptRoot 'demo.ps1'
. (Join-Path $PSScriptRoot 'lib/common.ps1')
. (Join-Path $PSScriptRoot 'lib/container-runtime.ps1')
$stateBase = Resolve-DemoStateBase
$privateDir = Join-Path $stateBase $Instance
$settingsFile = Join-Path $privateDir 'settings.tfvars.json'
$prefix = if ($Instance -eq 'default') { 'vietstar-one-demo' } else { "vietstar-one-demo-$Instance" }
. (Join-Path $PSScriptRoot 'demo/closed.ps1')
. (Join-Path $PSScriptRoot 'demo/autostart.ps1')

switch ($Action) {
    'show' { Show-Autostart }
    'install' { Install-Autostart }
    'remove' { Remove-Autostart }
    'run' {
        # One line, the last of the journal: the instance, what failed and the next command.
        try { Invoke-Autostart } catch { [Console]::Error.WriteLine("DEMO instance '$Instance' was not brought back: $($_.Exception.Message)"); exit 1 }
    }
}
