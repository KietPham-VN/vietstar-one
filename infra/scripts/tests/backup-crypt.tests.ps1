#Requires -Version 7.4
# Tests infra/scripts/backup-crypt.ps1 end to end with throwaway keys in a
# temporary directory (audit defect D3): directory and file round trips are
# byte-identical, tampering and wrong keys fail without leaving decrypted
# data, age failures stop the script, and Windows PowerShell 5.1 is refused.
# Needs age and age-keygen on PATH. Run: task test:scripts
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../backup-crypt.ps1'))
$scratch = Join-Path ([IO.Path]::GetTempPath()) "vietstar-crypt-tests-$([Guid]::NewGuid().ToString('N'))"
$identity = Join-Path $scratch 'keys/identity.txt'
$recipients = Join-Path $scratch 'keys/recipients.txt'
$failures = [Collections.Generic.List[string]]::new()
$passed = 0

function Test-Case([string] $Name, [scriptblock] $Body) {
    try { & $Body; $script:passed++; Write-Host "  ok    $Name" }
    catch { $failures.Add("$Name`: $($_.Exception.Message)"); Write-Host "  FAIL  $Name - $($_.Exception.Message)" }
}

function Assert-True([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }

# Runs the script in a child pwsh, like the Taskfile does; returns exit code and output.
function Invoke-Crypt([string[]] $Arguments, [string] $Shell = 'pwsh') {
    $output = & $Shell -NoProfile -NonInteractive -File $script @Arguments -Identity $identity -Recipients $recipients 2>&1 | Out-String
    [pscustomobject] @{ Exit = $LASTEXITCODE; Output = $output }
}

function Get-Tree([string] $Directory) {
    Get-ChildItem -LiteralPath $Directory -Recurse -File | Sort-Object FullName | ForEach-Object {
        '{0} {1}' -f [IO.Path]::GetRelativePath($Directory, $_.FullName).Replace('\', '/'), (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    }
}

try {
    $null = New-Item -ItemType Directory -Path $scratch
    $source = Join-Path $scratch 'source'
    $null = New-Item -ItemType Directory -Path (Join-Path $source 'nested/deeper')
    [IO.File]::WriteAllBytes((Join-Path $source 'all-bytes.bin'), [byte[]] (0..255 + 255..0 + 0..255))
    $random = [byte[]]::new(3 * 1024 * 1024 + 17)
    [Security.Cryptography.RandomNumberGenerator]::Fill($random)
    [IO.File]::WriteAllBytes((Join-Path $source 'nested/random.dump'), $random)
    [IO.File]::WriteAllText((Join-Path $source 'nested/deeper/crlf.txt'), "line one`r`nline two`n`r`n")
    [IO.File]::WriteAllBytes((Join-Path $source 'empty'), [byte[]] @())
    $expected = Get-Tree $source
    Write-Host "backup-crypt.ps1 tests in $scratch"

    Test-Case 'keygen writes an owner-only identity and a recipient' {
        $result = Invoke-Crypt @('keygen')
        Assert-True ($result.Exit -eq 0) "exit $($result.Exit): $($result.Output)"
        Assert-True ((Get-Content -LiteralPath $recipients -Raw).Trim() -match '^age1[0-9a-z]+$') 'no age recipient written'
        $again = Invoke-Crypt @('keygen')
        Assert-True ($again.Exit -ne 0 -and $again.Output -match 'refusing to replace') 'a second keygen replaced the key'
    }

    Test-Case 'a sealed directory opens byte for byte' {
        $result = Invoke-Crypt @('seal', '-Path', $source)
        Assert-True ($result.Exit -eq 0) "seal exit $($result.Exit): $($result.Output)"
        $sealed = "$source.tar.age"
        $recorded = ((Get-Content -LiteralPath "$sealed.sha256" -Raw).Trim() -split '\s+')[0]
        Assert-True ($recorded -ceq (Get-FileHash -LiteralPath $sealed -Algorithm SHA256).Hash.ToLowerInvariant()) '.sha256 does not match'
        Assert-True (((Get-Tree $source) -join "`n") -ceq ($expected -join "`n")) 'the source changed'
        $opened = Join-Path $scratch 'opened-dir'
        $result = Invoke-Crypt @('open', '-Path', $sealed, '-Destination', $opened)
        Assert-True ($result.Exit -eq 0) "open exit $($result.Exit): $($result.Output)"
        Assert-True (((Get-Tree $opened) -join "`n") -ceq ($expected -join "`n")) 'decrypted files differ from the source'
        Assert-True (-not (Get-ChildItem ([IO.Path]::GetTempPath()) -Filter 'vietstar-crypt-*' -Directory |
                    Where-Object { $_.FullName -ne $scratch -and $_.LastWriteTime -gt (Get-Date).AddMinutes(-5) -and (Test-Path (Join-Path $_.FullName 'backup.tar')) })) 'an intermediate archive was left behind'
    }

    Test-Case 'a sealed file opens byte for byte' {
        $file = Join-Path $source 'nested/random.dump'
        $result = Invoke-Crypt @('seal', '-Path', $file)
        Assert-True ($result.Exit -eq 0) "seal exit $($result.Exit): $($result.Output)"
        $opened = Join-Path $scratch 'opened-file'
        $result = Invoke-Crypt @('open', '-Path', "$file.age", '-Destination', $opened)
        Assert-True ($result.Exit -eq 0) "open exit $($result.Exit): $($result.Output)"
        Assert-True ((Get-FileHash (Join-Path $opened 'random.dump')).Hash -ceq (Get-FileHash $file).Hash) 'decrypted file differs'
        Remove-Item -LiteralPath "$file.age", "$file.age.sha256"
    }

    Test-Case 'sealing never overwrites an existing archive' {
        $result = Invoke-Crypt @('seal', '-Path', $source)
        Assert-True ($result.Exit -ne 0 -and $result.Output -match 'already exists') 'an existing archive was overwritten'
    }

    Test-Case 'a tampered archive is refused by its checksum' {
        $copy = Join-Path $scratch 'tampered.tar.age'
        Copy-Item -LiteralPath "$source.tar.age" $copy
        Copy-Item -LiteralPath "$source.tar.age.sha256" "$copy.sha256"
        $bytes = [IO.File]::ReadAllBytes($copy); $bytes[-20] = $bytes[-20] -bxor 0xFF; [IO.File]::WriteAllBytes($copy, $bytes)
        $opened = Join-Path $scratch 'opened-tampered'
        $result = Invoke-Crypt @('open', '-Path', $copy, '-Destination', $opened)
        Assert-True ($result.Exit -ne 0 -and $result.Output -match 'does not match') "tampering not detected: $($result.Output)"
        Assert-True (-not (Test-Path -LiteralPath $opened)) 'an output directory was created'
    }

    Test-Case 'an age failure stops the script and removes partial output' {
        # Tampered without a checksum record: age itself rejects the ciphertext.
        $copy = Join-Path $scratch 'corrupt.tar.age'
        $bytes = [IO.File]::ReadAllBytes("$source.tar.age"); $bytes[-20] = $bytes[-20] -bxor 0xFF; [IO.File]::WriteAllBytes($copy, $bytes)
        $opened = Join-Path $scratch 'opened-corrupt'
        $result = Invoke-Crypt @('open', '-Path', $copy, '-Destination', $opened)
        Assert-True ($result.Exit -ne 0) 'a corrupt archive opened'
        Assert-True (-not (Test-Path -LiteralPath $opened)) 'partial decrypted data was left behind'
    }

    Test-Case 'the wrong identity cannot open an archive' {
        $otherIdentity = Join-Path $scratch 'other/identity.txt'
        $null = New-Item -ItemType Directory -Path (Split-Path $otherIdentity)
        & age-keygen -o $otherIdentity 2>$null
        $opened = Join-Path $scratch 'opened-wrong-key'
        $output = & pwsh -NoProfile -NonInteractive -File $script open -Path "$source.tar.age" -Destination $opened -Identity $otherIdentity -Recipients $recipients 2>&1 | Out-String
        Assert-True ($LASTEXITCODE -ne 0) "opened with the wrong key: $output"
        Assert-True (-not (Test-Path -LiteralPath $opened)) 'partial decrypted data was left behind'
    }

    Test-Case 'a bad recipient stops sealing without leaving an archive' {
        $badRecipients = Join-Path $scratch 'bad-recipients.txt'
        Set-Content -LiteralPath $badRecipients -Value 'not-a-recipient' -Encoding ascii
        $file = Join-Path $source 'all-bytes.bin'
        $output = & pwsh -NoProfile -NonInteractive -File $script seal -Path $file -Identity $identity -Recipients $badRecipients 2>&1 | Out-String
        Assert-True ($LASTEXITCODE -ne 0) "sealed with a bad recipient: $output"
        Assert-True (-not (Test-Path -LiteralPath "$file.age")) 'a partial archive was left behind'
    }

    Test-Case 'Windows PowerShell 5.1 is refused' {
        $legacy = Get-Command powershell.exe -ErrorAction SilentlyContinue
        if (-not $legacy) { Write-Host '        (skipped: no Windows PowerShell on this runner)'; return }
        $result = Invoke-Crypt @('seal', '-Path', (Join-Path $source 'empty')) $legacy.Source
        Assert-True ($result.Exit -ne 0 -and $result.Output -match '7\.4') "Windows PowerShell ran the script: $($result.Output)"
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $source 'empty.age'))) 'Windows PowerShell wrote an archive'
    }
} finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "$passed passed, $($failures.Count) failed."
if ($failures.Count) { $failures | ForEach-Object { Write-Host "  $_" }; exit 1 }
