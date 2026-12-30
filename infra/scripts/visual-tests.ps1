#Requires -Version 7.4
# The layout checks (apps/web/e2e/visual) on the last builds of the reference gallery and the application: natively where Playwright has a
# profile (Ubuntu, Debian, CI) and on Windows and macOS, otherwise in the pinned Playwright image on the selected
# container runtime, where the approved pictures come from (issue #133; vietstar-docs:container-runtime,
# "Layout checks"). VIETSTAR_VISUAL_TESTS=native|container overrides. Arguments go to Playwright.
#   task test:visual -- -g leads
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'lib/common.ps1')
. (Join-Path $PSScriptRoot 'lib/container-runtime.ps1')
. (Join-Path $PSScriptRoot 'lib/visual-tests.ps1')

$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$web = Join-Path $root 'apps/web'
$osRelease = if ($IsLinux -and (Test-Path -LiteralPath '/etc/os-release')) { Get-Content -LiteralPath '/etc/os-release' -Raw } else { '' }
$plan = Resolve-VisualTestPlan $IsLinux $osRelease $env:VIETSTAR_VISUAL_TESTS { Resolve-ContainerRuntime }

if ($plan.Mode -eq 'container') {
    $runtime = $plan.Runtime
    $rootless = $runtime.Name -eq 'podman'
    if (-not $rootless) {
        $security = & $runtime.Executable @($runtime.Arguments) info --format '{{.SecurityOptions}}'
        $rootless = "$security" -match 'rootless'
    }
    # Made here, so it is the caller's whatever the engine does.
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $web 'e2e/test-results')
    $run = Get-VisualContainerArguments $root $pinnedImages['playwright'] $rootless "$(id -u):$(id -g)" $args
    Write-Host "Layout checks in $($pinnedImages['playwright']) on $($runtime.Name) ($($runtime.Detail))" -ForegroundColor Cyan
    & $runtime.Executable @($runtime.Arguments) @run
    exit $LASTEXITCODE
}

if ($plan.PicturesSkipped) {
    $warning = Get-PicturesSkippedMessage $plan.PicturesSkipped
    Write-Host $warning -ForegroundColor Yellow
    $env:VISUAL_PICTURES = 'skip'
}
& bun run --cwd $web visual:browsers
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& bun run --cwd $web test:visual @args
$code = $LASTEXITCODE
# Again at the end, where the result is read.
if ($plan.PicturesSkipped) {
    Write-Host $warning -ForegroundColor Yellow
    # Layout checks that passed without the pictures are not a pass of this task.
    if ($code -eq 0) { $code = 3 }
}
exit $code
