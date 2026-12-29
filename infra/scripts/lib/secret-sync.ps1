# Doppler as the source of the managed credentials
# (docs/security/secrets-management.md). The CLI gets explicit arguments that
# never hold a value or a token: values travel through its standard output and
# input only and stay in memory, and every message names settings, never
# values. A target describes one deployment: Name, Environment ('dev',
# 'demo' or 'monitoring'), Config, Authentication ('login' or 'service_token'), File (the
# owner-only secrets file), Scope (the directory whose Doppler token reads the
# config) and WriteScope (the directory of the personal login that may write).
# Needs lib/private-files.ps1 and lib/secret-schema.ps1.

$dopplerProject = $secretSchema.doppler.project
# The command that runs the Doppler CLI, resolved on first use; the tests
# replace it with a fake CLI.
$dopplerCommand = @()

function Get-DopplerCommand {
    if ($script:dopplerCommand.Count) { return $script:dopplerCommand }
    $cli = Get-Command doppler -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cli) {
        throw 'The Doppler CLI is not installed (https://docs.doppler.com/docs/install-cli). Only the secrets:* tasks need it.'
    }
    $script:dopplerCommand = @($cli.Source)
    $script:dopplerCommand
}

# Runs the CLI without reading DOPPLER_* variables from the environment, so
# only the token configured for the scope is used. $InputText goes to its
# standard input as UTF-8 without a trailing newline.
function Invoke-Doppler([string[]] $Arguments, [string] $InputText) {
    $command = @(Get-DopplerCommand)
    $info = [Diagnostics.ProcessStartInfo]::new($command[0])
    foreach ($argument in @($command | Select-Object -Skip 1) + $Arguments + @('--no-check-version', '--no-read-env')) {
        $info.ArgumentList.Add($argument)
    }
    $utf8 = [Text.UTF8Encoding]::new($false)
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $utf8
    $info.StandardErrorEncoding = $utf8
    $process = [Diagnostics.Process]::Start($info)
    try {
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if ($InputText) {
            $bytes = $utf8.GetBytes($InputText)
            $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        }
        $process.StandardInput.Close()
        if (-not $process.WaitForExit(120000)) {
            $process.Kill($true)
            throw 'The Doppler CLI did not finish within 2 minutes.'
        }
        [pscustomobject] @{ ExitCode = $process.ExitCode; Output = $output.Result; Error = $errors.Result }
    } finally { $process.Dispose() }
}

# The first line of the CLI's error output, without anything shaped like a
# token. Standard output is never shown: it may hold values.
function Get-DopplerFailure($Result) {
    $lines = @(($Result.Error -replace 'dp\.[a-z]{2,4}\.[A-Za-z0-9]+', '<token>') -split "`r?`n" |
            Where-Object { $_ -match '\S' } | ForEach-Object { ($_ -replace '^\s*Doppler Error:\s*', '').Trim() })
    $line = if ($lines.Count) { $lines[0] } else { "exit code $($Result.ExitCode)" }
    if ($line.Length -gt 200) { $line = $line.Substring(0, 200) + '...' }
    $line
}

# Who the token configured for a directory belongs to: type ('cli' for a
# personal login, a service token otherwise) and workplace, or why the CLI
# could not tell (no token, a revoked one, no network).
function Get-DopplerIdentity([string] $Scope) {
    $result = Invoke-Doppler @('me', '--json', '--scope', $Scope)
    $me = $null
    if (-not $result.ExitCode) { try { $me = $result.Output | ConvertFrom-Json -AsHashtable } catch { $me = $null } }
    if ($me -isnot [Collections.IDictionary]) {
        return [pscustomobject] @{ Type = ''; Workplace = ''; Failure = $(if ($result.ExitCode) { Get-DopplerFailure $result } else { 'unreadable answer' }) }
    }
    [pscustomobject] @{ Type = [string] $me['type']; Workplace = [string] $me['workplace']['name']; Failure = '' }
}

function Test-ServiceTokenIdentity($Identity) { $Identity.Type -match '^service' }

# A DEMO target reads with its own service token, never a personal login.
function Assert-ReadIdentity($Target) {
    if ($Target.Authentication -ne 'service_token') { return }
    $identity = Get-DopplerIdentity $Target.Scope
    if (-not (Test-ServiceTokenIdentity $identity)) {
        $found = if ($identity.Failure) { "no working token ($($identity.Failure))" } else { "a token of type '$($identity.Type)'" }
        throw "$($Target.Name) reads Doppler with a service token for config '$($Target.Config)', but $($Target.Scope) has $found. Install it with task secrets:token -- -Environment $($Target.Environment) -Confirm. Nothing was written."
    }
}

