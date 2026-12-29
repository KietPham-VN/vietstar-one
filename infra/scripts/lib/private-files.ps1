# Owner-only files and directories for operator scripts. Dot-source it.
#
# On Windows a private file or directory has inheritance disabled and one
# access rule, FullControl for the current user; elsewhere it has mode 0600
# (0700 for directories). Administrators and SYSTEM can still take
# ownership: this keeps other local users and processes running as them out,
# not a machine administrator.

function Get-CurrentUserSid {
    [Security.Principal.WindowsIdentity]::GetCurrent().User
}

function New-PrivateFileSecurity {
    $security = [Security.AccessControl.FileSecurity]::new()
    $security.SetAccessRuleProtection($true, $false)
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        (Get-CurrentUserSid), 'FullControl', 'Allow'))
    $security
}

# Creates an owner-only directory; a missing parent is created as an ordinary
# directory. An existing directory is an error unless -AllowExisting is given,
# in which case it is left as it is (check it with Assert-PrivateDirectory).
function New-PrivateDirectory([string] $Directory, [switch] $AllowExisting) {
    if (Test-Path -LiteralPath $Directory) {
        if ($AllowExisting) { return }
        throw "$Directory already exists."
    }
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

# Creates a file that is private from its first byte; fails if it exists.
function New-PrivateFile([string] $File, [string] $Content) {
    if ($IsWindows) {
        $stream = [IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($File), [IO.FileMode]::CreateNew,
            [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096,
            [IO.FileOptions]::None, (New-PrivateFileSecurity))
    } else {
        $options = [IO.FileStreamOptions]::new()
        $options.Mode = [IO.FileMode]::CreateNew
        $options.Access = [IO.FileAccess]::Write
        $options.UnixCreateMode = 'UserRead, UserWrite'
        $stream = [IO.File]::Open($File, $options)
    }
    $writer = [IO.StreamWriter]::new($stream)
    try { $writer.Write($Content) } finally { $writer.Dispose() }
}

function Protect-PrivateFile([string] $File) {
    if ($IsWindows) {
        [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($File), (New-PrivateFileSecurity))
    } else {
        [IO.File]::SetUnixFileMode($File, [IO.UnixFileMode] 'UserRead, UserWrite')
    }
}

function Test-PrivateFile([string] $File) {
    if ($IsWindows) {
        $acl = [IO.FileSystemAclExtensions]::GetAccessControl([IO.FileInfo]::new($File))
        $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
        return $acl.AreAccessRulesProtected -and $rules.Count -eq 1 -and
            $rules[0].IdentityReference -eq (Get-CurrentUserSid) -and
            $rules[0].AccessControlType -eq 'Allow'
    }
    [IO.File]::GetUnixFileMode($File) -eq [IO.UnixFileMode] 'UserRead, UserWrite'
}

# A short description for reports; throws if the file is not private.
function Get-PermissionSummary([string] $File) {
    if (-not (Test-PrivateFile $File)) { throw "$File is not restricted to the current user." }
    if ($IsWindows) { 'owner-only ACL (inheritance disabled, current user only)' } else { 'mode 0600' }
}

# Windows: throws unless the directory has the owner-only ACL. Elsewhere the
# directory got mode 0700 when it was created and is not checked again.
function Assert-PrivateDirectory([string] $Directory) {
    if (-not $IsWindows) { return }
    $acl = [IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]::new($Directory))
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if (-not $acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne (Get-CurrentUserSid)) {
        throw "$Directory is not restricted to the current user. Restore its owner-only ACL before continuing."
    }
}

# Throws unless the directory is the current user's alone: the owner-only ACL
# on Windows; elsewhere the user's own, with no access for its group or for
# others. For a directory that was perhaps not created here (the one a secrets
# file is first written into); it is refused, never repaired.
function Assert-OwnerOnlyDirectory([string] $Directory) {
    if (-not (Test-Path -LiteralPath $Directory -PathType Container)) { throw "$Directory is not a directory." }
    if ($IsWindows) { Assert-PrivateDirectory $Directory; return }
    $owner = (Get-Item -LiteralPath $Directory -Force).User
    if ($owner -cne [Environment]::UserName) { throw "$Directory belongs to $owner, not to $([Environment]::UserName). Use a directory of your own." }
    $mode = [int] [IO.File]::GetUnixFileMode($Directory)
    if ($mode -band 0x3F) { throw "$Directory is open to its group or to other users (mode $([Convert]::ToString($mode, 8))). Restrict it with chmod 700 before continuing." }
}

# Throws unless $Target is outside the repository at $Root or Git-ignored, so
# secrets and backups never reach a commit. $Message is a format string; {0}
# is the path relative to the repository.
function Assert-GitIgnoredPath([string] $Root, [string] $Target, [string] $Message) {
    $relative = [IO.Path]::GetRelativePath($Root, $Target)
    if ($relative -eq '..' -or $relative.StartsWith("..$([IO.Path]::DirectorySeparatorChar)") -or
        [IO.Path]::IsPathRooted($relative)) { return }
    & git -C $Root check-ignore --quiet --no-index -- ($relative -replace '\\', '/')
    if ($LASTEXITCODE -ne 0) { throw ($Message -f $relative) }
}

# Writes the files containers mount read-only at /run/secrets: one owner-only
# directory per role under $Base, one file per value (newline-terminated; every
# reader trims it). A file is replaced atomically and only when its value
# changes, so a running container keeps what it started with until it is
# recreated; the file of an empty value is removed. Returns the directories
# by role, with forward slashes.
# Linux keeps file modes in bind mounts, and PostgreSQL (uid 70) and the
# application (uid 65532) are not the host user: there the base directory
# stays 0700, so no other host account can reach the files, and the role
# directories and files inside it are readable (0755, 0644). Docker Desktop on
# Windows presents the files with mode 0777; the owner-only ACL protects them.
function Write-MountedSecretFiles([string] $Base, $Values) {
    New-PrivateDirectory $Base -AllowExisting
    Assert-PrivateDirectory $Base
    $directories = [ordered] @{}
    foreach ($role in $Values.Keys) {
        $directory = Join-Path $Base $role
        New-PrivateDirectory $directory -AllowExisting
        Assert-PrivateDirectory $directory
        foreach ($name in $Values[$role].Keys) {
            $file = Join-Path $directory $name
            $value = $Values[$role][$name]
            if (-not $value) {
                if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
            } elseif (-not (Test-Path -LiteralPath $file) -or (Get-Content -LiteralPath $file -Raw) -cne "$value`n") {
                $temp = "$file.$([Guid]::NewGuid().ToString('N')).tmp"
                New-PrivateFile $temp "$value`n"
                if (-not $IsWindows) { [IO.File]::SetUnixFileMode($temp, [IO.UnixFileMode] 'UserRead, UserWrite, GroupRead, OtherRead') }
                Move-Item -LiteralPath $temp -Destination $file -Force
            }
        }
        if (-not $IsWindows) {
            [IO.File]::SetUnixFileMode($directory, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute, GroupRead, GroupExecute, OtherRead, OtherExecute')
        }
        $directories[$role] = $directory -replace '\\', '/'
    }
    $directories
}

# Docker Desktop on Windows records the bind source of a container that has
# further mounts (PostgreSQL and Garage have their volumes) as
# /host_mnt/<drive>/..., so a D:/... source would differ from what Terraform
# reads back and never converge; the /host_mnt form is stored as given. A
# container with the bind mount alone (server, worker) keeps D:/... and must
# not be converted: the provider cannot change the mounts of an existing
# container. Docker Desktop is the only engine supported on Windows.
function ConvertTo-DockerSourcePath([string] $Path) {
    $path = $Path -replace '\\', '/'
    if ($IsWindows -and $path -match '^([A-Za-z]):/(.*)$') { return "/host_mnt/$($Matches[1].ToLowerInvariant())/$($Matches[2])" }
    $path
}
