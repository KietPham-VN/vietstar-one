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

function New-PrivateDirectory([string] $Directory) {
    if (Test-Path -LiteralPath $Directory) { throw "$Directory already exists." }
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
