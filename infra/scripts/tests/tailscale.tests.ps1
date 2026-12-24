#Requires -Version 7.4
# Tests lib/tailscale.ps1 against a fake CLI (fake-tailscale.ps1): a port is
# served to the tailnet only, and other mappings, among them the DEMO's public
# one, are never changed. Run with: task test:scripts
[CmdletBinding()] param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/test-harness.ps1"
. "$PSScriptRoot/../lib/tailscale.ps1"

function Assert-True([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }
function Assert-Refused([scriptblock] $Body, [string] $Pattern) {
    $message = try { & $Body *>&1 | Out-Null; '' } catch { $_.Exception.Message }
    Assert-True ($message -match $Pattern) "expected a refusal matching '$Pattern', got '$message'"
    Assert-True (-not (Get-State).calls.Count) 'a refused action changed Tailscale'
}

$site = 'device.tailnet-test.ts.net'
$grafana = 'http://127.0.0.1:3300'
# The DEMO is public through Funnel on 443.
function Reset-State([string] $Backend = 'Running', [hashtable] $Web = @{}, [hashtable] $Funnel = @{}) {
    @{  backend = $Backend; calls = @()
        serve = @{
            Web = @{ "${site}:443" = @{ Handlers = @{ '/' = @{ Proxy = 'http://127.0.0.1:18090' } } } } + $Web
            AllowFunnel = @{ "${site}:443" = $true } + $Funnel
        }
    } | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $env:FAKE_TAILSCALE
}
function Get-State { Get-Content -LiteralPath $env:FAKE_TAILSCALE -Raw | ConvertFrom-Json -AsHashtable }
function New-Site([string] $Target) { @{ Handlers = @{ '/' = @{ Proxy = $Target } } } }

$env:FAKE_TAILSCALE = [IO.Path]::GetTempFileName()
$tailscale = Join-Path $PSScriptRoot 'fake-tailscale.ps1'
try {
    Test-Case 'a port is served to the tailnet beside the public DEMO, which stays as it is' {
        Reset-State
        Enable-TailnetServe (Get-DeviceHost) 3300 $grafana *>&1 | Out-Null
        $config = Get-ServeConfig
        Assert-True ((Get-ServeTarget $config $site 3300) -ceq $grafana) 'Grafana is not served'
        Assert-True (-not (Test-FunnelOn $config $site 3300)) 'Grafana is public'
        Assert-True ((Get-ServeTarget $config $site 443) -ceq 'http://127.0.0.1:18090' -and (Test-FunnelOn $config $site 443)) 'the DEMO mapping changed'
    }

    Test-Case 'serving again changes nothing; off removes only this mapping, once' {
        Enable-TailnetServe $site 3300 $grafana *>&1 | Out-Null
        Assert-True ((Get-State).calls.Count -eq 1) 'the second run called Tailscale again'
        Disable-TailnetServe $site 3300 $grafana *>&1 | Out-Null
        Disable-TailnetServe $site 3300 $grafana *>&1 | Out-Null
        Assert-True ((Get-State).calls.Count -eq 2) 'off ran for a mapping that is gone'
        Assert-True ((Get-State).serve.Web.Count -eq 1) 'another mapping changed'
    }

    Test-Case 'a port that Funnel publishes is refused, mapped to Grafana or not' {
        Reset-State -Funnel @{ "${site}:3300" = $true }
        Assert-Refused { Enable-TailnetServe $site 3300 $grafana } 'to the internet'
        Reset-State -Web @{ "${site}:3300" = New-Site $grafana } -Funnel @{ "${site}:3300" = $true }
        Assert-Refused { Enable-TailnetServe $site 3300 $grafana } 'to the internet'
    }

    Test-Case 'a port that serves something else is neither replaced nor removed' {
        Reset-State -Web @{ "${site}:3300" = New-Site 'http://127.0.0.1:9999' }
        Assert-Refused { Enable-TailnetServe $site 3300 $grafana } 'already serves'
        Assert-Refused { Disable-TailnetServe $site 3300 $grafana } 'leaving it unchanged'
    }

    Test-Case 'a stopped client is reported' {
        Reset-State -Backend 'Stopped'
        Assert-Refused { Get-DeviceHost } 'Tailscale is Stopped'
    }
} finally {
    Remove-Item -LiteralPath $env:FAKE_TAILSCALE
    Remove-Item Env:FAKE_TAILSCALE
}
Complete-TestRun
