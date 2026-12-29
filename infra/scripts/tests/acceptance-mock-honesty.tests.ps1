#Requires -Version 7.4
# Acceptance: a test that replaces an operator-script function with a
# stand-in that does nothing has stopped testing whatever that function
# guards. Lists every such stand-in in infra/scripts/tests: a function with an
# empty body (function X { }, or Set-Item "function:X" { }) whose name
# infra/scripts/demo.ps1 or demo/*.ps1 defines, with the operator-script
# functions that call it. Each one must be in the reviewed list below, with
# the reason it hides nothing in that file; one that is not fails the test,
# and so does a reviewed entry that no longer exists.
# The stand-ins of the acceptance tests themselves record their calls and are
# not empty (acceptance-fixture.ps1).
# Run: pwsh -NoProfile -File infra/scripts/tests/acceptance-mock-honesty.tests.ps1
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')

# test file -> function -> why the empty stand-in hides nothing there.
$reviewed = @{
    'demo-containment.tests.ps1' = @{
        'Assert-Initialized' = 'The settings are a table in memory; the files it checks are not part of this fixture.'
        'Confirm-LiveSlot' = 'Defined inside the case that tests which way back a rollback chooses, with the routing in agreement; the disagreement is tested in demo-switch.tests.ps1.'
        'Assert-RollbackSafe' = 'Schema compatibility is tested in slots.tests.ps1; this case is about the choice between the standby and the history.'
        'Complete-DeployReport' = 'Writes the report files; the case asserts the choice that was made, which is recorded.'
    }
    'demo-ownership.tests.ps1' = @{ 'Connect-StateBackend' = 'Runs terraform init; the proof of ownership under test reads the state through a recording stand-in.' }
    'demo-removal.tests.ps1' = @{ 'Connect-StateBackend' = 'Runs terraform init; the removal under test reads and deletes through recording stand-ins.' }
    'demo-runtime.tests.ps1' = @{
        'Connect-StateBackend' = 'Runs terraform init; the runtime choice under test does not depend on the backend.'
        'Assert-InstanceEngine' = 'The proof that the engine holds the instance has its own tests (demo-ownership.tests.ps1), as the file says.'
    }
    'demo-recovery.tests.ps1' = @{
        'Save-Release' = 'The settings are a constant table here, so the release they name is not asserted; demo-switch.tests.ps1 (Assert-AtRest) and acceptance-switch-recovery.tests.ps1 assert it after every recovery.'
        'Save-SlotLogs' = 'Copies container logs beside the report; it has no effect on slots or routing.'
    }
    # Dot-sourced by demo-switch.tests.ps1 and demo-state.tests.ps1.
    'demo-switch-fixture.ps1' = @{
        'Assert-Initialized' = 'The fixture has a scratch directory with the slot state and the routing files only; the settings and secrets it checks are not part of it.'
        'Assert-Image' = 'Release names here are short test names (release-b), not image references; its pattern has no part in the switch.'
        'Assert-RollbackSafe' = 'The fixture keeps the real one ($realRollbackSafe) and demo-state.tests.ps1 puts it back for the case about it; elsewhere the switch runs after it.'
        'Wait-Healthy' = 'Polls the engine for container health. A slot that never becomes healthy is not reachable in this fixture; acceptance-first-deploy and acceptance-switch-recovery run the real wait against their engine.'
        'Start-LiveWatch' = 'Starts the probes of the live origin in a thread (live-watch.tests.ps1 runs it); that it follows the switch and precedes the shared services is asserted in demo-recovery.tests.ps1.'
        'Complete-LiveWatch' = 'The verdict of those probes. It is never a problem here: a failure after the switch is injected through the post-switch smoke test, and demo-recovery.tests.ps1 undoes a switch after a failed watch.'
        'Save-SlotLogs' = 'Copies container logs beside the report; it has no effect on slots or routing.'
        'Send-DeployNotification' = 'Console warning and optional GitHub issue; it has no effect on slots or routing.'
        'Remove-UnusedReleaseImages' = 'Removes images after a cleanup; the cleanup assertions here are about slots and the preview origin.'
    }
    'slots.tests.ps1' = @{
        'Assert-Initialized' = 'The settings are a table in memory; the files it checks are not part of this fixture.'
        'Confirm-LiveSlot' = 'The edge agrees with the slot state in this file by construction, as it says; demo-switch.tests.ps1 covers the disagreement.'
        'Remove-UnusedReleaseImages' = 'Defined inside the retention case, which asserts whether the standby is removed, not which images are.'
    }
    'traffic-fixture.ps1' = @{
        'Assert-Initialized' = 'The harness measures traffic through real proxies; the instance files it checks do not exist there.'
        'Assert-Image' = 'Release names are the test services'' names, not image references.'
        'Assert-RollbackSafe' = 'There is no database behind the harness; schema compatibility is tested in slots.tests.ps1.'
        'Get-State' = 'Its result (names and credentials of the database) is only passed to stand-ins in the harness.'
        'Save-SlotLogs' = 'Copies container logs beside the report; the harness keeps its own logs.'
        'Get-ResourceSnapshot' = 'Memory and CPU for the report; it has no effect on traffic.'
        'Remove-UnusedReleaseImages' = 'Removes images after a cleanup; the harness asserts requests, not images.'
    }
}

