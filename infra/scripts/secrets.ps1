# Operator entry point for the Doppler-managed credentials
# (docs/security/secrets-management.md). Three targets exist:
#   dev   local DEV        Doppler config dev, personal login, writes
#                          infra/terraform/environments/local/secrets.json
#   demo  DEMO default     Doppler config stg, its read-only service token,
#                          writes <DEMO state>/default/secrets.tfvars.json
#   monitoring  the stack that watches the DEMO   the same config and token,
#                          writes <monitoring state>/vietstar-one-monitoring/secrets.json
# DEMO verify keeps local credentials and is never synced; prd stays empty.
#
#   doctor   [-Environment <target>]   CLI, token types, credential storage, files
#   status   [-Environment <target>]   local file against Doppler, names only
#   validate [-Environment <target>]   schema and local files, offline
#   sync     -Environment <target> [-AcceptChanges]   Doppler -> secrets file
#   migrate  -Environment <target> [-Confirm]         secrets file -> empty config
#   token    -Environment demo [-Confirm]             create and store the stg token
#
# Nothing here prints a value or a token, rotates a credential or restarts a
# service. Lint, tests, builds and Git never need Doppler.
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('doctor', 'status', 'validate', 'sync', 'migrate', 'token')]
    [string] $Action,
    [ValidateSet('', 'dev', 'demo', 'monitoring')]
    [string] $Environment = '',
    [switch] $AcceptChanges,
    [switch] $Confirm
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib/common.ps1')
. (Join-Path $PSScriptRoot 'lib/private-files.ps1')
. (Join-Path $PSScriptRoot 'lib/secret-schema.ps1')
. (Join-Path $PSScriptRoot 'lib/container-runtime.ps1')
. (Join-Path $PSScriptRoot 'lib/local-runtime.ps1')
. (Join-Path $PSScriptRoot 'lib/secret-sync.ps1')
. (Join-Path $PSScriptRoot 'lib/mounted-generations.ps1')

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path

function Get-SecretTarget([string] $Name) {
    $settings = $secretSchema.doppler.targets[$Name]
    if ($Name -eq 'dev') {
        $localEnvironmentDir = Get-LocalSecretDirectory -ResolveAmbiguous:($Action -in 'sync', 'migrate', 'token')
        if ($localEnvironmentDir -eq $localPodmanDir -and $Action -eq 'sync') {
            New-PrivateDirectory $localPodmanDir -AllowExisting
            Assert-PrivateDirectory $localPodmanDir
        }
        . (Join-Path $PSScriptRoot 'lib/local-credentials.ps1')
        Move-LegacyLocalSecrets
        return [pscustomobject] @{
            Name = 'DEV'; Environment = 'dev'; Config = $settings.config; Authentication = $settings.authentication
            File = $localSecretsFile; Scope = $repositoryRoot; WriteScope = $repositoryRoot
        }
    }
    if ($Name -eq 'monitoring') {
        # It reads with the token of the DEMO it watches: one config, one token.
        return [pscustomobject] @{
            Name = 'Monitoring'; Environment = $Name; Config = $settings.config; Authentication = $settings.authentication
            File = Join-Path (Resolve-MonitoringStateBase) $settings.instance 'secrets.json'
            Scope = Join-Path (Resolve-DemoStateBase) $secretSchema.doppler.targets.demo.instance; WriteScope = $repositoryRoot
        }
    }
    $directory = Join-Path (Resolve-DemoStateBase) $settings.instance
    [pscustomobject] @{
        Name = "DEMO $($settings.instance)"; Environment = 'demo'; Config = $settings.config; Authentication = $settings.authentication
        File = Join-Path $directory 'secrets.tfvars.json'; Scope = $directory; WriteScope = $repositoryRoot
    }
}

function Get-SelectedTargets {
    if ($Environment) { return @(Get-SecretTarget $Environment) }
    if ($Action -in 'sync', 'migrate', 'token') { throw "$Action changes one environment: pass -Environment dev, demo or monitoring." }
    @('dev', 'demo', 'monitoring' | ForEach-Object { Get-SecretTarget $_ })
}

$script:problems = 0
function Write-Check([string] $Level, [string] $Text) {
    if ($Level -eq 'fail') { $script:problems++ }
    Write-Host ("  [{0}] {1}" -f $Level, $Text)
}

# The secrets file: present, owner-only, outside Git, valid for the schema.
function Test-SecretFile($Target) {
    if (-not (Test-Path -LiteralPath $Target.File)) { Write-Check 'warn' "$($Target.File) does not exist"; return }
    $private = if ($IsWindows) { Test-PrivateFile $Target.File } else { ([IO.File]::GetUnixFileMode($Target.File) -band 0x3F) -eq 0 }
    Write-Check $(if ($private) { 'ok' } else { 'fail' }) "$($Target.File) is $(if (-not $private) { 'not ' })owner-only"
    if ($Target.File.StartsWith($repositoryRoot, [StringComparison]::OrdinalIgnoreCase)) {
        $null = & git -C $repositoryRoot check-ignore -q -- $Target.File
        Write-Check $(if ($LASTEXITCODE -eq 0) { 'ok' } else { 'fail' }) "the file is $(if ($LASTEXITCODE) { 'not ' })Git-ignored"
    }
    $problems = @(Get-SecretProblems (Read-SecretFile $Target.File) $Target.Environment)
    if ($problems.Count) { Write-Check 'fail' "invalid settings: $($problems -join '; ')" }
    else { Write-Check 'ok' "$(@(Get-SecretDefinitions $Target.Environment).Count) managed settings match the schema" }
    $stale = Get-SecretSyncWarning $Target.File
    if ($stale) { Write-Check 'warn' $stale }
    elseif (Test-Path -LiteralPath (Get-SecretSyncRecordPath $Target.File)) {
        $record = Read-SecretFile (Get-SecretSyncRecordPath $Target.File)
        Write-Check 'ok' "last compared with Doppler config '$($record.config)' at $($record.checked_at)"
    } else { Write-Check 'warn' 'never synced from Doppler' }
}

