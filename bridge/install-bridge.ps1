<#
.SYNOPSIS
  Zero-Git One-Line Bootstrapper for Agent Continue Windows Bridge.
.EXAMPLE
  irm https://github.com/1235357/agent-continue/releases/latest/download/install-bridge.ps1 | iex
#>
param(
  [string]$Version = 'latest',
  [ValidateSet('openai', 'tailscale', 'cloudflare', 'local')]
  [string]$Mode = 'openai',
  [string]$OpenAIProfile = 'private-research',
  [int]$Port = 39140,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'AgentContinueBridge'),
  [string]$PairCode = '',
  [switch]$NoOpenBrowser
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$effectivePairCode = if ($PairCode) { $PairCode.Trim() } elseif ($env:AC_PAIR) { $env:AC_PAIR.Trim() } else { '' }
if ($env:AC_PAIR) { $env:AC_PAIR = $null }

$repo = '1235357/agent-continue'
$base = if ($Version -eq 'latest') {
  "https://github.com/$repo/releases/latest/download"
} else {
  $tag = if ($Version.StartsWith('v')) { $Version } else { "v$Version" }
  "https://github.com/$repo/releases/download/$tag"
}

$zipName = 'agent-continue-windows-bridge.zip'
$stage = Join-Path ([IO.Path]::GetTempPath()) ("ac-bridge-bootstrap-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $stage -Force | Out-Null

try {
  $sumsFile = Join-Path $stage 'SHA256SUMS'
  $zipFile = Join-Path $stage $zipName
  Write-Host "Downloading Agent Continue Windows Bridge ($Version) from GitHub Releases..."
  Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $sumsFile -UseBasicParsing
  Invoke-WebRequest -Uri "$base/$zipName" -OutFile $zipFile -UseBasicParsing

  $expectedLine = Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match ("(^|\s)\*?" + [Regex]::Escape($zipName) + '$') } | Select-Object -First 1
  if (-not $expectedLine) {
    throw "Checksum entry for $zipName not found in SHA256SUMS."
  }
  $expectedHash = ($expectedLine.Trim() -split '\s+')[0].ToLowerInvariant()
  $actualHash = (Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -cne $expectedHash) {
    throw "SHA-256 verification failed for $zipName (expected $expectedHash, got $actualHash)."
  }
  Write-Host "SHA-256 verified ($($actualHash.Substring(0, 12))...)."

  $bundleDir = Join-Path $InstallDir 'bundle'
  if (Test-Path -LiteralPath $bundleDir) {
    Remove-Item -LiteralPath $bundleDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  New-Item -ItemType Directory -Path $bundleDir -Force | Out-Null
  Expand-Archive -LiteralPath $zipFile -DestinationPath $bundleDir -Force

  $installer = Join-Path $bundleDir 'bridge\Install-WindowsBridge.ps1'
  if (-not (Test-Path -LiteralPath $installer)) {
    throw "Extracted archive is missing bridge\Install-WindowsBridge.ps1."
  }
  $passArgs = @('-Mode', $Mode, '-OpenAIProfile', $OpenAIProfile, '-Port', "$Port", '-InstallDir', $InstallDir)
  if ($effectivePairCode) {
    $passArgs += @('-PairCode', $effectivePairCode, '-NoOpenBrowser')
  } elseif ($NoOpenBrowser) {
    $passArgs += '-NoOpenBrowser'
  }
  & $installer @passArgs
  if ($effectivePairCode) {
    Write-Host ''
    Write-Host 'Done — return to your browser, Agent Continue will finish setup automatically.' -ForegroundColor Green
  }
} finally {
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
