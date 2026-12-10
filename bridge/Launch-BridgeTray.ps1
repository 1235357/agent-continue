param(
  [int]$Port = 39140,
  [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'AgentContinueBridge')
)

$ErrorActionPreference = 'Stop'

function Get-BytesSha256Hex([byte[]]$Bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Read-SharedRegularBytes([string]$Path, [int]$MaxBytes) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -le 0 -or $item.Length -gt $MaxBytes) {
    throw "Invalid regular file: $Path"
  }
  $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  try {
    $mem = New-Object IO.MemoryStream
    try {
      $buf = New-Object byte[] 8192
      $total = 0
      while (($read = $stream.Read($buf, 0, $buf.Length)) -gt 0) {
        $total += $read
        if ($total -gt $MaxBytes) { throw "Regular file exceeded size cap: $Path" }
        $mem.Write($buf, 0, $read)
      }
      return $mem.ToArray()
    } finally { $mem.Dispose() }
  } finally { $stream.Dispose() }
}

function Assert-NonReparseDir([string]$DirPath, [string]$Label) {
  $item = Get-Item -LiteralPath $DirPath -Force -ErrorAction Stop
  if ($item -isnot [IO.DirectoryInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "$Label is not a regular directory or is a reparse point."
  }
}

function Test-StrictSchemaVersionOne($Value) {
  return (($Value -is [int]) -or ($Value -is [long])) -and ($Value -eq 1)
}

Assert-NonReparseDir $DataDir 'Data directory'
$pointerPath = Join-Path $DataDir 'current-release.json'
$targetScript = $null

if (Test-Path -LiteralPath $pointerPath) {
  $pointerBytes = Read-SharedRegularBytes $pointerPath 8192
  $pointer = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($pointerBytes))
  if (-not $pointer -or -not (Test-StrictSchemaVersionOne $pointer.schemaVersion) -or
      [string]$pointer.releaseId -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\z' -or
      [string]$pointer.relativeRoot -cne ('releases/' + $pointer.releaseId) -or
      [string]$pointer.manifestSha256 -cnotmatch '^[a-f0-9]{64}\z') {
    throw 'Invalid current-release.json pointer.'
  }
  $releasesRootPath = Join-Path $DataDir 'releases'
  Assert-NonReparseDir $releasesRootPath 'Releases root directory'
  $releasesRoot = [IO.Path]::GetFullPath($releasesRootPath)
  $releaseDir = [IO.Path]::GetFullPath((Join-Path $releasesRoot $pointer.releaseId))
  if (-not $releaseDir.StartsWith($releasesRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Release directory escapes releases root.'
  }
  Assert-NonReparseDir $releaseDir 'Release directory'

  $manifestPath = Join-Path $releaseDir 'release-manifest.json'
  $manifestBytes = Read-SharedRegularBytes $manifestPath 65536
  if ((Get-BytesSha256Hex $manifestBytes) -cne [string]$pointer.manifestSha256) {
    throw 'Release manifest hash mismatch.'
  }
  $manifest = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($manifestBytes))
  if (-not $manifest -or -not (Test-StrictSchemaVersionOne $manifest.schemaVersion) -or
      [string]$manifest.releaseId -cne [string]$pointer.releaseId -or -not $manifest.files) {
    throw 'Invalid release-manifest.json schema.'
  }

  $trayRel = 'bridge/AgentContinueBridgeTray.ps1'
  $trayProp = $manifest.files.PSObject.Properties[$trayRel]
  $expectedTrayHash = if ($trayProp) { [string]$trayProp.Value } else { '' }
  if (-not $expectedTrayHash -or $expectedTrayHash -cnotmatch '^[a-f0-9]{64}\z') {
    throw 'Release manifest missing tray script digest.'
  }
  $bridgeDir = Join-Path $releaseDir 'bridge'
  Assert-NonReparseDir $bridgeDir 'Release bridge directory'
  $candidate = Join-Path $bridgeDir 'AgentContinueBridgeTray.ps1'
  $trayBytes = Read-SharedRegularBytes $candidate 1048576
  if ((Get-BytesSha256Hex $trayBytes) -cne $expectedTrayHash) {
    throw 'Tray script hash mismatch.'
  }
  $targetScript = $candidate
} else {
  $legacyAppDir = Join-Path $DataDir 'app'
  Assert-NonReparseDir $legacyAppDir 'Legacy app directory'
  $legacyBridgeDir = Join-Path $legacyAppDir 'bridge'
  Assert-NonReparseDir $legacyBridgeDir 'Legacy bridge directory'
  $legacy = Join-Path $legacyBridgeDir 'AgentContinueBridgeTray.ps1'
  $legacyItem = Get-Item -LiteralPath $legacy -Force -ErrorAction Stop
  if ($legacyItem -isnot [IO.FileInfo] -or ($legacyItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Legacy tray script is not a regular file.'
  }
  $targetScript = $legacy
}

& $targetScript -Port $Port -DataDir $DataDir
