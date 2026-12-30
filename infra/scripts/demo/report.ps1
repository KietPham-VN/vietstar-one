# Deployment reports, failure notices, resource snapshots and release image
# clean-up for the blue-green actions (demo/slots.ps1). Dot-sourced by demo.ps1.
#
# Every deploy, rollback and cleanup writes <state>/<instance>/reports/<id>.json
# and .md (owner-only): the releases, slots, steps with their times, migrations,
# backup, resources while both slots ran, and the error. A failed or rolled-back
# one is also announced: always on the console, and as a GitHub issue when the
# instance's settings name notify_github_repo (opt-in; needs gh signed in).

$reportsDir = Join-Path $privateDir 'reports'

function New-DeployReport([string] $Action, [string] $Release, $State) {
    $settings = Get-Settings
    $live = if ($State) { $State.active }
    [ordered] @{
        id = "$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ'))-$Action"
        action = $Action; instance = $Instance; prefix = $prefix; release = $Release
        from = $settings['release']; fromSlot = $live; slot = $null; status = 'running'
        startedAt = [DateTime]::UtcNow.ToString('o'); switchedAt = $null; finishedAt = $null; durationSeconds = $null
        revision = Get-ReleaseRevision $Release
        steps = [Collections.Generic.List[object]]::new()
        migrations = $null; backup = $null; watch = $null; resources = $null; removedImages = @(); logs = @(); error = $null
    }
}

function Get-ReleaseRevision([string] $Release) {
    if ($Release -match ':sha-([0-9a-f]{7,40})$') { return $Matches[1] }
    $local = (Get-ImageTags $Release).backend
    & $containerExecutable @dockerArgs image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' $local 2>$null
}

function Add-ReportStep($Report, [string] $Name, [string] $Status, [string] $Detail) {
    $Report.steps.Add([ordered] @{ at = [DateTime]::UtcNow.ToString('o'); step = $Name; status = $Status; detail = $Detail })
    if ($Status -eq 'running') { Write-Host $Detail } else { Write-Warning "$Name $Status`: $Detail" }
}

function Complete-DeployReport($Report, [string] $Status, $ErrorRecord) {
    $Report.status = $Status
    $Report.finishedAt = [DateTime]::UtcNow.ToString('o')
    $Report.durationSeconds = [math]::Round(([DateTime]::Parse($Report.finishedAt) - [DateTime]::Parse($Report.startedAt)).TotalSeconds, 1)
    if ($ErrorRecord) { $Report.error = "$ErrorRecord" }
    New-PrivateDirectory $reportsDir -AllowExisting
    $json = Join-Path $reportsDir "$($Report.id).json"
    Write-PrivateJson $json $Report
    $markdown = Join-Path $reportsDir "$($Report.id).md"
    if (Test-Path -LiteralPath $markdown) { Remove-Item -LiteralPath $markdown }
    New-PrivateFile $markdown (Format-DeployReport $Report)
    Write-Host "Report: $json"
    if ($Status -in 'failed', 'rolled-back') { Send-DeployNotification $Report $markdown }
}

function Format-DeployReport($Report) {
    $lines = @(
        "# DEMO $($Report.action) $($Report.status): $($Report.release)", ''
        "- Instance: $($Report.instance) ($($Report.prefix))"
        "- Release: $($Report.release) (revision $($Report.revision)), previously $($Report.from) in slot $($Report.fromSlot)"
        "- Slot: $($Report.slot); switched at $($Report.switchedAt ?? 'never')"
        "- Started $($Report.startedAt), took $($Report.durationSeconds) s"
    )
    if ($Report.migrations) { $lines += "- Migrations: pending [$($Report.migrations.pending -join ', ')], contracting [$($Report.migrations.contract -join ', ')]" }
    if ($Report.backup) { $lines += "- Pre-deploy backup: $(Split-Path -Leaf $Report.backup)" }
    if ($Report['watch']) { $lines += "- Watch: $($Report.watch.probes) probes since $($Report.watch.firstProbeAt), $(@($Report.watch.failures).Count) failed, $(@($Report.watch.failures | Where-Object { $_.shared }).Count) of them shared by both slots" }
    if ($Report.error) { $lines += @('', '## Error', '', $Report.error) }
    $lines += @('', '## Steps', '')
    $lines += @($Report.steps | ForEach-Object { "- $($_.at) $($_.step) $($_.status): $($_.detail)" })
    if ($Report.resources) {
        $lines += @('', "## Resources while both slots ran ($($Report.resources.at))", '', '| Container | Memory (MiB) | Limit (MiB) | CPU |', '|---|---|---|---|')
        $lines += @($Report.resources.containers | ForEach-Object { "| $($_.name) | $($_.memoryMiB) | $($_.limitMiB) | $($_.cpu) |" })
        $lines += "| total | $($Report.resources.memoryMiB) | $($Report.resources.limitMiB) | |"
    }
    ($lines -join "`n") + "`n"
}

# The console always; a GitHub issue when the owner opted in. The report holds
# release names, slots, steps and error messages, never credentials.
function Send-DeployNotification($Report, [string] $Markdown) {
    Write-Warning "DEMO $($Report.action) of $($Report.release) on '$Instance': $($Report.status). Details: $Markdown"
    $repository = (Get-Settings)['notify_github_repo']
    if (-not $repository) { return }
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Write-Warning 'notify_github_repo is set but the GitHub CLI (gh) is not installed.'; return }
    $title = "DEMO $($Report.action) $($Report.status) on $Instance`: $($Report.release)"
    & gh issue create --repo $repository --title $title --body-file $Markdown 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { Write-Warning "Could not open the GitHub issue in $repository; the report stays in $Markdown." }
}

