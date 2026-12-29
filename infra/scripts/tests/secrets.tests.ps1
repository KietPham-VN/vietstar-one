#Requires -Version 7.4
# Tests the Doppler secrets tooling (lib/secret-sync.ps1) against a fake CLI
# (fake-doppler.ps1) in a scratch directory: DEV and DEMO isolation, missing,
# invalid and wrong-config answers, network failure and revoked tokens leave
# the secrets file untouched, changed values need -AcceptChanges and keep the
# last known-good file, migration never overwrites Doppler and survives a
# partial failure, the service token goes through standard input only, and no
# value or token appears in output or on a command line; the first DEMO sync
# creates the instance's state directory owner-only, before demo:init, and a
# repeated one changes nothing (issue #139). Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/private-files.ps1')
. (Join-Path $PSScriptRoot '../lib/secret-schema.ps1')
. (Join-Path $PSScriptRoot '../lib/secret-sync.ps1')
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-secrets-tests-$([Guid]::NewGuid().ToString('N'))"
. (Join-Path $PSScriptRoot 'test-harness.ps1')

function Assert-True([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }

function New-Secrets([string] $Seed) {
    $hex = { param($n) -join ((1..64) | ForEach-Object { '0123456789abcdef'[($n + $_ * 7) % 16] }) }
    [ordered] @{
        POSTGRES_PASSWORD = "pw-$Seed-" + (& $hex 1)
        GARAGE_RPC_SECRET = & $hex ($Seed.Length + 2)
        GARAGE_ADMIN_TOKEN = & $hex ($Seed.Length + 3)
        GARAGE_ACCESS_KEY_ID = 'GK' + (& $hex ($Seed.Length + 4)).Substring(0, 32)
        GARAGE_SECRET_ACCESS_KEY = & $hex ($Seed.Length + 5)
    }
}

# DEMO also manages the Keycloak and BFF credentials.
function New-DemoSecrets([string] $Seed) {
    $hex = { param($n) -join ((1..64) | ForEach-Object { '0123456789abcdef'[($n + $_ * 5) % 16] }) }
    $values = New-Secrets $Seed
    $values.KEYCLOAK_DB_PASSWORD = & $hex 6
    $values.OIDC_CLIENT_SECRET = & $hex 7
    $values.KEYCLOAK_PROVISIONER_SECRET = & $hex 8
    $values.DATA_PROTECTION_KEY = [Convert]::ToBase64String([byte[]] (1..32))
    $values
}

# A fresh world: dev and stg hold different values, the personal login works
# everywhere, and the DEMO scope has its stg service token.
function New-World([hashtable] $Changes = @{}) {
    $world = [ordered] @{
        configs = [ordered] @{ dev = New-Secrets 'dev'; stg = New-DemoSecrets 'stage'; prd = [ordered] @{} }
        scopes = [ordered] @{ $demoScope = @{ type = 'service_token'; config = 'stg' } }
        login = 'cli'; network = $false; wrong_config = $null; fail_set = $null; created_tokens = 0; token_config = $null; calls = @()
    }
    foreach ($key in $Changes.Keys) { $world[$key] = $Changes[$key] }
    $world | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $worldFile -Encoding utf8NoBOM
}

function Get-World { Get-Content -LiteralPath $worldFile -Raw | ConvertFrom-Json -AsHashtable -DateKind String }

function Reset-Files { Get-ChildItem -LiteralPath $devDir, $demoScope -File | Remove-Item -Force }

# Runs a block and returns everything it printed, including the error.
function Invoke-Captured([scriptblock] $Body) {
    $text = try { & $Body *>&1 | Out-String } catch { "ERROR: $($_.Exception.Message)" }
    $text
}

# No value of any config and no token appears in the text or in any argument.
function Assert-NoSecretLeak([string] $Text) {
    $world = Get-World
    $values = @($world.configs.Values | ForEach-Object { $_.Values }) + @('dp.st.' + ('t' * 40))
    $arguments = (@($world.calls | ForEach-Object { $_ -join ' ' }) -join "`n")
    foreach ($value in $values) {
        Assert-True (-not $Text.Contains($value)) 'a value appeared in the output'
        Assert-True (-not $arguments.Contains($value)) 'a value appeared on a command line'
    }
}

function Assert-Unchanged([string] $File, [string] $Before) {
    Assert-True ((Get-Content -LiteralPath $File -Raw) -ceq $Before) "$File was changed"
    Assert-True (-not (Test-Path -LiteralPath "$File.last-known-good")) 'a last known-good file appeared'
}

try {
    $devDir = Join-Path $scratch 'dev'
    $demoScope = Join-Path $scratch 'demo/default'
    $monitoringDir = Join-Path $scratch 'monitoring'
    $null = New-Item -ItemType Directory -Path $devDir, $demoScope, $monitoringDir
    $worldFile = Join-Path $scratch 'world.json'
    $script:dopplerCommand = @((Get-Process -Id $PID).Path, '-NoProfile', '-File', (Join-Path $PSScriptRoot 'fake-doppler.ps1'), $worldFile)
    $dev = [pscustomobject] @{ Name = 'DEV'; Environment = 'dev'; Config = 'dev'; Authentication = 'login'
        File = Join-Path $devDir 'secrets.json'; Scope = $devDir; WriteScope = $devDir }
    $demo = [pscustomobject] @{ Name = 'DEMO default'; Environment = 'demo'; Config = 'stg'; Authentication = 'service_token'
        File = Join-Path $demoScope 'secrets.tfvars.json'; Scope = $demoScope; WriteScope = $devDir }
    $monitoring = [pscustomobject] @{ Name = 'Monitoring'; Environment = 'monitoring'; Config = 'stg'; Authentication = 'service_token'
        File = Join-Path $monitoringDir 'secrets.json'; Scope = $demoScope; WriteScope = $devDir }

    Test-Case 'sync writes each environment from its own config into an owner-only file' {
        New-World; Reset-Files
        $text = (Invoke-Captured { Sync-SecretTarget $dev }) + (Invoke-Captured { Sync-SecretTarget $demo })
        $world = Get-World
        $devFile = Read-SecretFile $dev.File
        $demoFile = Read-SecretFile $demo.File
        Assert-True ($devFile.postgres_password -ceq $world.configs.dev.POSTGRES_PASSWORD) 'DEV did not get the dev config'
        Assert-True ($demoFile.postgres_password -ceq $world.configs.stg.POSTGRES_PASSWORD) 'DEMO did not get the stg config'
        Assert-True ($devFile.garage_access_key -cne $demoFile.garage_access_key) 'DEV and DEMO share a value'
        if ($IsWindows) { Assert-True ((Test-PrivateFile $dev.File) -and (Test-PrivateFile $demo.File)) 'a secrets file is not owner-only' }
        else { Assert-True (([IO.File]::GetUnixFileMode($dev.File) -band 0x3F) -eq 0) 'a secrets file is readable by others' }
        $record = Read-SecretFile (Get-SecretSyncRecordPath $demo.File)
        Assert-True ($record.config -eq 'stg' -and $record.written_at) 'no sync record'
        Assert-True (-not (Get-Content -LiteralPath (Get-SecretSyncRecordPath $demo.File) -Raw).Contains($world.configs.stg.POSTGRES_PASSWORD)) 'the record holds a value'
        Assert-True (-not @(Get-ChildItem -LiteralPath $devDir, $demoScope -Filter '*.tmp' -Force).Count) 'temporary files left behind'
        Assert-NoSecretLeak $text
    }

    Test-Case 'a second sync is a no-op that leaves the file untouched' {
        $before = Get-Content -LiteralPath $dev.File -Raw
        $written = (Get-Item -LiteralPath $dev.File).LastWriteTimeUtc
        $text = Invoke-Captured { Sync-SecretTarget $dev }
        Assert-True ($text -match 'nothing to write') $text
        Assert-True ((Get-Item -LiteralPath $dev.File).LastWriteTimeUtc -eq $written) 'the file was rewritten'
        Assert-Unchanged $dev.File $before
    }

    Test-Case 'a missing, invalid or wrong-config answer writes nothing' {
        $before = Get-Content -LiteralPath $dev.File -Raw
        $world = Get-World
        $missing = $world.configs; $missing.dev.Remove('GARAGE_ADMIN_TOKEN')
        New-World @{ configs = $missing }
        $text = Invoke-Captured { Sync-SecretTarget $dev }
        Assert-True ($text -match 'garage_admin_token is missing' -and $text -match 'nothing was written') $text
        Assert-Unchanged $dev.File $before
        $invalid = (Get-World).configs; $invalid.dev.GARAGE_ADMIN_TOKEN = 'not-hex'
        New-World @{ configs = $invalid }
        $text = Invoke-Captured { Sync-SecretTarget $dev }
        Assert-True ($text -match 'garage_admin_token must be') $text
        Assert-True (-not $text.Contains('not-hex')) 'the invalid value was shown'
        Assert-Unchanged $dev.File $before
        New-World @{ wrong_config = 'stg' }
        $text = Invoke-Captured { Sync-SecretTarget $dev }
        Assert-True ($text -match "instead of 'vietstar-one/dev'") $text
        Assert-Unchanged $dev.File $before
    }

    Test-Case 'network failure and a revoked token keep the current file' {
        $before = Get-Content -LiteralPath $demo.File -Raw
        New-World @{ network = $true }
        $text = Invoke-Captured { Sync-SecretTarget $demo }
        Assert-True ($text -match 'no working token \(Unable to reach api') $text
        Assert-Unchanged $demo.File $before
        New-World @{ scopes = @{ $demoScope = @{ type = 'service_token'; config = 'stg'; revoked = $true } } }
        $text = Invoke-Captured { Sync-SecretTarget $demo }
        Assert-True ($text -match 'no working token \(Invalid Auth token\)' -and $text -match 'Nothing was written') $text
        Assert-Unchanged $demo.File $before
        Assert-NoSecretLeak $text
    }

    Test-Case 'DEMO refuses to read with the personal login' {
        New-World @{ scopes = @{} }
        $before = Get-Content -LiteralPath $demo.File -Raw
        $text = Invoke-Captured { Sync-SecretTarget $demo }
        Assert-True ($text -match "a token of type 'cli'" -and $text -match 'secrets:token') $text
        Assert-Unchanged $demo.File $before
        Assert-True (-not @((Get-World).calls | Where-Object { $_[0] -eq 'secrets' }).Count) 'secrets were downloaded with the personal login'
    }

    Test-Case 'a changed value needs -AcceptChanges and keeps the last known-good file' {
        $before = Get-Content -LiteralPath $dev.File -Raw
        $changed = (Get-World).configs; $changed.dev.GARAGE_SECRET_ACCESS_KEY = 'f' * 64
        New-World @{ configs = $changed }
        $text = Invoke-Captured { Sync-SecretTarget $dev }
        Assert-True ($text -match 'differs from .* for GARAGE_SECRET_ACCESS_KEY\.' -and $text -match '-AcceptChanges') $text
        Assert-Unchanged $dev.File $before
        $text = Invoke-Captured { Sync-SecretTarget $dev -AcceptChanges }
        Assert-True ((Read-SecretFile $dev.File).garage_secret_key -ceq ('f' * 64)) 'the accepted value was not written'
        Assert-True ((Get-Content -LiteralPath "$($dev.File).last-known-good" -Raw) -ceq $before) 'the last known-good file is not the previous file'
        if ($IsWindows) { Assert-True (Test-PrivateFile "$($dev.File).last-known-good") 'the last known-good file is not owner-only' }
        Assert-NoSecretLeak $text
    }

    Test-Case 'a newly managed name is added without -AcceptChanges; existing values stay' {
        New-World
        $null = Invoke-Captured { Sync-SecretTarget $demo -AcceptChanges }
        $file = Read-SecretFile $demo.File
        $file.Remove('data_protection_key')
        Write-SecretFileAtomically $demo.File $file
        $text = Invoke-Captured { Sync-SecretTarget $demo }
        Assert-True ($text -match 'wrote DATA_PROTECTION_KEY') $text
        Assert-True ((Read-SecretFile $demo.File).data_protection_key -ceq (Get-World).configs.stg.DATA_PROTECTION_KEY) 'the added value was not written'
        Assert-NoSecretLeak $text
    }

    Test-Case 'monitoring reads its own names from the DEMO config, prepared ones without a value included' {
        New-World
        $world = Get-World
        foreach ($name in 'MONITORING_GRAFANA_PASSWORD', 'MONITORING_TELEGRAM_BOT_TOKEN', 'MONITORING_EMAIL_FROM') { $world.configs.stg[$name] = '' }
        New-World @{ configs = $world.configs }
        $text = Invoke-Captured { Sync-SecretTarget $monitoring }
        Assert-True ($text -match 'grafanaPassword is missing' -and -not (Test-Path -LiteralPath $monitoring.File)) $text
        $world.configs.stg.MONITORING_GRAFANA_PASSWORD = 'synthetic-grafana-password'
        # Leak checks compare every value, and an empty one is in every text.
        $world.configs.stg.Remove('MONITORING_EMAIL_FROM')
        $world.configs.stg.MONITORING_TELEGRAM_BOT_TOKEN = '1:' + ('s' * 35)
        New-World @{ configs = $world.configs }
        Write-SecretFileAtomically $monitoring.File ([ordered] @{ generationKey = 'kept' })
        $text += Invoke-Captured { Sync-SecretTarget $monitoring }
        $file = Read-SecretFile $monitoring.File
        Assert-True ($file.grafanaPassword -ceq 'synthetic-grafana-password' -and $file.telegramToken -ceq ('1:' + ('s' * 35))) 'the values were not written'
        Assert-True ($file.generationKey -ceq 'kept') 'a setting of monitoring.ps1 was lost'
        Assert-True (-not $file.Contains('postgres_password')) 'a DEMO credential reached the monitoring file'
        $text += Invoke-Captured { Sync-SecretTarget $demo -AcceptChanges }
        Assert-True (-not (Read-SecretFile $demo.File).Contains('grafanaPassword')) 'a monitoring credential reached the DEMO file'
        Assert-True ($text -notmatch 'does not manage') $text
        Assert-NoSecretLeak $text
    }

    Test-Case 'migrate fills a name that was prepared without a value' {
        $world = Get-World
        $world.configs.stg.MONITORING_GRAFANA_PASSWORD = ''
        New-World @{ configs = $world.configs }
        $text = Invoke-Captured { Publish-SecretTarget $monitoring -Confirm }
        Assert-True ((Get-World).configs.stg.MONITORING_GRAFANA_PASSWORD -ceq 'synthetic-grafana-password') $text
        Assert-NoSecretLeak $text
    }

    Test-Case 'migrate shows a plan, uploads only with -Confirm and verifies the result' {
        $local = Read-SecretFile $dev.File
        New-World @{ configs = [ordered] @{ dev = [ordered] @{}; stg = [ordered] @{} } }
        $text = Invoke-Captured { Publish-SecretTarget $dev }
        Assert-True ($text -match 'would upload POSTGRES_PASSWORD' -and $text -match '-Confirm') $text
        Assert-True (-not (Get-World).configs.dev.Count) 'uploaded without -Confirm'
        $text += Invoke-Captured { Publish-SecretTarget $dev -Confirm }
        $world = Get-World
        Assert-True ($world.configs.dev.POSTGRES_PASSWORD -ceq $local.postgres_password) 'the value was not uploaded exactly'
        Assert-True (-not $world.configs.stg.Count) 'a DEV value reached stg'
        Assert-True ($text -match 'verified') $text
        $text += Invoke-Captured { Publish-SecretTarget $dev -Confirm }
        Assert-True ($text -match 'nothing to upload') 'a repeated migration uploaded again'
        Assert-NoSecretLeak $text
    }

    Test-Case 'migrate never overwrites a different value and resumes after a partial failure' {
        $local = Read-SecretFile $dev.File
        New-World @{ configs = [ordered] @{ dev = [ordered] @{ GARAGE_RPC_SECRET = 'e' * 64 }; stg = [ordered] @{} } }
        $text = Invoke-Captured { Publish-SecretTarget $dev -Confirm }
        Assert-True ($text -match 'already holds different values for GARAGE_RPC_SECRET' -and $text -match 'Nothing was uploaded') $text
        Assert-True ((Get-World).configs.dev.Count -eq 1 -and (Get-World).configs.dev.GARAGE_RPC_SECRET -ceq ('e' * 64)) 'Doppler was changed'
        New-World @{ configs = [ordered] @{ dev = [ordered] @{}; stg = [ordered] @{} }; fail_set = 'GARAGE_ACCESS_KEY_ID' }
        $text = Invoke-Captured { Publish-SecretTarget $dev -Confirm }
        Assert-True ($text -match 'Uploading GARAGE_ACCESS_KEY_ID .* failed' -and $text -match 'Uploaded before it: POSTGRES_PASSWORD, GARAGE_RPC_SECRET, GARAGE_ADMIN_TOKEN') $text
        $world = Get-World; $world.fail_set = $null
        $world | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $worldFile -Encoding utf8NoBOM
        $text += Invoke-Captured { Publish-SecretTarget $dev -Confirm }
        Assert-True ((Get-World).configs.dev.GARAGE_SECRET_ACCESS_KEY -ceq $local.garage_secret_key) 'the rerun did not finish the migration'
        Assert-NoSecretLeak $text
    }

    Test-Case 'the service token is created read-only and stored through standard input' {
        New-World @{ scopes = @{} }
        $text = Invoke-Captured { Install-SecretToken $demo }
        Assert-True ($text -match 'would create the read-only service token' -and (Get-World).created_tokens -eq 0) $text
        $text += Invoke-Captured { Install-SecretToken $demo -Confirm }
        $world = Get-World
        Assert-True ($world.created_tokens -eq 1 -and $world.token_config -eq 'stg') 'no stg token was created'
        $create = @($world.calls | Where-Object { $_[0] -eq 'configs' })[0]
        Assert-True ($create[[Array]::IndexOf($create, '--access') + 1] -eq 'read') 'the token is not read-only'
        Assert-True ($world.scopes[$demoScope].type -eq 'service_token') 'the token was not stored for the DEMO scope'
        $text += Invoke-Captured { Install-SecretToken $demo -Confirm }
        Assert-True ((Get-World).created_tokens -eq 1 -and $text -match 'already has a service token') 'a second token was created'
        $text += Invoke-Captured { Install-SecretToken $dev -Confirm }
        Assert-True ($text -match 'gets no service token') 'DEV got a service token'
        Assert-NoSecretLeak $text
    }

    Test-Case 'the CLI never reads DOPPLER_* variables from the environment' {
        Assert-True (@((Get-World).calls | Where-Object { $_.Count -and '--no-read-env' -notin $_ }).Count -eq 0) 'a call may read DOPPLER_TOKEN'
    }

    Test-Case 'a sync record older than a month raises a warning' {
        $record = Get-SecretSyncRecordPath $dev.File
        $old = [ordered] @{ project = 'vietstar-one'; config = 'dev'; written_at = $null; checked_at = [DateTime]::UtcNow.AddDays(-45).ToString('o') }
        Set-Content -LiteralPath $record -Value ($old | ConvertTo-Json) -Encoding utf8NoBOM
        Assert-True ((Get-SecretSyncWarning $dev.File) -match '45 days ago') 'no staleness warning'
        $old.checked_at = [DateTime]::UtcNow.AddDays(-2).ToString('o')
        Set-Content -LiteralPath $record -Value ($old | ConvertTo-Json) -Encoding utf8NoBOM
        Assert-True (-not (Get-SecretSyncWarning $dev.File)) 'a fresh record warned'
        Assert-True (-not (Get-SecretSyncWarning (Join-Path $scratch 'none/secrets.json'))) 'a file never synced warned'
    }

    # --- The first DEMO sync comes before demo:init (vietstar-docs:demo-runbook, First deployment; issue #139) ---

    $freshBase = Join-Path $scratch 'fresh state/demo'
    $freshScope = Join-Path $freshBase 'default'
    $fresh = [pscustomobject] @{ Name = 'DEMO default'; Environment = 'demo'; Config = 'stg'; Authentication = 'service_token'
        File = Join-Path $freshScope 'secrets.tfvars.json'; Scope = $freshScope; WriteScope = $devDir }
    function Get-Snapshot([string[]] $Paths) {
        @(foreach ($path in $Paths) {
                $item = Get-Item -LiteralPath $path -Force
                $content = if ($item.PSIsContainer) { 'directory' } else { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($path))) }
                $mode = if ($IsWindows) { [IO.FileSystemAclExtensions]::GetAccessControl($item).GetSecurityDescriptorSddlForm('Access') } else { [IO.File]::GetUnixFileMode($path) }
                "$path|$content|$mode|$(if (-not $item.PSIsContainer) { $item.LastWriteTimeUtc.Ticks })"
            }) -join "`n"
    }
    function Assert-OwnerOnly([string] $Directory) {
        if ($IsWindows) { Assert-PrivateDirectory $Directory }
        else { Assert-True ([IO.File]::GetUnixFileMode($Directory) -eq [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute') "$Directory is not mode 0700" }
    }

    Test-Case 'the first DEMO sync creates the missing state directory owner-only and writes the file' {
        New-World @{ scopes = [ordered] @{ $freshScope = @{ type = 'service_token'; config = 'stg' } } }
        Assert-True (-not (Test-Path -LiteralPath (Split-Path -Parent $freshBase))) 'the scratch state already exists'
        $text = Invoke-Captured { Initialize-SecretDirectory $fresh; Sync-SecretTarget $fresh }
        Assert-True ($text -match 'wrote POSTGRES_PASSWORD') $text
        Assert-OwnerOnly $freshBase
        Assert-OwnerOnly $freshScope
        Assert-True ((Read-SecretFile $fresh.File).postgres_password -ceq (Get-World).configs.stg.POSTGRES_PASSWORD) 'the stg config was not written'
        if ($IsWindows) { Assert-True (Test-PrivateFile $fresh.File) 'the secrets file is not owner-only' }
        else { Assert-True ([IO.File]::GetUnixFileMode($fresh.File) -eq [IO.UnixFileMode] 'UserRead, UserWrite') 'the secrets file is not mode 0600' }
        # Nothing an instance is recognized by: init still chooses the runtime and writes the settings.
        $unexpected = @(Get-ChildItem -LiteralPath $freshScope -Force | Where-Object { $_.FullName -cnotin $fresh.File, (Get-SecretSyncRecordPath $fresh.File) })
        Assert-True (-not $unexpected.Count) "unexpected files in the new directory: $(@($unexpected | ForEach-Object Name) -join ' ')"
        Assert-NoSecretLeak $text
    }

    Test-Case 'a repeated DEMO sync leaves the directory, the credentials and their permissions as they are' {
        $paths = $freshBase, $freshScope, $fresh.File
        $before = Get-Snapshot $paths
        foreach ($round in 1..2) {
            $text = Invoke-Captured { Initialize-SecretDirectory $fresh; Sync-SecretTarget $fresh }
            Assert-True ($text -match 'nothing to write') $text
        }
        Assert-True ((Get-Snapshot $paths) -ceq $before) 'a repeated sync changed the directory or the file'
        Assert-True (-not (Test-Path -LiteralPath "$($fresh.File).last-known-good")) 'a last known-good file appeared'
    }

    Test-Case 'a sync into an initialized directory keeps every other file and never rewrites valid credentials' {
        $others = [ordered] @{ 'runtime.json' = '{"runtime":"podman"}'; 'settings.tfvars.json' = '{"http_port":18090}'; 'terraform.tfstate' = '{"resources":[]}' }
        foreach ($name in $others.Keys) { New-PrivateFile (Join-Path $freshScope $name) $others[$name] }
        $paths = @($freshScope, $fresh.File) + @($others.Keys | ForEach-Object { Join-Path $freshScope $_ })
        $before = Get-Snapshot $paths
        $null = Invoke-Captured { Initialize-SecretDirectory $fresh; Sync-SecretTarget $fresh }
        Assert-True ((Get-Snapshot $paths) -ceq $before) 'the sync changed an existing file'
        # A value that differs is a rotation: refused without -AcceptChanges, here as everywhere.
        $changed = (Get-World).configs; $changed.stg.OIDC_CLIENT_SECRET = 'a' * 64
        New-World @{ configs = $changed; scopes = [ordered] @{ $freshScope = @{ type = 'service_token'; config = 'stg' } } }
        $text = Invoke-Captured { Initialize-SecretDirectory $fresh; Sync-SecretTarget $fresh }
        Assert-True ($text -match 'differs from .* for OIDC_CLIENT_SECRET\.' -and $text -match 'Nothing was written') $text
        Assert-True ((Get-Snapshot $paths) -ceq $before) 'a refused rotation changed a file'
        Assert-NoSecretLeak $text
        foreach ($name in $others.Keys) { Remove-Item -LiteralPath (Join-Path $freshScope $name) }
    }

    Test-Case 'a state directory that is a file, or open to group or others, is refused before Doppler is asked' {
        New-World @{ scopes = [ordered] @{ $freshScope = @{ type = 'service_token'; config = 'stg' } } }
        $occupied = Join-Path $scratch 'occupied/demo'
        $null = New-Item -ItemType Directory -Path $occupied
        Set-Content -LiteralPath (Join-Path $occupied 'default') -Value 'not a directory'
        $target = [pscustomobject] @{ Name = 'DEMO default'; File = Join-Path $occupied 'default/secrets.tfvars.json' }
        $text = Invoke-Captured { Initialize-SecretDirectory $target }
        Assert-True ($text -match 'is not a directory') $text
        if (-not $IsWindows) {
            $before = Get-Snapshot @($fresh.File)
            foreach ($mode in 'UserRead, UserWrite, UserExecute, GroupRead, GroupExecute', 'UserRead, UserWrite, UserExecute, OtherExecute') {
                [IO.File]::SetUnixFileMode($freshScope, [IO.UnixFileMode] $mode)
                try {
                    $text = Invoke-Captured { Initialize-SecretDirectory $fresh; Sync-SecretTarget $fresh }
                    Assert-True ($text -match 'open to its group or to other users' -and $text -match 'chmod 700' -and $text -match 'Nothing was written') $text
                    # Refused, not repaired: the operator decides what the directory was shared for.
                    Assert-True ([IO.File]::GetUnixFileMode($freshScope) -eq [IO.UnixFileMode] $mode) 'the mode was changed'
                } finally { [IO.File]::SetUnixFileMode($freshScope, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute') }
            }
            Assert-True ((Get-Snapshot @($fresh.File)) -ceq $before) 'the secrets file changed'
        }
        Assert-True (-not @((Get-World).calls).Count) 'Doppler was asked'
    }

    Test-Case 'a state directory that cannot be created fails with its path and writes nothing' {
        # Mode bits do not stop root, and Windows denies through the ACL, which the helper's own tests cover.
        if ($IsWindows -or [Environment]::UserName -eq 'root') { return }
        New-World
        $locked = Join-Path $scratch 'locked'
        $null = New-Item -ItemType Directory -Path $locked
        [IO.File]::SetUnixFileMode($locked, [IO.UnixFileMode] 'UserRead, UserExecute')
        try {
            foreach ($file in (Join-Path $locked 'default/secrets.tfvars.json'), (Join-Path $locked 'demo/default/secrets.tfvars.json')) {
                $target = [pscustomobject] @{ Name = 'DEMO default'; File = $file }
                $text = Invoke-Captured { Initialize-SecretDirectory $target }
                Assert-True ($text -match 'Could not create the owner-only directory' -and $text.Contains((Split-Path -Parent $file)) -and $text -match 'denied' -and $text -match 'Nothing was written') $text
            }
            Assert-True (-not @(Get-ChildItem -LiteralPath $locked -Force).Count) 'something was created'
        } finally { [IO.File]::SetUnixFileMode($locked, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute') }
        Assert-True (-not @((Get-World).calls).Count) 'Doppler was asked'
    }

    # The operator's entry point, as the Taskfile runs it, with the fake CLI as the doppler on PATH.
    Test-Case 'task secrets:sync for DEMO works on a host without a state directory, and again' {
        if (-not $IsLinux) { return }
        $bin = Join-Path $scratch 'bin'
        $null = New-Item -ItemType Directory -Path $bin
        $shim = Join-Path $bin 'doppler'
        Set-Content -LiteralPath $shim -Value "#!/bin/sh`nexec '$((Get-Process -Id $PID).Path)' -NoProfile -File '$(Join-Path $PSScriptRoot 'fake-doppler.ps1')' '$worldFile' `"`$@`"`n" -NoNewline
        [IO.File]::SetUnixFileMode($shim, [IO.UnixFileMode] 'UserRead, UserWrite, UserExecute')
        $stateBase = Join-Path $scratch 'entry/demo'
        $scope = Join-Path $stateBase 'default'
        New-World @{ scopes = [ordered] @{ $scope = @{ type = 'service_token'; config = 'stg' } } }
        $savedPath, $savedState = $env:PATH, $env:VIETSTAR_DEMO_STATE_DIR
        $run = {
            $output = & (Get-Process -Id $PID).Path -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot '../secrets.ps1') sync -Environment demo @args 2>&1 | Out-String
            [pscustomobject] @{ Exit = $LASTEXITCODE; Output = $output }
        }
        try {
            $env:PATH = "$bin$([IO.Path]::PathSeparator)$savedPath"; $env:VIETSTAR_DEMO_STATE_DIR = $stateBase
            $first = & $run
            Assert-True ($first.Exit -eq 0 -and $first.Output -match 'wrote POSTGRES_PASSWORD') "exit $($first.Exit): $($first.Output)"
            Assert-OwnerOnly $stateBase
            Assert-OwnerOnly $scope
            $file = Join-Path $scope 'secrets.tfvars.json'
            $before = Get-Snapshot @($stateBase, $scope, $file)
            $second = & $run
            Assert-True ($second.Exit -eq 0 -and $second.Output -match 'nothing to write') "exit $($second.Exit): $($second.Output)"
            Assert-True ((Get-Snapshot @($stateBase, $scope, $file)) -ceq $before) 'the second sync changed something'
            $changed = (Get-World).configs; $changed.stg.POSTGRES_PASSWORD = 'pw-rotated-' + ('0' * 53)
            New-World @{ configs = $changed; scopes = [ordered] @{ $scope = @{ type = 'service_token'; config = 'stg' } } }
            $third = & $run
            Assert-True ($third.Exit -ne 0 -and $third.Output -match '-AcceptChanges') "exit $($third.Exit): $($third.Output)"
            Assert-True ((Get-Snapshot @($stateBase, $scope, $file)) -ceq $before) 'a refused rotation changed something'
            Assert-NoSecretLeak ($first.Output + $second.Output + $third.Output)
        } finally { $env:PATH = $savedPath; $env:VIETSTAR_DEMO_STATE_DIR = $savedState }
    }
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}

Complete-TestRun
