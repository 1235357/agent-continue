<#
.SYNOPSIS
  Zero-Git One-Line Bootstrapper for Agent Continue Windows Bridge.
.EXAMPLE
  powershell -NoP -EP Bypass -c "try{[Net.ServicePointManager]::SecurityProtocol=3072;irm https://github.com/Spartina-Technology/agent-continue/releases/latest/download/install-bridge.ps1|iex}catch{''+$_|tee ~\ac.log;pause}"
#>
& {
  param(
    [string]$Version = 'latest',
    [ValidateSet('openai', 'tailscale', 'cloudflare', 'local')]
    [string]$Mode = 'openai',
    [string]$OpenAIProfile = 'private-research',
    [int]$Port = 39140,
    [string]$InstallDir = '',
    [string]$PairCode = '',
    [switch]$NoOpenBrowser
  )

  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
  } catch {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  }

  $effectivePairCode = if ($PairCode) { $PairCode.Trim() } elseif ($env:AC_PAIR) { $env:AC_PAIR.Trim() } else { '' }
  if ($env:AC_PAIR) { $env:AC_PAIR = $null }

  if (-not $InstallDir) {
    $localRoot = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
    $InstallDir = Join-Path $localRoot 'AgentContinueBridge'
  }
  $primaryLog = Join-Path $InstallDir 'install.log'
  $tempLog = Join-Path ([IO.Path]::GetTempPath()) 'agent-continue-install.log'

  function Write-StepLog {
    param(
      [string]$Message,
      [string]$Level = 'INFO'
    )
    $line = "$([DateTimeOffset]::Now.ToString('yyyy-MM-ddTHH:mm:ss.fffK')) [$Level] $Message"
    try {
      if (-not (Test-Path -LiteralPath $InstallDir)) {
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
      }
      [System.IO.File]::AppendAllText($primaryLog, $line + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
    } catch { }
    try {
      [System.IO.File]::AppendAllText($tempLog, $line + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
    } catch { }
  }

  Write-StepLog "=== Agent Continue Bridge bootstrap starting (PS $($PSVersionTable.PSVersion), Arch=$($env:PROCESSOR_ARCHITECTURE)) ==="
  Write-StepLog "InstallDir=$InstallDir Mode=$Mode Port=$Port PairFlag=$($effectivePairCode.Length -ge 16) TLS=$([Net.ServicePointManager]::SecurityProtocol)"
  try {
    $proxyUri = [System.Net.WebRequest]::DefaultWebProxy.GetProxy([Uri]'https://github.com')
    if ($proxyUri -and $proxyUri.Host -and $proxyUri.Host -ne 'github.com') {
      Write-StepLog "SystemProxy=$($proxyUri.Scheme)://$($proxyUri.Host):$($proxyUri.Port)"
    }
  } catch { }

  $repo = 'Spartina-Technology/agent-continue'
  $base = if ($env:AC_TEST_BASE_URL -and $env:AC_TEST_BASE_URL -match '^http://127\.0\.0\.1:\d{2,5}$') {
    $env:AC_TEST_BASE_URL.TrimEnd('/')
  } elseif ($Version -eq 'latest') {
    "https://github.com/$repo/releases/latest/download"
  } else {
    $tag = if ($Version.StartsWith('v')) { $Version } else { "v$Version" }
    "https://github.com/$repo/releases/download/$tag"
  }
  Write-StepLog "DownloadBase=$base"

  $zipName = 'agent-continue-windows-bridge.zip'
  $stage = Join-Path ([IO.Path]::GetTempPath()) ("ac-bridge-bootstrap-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $stage -Force | Out-Null

  try {
    $sumsFile = Join-Path $stage 'SHA256SUMS'
    $zipFile = Join-Path $stage $zipName
    Write-Host "Downloading Agent Continue Windows Bridge ($Version)..."
    Write-StepLog "Fetching $base/SHA256SUMS"
    Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $sumsFile -UseBasicParsing -TimeoutSec 30
    Write-StepLog "Fetching $base/$zipName"
    Invoke-WebRequest -Uri "$base/$zipName" -OutFile $zipFile -UseBasicParsing -TimeoutSec 90

    $expectedLine = Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match ("(^|\s)\*?" + [Regex]::Escape($zipName) + '$') } | Select-Object -First 1
    if (-not $expectedLine) {
      throw "Checksum entry for $zipName not found in SHA256SUMS."
    }
    $expectedHash = ($expectedLine.Trim() -split '\s+')[0].ToLowerInvariant()
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
      $stream = [IO.File]::OpenRead($zipFile)
      try {
        $actualHash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
      } finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
    if ($actualHash -cne $expectedHash) {
      throw "SHA-256 verification failed for $zipName (expected $expectedHash, got $actualHash)."
    }
    Write-Host "SHA-256 verified ($($actualHash.Substring(0, 12))...)."
    Write-StepLog "SHA-256 verified: $actualHash"

    $bundleDir = Join-Path $InstallDir 'bundle'
    if (Test-Path -LiteralPath $bundleDir) {
      Remove-Item -LiteralPath $bundleDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    New-Item -ItemType Directory -Path $bundleDir -Force | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipFile, $bundleDir)
    Write-StepLog "Extracted $zipName into $bundleDir"

    $installer = Join-Path $bundleDir 'bridge\Install-WindowsBridge.ps1'
    if (-not (Test-Path -LiteralPath $installer)) {
      $foundEntries = @(Get-ChildItem -LiteralPath $bundleDir -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 30 | ForEach-Object { $_.FullName.Substring($bundleDir.Length).TrimStart('\') })
      throw ("Extracted archive is missing bridge\Install-WindowsBridge.ps1. Found: " + ($foundEntries -join ', '))
    }

    $passParams = @{
      Mode          = $Mode
      OpenAIProfile = $OpenAIProfile
      Port          = $Port
      InstallDir    = $InstallDir
    }
    if ($effectivePairCode) {
      $passParams.PairCode = $effectivePairCode
      $passParams.NoOpenBrowser = $true
      $passParams.SkipOneClick = $true
    } elseif ($NoOpenBrowser) {
      $passParams.NoOpenBrowser = $true
    }
    if ($env:AC_INSTALL_NO_START -eq '1') {
      $passParams.NoStart = $true
      $passParams.NoTray = $true
    }
    if ($env:AC_INSTALL_NO_PERSIST -eq '1') {
      $passParams.NoPersist = $true
    }

    Write-StepLog "Invoking Install-WindowsBridge.ps1 (PairMode=$($effectivePairCode.Length -ge 16))"
    & $installer @passParams
    Write-StepLog 'Bootstrap completed successfully.'
    if ($effectivePairCode) {
      Write-Host ''
      Write-Host 'Done -- return to your browser, Agent Continue will finish setup automatically.' -ForegroundColor Green
    }
  } catch {
    $errMsg = $_.Exception.Message
    $innerMsg = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { '' }
    $stackText = ($_.ScriptStackTrace | Out-String).Trim()
    Write-StepLog "FAILED: $errMsg" 'ERROR'
    if ($innerMsg -and $innerMsg -ne $errMsg) {
      Write-StepLog "INNER_ERROR: $innerMsg" 'ERROR'
    }
    if ($stackText) {
      Write-StepLog "STACK: $stackText" 'ERROR'
    }
    Write-Host ''
    Write-Host "Installation failed: $errMsg" -ForegroundColor Red
    Write-Host 'Install logs saved to:' -ForegroundColor Yellow
    Write-Host "  $primaryLog" -ForegroundColor Yellow
    Write-Host "  $tempLog" -ForegroundColor Yellow
    if ([Environment]::UserInteractive -and $env:AC_NONINTERACTIVE -ne '1') {
      try { Read-Host 'Review the error and log paths above, then press Enter to close' | Out-Null } catch { }
    }
    exit 1
  } finally {
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  }
} @args
