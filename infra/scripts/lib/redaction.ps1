# Masks credentials in operator output such as container logs. Dot-source it.
#
# New-LogRedactor returns a script block that replaces every given secret
# (and its URL-escaped form) and common credential shapes with
# "[redacted]": URL user-info passwords, bearer tokens, Vietstar session
# cookies and password/secret/token/api key assignments. Masking is best
# effort; review output before sharing it.

function New-LogRedactor([string[]] $Secrets) {
    $literals = [Collections.Generic.List[string]]::new()
    foreach ($value in @($Secrets)) {
        # Short values would mask ordinary words and numbers.
        if (-not $value -or $value.Length -lt 8) { continue }
        $literals.Add($value)
        $escaped = [uri]::EscapeDataString($value)
        if ($escaped -cne $value) { $literals.Add($escaped) }
    }
    $literalList = @($literals | Sort-Object Length -Descending)
    $patterns = @(
        '(?<=://[^:/@\s]+:)[^@\s]+(?=@)'
        '(?i)(?<=\bbearer\s+)[A-Za-z0-9._~+/=-]+'
        '(?i)(?<=\b(?:__Host-)?vietstar_session=)[^;\s"]+'
        # Also inside names such as PGPASSWORD or GARAGE_SECRET_KEY.
        '(?i)(?<=(?:password|passwd|secret|token|api[_-]?key)(?:[_-]?key)?["'']?\s*[=:]\s*["'']?)[^\s"'',;&]+'
    )
    {
        param([string] $Line)
        foreach ($literal in $literalList) { $Line = $Line.Replace($literal, '[redacted]') }
        foreach ($pattern in $patterns) { $Line = $Line -replace $pattern, '[redacted]' }
        $Line
    }.GetNewClosure()
}

# A redactor for every string value of a flat JSON secrets file, such as an
# instance's secrets.tfvars.json.
function New-SecretFileRedactor([string] $File) {
    $secrets = Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable
    New-LogRedactor @($secrets.Values | Where-Object { $_ -is [string] })
}
