#Requires -Version 7.4
# Encrypts local backups with age (https://age-encryption.org) and opens them
# again for a restore check. Sealing needs only the public recipient, so the
# private identity can stay offline; opening needs the identity.
#
#   keygen                      create the identity and recipients file (once)
#   seal -Path <file|dir>       write <file>.age or <dir>.tar.age plus a .sha256
#   open -Path <x.age> -Destination <dir>   decrypt into a new owner-only directory
#
# The identity lives outside the repository and outside backup directories
# (default: ~/.config/vietstar-one/backup-identity.txt). Plaintext backups are
# never deleted here; removing them is an explicit owner decision.
#
# Data moves between tar and age through files in an owner-only working
# directory, never through a pipeline, so no PowerShell version can alter the
# bytes and every native failure stops the script. A failed run removes what
# it wrote (partial archive, partial decrypted copy); sources are never touched.
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('keygen', 'seal', 'open')]
    [string] $Mode,
    [string] $Path,
    [string] $Destination,
    [string] $Identity = $(if ($env:VIETSTAR_BACKUP_IDENTITY) { $env:VIETSTAR_BACKUP_IDENTITY } else {
            Join-Path $HOME '.config/vietstar-one/backup-identity.txt' }),
    [string] $Recipients = $(if ($env:VIETSTAR_BACKUP_RECIPIENTS) { $env:VIETSTAR_BACKUP_RECIPIENTS } else {
            Join-Path $HOME '.config/vietstar-one/backup-recipients.txt' })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
# The Windows tar is bsdtar, which understands drive letters; Git's GNU tar does not.
$tar = if ($IsWindows) { Join-Path $env:SystemRoot 'System32/tar.exe' } else { 'tar' }

function Resolve-UserPath([string] $Value, [string] $Name) {
    if (-not $Value) { throw "Pass $Name." }
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Value)
}

function Get-CurrentUserSid { [Security.Principal.WindowsIdentity]::GetCurrent().User }

function New-PrivateDirectory([string] $Directory) {
    if (Test-Path -LiteralPath $Directory) { throw "$Directory already exists." }
    $parent = [IO.Path]::GetDirectoryName($Directory)
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { $null = New-Item -ItemType Directory -Path $parent }
    if ($IsWindows) {
        $security = [Security.AccessControl.DirectorySecurity]::new()
        $security.SetAccessRuleProtection($true, $false)
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                (Get-CurrentUserSid), 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
        [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($Directory), $security)
    } else {
        $null = [IO.Directory]::CreateDirectory($Directory, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
    }
}

function Protect-PrivateFile([string] $File) {
    if ($IsWindows) {
        $security = [Security.AccessControl.FileSecurity]::new()
        $security.SetAccessRuleProtection($true, $false)
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                (Get-CurrentUserSid), 'FullControl', 'Allow'))
        [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($File), $security)
    } else {
        [IO.File]::SetUnixFileMode($File, [IO.UnixFileMode] 'UserRead, UserWrite')
    }
}

# Keys and decrypted copies must never land where Git could pick them up.
function Assert-OutsideGit([string] $Target, [string] $What) {
    $relative = [IO.Path]::GetRelativePath($root, $Target)
    if ($relative -eq '..' -or $relative.StartsWith("..$([IO.Path]::DirectorySeparatorChar)") -or
        [IO.Path]::IsPathRooted($relative)) { return }
    & git -C $root check-ignore --quiet --no-index -- ($relative -replace '\\', '/')
    if ($LASTEXITCODE -ne 0) { throw "$What must be outside the repository or Git-ignored ($relative is not)." }
}

function Assert-OutsideRepository([string] $Target, [string] $What) {
    $relative = [IO.Path]::GetRelativePath($root, $Target)
    if (-not ($relative -eq '..' -or $relative.StartsWith("..$([IO.Path]::DirectorySeparatorChar)") -or
            [IO.Path]::IsPathRooted($relative))) {
        throw "$What must be kept outside the repository, away from the backups it protects ($Target)."
    }
}

