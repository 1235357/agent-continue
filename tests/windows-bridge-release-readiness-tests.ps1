$ErrorActionPreference = 'Stop'
$definitionPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'bridge\Install-WindowsBridge.ps1'
$ast = [Management.Automation.Language.Parser]::ParseFile($definitionPath, [ref]$null, [ref]$null)
foreach ($name in 'Get-BridgeDaemonObservation','Test-BridgeSameDaemonObservation','Start-BridgeDaemonWithVerifiedIdentity') {
  $node = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name }, $true)
  if (-not $node) { throw "Missing production definition: $name" }
  . ([scriptblock]::Create($node.Extent.Text))
}

function Assert-Fixture([bool]$Condition, [string]$Label) {
  if (-not $Condition) { throw "Fixture failed: $Label" }
}

$InstallDir = 'C:\ac-release-readiness-fixture'
$Port = 39140
$nodeExe = 'C:\fixture\node.exe'
$expected = '5.9.1-deadbeef'
$older = '5.6.0-cafebabe'
$effectiveMode = 'openai'
$OpenAIProfile = 'fixture'
$launcherArgLine = ''
$launcherCliEntry = ''
$argLine = 'fixture-only'
$started = [datetime]::UtcNow.AddMinutes(-1)

function Read-BridgeRuntimeFile([string]$Path) {
  if ($Path.EndsWith('local-control-token.txt')) { return 'fixture' }
  return (@{ port=$Port; pid=12345; updatedAt=[DateTimeOffset]::UtcNow.ToString('o') } | ConvertTo-Json -Compress)
}
function Get-NetTCPConnection {
  [CmdletBinding()] param()
  [pscustomobject]@{ State='Listen'; LocalAddress='127.0.0.1'; LocalPort=$Port; OwningProcess=12345 }
}
function Get-Process {
  [CmdletBinding()] param([int]$Id)
  [pscustomobject]@{ Id=$Id; Path=$nodeExe; StartTime=$started; HasExited=$false }
}
function Invoke-RestMethod {
  [CmdletBinding()]
  param([string]$Uri, $Headers, [switch]$UseBasicParsing, [int]$TimeoutSec, [int]$MaximumRedirection)
  Assert-Fixture ($Uri -eq "http://127.0.0.1:$Port/api/runtime-identity") 'local identity request only'
  return $script:identity
}

$script:identity = [pscustomobject]@{ ok=$true; pid=12345; port=$Port; dataDir=$InstallDir; mode='openai'; profile='fixture'; releaseId=$expected }
$matched = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port
Assert-Fixture ($matched.State -eq 'Authenticated' -and $matched.ReleaseId -ceq $expected) 'preserve exact authenticated release ID'
$script:identity.releaseId = $older
$previous = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port
Assert-Fixture (-not (Test-BridgeSameDaemonObservation $matched $previous)) 'changed release claim fails stability check'
$script:identity.releaseId = '../invalid'
Assert-Fixture ((Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port).State -eq 'Unverified') 'malformed authenticated release rejected'
$script:identity.PSObject.Properties.Remove('releaseId')
$legacy = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port
Assert-Fixture ($legacy.State -eq 'Authenticated' -and $legacy.ReleaseId -ceq '') 'legacy identity is retained without false release claim'

function Get-BridgeDaemonObservation {
  param($DataDir, $RequestedPort, $ExpectedPid)
  return $script:observations.Dequeue()
}
function Assert-BridgeStartupPreflight { return @{Task=$null} }
function Start-Process {
  [CmdletBinding()]
  param($FilePath, $ArgumentList, $WorkingDirectory, $WindowStyle, [switch]$PassThru)
  $script:launchCount++
  return [pscustomobject]@{Id=12345; HasExited=$false}
}
function Set-FixtureObservations([object[]]$Entries) {
  $script:observations = [Collections.Queue]::new()
  foreach ($item in $Entries) { $script:observations.Enqueue($item) }
  $script:launchCount = 0
}

foreach ($reused in @($matched, $previous, $legacy)) {
  Set-FixtureObservations @($reused, $reused)
  $result = Start-BridgeDaemonWithVerifiedIdentity -ExpectedReleaseId $expected
  Assert-Fixture ($result.Origin -eq 'reused' -and $result.ReleaseId -ceq $reused.ReleaseId -and $script:launchCount -eq 0) 'never relaunch or relabel an authenticated existing daemon'
}

$absent = @{State='Absent'}
Set-FixtureObservations @($absent, $absent, $matched)
$result = Start-BridgeDaemonWithVerifiedIdentity -ExpectedReleaseId $expected
Assert-Fixture ($result.Origin -eq 'launched' -and $result.ReleaseId -ceq $expected -and $script:launchCount -eq 1) 'launch verifies prepared release'
foreach ($bad in @($previous, $legacy)) {
  Set-FixtureObservations @($absent, $absent, $bad)
  try {
    $null = Start-BridgeDaemonWithVerifiedIdentity -ExpectedReleaseId $expected
    throw 'Unexpected launch verification success'
  } catch {
    Assert-Fixture ($_.Exception.Message.StartsWith('BRIDGE_LAUNCHED_RELEASE_UNVERIFIED:')) 'distinct unverified-release error'
  }
  Assert-Fixture ($script:launchCount -eq 1) 'no duplicate launch on wrong or missing release'
}
Write-Output 'BridgeReleaseReadinessFixturesPassed'
