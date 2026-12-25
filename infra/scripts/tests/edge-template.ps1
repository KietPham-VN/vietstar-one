# Renders the edge Caddyfile (infra/config/caddy/Caddyfile.candidate.tftpl) the
# way Terraform's templatefile does, for the edge tests: -Values fills the
# ${name} placeholders, -Slots unrolls the slots loops, -Sites the sites loop,
# -Noindex keeps or drops the private-demo blocks, and the fallback page is
# embedded (edge-fallback.tests.ps1 compares the result with Terraform's). Refuses to return a file
# with a directive left over. Initialize-EdgeTest sets up the disposable network
# those tests share. Dot-sourced by candidate-routing, proxy-chain, blue-green
# and edge-fallback tests.

# Sets the edge test's disposable network in the test's script scope: the
# repository root, the pinned Caddy and Bun images, a unique tag and the label
# every container and network carries (for cleanup), the /24 subnet with the
# forwarder at .2 and Caddy at .10, the public host and a work directory.
function Initialize-EdgeTest([string] $Name, [string] $Subnet, [string] $PublicHost) {
    $images = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/images.json') -Raw | ConvertFrom-Json -AsHashtable
    $script:root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
    $script:caddyImage, $script:bunImage = $images.caddy, $images.bun
    $script:tag = "vietstar-$Name-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
    $script:label = "io.vietstar-one.disposable=$($script:tag)"
    $script:subnet = $Subnet
    $script:forwarderIp, $script:caddyIp = "$Subnet.2", "$Subnet.10"
    $script:publicHost = $PublicHost
    $script:work = Join-Path ([IO.Path]::GetTempPath()) $script:tag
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
