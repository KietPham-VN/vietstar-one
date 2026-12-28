# Where the layout checks of the reference gallery run (apps/web/e2e/visual, issue #133). The approved pictures come
# from Playwright's Ubuntu 24.04 browser, as in CI. A Linux distribution Playwright has no profile for (Arch, CachyOS)
# gets that same browser but draws letters with its own libraries, so there the checks run in the Playwright
# image pinned in infra/config/images.json, on the selected container runtime.

# ID and ID_LIKE of an os-release file, lower case, ID first.
function Get-LinuxDistribution([string] $OsRelease) {
    $names = [Collections.Generic.List[string]]::new()
    foreach ($key in 'ID', 'ID_LIKE') {
        if ($OsRelease -match "(?m)^$key=[`"']?([^`"'\r\n]*)") {
            foreach ($name in $Matches[1].ToLowerInvariant() -split '\s+') { if ($name) { $names.Add($name) } }
        }
    }
    $names
}

# native: the browser of this machine, as CI, Windows and macOS do. container: the pinned Playwright image.
function Get-VisualTestMode([bool] $Linux, [string] $OsRelease, [string] $Choice) {
    $selected = if ($Choice) { $Choice.ToLowerInvariant() } else { 'auto' }
    if ($selected -notin 'auto', 'native', 'container') { throw 'Set VIETSTAR_VISUAL_TESTS to auto, native or container.' }
    if ($selected -eq 'container' -and -not $Linux) {
        throw 'VIETSTAR_VISUAL_TESTS=container is for Linux: Windows and macOS compare with pictures of their own.'
    }
    if ($selected -ne 'auto') { return $selected }
    if (-not $Linux) { return 'native' }
    # Playwright lists Ubuntu and Debian; a distribution built on one of them uses its libraries.
    if (@(Get-LinuxDistribution $OsRelease) -match '^(ubuntu|debian)$') { return 'native' }
    'container'
}

# The mode, the runtime of a container run, and why the pictures are not compared when no runtime answers on a
# distribution without a Playwright profile. An explicit container choice fails instead.
function Resolve-VisualTestPlan([bool] $Linux, [string] $OsRelease, [string] $Choice, [scriptblock] $ResolveRuntime) {
    $mode = Get-VisualTestMode $Linux $OsRelease $Choice
    if ($mode -ne 'container') { return [pscustomobject] @{ Mode = 'native'; Runtime = $null; PicturesSkipped = $null } }
    try { return [pscustomobject] @{ Mode = 'container'; Runtime = (& $ResolveRuntime); PicturesSkipped = $null } }
    catch {
        if ($Choice -eq 'container') { throw "VIETSTAR_VISUAL_TESTS=container needs a container runtime. $($_.Exception.Message)" }
        $name = @(Get-LinuxDistribution $OsRelease) | Select-Object -First 1
        if (-not $name) { $name = 'this Linux distribution' }
        [pscustomobject] @{ Mode = 'native'; Runtime = $null
            PicturesSkipped = "Playwright has no profile for $name and no container runtime answered ($($_.Exception.Message))" }
    }
}

function Get-PicturesSkippedMessage([string] $Reason) {
    $line = '!' * 100
    @($line
        'APPROVED PICTURES NOT COMPARED: this is NOT a full pass of the layout checks.'
        "$Reason."
        'Only the layout rules ran, so the task fails. Start rootless Podman or Docker and run task test:visual again to compare the'
        'pictures in the pinned Playwright image (docs/infrastructure/container-runtime.md, "Layout checks").'
        $line) -join [Environment]::NewLine
}

# docker or podman "run" arguments. The checkout is read-only, so an approved picture cannot change; only the results
# folder is writable. No network: gallery.ts answers every request from the build. With rootless Podman or rootless
# Docker the container's root is the calling user; a rootful engine needs that user named, or the results are root's.
function Get-VisualContainerArguments([string] $Root, [string] $Image, [bool] $Rootless, [string] $User, [string[]] $TestArguments) {
    if ($Root -match '[,"]') { throw "The checkout path cannot be mounted: $Root" }
    $arguments = [Collections.Generic.List[string]] @('run', '--rm', '--init', '--network', 'none', '--shm-size', '1g',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--env', 'HOME=/tmp',
        '--mount', "type=bind,source=$Root,target=/work,readonly",
        '--mount', "type=bind,source=$Root/apps/web/e2e/test-results,target=/work/apps/web/e2e/test-results",
        '--workdir', '/work/apps/web')
    if (-not $Rootless) { $arguments.AddRange([string[]] @('--user', $User)) }
    $arguments.AddRange([string[]] @($Image, 'node', 'node_modules/@playwright/test/cli.js', 'test', '-c', 'e2e/playwright.visual.config.ts'))
    foreach ($argument in $TestArguments) { $arguments.Add($argument) }
    , $arguments.ToArray()
}
