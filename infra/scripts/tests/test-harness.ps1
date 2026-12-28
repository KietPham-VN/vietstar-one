# The runner the operator-script tests dot-source: Test-Case runs one named case
# and records the outcome, Complete-TestRun prints the totals and the failures
# and exits 1 when a case failed; Assert-Equal compares as text, Assert-Fails
# expects an error matching a wildcard pattern. The counters live in the dot-sourcing script's
# scope, which may also add to $failures directly.

$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

# Shared assertions; a test file that needs another shape defines its own after dot-sourcing this one.
function Assert-Equal($Actual, $Expected) { if ("$Actual" -cne "$Expected") { throw "Expected '$Expected', got '$Actual'." } }
function Assert-Fails([scriptblock] $Action, [string] $Pattern) {
    try { $null = & $Action } catch {
        if ($_.Exception.Message -like $Pattern) { return }
        throw "Failed with '$($_.Exception.Message)', expected '$Pattern'."
    }
    throw "Expected a failure matching '$Pattern'."
}

function Complete-TestRun {
    Write-Host "$passed passed, $($failures.Count) failed"
    if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
}
