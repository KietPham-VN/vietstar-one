# A stand-in for the Doppler CLI used by secrets.tests.ps1. Its first argument
# is a JSON world file: configs (name -> secrets), scopes (directory ->
# { type, config, revoked }), login (the personal login's type, if any) and
# failure switches (network, wrong_config, fail_set). Every call appends its
# arguments to calls, so the tests can check that no value or token was ever
# passed on a command line.

$ErrorActionPreference = 'Stop'
$World = $args[0]
$state = Get-Content -LiteralPath $World -Raw | ConvertFrom-Json -AsHashtable -DateKind String
$arguments = @($args | Select-Object -Skip 1)
$state.calls += , $arguments

function Save-World { $state | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $World -Encoding utf8NoBOM }
function Get-Flag([string] $Name) {
    $index = [Array]::IndexOf($arguments, $Name)
    if ($index -ge 0 -and $index + 1 -lt $arguments.Count) { $arguments[$index + 1] }
}
function Exit-WithError([string] $Message) { Save-World; [Console]::Error.WriteLine("Doppler Error: $Message"); exit 1 }

# The token for a scope: the most specific configured directory, else the login.
function Get-Identity([string] $Scope) {
    $best = $null
    foreach ($directory in $state.scopes.Keys) {
        $prefix = $directory.TrimEnd('\', '/')
        if (($Scope -eq $prefix -or $Scope.StartsWith("$prefix\") -or $Scope.StartsWith("$prefix/")) -and
            (-not $best -or $prefix.Length -gt $best.Length)) { $best = $prefix }
    }
    if ($best) { return $state.scopes[$best] }
    if ($state.login) { return @{ type = $state.login } }
    $null
}

$words = @($arguments | Where-Object { $_ -notlike '-*' } | Select-Object -First 3)
$command = $words -join ' '
if ('--version' -in $arguments) { Save-World; 'v0.0.0-test'; exit 0 }
if ($state.network) { Exit-WithError 'Unable to reach api.doppler.com (dial tcp: i/o timeout)' }
$identity = Get-Identity (Get-Flag '--scope')
if (-not $identity -or $identity['revoked']) { Exit-WithError 'Invalid Auth token' }

switch -Wildcard ($command) {
    'me*' {
        Save-World
        @{ type = $identity.type; name = 'test'; workplace = @{ name = 'Test workplace'; slug = 'test' }; token_preview = 'dp.xx.abc...' } | ConvertTo-Json
        exit 0
    }
    'secrets download*' {
        $config = if ($identity.type -eq 'service_token') { $identity.config } else { Get-Flag '--config' }
        if ($identity.type -eq 'service_token' -and (Get-Flag '--config') -and (Get-Flag '--config') -ne $config) { Exit-WithError 'This token does not have access to the requested config' }
        if (-not $state.configs.Contains($config)) { Exit-WithError "Could not find requested config '$config'" }
        $answer = [ordered] @{}
        foreach ($name in $state.configs[$config].Keys) { $answer[$name] = $state.configs[$config][$name] }
        $answer.DOPPLER_PROJECT = 'vietstar-one'
        $answer.DOPPLER_CONFIG = if ($state.wrong_config) { $state.wrong_config } else { $config }
        Save-World
        $answer | ConvertTo-Json
        exit 0
    }
    'secrets set*' {
        if ($identity.type -ne 'cli') { Exit-WithError 'This token does not have write access' }
        $name = $words[2]
        if ($state.fail_set -eq $name) { Exit-WithError 'Unable to save secret' }
        $state.configs[(Get-Flag '--config')][$name] = [Console]::In.ReadToEnd()
        Save-World
        exit 0
    }
    'configs tokens create' {
        $state.created_tokens++
        $state.token_config = Get-Flag '--config'
        Save-World
        'dp.st.' + ('t' * 40)
        exit 0
    }
    'configure set token' {
        $token = [Console]::In.ReadToEnd()
        if ($token -notlike 'dp.st.*') { Exit-WithError 'Invalid token' }
        $state.scopes[(Get-Flag '--scope')] = @{ type = 'service_token'; config = $state.token_config }
        Save-World
        exit 0
    }
    default { Exit-WithError "unexpected command '$command'" }
}
