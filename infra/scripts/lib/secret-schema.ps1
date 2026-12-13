# Shape of the managed credentials, from infra/config/secrets.json: the DEV
# and DEMO operator scripts check their secrets files with it before writing
# container files, and the Doppler tooling checks what it downloads. Messages
# name the setting, never its value.

$secretSchema = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/secrets.json') -Raw |
    ConvertFrom-Json -AsHashtable

# The definitions that apply to an environment ('dev' or 'demo').
function Get-SecretDefinitions([string] $Environment) {
    @($secretSchema.secrets | Where-Object { -not $_['environments'] -or $Environment -in $_.environments })
}

# Keys are dotted paths into the secrets file ('smtp.url').
function Get-SecretValue($Table, [string] $Key) {
    $value = $Table
    foreach ($part in $Key.Split('.')) {
        if ($value -isnot [Collections.IDictionary]) { return $null }
        $value = $value[$part]
    }
    $value
}

function Set-SecretValue($Table, [string] $Key, $Value) {
    $parts = $Key.Split('.')
    $node = $Table
    for ($i = 0; $i -lt $parts.Count - 1; $i++) {
        if ($node[$parts[$i]] -isnot [Collections.IDictionary]) { $node[$parts[$i]] = [ordered] @{} }
        $node = $node[$parts[$i]]
    }
    $node[$parts[-1]] = $Value
}

# Returns the problems of a secrets table, one line per setting.
function Get-SecretProblems($Values, [string] $Environment) {
    foreach ($definition in Get-SecretDefinitions $Environment) {
        $value = Get-SecretValue $Values $definition.key
        if ($null -eq $value -or $value -eq '') {
            if ($definition.required) { "$($definition.key) is missing" }
        } elseif ($value -isnot [string] -or $value -cnotmatch $definition.pattern) {
            "$($definition.key) must be $($definition.description)"
        }
    }
}

function Assert-SecretValues($Values, [string] $Environment, [string] $Source) {
    $problems = @(Get-SecretProblems $Values $Environment)
    if ($problems.Count) { throw "Invalid credentials in ${Source}: $($problems -join '; ')." }
}