# Downloads the target's config; the answer must name the expected project and
# config. -Write reads through the personal login that may change the config.
function Read-DopplerConfig($Target, [switch] $Write) {
    $arguments = @('secrets', 'download', '--no-file', '--format', 'json', '--no-fallback')
    if ($Write -or $Target.Authentication -eq 'login') {
        $arguments += @('--project', $dopplerProject, '--config', $Target.Config)
    }
    $arguments += @('--scope', $(if ($Write) { $Target.WriteScope } else { $Target.Scope }))
    $result = Invoke-Doppler $arguments
    if ($result.ExitCode) {
        throw "Doppler did not return config '$($Target.Config)' for $($Target.Name): $(Get-DopplerFailure $result). Nothing was written."
    }
    try { $values = $result.Output | ConvertFrom-Json -AsHashtable } catch { $values = $null }
    if ($values -isnot [Collections.IDictionary]) { throw "Doppler returned an unreadable answer for $($Target.Name). Nothing was written." }
    if ($values['DOPPLER_PROJECT'] -cne $dopplerProject -or $values['DOPPLER_CONFIG'] -cne $Target.Config) {
        throw "Doppler answered with config '$($values['DOPPLER_PROJECT'])/$($values['DOPPLER_CONFIG'])' instead of '$dopplerProject/$($Target.Config)' for $($Target.Name). Check the token configured for the scope. Nothing was written."
    }
    $values
}

# The managed settings of a download, shaped like the secrets file.
function ConvertFrom-DopplerSecrets($Downloaded, [string] $Environment) {
    $values = [ordered] @{}
    foreach ($definition in Get-SecretDefinitions $Environment) {
        if ($Downloaded.Contains($definition.name)) { Set-SecretValue $values $definition.key $Downloaded[$definition.name] }
    }
    $values
}

# Targets that share a config (DEMO and its monitoring) know each other's names.
function Get-UnmanagedDopplerNames($Downloaded, [string] $Config) {
    $targets = $secretSchema.doppler.targets
    $managed = @($targets.Keys | Where-Object { $targets[$_].config -eq $Config } | ForEach-Object { Get-SecretDefinitions $_ } | ForEach-Object { $_.name })
    @($Downloaded.Keys | Where-Object { $_ -notlike 'DOPPLER_*' -and $_ -cnotin $managed } | Sort-Object)
}

# Names of the settings whose values differ; an absent value counts.
function Get-ChangedSecretNames($Left, $Right, [string] $Environment) {
    foreach ($definition in Get-SecretDefinitions $Environment) {
        if ([string] (Get-SecretValue $Left $definition.key) -cne [string] (Get-SecretValue $Right $definition.key)) { $definition.name }
    }
}

# Names whose value the file already holds and Doppler changes: a rotation.
# A setting the file does not hold yet (a newly managed name) is an addition.
function Get-RotatedSecretNames($Current, $Values, [string] $Environment) {
    foreach ($definition in Get-SecretDefinitions $Environment) {
        $held = [string] (Get-SecretValue $Current $definition.key)
        if ($held -and $held -cne [string] (Get-SecretValue $Values $definition.key)) { $definition.name }
    }
}

# Strings stay strings: a value shaped like a date is not converted.
function Read-SecretFile([string] $File) { Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable -DateKind String }

# Replaces the secrets file in one step: the new content is private from its
# first byte in the same directory, and the previous file is kept beside it as
# <file>.last-known-good with its own ACL.
function Write-SecretFileAtomically([string] $File, $Values) {
    $directory = Split-Path -Parent $File
    $temp = Join-Path $directory ".$(Split-Path -Leaf $File).$([Guid]::NewGuid().ToString('N')).tmp"
    New-PrivateFile $temp (($Values | ConvertTo-Json -Depth 5) + "`n")
    try {
        if (Test-Path -LiteralPath $File) { [IO.File]::Replace($temp, $File, "$File.last-known-good") }
        else { Move-Item -LiteralPath $temp -Destination $File }
    } catch {
        Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
        throw
    }
}

