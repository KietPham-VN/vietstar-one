# The runner the operator-script tests dot-source: Test-Case runs one named case
# and records the outcome, Complete-TestRun prints the totals and the failures
# and exits 1 when a case failed. The counters live in the dot-sourcing script's
# scope, which may also add to $failures directly.

$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Complete-TestRun {
    Write-Host "$passed passed, $($failures.Count) failed"
    if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
}