# Memory and CPU of the instance's running containers, with their limits.
function Get-ResourceSnapshot {
    $names = @(Invoke-Docker ps --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Names}}')
    if (-not $names.Count) { return $null }
    $limits = @{}
    foreach ($line in @(Invoke-Docker container inspect --format '{{.Name}}|{{.HostConfig.Memory}}' @names)) {
        $name, $bytes = $line.TrimStart('/') -split '\|'
        $limits[$name] = [math]::Round([long] $bytes / 1MB)
    }
    $containers = foreach ($line in @(Invoke-Docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.CPUPerc}}' @names)) {
        $name, $usage, $cpu = $line -split '\|'
        [ordered] @{ name = $name; memoryMiB = ConvertTo-MiB (($usage -split '/')[0]); limitMiB = $limits[$name]; cpu = $cpu }
    }
    $containers = @($containers | Sort-Object { $_.name })
    [ordered] @{
        at = [DateTime]::UtcNow.ToString('o'); containers = $containers
        memoryMiB = [math]::Round((@($containers | ForEach-Object { [double] $_.memoryMiB }) | Measure-Object -Sum).Sum, 1)
        limitMiB = (@($containers | ForEach-Object { [double] $_.limitMiB }) | Measure-Object -Sum).Sum
    }
}

function ConvertTo-MiB([string] $Value) {
    if ($Value.Trim() -notmatch '^([\d.]+)\s*([KMGT]?i?B)$') { return 0 }
    $factor = @{ B = 1 / 1MB; KiB = 1 / 1KB; kB = 1 / 1KB; MiB = 1; MB = 1; GiB = 1KB; GB = 1KB; TiB = 1MB }[$Matches[2]]
    [math]::Round([double] $Matches[1] * ($factor ?? 1), 1)
}

# The last log lines of a slot that failed, redacted, next to the report.
function Save-SlotLogs($Report, [string] $Slot) {
    New-PrivateDirectory $reportsDir -AllowExisting
    $redact = Get-LogRedactor
    foreach ($service in "server-$Slot", "web-$Slot") {
        $lines = @(& $containerExecutable @dockerArgs logs --tail 200 --timestamps "$prefix-$service" 2>&1 | ForEach-Object { & $redact "$_" })
        if (-not $lines.Count) { continue }
        $file = Join-Path $reportsDir "$($Report.id)-$service.log"
        New-PrivateFile $file (($lines -join "`n") + "`n")
        $Report.logs += $file
    }
}

# The images of an earlier release, by digest: present, or pulled again (never rebuilt).
function Restore-ReleaseImages($Images) {
    foreach ($name in 'backend', 'web', 'keycloak') {
        $reference = $Images[$name]
        & $containerExecutable @dockerArgs image inspect --format '{{.Id}}' $reference 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { continue }
        if ($reference -notmatch '@sha256:') { throw "Local image $reference is gone; rebuild it or roll back to a published release with -Image." }
        Write-Host "Pulling $reference ..."
        & $containerExecutable @dockerArgs pull --quiet $reference | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not pull $reference (see vietstar-docs:demo-runbook, pull access to GHCR)." }
    }
    $Images
}

# Release images of this instance's history that no container uses and that
# none of the last three deploys or rollbacks that succeeded needs. A deploy
# that failed and stayed (Undo-Switch records it with status failed) takes no
# place among those three, so it cannot push out a release to roll back to,
# and its own images go once no slot or container uses them. The engine refuses
# images another instance still uses; those stay.
function Remove-UnusedReleaseImages {
    $history = @(Get-DemoHistory | Where-Object { $_['images'] })
    $keep = [Collections.Generic.HashSet[string]]::new()
    foreach ($entry in @($history | Where-Object { $_['status'] -cnotin 'failed', 'interrupted' } | Select-Object -Last 3)) { foreach ($value in $entry['images'].Values) { $null = $keep.Add($value) } }
    $state = Get-SlotState
    foreach ($slot in $state.slots.Values) { foreach ($value in $slot.images.Values) { $null = $keep.Add($value) } }
    $null = $keep.Add($state.keycloak)
    # The release an up is still to apply, where it stopped before its full apply.
    foreach ($value in (Get-UnfinishedUp $state | Where-Object { $_['images'] } | ForEach-Object { $_.images.Values })) { $null = $keep.Add($value) }
    foreach ($image in @(Invoke-Docker ps --all --filter "label=io.vietstar-one.instance=$prefix" --format '{{.Image}}')) { $null = $keep.Add($image) }
    $removed = @()
    foreach ($reference in @($history | ForEach-Object { $_['images'].Values } | Select-Object -Unique)) {
        if ($keep.Contains($reference)) { continue }
        & $containerExecutable @dockerArgs image inspect --format '{{.Id}}' $reference 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { continue }
        & $containerExecutable @dockerArgs image rm $reference 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { $removed += $reference; Write-Host "Removed image $reference." }
    }
    if (-not $removed.Count) { Write-Host 'No unused release images to remove.' }
    $removed
}