# Records when the file last matched Doppler (names and times only).
function Write-SecretSyncRecord($Target, [switch] $Written) {
    $file = Get-SecretSyncRecordPath $Target.File
    $now = [DateTime]::UtcNow.ToString('o')
    $record = [ordered] @{ project = $dopplerProject; config = $Target.Config; written_at = $null; checked_at = $now }
    if (Test-Path -LiteralPath $file) {
        $previous = Read-SecretFile $file
        $record.written_at = $previous['written_at']
    }
    if ($Written) { $record.written_at = $now }
    $temp = "$file.$([Guid]::NewGuid().ToString('N')).tmp"
    New-PrivateFile $temp (($record | ConvertTo-Json) + "`n")
    Move-Item -LiteralPath $temp -Destination $file -Force
}

# The DEMO secrets file lives in the instance's state directory, which the
# first sync finds missing: it comes before demo:init (docs/deployment/demo.md,
# First deployment). Creates it as init does, the state base and the instance
# directory, owner-only. One that exists is left as it is and must be the
# current user's alone; nothing in it is touched.
function Initialize-SecretDirectory($Target) {
    $directory = Split-Path -Parent $Target.File
    try {
        New-PrivateDirectory (Split-Path -Parent $directory) -AllowExisting
        New-PrivateDirectory $directory -AllowExisting
        Assert-OwnerOnlyDirectory $directory
    } catch {
        $reason = $_.Exception.GetBaseException().Message
        if (Test-Path -LiteralPath $directory) { throw "$($Target.Name) keeps its secrets file in a directory that is not its owner's alone: $reason Nothing was written." }
        throw "Could not create the owner-only directory $directory for $($Target.Name): $reason Nothing was written."
    }
}

# Materializes the target's config into its secrets file. A file that differs
# from Doppler is replaced only with -AcceptChanges, as part of a rotation.
function Sync-SecretTarget($Target, [switch] $AcceptChanges) {
    Assert-ReadIdentity $Target
    $downloaded = Read-DopplerConfig $Target
    $unmanaged = @(Get-UnmanagedDopplerNames $downloaded $Target.Config)
    if ($unmanaged.Count) { Write-Warning "Config '$($Target.Config)' also holds $($unmanaged -join ', '), which this tooling does not manage; they are not written." }
    $values = ConvertFrom-DopplerSecrets $downloaded $Target.Environment
    Assert-SecretValues $values $Target.Environment "Doppler config '$($Target.Config)' (nothing was written)"
    $current = if (Test-Path -LiteralPath $Target.File) { Read-SecretFile $Target.File }
    $changed = @(Get-ChangedSecretNames $current $values $Target.Environment)
    if (-not $changed.Count) {
        Write-SecretSyncRecord $Target
        Write-Host "$($Target.Name): $($Target.File) matches Doppler config '$($Target.Config)'; nothing to write."
        return
    }
    $rotated = @(if ($current) { Get-RotatedSecretNames $current $values $Target.Environment })
    if ($rotated.Count -and -not $AcceptChanges) {
        throw "Doppler config '$($Target.Config)' differs from $($Target.File) for $($rotated -join ', '). Nothing was written. A changed value is a rotation (docs/security/secrets-management.md, Rotation); rerun with -AcceptChanges only as part of one."
    }
    $merged = if ($current) { $current } else { [ordered] @{} }
    foreach ($definition in Get-SecretDefinitions $Target.Environment) {
        Set-SecretValue $merged $definition.key (Get-SecretValue $values $definition.key)
    }
    Write-SecretFileAtomically $Target.File $merged
    Write-SecretSyncRecord $Target -Written
    $kept = if ($current) { " The previous file is kept as $(Split-Path -Leaf $Target.File).last-known-good." } else { '' }
    Write-Host "$($Target.Name): wrote $($changed -join ', ') from Doppler config '$($Target.Config)' to $($Target.File).$kept No container was restarted; the services read the new files at their next replacement (Rotation)."
}

