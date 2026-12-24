# The files the monitoring containers mount, in generations: every change goes
# into a new directory, and a directory a container may be using is never
# written again. So `plan` can name the next generation without touching the
# running one, and a failed `up` leaves the old one whole for a container that
# restarts. Dot-source it after private-files.ps1.

# A generation's name comes from its files with a key only this machine has:
# the same files give the same name (a plan converges), and the name, which
# Terraform's state and `docker inspect` show, says nothing about a credential.
function Get-GenerationName([string] $Role, $Files, [string] $Key) {
    $content = [Text.Encoding]::UTF8.GetBytes(($Files | ConvertTo-Json -Compress))
    $hash = [Security.Cryptography.HMACSHA256]::HashData([Convert]::FromHexString($Key), $content)
    "$Role-$([Convert]::ToHexString($hash).Substring(0, 16).ToLowerInvariant())"
}

# Returns the directory of each role's generation, and writes it with -Write.
# $Values: role -> file name -> content, as Write-MountedSecretFiles takes it.
function Resolve-MountedGeneration([string] $Base, $Values, [string] $Key, [switch] $Write) {
    $directories = [ordered] @{}
    foreach ($role in $Values.Keys) {
        $name = Get-GenerationName $role $Values[$role] $Key
        if ($Write) { $null = Write-MountedSecretFiles $Base ([ordered] @{ $name = $Values[$role] }) }
        $directories[$role] = (Join-Path $Base $name) -replace '\\', '/'
    }
    $directories
}

# Deletes the generations that nothing uses once the new ones run, superseded
# credentials among them.
function Remove-OldGeneration([string] $Base, [string[]] $Current) {
    $keep = @($Current | ForEach-Object { Split-Path -Leaf $_ })
    Get-ChildItem -LiteralPath $Base -Directory | Where-Object { $_.Name -notin $keep } | Remove-Item -Recurse -Force
}

# Runs the script while no other process does so for this state directory: of two
# overlapping `up`, the slower would delete the generation the other just started.
function Invoke-Exclusively([string] $StateDirectory, [scriptblock] $Script) {
    try { $lock = [IO.FileStream]::new((Join-Path $StateDirectory 'monitoring.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { throw 'Another monitoring:up or monitoring:remove of this stack is running; repeat this when it has finished.' }
    try { & $Script } finally { $lock.Dispose() }
}
