# Starting Docker Desktop for task setup (infra/scripts/setup.ps1, Windows only). The folder and the check are parameters,
# so infra/scripts/tests/docker-desktop.tests.ps1 runs it without Docker Desktop, on every platform.

# Starts an installed Docker Desktop that is not running, switches it to Linux containers when needed, and waits until
# $Test, the check of the engine, passes. Returns the final check.
function Start-DockerDesktop([object] $Check, [int] $TimeoutSeconds, [string] $Folder, [scriptblock] $Test, [int] $PauseSeconds = 5) {
    $desktop = Join-Path $Folder 'Docker Desktop.exe'
    if (-not (Test-Path -LiteralPath $desktop) -or $Check.Detail -eq 'not installed') { return $Check }
    if ($Check.Detail -like '*windows containers') {
        Write-Host 'Switching Docker Desktop to Linux containers ...'
        & (Join-Path $Folder 'DockerCli.exe') -SwitchLinuxEngine
    }
    elseif (-not (Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)) {
        Write-Host 'Starting Docker Desktop ...'
        Start-Process -FilePath $desktop
    }
    Write-Host "Waiting up to $TimeoutSeconds s for the Docker engine (accept Docker Desktop's terms if it asks on first start) " -NoNewline
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        Start-Sleep -Seconds $PauseSeconds
        Write-Host '.' -NoNewline
        $Check = & $Test
    } until ($Check.Ok -or [DateTime]::UtcNow -gt $deadline)
    Write-Host ''
    $Check
}
