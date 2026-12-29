#Requires -Version 7.4
# Tests infra/scripts/lib/private-files.ps1 (audit defect D11): new files and
# directories are owner-only from the start (Windows ACL or Unix mode),
# existing files can be restricted, reports refuse files that are not
# private, and Terraform rewriting a pre-created plan file keeps it private.
# Needs terraform on PATH for the last case. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-private-tests-$([Guid]::NewGuid().ToString('N'))"
. (Join-Path $PSScriptRoot 'test-harness.ps1')

function Assert-True([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }

try {
    $null = New-Item -ItemType Directory -Path $scratch

    Test-Case 'a new private file is owner-only and holds its content' {
        $file = Join-Path $scratch 'secrets.json'
        New-PrivateFile $file "{`"k`":`"v`"}`n"
        Assert-True (Test-PrivateFile $file) 'not private'
        Assert-True ((Get-Content -LiteralPath $file -Raw) -ceq "{`"k`":`"v`"}`n") 'content differs'
        Assert-True ((Get-PermissionSummary $file) -match 'owner-only|0600') 'summary'
    }

    Test-Case 'a new private file never replaces an existing one' {
        $file = Join-Path $scratch 'existing.json'
        [IO.File]::WriteAllText($file, 'keep')
        $threw = $false
        try { New-PrivateFile $file 'replace' } catch { $threw = $true }
        Assert-True $threw 'no error'
        Assert-True ((Get-Content -LiteralPath $file -Raw) -ceq 'keep') 'overwritten'
    }

    Test-Case 'an inherited file is reported and then restricted' {
        $file = Join-Path $scratch 'terraform.tfstate'
        [IO.File]::WriteAllText($file, '{}')
        if (-not $IsWindows) { [IO.File]::SetUnixFileMode($file, [IO.UnixFileMode] 'UserRead, UserWrite, GroupRead, OtherRead') }
        Assert-True (-not (Test-PrivateFile $file)) 'already private'
        $threw = $false
        try { $null = Get-PermissionSummary $file } catch { $threw = $true }
        Assert-True $threw 'summary accepted a shared file'
        Protect-PrivateFile $file
        Assert-True (Test-PrivateFile $file) 'not restricted'
        Assert-True ((Get-Content -LiteralPath $file -Raw) -ceq '{}') 'content changed'
    }

    Test-Case 'a new private directory is owner-only and refuses to reuse a path' {
        $directory = Join-Path $scratch 'backup'
        New-PrivateDirectory $directory
        if ($IsWindows) {
            $acl = [IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]::new($directory))
            $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
            Assert-True ($acl.AreAccessRulesProtected -and $rules.Count -eq 1 -and $rules[0].IdentityReference -eq (Get-CurrentUserSid)) 'directory ACL'
            # Files created inside inherit the single owner rule.
            $inner = Join-Path $directory 'meta.tar'
            [IO.File]::WriteAllText($inner, 'x')
            $innerRules = @([IO.FileSystemAclExtensions]::GetAccessControl([IO.FileInfo]::new($inner)).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
            Assert-True ($innerRules.Count -eq 1 -and $innerRules[0].IdentityReference -eq (Get-CurrentUserSid)) 'inherited rule'
        } else {
            Assert-True ([IO.File]::GetUnixFileMode($directory) -eq [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute') 'directory mode'
        }
        $threw = $false
        try { New-PrivateDirectory $directory } catch { $threw = $true }
        Assert-True $threw 'reused an existing directory'
    }

    Test-Case 'a private directory gets a missing parent and can tolerate an existing path' {
        $nested = Join-Path $scratch 'parent/child'
        New-PrivateDirectory $nested
        Assert-PrivateDirectory $nested
        New-PrivateDirectory $nested -AllowExisting
        $refused = $false
        try { New-PrivateDirectory $nested } catch { $refused = $true }
        Assert-True $refused 'reused an existing directory without -AllowExisting'
    }

    Test-Case 'an inherited directory fails the private directory check on Windows' {
        $plain = Join-Path $scratch 'plain'
        $null = New-Item -ItemType Directory -Path $plain
        $refused = $false
        try { Assert-PrivateDirectory $plain } catch { $refused = $true }
        Assert-True ($refused -eq $IsWindows) "refused=$refused on Windows=$IsWindows"
    }

    Test-Case 'a directory that others can reach, or that is no directory, fails the owner-only check' {
        $own = Join-Path $scratch 'owner-only'
        New-PrivateDirectory $own
        Assert-OwnerOnlyDirectory $own
        $message = { param($Path) try { Assert-OwnerOnlyDirectory $Path; '' } catch { $_.Exception.Message } }
        $file = Join-Path $scratch 'a-file'
        [IO.File]::WriteAllText($file, 'x')
        Assert-True ((& $message $file) -match 'is not a directory') 'a file passed'
        Assert-True ((& $message (Join-Path $scratch 'absent')) -match 'is not a directory') 'a missing path passed'
        $shared = Join-Path $scratch 'shared'
        $null = New-Item -ItemType Directory -Path $shared
        if ($IsWindows) { Assert-True ((& $message $shared) -match 'not restricted to the current user') 'an inherited ACL passed' }
        else {
            foreach ($mode in 'UserRead, UserWrite, UserExecute, GroupRead', 'UserRead, UserWrite, UserExecute, OtherExecute', 'UserRead, UserWrite, UserExecute, GroupRead, GroupWrite, GroupExecute, OtherRead, OtherExecute') {
                [IO.File]::SetUnixFileMode($shared, [IO.UnixFileMode] $mode)
                Assert-True ((& $message $shared) -match 'open to its group or to other users \(mode 7\d\d\).*chmod 700') "mode $mode passed: $(& $message $shared)"
            }
            [IO.File]::SetUnixFileMode($shared, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
            Assert-OwnerOnlyDirectory $shared
        }
    }

    Test-Case 'git-ignored and outside paths pass the repository check, tracked paths do not' {
        $repository = Join-Path $scratch 'repo'
        $null = New-Item -ItemType Directory -Path $repository
        & git -C $repository init --quiet
        Set-Content -LiteralPath (Join-Path $repository '.gitignore') -Value 'backups/'
        Assert-GitIgnoredPath $repository (Join-Path $repository 'backups/x.dump') 'unused {0}'
        Assert-GitIgnoredPath $repository (Join-Path $scratch 'elsewhere/x.dump') 'unused {0}'
        $message = $null
        try { Assert-GitIgnoredPath $repository (Join-Path $repository 'src/x.dump') 'not ignored: {0}' } catch { $message = $_.Exception.Message }
        Assert-True ($message -eq "not ignored: $(Join-Path 'src' 'x.dump')") "message was '$message'"
    }

    Test-Case 'terraform keeps a pre-created private plan file private' {
        if (-not (Get-Command terraform -ErrorAction SilentlyContinue)) { throw 'terraform is not on PATH' }
        $config = Join-Path $scratch 'tf'
        $null = New-Item -ItemType Directory -Path $config
        [IO.File]::WriteAllText((Join-Path $config 'main.tf'), "output `"secret`" {`n  value     = `"s3cret`"`n  sensitive = true`n}`n")
        $plan = Join-Path $config 'test.tfplan'
        New-PrivateFile $plan ''
        $null = & terraform "-chdir=$config" init -input=false -backend=false 2>&1
        if ($LASTEXITCODE) { throw 'terraform init failed' }
        $null = & terraform "-chdir=$config" plan -input=false -lock=false -refresh=false "-out=$plan" 2>&1
        if ($LASTEXITCODE) { throw 'terraform plan failed' }
        Assert-True ((Get-Item -LiteralPath $plan).Length -gt 0) 'plan not written'
        Assert-True (Test-PrivateFile $plan) 'terraform replaced the private plan file permissions'
    }

    Test-Case 'mounted credential files are written once, kept private and removed when empty' {
        $base = Join-Path $scratch 'mounted-secrets'
        $values = [ordered] @{ postgres = [ordered] @{ postgres_password = 'p' * 20 }; server = [ordered] @{ smtp_url = 'smtp://relay:587' } }
        $directories = Write-MountedSecretFiles $base $values
        $file = Join-Path $base 'postgres/postgres_password'
        Assert-True ((Get-Content -LiteralPath $file -Raw) -ceq "$('p' * 20)`n") 'unexpected content'
        if ($IsWindows) {
            Assert-True (Test-PrivateFile $file) 'credential file is not owner-only'
            Assert-PrivateDirectory (Join-Path $base 'postgres')
            Assert-True ($directories.postgres -ceq ((Join-Path $base 'postgres') -replace '\\', '/')) "source $($directories.postgres)"
        } else {
            Assert-True ([IO.File]::GetUnixFileMode($base) -eq [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute') 'base directory must stay 0700'
        }
        $written = (Get-Item -LiteralPath $file).LastWriteTimeUtc
        Start-Sleep -Milliseconds 20
        $values.server.smtp_url = $null
        $null = Write-MountedSecretFiles $base $values
        Assert-True ((Get-Item -LiteralPath $file).LastWriteTimeUtc -eq $written) 'an unchanged value was rewritten'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $base 'server/smtp_url'))) 'the file of an empty value was kept'
        Assert-True (-not @(Get-ChildItem -LiteralPath $base -Recurse -Filter '*.tmp').Count) 'temporary files left behind'
    }

    Test-Case 'Windows drive paths become Docker Desktop bind sources' {
        $expected = if ($IsWindows) { '/host_mnt/d/State/vietstar-one/demo/default/mounted-secrets/garage' } else { 'D:/State/vietstar-one/demo/default/mounted-secrets/garage' }
        Assert-True ((ConvertTo-DockerSourcePath 'D:\State\vietstar-one\demo\default\mounted-secrets\garage') -ceq $expected) 'drive path not converted'
        Assert-True ((ConvertTo-DockerSourcePath '/home/runner/state/garage') -ceq '/home/runner/state/garage') 'POSIX path changed'
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}

Complete-TestRun