# Uploads the values of the secrets file into an empty or partial config.
# Values Doppler already holds are never overwritten: a different one stops the
# migration before anything is uploaded.
function Publish-SecretTarget($Target, [switch] $Confirm) {
    if (-not (Test-Path -LiteralPath $Target.File)) { throw "$($Target.Name) has no secrets file at $($Target.File) to migrate." }
    $local = Read-SecretFile $Target.File
    Assert-SecretValues $local $Target.Environment $Target.File
    $downloaded = Read-DopplerConfig $Target -Write
    $upload = @(); $conflicts = @(); $same = @()
    foreach ($definition in Get-SecretDefinitions $Target.Environment) {
        $value = Get-SecretValue $local $definition.key
        if (-not $value) { continue }
        # A name without a value was only prepared for the owner.
        if (-not $downloaded[$definition.name]) { $upload += $definition }
        elseif ($downloaded[$definition.name] -ceq $value) { $same += $definition.name }
        else { $conflicts += $definition.name }
    }
    if ($conflicts.Count) {
        throw "Doppler config '$($Target.Config)' already holds different values for $($conflicts -join ', '). Nothing was uploaded; decide which value is current before migrating (docs/security/secrets-management.md, Migration)."
    }
    if (-not $upload.Count) {
        Write-SecretSyncRecord $Target
        Write-Host "$($Target.Name): Doppler config '$($Target.Config)' already holds the same values for $($same -join ', '); nothing to upload."
        return
    }
    $names = @($upload | ForEach-Object { $_.name })
    if (-not $Confirm) {
        Write-Host "$($Target.Name): would upload $($names -join ', ') from $($Target.File) to Doppler config '$dopplerProject/$($Target.Config)'$(if ($same.Count) { " (already equal: $($same -join ', '))" }). Rerun with -Confirm to upload."
        return
    }
    $uploaded = @()
    foreach ($definition in $upload) {
        $result = Invoke-Doppler @('secrets', 'set', $definition.name, '--project', $dopplerProject, '--config', $Target.Config,
            '--scope', $Target.WriteScope, '--silent', '--no-interactive') (Get-SecretValue $local $definition.key)
        if ($result.ExitCode) {
            throw "Uploading $($definition.name) to config '$($Target.Config)' failed: $(Get-DopplerFailure $result). Uploaded before it: $(if ($uploaded.Count) { $uploaded -join ', ' } else { 'none' }). Rerun the migration to continue; equal values are skipped."
        }
        $uploaded += $definition.name
    }
    $after = ConvertFrom-DopplerSecrets (Read-DopplerConfig $Target -Write) $Target.Environment
    $mismatch = @(Get-ChangedSecretNames $local $after $Target.Environment)
    if ($mismatch.Count) {
        throw "After the upload Doppler config '$($Target.Config)' returns different values for $($mismatch -join ', ') than $($Target.File). Do not sync until this is resolved."
    }
    Write-SecretSyncRecord $Target
    Write-Host "$($Target.Name): uploaded $($names -join ', ') to Doppler config '$($Target.Config)' and verified that it returns the values of $($Target.File)."
}

# Creates the one read-only service token of a service-token target and hands
# it to the CLI's credential storage for the target's scope through standard
# input; the token is never shown or written to a file by this script.
function Install-SecretToken($Target, [switch] $Confirm) {
    if ($Target.Authentication -ne 'service_token') { throw "$($Target.Name) uses the personal Doppler login; it gets no service token." }
    if (Test-ServiceTokenIdentity (Get-DopplerIdentity $Target.Scope)) {
        Write-Host "$($Target.Name): $($Target.Scope) already has a service token; nothing to create. Revoke it in Doppler first to replace it."
        return
    }
    $name = "$($Target.Name -replace '\W+', '-')-$([DateTime]::UtcNow.ToString('yyyyMMdd'))".ToLowerInvariant()
    if (-not $Confirm) {
        Write-Host "$($Target.Name): would create the read-only service token '$name' for config '$dopplerProject/$($Target.Config)' and store it for $($Target.Scope) in the Doppler CLI's credential storage. Rerun with -Confirm."
        return
    }
    $created = Invoke-Doppler @('configs', 'tokens', 'create', $name, '--project', $dopplerProject, '--config', $Target.Config,
        '--access', 'read', '--plain', '--scope', $Target.WriteScope)
    if ($created.ExitCode) { throw "Creating the service token failed: $(Get-DopplerFailure $created)." }
    $token = $created.Output.Trim()
    $created = $null
    if ($token -cnotmatch '^dp\.st\.[A-Za-z0-9_.-]+$') { throw "Doppler did not return a service token for '$name'; revoke it in the dashboard if it was created." }
    $stored = Invoke-Doppler @('configure', 'set', 'token', '--scope', $Target.Scope, '--silent') $token
    $token = $null
    if ($stored.ExitCode -or -not (Test-ServiceTokenIdentity (Get-DopplerIdentity $Target.Scope))) {
        throw "Storing the service token '$name' for $($Target.Scope) failed: $(Get-DopplerFailure $stored). Revoke '$name' in Doppler (config $($Target.Config), Access)."
    }
    $null = Read-DopplerConfig $Target
    Write-Host "$($Target.Name): created the read-only service token '$name' for config '$($Target.Config)' and stored it for $($Target.Scope); it reads that config."
}
