#Requires -Version 7.4
# Where the layout checks of the reference gallery run (issue #133): the distribution, the override, the fallback
# without a container runtime, the container's arguments and the pinned image. Run: task test:scripts
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-harness.ps1')
. (Join-Path $PSScriptRoot '../lib/visual-tests.ps1')

$ubuntu = "PRETTY_NAME=`"Ubuntu 24.04.3 LTS`"`nNAME=`"Ubuntu`"`nVERSION_ID=`"24.04`"`nID=ubuntu`nID_LIKE=debian`n"
$debian = "PRETTY_NAME=`"Debian GNU/Linux 13 (trixie)`"`nNAME=`"Debian GNU/Linux`"`nVERSION_ID=`"13`"`nID=debian`n"
$mint = "NAME=`"Linux Mint`"`nID=linuxmint`nID_LIKE=`"ubuntu debian`"`n"
$arch = "NAME=`"Arch Linux`"`nID=arch`nBUILD_ID=rolling`n"
$cachyos = "NAME=`"CachyOS Linux`"`r`nPRETTY_NAME=`"CachyOS`"`r`nID=cachyos`r`nID_LIKE=arch`r`nBUILD_ID=rolling`r`n"
$fedora = "NAME=`"Fedora Linux`"`nID=fedora`nVERSION_ID=43`n"
$noRuntime = { throw 'podman: Podman is not installed. | docker: Docker CLI is not installed.' }
$podman = { [pscustomobject] @{ Name = 'podman' } }

Test-Case 'an os-release names its distribution and what it is built on' {
    Assert-Equal ((Get-LinuxDistribution $ubuntu) -join ',') 'ubuntu,debian'
    Assert-Equal ((Get-LinuxDistribution $debian) -join ',') 'debian'
    Assert-Equal ((Get-LinuxDistribution $mint) -join ',') 'linuxmint,ubuntu,debian'
    Assert-Equal ((Get-LinuxDistribution $arch) -join ',') 'arch'
    Assert-Equal ((Get-LinuxDistribution $cachyos) -join ',') 'cachyos,arch'
    Assert-Equal @(Get-LinuxDistribution '').Count 0
}
Test-Case 'Ubuntu, Debian and what is built on them compare natively, as CI does' {
    foreach ($sample in $ubuntu, $debian, $mint) { Assert-Equal (Get-VisualTestMode $true $sample '') 'native' }
}
Test-Case 'Arch, CachyOS, Fedora and an unknown Linux compare in the pinned container' {
    foreach ($sample in $arch, $cachyos, $fedora, '') { Assert-Equal (Get-VisualTestMode $true $sample 'auto') 'container' }
}
Test-Case 'Windows and macOS stay native' {
    Assert-Equal (Get-VisualTestMode $false '' '') 'native'
}
Test-Case 'the override forces either way and rejects anything else' {
    Assert-Equal (Get-VisualTestMode $true $cachyos 'native') 'native'
    Assert-Equal (Get-VisualTestMode $true $ubuntu 'Container') 'container'
    Assert-Fails { Get-VisualTestMode $true $ubuntu 'docker' } '*auto, native or container*'
    Assert-Fails { Get-VisualTestMode $false '' 'container' } '*is for Linux*'
}
Test-Case 'a supported distribution never asks for a runtime' {
    $plan = Resolve-VisualTestPlan $true $ubuntu '' { throw 'not asked' }
    Assert-Equal $plan.Mode 'native'
    Assert-Equal "$($plan.PicturesSkipped)" ''
}
Test-Case 'an unsupported distribution uses the runtime that answers' {
    $plan = Resolve-VisualTestPlan $true $cachyos '' $podman
    Assert-Equal $plan.Mode 'container'
    Assert-Equal $plan.Runtime.Name 'podman'
    Assert-Equal "$($plan.PicturesSkipped)" ''
}
Test-Case 'without a runtime an unsupported distribution skips the pictures only, and says so' {
    $plan = Resolve-VisualTestPlan $true $cachyos '' $noRuntime
    Assert-Equal $plan.Mode 'native'
    if ($plan.PicturesSkipped -notlike '*no profile for cachyos*Podman is not installed*') { throw "Unclear reason: $($plan.PicturesSkipped)" }
    $message = Get-PicturesSkippedMessage $plan.PicturesSkipped
    foreach ($part in 'APPROVED PICTURES NOT COMPARED', 'NOT a full pass', 'no profile for cachyos', 'Only the layout rules ran') {
        if (-not $message.Contains($part)) { throw "The message lacks '$part'." }
    }
}
Test-Case 'an explicit container choice fails without a runtime instead of skipping' {
    Assert-Fails { Resolve-VisualTestPlan $true $cachyos 'container' $noRuntime } '*needs a container runtime*'
    # No os-release at all: the reason still reads, and the plan is the layout rules alone.
    if ((Resolve-VisualTestPlan $true '' '' $noRuntime).PicturesSkipped -notlike '*no profile for this Linux distribution*') { throw 'An unnamed distribution has no reason.' }
}
Test-Case 'the container has no network, no published port and a read-only checkout' {
    $arguments = Get-VisualContainerArguments '/home/dev/vietstar one' 'image@sha256:0' $true '1000:1000' @('-g', 'leads')
    $text = $arguments -join ' '
    foreach ($part in 'run --rm --init --network none', '--cap-drop ALL',
        'type=bind,source=/home/dev/vietstar one,target=/work,readonly',
        'type=bind,source=/home/dev/vietstar one/apps/web/e2e/test-results,target=/work/apps/web/e2e/test-results --workdir',
        'image@sha256:0 node node_modules/@playwright/test/cli.js test -c e2e/playwright.visual.config.ts -g leads') {
        if (-not $text.Contains($part)) { throw "Missing '$part' in: $text" }
    }
    foreach ($flag in '-p', '--publish', '--publish-all', '-P', '--privileged', '--ipc', '--update-snapshots') {
        if ($arguments -ccontains $flag) { throw "Unexpected $flag." }
    }
    Assert-Equal @($arguments | Where-Object { $_ -like 'type=bind*' -and $_ -notlike '*readonly' }).Count 1
}
Test-Case 'a rootless engine keeps its own user mapping and a rootful one runs as the caller' {
    if ((Get-VisualContainerArguments '/w' 'i' $true '1000:1000' @()) -ccontains '--user') { throw 'Rootless must not set --user.' }
    $rootful = Get-VisualContainerArguments '/w' 'i' $false '1000:1001' @()
    Assert-Equal $rootful[[array]::IndexOf($rootful, '--user') + 1] '1000:1001'
}
Test-Case 'a checkout path the mount syntax cannot carry is refused' {
    Assert-Fails { Get-VisualContainerArguments '/home/a,b' 'i' $true '' @() } '*cannot be mounted*'
}
Test-Case 'the pinned Playwright image is the version of @playwright/test, by digest' {
    $root = Join-Path $PSScriptRoot '../../..'
    $image = (Get-Content -LiteralPath (Join-Path $root 'infra/config/images.json') -Raw | ConvertFrom-Json -AsHashtable)['playwright']
    $version = (Get-Content -LiteralPath (Join-Path $root 'apps/web/package.json') -Raw | ConvertFrom-Json -AsHashtable)['devDependencies']['@playwright/test']
    if ($image -notmatch '^mcr\.microsoft\.com/playwright:v(?<version>[\d.]+)-noble@sha256:[0-9a-f]{64}$') { throw "Unexpected pin: $image" }
    Assert-Equal $Matches['version'] $version
}

Complete-TestRun