$infra = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
function Get-Ast([string] $File) { [Management.Automation.Language.Parser]::ParseFile($File, [ref] $null, [ref] $null) }
function Find-Ast($Ast, [type] $Type) { @($Ast.FindAll({ param($node) $node -is $Type }.GetNewClosure(), $true)) }

# The operator scripts' functions, and who calls whom among them.
$defined = @{}
$callers = @{}
foreach ($file in @(Get-Item -LiteralPath (Join-Path $infra 'demo.ps1')) + @(Get-ChildItem -LiteralPath (Join-Path $infra 'demo') -Filter '*.ps1' -File)) {
    foreach ($function in Find-Ast (Get-Ast $file.FullName) ([Management.Automation.Language.FunctionDefinitionAst])) {
        $defined[$function.Name] = $file.Name
        foreach ($call in Find-Ast $function.Body ([Management.Automation.Language.CommandAst])) {
            $name = $call.GetCommandName()
            if (-not $name -or $name -eq $function.Name) { continue }
            if (-not $callers.ContainsKey($name)) { $callers[$name] = [Collections.Generic.SortedSet[string]]::new() }
            $null = $callers[$name].Add($function.Name)
        }
    }
}

function Test-EmptyBlock($ScriptBlockAst) {
    $blocks = @($ScriptBlockAst.BeginBlock, $ScriptBlockAst.ProcessBlock, $ScriptBlockAst.EndBlock, $ScriptBlockAst.DynamicParamBlock | Where-Object { $_ })
    -not @($blocks | Where-Object { $_.Statements.Count }).Count
}
# The names a Set-Item "function:..." { } gives an empty body: a literal, or each string of the loop it runs in.
function Get-SetItemNames($Command) {
    $target = $Command.CommandElements[1]
    $text = if ($target -is [Management.Automation.Language.ExpandableStringExpressionAst] -or $target -is [Management.Automation.Language.StringConstantExpressionAst]) { $target.Value } else { $target.Extent.Text }
    if ($text -notmatch '^function:(.+)$') { return }
    $name = $Matches[1]
    if ($name -notmatch '^\$\{?(\w+)\}?$') { return $name }
    $variable = $Matches[1]
    for ($parent = $Command.Parent; $parent; $parent = $parent.Parent) {
        if ($parent -is [Management.Automation.Language.ForEachStatementAst] -and $parent.Variable.VariablePath.UserPath -eq $variable) {
            return @(Find-Ast $parent.Condition ([Management.Automation.Language.StringConstantExpressionAst]) | ForEach-Object { $_.Value })
        }
    }
    throw "$($Command.Extent.File):$($Command.Extent.StartLineNumber): cannot tell which functions '$($Command.Extent.Text)' replaces."
}

