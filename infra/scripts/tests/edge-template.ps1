# Renders the edge Caddyfile (infra/config/caddy/Caddyfile.candidate.tftpl) the
# way Terraform's templatefile does, for the edge tests: -Values fills the
# ${name} placeholders, -Slots unrolls the slots loops, -Sites the sites loop,
# -Noindex keeps or drops the private-demo blocks, and the fallback page is
# embedded (edge-fallback.tests.ps1 compares the result with Terraform's). Refuses to return a file
# with a directive left over. Initialize-EdgeTest sets up the disposable network
# those tests share, on the selected container runtime (ADR 0017: Docker, or
# rootless Podman on Linux), and Invoke-Engine runs its CLI. Dot-sourced by
# candidate-routing, proxy-chain, blue-green and edge-fallback tests.
. (Join-Path $PSScriptRoot '../lib/common.ps1')
. (Join-Path $PSScriptRoot '../lib/container-runtime.ps1')

# The selected runtime's CLI with its endpoint arguments, unchecked: the exit
# code and both streams are the caller's, as with the bare executable.
function Invoke-Engine { & $containerExecutable @dockerArgs @args }

# Waits for a detached client container and returns the JSON report it printed; fails with what the client
# wrote instead when there is none.
function Receive-ClientReport([string] $Container) {
    $null = Invoke-Engine wait $Container
    $report = Invoke-Engine logs $Container 2>$null | Out-String
    if (-not $report.Trim()) { throw "$Container printed no report: $((Invoke-Engine logs --tail 5 $Container 2>&1 | Out-String).Trim())" }
    $report | ConvertFrom-Json -AsHashtable
}

# Sets the edge test's disposable network in the test's script scope: the
# repository root, the pinned Caddy and Bun images, a unique tag and the label
# every container and network carries (for cleanup), the /24 subnet with the
# forwarder at .2 and Caddy at .10, the public host and a work directory.
function Initialize-EdgeTest([string] $Name, [string] $Subnet, [string] $PublicHost) {
    try { $runtime = Resolve-ContainerRuntime '' '' $env:TF_VAR_docker_context $env:TF_VAR_docker_host } catch {
        throw "The $Name test needs a container runtime: Docker, or rootless Podman on Linux (docs/infrastructure/container-runtime.md). $($_.Exception.Message)"
    }
    Use-ContainerRuntime $runtime
    $script:root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
    $script:caddyImage, $script:bunImage = (Resolve-ContainerImage $pinnedImages.caddy), (Resolve-ContainerImage $pinnedImages.bun)
    # A file log for every detached container. Rootless Podman logs to the journal by default, and journald
    # drops messages past its rate limit (Caddy's access log under load is enough): a client's report would be
    # lost, and the flood would cost other services of the user their log lines. Docker's default already.
    $script:logArgs = @('--log-driver', 'json-file')
    $script:tag = "vietstar-$Name-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
    $script:label = "io.vietstar-one.disposable=$($script:tag)"
    $script:subnet = $Subnet
    $script:forwarderIp, $script:caddyIp = "$Subnet.2", "$Subnet.10"
    $script:publicHost = $PublicHost
    $script:work = Join-Path ([IO.Path]::GetTempPath()) $script:tag
}

# Removes what the test created: its containers and network by their label, and the work directory. A step that
# fails (a network that was never created) does not keep the next from running.
function Remove-EdgeTest {
    $PSNativeCommandUseErrorActionPreference = $false
    foreach ($id in @(Invoke-Engine ps --all --quiet --filter "label=$label")) { Invoke-Engine rm --force $id 2>$null | Out-Null }
    Invoke-Engine network rm $tag 2>$null | Out-Null
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

function Expand-TemplateLoop([string] $Template, [string] $Variable, [string] $Collection, [object[]] $Items) {
    $pattern = "(?ms)^\t*%\{ for $Variable in $Collection ~\}\n(.*?)^\t*%\{ endfor ~\}\n"
    if ($Template -notmatch $pattern) { throw "The template has no $Collection loop." }
    [regex]::Replace($Template, $pattern, {
            param($loop)
            -join @($Items | ForEach-Object {
                    $item = $_
                    $body = $loop.Groups[1].Value
                    foreach ($key in $item.Keys) { $body = $body.Replace("`${$Variable.$key}", "$($item[$key])") }
                    $body
                })
        })
}

function Format-EdgeCaddyfile([string] $Root, [hashtable] $Values, [object[]] $Slots, [object[]] $Sites, [switch] $Noindex) {
    $template = (Get-Content -LiteralPath (Join-Path $Root 'infra/config/caddy/Caddyfile.candidate.tftpl') -Raw) -replace "`r`n", "`n"
    # The slots loops sit inside the sites loop: unrolled first, so the sites
    # loop's end is its own.
    $rendered = Expand-TemplateLoop (Expand-TemplateLoop $template 'slot' 'slots' $Slots) 'site' 'sites' $Sites
    foreach ($name in $Values.Keys) { $rendered = $rendered.Replace("`${$name}", $Values[$name]) }
    $rendered = if ($Noindex) { $rendered -replace '(?m)^\t*%\{ (if noindex|endif) ~\}\n', '' } else { $rendered -replace '(?ms)^\t*%\{ if noindex ~\}\n.*?^\t*%\{ endif ~\}\n', '' }
    $page = (Get-Content -LiteralPath (Join-Path $Root 'infra/config/caddy/unavailable.html') -Raw) -replace "`r`n", "`n"
    $rendered = $rendered.Replace('${unavailable_page}', $page)
    if ($rendered -match '\$\{|%\{') { throw 'The test renderer does not know every template directive.' }
    $rendered
}

# One slot, blue, always live: the candidate's routing, with the given server
# and renderer addresses.
function Format-SingleSlotEdge([string] $Root, [string] $Server, [string] $Web, [hashtable] $Values, [switch] $Noindex) {
    Format-EdgeCaddyfile $Root (@{ live = 'blue' } + $Values) @(@{ name = 'blue'; server = $Server; web = $Web }) @(@{ port = 8080; source = 'blue' }) -Noindex:$Noindex
}
