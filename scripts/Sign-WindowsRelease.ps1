# Maintainer-only Authenticode signing. Does not build, register or execute artifacts.
[CmdletBinding()]
param(
    [string]$FilePath = '',
    [string]$ExpectedSha256 = '',
    [string]$OutputPath = '',
    [string]$CertificateThumbprint = '',
    [string]$TimestampServer = '',
    [ValidateSet('LocalCertificate', 'AzureArtifactSigning')]
    [string]$Provider = 'LocalCertificate',
    [string]$AzureMetadataPath = '',
    [string]$AzureDlibPath = '',
    [string]$AzureSignToolPath = '',
    [string]$Consent = '',
    [switch]$Sign
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$inputStream = $null
$createdOutput = $false
$signingSucceeded = $false
$known = @('signing_input_invalid', 'signing_output_exists', 'signing_consent_required',
    'signing_certificate_required', 'signing_certificate_unavailable', 'signing_timestamp_invalid',
    'signing_azure_configuration_required', 'signing_azure_configuration_invalid',
    'signing_readback_failed', 'release_signing_failed')

function Assert-SigningPath([string]$Value, [bool]$Existing, [string[]]$AllowedExtensions = @('.exe', '.ps1')) {
    if ($Value -cnotmatch '\A[A-Za-z]:\\' -or $Value.Length -ge 260 -or $Value.Contains('/') -or
        $Value.Substring(2).Contains(':') -or [IO.Path]::GetFullPath($Value) -cne $Value -or
        [IO.Path]::GetExtension($Value) -cnotin $AllowedExtensions) { throw 'signing_input_invalid' }
    foreach ($part in $Value.Substring(3).Split([char]'\')) {
        if (-not $part -or $part -in @('.', '..') -or $part.EndsWith('.') -or $part.EndsWith(' ') -or
            $part.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or
            $part -match '^(?i:CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3]|CONIN\$|CONOUT\$)(?:\.|$)') { throw 'signing_input_invalid' }
    }
    $drive = New-Object IO.DriveInfo([IO.Path]::GetPathRoot($Value))
    if ($drive.DriveType -ne [IO.DriveType]::Fixed) { throw 'signing_input_invalid' }
    if ($Existing) {
        $item = Get-Item -LiteralPath $Value -Force
        if ($item -isnot [IO.FileInfo]) { throw 'signing_input_invalid' }
    } else {
        if (Test-Path -LiteralPath $Value) { throw 'signing_output_exists' }
        $item = Get-Item -LiteralPath ([IO.Path]::GetDirectoryName($Value)) -Force
        if ($item -isnot [IO.DirectoryInfo]) { throw 'signing_input_invalid' }
    }
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'signing_input_invalid' }
        if ($item -is [IO.FileInfo]) { $item = $item.Directory } else { $item = $item.Parent }
    }
}

function Get-StreamDigest([IO.Stream]$Stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $Stream.Position = 0
        return ([BitConverter]::ToString($sha.ComputeHash($Stream))).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose(); $Stream.Position = 0 }
}

