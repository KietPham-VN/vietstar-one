# A stand-in for the Tailscale CLI used by tailscale.tests.ps1: it keeps the
# device's Serve state in the JSON file FAKE_TAILSCALE names, and records every
# call that changes it. No network, and never the real client.
$ErrorActionPreference = 'Stop'
$state = Get-Content -LiteralPath $env:FAKE_TAILSCALE -Raw | ConvertFrom-Json -AsHashtable
$command = $args -join ' '
$site = 'device.tailnet-test.ts.net'
switch -Regex ($command) {
    '^status --json$' { @{ BackendState = $state.backend; Self = @{ DNSName = "$site." } } | ConvertTo-Json; exit 0 }
    '^serve status --json$' { $state.serve | ConvertTo-Json -Depth 10; exit 0 }
    '^serve --bg --yes --https=(\d+) (\S+)$' { $state.serve.Web["${site}:$($Matches[1])"] = @{ Handlers = @{ '/' = @{ Proxy = $Matches[2] } } } }
    '^serve --https=(\d+) off$' { $state.serve.Web.Remove("${site}:$($Matches[1])") }
    default { [Console]::Error.WriteLine("unexpected command: $command"); exit 1 }
}
$state.calls += $command
$state | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $env:FAKE_TAILSCALE
exit 0
