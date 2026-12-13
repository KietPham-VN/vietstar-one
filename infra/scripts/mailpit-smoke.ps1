#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [uri] $Endpoint,

    [Parameter(Mandatory)]
    [ValidateRange(1, 65535)]
    [int] $SmtpPort,

    [ValidateSet('127.0.0.1', 'localhost', '::1')]
    [string] $SmtpHost = '127.0.0.1'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $Endpoint.IsAbsoluteUri -or -not $Endpoint.IsLoopback) {
    throw 'A loopback Mailpit Web API endpoint URL is required.'
}
$baseUrl = $Endpoint.AbsoluteUri.TrimEnd('/')
$subject = "Vietstar One infrastructure smoke $([Guid]::NewGuid().ToString('N'))"
$body = "Message body for $subject"
$message = [System.Net.Mail.MailMessage]::new('smoke@example.test', 'dev@example.test', $subject, $body)
$smtp = [System.Net.Mail.SmtpClient]::new($SmtpHost, $SmtpPort)
$smtp.Timeout = 5000
try {
    $smtp.Send($message)
} finally {
    $smtp.Dispose()
    $message.Dispose()
}

$query = [uri]::EscapeDataString("subject:`"$subject`"")
$messageId = $null
for ($attempt = 0; $attempt -lt 10 -and -not $messageId; $attempt++) {
    $result = Invoke-RestMethod "$baseUrl/api/v1/search?query=$query" -TimeoutSec 5 -NoProxy
    $match = $result.messages | Where-Object { $_.Subject -ceq $subject } | Select-Object -First 1
    if ($match) {
        $messageId = $match.ID
    } else {
        Start-Sleep -Milliseconds 250
    }
}
if ([string]::IsNullOrWhiteSpace($messageId)) {
    throw 'Mailpit API could not find the submitted smoke email.'
}

try {
    $idSegment = [uri]::EscapeDataString($messageId)
    $stored = Invoke-RestMethod "$baseUrl/api/v1/message/$idSegment" -TimeoutSec 5 -NoProxy
    if ($stored.Subject -cne $subject -or $stored.Text.TrimEnd() -cne $body) {
        throw 'Mailpit API returned unexpected content for the smoke email.'
    }
} finally {
    # Always scope deletion to the single smoke message found by its exact unique subject.
    $request = @{ IDs = @($messageId) } | ConvertTo-Json -Compress
    $null = Invoke-RestMethod "$baseUrl/api/v1/messages" -Method Delete -Body $request -ContentType 'application/json' -TimeoutSec 5 -NoProxy
}

Write-Host 'Mailpit SMTP submission and API retrieval passed.'