function Invoke-Doctor {
    $command = @(Get-DopplerCommand)
    $version = Invoke-Doppler @('--version')
    Write-Host "Doppler CLI $($version.Output.Trim()) ($($command[0]))"
    $configFile = Join-Path $HOME '.doppler/.doppler.yaml'
    if (Test-Path -LiteralPath $configFile) {
        $plain = (Get-Content -LiteralPath $configFile -Raw) -match 'dp\.[a-z]{2}\.[A-Za-z0-9]{20,}'
        Write-Check $(if ($plain) { 'fail' } else { 'ok' }) "the CLI configuration $(if ($plain) { 'holds a plaintext token: run doppler configure and move it to the credential storage' } else { 'holds token references only (system credential storage)' })"
    }
    foreach ($target in Get-SelectedTargets) {
        Write-Host "$($target.Name) (config $($target.Config)):"
        $identity = Get-DopplerIdentity $target.Scope
        if ($identity.Failure) { Write-Check 'fail' "no working Doppler token for $($target.Scope): $($identity.Failure)" }
        elseif ($target.Authentication -eq 'service_token') {
            if (Test-ServiceTokenIdentity $identity) { Write-Check 'ok' "service token of $($identity.Workplace) for $($target.Scope)" }
            else { Write-Check 'warn' "no service token for $($target.Scope) yet (found '$($identity.Type)'): not activated; see task secrets:token" }
        } elseif ($identity.Type -eq 'cli') { Write-Check 'ok' "personal login of $($identity.Workplace)" }
        else { Write-Check 'fail' "expected the personal login for $($target.Scope), found '$($identity.Type)'" }
        Test-SecretFile $target
    }
}

function Invoke-Status {
    foreach ($target in Get-SelectedTargets) {
        Write-Host "$($target.Name) (config $($target.Config)):"
        Test-SecretFile $target
        if (-not (Test-Path -LiteralPath $target.File)) { continue }
        try {
            $downloaded = Read-DopplerConfig $target -Write:($target.Authentication -eq 'service_token' -and
                -not (Test-ServiceTokenIdentity (Get-DopplerIdentity $target.Scope)))
        } catch { Write-Check 'warn' "Doppler not compared: $($_.Exception.Message -replace ' Nothing was written\.$', '')"; continue }
        $remote = ConvertFrom-DopplerSecrets $downloaded $target.Environment
        $local = Read-SecretFile $target.File
        $missing = @(Get-SecretDefinitions $target.Environment | Where-Object { (Get-SecretValue $local $_.key) -and -not $downloaded.Contains($_.name) } | ForEach-Object { $_.name })
        $changed = @(Get-ChangedSecretNames $local $remote $target.Environment | Where-Object { $_ -notin $missing })
        if ($missing.Count) { Write-Check 'warn' "not in Doppler yet: $($missing -join ', ') (task secrets:migrate)" }
        if ($changed.Count) { Write-Check 'warn' "differs from Doppler: $($changed -join ', ')" }
        if (-not $missing.Count -and -not $changed.Count) { Write-Check 'ok' 'matches Doppler' }
    }
}

function Invoke-Validate {
    $names = @($secretSchema.secrets | ForEach-Object { $_.name })
    $keys = @($secretSchema.secrets | ForEach-Object { $_.key })
    if (@($names | Select-Object -Unique).Count -ne $names.Count -or @($keys | Select-Object -Unique).Count -ne $keys.Count) {
        Write-Check 'fail' 'infra/config/secrets.json repeats a name or key'
    }
    foreach ($definition in $secretSchema.secrets) {
        try { $null = [regex]::new($definition.pattern) } catch { Write-Check 'fail' "$($definition.name) has an invalid pattern" }
    }
    Write-Check 'ok' "schema: $($names.Count) settings for project $dopplerProject"
    foreach ($target in Get-SelectedTargets) {
        Write-Host "$($target.Name):"
        Test-SecretFile $target
    }
}

# monitoring:up writes the same file, so the monitoring target is written under its lock.
# DEMO is synced before its first demo:init, which is what creates its state directory otherwise.
function Invoke-Sync($Target) {
    if ($Target.Environment -eq 'demo') { Initialize-SecretDirectory $Target }
    if ($Target.Environment -ne 'monitoring') { Sync-SecretTarget $Target -AcceptChanges:$AcceptChanges; return }
    $directory = Split-Path -Parent $Target.File
    Assert-GitIgnoredPath $repositoryRoot $directory 'The monitoring state directory {0} must be outside the repository or Git-ignored.'
    New-PrivateDirectory $directory -AllowExisting
    Assert-PrivateDirectory $directory
    Invoke-Exclusively $directory { Sync-SecretTarget $Target -AcceptChanges:$AcceptChanges }
}

switch ($Action) {
    'doctor' { Invoke-Doctor }
    'status' { Invoke-Status }
    'validate' { Invoke-Validate }
    'sync' { foreach ($target in Get-SelectedTargets) { Invoke-Sync $target } }
    'migrate' { foreach ($target in Get-SelectedTargets) { Publish-SecretTarget $target -Confirm:$Confirm } }
    'token' { foreach ($target in Get-SelectedTargets) { Install-SecretToken $target -Confirm:$Confirm } }
}
if ($script:problems) { Write-Host "$($script:problems) problem(s) found."; exit 1 }
