#Requires -Version 7.4
# Every operator script parses, on the Linux and the Windows CI runners alike
# (a syntax error in a rarely run action would otherwise surface on the DEMO
# host first). Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..'
$failures = [Collections.Generic.List[string]]::new()
$scripts = @(Get-ChildItem $root -Recurse -Include *.ps1, *.psm1 -File)

foreach ($script in $scripts) {
    $errors = $null
    [void][Management.Automation.Language.Parser]::ParseFile($script.FullName, [ref] $null, [ref] $errors)
    foreach ($e in $errors) { $failures.Add("$($script.FullName):$($e.Extent.StartLineNumber): $($e.Message)") }
}

Write-Host "$($scripts.Count) scripts parsed, $($failures.Count) errors"
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