function Get-SelectedCertificate {
    if ($CertificateThumbprint -cnotmatch '\A[A-Fa-f0-9]{40}\z') { throw 'signing_certificate_required' }
    # Do not select a certificate implicitly or export any private-key material.
    try { $cert = Get-Item -LiteralPath ('Cert:\CurrentUser\My\' + $CertificateThumbprint) }
    catch { throw 'signing_certificate_unavailable' }
    $now = [DateTime]::UtcNow
    if (-not $cert.HasPrivateKey -or $cert.NotBefore.ToUniversalTime() -gt $now -or
        $cert.NotAfter.ToUniversalTime() -le $now -or
        $cert.EnhancedKeyUsageList.ObjectId -notcontains '1.3.6.1.5.5.7.3.3') { throw 'signing_certificate_unavailable' }
    return $cert
}

function Test-BoundedSigningText([object]$Value, [int]$Maximum) {
    return ($Value -is [string] -and $Value.Length -gt 0 -and $Value.Length -le $Maximum -and
        $Value -notmatch '[\x00-\x1f]')
}

function Get-AzureConfiguration([bool]$RequireComplete) {
    if (-not $AzureMetadataPath -or -not $AzureDlibPath -or -not $AzureSignToolPath) {
        if ($RequireComplete) { throw 'signing_azure_configuration_required' }
        return [pscustomobject]@{Complete=$false;MetadataValid=$false;ToolsAvailable=$false
            MetadataPath='';DlibPath='';SignToolPath=''}
    }
    try {
        Assert-SigningPath $AzureMetadataPath $true @('.json')
        Assert-SigningPath $AzureDlibPath $true @('.dll')
        Assert-SigningPath $AzureSignToolPath $true @('.exe')
        $metadataFile = Get-Item -LiteralPath $AzureMetadataPath -Force
        if ($metadataFile.Length -gt 16384) { throw 'signing_azure_configuration_invalid' }
        $metadata = [IO.File]::ReadAllText($AzureMetadataPath) | ConvertFrom-Json
        $allowed = @('Endpoint','CodeSigningAccountName','CertificateProfileName','CorrelationId','ExcludeCredentials')
        $names = @($metadata.PSObject.Properties.Name)
        $unexpected = @($names | Where-Object { $allowed -cnotcontains $_ })
        $missing = @('Endpoint','CodeSigningAccountName','CertificateProfileName' |
            Where-Object { $names -cnotcontains $_ })
        if ($unexpected.Count -or $missing.Count) { throw 'signing_azure_configuration_invalid' }
        $endpoint = [Uri]$metadata.Endpoint
        if ($endpoint.Scheme -cne 'https' -or $endpoint.Host -cnotmatch '\A[a-z0-9-]+\.codesigning\.azure\.net\z' -or
            $endpoint.UserInfo -or $endpoint.Query -or $endpoint.Fragment -or $endpoint.AbsolutePath -cnotin @('/', '') -or
            -not (Test-BoundedSigningText $metadata.CodeSigningAccountName 128) -or
            -not (Test-BoundedSigningText $metadata.CertificateProfileName 128)) {
            throw 'signing_azure_configuration_invalid'
        }
        if ($names -ccontains 'CorrelationId' -and -not (Test-BoundedSigningText $metadata.CorrelationId 128)) {
            throw 'signing_azure_configuration_invalid'
        }
        if ($names -ccontains 'ExcludeCredentials') {
            $credentials = @($metadata.ExcludeCredentials)
            $knownCredentials = @('EnvironmentCredential','ManagedIdentityCredential','WorkloadIdentityCredential',
                'SharedTokenCacheCredential','VisualStudioCredential','VisualStudioCodeCredential','AzureCliCredential',
                'AzurePowerShellCredential','AzureDeveloperCliCredential','InteractiveBrowserCredential')
            if (-not $credentials.Count -or @($credentials | Where-Object {
                $knownCredentials -cnotcontains $_
            }).Count) { throw 'signing_azure_configuration_invalid' }
        }
    } catch {
        if ($_.Exception.Message -ceq 'signing_azure_configuration_invalid') { throw }
        throw 'signing_azure_configuration_invalid'
    }
    return [pscustomobject]@{Complete=$true;MetadataValid=$true;ToolsAvailable=$true
        MetadataPath=$AzureMetadataPath;DlibPath=$AzureDlibPath;SignToolPath=$AzureSignToolPath}
}

try {
    if ($PSVersionTable.PSEdition -cne 'Desktop' -or $PSVersionTable.PSVersion -lt [version]'5.1') { throw 'signing_input_invalid' }
    # Resolve the OS module explicitly, not a Node parent's PSModulePath.
    Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
    Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
    if ($Sign -and $Consent -cne 'accept-sign') { throw 'signing_consent_required' }
    if ($Provider -ceq 'LocalCertificate') {
        if ($AzureMetadataPath -or $AzureDlibPath -or $AzureSignToolPath) { throw 'signing_input_invalid' }
        if ($Sign -and -not $CertificateThumbprint) { throw 'signing_certificate_required' }
    } else {
        if ($CertificateThumbprint) { throw 'signing_input_invalid' }
    }
    if ($ExpectedSha256 -cnotmatch '\A[a-f0-9]{64}\z') { throw 'signing_input_invalid' }
    Assert-SigningPath $FilePath $true
    # Retain a read-only source handle throughout; sign only a new output copy.
    $inputStream = [IO.File]::Open($FilePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    if ((Get-StreamDigest $inputStream) -cne $ExpectedSha256) { throw 'signing_input_invalid' }
    $before = Get-AuthenticodeSignature -LiteralPath $FilePath
    $cert = $null
    $azure = $null
    if ($Provider -ceq 'LocalCertificate') {
        if ($CertificateThumbprint) { $cert = Get-SelectedCertificate }
    } else {
        $azure = Get-AzureConfiguration $Sign
    }
    if (-not $Sign) {
        $result = [ordered]@{ok=$true;mode='plan';provider=$Provider;sourceSha256=$ExpectedSha256;artifactChanged=$false
            certificateAvailable=($null -ne $cert);localSignatureValid=($before.Status -eq 'Valid')
            classificationVerified=$false;runtimeVerified=$false}
        if ($Provider -ceq 'AzureArtifactSigning') {
            $result['signingProviderReady'] = $azure.Complete
            $result['metadataValid'] = $azure.MetadataValid
            $result['toolsAvailable'] = $azure.ToolsAvailable
        }
    } else {
        Assert-SigningPath $OutputPath $false
        if ([IO.Path]::GetExtension($OutputPath) -cne [IO.Path]::GetExtension($FilePath)) { throw 'signing_input_invalid' }
        $uri = $null
        if ($Provider -ceq 'AzureArtifactSigning') {
            if (-not $TimestampServer) { $TimestampServer = 'http://timestamp.acs.microsoft.com/' }
            if ($TimestampServer -inotmatch '\Ahttp://timestamp\.acs\.microsoft\.com/?\z') { throw 'signing_timestamp_invalid' }
            $TimestampServer = 'http://timestamp.acs.microsoft.com/'
        } elseif (-not [Uri]::TryCreate($TimestampServer, [UriKind]::Absolute, [ref]$uri) -or
            $uri.Scheme -cne 'http' -or -not $uri.Host -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) { throw 'signing_timestamp_invalid' }
        $output = [IO.File]::Open($OutputPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $createdOutput = $true
        try { $inputStream.CopyTo($output); $output.Flush($true) } finally { $output.Dispose() }
        if ((Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedSha256) { throw 'signing_readback_failed' }
        if ($Provider -ceq 'AzureArtifactSigning') {
            $signOutput = & $azure.SignToolPath sign /q /v /fd SHA256 /tr $TimestampServer /td SHA256 `
                /dlib $azure.DlibPath /dmdf $azure.MetadataPath $OutputPath 2>&1
            if ($LASTEXITCODE -ne 0) { throw 'release_signing_failed' }
        } else {
            # Certificate credentials stay in the OS provider. No trust-store modification.
            $signed = Set-AuthenticodeSignature -LiteralPath $OutputPath -Certificate $cert -HashAlgorithm 'SHA256' `
                -IncludeChain NotRoot -TimestampServer $TimestampServer -Confirm:$false
        }
        $readback = Get-AuthenticodeSignature -LiteralPath $OutputPath
        if ($readback.Status -ne 'Valid' -or $null -eq $readback.SignerCertificate -or
            $null -eq $readback.TimeStamperCertificate -or
            ($Provider -ceq 'LocalCertificate' -and ($signed.Status -ne 'Valid' -or
                $readback.SignerCertificate.Thumbprint -ine $cert.Thumbprint))) { throw 'signing_readback_failed' }
        Assert-SigningPath $OutputPath $true
        if ((Get-StreamDigest $inputStream) -cne $ExpectedSha256) { throw 'signing_readback_failed' }
        $signingSucceeded = $true
        $result = [ordered]@{ok=$true;mode='signed-copy';provider=$Provider;sourceSha256=$ExpectedSha256;artifactChanged=$true
            signedSha256=(Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash.ToLowerInvariant()
            certificateAvailable=$true;localSignatureValid=$true;timestampPresent=$true
            classificationVerified=$false;runtimeVerified=$false}
    }
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
} catch {
    $code = $_.Exception.Message
    if ($code -cnotin $known) { $code = 'release_signing_failed' }
    $cleanupComplete = $null
    if ($createdOutput -and -not $signingSucceeded) {
        try {
            $item = Get-Item -LiteralPath $OutputPath -Force
            if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'signing_cleanup_invalid'
            }
            [IO.File]::Delete($OutputPath)
            $cleanupComplete = -not (Test-Path -LiteralPath $OutputPath)
        } catch { $cleanupComplete = $false }
    }
    $failure = @{ok=$false;error=$code;failureLine=$_.InvocationInfo.ScriptLineNumber
        failureCategory=[string]$_.CategoryInfo.Category;failureHResult=$_.Exception.HResult
        classificationVerified=$false;runtimeVerified=$false}
    if ($null -ne $cleanupComplete) { $failure['cleanupComplete'] = $cleanupComplete }
    [Console]::Out.WriteLine(($failure | ConvertTo-Json -Compress))
    exit 1
} finally { if ($null -ne $inputStream) { $inputStream.Dispose() } }
