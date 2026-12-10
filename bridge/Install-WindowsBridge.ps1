# AgentContinue-BridgeBundle-Capability: runtime-identity-precopy-v2
param(
  [ValidateSet('openai', 'auto', 'tailscale', 'cloudflare', 'local')]
  [string]$Mode = 'openai',
  [int]$Port = 39140,
  [string]$PublicUrl = '',
  [string]$CloudflareToken = '',
  [string]$OpenAIProfile = 'private-research',
  [string]$TunnelId = '',
  [string]$ApiKey = '',
  [string]$PairCode = '',
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'AgentContinueBridge'),
  [switch]$WorkspaceOnly,
  [string[]]$Workspace = @(),
  [switch]$NoTray,
  [switch]$NoStart,
  [switch]$NoOpenBrowser,
  [switch]$SkipOneClick,
  [switch]$NoPersist,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$taskName = 'AgentContinue Bridge Daemon'
$startupDir = [Environment]::GetFolderPath('Startup')
$trayShortcut = Join-Path $startupDir 'AgentContinue Bridge Tray.lnk'
$daemonShortcut = Join-Path $startupDir 'AgentContinue Bridge Daemon.lnk'
$installLogPath = Join-Path $InstallDir 'install.log'

function Write-BridgeInstallLog {
  param(
    [string]$Message,
    [string]$Level = 'INFO'
  )
  $line = "$([DateTimeOffset]::Now.ToString('yyyy-MM-ddTHH:mm:ss.fffK')) [$Level] [BridgeSetup] $Message"
  try {
    if (-not (Test-Path -LiteralPath $InstallDir)) {
      New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    }
    [System.IO.File]::AppendAllText($installLogPath, $line + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
  } catch { }
}

function Resolve-BridgeStartupSid([string]$Value) {
  if (-not $Value) { return $null }
  try {
    if ($Value -match '^S-\d+(?:-\d+)+$') { return [Security.Principal.SecurityIdentifier]::new($Value).Value }
    return [Security.Principal.NTAccount]::new($Value).Translate([Security.Principal.SecurityIdentifier]).Value
  } catch { return $null }
}

function Get-BridgeRootStartupTask {
  try {
    $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop
  } catch {
    if ($_.FullyQualifiedErrorId -eq 'CmdletizationQuery_NotFound,Get-ScheduledTask' -and
        $_.CategoryInfo.Category -eq 'ObjectNotFound') { return $null }
    throw 'The root scheduled task lookup failed; startup registrations were preserved.'
  }
  if (-not $task -or @($task).Count -ne 1 -or $task.TaskName -ine $taskName -or $task.TaskPath -ne '\') {
    throw 'The root scheduled task lookup was inconclusive; startup registrations were preserved.'
  }
  return $task
}

function Assert-BridgeOwnedTask($Task) {
  $mismatch = 'The root scheduled task does not match the intended Bridge registration; it was preserved.'
  if (-not $ownerSid -or -not $daemonArgs -or -not $hiddenPsCmd -or
      $Task.TaskName -ine $taskName -or $Task.TaskPath -ne '\' -or
      [string]$Task.State -notin 'Disabled','Ready','Running','Queued' -or
      @($Task.Actions).Count -ne 1 -or $Task.Principal.GroupId -or
      (Resolve-BridgeStartupSid $Task.Principal.UserId) -cne $ownerSid -or
      [string]$Task.Principal.LogonType -notin 'Interactive','3' -or
      [string]$Task.Principal.RunLevel -notin 'Limited','0') { throw $mismatch }
  $action = $Task.Actions[0]
  $triggers = @($Task.Triggers)
  $logon = @($triggers | Where-Object {
    $_.Enabled -eq $true -and $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -and
    (Resolve-BridgeStartupSid $_.UserId) -ceq $ownerSid
  })
  $boot = @($triggers | Where-Object { $_.Enabled -eq $true -and $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' })
  $interactive = $action.Execute -ieq $psRunner -and $action.Arguments -ceq $hiddenPsCmd -and $triggers.Count -eq 1
  $systemLauncher = $action.Execute -ieq $wscriptExe -and $action.Arguments -ceq $daemonArgs -and
    $triggers.Count -eq 2 -and $boot.Count -eq 1
  if ($action.WorkingDirectory -ine $InstallDir -or $logon.Count -ne 1 -or -not ($interactive -or $systemLauncher)) {
    throw $mismatch
  }
}

function Read-BridgeStartupShortcut([string]$Path) {
  try { $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop }
  catch {
    if ($_.FullyQualifiedErrorId -eq 'PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand' -and
        $_.CategoryInfo.Category -eq 'ObjectNotFound') { return $null }
    throw 'The current-user Startup shortcut could not be read; it was preserved.'
  }
  if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The current-user Startup entry is not a regular shortcut; it was preserved.'
  }
  try { return (New-Object -ComObject WScript.Shell).CreateShortcut($Path) }
  catch { throw 'The current-user Startup shortcut could not be decoded; it was preserved.' }
}

function Get-BridgeOwnedStartupShortcut([string]$Path, [string]$ExpectedArguments) {
  $shortcut = Read-BridgeStartupShortcut $Path
  if ($shortcut -and (-not $ExpectedArguments -or $shortcut.TargetPath -ine $wscriptExe -or $shortcut.Arguments -cne $ExpectedArguments -or
      $shortcut.WorkingDirectory -ine $InstallDir)) {
    throw 'The current-user Startup shortcut does not match the intended Bridge registration; it was preserved.'
  }
  return $shortcut
}

function Assert-BridgeStartupPreflight {
  $task = Get-BridgeRootStartupTask
  if ($task) { Assert-BridgeOwnedTask $task }
  $shortcut = Get-BridgeOwnedStartupShortcut $daemonShortcut $daemonArgs
  return @{Task=$task; Shortcut=$shortcut}
}

function Assert-BridgeStartupTaskPresent {
  param([switch]$AllowCompanion)
  $current = Assert-BridgeStartupPreflight
  if (-not $current.Task -or $current.Task.State -notin 'Ready','Running','Queued') {
    throw 'The intended root scheduled task is absent or is not enabled; startup registrations were preserved.'
  }
  if ($current.Shortcut -and -not $AllowCompanion) {
    throw 'Both the startup task and shortcut are still present; startup was not verified.'
  }
}

function Select-BridgeInstallerStartup($Current) {
  if ($Current.Task -and $Current.Task.State -ne 'Disabled') { return 'task' }
  if ($Current.Shortcut) { return 'shortcut' }
  if ($Current.Task) { throw 'The matching root scheduled task is disabled and there is no matching Startup shortcut; registrations were preserved.' }
  return 'register'
}

function Assert-BridgeStartupShortcutPresent {
  param([switch]$AllowDisabledTask)
  if (-not (Get-BridgeOwnedStartupShortcut $daemonShortcut $daemonArgs)) {
    throw 'The current-user Startup shortcut could not be verified after save or selection.'
  }
  $task = Get-BridgeRootStartupTask
  if ($task) {
    if (-not $AllowDisabledTask -or $task.State -ne 'Disabled') {
      throw 'The exact root scheduled task is present; shortcut startup was not verified.'
    }
    Assert-BridgeOwnedTask $task
  }
}

function Read-BridgeRuntimeFile([string]$Path) {
  try { $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop }
  catch {
    if ($_.FullyQualifiedErrorId -eq 'PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand' -and
        $_.CategoryInfo.Category -eq 'ObjectNotFound') { return $null }
    throw
  }
  if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $item.Length -gt 4096) { throw 'Invalid Bridge runtime evidence file.' }
  return [IO.File]::ReadAllText($item.FullName)
}

function Get-BridgeDaemonObservation {
  param([string]$DataDir, [int]$RequestedPort, [int]$ExpectedPid = 0)
  $unverified = @{State='Unverified'}
  try {
    $record = Read-BridgeRuntimeFile (Join-Path $DataDir 'bridge-port.json')
    $recordPort = 0
    $recordPid = 0
    $writtenAt = [DateTimeOffset]::MinValue
    if ($null -ne $record) {
      $receipt = ConvertFrom-Json -InputObject $record -ErrorAction Stop
      if (-not [int]::TryParse([string]$receipt.port, [ref]$recordPort) -or $recordPort -lt 1024 -or $recordPort -gt 65535 -or
          -not [int]::TryParse([string]$receipt.pid, [ref]$recordPid) -or $recordPid -lt 1 -or
          -not [DateTimeOffset]::TryParse([string]$receipt.updatedAt, [ref]$writtenAt)) { return $unverified }
    }
    $lastPort = [Math]::Min(65535, $RequestedPort + 10)
    $listeners = @(Get-NetTCPConnection -ErrorAction Stop | Where-Object {
      $_.State -eq 'Listen' -and ($_.LocalPort -eq $recordPort -or
        ($_.LocalPort -ge $RequestedPort -and $_.LocalPort -le $lastPort))
    })
    if ($ExpectedPid -and $recordPid -ne $ExpectedPid) { return $unverified }
    $ipv4Owners = @($listeners | Where-Object {
      $_.LocalPort -eq $recordPort -and $_.LocalAddress -in '127.0.0.1','0.0.0.0'
    } | Select-Object -ExpandProperty OwningProcess -Unique)
    if (-not $recordPid -or $ipv4Owners.Count -ne 1 -or $ipv4Owners[0] -ne $recordPid) {
      if ($ExpectedPid -or ($recordPid -and @(Get-Process -ErrorAction Stop | Where-Object Id -eq $recordPid).Count)) {
        return $unverified
      }
      $occupied = @($listeners | Select-Object -ExpandProperty LocalPort -Unique)
      if (-not @($RequestedPort..$lastPort | Where-Object { $_ -notin $occupied }).Count) { return $unverified }
      # An unidentified Node listener could be this Bridge before it publishes its receipt.
      foreach ($listenerPid in @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)) {
        if (-not $listenerPid) { return $unverified }
        $other = Get-Process -Id $listenerPid -ErrorAction Stop
        if ($other.Id -ne $listenerPid -or $other.HasExited -or -not $other.Path -or
            -not [IO.Path]::IsPathRooted($other.Path) -or
            [IO.Path]::GetFileName($other.Path) -ieq 'node.exe') { return $unverified }
      }
      return @{State='Absent'}
    }
    $daemonProcess = Get-Process -Id $recordPid -ErrorAction Stop
    if (-not $daemonProcess.Path -or $daemonProcess.Path -ine $nodeExe -or
        -not $daemonProcess.StartTime -or $daemonProcess.StartTime.ToUniversalTime() -gt $writtenAt.UtcDateTime) { return $unverified }
    $statusUri = "http://127.0.0.1:$recordPort/api/runtime-identity"
    $localToken = Read-BridgeRuntimeFile (Join-Path $DataDir 'local-control-token.txt')
    if (-not $localToken -or -not $localToken.Trim()) { return $unverified }
    $headers = @{ 'X-Bridge-Local-Token' = $localToken.Trim() }
    try {
      $identity = Invoke-RestMethod -Uri $statusUri -Headers $headers -UseBasicParsing -TimeoutSec 2 -MaximumRedirection 0 -ErrorAction Stop
    } catch {
      if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) {
        return @{State='LegacyIdentityUnavailable'}
      }
      return $unverified
    }
    $expectedDir = [IO.Path]::GetFullPath($DataDir)
    if ($expectedDir -ine [IO.Path]::GetPathRoot($expectedDir)) { $expectedDir = $expectedDir.TrimEnd([char]'\') }
    if ($identity.ok -isnot [bool] -or -not $identity.ok -or $identity.port -ne $recordPort -or
        $identity.pid -ne $recordPid -or $identity.dataDir -ine $expectedDir -or
        $identity.mode -cne $effectiveMode -or $identity.profile -cne $OpenAIProfile.Trim() -or
        $daemonProcess.HasExited) { return $unverified }
    return @{State='Authenticated'; Pid=$recordPid; Port=$recordPort; StartedAt=$daemonProcess.StartTime.ToUniversalTime().Ticks; Data=@{
      ok=$true; tunnelMode=$identity.mode; mcpUrl="http://127.0.0.1:$recordPort/mcp"
    }}
  } catch { return $unverified }
}

function Test-BridgeSameDaemonObservation($Before, $After) {
  if ($Before.State -cne $After.State) { return $false }
  if ($Before.State -eq 'Absent') { return $true }
  return ($Before.State -eq 'Authenticated' -and $Before.StartedAt -and
    $Before.Pid -eq $After.Pid -and $Before.Port -eq $After.Port -and $Before.StartedAt -eq $After.StartedAt)
}

function Assert-BridgePayloadUpdateAllowed {
  if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Invalid Windows Bridge port.' }
  $observed = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port
  if ($observed.State -eq 'LegacyIdentityUnavailable') {
    throw 'BRIDGE_UPGRADE_RESTART_REQUIRED: The existing listener returned 404 for runtime identity. Its process and installed payload were left untouched by preflight. Stop your existing Bridge through its verified operator controls (pausing alone is not a stop), then rerun this installer. For browser pairing, use a fresh setup command if the previous code expired.'
  }
  if ($observed.State -notin 'Absent','Authenticated') {
    throw 'BRIDGE_UPGRADE_IDENTITY_UNVERIFIED: Could not establish that the Bridge installation is safe to update. No payload was applied by preflight. Confirm the existing Bridge is fully stopped through its verified operator controls, then rerun the installer.'
  }
  try { $startup = Assert-BridgeStartupPreflight }
  catch { throw ('BRIDGE_UPGRADE_IDENTITY_UNVERIFIED: Startup ownership could not be verified. No payload was applied by preflight. ' + $_.Exception.Message) }
  if ($observed.State -eq 'Absent' -and $startup.Task -and $startup.Task.State -in 'Running','Queued') {
    throw 'BRIDGE_UPGRADE_TASK_ACTIVE: The exact root scheduled task is active without an authenticated Bridge listener. No payload was applied by preflight. Wait for the task to settle or stop the verified Bridge through its operator controls, then rerun setup.'
  }
  # Scheduler and runtime observations are separate. Recheck after the task read, but this is not a scheduler lock.
  $current = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port
  if (-not (Test-BridgeSameDaemonObservation $observed $current)) {
    throw 'BRIDGE_UPGRADE_RUNTIME_CHANGED: The Bridge runtime changed during startup inspection. No payload was applied by this check. Wait for it to settle, then rerun setup.'
  }
}

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptRoot
$effectiveMode = if ($Mode -eq 'auto') { 'openai' } else { $Mode }

$wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'

$appDir = Join-Path $InstallDir 'app'
$bridgeDst = Join-Path $appDir 'bridge'
$mcpDst = Join-Path $appDir 'native\desktop-commander'
$cliEntry = Join-Path $bridgeDst 'windows-bridge-cli.mjs'
$cliArgs = @("`"$cliEntry`"", 'start', '--mode', $effectiveMode, '--port', "$Port", '--data-dir', "`"$InstallDir`"")
if ($PublicUrl) { $cliArgs += @('--public-url', "`"$PublicUrl`"") }
if ($CloudflareToken) { $cliArgs += @('--cloudflare-token', "`"$CloudflareToken`"") }
if ($OpenAIProfile) { $cliArgs += @('--openai-profile', "`"$OpenAIProfile`"") }
if ($WorkspaceOnly) { $cliArgs += '--workspace-only' }
foreach ($ws in $Workspace) {
  if ($ws) { $cliArgs += @('--workspace', "`"$ws`"") }
}
$argLine = $cliArgs -join ' '
$hiddenLauncher = Join-Path $bridgeDst 'Run-HiddenBridge.vbs'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
try {
  $ownerSid = $identity.User.Value
  $currentUserId = $identity.Name
  $isAdmin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} finally { $identity.Dispose() }
if (-not $ownerSid -or -not $currentUserId) { throw 'Cannot verify the Windows account; startup registrations were preserved.' }
$psRunner = (Get-Command pwsh.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $psRunner) { $psRunner = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }

function Get-BridgeStartupActionArguments([string]$NodePath) {
  if (-not $NodePath) { return @{Daemon=$null; Interactive=$null} }
  $escNode = $NodePath.Replace("'", "''")
  $escArgs = $argLine.Replace("'", "''")
  $escDir = $InstallDir.Replace("'", "''")
  $hiddenPsCmd = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"& { `$p = Start-Process -FilePath '$escNode' -ArgumentList '$escArgs' -WorkingDirectory '$escDir' -WindowStyle Hidden -PassThru; if (`$p) { `$p.WaitForExit(); exit `$p.ExitCode } }`""
  $daemonArgs = '//B //NoLogo "{0}" "{1}" {2}' -f $hiddenLauncher,$NodePath,$argLine
  return @{Daemon=$daemonArgs; Interactive=$hiddenPsCmd}
}

# 1. Environment auto-check (Node.js >= 22; prefer zero-UAC portable Node LTS ZIP, fallback to winget)
function Test-NodeBinaryVersion {
  param([string]$ExePath)
  if (-not $ExePath -or -not (Test-Path -LiteralPath $ExePath)) { return $false }
  try {
    $verStr = (& $ExePath -p "process.versions.node.split('.')[0]" 2>$null | Select-Object -First 1)
    return ([int]$verStr -ge 22)
  } catch { return $false }
}

function Get-BridgeSha256([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $stream = [IO.File]::OpenRead($Path)
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose() }
  } finally { $sha.Dispose() }
}

$nodeExe = $null
$pathNode = Get-Command node.exe -ErrorAction SilentlyContinue
if ($pathNode -and (Test-NodeBinaryVersion $pathNode.Source)) {
  $nodeExe = $pathNode.Source
}
if (-not $nodeExe) {
  $portableRoot = Join-Path $InstallDir 'node'
  if (Test-Path -LiteralPath $portableRoot) {
    $cand = Get-ChildItem -LiteralPath $portableRoot -Recurse -Filter 'node.exe' -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cand -and (Test-NodeBinaryVersion $cand.FullName)) {
      $nodeExe = $cand.FullName
    }
  }
}
if (-not $nodeExe -and (Test-NodeBinaryVersion "$env:ProgramFiles\nodejs\node.exe")) {
  $nodeExe = "$env:ProgramFiles\nodejs\node.exe"
}
if ($Uninstall -and -not $nodeExe) {
  throw 'Cannot reconstruct the intended Bridge startup action without a local Node.js executable; startup registrations were preserved.'
}
$startupActions = Get-BridgeStartupActionArguments $nodeExe
$daemonArgs = $startupActions.Daemon
$hiddenPsCmd = $startupActions.Interactive
if (-not $Uninstall) { Assert-BridgePayloadUpdateAllowed }

if (-not $nodeExe) {
  Write-Host 'Node.js >= 22 not detected; downloading portable Node.js LTS (no admin prompt required)...'
  Write-BridgeInstallLog 'Node.js >= 22 not found locally; attempting portable Node.js LTS download.'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $portableStage = Join-Path ([IO.Path]::GetTempPath()) ("ac-node-portable-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  try {
    New-Item -ItemType Directory -Path $portableStage -Force | Out-Null
    $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 20
    $lts = $index | Where-Object {
      $_.lts -ne $false -and [int](($_.version -replace '^v(\d+)\..*$', '$1')) -ge 22
    } | Select-Object -First 1
    if (-not $lts) {
      $lts = $index | Where-Object { $_.lts -ne $false } | Select-Object -First 1
    }
    if (-not $lts) { throw 'Could not locate an LTS release in nodejs.org/dist/index.json' }
    $ver = $lts.version
    $archSlug = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
    $zipName = "node-$ver-win-$archSlug.zip"
    $sumsText = (Invoke-WebRequest -Uri "https://nodejs.org/dist/$ver/SHASUMS256.txt" -UseBasicParsing -TimeoutSec 20).Content
    $sumLine = ($sumsText -split "`r?`n") | Where-Object { $_ -match ("(^|\s)" + [Regex]::Escape($zipName) + '$') } | Select-Object -First 1
    if (-not $sumLine) { throw "Checksum missing for $zipName" }
    $expectedHash = ($sumLine.Trim() -split '\s+')[0].ToLowerInvariant()
    $zipFile = Join-Path $portableStage $zipName
    Invoke-WebRequest -Uri "https://nodejs.org/dist/$ver/$zipName" -OutFile $zipFile -UseBasicParsing -TimeoutSec 120
    $actualHash = Get-BridgeSha256 $zipFile
    if ($actualHash -cne $expectedHash) {
      throw "SHA-256 verification failed for $zipName"
    }
    Assert-BridgePayloadUpdateAllowed
    $nodeRoot = Join-Path $InstallDir 'node'
    New-Item -ItemType Directory -Path $nodeRoot -Force | Out-Null
    Expand-Archive -LiteralPath $zipFile -DestinationPath $nodeRoot -Force
    $candidateExe = Join-Path $nodeRoot "node-$ver-win-$archSlug\node.exe"
    if (Test-NodeBinaryVersion $candidateExe) {
      $nodeExe = $candidateExe
      Write-Host "Installed portable Node.js $ver ($archSlug) at $nodeExe (SHA-256 verified)."
      Write-BridgeInstallLog "Installed portable Node.js $ver ($archSlug) at $nodeExe (SHA-256 verified)."
    }
  } catch {
    if ($_.Exception.Message -match '^BRIDGE_UPGRADE_') { throw }
    Write-BridgeInstallLog ("Portable Node.js LTS install failed: " + $_.Exception.Message) 'WARN'
    Write-Warning ("Portable Node.js LTS install failed ({0}); falling back to winget..." -f $_.Exception.Message)
  } finally {
    Remove-Item -LiteralPath $portableStage -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if (-not $nodeExe) {
  $wingetCmd = Get-Command winget.exe -ErrorAction SilentlyContinue
  if ($wingetCmd) {
    Assert-BridgePayloadUpdateAllowed
    Write-Host 'Installing OpenJS.NodeJS.LTS via winget...'
    Write-BridgeInstallLog 'Attempting winget install OpenJS.NodeJS.LTS.'
    try {
      & $wingetCmd.Source install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements --silent | Out-Null
      $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
      $pathNode = Get-Command node.exe -ErrorAction SilentlyContinue
      if ($pathNode -and (Test-NodeBinaryVersion $pathNode.Source)) { $nodeExe = $pathNode.Source }
      elseif (Test-NodeBinaryVersion "$env:ProgramFiles\nodejs\node.exe") { $nodeExe = "$env:ProgramFiles\nodejs\node.exe" }
    } catch {
      Write-BridgeInstallLog ("winget Node.js LTS install failed: " + $_.Exception.Message) 'WARN'
    }
  } else {
    Write-BridgeInstallLog 'winget.exe not available for Node.js LTS fallback.' 'WARN'
  }
}
if (-not $nodeExe) {
  Write-BridgeInstallLog 'Node.js >= 22 missing; throwing fatal error.' 'ERROR'
  throw 'Node.js (>= 22) is required. Install Node.js LTS or check internet connectivity.'
}
$startupActions = Get-BridgeStartupActionArguments $nodeExe
$daemonArgs = $startupActions.Daemon
$hiddenPsCmd = $startupActions.Interactive

if ($Uninstall) {
  $prior = Assert-BridgeStartupPreflight
  if ($prior.Task -and $prior.Task.State -ne 'Disabled') {
    Stop-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop
    $prior = Assert-BridgeStartupPreflight
    if ($prior.Task -and $prior.Task.State -ne 'Disabled') { Unregister-ScheduledTask -TaskName $taskName -TaskPath '\' -Confirm:$false -ErrorAction Stop }
  }
  if (Get-BridgeOwnedStartupShortcut $daemonShortcut $daemonArgs) {
    Remove-Item -LiteralPath $daemonShortcut -Force -ErrorAction Stop
  }
  Write-Host "Removed only verified daemon startup registrations. User data in $InstallDir, other shortcuts and standalone processes were left untouched."
  exit 0
}
if (-not $NoPersist) {
  $null = Select-BridgeInstallerStartup (Assert-BridgeStartupPreflight)
}

Assert-BridgePayloadUpdateAllowed
Write-BridgeInstallLog "Resolved Node.js executable: $nodeExe"
New-Item -ItemType Directory -Path $bridgeDst -Force | Out-Null
New-Item -ItemType Directory -Path $mcpDst -Force | Out-Null

$bridgeFiles = @(
  'bridge-events.mjs',
  'extension-pairing.mjs',
  'mcp-security.mjs',
  'oauth-server.mjs',
  'one-click-engine.mjs',
  'public-endpoint.mjs',
  'streamable-http-server.mjs',
  'tunnel-supervisor.mjs',
  'worker-relay-client.mjs',
  'windows-bridge-cli.mjs',
  'AgentContinueBridgeTray.ps1',
  'Install-WindowsBridge.ps1',
  'Run-HiddenBridge.vbs'
)
foreach ($file in $bridgeFiles) {
  $srcPath = Join-Path $scriptRoot $file
  if (-not (Test-Path -LiteralPath $srcPath)) {
    throw "Required Windows Bridge runtime file missing from bundle: $srcPath"
  }
  $dstPath = Join-Path $bridgeDst $file
  if (-not [IO.Path]::GetFullPath($srcPath).Equals([IO.Path]::GetFullPath($dstPath), [StringComparison]::OrdinalIgnoreCase)) {
    Copy-Item -LiteralPath $srcPath -Destination $dstPath -Force
  }
}
$mcpSrc = Join-Path $repoRoot 'native\desktop-commander\windows-full-mcp.mjs'
if (-not (Test-Path -LiteralPath $mcpSrc)) {
  $mcpSrc = Join-Path $appDir 'native\desktop-commander\windows-full-mcp.mjs'
}
if (-not (Test-Path -LiteralPath $mcpSrc)) {
  throw "Required Windows MCP runtime missing: $mcpSrc"
}
$mcpDstPath = Join-Path $mcpDst 'windows-full-mcp.mjs'
if (-not [IO.Path]::GetFullPath($mcpSrc).Equals([IO.Path]::GetFullPath($mcpDstPath), [StringComparison]::OrdinalIgnoreCase)) {
  Copy-Item -LiteralPath $mcpSrc -Destination $mcpDstPath -Force
}
Write-BridgeInstallLog "Synced $($bridgeFiles.Count) bridge files and windows-full-mcp.mjs into $appDir"

$effectivePair = if ($PairCode) { $PairCode.Trim() } elseif ($env:AC_PAIR) { $env:AC_PAIR.Trim() } else { '' }
if ($effectivePair.Length -ge 16) {
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hashBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($effectivePair))
    $codeHash = ([BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
  $pairingJson = (@{
    codeSha256 = $codeHash
    createdAt  = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  } | ConvertTo-Json -Compress) + "`n"
  $pairingPath = Join-Path $InstallDir 'extension-pairing.json'
  [System.IO.File]::WriteAllText($pairingPath, $pairingJson, [System.Text.UTF8Encoding]::new($false))
  $env:AC_PAIR = $null
  Write-Host 'Wrote one-time browser extension pairing challenge (SHA-256 hash only).'
  Write-BridgeInstallLog 'Wrote extension-pairing.json pairing challenge.'
}
$env:AC_PAIR = $null

function New-BridgeStartupShortcut {
  if (Get-BridgeOwnedStartupShortcut $daemonShortcut $daemonArgs) { return }
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($daemonShortcut)
  $sc.TargetPath = $wscriptExe
  $sc.Arguments = $daemonArgs
  $sc.WorkingDirectory = $InstallDir
  $sc.WindowStyle = 7
  $sc.Save()
}

function Invoke-BridgeStartupShortcutFallback {
  try {
    $existingTask = Get-BridgeRootStartupTask
  } catch {
    throw ('Windows Bridge Startup shortcut was not created: ' + $_.Exception.Message)
  }
  if ($existingTask) {
    throw 'Windows Bridge Startup shortcut was not created: the exact root scheduled task still exists.'
  }
  New-BridgeStartupShortcut
  Assert-BridgeStartupShortcutPresent
  Write-Host 'Verified current-user Startup shortcut after scheduled task registration failed.'
  Write-BridgeInstallLog 'Verified the current-user Startup shortcut and exact root task absence after registration failure.' 'WARN'
}

function Register-BridgeTrayShortcut {
  param([int]$LivePort)
  if ($NoTray) { return $null }
  $trayScript = Join-Path $bridgeDst 'AgentContinueBridgeTray.ps1'
  $trayEngine = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $trayArgs = '//B //NoLogo "{0}" "{1}" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{2}" -Port {3} -DataDir "{4}"' -f $hiddenLauncher,$trayEngine,$trayScript,$LivePort,$InstallDir
  if (-not $NoPersist) {
    try {
      if (-not (Get-BridgeOwnedStartupShortcut $trayShortcut $trayArgs)) {
        $wsh = New-Object -ComObject WScript.Shell
        $sc = $wsh.CreateShortcut($trayShortcut)
        $sc.TargetPath = $wscriptExe
        $sc.Arguments = $trayArgs
        $sc.WorkingDirectory = $InstallDir
        $sc.WindowStyle = 7
        $sc.Save()
        Write-Host "Registered System Tray auto-start: $trayShortcut"
      }
    } catch { Write-Warning ('Tray startup not changed: ' + $_.Exception.Message) }
  }
  return $trayArgs
}

function Start-BridgeDaemonWithVerifiedIdentity {
  if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Invalid Windows Bridge port.' }
  $before = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port
  if ($before.State -notin 'Absent','Authenticated') {
    throw 'An existing Windows Bridge listener or runtime could not be identified; no daemon was launched.'
  }
  $startup = Assert-BridgeStartupPreflight
  if ($before.State -eq 'Absent' -and $startup.Task -and $startup.Task.State -in 'Running','Queued') {
    throw 'The existing root scheduled task is already active; no second daemon was launched.'
  }
  $current = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port
  if (-not (Test-BridgeSameDaemonObservation $before $current)) {
    throw 'The Windows Bridge runtime changed during startup inspection; no daemon was launched.'
  }
  if ($current.State -eq 'Authenticated') {
    return @{Origin='reused'; Port=$current.Port; Data=$current.Data}
  }
  # Capture the daemon itself, not the WScript or Scheduler wrapper.
  $launched = Start-Process -FilePath $nodeExe -ArgumentList $argLine -WorkingDirectory $InstallDir -WindowStyle Hidden -PassThru -ErrorAction Stop
  for ($attempt = 0; $attempt -lt 16; $attempt++) {
    if ($launched.HasExited) { break }
    $after = Get-BridgeDaemonObservation -DataDir $InstallDir -RequestedPort $Port -ExpectedPid $launched.Id
    if ($after.State -eq 'Authenticated' -and $after.Pid -eq $launched.Id -and -not $launched.HasExited) {
      return @{Origin='launched'; Port=$after.Port; Data=$after.Data}
    }
    Start-Sleep -Milliseconds 400
  }
  throw 'The newly launched Windows Bridge daemon did not produce matching authenticated readiness; no launch was verified.'
}

# 2. Register OS-level persistent Windows Scheduled Task (AtLogOn Interactive in non-admin sessions when allowed; silent Startup .lnk fallback)
$taskRegistered = $false
if (-not $NoPersist) {
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -RestartCount 999 `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew

  $startupChoice = Select-BridgeInstallerStartup (Assert-BridgeStartupPreflight)
  if ($startupChoice -eq 'task') {
    $taskRegistered = $true
  } elseif ($startupChoice -eq 'shortcut') {
    Assert-BridgeStartupShortcutPresent -AllowDisabledTask
    Write-BridgeInstallLog 'Reusing the verified current-user Startup shortcut. Any matching disabled task was left untouched.'
  } elseif (-not $isAdmin) {
    $action = New-ScheduledTaskAction -Execute $psRunner -Argument $hiddenPsCmd -WorkingDirectory $InstallDir
    $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $currentUserId))
    $principal = New-ScheduledTaskPrincipal -UserId $currentUserId -LogonType Interactive -RunLevel Limited
    try {
      Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $triggers -Settings $settings -Principal $principal -ErrorAction Stop | Out-Null
      $taskRegistered = $true
    } catch {
      Invoke-BridgeStartupShortcutFallback
    }
  } else {
    $action = New-ScheduledTaskAction -Execute $wscriptExe -Argument $daemonArgs -WorkingDirectory $InstallDir
    $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $currentUserId), (New-ScheduledTaskTrigger -AtStartup))
    try {
      Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $triggers -Settings $settings -ErrorAction Stop | Out-Null
      $taskRegistered = $true
    } catch {
      Invoke-BridgeStartupShortcutFallback
    }
  }

  if ($taskRegistered) {
    Assert-BridgeStartupTaskPresent -AllowCompanion
    if (Get-BridgeOwnedStartupShortcut $daemonShortcut $daemonArgs) {
      Remove-Item -LiteralPath $daemonShortcut -Force -ErrorAction Stop
    }
    Assert-BridgeStartupTaskPresent
    Write-Host "Verified Windows Scheduled Task '$taskName' (mode: $effectiveMode)."
    Write-BridgeInstallLog "Verified Scheduled Task '$taskName' (mode=$effectiveMode)"
  }

  if ($NoStart) { [void](Register-BridgeTrayShortcut -LivePort $Port) }
} else {
  Write-BridgeInstallLog 'Skipped OS persistence registration (-NoPersist).'
}

if (-not $NoStart) {
  $readyInfo = Start-BridgeDaemonWithVerifiedIdentity
  $actualPort = $readyInfo.Port
  $ready = $readyInfo.Data
  $reusedDaemon = $readyInfo.Origin -eq 'reused'
  $daemonSummary = if ($reusedDaemon) { 'Existing authenticated Bridge daemon reused; no new daemon was launched.' }
    else { 'New Bridge daemon matched authenticated readiness.' }
  Write-BridgeInstallLog "$daemonSummary Port $actualPort."
  $trayArgs = Register-BridgeTrayShortcut -LivePort $actualPort

  # 3. Auto-run unified One-Click Setup when not browser Step 1
  if (-not $SkipOneClick -and -not $reusedDaemon) {
    try {
      $ocArgs = @($cliEntry, 'one-click', '--port', "$actualPort", '--data-dir', $InstallDir, '--profile', $OpenAIProfile, '--skip-persistence')
      if ($TunnelId) { $ocArgs += @('--tunnel-id', $TunnelId) }
      if ($ApiKey) { $ocArgs += @('--api-key', $ApiKey) }
      Write-Host 'Running integrated One-Click Setup, Official tunnel-client check, 26-tool MCP & Doctor...'
      Write-BridgeInstallLog 'Running standalone one-click self-check...'
      & $nodeExe @ocArgs
    } catch {
      Write-BridgeInstallLog "Standalone one-click warning (daemon stays running): $($_.Exception.Message)" 'WARN'
      Write-Warning "One-click initialization reported: $($_.Exception.Message)"
    }
  }

  Write-Host ''
  Write-Host $daemonSummary
  Write-Host "Local Control Panel: http://127.0.0.1:$actualPort/ui"
  if ($ready) {
    Write-Host "Tunnel Mode:         $($ready.tunnelMode)"
    Write-Host "MCP Endpoint URL:    $($ready.mcpUrl)"
  }
  Write-Host "Operator PIN file:   $(Join-Path $InstallDir 'operator-pin.txt')"
  if (-not $NoTray -and $trayArgs) {
    $existingTray = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match 'AgentContinueBridgeTray\.ps1' }
    if (-not $existingTray) {
      Start-Process -FilePath $wscriptExe -ArgumentList $trayArgs -WorkingDirectory $InstallDir -WindowStyle Hidden
    }
  }
  if (-not $NoOpenBrowser -and [Environment]::UserInteractive -and $ready) {
    try { Start-Process "http://127.0.0.1:$actualPort/ui" } catch { }
  }
}