# Every empty stand-in of an operator-script function: file, function, line.
$found = [Collections.Generic.List[object]]::new()
foreach ($file in Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1' -File | Sort-Object Name) {
    $ast = Get-Ast $file.FullName
    $empty = [Collections.Generic.List[object]]::new()
    foreach ($function in Find-Ast $ast ([Management.Automation.Language.FunctionDefinitionAst])) {
        if (Test-EmptyBlock $function.Body) { $empty.Add(@($function.Name, $function.Extent.StartLineNumber)) }
    }
    foreach ($command in Find-Ast $ast ([Management.Automation.Language.CommandAst])) {
        if ($command.GetCommandName() -ne 'Set-Item' -or $command.CommandElements.Count -lt 3) { continue }
        $body = $command.CommandElements[-1]
        if ($body -isnot [Management.Automation.Language.ScriptBlockExpressionAst] -or -not (Test-EmptyBlock $body.ScriptBlock)) { continue }
        foreach ($name in Get-SetItemNames $command) { $empty.Add(@($name, $command.Extent.StartLineNumber)) }
    }
    foreach ($item in $empty) {
        if (-not $defined.ContainsKey($item[0])) { continue }
        $found.Add([pscustomobject] @{ File = $file.Name; Function = $item[0]; Line = $item[1]; Source = $defined[$item[0]]
                Callers = $(if ($callers.ContainsKey($item[0])) { $callers[$item[0]] -join ', ' } else { 'the dispatch only' }) })
    }
}

Write-Host "Empty stand-ins of operator-script functions in infra/scripts/tests: $($found.Count)"
foreach ($item in $found) {
    $state = if ($reviewed[$item.File]?[$item.Function]) { 'reviewed' } else { 'NOT REVIEWED' }
    Write-Host ('  {0,-12} {1}:{2} {3} ({4}; called by {5})' -f $state, $item.File, $item.Line, $item.Function, $item.Source, $item.Callers)
}

Test-Case 'B4 the scan finds empty stand-ins in both spellings, so an empty result means there are none' {
    $sample = "function Assert-Initialized { }`nforeach (`$name in 'Wait-Healthy', 'Invoke-Smoke') { Set-Item `"function:`$name`" { } }`nfunction Invoke-Deploy { 'not empty' }"
    $ast = [Management.Automation.Language.Parser]::ParseInput($sample, [ref] $null, [ref] $null)
    $names = @(Find-Ast $ast ([Management.Automation.Language.FunctionDefinitionAst]) | Where-Object { Test-EmptyBlock $_.Body } | ForEach-Object { $_.Name }) +
        @(Find-Ast $ast ([Management.Automation.Language.CommandAst]) | Where-Object { $_.GetCommandName() -eq 'Set-Item' } | ForEach-Object { Get-SetItemNames $_ })
    Assert-Equal ($names -join ',') 'Assert-Initialized,Wait-Healthy,Invoke-Smoke'
    if ($defined.Count -lt 100 -or -not $callers.ContainsKey('Confirm-LiveSlot')) { throw "Only $($defined.Count) operator-script functions were found." }
}

Test-Case 'B4 no test replaces an operator-script function with an empty stand-in that was not reviewed' {
    $open = @($found | Where-Object { -not $reviewed[$_.File]?[$_.Function] } | ForEach-Object { "$($_.File):$($_.Line) $($_.Function) (called by $($_.Callers))" })
    if ($open.Count) { throw "Give the stand-in a body that records or checks its call, load the real function, or review it here with the reason it hides nothing: $($open -join '; ')" }
}

Test-Case 'B4 every reviewed stand-in still exists' {
    $stale = @(foreach ($file in $reviewed.Keys) { foreach ($name in $reviewed[$file].Keys) { if (-not ($found | Where-Object { $_.File -eq $file -and $_.Function -eq $name })) { "$file $name" } } })
    if ($stale.Count) { throw "Reviewed, but no longer an empty stand-in: $($stale -join '; '). Remove the entries." }
}
Complete-TestRun