function Get-Sha256([string] $File) { (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }

# An owner-only working directory for the intermediate tar archive.
function New-WorkDirectory {
    $directory = Join-Path ([IO.Path]::GetTempPath()) "vietstar-crypt-$([Guid]::NewGuid().ToString('N'))"
    New-PrivateDirectory $directory
    $directory
}

function Remove-Quietly([string] $Target) {
    if ($Target -and (Test-Path -LiteralPath $Target)) { Remove-Item -LiteralPath $Target -Recurse -Force -ErrorAction SilentlyContinue }
}

switch ($Mode) {
    'keygen' {
        $identityPath = Resolve-UserPath $Identity '-Identity'
        $recipientsPath = Resolve-UserPath $Recipients '-Recipients'
        Assert-OutsideRepository $identityPath 'The identity (private key)'
        if (Test-Path -LiteralPath $identityPath) { throw "$identityPath already exists; refusing to replace a backup key." }
        $directory = [IO.Path]::GetDirectoryName($identityPath)
        if (-not (Test-Path -LiteralPath $directory)) { New-PrivateDirectory $directory }
        # age-keygen prints the public key on stderr; only the file holds the secret.
        & age-keygen -o $identityPath 2>$null
        Protect-PrivateFile $identityPath
        $publicKey = (& age-keygen -y $identityPath).Trim()
        Set-Content -LiteralPath $recipientsPath -Value $publicKey -Encoding ascii
        Write-Host "Identity written to $identityPath (owner-only). Keep an offline copy: without it no sealed backup can be opened."
        Write-Host "Recipient $publicKey written to $recipientsPath."
    }
    'seal' {
        $source = Resolve-UserPath $Path '-Path'
        $recipientsPath = Resolve-UserPath $Recipients '-Recipients'
        if (-not (Test-Path -LiteralPath $recipientsPath)) { throw "No recipients file at $recipientsPath; run keygen first or pass -Recipients." }
        $item = Get-Item -LiteralPath $source
        $target = if ($item.PSIsContainer) { "$($item.FullName).tar.age" } else { "$($item.FullName).age" }
        Assert-OutsideGit $target 'An encrypted backup'
        if (Test-Path -LiteralPath $target) { throw "$target already exists." }
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $work = $null
        try {
            if ($item.PSIsContainer) {
                $work = New-WorkDirectory
                $archive = Join-Path $work 'backup.tar'
                & $tar -cf $archive -C $item.FullName .
                & age -R $recipientsPath -o $target $archive
            } else {
                & age -R $recipientsPath -o $target $item.FullName
            }
            if (-not (Test-Path -LiteralPath $target) -or (Get-Item -LiteralPath $target).Length -eq 0) { throw "age wrote no $target." }
        } catch {
            Remove-Quietly $target
            throw
        } finally { Remove-Quietly $work }
        Protect-PrivateFile $target
        $digest = Get-Sha256 $target
        Set-Content -LiteralPath "$target.sha256" -Value "$digest  $([IO.Path]::GetFileName($target))" -Encoding ascii
        Write-Host ("Sealed {0} -> {1} ({2:N1} KiB, SHA-256 {3}) in {4:N1} s. The plaintext source was left in place." -f
            $item.FullName, $target, ((Get-Item -LiteralPath $target).Length / 1KB), $digest, $timer.Elapsed.TotalSeconds)
    }
    'open' {
        $sealed = Resolve-UserPath $Path '-Path'
        $identityPath = Resolve-UserPath $Identity '-Identity'
        $output = Resolve-UserPath $Destination '-Destination'
        Assert-OutsideGit $output 'Decrypted backups'
        if (-not (Test-Path -LiteralPath $identityPath)) { throw "No identity at $identityPath." }
        if (Test-Path -LiteralPath "$sealed.sha256") {
            $expected = ((Get-Content -LiteralPath "$sealed.sha256" -Raw).Trim() -split '\s+')[0]
            if ((Get-Sha256 $sealed) -ne $expected) { throw "$sealed does not match its .sha256 record." }
        }
        $name = [IO.Path]::GetFileName($sealed)
        if (-not $name.EndsWith('.age')) { throw "$sealed is not an .age file." }
        New-PrivateDirectory $output
        $work = $null
        try {
            if ($name.EndsWith('.tar.age')) {
                $work = New-WorkDirectory
                $archive = Join-Path $work 'backup.tar'
                & age -d -i $identityPath -o $archive $sealed
                & $tar -xf $archive -C $output
            } else {
                & age -d -i $identityPath -o (Join-Path $output $name.Substring(0, $name.Length - 4)) $sealed
            }
        } catch {
            # Never leave a partial decrypted copy behind.
            Remove-Quietly $output
            throw
        } finally { Remove-Quietly $work }
        Get-ChildItem -LiteralPath $output -Recurse -File | ForEach-Object { Protect-PrivateFile $_.FullName }
        Write-Host "Opened $sealed into $output (owner-only). Delete it when the restore is done."
    }
}
